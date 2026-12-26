#!/bin/sh
# Installs __APP_NAME__.app, with the __CLI__ command inside it, on macOS, and the plain CLI on Linux.
# Mac releases are signed with this project's own certificate, so macOS sees every update as the same
# app and keeps its permissions. This is NOT notarization; curl and tar add no quarantine mark.
set -eu
cli='__CLI__'
binary='__BINARY__'
app='__APP_NAME__.app'
app_exec='__APP_EXEC__'
app_id='__APP_ID__'
repo='https://github.com/__OWNER__/__REPO__'
# SHA-1 of the release certificate. It must never change.
certificate=''
action=${1:-install}
die() { echo "$cli: $*" >&2; exit 1; }
case "$action" in install|upgrade|--check) ;; *) echo "Usage: install.sh [upgrade|--check]" >&2; exit 2 ;; esac
case "$(uname -s)" in
  Darwin) mac=1 ;;
  Linux) mac=0 ;;
  *) die 'On Windows use __SITE__/install.ps1' ;;
esac
# uname -m says x86_64 in a Rosetta terminal, so ask for the chip itself.
if [ "$mac" = 1 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" != 1 ]; then
  die 'This needs a Mac with Apple silicon'
fi
for tool in curl awk; do command -v "$tool" >/dev/null 2>&1 || die "$tool is required"; done
link_dir=${CLI_INSTALL_DIR:-"$HOME/.local/bin"}
case "$link_dir" in /*) ;; *) die 'CLI_INSTALL_DIR must be absolute' ;; esac
target=${CLI_UPGRADE_TARGET:-"$link_dir/$cli"}
case "$target" in /*) ;; *) die 'CLI_UPGRADE_TARGET must be absolute' ;; esac
if [ "$action" = --check ]; then
  printf 'Installed: '
  if [ -x "$target" ]; then "$target" --version; else echo '(not installed)'; fi
  curl --proto '=https' --tlsv1.2 -fsSIL --max-time 20 -o /dev/null \
    -w 'Latest release: %{url_effective}\n' "$repo/releases/latest"
  exit 0
fi
valid_version() { printf '%s\n' "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; }
version=${CLI_VERSION:-}
version=${version#v}
[ -z "$version" ] || valid_version "$version" || die 'Invalid CLI_VERSION'
umask 077
stage=$(mktemp -d "${TMPDIR:-/tmp}/$cli-install.XXXXXXXX")
swap=''
cleanup() {
  # An interruption must not lose the installed app.
  if [ -n "$swap" ] && [ -d "$swap/previous.app" ] && [ ! -e "$app_dest" ]; then mv "$swap/previous.app" "$app_dest"; fi
  rm -rf "$stage" ${swap:+"$swap"}
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

if [ "$mac" = 0 ]; then
  [ ! -L "$target" ] || die 'Refusing to replace a symlink installation'
  if [ "$action" = install ] && [ -e "$target" ]; then die "Already installed. Run '$cli upgrade' instead."; fi
  if [ "$action" = upgrade ] && [ ! -f "$target" ]; then die "No installed CLI at $target"; fi
  if [ -n "$version" ]; then base="$repo/releases/download/v$version"; else base="$repo/releases/latest/download"; fi
  # cargo-dist's own installer verifies the archive. "Unmanaged" puts the command right in this folder.
  # The INSTALL_DIR settings add another bin/ to it, and win when both are set.
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 "$base/$cli-installer.sh" -o "$stage/installer.sh"
  folder=$(dirname "$target")
  mkdir -p "$folder"
  unset __CLI_ENV___INSTALL_DIR CARGO_DIST_FORCE_INSTALL_DIR
  __CLI_ENV___UNMANAGED_INSTALL=$folder
  export __CLI_ENV___UNMANAGED_INSTALL
  sh "$stage/installer.sh"
  # Older versions of this script upgraded into bin/bin/. Remove that copy and nothing else.
  stray="$folder/bin/$cli"
  if [ "$action" = upgrade ] && [ "$(basename "$folder")" = bin ] && [ ! -L "$folder/bin" ] &&
    [ -f "$stray" ] && [ ! -L "$stray" ]; then rm -f "$stray"; fi
  case ":$PATH:" in *":$folder:"*) ;; *) printf 'Add %s to your PATH to run %s\n' "$folder" "$cli" ;; esac
  exit 0
fi

# --- macOS ---
[ -n "$certificate" ] || die 'There is no Mac release yet'
apps_dir="$HOME/Applications"
app_dest="$apps_dir/$app"
inner="Contents/Helpers/$cli"
link="$link_dir/$cli"
if [ "$action" = upgrade ]; then
  app_dest=${target%"/$inner"}
  if [ "$app_dest" = "$target" ] || [ "$(basename "$app_dest")" != "$app" ] || [ ! -d "$app_dest" ]; then
    die "$target is not inside $app, so it cannot be upgraded. Install the app first."
  fi
  apps_dir=$(dirname "$app_dest")
else
  [ ! -e "$app_dest" ] || die "Already installed. Run '$app_dest/$inner upgrade' instead."
  if [ -e "$link" ] || [ -L "$link" ]; then
    [ "$(readlink "$link" 2>/dev/null)" = "$app_dest/$inner" ] || die "$link belongs to something else. Remove it first."
  fi
fi
[ ! -L "$app_dest" ] || die "Refusing to replace the symlink $app_dest"

asset="${binary}_darwin_arm64.tar.gz"
has_download() {
  code=$(curl --proto '=https' --tlsv1.2 -sSIL --retry 3 --max-time 30 -o /dev/null -w '%{http_code}' \
    "$repo/releases/download/v$1/$asset") || die 'Cannot reach GitHub'
  case "$code" in 200) return 0 ;; 404) return 1 ;; *) die "GitHub returned HTTP $code" ;; esac
}
if [ -z "$version" ]; then
  version=$(curl --proto '=https' --tlsv1.2 -fsSIL --max-time 30 -o /dev/null -w '%{url_effective}' "$repo/releases/latest") ||
    die 'Cannot read the latest release'
  version=${version##*/v}
  valid_version "$version" || die 'The latest release has an unexpected version'
  if ! has_download "$version"; then
    # A release can be out for other systems before its Mac download is.
    found=''
    curl --proto '=https' --tlsv1.2 -fsSL --max-time 30 \
      'https://api.github.com/repos/__OWNER__/__REPO__/releases?per_page=30' -o "$stage/releases.json"
    for candidate in $(sed -n 's/^ *"tag_name": *"v\([0-9.]*\)".*/\1/p' "$stage/releases.json"); do
      if valid_version "$candidate" && has_download "$candidate"; then found=$candidate; break; fi
    done
    [ -n "$found" ] || die 'There is no Mac release yet'
    version=$found
  fi
