# Nexus AI

Windows 桌面 AI 角色交互软件：多角色聊天、角色人格与模型绑定、**实时语音对话**、
长期记忆与虚拟生活模拟。

当前版本 **v0.2.3**：界面层与业务层均已打通，**11 个服务槽位全部真实接入**
（无 Mock 兜底），8 个导航页面全部可用，并通过端到端验收（数据跨重启存活 /
记忆进入 prompt / 退出无残留）。缺任何业务模块时仍可正常启动（Mock 兜底）。

界面导航：对话 · 记忆 · 关系 · 日记 · 时间线 · 人格调试器 · **实时语音** · 设置。

## 快速开始

### 1. 接上你自己的大模型

软件**启动时自动探测本机模型服务**（LM Studio / Ollama / llama.cpp / 任意
OpenAI 兼容端点），探测到就自动写好一条启用中的 Provider 配置，不用手填地址与模型 ID。

| 场景 | 做法 |
|------|------|
| 本地模型 | 启动你的模型服务（LM Studio 默认 `http://127.0.0.1:1234/v1`，Ollama 默认 `http://127.0.0.1:11434/v1`），软件会自动认出来 |
| 桌面端应用换了端口 | 也会被认出来——探测会扫描本机所有回环监听端口，用 OpenAI 兼容的 `/models` 响应形状确认"这确实是个模型服务" |
| 云端 API | 聊天页右上「⚙ 模型服务」→ 填地址 / API Key / 模型名 → 「保存配置」 |
| 之前配的服务已经没跑 | 启动时**自愈**：只改"指向本机且已经连不上"的地址，云端 Provider 永不被覆盖 |

### 2. 跑起来

```bash
# 推荐：可编辑安装（含开发依赖）
python -m pip install -e ".[dev]"

# 需要 HTTP（Provider 探活 / 流式聊天）
python -m pip install -e ".[http]"

# 语音输入 / 朗读（可选）
python -m pip install -e ".[voice]"

python main.py
```

或者直接用打包产物：`dist\NexusAI-<版本>\NexusAI.exe`。

### 3. 聊天、语音与图片

- **打字聊天**：左侧选角色 → 输入框回车发送。
- **自动朗读**（独立功能）：设置 → 语音交互 → 打开「自动朗读回复」，
  可调音色 / 语速 / 音量；给单个角色换声音：角色编辑对话框里设音色
  （**人物专属音色优先于全局默认**）。
- **实时语音对话**（另一个独立功能）：左侧「🎙 实时语音」→ 选好角色 →
  「▶ 开始语音对话」→ 直接对着麦克风说话，人物会听见并用声音回应；
  **人物说话时你可以随时插话打断**。
- **发图片给模型**：输入框左侧的「📎」选图（PNG/JPG/WEBP/GIF），
  附件会显示在输入框上方，随消息一起发给模型。
  ⚠️ 需要**支持视觉的模型**（Ollama：`ollama pull qwen2.5vl:3b`），
  用纯文本模型会明确提示"当前模型不支持图片"。

## 环境要求

| 项 | 版本 |
| --- | --- |
| Python | 3.12+（本机验证 3.14.3） |
| 图形 | PySide6 6.12 |
| 异步 | qasync 0.28（Qt 事件循环即 asyncio 循环） |
| 测试 | pytest 8+ / pytest-qt 4.4+ |

## 目录结构

```
src/nexus_ai/
├── core/        # 数据类、路径、日志、图标、平台适配（只依赖标准库）
├── db/          # SQLite 持久层 + 迁移
├── services/    # 业务服务：角色 / 聊天 / Provider / 语音 / 记忆 / 关系 / 日记 / 模拟
├── runtime/     # 装配与生命周期（ServiceRegistry / wiring）
└── ui/          # 界面层（PySide6 + MVVM，业务层禁止反向依赖）
```

架构铁律见 `docs/architecture.md`。

## 构建与发布

```bash
# 1. 环境自检（Python / 依赖 / 字体 / 数据目录 / 图标 / 无模型权重混入）
python tools/check_env.py

# 2. 一键构建：测试门禁 → 图标 → PyInstaller onedir → 冒烟
python tools/build_release.py
```

- 版本单源：`src/nexus_ai/__init__.py` 的 `__version__`（spec 与 check_env 均从此读取）
- 打包排除：tests/docs/packaging 与未使用的 PySide6 大模块（WebEngine/Pdf/Multimedia 等）；
  **不含任何本地模型权重**
- 语音栈（`sounddevice` + `vosk`）**进包**；`faster-whisper` 那条重装备选被排除
  （torch/ctranslate2/onnxruntime 近 800MB，Vosk 已覆盖中文场景）

## 测试

```bash
python -m pytest -q
# 当前基线：836 passed / 3 skipped / 2 xfailed

# 只跑界面与联调
python -m pytest tests/ui tests/integration -q
```

- `tests/audit`：契约同构、协议签名、分层铁律、线程/资源静态与运行时审计
- `tests/voice`：识别/朗读/打断的真实链路联调（缺依赖时 skip 并给安装指引）
- `tests/ui`：界面行为与布局回归（气泡裁切、滚动跟随、人物同步…）

## 文档

| 文档 | 内容 |
|------|------|
| `docs/architecture.md` | 分层、依赖方向、线程契约 |
| `docs/integration_status.md` | 各槽位装配状态与联调验收结果 |
| `docs/quality_report.md` | 已知问题清单（R-01 ~ R-09） |
| `docs/release_notes.md` | 版本发布说明 |
| `docs/settings_schema.md` | 设置项清单 |
| `src/nexus_ai/services/*/README.md` | 各业务模块的技术说明 |
