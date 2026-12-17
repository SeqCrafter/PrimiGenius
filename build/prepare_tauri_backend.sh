#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Linux ]] || { echo "Build this target on Ubuntu." >&2; exit 1; }
export CARGO_TARGET_DIR="$PWD/backend-rs/target"
cargo build --manifest-path backend-rs/Cargo.toml --locked --release --bin app
install -Dm755 backend-rs/target/release/app src-tauri/resources/backend/app
