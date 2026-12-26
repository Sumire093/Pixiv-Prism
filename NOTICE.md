# pixiv-Prism 来源与许可

**pixiv-Prism** 是非官方 Windows 桌面客户端，与 pixiv 官方无隶属关系。服务名称、标志和用户作品的权利归相应权利人所有。本仓库不包含任何官方图标、用户作品、账号数据或登录凭据。

## 整体许可

Copyright (C) 2026 Sumire093

本项目整体依据 **GNU General Public License v3.0 or later（GPL-3.0-or-later）** 发布，详见根目录 [LICENSE](LICENSE)。本软件按“现状”提供，不提供任何明示或默示担保。

## 项目结构与代码归属边界

为便于审阅与合规核对，本项目明确区分原创桌面客户端与内置图库两部分的来源边界：

- **pixiv-Prism 桌面客户端主程序与工程工具链（本项目原创）**：根目录下的全部客户端模块、构建打包脚本与离线测试套件均由本项目独立编写，**不源自 PicRand**，包括但不限于：
  - 主进程入口、窗口管理与多窗口/置顶/多显示器尺寸位置记忆（`entry.cjs`、`shell-main.cjs`、`navigation-controls.cjs`、`window-pin.cjs`、`window-bounds.cjs`、`pixiv-taskbar.cjs`）；
  - 自定义无框顶栏、圆角内容框、卷轴式设置浮层菜单、统一弹窗与启动加载页（`titlebar.*`、`settings-menu.*`、`close-dialog.*`、`startup-*`）；
  - 原图下载、可选按画师/作品子目录自动整理、图片剪贴板/拖放缓存、网页右键直启参考板与网页缓存管理（`image-downloads.cjs`、`image-transfer*.cjs`、`refboard-launch.cjs`、`image-safety.cjs`、`web-cache.cjs`）；
  - Pixiv 作品来源 XMP 元数据无损读写、历史图片来源回填引擎与内置图库跨进程调度（`pixiv-xmp.cjs`、`pixiv-backfill.cjs`、`gallery-launch.cjs`）；
  - 独立构建、依赖暂存、图标生成、安装程序校验与自动化测试套件（`scripts/`、`test/`）。
- **内置图库（[prism-gallery/](prism-gallery/)，基于上游开源项目深度修改）**：仅 `prism-gallery/` 子目录基于上游 **PicRand `v2.77.0`** 源码修改而来，并针对桌面客户端集成、Pixiv 溯源、运行时依赖、安全性、性能与界面交互进行了系统性重构与裁剪。

## 内置图库来源与修改声明

