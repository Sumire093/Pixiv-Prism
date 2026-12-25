# Prism 图库（基于 PicRand 2.77.0 修改）

本目录是 **pixiv-Prism** 内置的 **Prism 图库** 子项目源码，基于开源项目 [SANS41478/Picrand](https://github.com/SANS41478/Picrand) `v2.77.0`（commit `3259c8cc1df63268a0584bb5176d73d394e6d146`）修改而来。

- **上游版权声明**：`Copyright (C) 2026 PicRand`
- **许可证**：GNU General Public License v3.0 or later，全文见 [LICENSE](LICENSE)
- **修改记录与来源说明**：见根目录 [NOTICE.md](../NOTICE.md)

## 与上游版本的差异

本修改版已接入 Prism 主程序的下载目录、窗口与托盘生命周期，增加 Pixiv 作品来源 XMP 读写、历史来源回填与源作品跳转，改用 Node.js 内置 `node:sqlite` 与纯 JS PSD 像素缓冲解码，并移除了独立应用打包入口、CLIP 识图、Steam 集成、以图搜图与本地视频处理等功能。

## 使用与构建

请直接从项目根目录构建与运行，详见：

- [使用说明](../README.md)
- [开发指南](../docs/DEVELOPMENT.md)
