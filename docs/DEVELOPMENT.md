# pixiv-Prism 开发指南

本仓库包含以下主要部分，请始终在仓库根目录执行构建与测试命令：

- **根目录（`entry.cjs`、`shell-main.cjs` 等）**：Prism 桌面客户端主程序源码。统一入口为 `entry.cjs`（默认启动客户端主窗口 `shell-main.cjs`，传入 `--pixiv-gallery` 时加载内置图库）。
- **`prism-gallery/`**：基于 PicRand `v2.77.0` 深度改造的内置图库源码，其中 `prism-gallery/refboard-d2d/` 为 Direct2D 悬浮参考板 C++ 源码。
- **`scripts/` 与 `test/`**：依赖暂存、图库编译、图标生成、安装程序校验、离线单元测试及 Electron 集成测试脚本。

## 环境要求（Windows x64）

- **Node.js**：24.9 或更高版本（内置 `node:sqlite`）
- **npm**：随 Node.js 附带
- **CMake 3.21+** 与 **VS 2022 C++ Build Tools 或 MinGW-w64 x64 + Ninja**（用于编译参考板 `RefBoardHost.exe`）

## 从零安装与构建

在仓库根目录的 PowerShell 中依次执行：

```powershell
npm.cmd ci
npm.cmd run setup
npm.cmd ci --prefix prism-gallery --ignore-scripts
node scripts/stage-gallery.cjs
```

`node scripts/stage-gallery.cjs` 会自动完成以下工作，无需任何外部二进制发行包或预置图标：

1. 按 `prism-gallery/package-lock.json` 安装 6 个运行期依赖（`ag-psd`、`fs-extra`、`gifuct-js`、`koffi`、`sharp`、`trash`，全程 `--ignore-scripts`）。
2. 调用 CMake 编译 `prism-gallery/refboard-d2d` 得到 `RefBoardHost.exe`。
3. 按实际打入的运行期依赖动态生成 `.build/embedded-gallery/licenses/THIRD_PARTY.txt`。
4. 调用 `scripts/build-gallery.cjs` 生成 Prism 折纸图标 V3（`assets/pixiv.png`、`assets/pixiv.ico` 及图库图标）并编译图库前后端。

## 本地运行与测试

```powershell
npm.cmd run check
npm.cmd test
npm.cmd start
```

### 参考板编译与排错

使用 CMake 3.21 或更高版本。默认优先通过 vswhere 检测 Visual Studio 2022 的 x64 C++ 工具（安装“使用 C++ 的桌面开发”和 Windows SDK）。也可将 x64 MinGW-w64 的 g++、windres 和 Ninja 加入 PATH。只有 Visual Studio 生成器使用 `-A x64`。

运行 `node scripts/build-refboard.cjs` 可单独编译参考板。两个工具链分别使用 `prism-gallery/refboard-d2d/build/msvc` 和 `build/mingw`，输出为各自目录中的 `Release/RefBoardHost.exe`。修改后运行 `node scripts/stage-gallery.cjs`，它会先增量编译，再将当前产物复制到图库。旧版 resources 目录中的 EXE 不会被复用。

如需选择工具链，在 PowerShell 中设置 `$env:PRISM_REFBOARD_TOOLCHAIN = 'msvc'` 或 `'mingw'`，设为 `'auto'` 恢复自动检测。若 Visual Studio 缺少 SDK，请补装 SDK 或切换到完整的 MinGW 工具链。若报告找不到工具，使用 `Get-Command cmake,g++,windres,ninja` 检查 PATH。若移动过项目且 CMake 提示缓存路径不匹配，请先移走对应工具链的构建目录，再运行编译。

### 常用开发命令

- 仅修改 `prism-gallery/` 源码后，运行 `node scripts/build-gallery.cjs` 重新编译图库即可；修改编码或文案后可运行 `node prism-gallery/scripts/check-encoding.js` 检查源文件编码。
- 单独重新生成图标可运行 `node scripts/generate-prism.cjs`。
- 常规运行下所有图库性能/扫描/托盘调试日志默认关闭；排障时可临时设置环境变量 `PRISM_DEBUG_PERF=1` 开启。

### 集成测试

- 界面与下载集成测试：`npm.cmd run test:startup-ui`、`npm.cmd run test:navigation-ui`、`npm.cmd run test:download-ui` 与 `.\node_modules\.bin\electron.cmd scripts/test-source-integration.cjs`。
- 离线单元测试（`npm.cmd test`）和原生图像解码测试（`.\node_modules\.bin\electron.cmd scripts/test-native-images.cjs .build/win-unpacked/resources`）均在运行期动态生成所需测试图片，无需额外准备外部图片素材。
- 图库端到端测试（`node scripts/test-gallery.cjs`，默认使用 `.build/win-unpacked/Prism.exe`）：如需覆盖大样本滚动与预览测试，可通过环境变量 `PIXIV_TEST_IMAGES_DIR` 指定本地测试图片目录。

## 打包与发布

- **NSIS 安装包**：运行 `npm.cmd run dist:win` 生成 `Prism-Installer-<版本号>-x64.exe`（输出至 `.build/installer/`，可通过环境变量 `PIXIV_INSTALLER_DIR` 指定额外复制目录），随后运行 `node scripts/verify-installer.cjs` 校验 ASAR 内容、运行期依赖边界、安装模式标记与图标。
- **解包测试目录**：运行 `npm.cmd run pack:win` 输出解包后的运行目录至 `.build/win-unpacked/`（并启用 Windows LZX 压缩），用于本地调试打包态及运行 `scripts/test-native-images.cjs`、`scripts/test-gallery.cjs` 等集成测试。
- 当前构建默认未启用 Windows 代码签名。

## 贡献与合规说明

- 请勿提交本地构建产物（`.build/`、`node_modules/`）、生成图片/图标、用户会话数据或任何凭据。
- 许可、项目原创边界、上游修改记录与第三方依赖声明见根目录 [LICENSE](../LICENSE) 与 [NOTICE.md](../NOTICE.md)。

## Windows x86 兼容版

在 Windows x64 构建机上安装根目录和图库的开发依赖。将 i686 MinGW-w64（g++、windres，工具链安装目录建议不含空格）、Ninja、CMake 加入 PATH，或安装 VS 2022 的 Win32 C++ 工具及 SDK。执行 `npm.cmd run dist:x86`，输出位于 `.build/installer-ia32/`。构建时不要同时运行 x64 打包，两者共享前端编译目录。

兼容版固定 Electron 43.10.1 并核对发行包 SHA-256。图标由构建机的 sharp 生成，目标图库使用独立的 ia32 原生模块，参考板使用 Win32 或 i686 编译。回收站使用 Electron 的 shell.trashItem，避免启动仅有 x64 版本的 windows-trash.exe。验证脚本检查解包目录内 EXE、DLL 和 NODE 文件的 PE 架构。

[Electron 43 支持说明](https://www.electronjs.org/zh/blog/electron-43-0)指出 32 位支持计划于 2027 年 1 月结束。64 位系统推荐 x64。两版沿用同一应用 ID 和数据目录。

### x86 回归测试

```powershell
$dir = '.build/installer-ia32/win-ia32-unpacked'
& .build/electron-43.10.1-ia32/electron.exe scripts/test-native-images.cjs "$dir/resources"
node scripts/test-gallery.cjs "$dir/Prism.exe"
```
