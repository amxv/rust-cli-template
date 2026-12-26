#!/usr/bin/env bash
# Builds the CLI for the Mac app: apps/menubar/build-cli.sh OUTPUT arm64|amd64 X.Y.Z
set -euo pipefail
output="$1"
case "$2" in
  arm64) target=aarch64-apple-darwin ;;
  amd64) target=x86_64-apple-darwin ;;
  *) echo "Unsupported macOS architecture: $2" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/../.."
rustup target add "$target" >/dev/null 2>&1
# Keep this computer's paths out of panic messages.
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/home --remap-path-prefix=$PWD=/src"
cargo build --locked --release --target "$target" --bin '__CLI__'
cp "${CARGO_TARGET_DIR:-target}/$target/release/__CLI__" "$output"
