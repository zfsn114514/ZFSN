# Nexus AI 第二阶段交付报告

> 版本：**v0.2.3** · 日期：2026-11-22 · 项目：`C:\Users\Administrator\WorkBuddy\spaces\2026_11_20_21-59-01`
> 产物：`dist\NexusAI-0.2.3\NexusAI.exe`（221 文件 / 197.5 MB）

---

## 一、修改过的文件与功能说明

### 新增

| 文件 | 作用 |
|------|------|
| `src/nexus_ai/core/winproc.py` | Windows 子进程**无控制台窗口**启动（`CREATE_NO_WINDOW` + `SW_HIDE`）；原生标题栏**深色**（DWM 沉浸式暗色） |
| `src/nexus_ai/core/icons.py` | 应用图标定位与加载（`assets/nexus.ico`，开发/产物一致） |
| `src/nexus_ai/core/ports.py` | 枚举本机监听端口（Provider 包不得 import 进程类模块，故下沉到 core） |
| `src/nexus_ai/assets/nexus.ico` | 正式应用图标（16/32/48/64/128/256 多尺寸） |
| `src/nexus_ai/services/voice/realtime.py` | **实时语音会话**：VAD→STT→LLM→断句→TTS→播放 + 打断（不依赖 Qt） |
| `src/nexus_ai/ui/pages/voice_page.py` | **实时语音对话页**（状态动画球 + 对话记录 + 开始/停止/退出） |
| `src/nexus_ai/ui/viewmodels/realtime_vm.py` | 实时语音 ViewModel（把会话回调 marshal 到 GUI 线程） |
| `tests/ui/test_character_sync.py` | 人物同步回归（8 条） |
| `tests/voice/test_realtime.py` | 实时语音会话回归（13 条：断句/打断/状态机/错误） |

### 修改

| 文件 | 改动 |
|------|------|
| `services/voice/tts.py` | `TTSOptions`（音色/语速/音量）+ `list_voices()`；SAPI 脚本支持选音色与 Rate/Volume；PowerShell 改用无窗口启动 |
| `services/voice/service.py` | `speak(text, voice=, rate=, volume=)`；`list_voices()`；`tts_available()`；`start_listening(..., continuous=True)` 持续聆听；持续模式 30 分钟上限 |
| `services/voice/asr.py` | Vosk 模型目录自动匹配（`vosk-model*`）；共享模型目录查找顺序；`normalize_cjk_spacing()` 去掉中文词间空格 |
| `services/providers/discovery.py` | 回环端口扫描（识别任意端口上的模型服务）；401 二次确认；按端口缓存 + 共享线程池 |
| `services/providers/service.py` | `auto_configure_local` **自愈**（本地地址失效时改写；云端 Provider 永不动） |
| `services/characters/service.py` | `created_at/updated_at` 改用 ISO-8601（原先写 "HH:MM"，与已有 ISO 混排导致列表排序错乱） |
| `services/settings/schema.py` + `__init__.py` | 新增 `voice.tts_voice / tts_rate / tts_volume` |
| `core/models.py` + `ui/viewmodels/interfaces.py` | `Character` 增加 `voice_name / voice_rate / voice_volume` |
| `db/schema.sql` + `db/repositories.py` + `db/migrations.py` | `characters` 增三列；**v6 迁移**给老库补列；读写语音字段 |
| `ui/main_window.py` | 人物创建/删除广播给五个模块；自动朗读用**人物专属音色**；新增实时语音页与导航；深色标题栏 + 图标 |
| `ui/pages/chat_page.py` | 移除「清空对话」入口；新增「⚙ 模型服务」；角色编辑接入语音服务；状态药丸**先订阅再取当前值** |
| `ui/pages/settings_page.py` | 朗读音色/语速/音量 + ▶试听 + ■停止播放；自动朗读开关生效 |
| `ui/dialogs/character_editor.py` | 每个角色的**专属音色/语速/音量** |
| `ui/widgets/voice_panel.py` | 显示语音不可用的**真实原因**；新增「🔇 停止朗读」 |
| `ui/widgets/chat_area.py` | 滚动跟随修复（`_follow` 状态 + 延迟贴底 + 按真实宽度重排气泡） |
| `ui/theme.py` | 滚动条完整样式（groove/handle/箭头）；`:focus` 与 `:focus-visible` 分离，消除白色焦点框 |
| `ui/viewmodels/mocks.py` | Mock 语音服务对齐新契约（`speak` 参数、`list_voices`、`continuous`） |
| `ui/viewmodels/interfaces.py` | `VoiceService` 契约扩展；`Character` 语音字段 |
| `packaging/nexus_ai.spec` | 语音栈进包（vosk + sounddevice + 原生 DLL）；`assets` 打包；排除 whisper 重装备选 |
| `packaging/make_icon.py` | 图标输出到 `src/nexus_ai/assets/` |

---

## 二、每项问题的根本原因与修复方案

