# PrimiGenius 1.2.7 · Tauri / Ubuntu

目标是保留 **原版界面和业务功能**，而不是用简化壳替换它。构建直接使用原来的 `src/index.html`、CSS、主渲染器、插件商店、自由市场、工作流、CLI/R 表单和预览模块。Ubuntu 导航不再显示 Community（社区交流）一栏；通用内置浏览器不打包，外部链接与 GitHub 授权交给系统浏览器。

Ubuntu 使用系统 WebKitGTK、Rust 后端和 rootless Podman，不打包 Electron、Chromium、WSL 或 Windows 安装程序。原版依赖 Node 的部分（插件下载校验、GitHub 自由市场、文件预览 worker）暂由 Ubuntu 系统 Node.js 的本地子进程承担；不捆绑 Node 或浏览器。它只接收带随机会话凭据的本地请求，不开放通用执行命令，GitHub 凭据用桌面 Secret Service 保存。

## 构建

```sh
sudo apt install build-essential libwebkit2gtk-4.1-dev libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev librsvg2-bin libsecret-tools podman xdg-utils
systemctl --user enable --now podman.socket
npm ci --ignore-scripts --no-audit --no-fund
npm exec --yes --package=@tauri-apps/cli@2.13.1 -- tauri build --bundles deb -- --locked
sudo apt install ./src-tauri/target/release/bundle/deb/*.deb
```

数据默认在 Tauri 用户数据目录。不要让旧 Windows/Electron 或 Ubuntu 版本共用活动任务数据库。调试可用 `PRIMIGENIUS_DATA_DIR` 指向独立数据目录。可用 `PRIMIGENIUS_CONTAINER_SOCKET` 指定其他当前用户可访问的 Unix socket。

### Java 插件

Ubuntu 使用系统 JRE，不解压 Windows Java。安装插件要求的 Java 版本（GUI 插件须使用非 headless 的 JRE）；可以通过 `JAVA_HOME` 或 `PRIMIGENIUS_JAVA_HOME_8` 等版本变量选择运行时。只有 Windows 启动器的插件仍需 Linux 构建，不能直接运行 `.exe`。支持插件以 `launch_command_linux` 指定 Linux 启动器。

### R 运行时

离线 R 镜像和许可证归档不在公开源代码中。保持主安装包轻量，可以把**已校验的完整 R 资源目录**用 `PRIMIGENIUS_R_BUNDLE` 交给应用。需要构建包含离线镜像的发行包时，通过 `PRIMIGENIUS_R_BUILD_BUNDLE` 指向完整资源目录；构建脚本有 SHA256 验证。Ubuntu 构建镜像的入口是 `python3 build/build_r_environment.py --build --output /path/to/new-r-bundle`，不走 WSL。R 真正安装、包管理及运行插件仍需在 Ubuntu 有效镜像上验收。

## 验收状态

此分支是原版体验的迁移候选，不能以「打包成功」替代「全功能一致」。GitHub Actions 检查原版商店的浏览/安装按钮和条件表单，使用实际发布的签名 ZIP 验证 FASTA Toolbox 安装，验证 Rust API 同源安全限制，并启动打包的 WebKitGTK 应用。

发布前仍须在真实 Ubuntu 桌面逐项验收：FASTA 的输入文件选择、实际 Podman 运算、结果和日志；R 包安装及 R 脚本；镜像管理、任务取消与异常恢复；工作流保存/重开与串联；GitHub 账号、自由市场的安装和发布授权；高级预览与矢量编辑/导出。不要把未验收的项目标为通过。
