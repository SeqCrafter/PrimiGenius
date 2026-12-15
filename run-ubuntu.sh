#!/usr/bin/env bash
# 从源码启动 PrimiGenius（Ubuntu）
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x .venv/bin/python ]; then
  echo "未找到 .venv，请先运行 ./install-ubuntu.sh" >&2
  exit 1
fi
if [ ! -d node_modules/electron ]; then
  echo "未找到 node_modules，请先运行 ./install-ubuntu.sh（或 npm ci）" >&2
  exit 1
fi

# 尽量确保 Podman 用户 socket 已启动；失败时应用后端会自动拉起服务。
if command -v systemctl >/dev/null 2>&1 && command -v podman >/dev/null 2>&1; then
  systemctl --user start podman.socket >/dev/null 2>&1 || true
fi

export PRIMIGENIUS_PYTHON="$PWD/.venv/bin/python"
exec npm start
