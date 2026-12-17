# PrimiGenius Tauri / Ubuntu（预览）

此分支以 Rust 后端 1.2.7 为基础。Ubuntu 桌面包用系统 WebKitGTK，不包含 Electron/Chromium、WSL 安装器、内置 Libpod 或桥接二进制。内置浏览器已移除，项目文档交给系统浏览器。旧 Windows 构建入口仍在分支里，不用于 Ubuntu 包。

## 构建与使用

从 Ubuntu 24.04 构建。依赖 Rust/Cargo、Node/npm、C 编译器，以及 GTK/WebKitGTK 开发库：

```sh
sudo apt install build-essential libwebkit2gtk-4.1-dev libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev podman xdg-utils
systemctl --user enable --now podman.socket
npm exec --yes --package=@tauri-apps/cli@2.13.1 -- tauri build --bundles deb -- --locked
sudo apt install ./src-tauri/target/release/bundle/deb/*.deb
```

不需要 npm 安装原项目的 Electron 依赖。Actions 生成 CI artifact，不自动打标签或创建 Release。开发时可先运行 `bash build/prepare_tauri_backend.sh`，再运行 `npm exec --yes --package=@tauri-apps/cli@2.13.1 -- tauri dev`。

应用使用当前用户的 Podman Unix socket，不启动、停止或重置系统服务，也不默认退回有更高权限的系统 socket。调试可用绝对路径 `PRIMIGENIUS_CONTAINER_SOCKET`。数据使用 Tauri 的用户数据目录，亦可设置 `PRIMIGENIUS_DATA_DIR` 指向另一个专用目录。旧 Ubuntu 版的数据不自动迁移，请先备份，不要让两个版本共用任务数据库。

## 功能边界

预览壳保留本地安装插件、运行普通容器 CLI 插件、任务取消、历史日志和分块文本/表格预览。复杂动态参数、R/Java、工作流画布、在线插件商店、IGV/3D/PDF 导出尚未迁移；不要把本分支当成完整功能替换。请只安装信任的插件。Tauri 私有命令映射到有限的本地 Rust API，不给页面通用 shell 或 HTTP 代理权限。

Ubuntu 验收：安装产物、以普通用户连接 rootless Podman，安装可信 CLI 插件，跑通镜像拉取和包含空格/中文的输入输出路径，检查取消、日志、重启后历史、表格分页。另启动无归属标签的容器，确认退出不会停止它。桌面内存、冷启动、安装总占用应与同功能构建实测，不能用包名或框架推断。
