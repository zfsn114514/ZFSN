ffmpeg.wasm 单线程版（后台视频转码用）
====================================

文件来源：
- @ffmpeg/ffmpeg 0.11.6  → ffmpeg.min.js、046d0074eee1d99a674a.js
- @ffmpeg/core-st 0.11.1 → ffmpeg-core.js、ffmpeg-core.wasm、ffmpeg-core.worker.js

为什么用 core-st：
- 单线程核心，不依赖 SharedArrayBuffer，因此后台页面不需要 COOP/COEP 跨源隔离头。
- 多线程核心在普通页面会直接报 SharedArrayBuffer is not defined。

注意：
- 创建实例时必须显式传 mainName: "main"。
- fetchFile 必须传绝对 URL（相对路径会被 v0.11 误解析成 file://）。
- 转码在浏览器本地完成，视频不会上传到第三方转码服务；首次点击需加载约 24MB 核心。

许可证：MIT（见上游 ffmpeg.wasm 项目）。
