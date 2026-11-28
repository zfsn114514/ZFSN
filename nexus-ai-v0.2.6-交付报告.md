# Nexus AI v0.2.6 交付报告 · 联网搜索 + 深度思考

日期：2026-11-28 ｜ 工程：`C:\Users\Administrator\WorkBuddy\spaces\2026_11_20_21-59-01`
产物：`dist\NexusAI-0.2.6\NexusAI.exe`（260 文件 / 227.5 MB）

---

## 一、结论

上一轮只做到一半的**联网搜索**与**深度思考**，本轮全部落地，并且**在打包产物上**
用真实本地模型跑通（不是 dev 模式、不是桩）。两个能力都由用户在
「设置 → 聊天 → 对话生成」里自行开关。

| 能力 | 开关 | 状态 |
|---|---|---|
| 联网搜索 | `chat.web_search` | ✅ 模型自发发起 `web_search`，回复引用真实搜索结果 |
| 深度思考 | `chat.deep_thinking` + `chat.thinking_effort` | ✅ 推理过程单独采集、可展开、落库 |

---

## 二、逐项根因与修法

### ① 联网搜索没生效（设置开着，请求里永远是 False）

- **根因**：`_run_generation` 从 defaults resolver 合并参数时只拷了
  `base_url / model / temperature / max_tokens`，把 `web_search`、`deep_thinking`
  丢掉了 —— 设置显示开着，请求里恒为 False。
- **修法**：合并时带上这两个开关；新增回归测试
  `tests/services/chat/test_service.py::test_resolver_switches_reach_the_request`
  （已验证：临时抽掉修复会让它变红）。

### ② 联网搜索失败被静默降级（用户以为搜了，其实没搜）

- **现象**：模型不支持工具调用 → 服务端 400 → 服务层只写日志就继续，
  界面上还是一句"好的，我来查一下…"。
- **根因**：`_run_web_search` 的 except 分支只 `logger.info` + `return ""`。
- **修法**：新增 `_web_search_notice()`，失败时把可操作提示作为**回复的第一段**
  发给用户："⚠️ 本次**没有联网**：当前模型不支持工具调用（does not support tools）。
  可在「设置 → Provider」换成支持工具调用的模型（例如 qwen2.5:3b）"。
  新增回归测试 `tests/services/chat/test_web_search_notice.py`。

### ③ 默认模型挑到视觉模型 → 联网搜索一次都跑不起来

- **根因**：模型列表顺序由服务端决定（Ollama 是"最近使用优先"），实测常常把
  `qwen2.5vl:3b` 排最前；而 **Ollama 的视觉模型不支持工具调用**。
  旧代码直接 `server.models[0]`。
- **修法**：新增 `pick_default_model()`（`providers/service.py`）——
  跳过嵌入/重排/语音/审核类模型与视觉类模型（名字含 `vl` / `vision` / `llava`），
  再取第一个。新增 10 条单测。

### ④ 深度思考时正文被截成空 / 残句

- **现象**：带人设的推理模型，光推理就写 3000~6800 字（≈1000~1700 token），
  而 `max_tokens` 同时装"推理 + 正文"，正文被挤没。
- **实测**：`reasoning_effort=high` + `max_tokens=2048` 时 `content=0`；
  同一问题裸模型（不带人设）能正常出正文。
- **修法**：深度思考时预算翻倍（设置里的数值当"正文预算"，推理再拿一份，
  上限 32768）；正文仍为空时保留原有"关推理重试"兜底。
  新增回归测试 `test_deep_thinking_doubles_the_token_budget`。

### ⑤ 进程退出时 `Windows fatal exception: access violation`

- **根因**：后台"自动接入本地模型"线程是 **daemon**，解释器收尾时它还卡在
  `socket.connect` 里；CPython 3.14 会先清空模块状态再让线程继续跑 → use-after-free。
- **修法**：
  1. 线程改**非守护**（模块清理之前会被 join）；
  2. 用 `threading._register_atexit` 提前置停机信号（实测它在非守护线程 join
     **之前**执行，因此探测线程能立刻收手）；
  3. `shutdown_services()` 显式收尾（保留项目既有契约
     `tests/qa/test_performance.py::test_no_non_daemon_threads_after_shutdown`）。
- **注意**：停机信号是全局的，显式关停后必须 `resume_discovery()` 恢复，
  否则同一进程里后续装配全都探不到服务（这正是中途一次全量测试挂掉的原因）。

### ⑥ 启动级缺陷：`_try_registry` 对第三方 registry 硬导入

- **根因**：`_try_registry()` 里写死 `from nexus_ai.runtime.registry import SLOT_CONVENTIONS`，
  而这行代码自己的注释就写着"第三方 registry 实现可能只接受零参调用"。
  第三方 / 测试替身没有这个名字 → ImportError 把启动整个带崩，
  而且错误信息指向一个"存在"的模块，极难排查。