| # | 现象 | 根本原因 | 修复方案 |
|---|------|----------|----------|
| ① | 聊天时弹出黑色 PowerShell 窗口 | GUI 程序**没有控制台**，子进程默认**新开**一个控制台 | `core/winproc.py` 统一 `CREATE_NO_WINDOW` + `STARTUPINFO/SW_HIDE`，TTS 与 netstat 都走它 |
| ② | 窗口图标是默认图标、标题栏是白色 | 从未设置 `windowIcon`；图标只在打包期存在；Windows 浅色主题 | 图标落到 `assets/` 并在运行时加载；DWM `DWMWA_USE_IMMERSIVE_DARK_MODE` 把**原生**标题栏变深色（不用无边框，保住系统窗口管理） |
| ③ | 滚动条像"没做" | QSS 只写了 `handle`，`groove`/`add-line`/`sub-line` 没写全 → Windows 浅色底槽漏出来 | 补全滚动条全套样式；滚动区视口一并压暗；悬停/拖动提亮 |
| ④ | 点击后文字周围有白色边框 | 样式没接管焦点框绘制，Qt 退回画原生 focus rect | `:focus`（鼠标）与 `:focus-visible`（键盘）分开：鼠标只剩选中反馈，键盘保留品牌色描边 |
| ⑤ | 右上角有「清空对话」 | 入口直接挂在聊天页头 | 移除按钮与相关视觉元素；**底层 `clear_history` 与会话/历史管理能力保留** |
| ⑥ | 没有实时语音对话 | 只有一次性语音输入 + 未接线的 TTS | 新增 `services/voice/realtime.py` 编排层 + 持续聆听 + 独立语音页 + 打断（说话中/思考中都可被打断） |
| ⑦ | 回复不朗读、无音色/音量/语速 | `speak()` 从未被调用；`VoiceService` 契约里没有朗读相关方法 | 契约补齐；装配层接上自动朗读；设置页 + 角色编辑提供音色/语速/音量/试听/停止；人物专属音色优先于全局默认 |
| ⑧ | 新建人物在记忆/关系/日记/时间线/人格调试器里看不到 | **数据层是对的**：服务层缓存与 SQLite 都已有新人物。真正原因是①五个页面 `showEvent` 只在 `combo.count()==0` 时加载一次列表（一次性快照），且"人物创建成功"**没有任何广播** | 页面每次进入都重载 + `character_saved/character_deleted` 广播给五个 VM；顺带修正"先广播后赋值 current_character"导致的选中项错位 |

---

## 三、已完成的测试与结果

```bash
python -m pytest -q                       # 836 passed / 3 skipped / 2 xfailed
python tools/build_release.py             # 测试门禁 → 打包 → 冒烟，全 PASS
```

**真实链路实测**（不是替身）：

| 链路 | 结果 |
|------|------|
| 语音输入 | SAPI 合成人声 → Vosk 识别 → 「你好呀今晚的心情是什么样?」 |
| 模型回复 | Ollama `qwen2.5:3b` → 「今晚的星星很亮，心情也似乎被这份宁静所感染…」 |
| 流式朗读 | 断句后逐句朗读，首句「今晚的星星很亮，」 |
| 状态机 | `listening → thinking → speaking → idle` 正常迁移 |
| 打断 | 说话中/思考中用户开口 → 停止播放 + 取消生成（13 条单测覆盖） |
| 打包产物 | `NexusAI.exe` 内含 vosk / sounddevice / assets 图标；深色标题栏 + 正式图标 |

新增回归测试：人物同步 8 条、实时语音会话 13 条；另有角色同步的"反向验证"——
关掉广播后 2 条测试立即失败（确认能抓住这个 bug）。

---

## 四、尚未完成的功能与阻塞原因

| 项 | 状态 | 原因 |
|----|------|------|
| `faster-whisper` 作为 ASR 备选 | 打包里**排除** | huggingface 的 LFS CDN 在本机不通，模型下不下来（Vosk 已覆盖中文场景，且更轻、流式更好） |
| 实时语音的**低延迟音频流** | 采用 STT→LLM→TTS 流水线 | 本机 Ollama 是 HTTP 接口，不支持实时音频输入；任务书明确允许这种本地流水线实现 |
| 日记 / 时间线仍用 JSON 文件后端 | 未改 | `journals.json` / `simulation.json` 里已有真实数据（23KB / 10KB），切 SQLite 会**孤立这批数据**；本阶段只修了"看不到新人物"的问题，没有动存储后端 |
| 实时语音的**可视化电平** | 用识别文本长度近似 | 当前 ASR 回调不带电平；真实电平需要从录音帧取 RMS（后续可补） |
| `performance 监控` 导航项 | 仍是禁用态 | 不在本阶段任务书范围内 |

---

## 五、需要其它 Agent 配合的接口

| 接口 | 位置 | 说明 |
|------|------|------|
| `VoiceService.start_listening(..., continuous=False)` | `ui/viewmodels/interfaces.py` | 新增关键字参数；所有实现（真实 / Mock / 替身）需同步 |
| `VoiceService.speak(text, *, voice=, rate=, volume=, on_done=, on_error=)` | 同上 | 朗读参数；`TTSBackend.synthesize(text, options)` 同理 |
| `VoiceService.tts_available()` / `list_voices()` / `stop_speaking()` | 同上 | 朗读能力的可用性、音色列表、打断 |
| `Character.voice_name / voice_rate / voice_volume` | `core/models.py` + `interfaces.py` | 两个定义必须**同构**（`tests/audit/test_contracts.py` 会校验） |
| `characters` 表新增三列 | `db/schema.sql` + v6 迁移 | 老库由 `_repair_schema_drift` 补列 |
| `MainWindow._on_characters_changed` | `ui/main_window.py` | 人物集合变化的广播点；新增按人物分模块的 VM 时在这里登记 |

---

## 六、怎么用

```bash
# 开发模式
cd C:\Users\Administrator\WorkBuddy\spaces\2026_11_20_21-59-01
python main.py

# 打包产物
dist\NexusAI-0.2.3\NexusAI.exe
```

- **实时语音**：左侧「🎙 实时语音」→ 选好角色 →「▶ 开始语音对话」→ 直接说话；
  人物说话时你可以随时插话打断。
- **自动朗读**：设置 → 语音交互 → 打开「自动朗读回复」→ 调音色/语速/音量；
  给单个角色换声音：角色编辑对话框里设音色（人物专属优先于全局）。
- **人物同步**：新建角色后，记忆/关系/日记/时间线/人格调试器立刻能看到他。