fi
# release-mac.sh installs from a local folder before it publishes.
protocols='=https'
base="$repo/releases/download/v$version"
if [ -n "${CLI_DOWNLOAD_BASE:-}" ]; then protocols='=https,file'; base=$CLI_DOWNLOAD_BASE; fi
curl --proto "$protocols" --tlsv1.2 -fsSL --retry 3 "$base/$asset.sha256" -o "$stage/sum"
curl --proto "$protocols" --tlsv1.2 -fsSL --retry 3 "$base/$asset" -o "$stage/$asset"
expected=$(awk 'NF { n++; value=$1 } END { if (n == 1) print value }' "$stage/sum")
actual=$(shasum -a 256 "$stage/$asset" | awk '{ print $1 }')
[ -n "$expected" ] && [ "$actual" = "$expected" ] || die 'Checksum mismatch; nothing was installed'
tar -tzf "$stage/$asset" >"$stage/members"
while IFS= read -r entry; do
  case "$entry" in
    ../*|*/../*|*/..) die "Unsafe archive member: $entry" ;;
    "$app"|"$app/"|"$app/"*|LICENSE) ;;
    *) die "Unexpected archive member: $entry" ;;
  esac
done <"$stage/members"
mkdir "$stage/unpacked"
tar -xzf "$stage/$asset" -C "$stage/unpacked"
fresh="$stage/unpacked/$app"