- **修法**：改为从**已经拿到的模块对象** `getattr(module, "SLOT_CONVENTIONS", None)`。

### ⑦ CLI `--ask` 抢跑

- **根因**：后台自动接入还没跑完，CLI 就发消息 → "尚未配置模型服务"。
- **修法**：新增 `bootstrap.wait_for_auto_provider()`，CLI 自检先等它结束。

---

## 三、验证证据

| 项 | 结果 |
|---|---|
| 产物·联网搜索 | `NexusAI.exe --ask "帮我查一下今天上海的天气…"` → 日志出现 `联网搜索：角色 … 查询「上海 今天 天气」`，回复引用真实结果 |
| 产物·深度思考 | 同一命令开思考 → 思考过程 **7979 字**（用户真实库 · 白桃） |
| 产物·退出 | `NexusAI.exe --smoke-exit 12` 连跑 3 次：exit 0、日志无 access violation |
| 用户真实环境 | 白桃 + 用户自己的 `settings.json`（两个开关都开着）→ 两项**同时**生效 |
| 裸模型对照 | 同一问题 + 同一人设，裸模型 4/4 答对（"9.8 更大"）→ 确认请求构造无误 |
| 单测 | 新增 19 条（默认模型挑选 10 + 联网提示 4 + 停机 4 + 思考预算 1） |
| 全量 | `pytest`：**918 passed / 3 skipped**，0 失败 |
| 打包 | `tools\build_release.py` 全 PASS → `dist\NexusAI-0.2.6` |

---

## 四、改动文件

**新增**

| 文件 | 作用 |
|---|---|
| `src/nexus_ai/services/search/{backend,web,service,__init__}.py` | 搜索后端（Bing CN HTML 解析 + 结果格式化） |
| `src/nexus_ai/services/chat/tools.py` | `web_search` 工具 schema、tool_calls 分片拼装 |
| `tests/services/providers/test_discovery_shutdown.py` | 停机与"不留悬空线程"回归 |
| `tests/services/providers/test_pick_default_model.py` | 默认模型挑选规则 |
| `tests/services/chat/test_web_search_notice.py` | 联网失败必须对用户可见 |

**修改**

| 文件 | 改动 |
|---|---|
| `src/nexus_ai/services/chat/client.py` | `think` / `reasoning_effort` / `tools` 入 payload；`on_thinking` 回调；tool_calls 累积 |
| `src/nexus_ai/services/chat/service.py` | 工具循环、搜索上下文注入、联网失败提示、思考预算翻倍 |
| `src/nexus_ai/services/providers/discovery.py` | 停机信号、共享线程池关闭 |
| `src/nexus_ai/services/providers/service.py` | `pick_default_model()` |
| `src/nexus_ai/services/settings/schema.py` | `chat.web_search` / `chat.deep_thinking` / `chat.thinking_effort` |
| `src/nexus_ai/runtime/wiring.py` | 把三个设置映射进请求参数 |
| `src/nexus_ai/ui/pages/settings_page.py` | 两个开关 + 思考强度下拉 |
| `src/nexus_ai/ui/widgets/message_bubble.py` | 思考过程可展开（带高度上限与内部滚动） |
| `src/nexus_ai/ui/widgets/chat_area.py` | 思考块插入与高度重排 |
| `bootstrap.py` | 后台探测线程生命周期、`wait_for_auto_provider()`、registry 硬导入修复 |
| `main.py` | `--ask` CLI |

---

## 五、已知限制

1. **搜索后端只有 Bing CN**：DuckDuckGo 的 html / lite 端点在本机返回反爬页，
   已排除。搜索质量取决于 Bing 的中文索引。
2. **联网搜索需要模型支持工具调用**：Ollama 上 `qwen2.5:3b` 可用；
   视觉模型（`qwen2.5vl`）不支持，会明确提示而不是假装搜过。
3. **深度思考依赖模型本身**：本机可用 `deepseek-heretic` / `sushi-coder` /
   Qwen3.5；`qwen2.5:3b` 本身不产生推理段（推理为 0 字，属模型特性）。
4. `faster-whisper` 打包时排除（huggingface 的 LFS CDN 在本机不通），
   语音识别走 Vosk，不受影响。

---

## 六、用户数据

- 5 个角色全部保留（林小葵 / 阿尔法 / 老王 / 星尘 / 白桃），白桃的模型绑定未动。
- Provider 保留 4 个（删掉一个自动接入产生的重复" Ollama（本地）"）：
  Ollama（本地）/ DS / QU / Ollama（本地·视觉）。
- 联调产生的 20 条测试消息与 2 张测试图已清理（真实对话 303 条完整保留）。
- `settings.json`：两个新开关已开；并把上一轮联调留下的**坏朗读配置**
  （`tts_backend=model` + 无 scheme 的地址 `127.0.0.1:8000`）改回本机引擎，
  音色换成中文的 `Microsoft Huihui Desktop`，首字节超时 10s → 120s
  （本地模型冷加载实测 33s）。