**修改声明（2026-12-24 至 2026-12-26）**　本项目内置图库（[prism-gallery/](prism-gallery/)）基于 [SANS41478/Picrand](https://github.com/SANS41478/Picrand) `v2.77.0`（提交 `3259c8cc1df63268a0584bb5176d73d394e6d146`，标签对象 `d39cdbe629741c261a51b3a8f11c1c911c54f73b`）修改而来，保留上游版权声明 `Copyright (C) 2026 PicRand`。原始声明与许可全文见 [prism-gallery/LICENSE](prism-gallery/LICENSE)。

上游开源许可公开归档快照（Wayback Machine）：

- `v2.77.0` 许可证：<https://web.archive.org/web/20261224172105/https://github.com/SANS41478/Picrand/blob/v2.77.0/LICENSE>
- `v2.77.0` 源码树：<https://web.archive.org/web/20261224172134/https://github.com/SANS41478/Picrand/tree/v2.77.0>

以下为本项目在 PicRand `v2.77.0` 基础上对 `prism-gallery/` 所作的详细技术修改（均可直接对照仓库源码核验）：

### 1. 主程序集成与跨进程协同

- **单入口集成与进程托管**：图库不再作为独立桌面应用运行，而是由主程序 `entry.cjs` 通过 `--pixiv-gallery`、`--pixiv-folder`、`--pixiv-lifetime-pipe`、`--pixiv-parent-pid` 参数启动，与主程序共用同一 Electron 运行时，并接入默认下载目录联动。
- **命名管道生命周期与托盘协同**：在 `prism-gallery/src/main/index.ts` 中实现与主程序的命名管道通信，主程序退出时同步优雅关闭图库及关联参考板，主程序托盘可统一控制所有参考板的显示、隐藏与关闭；接入 `pixiv-taskbar.cjs` 统一 Windows 任务栏应用身份标识。
- **跨进程前台焦点移交**：点击「查看源作品」跳转回主程序时，图库主进程通过 `koffi` 调用 Win32 `user32.AllowSetForegroundWindow(pixivParentPid)` 将前台激活权限正式移交给主程序，配合主程序 `bringWindowToFront()` 解决 Windows 前台焦点锁导致主窗口被图库遮挡的问题。
- **多显示器安全窗口状态记忆**：接入共享模块 `window-bounds.cjs`（落盘至 `window-bounds.json`），记忆图库正常态窗口位置/尺寸与最大化状态；支持副屏断开后自动回中到可用工作区，并在构造无框窗口后补调 `setBounds()` 消除 Windows 隐形边框造成的重启尺寸漂移。

### 2. Pixiv 作品溯源、元数据与数据一致性

- **Pixiv 作品来源识别与直达跳转**：在 `prism-gallery/src/main/index.ts` 与 `ContextPanel.vue` 中接入 `pixiv-xmp.cjs`，支持从 JPEG/PNG XMP 元数据（优先）及常见文件名规则解析 Pixiv 作品 ID 与页码，在信息栏提供「查看源作品」入口直达主程序作品详情页。
- **历史图片批量来源回填**：新增 `prism-gallery/src/renderer/src/components/SourceBackfill.vue` 并对接 `pixiv-backfill.cjs` 及主进程 `pixiv-source-scan` / `pixiv-source-apply` 通道，支持单文件夹递归扫描、分页人工核对、进度回传与无损 XMP 写入（不重新压缩图片、不覆盖已有 Pixiv 来源），并在窗口关闭前安全中止进行中的任务。
- **文件改名追踪与事务对账**：新增 `prism-gallery/src/main/file-record.cjs` 与 `prism-gallery/src/main/image-index.ts`，通过 `fs.statSync(..., { bigint: true })` 提取 NTFS 设备号、文件 ID 与创建时间组合键 `file_key`，在全量扫描与目录监听合批更新时执行事务化 `reconcile()` 对账，保留改名后图片的收藏/评分/封面记录，防止异步缩略图回调“复活”已删除条目。
- **安全回收站删除二次校验**：新增 `prism-gallery/src/main/recycle-image.cjs` 与 `prism-gallery/src/renderer/src/recycle.ts`，调用回收站后通过 `lstat` 二次确认文件已移出磁盘才同步移除数据库记录，永不回退为永久删除，并向界面准确汇报删除失败计数。

### 3. 底层依赖重构与独立源码构建链

- **数据库引擎迁移至内置 `node:sqlite`**：移除上游第三方原生模块 `better-sqlite3`，在 `prism-gallery/src/main/database.ts` 中改用 Node.js 内置 `node:sqlite`（`DatabaseSync` 配合自定义 `GalleryDatabase.transaction()` 封装），并引入 `PRAGMA user_version` 架构版本号，避免每次冷启动重复执行冗余 `ALTER TABLE` 试探。
- **PSD 解码去 `node-canvas` 化**：改写 `prism-gallery/src/main/psd-worker.cjs` 与主进程加载逻辑，移除原生 `canvas` 依赖（及其附带的 Cairo/Pango 等底层动态库），改用 `ag-psd` 的 `initializeCanvas(undefined, createImageData)` 配合纯 JS `Uint8ClampedArray` 像素缓冲完成 PSD 渲染解码。
- **摆脱上游二进制发行包依赖**：重写 `scripts/stage-gallery.cjs` 与 `scripts/build-gallery.cjs`，将运行期生产依赖收敛至 6 个包（`ag-psd`、`fs-extra`、`gifuct-js`、`koffi`、`sharp`、`trash`），直接基于本地 `prism-gallery/package-lock.json` 暂存依赖，从 `prism-gallery/refboard-d2d/` CMake 源码本地编译 `RefBoardHost.exe`，并按实际打入的运行期包动态生成 `THIRD_PARTY.txt`。
- **独立品牌与程序化图标**：新增 `scripts/generate-prism.cjs` 在构建时程序化生成 Prism 折纸图标 V3，更新窗口标题、菜单及 `crashReporter` 标识为 `Prism`，清理上游图标资产与旧品牌残留。

### 4. 安全加固与运行期性能优化

- **全量 IPC 来源校验与文件读取收窄**：在 `prism-gallery/src/main/index.ts` 中通过 `ipcMain` 包装器为全部 143 个 `handle`/`on` 通道统一强制执行 `isGallery(event)` 校验（仅放行图库主窗口主框架请求）；限制 `read-file-buffer` 等接口仅允许访问受支持图片格式的绝对路径。
- **剪贴板操作异步化与特殊字符防护**：将 `copy-files-to-clipboard` 与 `read-clipboard-files` 由阻塞主进程的同步 `execFileSync` 重写为异步 `execFile`，使用 PowerShell `-EncodedCommand`（UTF-16LE Base64）配合 UTF-8 JSON Base64 编解码传递路径列表，消除复制/粘贴时的界面冻结，防止特殊字符路径导致的命令解析异常。
- **消除系统级全局快捷键劫持**：移除上游 `globalShortcut.register("F12")` 与 `CommandOrControl+Shift+I` 全局热键注册，改为仅在非打包开发环境下于图库窗口局部 `before-input-event` 生效，不再抢占其他 Windows 应用快捷键。
- **关闭常驻调试探针与日志/临时文件治理**：将内存、性能、心跳、扫描计时、超大目录与托盘调试日志（`memory-probe.log`、`perf-probe.log`、`scan-timing.log`、`refboard-tray.log`、`picrand-oversize-debug.log`）统一收口至 `PRISM_DEBUG_PERF=1` 开关（常规运行零调试日志落盘）；为错误日志（`crash-guard.log`、`thumbnail-errors.log`）加入 1 MB 上限截断；移除 `GalleryCanvas.vue` 空转 60Hz `requestAnimationFrame` 探针与主进程 30 秒定时强制 `global.gc()`；启动与退出时自动清理临时帧目录 `picrand-frames`；静默处理无框窗口的无效 `setTitleBarOverlay` 调用告警。
- **预览加载与信息栏重排优化**：滚动阶段采用 600px 缩略图降级并在停滚约 300ms 后平滑恢复原图，收放右侧信息栏时保留当前预览层并在动画结束后分批升级，减轻大库浏览重排抖动。

### 5. 界面视觉重塑与交互体验增强

- **统一桌面客户端视觉体系**：重构 `App.vue`、`TopBar.vue` 与 `SettingsPanel.vue` 的主题令牌（`--chrome-bg`、`--content-bg`、`--frame-border-color`、`--win-btn-*`），移除与 `[data-theme]` 冲突的旧内联样式覆盖；将顶栏调整为与 Prism 主程序一致的 `#fafafa` 灰色顶栏、`#dcdcdc` 细分割线与 `10px` 圆角矩形内容区（`.gallery-content-frame`）；统一右侧 5 枚控制键（信息栏切换、置顶、最小化、最大化/还原双态、关闭）的图标比例、圆角悬停反馈与步距；统一各弹窗圆角令牌。
- **弹窗与菜单过渡动效体系**：在 `App.vue` 及 9 个子组件中为图库全部 15 处模态弹窗统一接入 `<Transition name="modal-pop">` 弹出（`90% → 100%` 缩放与 `80% → 100%` 渐显）及快速微缩退场（`100% → 92%`）动效；在 `TopBar.vue` 中为排序下拉二级菜单新增与主程序设置菜单一致的自上而下卷轴展开/自下而上收起动效（`<Transition name="sort-scroll">`）及 `aria-expanded` 状态，并完整支持 `prefers-reduced-motion` 无障碍降级。
- **仪表盘「图片」快捷聚合浏览**：为首页仪表盘「图片」统计项补充交互（`GalleryCanvas.vue`、`TopBar.vue`、`i18n.ts` 及多语言包），点击可直接聚合打开全部已添加文件夹中的图片，同时完善多目录降级单目录时的状态维护与英文回退文案。

### 6. 面向客户端定位的功能裁剪

- 移除上游独立打包与图标构建脚本（`electron-builder.yml`、`apply-icon.cjs`、`gen-icon.js`、`dist` 脚本）；
- 移除 CLIP 离线识图与模型下载脚本；
- 移除 Steam 集成、商店推广外链与宣传素材；
- 移除在线以图搜图功能；
- 移除本地视频格式支持与视频处理流程，将受支持格式收敛为 `prism-gallery/src/main/image-formats.json` 定义的 13 种图像格式（`.jpg`、`.jpeg`、`.png`、`.gif`、`.bmp`、`.webp`、`.tiff`、`.tif`、`.avif`、`.svg`、`.psd`、`.heic`、`.heif`）。

## 第三方运行时依赖

执行 `node scripts/stage-gallery.cjs` 时，构建脚本会遍历实际打包进入图库的运行期 `node_modules`，自动生成 `.build/embedded-gallery/licenses/THIRD_PARTY.txt`，并在构建产物中附带 `sax` 许可声明（`licenses/sax.txt`）。

分发二进制安装包时，请同时保留以下第三方组件声明与对应源码获取说明：

- **Electron / Chromium**：随安装包根目录自带 `LICENSE.electron.txt` 与 `LICENSES.chromium.html`。
- **`@img/sharp-win32-x64`（`sharp` / `libvips`）**：遵循 `Apache-2.0 AND LGPL-3.0-or-later`，其动态链接的 `libvips` 源码可从 <https://github.com/lovell/sharp> 与 <https://github.com/libvips/libvips> 对应版本标签获取。
- **其他运行期依赖**（如 `koffi`、`trash`、`ag-psd`、`fs-extra`、`gifuct-js` 等）汇总于图库的 `licenses/THIRD_PARTY.txt`。
- 主程序的 **sax** 许可单独保存在 `licenses/sax.txt`。两份文件均位于安装目录的 `resources/prism-gallery/` 下。
