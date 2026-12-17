#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node build/build_tauri_ui.cjs
node build/build_tauri_host.cjs
mkdir -p src-tauri/resources/r-environment
r_source="${PRIMIGENIUS_R_BUILD_BUNDLE:-runtime/r-environment}"
cp "$r_source"/{manifest.json,Containerfile,build.Containerfile,packages.txt,r-packages.txt} src-tauri/resources/r-environment/
if [[ -d "$r_source/stage" ]]; then
  python3 build/build_r_environment.py --verify --output "$r_source"
  cp "$r_source/licenses.tar.gz" src-tauri/resources/r-environment/
  cp -a "$r_source/stage" src-tauri/resources/r-environment/
fi
bash build/prepare_tauri_backend.sh
