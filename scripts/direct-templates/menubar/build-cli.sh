#!/usr/bin/env bash
# Builds the CLI for the Mac app: apps/menubar/build-cli.sh OUTPUT X.Y.Z
set -euo pipefail
output="$1"
target=aarch64-apple-darwin
cd "$(dirname "$0")/../.."
rustup target add "$target" >/dev/null 2>&1
# Keep this computer's paths out of panic messages.
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/home --remap-path-prefix=$PWD=/src"
cargo build --locked --release --target "$target" --bin '__CLI__'
cp "${CARGO_TARGET_DIR:-target}/$target/release/__CLI__" "$output"
