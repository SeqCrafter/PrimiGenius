## PrimiGenius 1.2.7 · Ubuntu 24.04 LTS（x86-64）

**1.2.7 容器挂载修复版**。已下载旧版的用户请完全退出应用并重新下载安装。deb 用户可用下方命令 重新安装同版本，AppImage 用户请替换旧文件。

- 修复 runc 在只读目录中创建 `/tool_root/scripts` 挂载点失败的问题。FASTA Toolbox 等插件可在容器启动前准备好目录，插件文件仍以只读方式挂载。
- 任务日志会记录容器创建、启动和等待失败的原因，以及非零退出码，方便排查立即失败的任务。

提供 **AppImage** 和 **Debian 安装包**。两种格式任选其一。下载后可将安装包与 `SHA256SUMS` 放在同一目录，运行 `sha256sum --check --ignore-missing SHA256SUMS` 检查文件完整性。

### 这个版本有哪些变化

- 桌面端迁移到 Tauri 和 WebKitGTK，保留原有插件商店、自由市场、工作流和文件预览界面。外部链接及 GitHub 授权改用系统浏览器，移除了社区导航栏和内置浏览器。
- Rust 后端在 Linux 上直接连接当前用户的 Podman 服务，容器任务无需 WSL 或 Docker Desktop。
- 插件下载校验、市场访问和部分预览功能使用系统 Node.js。Java 插件调用系统 JRE，需要安装插件指定的 Java 版本和 Linux 启动器。
- 两种安装包来自同一次构建。发布前分别检查窗口显示及后端启动，并使用无根 Podman 测试签名插件的安装和运行。

### 方法一 · 安装 deb（推荐）

在下载目录打开终端，运行以下命令。安装后也可以从应用菜单启动 PrimiGenius。

```bash
sudo apt update
sudo apt install --reinstall ./primigenius-ubuntu_1.2.7_amd64.deb
systemctl --user enable --now podman.socket
primigenius-ubuntu
```

### 方法二 · 直接运行 AppImage

首次运行请先安装系统依赖。以后只需双击已授权执行的 AppImage，或执行最后一行命令。

```bash
sudo apt update
sudo apt install libfuse2t64 libwebkit2gtk-4.1-0 podman uidmap nodejs xdg-utils librsvg2-bin libsecret-tools poppler-utils
systemctl --user enable --now podman.socket
chmod +x PrimiGenius-1.2.7-x86_64.AppImage
./PrimiGenius-1.2.7-x86_64.AppImage
```

请用普通用户启动应用。若系统无法挂载 FUSE，可运行 `./PrimiGenius-1.2.7-x86_64.AppImage --appimage-extract-and-run`。若容器连接失败，运行 `systemctl --user status podman.socket` 和 `podman info` 检查服务。

### 使用范围

插件需要按需安装，首次拉取容器镜像需要网络。安装包不含离线 R 镜像，使用 R 功能需另行准备完整资源目录并设置 `PRIMIGENIUS_R_BUNDLE`。请勿让多个版本同时读写同一任务数据库。
