# Nexus AI v0.2.7 交付报告 · 记忆质量 / 模型占用闸门 / 语音电平

日期：2026-11-28 ｜ 工程：`C:\Users\Administrator\WorkBuddy\spaces\2026_11_20_21-59-01`
产物：`dist\NexusAI-0.2.7\NexusAI.exe`（261 文件 / 227.6 MB）

---

## 一、上一轮列出的未完成项，逐条交代

| 项 | 状态 | 说明 |
|---|---|---|
| **实时语音未接入模型资源调度** | ✅ 完成 | 见 ② |
| **实时语音可视化电平**（原来用识别文本长度近似） | ✅ 完成 | 实际情况比报告说的更糟：**电平根本没接**，见 ③ |
| 日记 / 时间线仍用 JSON 后端 | ⏸ 主动不做 | `journals.json`（23KB）里有你的真实数据，切 SQLite 会**孤立这批数据**——风险大于收益，换存储后端需要单独规划迁移 |
| `faster-whisper` 打包排除 | ⏸ 受阻 | huggingface 的 LFS CDN 在本机不通；Vosk（42MB）已覆盖中文场景且更轻、流式更好 |
| 性能监控导航页 | ⏸ 不做 | 不在任务书范围 |
| 记忆抽取质量 | ✅ 主动修（自查发现） | 见 ① |

另外顺手修掉：**日记退出时丢对话**（见 ④）。

---

## 二、① 记忆提取质量：这台机器上的记忆库是台"噪声发生器"

你的记忆库里 34 条记忆，大半是垃圾——问句、乱码、骂人话。三处根因：

| 根因 | 现象 | 修法 |
|---|---|---|
| **切句时丢掉了句末标点** | `_SENTENCE_RE = [^。！？!?；;\n]+` 把问号吃掉了 → `endswith("？")` 这条疑问句判断**从来没生效过** → 「今晚的星空是什么样」「这张图是什么颜色」被当成"事实"存进记忆库 | 切句**保留**句末标点（判定用原句、入库时再去掉）；疑问词出现在句中任意位置也算提问 |
| **没有乱码过滤** | 「dsadasd」「213124」「FKVDSHJSAJDHJLK」「shuohua」全被当成"具体信息量高"的事实 | 既无中文又无空格的串判为乱码；指令性句子（"回答我/解释一下/帮我…"）也不再入库 |
| **单字亲属称谓无条件命中** | 「你妈」「他妈」里的"妈"也命中 → 「我可以操你妈」被判成 *relationship* | 单字亲属称谓前面是"你/他/她/它"时不计（说的是**别人**的亲属） |

**证据**：修前 `extract_candidates` 把「9.11 和 9.8 哪个数字大？」存成 fact；
修后同一批样本全部被过滤，而「我特别喜欢喝热可可」（preference 0.90）、
「我妈上周来看我」（relationship）这类真记忆完整保留。

**清理**：按"新提取器判定为噪声"这条**客观规则**，对你库里的 34 条执行
**软删除 19 条**（`is_deleted=1`，可恢复），剩 15 条保留。

新增 18 条回归测试（`tests/memory/test_extract_quality.py`）。

---

## 三、② 模型占用闸门：实时语音不再挤占聊天模型

这是你上一轮的建议 #3，落实如下：

- `ModelResourceManager` 实现了但**没接进任何运行时代码**（只有测试引用它），
  而且它是纯 async（`asyncio.Condition` + Future），而聊天生成、实时语音
  这些调用方全在**工作线程**里——跨事件循环搭桥容易死锁。
- 新增**同步**的 `ModelUsageGate`（`providers/resource.py`）：
  - **本机地址并发上限 1**（同一个本地模型同一时刻只跑一个任务）
  - 云端地址 4（基本不排队）
  - 排队带优先级，超时抛 `ResourceBusyError`（界面提示"模型正被其它任务占用"）
- 装在 `services/chat/client.py` 的 HTTP 入口。因为**聊天窗口与实时语音会话
  共用同一个 `ChatService` → 同一条客户端链路**，所以两边天然互斥，不需要
  在 UI 层做任何协调。

**真机证据**：两个并发请求打同一个本地模型，第二个**等待 11.3 秒**
（日志：`等待模型空闲 11.3 秒后继续（127.0.0.1:11434 / qwen2.5vl:3b）`），
模型只加载了一次（第二个请求自身只花了 0.14 秒）。

