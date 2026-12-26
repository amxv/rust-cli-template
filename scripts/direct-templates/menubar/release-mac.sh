#!/usr/bin/env bash
# Builds, signs and publishes the Mac download of a release.
#   scripts/release-mac.sh X.Y.Z [--cli-dir DIR]
# GitHub Actions runs it on a Mac runner. Run it on your own Mac when no runner is available: it signs
# with the same key, from the login Keychain. It builds the pushed tag, never the working tree, and
# never replaces a Mac download that is already published.
# --cli-dir uses CLI binaries built elsewhere from the same tag: DIR/__CLI__-arm64 and DIR/__CLI__-amd64.
set -euo pipefail

repo='__OWNER__/__REPO__'
cli='__CLI__'
app='__APP_NAME__.app'
workflow=release-macos.yml
die() { echo "release-mac: $*" >&2; exit 1; }
say() { echo "release-mac: $*"; }

version="${1:-}"
version="${version#v}"
cli_dir=''
case "$#:${2:-}" in
  1:) ;;
  3:--cli-dir) cli_dir="$(cd "$3" && pwd)" ;;
  *) sed -n '2,3p' "$0" >&2; exit 2 ;;
esac
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "expected a version like 1.2.3"
[[ "$(uname -s)" == Darwin ]] || die "this needs a Mac"
tag="v$version"
cd "$(dirname "$0")/.."
archives=("${cli}_darwin_arm64.tar.gz" "${cli}_darwin_amd64.tar.gz")

published() { # prints the names of the assets already on the release
  gh release view "$tag" --repo "$repo" --json assets --jq '.assets[].name'
}
complete() {
  local names archive
  names="$(published)" || die "there is no $tag release yet; the other platforms' build creates it"
  for archive in "${archives[@]}"; do
    grep -Fxq "$archive" <<<"$names" || return 1
  done
}
if complete; then say "$tag already has its Mac downloads"; exit 0; fi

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
  [[ -z "${GITHUB_ACTIONS:-}" ]] || die "the MACOS_SIGNING_KEY_BASE64 secret is missing; run signing-provision"
  encoded="$(security find-generic-password -s "$repo release signing key" -w 2>/dev/null)" ||
    die "this Mac's Keychain has no \"$repo release signing key\""
fi
(umask 077; { echo '-----BEGIN PRIVATE KEY-----'; fold -w 64 <<<"$encoded"; echo '-----END PRIVATE KEY-----'; } >"$key")
unset encoded MACOS_SIGNING_KEY_BASE64
certificate="$work/apps/menubar/signing/release.pem"
[[ -f "$certificate" ]] || die "$tag has no release certificate; run signing-provision and commit the result"
[[ "$(/usr/bin/openssl pkey -in "$key" -pubout 2>/dev/null)" == "$(/usr/bin/openssl x509 -in "$certificate" -noout -pubkey)" ]] ||
  die "the signing key does not belong to the certificate in $tag"
leaf="$(/usr/bin/openssl x509 -in "$certificate" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g' | tr 'A-F' 'a-f')"
grep -Fxq "certificate='$leaf'" "$work/docs/public/install.sh" || die "install.sh in $tag does not pin the release certificate"

out="$temporary/out"
mkdir "$out"
for arch in arm64 amd64; do
  stage="$temporary/$arch"
  mkdir "$stage"
  if [[ -n "$cli_dir" ]]; then
    cp "$cli_dir/$cli-$arch" "$stage/$cli"
  else
    "$work/apps/menubar/build-cli.sh" "$stage/$cli" "$arch" "$version"
  fi
  MACOS_SIGNING_KEY="$key" "$work/apps/menubar/build.sh" "$stage/$app" "$arch" "$version" "$stage/$cli"
  if LC_ALL=C grep -raFq -e "$HOME/" -e "$work/" "$stage/$app"; then
    die "the $arch build contains a path from this computer"
  fi
  cp "$work/LICENSE" "$stage/LICENSE"
  archive="${cli}_darwin_$arch.tar.gz"
  COPYFILE_DISABLE=1 tar --uid 0 --gid 0 -czf "$out/$archive" -C "$stage" "$app" LICENSE
  (cd "$out" && shasum -a 256 "$archive" | awk '{ print $1 }' >"$archive.sha256")
done
rm -f "$key"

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
if complete; then say "$tag got its Mac downloads in the meantime; nothing was replaced"; exit 0; fi
names="$(published)"
for archive in "${archives[@]}"; do
  ! grep -Fxq "$archive" <<<"$names" || continue
  # The checksum goes first, so an archive that is there can always be installed.
  gh release upload "$tag" "$out/$archive.sha256" --repo "$repo" --clobber
  gh release upload "$tag" "$out/$archive" --repo "$repo"
done
# GitHub can answer "not found" for a while after an upload. Finish when users can download it.
for archive in "${archives[@]}"; do
  url="https://github.com/$repo/releases/download/$tag/$archive"
  for _ in {1..40}; do
    if curl --proto '=https' -fsSIL -o /dev/null "$url" 2>/dev/null &&
      [[ "$(curl --proto '=https' -fsSL "$url.sha256" 2>/dev/null)" == "$(gh release view "$tag" --repo "$repo" --json assets \
        --jq ".assets[] | select(.name == \"$archive\") | .digest" | sed 's/^sha256://')" ]]; then
      continue 2
    fi
    sleep 5
  done
  die "$archive is uploaded, but GitHub does not serve it with a matching checksum; check $url"
done
say "published the Mac downloads of $tag"
