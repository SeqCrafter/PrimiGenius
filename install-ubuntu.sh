#!/usr/bin/env bash
# PrimiGenius Ubuntu 源码运行环境安装脚本（Ubuntu 22.04 / 24.04 x64）
# 安装系统 Podman、Python 虚拟环境与 Node 依赖，并启用用户级 Podman socket。
set -euo pipefail
cd "$(dirname "$0")"

if [ "$(uname -s)" != "Linux" ]; then
  echo "此脚本仅适用于 Ubuntu/Linux。" >&2
  exit 1
fi

echo "==> 安装系统依赖（podman / python3-venv / git / curl）"
sudo apt-get update
sudo apt-get install -y podman python3 python3-venv python3-pip git curl ca-certificates

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "==> 未检测到 Node.js/npm，安装 Ubuntu 自带版本"
  sudo apt-get install -y nodejs npm
fi
echo "Node: $(node --version)  npm: $(npm --version)  Python: $(python3 --version)"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "警告：Node.js 版本过低（需要 18+，推荐 20/22/24），npm ci 可能失败。" >&2
  echo "可从 https://nodejs.org 安装新版 Node.js 后重新运行本脚本。" >&2
fi

echo "==> 启用用户级 Podman socket（rootless，无需 sudo 运行容器）"
if command -v systemctl >/dev/null 2>&1; then
  systemctl --user enable --now podman.socket || \
    echo "警告：podman.socket 启用失败，应用启动时会自动尝试拉起 Podman 服务。" >&2
fi

echo "==> 创建 Python 虚拟环境并安装后端依赖"
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r backend/requirements.txt

echo "==> 安装前端依赖（npm ci）"
npm ci

cat <<'EOF'

安装完成。启动方式：
  ./run-ubuntu.sh

可选：Java GUI 插件需要系统 Java，例如：
  sudo apt install default-jre
EOF