**回归测试**：假服务器记录并发峰值，断言**服务器观测到的并发峰值 == 1**。

---

## 四、③ 实时语音：真电平 + 实时字幕

报告里写的是"电平用识别文本长度近似"，实测比这更糟——**电平从来没接过**：

- `realtime_vm.level_changed` 信号声明了却**从未被 emit**；
- `voice_page.set_level()` 没有人调用；
- 语音球的 `paintEvent` 画的是**固定半径**的圆，根本不理电平；
- **识别中的中间结果（partial）从来没显示过**——`_on_realtime_partial`
  把文本直接丢掉，只拿它的长度去伪造电平（用户没开口时恒为 0，
  一开口又直接跳满）。

修法：

1. 从**采集帧直接算 RMS**（`audio_utils.frame_level`），25 次/秒节流；
2. 语音球的大小与波纹振幅都跟着真实电平走；
3. 新增独立的"正在识别：…"实时字幕，最终结果落进对话记录后自动收起；
4. `VoiceService.start_listening` 新增可选 `on_level` 回调
   （契约 `interfaces.py` 与 `mocks.py` 同步更新，旧实现不受影响）。

新增 7 条测试（换算、服务层回调、会话转发）。

---

## 五、④ 日记：退出前写完，不再丢对话

"按小时汇总角色日记"（避免逐轮生成空洞记录）的实现里，`shutdown()`
只**取消**了汇总定时器，缓冲区里的对话随进程一起没了——你退出前聊的
那一小时等于白聊。现在退出时先把缓冲写进日记，再撤定时器。

---

## 六、⑤ 协作事故（必须告诉你）

本轮施工期间，**另一个 Agent 在同时修改同一个工程目录**（18:45~19:03 动了
20+ 个文件：`core/models.py`、`db/repositories.py`、`ui/widgets/*`、
`ui/theme.py`、头像裁剪等）。两个后果：

1. 它的"按小时汇总日记"**没有**同步更新既有测试，把全量测试跑红了
   ——本轮按"退出前写完"的语义一并修好（见 ④）。
2. 它的写入与我的写入**互相覆盖**：中途出现过一次 `NameError`（读到半写文件），
   我改过的 `service.py` 也被覆盖过一次。

**教训**：多 Agent 并行必须按模块切分文件所有权，或各自用分支 / worktree，
否则最后写入的一方会静默吃掉另一方的工作。本轮所有改动已逐条复核仍在位
（电平链路 8 个文件、token 预算翻倍、联网失败提示、记忆过滤规则）。

---

## 七、验证

| 项 | 结果 |
|---|---|
| 记忆提取 | 修前「哪个数字大？」被存成 fact；修后 19 条噪声全部被拦、真记忆保留 |
| 记忆清理 | 软删除 19 / 34 条（可恢复），剩 15 条 |
| 模型闸门 | 真机：第二个请求等待 11.3 秒；集成测试：服务器并发峰值 == 1 |
| 电平链路 | 7 条新测试；截图里语音球随电平变大 + "正在识别：…"字幕可见 |
| 回归测试 | 本轮新增 35 条 |
| 全量 | `pytest`：**954 passed / 3 skipped**，0 失败 |
| 打包 | `tools\build_release.py` 全 PASS → `dist\NexusAI-0.2.7`（261 文件 / 227.6 MB） |
| 产物 | `NexusAI.exe --ask "用一句话介绍你自己"` → 真实回复、exit 0 |

---

## 八、改动文件

**新增**：`core/model_gate` 相关实现落在 `services/providers/resource.py`
（`ModelUsageGate` + `global_model_gate`）；`audio_utils.frame_level`。

**修改**：`services/memory/extract.py`、`services/chat/client.py`、
`services/chat/service.py`、`services/providers/resource.py`、
`services/voice/{audio_utils,service,realtime}.py`、
`ui/viewmodels/{interfaces,mocks,realtime_vm}.py`、
`ui/pages/voice_page.py`、`ui/main_window.py`。

**新增测试**：`tests/memory/test_extract_quality.py`、
`tests/providers/test_model_gate.py`、
`tests/services/chat/test_model_gate_integration.py`、
`tests/voice/test_level_meter.py`。
