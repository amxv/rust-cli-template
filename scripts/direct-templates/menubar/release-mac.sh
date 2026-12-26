#!/usr/bin/env bash
# Builds, signs and publishes the Mac download of a release, for Apple silicon.
#   scripts/release-mac.sh X.Y.Z [--cli FILE]
# GitHub Actions runs it on a Mac runner. Run it on your own Mac when no runner is available: it signs
# with the same key, from the login Keychain. It builds the pushed tag, never the working tree, and
# never replaces a Mac download that is already published.
# --cli uses a CLI binary built elsewhere from the same tag.
set -euo pipefail

repo='__OWNER__/__REPO__'
cli='__CLI__'
app='__APP_NAME__.app'
workflow=release-macos.yml
die() { echo "release-mac: $*" >&2; exit 1; }
say() { echo "release-mac: $*"; }

version="${1:-}"
version="${version#v}"
prebuilt=''
case "$#:${2:-}" in
  1:) ;;
  3:--cli) prebuilt="$(cd "$(dirname "$3")" && pwd)/$(basename "$3")" ;;
  *) sed -n '2,3p' "$0" >&2; exit 2 ;;
esac
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "expected a version like 1.2.3"
[[ "$(uname -s)" == Darwin ]] || die "this needs a Mac"
tag="v$version"
cd "$(dirname "$0")/.."
archive="${cli}_darwin_arm64.tar.gz"

published() {
  local names
  names="$(gh release view "$tag" --repo "$repo" --json assets --jq '.assets[].name')" ||
    die "there is no $tag release yet; the other platforms' build creates it"
  grep -Fxq "$archive" <<<"$names"
}
if published; then say "$tag already has its Mac download"; exit 0; fi

temporary="$(mktemp -d)"
work="$temporary/source"
cleanup() {
  git worktree remove --force "$work" >/dev/null 2>&1 || true
  rm -rf "$temporary"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

git fetch --quiet --force origin "refs/tags/$tag:refs/tags/$tag" || die "$tag is not pushed"
git worktree add --quiet --detach "$work" "$tag"

# The key is a base64 PKCS#8 key: a secret in GitHub Actions, a login Keychain item on a Mac.
key="$temporary/key.pem"
encoded="${MACOS_SIGNING_KEY_BASE64:-}"
if [[ -z "$encoded" ]]; then
  [[ -z "${GITHUB_ACTIONS:-}" ]] || die "the MACOS_SIGNING_KEY_BASE64 secret is missing. Never create a new key. See Signing in GUIDE.md"
  encoded="$(security find-generic-password -s "$repo release signing key" -w 2>/dev/null)" ||
    die "this Mac's Keychain has no \"$repo release signing key\""
fi
(umask 077; { echo '-----BEGIN PRIVATE KEY-----'; fold -w 64 <<<"$encoded"; echo '-----END PRIVATE KEY-----'; } >"$key")
unset encoded MACOS_SIGNING_KEY_BASE64
certificate="$work/apps/menubar/signing/release.pem"
[[ -f "$certificate" ]] || die "$tag has no release certificate. Never create a new one. See Signing in GUIDE.md"
[[ "$(/usr/bin/openssl pkey -in "$key" -pubout 2>/dev/null)" == "$(/usr/bin/openssl x509 -in "$certificate" -noout -pubkey)" ]] ||
  die "the signing key does not belong to the certificate in $tag"
leaf="$(/usr/bin/openssl x509 -in "$certificate" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g' | tr 'A-F' 'a-f')"
grep -Fxq "certificate='$leaf'" "$work/docs/public/install.sh" || die "install.sh in $tag does not pin the release certificate"

out="$temporary/out"
mkdir "$out"
stage="$temporary/stage"
mkdir "$stage"
if [[ -n "$prebuilt" ]]; then
  cp "$prebuilt" "$stage/$cli"
else
  "$work/apps/menubar/build-cli.sh" "$stage/$cli" "$version"
fi
MACOS_SIGNING_KEY="$key" "$work/apps/menubar/build.sh" "$stage/$app" "$version" "$stage/$cli"
rm -f "$key"
if LC_ALL=C grep -raFq -e "$HOME/" -e "$work/" "$stage/$app"; then
  die "the build contains a path from this computer"
fi
cp "$work/LICENSE" "$stage/LICENSE"
COPYFILE_DISABLE=1 tar --uid 0 --gid 0 -czf "$out/$archive" -C "$stage" "$app" LICENSE
(cd "$out" && shasum -a 256 "$archive" | awk '{ print $1 }' >"$archive.sha256")

# Install the result the way a user would, in a throwaway home.
home="$temporary/home"
mkdir "$home"
HOME="$home" CLI_INSTALL_DIR='' CLI_NO_LAUNCH=1 CLI_VERSION="$version" CLI_DOWNLOAD_BASE="file://$out" \
  sh "$work/docs/public/install.sh"
installed="$(HOME="$home" "$home/.local/bin/$cli" --version)"
[[ "$installed" == *"$version"* ]] || die "the installed CLI reports \"$installed\", not $version"

if [[ -z "${GITHUB_ACTIONS:-}" ]]; then
  # A runner that turns up now must not publish a second build.
  for run in $(gh run list --repo "$repo" --workflow "$workflow" --branch "$tag" --json databaseId,status \
      --jq '.[] | select(.status != "completed") | .databaseId'); do
    say "cancelling the waiting GitHub Actions run $run"
    gh run cancel "$run" --repo "$repo" >/dev/null || true
    for _ in {1..60}; do
      [[ "$(gh run view "$run" --repo "$repo" --json status --jq .status)" != completed ]] || continue 2
      sleep 2
    done
    die "GitHub Actions run $run did not stop; nothing was published"
  done
fi
if published; then say "$tag got its Mac download in the meantime; nothing was replaced"; exit 0; fi
# The checksum goes first, so an archive that is there can always be installed.
gh release upload "$tag" "$out/$archive.sha256" --repo "$repo" --clobber
gh release upload "$tag" "$out/$archive" --repo "$repo"

# GitHub can answer "not found" for a while after an upload. Finish when users can download it.
url="https://github.com/$repo/releases/download/$tag/$archive"
for _ in {1..40}; do
  if curl --proto '=https' -fsSIL -o /dev/null "$url" 2>/dev/null &&
    [[ "$(curl --proto '=https' -fsSL "$url.sha256" 2>/dev/null)" == "$(gh release view "$tag" --repo "$repo" --json assets \
      --jq ".assets[] | select(.name == \"$archive\") | .digest" | sed 's/^sha256://')" ]]; then
    say "published the Mac download of $tag"
    exit 0
  fi
  sleep 5
done
die "$archive is uploaded, but GitHub does not serve it with a matching checksum; check $url"
