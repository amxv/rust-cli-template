#!/usr/bin/env bash
# Builds and signs the menu bar app, with the CLI inside it.
#   apps/menubar/build.sh OUTPUT.app arm64|amd64 X.Y.Z CLI_BINARY
# With MACOS_SIGNING_KEY (a PEM file) it signs with the project's release certificate, so macOS sees
# every release as the same app and keeps its permissions. Without it, the build is ad-hoc signed and
# is for local development only.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
source_dir="$root/apps/menubar"
[[ $# -eq 4 ]] || { sed -n '2,3p' "$0" >&2; exit 2; }
output="$1"
version="$3"
cli="$4"
case "$2" in
  arm64|aarch64) arch=arm64 ;;
  amd64|x86_64) arch=x86_64 ;;
  *) echo "Unsupported macOS architecture: $2" >&2; exit 2 ;;
esac
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Expected X.Y.Z release version" >&2; exit 2; }
[[ "$output" = /*.app ]] || { echo "App output must be an absolute .app path" >&2; exit 2; }
[[ "$(lipo -archs "$cli")" == "$arch" ]] || { echo "$cli is not built for $arch" >&2; exit 1; }

rm -rf "$output"
mkdir -p "$output/Contents/MacOS" "$output/Contents/Helpers"
cp "$source_dir/Info.plist" "$output/Contents/Info.plist"
for key in CFBundleShortVersionString CFBundleVersion AppReleaseVersion; do
  /usr/libexec/PlistBuddy -c "Set :$key $version" "$output/Contents/Info.plist"
done
/usr/bin/swiftc -O -target "$arch-apple-macos13.0" \
  "$source_dir/Sources/main.swift" \
  -o "$output/Contents/MacOS/__APP_EXEC__"
install -m 755 "$cli" "$output/Contents/Helpers/__CLI__"

if [[ -n "${MACOS_SIGNING_KEY:-}" ]]; then
  # rcodesign signs with a key file, so no keychain or Apple account is involved.
  tool=0.29.0
  tool_sha256=d98372d5524226ccf9dc0eda03d4e4f5826182dabb2fc3f2bd303ed9113a748d
  tools="$HOME/Library/Caches/apple-codesign-$tool"
  rcodesign="$tools/apple-codesign-$tool-macos-universal/rcodesign"
  if [[ ! -x "$rcodesign" ]]; then
    download="$(mktemp -d)"
    trap 'rm -rf "$download"' EXIT
    curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$download/tool.tar.gz" \
      "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F$tool/apple-codesign-$tool-macos-universal.tar.gz"
    echo "$tool_sha256  $download/tool.tar.gz" | shasum -a 256 -c - >/dev/null
    mkdir -p "$tools"
    tar -xzf "$download/tool.tar.gz" -C "$tools"
  fi
  certificate="$source_dir/signing/release.pem"
  [[ -f "$certificate" ]] || { echo "No release certificate. Run signing-provision first." >&2; exit 1; }
  "$rcodesign" sign --pem-file "$MACOS_SIGNING_KEY" --pem-file "$certificate" \
    --binary-identifier "Contents/Helpers/__CLI__:__APP_ID__.cli" "$output" >/dev/null 2>&1 ||
    { echo "rcodesign could not sign $output" >&2; exit 1; }
  leaf="$(/usr/bin/openssl x509 -in "$certificate" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g' | tr 'A-F' 'a-f')"
  codesign --verify --strict -R="identifier \"__APP_ID__\" and certificate leaf = H\"$leaf\"" "$output"
  codesign --verify --strict -R="identifier \"__APP_ID__.cli\" and certificate leaf = H\"$leaf\"" "$output/Contents/Helpers/__CLI__"
  signed="release certificate"
else
  codesign --force --sign - --identifier "__APP_ID__.cli" "$output/Contents/Helpers/__CLI__"
  codesign --force --sign - "$output"
  signed="ad-hoc, for development only"
fi
codesign --verify --deep --strict "$output"
printf 'Built %s (%s, v%s, %s)\n' "$output" "$arch" "$version" "$signed"
