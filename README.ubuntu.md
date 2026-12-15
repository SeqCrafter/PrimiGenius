# PrimiGenius Ubuntu 版

PrimiGenius 的 Ubuntu 移植：界面（Electron）与 Python 后端与 Windows 版共用同一套代码，
区别只在运行环境层——Windows 版在自有 WSL 发行版里运行内置 Libpod 引擎，
Ubuntu 版直接使用系统 **Podman（推荐）或 Docker** 服务，通过 Unix socket 通信，
不再需要 WSL、命名管道桥接或管理员权限。

适用：Ubuntu 22.04 / 24.04 x64（其他发行版理论上同样可用，未逐一验证）。

## 快速开始（源码运行）

```bash
git clone https://github.com/SeqCrafter/PrimiGenius.git
cd PrimiGenius
./install-ubuntu.sh   # 安装 Podman、Python venv、npm 依赖，启用 podman.socket
./run-ubuntu.sh       # 启动
```

手动等价步骤：

```bash
sudo apt install podman python3 python3-venv nodejs npm
systemctl --user enable --now podman.socket
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
npm ci
PRIMIGENIUS_PYTHON=$PWD/.venv/bin/python npm start
```

Node.js 需要 18+（推荐 20/22/24）；Ubuntu 24.04 自带 Node 18 可用，
22.04 自带版本过低，请从 nodejs.org 安装新版。

## 打包 .deb / AppImage

```bash
.venv/bin/pip install -r backend/requirements-build.txt
npm run dist:linux                 # 同时生成 .deb 与 .AppImage
python3 -B build/build_linux.py --targets deb        # 只打 .deb
python3 -B build/build_linux.py --check              # 只检查打包前置条件
```

产物在 `dist_output/linux-<时间>/`，附 `build-result.json`（含 SHA256）。
后端用 PyInstaller 冻结为 `resources/backend/app`，启动时由 Electron 拉起；
打包脚本会对冻结后端做冒烟测试（必须在 stdout 报告 API 端口）。

安装 .deb：

```bash
sudo apt install ./PrimiGenius-<版本>-amd64.deb   # 自动拉取 podman 依赖
```

AppImage 需要系统已装 Podman 或 Docker：

```bash
sudo apt install podman
systemctl --user enable --now podman.socket
chmod +x PrimiGenius-<版本>-x86_64.AppImage
./PrimiGenius-<版本>-x86_64.AppImage
```

## 运行环境说明

- **引擎发现顺序**：`PRIMIGENIUS_CONTAINER_SOCKET` / `DOCKER_HOST=unix://...` 环境变量
  → `$XDG_RUNTIME_DIR/podman/podman.sock`（rootless Podman）
  → `/run/podman/podman.sock` → `/var/run/docker.sock`。
- 没有引擎在监听时，后端先尝试 `systemctl --user start podman.socket`，
  再以用户身份拉起 `podman system service`；系统已有的 Podman/Docker
  不会被 PrimiGenius 停止或删除，「重置运行环境」在 Ubuntu 上因此被禁用。
- 推荐 rootless Podman：容器内以 root 运行的分析工具写出的文件归属当前用户；
  用 Docker 时输出文件可能归属 root。
- 镜像加速（registry mirrors）写入 `~/.config/containers/registries.conf`，
  原文件首次会被备份为 `registries.conf.primigenius-backup`。
- **数据目录**（插件、日志、R 包库、输出、Java）：`~/.local/share/primigenius`
  （遵循 `XDG_DATA_HOME`，可用 `PRIMIGENIUS_DATA_DIR` 覆盖；
  插件目录可用 `PRIMIGENIUS_PLUGINS_DIR` 单独覆盖）。
  安装目录只读也没关系。
- **Java 插件**：优先用打包时放入 `build/jre8-linux.tar.gz` 的 Linux JRE，
  否则使用系统 Java（`JAVA_HOME` 或 PATH）。需要时：
  `sudo apt install default-jre`。注意部分老插件要求 Java 8，
  系统 Java 版本过高时可能不兼容，此时请提供 Linux 版 JRE 8 压缩包重新打包，
  或把 JRE 8 解压到 `~/.local/share/primigenius/java/jre`。
- **原生插件**：容器版插件（CLI / R 工具、工作流）与 Windows 版完全一致；
  原生 GUI 插件中的 `.exe/.bat` 是 Windows 程序，Ubuntu 上会明确报错，
  需要插件作者提供 Linux 版原生程序（`.sh` 或 Linux 可执行文件可直接运行）。
- **离线 R 环境**：打包时若 `runtime/r-environment/stage/` 下有离线包会一并带上；
  没有时应用通过容器引擎在线准备 R 环境（首次需要联网）。
- **更新**：Ubuntu 版不走 Windows 的应用内更新通道，
  升级方式是安装新版 .deb / 替换 AppImage；插件更新不受影响。

## 常见问题

- **提示 No container engine found**：`sudo apt install podman` 后执行
  `systemctl --user enable --now podman.socket`，再在「运行环境管理」里点启动。
- **Podman socket 权限错误**：确认当前用户能访问
  `$XDG_RUNTIME_DIR/podman/podman.sock`；用 Docker 时把用户加入 `docker` 组后重新登录。
- **界面空白/显卡问题**：`PRIMIGENIUS_GPU_MODE=software ./run-ubuntu.sh`。
- **后端起不来**：源码运行时确认 `PRIMIGENIUS_PYTHON` 指向装有
  `backend/requirements.txt` 的 Python；日志在
  `~/.local/share/primigenius/logs/`。