# The checksum only shows that the download is complete. The certificate shows who built it.
verify() {
  codesign --verify --deep --strict "$1" &&
    codesign --verify --strict -R="identifier \"$app_id\" and certificate leaf = H\"$certificate\"" "$1" &&
    codesign --verify --strict -R="identifier \"$app_id.cli\" and certificate leaf = H\"$certificate\"" "$1/$inner"
}
verify "$fresh" || die "$app is not signed with this project's release certificate"
if [ -d "$app_dest" ]; then
  # What macOS itself compares before it keeps permissions. Development builds have no fixed identity.
  identity=$(codesign -d -r- "$app_dest" 2>/dev/null | sed -n 's/^designated => //p')
  [ -z "$identity" ] || codesign --verify --strict -R="$identity" "$fresh" ||
    die "The new $app is signed differently from the installed one; nothing was replaced"
fi
[ "$(plutil -extract AppReleaseVersion raw "$fresh/Contents/Info.plist")" = "$version" ] ||
  die "The download does not contain version $version"
"$fresh/Contents/MacOS/$app_exec" --check >/dev/null

mkdir -p "$apps_dir"
swap=$(mktemp -d "$apps_dir/.$cli-install.XXXXXXXX")
cp -R "$fresh" "$swap/$app"
app_program="$app_dest/Contents/MacOS/$app_exec"
app_pids() {
  /bin/ps -axww -o uid= -o pid= -o command= 2>/dev/null |
    /usr/bin/awk -v uid="$(id -u)" -v executable="$app_program" '
      $1 == uid {
        pid=$2; $1=""; $2=""; sub(/^[[:space:]]+/, "")
        if ($0 == executable || $0 == executable " --after-upgrade") print pid
      }'
}
launch() { /usr/bin/open -n -g "$app_dest" --args --after-upgrade; }
was_running=0
if [ -n "$(app_pids)" ]; then
  was_running=1
  for pid in $(app_pids); do kill -TERM "$pid" 2>/dev/null || true; done
  tries=0
  while [ -n "$(app_pids)" ] && [ "$tries" -lt 30 ]; do sleep 0.1; tries=$((tries + 1)); done
  [ -z "$(app_pids)" ] || die 'The menu bar app did not quit; nothing was replaced'
fi
restore() {
  rm -rf "$app_dest"
  [ ! -d "$swap/previous.app" ] || mv "$swap/previous.app" "$app_dest"
  if [ "$was_running" = 1 ] && [ -d "$app_dest" ]; then launch >/dev/null 2>&1 || true; fi
}
if [ -d "$app_dest" ]; then mv "$app_dest" "$swap/previous.app"; fi
if ! mv "$swap/$app" "$app_dest" || ! verify "$app_dest"; then
  restore
  die 'Install failed; the previous version was put back'
fi
if [ "$action" = install ]; then
  mkdir -p "$link_dir"
  ln -sfn "$app_dest/$inner" "$link"
  printf 'Installed %s, and the %s command at %s\n' "$app_dest" "$cli" "$link"
  case ":$PATH:" in *":$link_dir:"*) ;; *) printf 'Add %s to your PATH to run %s\n' "$link_dir" "$cli" ;; esac
else
  printf 'Upgraded %s to %s\n' "$app_dest" "$version"
fi
if [ "${CLI_NO_LAUNCH:-0}" != 1 ] && { [ "$action" = install ] || [ "$was_running" = 1 ]; }; then
  launch || echo "Installed, but could not open $app. Open it yourself." >&2
fi
