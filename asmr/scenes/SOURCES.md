# ZF ASMR 场景底图来源与授权

本目录存放 ASMR 场景系统的 12 张 16:9 底图（1600×900，WebP，单张 ≤ 200KB）。
除 `day-thunderstorm.webp` 为 AI 生成补齐外，其余 11 张均来自 Wikimedia Commons 上采用 CC BY / CC BY-SA 授权的实景照片。

- 检索与获取日期：2026-12-19（Wikimedia Commons API）
- 处理方式：下载 1920px 缩略图 → 居中（或按构图微调）裁切为 16:9 → 缩放至 1600×900 → WebP 有损压缩（无 EXIF）
- 授权要求：CC BY / CC BY-SA 素材必须保留署名（作者 + 授权名称 + 原始链接）；其中 CC BY-SA 素材为改编作品（裁切/缩放/转码），改编图继续按原版本 CC BY-SA 授权发布。若后续手动替换某张图，请同步更新本文件与 `manifest.json`。

## 底图清单

| 文件 | 场景 | 作者 / 来源 | 授权 | 原始页面 URL | AI 生成 | 备注 |
| --- | --- | --- | --- | --- | --- | --- |
| `day-sunny.webp` | 白天 · 晴 | Basile Morin（Wikimedia Commons） | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | https://commons.wikimedia.org/wiki/File:Sunny_green_paddy_fields_with_water_reflection.jpg | 否 | 蓝天白云下的绿色稻田与水面倒影，明亮晴朗 |
| `day-light-rain.webp` | 白天 · 小雨 | Triplec85（Wikimedia Commons） | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | https://commons.wikimedia.org/wiki/File:Nieselregen_in_Tauberbischofsheim_im_Januar_2023.jpg | 否 | 阴天湿漉漉的乡间步道，细雨蒙蒙 |
| `day-moderate-rain.webp` | 白天 · 中雨 | Gennady Grachev from Moscow, Russia（Wikimedia Commons） | [CC BY 2.0](https://creativecommons.org/licenses/by/2.0) | https://commons.wikimedia.org/wiki/File:Moscow,_Korovy_Val_Street,_rainy_day_(30302698243).jpg | 否 | 雨天城市街道，打伞行人与湿滑路面 |
| `day-heavy-rain.webp` | 白天 · 大雨 | Andre Carrotflower（Wikimedia Commons） | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | https://commons.wikimedia.org/wiki/File:Wet_%26_Wild_Main_Street,_Buffalo,_New_York_-_20220926.jpg | 否 | 暴雨中的城市街道，车辆溅起大片水花 |
| `day-thunderstorm.webp` | 白天 · 雷雨 | ZFSN / Doubao image_gen（文生图） | AI 生成，可手动替换 | https://aka.doubaocdn.com/s/siEL5kvP9y | 是 | AI 生成：白天积雨云、闪电与雨幕下的原野小镇 |
| `day-snow.webp` | 白天 · 雪 | LudwigSebastianMicheler（Wikimedia Commons） | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | https://commons.wikimedia.org/wiki/File:Snowfall_in_Germany,_Marburg_(1)_2016-02-26.JPG | 否 | 白天漫天飞雪，雪花落在枯枝上 |
| `night-sunny.webp` | 夜晚 · 晴 | G. Hüdepohl (atacamaphoto.com)/ESO（Wikimedia Commons） | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0) | https://commons.wikimedia.org/wiki/File:Starry_night_at_the_Atacama_Desert_coast_(gerd_huedepohl_9).jpg | 否 | 晴朗夜空下的海岸岩石与银河星野 |
| `night-light-rain.webp` | 夜晚 · 小雨 | Billie Grace Ward from New York, USA（Wikimedia Commons） | [CC BY 2.0](https://creativecommons.org/licenses/by/2.0) | https://commons.wikimedia.org/wiki/File:Rainy_Night_(31046988540).jpg | 否 | 夜晚城市小雨，湿润路面倒映楼宇灯光 |
| `night-moderate-rain.webp` | 夜晚 · 中雨 | Eden, Janine and Jim from New York City（Wikimedia Commons） | [CC BY 2.0](https://creativecommons.org/licenses/by/2.0) | https://commons.wikimedia.org/wiki/File:Broadway_Reflections_(50592572326).jpg | 否 | 夜晚雨中街口，路面彩色霓虹倒影 |
| `night-heavy-rain.webp` | 夜晚 · 大雨 | Alec Perkins from Hoboken, USA（Wikimedia Commons） | [CC BY 2.0](https://creativecommons.org/licenses/by/2.0) | https://commons.wikimedia.org/wiki/File:Caught_in_the_downpour_(6957841652).jpg | 否 | 夜里路灯下倾盆大雨，雨丝密集 |
| `night-thunderstorm.webp` | 夜晚 · 雷雨 | Maxime Raynal from France（Wikimedia Commons） | [CC BY 2.0](https://creativecommons.org/licenses/by/2.0) | https://commons.wikimedia.org/wiki/File:Port_and_lighthouse_overnight_storm_with_lightning_in_Port-la-Nouvelle.jpg | 否 | 夜晚海港栈桥上空闪电划破紫色雷云 |
| `night-snow.webp` | 夜晚 · 雪 | W.carter（Wikimedia Commons） | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0) | https://commons.wikimedia.org/wiki/File:Snow_under_a_street_lamp_in_Tuntorp_4.jpg | 否 | 夜晚路灯暖光下雪花纷飞 |

## AI 生成说明

- `day-thunderstorm.webp`（白天 · 雷雨）：公开授权图库中未找到合适的「白天 + 雷雨闪电」实景照片，使用本任务内的图片生成模型（Doubao image_gen / Seedream 5.5）生成，画面为写实摄影风格。
- 该图无第三方版权限制，可直接使用；如需完全实拍，可手动替换同名文件（建议 1600×900 WebP，≤200KB）并更新上表。
- 生成提示词：写实摄影风格：白天的雷雨天气实景。低压的深灰色积雨云覆盖天空，一道明亮的闪电从云层劈向远方地平线，远处可见密集的雨幕和被雨淋湿的绿色原野与低矮城镇轮廓，白昼阴天的自然天光，地面湿润反光，广角 16:9 横向构图，画面中没有人物、没有文字、没有水印，高细节，照片级真实感。

## 校验

- 12 张文件齐全，命名与 `asmr/js/scenes.js` 约定一致（`<period>-<weather>.webp`）。
- 尺寸均为 1600×900，单张最大 194.9KB（≤200KB），总量 2076.2KB（≤3MB）。
- 完整文件名映射见同目录 `manifest.json`。
