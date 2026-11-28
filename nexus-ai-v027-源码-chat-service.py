"""ChatServiceImpl：后台线程驱动的流式聊天服务。

线程模型
--------
* ``send_message`` **立即返回 generation_id**，生成在专用后台线程执行；
* ``on_chunk`` / ``on_finished`` / ``on_error`` 可能从后台线程调用
  （符合接口契约：UI 侧会 marshal 回 GUI 线程）；
* **取消收敛**：``cancel_generation`` 关闭底层连接并设置取消标志；
  无论正常结束还是取消，assistant 消息都会落库并回调一次 ``on_finished``；
* **异常不落库半截消息**：网络/超时/HTTP 错误时回调 ``on_error``（中文可读），
  assistant 占位消息被移除，不留下残缺内容；
* **同角色单任务**：同一 character_id 再次 send_message 时自动取消旧任务。

错误处理选择（对应任务书中的说明项）
------------------------------------
选择「**不落库半截消息**」：出错时删除 assistant 占位消息，
用户输入仍保留在历史中，便于用户重发。
"""
from __future__ import annotations

import logging
import threading
from dataclasses import replace
from datetime import datetime, timezone
from typing import Any, Callable

from nexus_ai.services.chat.client import (
    complete_chat,
    StreamCancelled,
    StreamError,
    StreamOptions,
    StreamRequest,
    stream_chat,
)
from nexus_ai.services.chat.engine import (
    DEFAULT_MAX_CHARS,
    DEFAULT_MAX_ROUNDS,
    build_chat_payload_messages,
)
from nexus_ai.services.chat.memory_context import USER_TARGET_ID, ContextAssembler
from nexus_ai.services.chat.repository import (
    ChatRepository,
    InMemoryChatRepository,
    new_message_id,
    _now_hhmm,
)
from nexus_ai.ui.viewmodels.interfaces import ChatMessage, ChatService, Character
from nexus_ai.services.chat.attachments import normalise_attachments
from nexus_ai.services.chat.tools import build_web_search_tool, extract_tool_calls

_logger = logging.getLogger(__name__)

__all__ = ["ChatServiceImpl", "ChatRequestDefaults"]


def _inject_search_context(messages: list[dict], context: str) -> list[dict]:
    """把搜索结果放在**最后一条用户消息之前**。

    问题在最后才是“问的”，搜索结果放在它前面，模型会把两者当成
    一件事看（先看资料，再回答问题）。
    """
    if not context:
        return messages
    result = list(messages)
    insert_at = len(result)
    for index in range(len(result) - 1, -1, -1):
        if result[index].get("role") == "user":
            insert_at = index
            break
    result.insert(
        insert_at,
        {"role": "user", "content": context},
    )
    return result


def _web_search_notice(exc: Exception) -> str:
    """联网搜索跑不起来时，给用户看的一句话提示。

    必须给用户看：用户是**主动打开**了"联网搜索"开关的，如果这次其实
    没搜（模型不支持工具调用 / 搜索服务不通），却只字不提，用户拿到的
    就是模型凭记忆编出来的答案——比明说"没搜到"糟糕得多。
    """
    reason = str(exc).strip() or type(exc).__name__
    lowered = reason.lower()
    if "does not support tools" in lowered or "tool" in lowered and "support" in lowered:
        return (
            "⚠️ 本次**没有联网**：当前模型不支持工具调用"
            "（does not support tools）。"
            "可在「设置 → Provider」换成支持工具调用的模型"
            "（例如 qwen2.5:3b）后再开启联网搜索。"
        )
    if "http 401" in lowered or "unauthorized" in lowered:
        return (
            "⚠️ 本次**没有联网**：模型服务拒绝了请求（鉴权失败）。"
            "请检查 Provider 的 API Key。"
        )
    return f"⚠️ 本次**没有联网**：联网搜索准备失败（{reason[:160]}）。本次回答未使用实时资料。"


class ChatRequestDefaults:
    """一次生成所用的模型请求参数（由角色/Provider 配置驱动，可整体覆盖）。"""

    def __init__(
        self,
        *,
        base_url: str = "",
        api_key: str = "",
        model_id: str = "",
        temperature: float = 0.7,
        top_p: float = 1.0,
        max_tokens: int = 2048,
        scene: str = "",
        extra_instructions: str = "",
        max_rounds: int = DEFAULT_MAX_ROUNDS,
        max_chars: int = DEFAULT_MAX_CHARS,
        stream_options: StreamOptions | None = None,
        deep_thinking: bool = False,
        thinking_effort: str = "medium",
        web_search: bool = False,
    ) -> None:
        self.base_url = base_url
        self.api_key = api_key
        self.model_id = model_id
        self.temperature = temperature
        self.top_p = top_p
        self.max_tokens = max_tokens
        self.scene = scene
        self.extra_instructions = extra_instructions
        self.max_rounds = max_rounds
        self.max_chars = max_chars
        self.stream_options = stream_options or StreamOptions()
        #: 深度思考：让模型输出推理过程
        self.deep_thinking = deep_thinking
        #: 思考强度 low / medium / high
        self.thinking_effort = thinking_effort
        #: 联网搜索：模型可调用 web_search 工具查最新资料
        self.web_search = web_search

    def copy(self, **overrides) -> "ChatRequestDefaults":
        fields = {
            "base_url": self.base_url,
            "api_key": self.api_key,
            "model_id": self.model_id,
            "temperature": self.temperature,
            "top_p": self.top_p,
            "max_tokens": self.max_tokens,
            "scene": self.scene,
            "extra_instructions": self.extra_instructions,
            "max_rounds": self.max_rounds,
            "max_chars": self.max_chars,
            "stream_options": self.stream_options,
            "deep_thinking": self.deep_thinking,
            "thinking_effort": self.thinking_effort,
            "web_search": self.web_search,
        }
        fields.update(overrides)
        return ChatRequestDefaults(**fields)


class _GenerationTask:
    """一次生成任务的运行时状态。"""

    def __init__(self, generation_id: str, character_id: str) -> None:
        self.generation_id = generation_id
        self.character_id = character_id
        self.cancelled = threading.Event()
        self.thread: threading.Thread | None = None
        self.finished = False
        self.lock = threading.Lock()


class ChatServiceImpl:
    """实现 ``nexus_ai.ui.viewmodels.interfaces.ChatService`` 协议。

    V2 增强：对话前注入长期记忆 / 关系状态，对话后异步做记忆提取与关系更新。
    """

    def __init__(
        self,
        repository: ChatRepository | None = None,
        *,
        character_provider: Callable[[str], Character | None] | None = None,
        defaults: ChatRequestDefaults | None = None,
        stream_options: StreamOptions | None = None,
        memory_service: Any = None,
        relationship_service: Any = None,
        persona_compiler: Any = None,
        settings: Any = None,
        journal_service: Any = None,
        simulation_service: Any = None,
        context_assembler: ContextAssembler | None = None,
        defaults_resolver: Callable[[str], "ChatRequestDefaults | None"] | None = None,
        search_service: Any = None,
    ) -> None:
        """Args:
        repository: 聊天消息仓库；缺省用内存兜底实现。
        character_provider: 按 character_id 取角色档案（注入 CharacterService
            适配器，避免反向依赖角色模块）。
        defaults: 模型请求参数（base_url/model_id 等由 Provider 配置驱动）。
        stream_options: 流式传输参数（超时/重试）。
        memory_service: 记忆服务（``list_memories`` / ``extract_candidates`` /
            ``remember_many``）；缺省则不注入记忆。
        relationship_service: 关系服务；缺省则不注入关系。
        persona_compiler: Agent 03 的 PersonaCompiler；缺省退回纯 persona prompt。
        settings: 设置服务（``get(key, default)``）。
        journal_service: 角色日记服务；缺省则不写日记。
        simulation_service: 虚拟时间服务；缺省则用真实时间。
        context_assembler: 自定义上下文组装器（覆盖以上依赖组合）。
        defaults_resolver: 按角色解析模型请求参数（base_url / api_key / model_id）。
            由装配层注入：角色专属绑定 → Provider 默认模型 → 无（返回 None）。
        """
        self._repo: ChatRepository = repository or InMemoryChatRepository()
        self._character_provider = character_provider
        self._defaults = defaults or ChatRequestDefaults()
        self._stream_options = stream_options or StreamOptions()
        self._memory_service = memory_service
        self._relationship_service = relationship_service
        self._persona_compiler = persona_compiler
        self._settings = settings
        self._journal_service = journal_service
        self._journal_lock = threading.RLock()
        self._journal_buffers: dict[str, list[tuple[str, str]]] = {}
        self._journal_timers: dict[str, threading.Timer] = {}
        self._simulation_service = simulation_service
        self._assembler = context_assembler or ContextAssembler(
            memory_service=memory_service,
            relationship_service=relationship_service,
            persona_compiler=persona_compiler,
            settings=settings,
        )
        self._tasks: dict[str, _GenerationTask] = {}
        self._tasks_lock = threading.Lock()
        self._defaults_resolver = defaults_resolver
        #: 联网搜索服务（缺省则没有联网能力）
        self._search_service = search_service

    # ------------------------------------------------------------------
    # ChatService 协议
    # ------------------------------------------------------------------
    def attach_context_services(
        self,
        *,
        memory_service: Any = None,
        relationship_service: Any = None,
        persona_compiler: Any = None,
        settings: Any = None,
        journal_service: Any = None,
        simulation_service: Any = None,
    ) -> None:
        """装配完成后注入跨槽位依赖。

        记忆 / 关系 / 人格 / 日记 / 虚拟时间服务与聊天服务是**并列的槽位**，
        只有全部装配完成才彼此可知，因此采用「先装配、后接线」的方式。
        """
        if memory_service is not None:
            self._memory_service = memory_service
        if relationship_service is not None:
            self._relationship_service = relationship_service
        if persona_compiler is not None:
            self._persona_compiler = persona_compiler
        if settings is not None:
            self._settings = settings
        if journal_service is not None:
            self._journal_service = journal_service
        if simulation_service is not None:
            self._simulation_service = simulation_service
        self._assembler.memory_service = self._memory_service
        self._assembler.relationship_service = self._relationship_service
        self._assembler.persona_compiler = self._persona_compiler
        self._assembler.settings = self._settings

    def attach_defaults_resolver(
        self, resolver: Callable[[str], "ChatRequestDefaults | None"] | None
    ) -> None:
        """装配完成后注入「按角色解析模型请求参数」的解析器。

        Provider 服务与模型路由器是**并列槽位**，只有全部装配完成才彼此可知，
        因此采用「先装配、后接线」。
        """
        if resolver is not None:
            self._defaults_resolver = resolver

    def attach_search_service(self, search_service: Any) -> None:
        """装配完成后注入联网搜索服务。

        搜索服务是**独立槽位**（可替换后端），只有全部装配完成才彼此可知，
        因此采用「先装配、后接线」。不注入 = 没有联网能力（设置里的开关会失效）。
        """
        if search_service is not None:
            self._search_service = search_service

    def build_system_prompt(
        self, character: Any, *, scene: str = "", extra_instructions: str = ""
    ) -> str:
        """按当前装配的依赖组装 System Prompt 正文。

        供集成测试与人格调试器复用——与真正发消息时走的是同一条组装路径。
        """
        return self._assembler.build_system_content(
            character, scene=scene, extra_instructions=extra_instructions
        )

    def get_history(self, character_id: str) -> list[ChatMessage]:
        return self._repo.get_history(character_id)

    def clear_history(self, character_id: str) -> None:
        """清空指定角色的历史记录（接口 V0.2 新增约定）。"""
        self._repo.clear(character_id)

    def send_message(
        self,
        character_id: str,
        history: list[ChatMessage],
        text: str,
        *,
        on_chunk: Callable[[str], None],
        on_finished: Callable[[ChatMessage], None],
        on_error: Callable[[str], None],
        attachments: list | None = None,
        on_thinking: Callable[[str], None] | None = None,
    ) -> str:
        generation_id = new_message_id()
        task = _GenerationTask(generation_id, character_id)

        # 同角色同时只允许一个生成任务：自动取消旧的
        self._cancel_tasks_for(character_id)

        user_msg = ChatMessage(
            id=new_message_id(),
            role="user",
            content=text,
            timestamp=_now_hhmm(),
            attachments=normalise_attachments(attachments),
        )
        assistant_msg = ChatMessage(
            id=new_message_id(),
            role="assistant",
            content="",
            streaming=True,
            timestamp=_now_hhmm(),
        )
        # 用户消息与 assistant 占位消息立即入库（对齐 MockChatService 语义）
        self._repo.append(character_id, user_msg)
        self._repo.append(character_id, assistant_msg)

        with self._tasks_lock:
            self._tasks[generation_id] = task

        thread = threading.Thread(
            target=self._run_generation,
            args=(
                task,
                assistant_msg,
                list(history),
                text,
                on_chunk,
                on_finished,
                on_error,
                user_msg.attachments,
                on_thinking,
            ),
            daemon=True,
            name=f"chat-gen-{generation_id}",
        )
        task.thread = thread
        thread.start()
        return generation_id

    def cancel_generation(self, generation_id: str) -> None:
        with self._tasks_lock:
            task = self._tasks.get(generation_id)
        if task is not None:
            # 设置取消事件：watcher 线程立即关闭连接，生成线程收敛为 on_finished
            task.cancelled.set()

    # ------------------------------------------------------------------
    # 内部实现
    # ------------------------------------------------------------------
    def _cancel_tasks_for(self, character_id: str, *, keep_id: str = "") -> None:
        with self._tasks_lock:
            old_ids = [
                gid
                for gid, t in self._tasks.items()
                if t.character_id == character_id and gid != keep_id
            ]
        for gid in old_ids:
            with self._tasks_lock:
                old = self._tasks.get(gid)
            if old is not None:
                old.cancelled.set()

    def _run_generation(
        self,
        task: _GenerationTask,
        assistant_msg: ChatMessage,
        history: list[ChatMessage],
        text: str,
        on_chunk: Callable[[str], None],
        on_finished: Callable[[ChatMessage], None],
        on_error: Callable[[str], None],
        attachments: list | None = None,
        on_thinking: Callable[[str], None] | None = None,
    ) -> None:
        generation_id = task.generation_id
        character_id = task.character_id
        cancelled = False
        error_text = ""

        character = None
        if self._character_provider is not None:
            try:
                character = self._character_provider(character_id)
            except Exception:
                character = None  # 角色缺失不影响基本对话

        d = self._defaults
        # 模型请求参数：默认参数 → 按角色解析（绑定 → Provider 默认模型）。
        # 没有 Provider 配置时给出可读错误，而不是拿空 base_url 去请求。
        resolved = None
        if self._defaults_resolver is not None:
            try:
                resolved = self._defaults_resolver(character_id)
            except Exception as exc:  # noqa: BLE001 - 解析失败不应让对话崩溃
                _logger.warning("解析角色 %s 的模型配置失败：%s", character_id, exc)
                resolved = None
        if resolved is not None:
            if not d.base_url:
                d = d.copy(
                    base_url=resolved.base_url,
                    api_key=resolved.api_key or d.api_key,
                    model_id=resolved.model_id or d.model_id,
                    temperature=resolved.temperature,
                    max_tokens=resolved.max_tokens,
                )
            # 联网搜索 / 深度思考是「设置里的开关」，必须和模型参数一起合并进来：
            # 只拷 base_url 的话，开关打开了、请求里仍然是 False，设置形同虚设。
            d = d.copy(
                web_search=bool(getattr(resolved, "web_search", d.web_search)),
                deep_thinking=bool(getattr(resolved, "deep_thinking", d.deep_thinking)),
                thinking_effort=str(
                    getattr(resolved, "thinking_effort", d.thinking_effort)
                    or d.thinking_effort
                ),
            )
        if not d.base_url:
            # 交给下面的错误出口处理（走 on_error → UI 错误横幅），
            # 这里不直接抛异常，避免生成线程静默退出、界面卡在"生成中"。
            _logger.warning("未配置模型服务：角色 %s 无法发起请求", character_id)
        # V2：完整 System Prompt = 人格骨架 + 长期记忆 + 关系状态。
        # 任何一段组装失败都只降级为纯 persona prompt，不影响对话发出。
        system_content = ""
        try:
            system_content = self._assembler.build_system_content(
                character, scene=d.scene, extra_instructions=d.extra_instructions
            )
        except Exception as exc:  # noqa: BLE001 - 记忆注入失败绝不能阻断对话
            _logger.warning("组装上下文失败，退回纯 persona prompt：%s", exc)
            system_content = ""

        messages = build_chat_payload_messages(
            character,
            history,
            text,
            scene=d.scene,
            extra_instructions=d.extra_instructions,
            max_rounds=self._assembler.history_turns or d.max_rounds,
            max_chars=d.max_chars,
            system_content=system_content,
            attachments=attachments,
        )

        request = StreamRequest(
            base_url=d.base_url,
            api_key=d.api_key,
            model_id=d.model_id or (character.model_id if character else ""),
            messages=messages,
            temperature=d.temperature,
            top_p=d.top_p,
            max_tokens=d.max_tokens,
            deep_thinking=bool(d.deep_thinking),
            thinking_effort=d.thinking_effort,
        )
        if d.deep_thinking:
            # 深度思考的 token 预算要**同时**装下"推理过程 + 正文"。
            # 实测带人设的推理模型，光推理就能写 3000~6800 字（≈1000~1700
            # token）；预算只有 2048 时正文会被截成空串，用户看到的是
            # "请求失败"或一句莫名其妙的残句。
            # 所以这里把预算翻倍：设置里的数值当作"正文预算"，推理再拿一份。
            request = replace(
                request,
                max_tokens=min(max(d.max_tokens * 2, d.max_tokens + 512), 32768),
            )

        def safe_chunk(delta: str) -> None:
            with task.lock:
                if task.finished:
                    return
            try:
                on_chunk(delta)
            except Exception:
                pass  # UI 回调异常不影响生成

            assistant_msg.content += delta
            try:
                self._repo.update(character_id, assistant_msg)
            except KeyError:
                pass  # 仓库被外部清空：继续生成，结束时按状态处理

        def safe_thinking(delta: str) -> None:
            """深度思考：推理过程单独收集（不进正文）。"""
            with task.lock:
                if task.finished:
                    return
            if on_thinking is not None:
                try:
                    on_thinking(delta)
                except Exception:  # noqa: BLE001 - UI 回调异常不影响生成
                    pass
            assistant_msg.thinking += delta
            try:
                self._repo.update(character_id, assistant_msg)
            except KeyError:
                pass

        try:
            if not d.base_url:
                raise StreamError(
                    "尚未配置模型服务：请到「设置 → Provider」添加服务地址"
                    "（如 LM Studio 的 http://127.0.0.1:1234/v1）并启用。"
                )
            if not (d.model_id or (character and character.model_id)):
                raise StreamError("未指定模型：请为角色绑定模型 ID。")

            # 联网搜索：先让模型决定"要不要搜、搜什么"，执行搜索后再流式作答
            search_context = ""
            if d.web_search and self._search_service is not None:
                search_context, notice = self._run_web_search(
                    d, request, character, task, character_id
                )
                if notice:
                    # 没搜成必须让用户看见——否则用户以为开了联网搜索，
                    # 拿到的却是模型凭记忆编出来的答案。
                    safe_chunk(notice)
                if search_context:
                    messages = _inject_search_context(messages, search_context)
                    request = replace(request, messages=messages)

            # 深度思考：只有开启时才把 on_thinking 传给流式客户端，
            # 这样不开启思考的老实现/假客户端签名也完全兼容。
            stream_kwargs: dict[str, Any] = {}
            if d.deep_thinking:
                stream_kwargs["on_thinking"] = safe_thinking
            full_text = stream_chat(
                request,
                self._stream_options,
                on_chunk=safe_chunk,
                cancel_check=task.cancelled,
                **stream_kwargs,
            )
            with task.lock:
                if task.cancelled.is_set():
                    cancelled = True
                    task.finished = True
                else:
                    task.finished = True
        except StreamCancelled:
            cancelled = True
            with task.lock:
                task.finished = True
        except StreamError as exc:
            with task.lock:
                task.finished = True
            error_text = str(exc)
        except Exception as exc:  # 防御：任何未预期异常也要收敛为 on_error
            with task.lock:
                task.finished = True
            error_text = f"生成失败：{type(exc).__name__} {exc}"

        with self._tasks_lock:
            self._tasks.pop(generation_id, None)

        if error_text:
            # 不落库半截消息：移除 assistant 占位
            self._repo.delete(character_id, assistant_msg.id)
            _safe_call(on_error, error_text)
            return

        # 正常结束 / 取消：落库最终 assistant 消息并回调 on_finished
        final_msg = replace(
            assistant_msg,
            content=assistant_msg.content,
            streaming=False,
            error="已取消" if cancelled else "",
        )
        # 推理模型（Qwen3 / Qwen3.5 等）会把 token 预算全花在思考过程上，
        # 正文一个字符都不剩 —— 用户看到的是「请求失败」。
        # Ollama 的 /v1 不认 top-level ``think``，但认 ``reasoning_effort="none"``
        # （实测同一条消息 27 秒空回复 → 1.3 秒直接出正文），所以先关掉推理重试一次。
        # 即使开了深度思考也照样兜底：思考过程已经存进 assistant_msg.thinking，
        # 用户至少能看到思考 + 一句正文，而不是一条「请求失败」。
        if not cancelled and not final_msg.content.strip():
            _logger.warning(
                "模型只返回了思考过程、正文为空（角色 %s，深度思考=%s），关闭推理后重试一次",
                character_id,
                d.deep_thinking,
            )
            self._retry_without_thinking(
                request, task, safe_chunk, assistant_msg, character_id
            )
            with task.lock:
                if task.cancelled.is_set():
                    cancelled = True
            final_msg = replace(
                assistant_msg,
                content=assistant_msg.content,
                streaming=False,
                error="已取消" if cancelled else "",
            )

        if not cancelled and not final_msg.content.strip():
            # 模型只吐了思考过程、正文为空（推理模型的常见表现）。
            # 不能留一个空气泡给用户——必须说清楚发生了什么。
            _logger.warning("模型返回了空回复（角色 %s）", character_id)
            try:
                self._repo.delete(character_id, assistant_msg.id)
            except KeyError:
                pass
            _safe_call(
                on_error,
                "模型没有返回任何内容（可能只输出了思考过程）。"
                "请重试，或在「设置」里调大「单次回复上限（tokens）」，"
                "或换用非推理模型。",
            )
            return
        try:
            self._repo.update(character_id, final_msg)
        except KeyError:
            self._repo.append(character_id, final_msg)
        _safe_call(on_finished, final_msg)

        # V2：对话后的记忆提取 / 关系更新 / 日记 / 虚拟事件 —— 全部异步，
        # 任何失败都不影响本次对话（每段各自隔离）。
        self._schedule_post_turn(character_id, text, final_msg.content)

    def _retry_without_thinking(
        self,
        request: StreamRequest,
        task: _GenerationTask,
        on_chunk: Callable[[str], None],
        assistant_msg: ChatMessage,
        character_id: str,
    ) -> bool:
        """关掉推理重跑一次（正文为空时用）。

        返回是否拿到了正文。``reasoning_effort="none"`` 会被 Ollama 的
        OpenAI 兼容端点识别为「不输出思考」；其他后端忽略该字段，因此
        这条重试路径对它们只是「再问一次」，不会把请求打坏。
        """
        retry_request = replace(
            request,
            deep_thinking=False,
            extra_params={**request.extra_params, "reasoning_effort": "none"},
        )
        with task.lock:
            if task.cancelled.is_set():
                return False
            task.finished = False  # 重试期间必须重新接收分片
        try:
            stream_chat(
                retry_request,
                self._stream_options,
                on_chunk=on_chunk,
                cancel_check=task.cancelled,
            )
        except StreamCancelled:
            return False
        except StreamError as exc:
            _logger.warning("关闭推理重试失败（角色 %s）：%s", character_id, exc)
            return False
        finally:
            with task.lock:
                task.finished = True
        return bool(assistant_msg.content.strip())

    # ------------------------------------------------------------------
    # 对话后处理（异步、失败隔离）
    # ------------------------------------------------------------------
    # 联网搜索
    # ------------------------------------------------------------------
    def _run_web_search(
        self,
        d: ChatRequestDefaults,
        request: StreamRequest,
        character: Character | None,
        task: _GenerationTask,
        character_id: str,
    ) -> tuple[str, str]:
        """让模型决定要不要联网搜索；执行搜索后返回可注入的上下文。

        流程（**非流式**第一步，因为要看清模型到底要搜什么）：

        1. 带 ``web_search`` 工具发一次非流式请求；
        2. 模型若返回工具调用 → 执行搜索；
        3. 把搜索结果整理成文本块返回（空串 = 模型没打算搜）。

        Returns:
            ``(可注入的上下文, 需要给用户看的提示)``。

            提示非空表示**这次没搜成**（例如当前模型不支持工具调用）。
            这种情况必须让用户看见——否则用户以为开了联网搜索，
            拿到的却是模型凭记忆编出来的答案。
        """
        search = self._search_service
        if search is None:
            return "", ""
        try:
            probe = replace(request, tools=[build_web_search_tool()], messages=request.messages)
            payload = complete_chat(probe, self._stream_options)
        except Exception as exc:  # noqa: BLE001 - 联网失败不该影响对话
            _logger.info("联网搜索准备失败（角色 %s）：%s", character_id, exc)
            return "", _web_search_notice(exc)

        calls = extract_tool_calls(payload)
        web_calls = [c for c in calls if c.name == "web_search" or not c.name]
        if not web_calls:
            return "", ""

        blocks: list[str] = []
        for call in web_calls:
            if task.cancelled.is_set():
                return "", ""
            query = call.query
            if not query:
                continue
            _logger.info("联网搜索：角色 %s 查询「%s」", character_id, query)
            results, error = search.search_safe(query, limit=5)
            if error:
                blocks.append(f"【联网搜索失败】{query}：{error}")
                continue
            block = search.format_for_prompt(results)
            if block:
                blocks.append(block)
        return "\n\n".join(blocks), ""

    # ------------------------------------------------------------------
    def _schedule_post_turn(
        self, character_id: str, user_text: str, assistant_text: str
    ) -> None:
        worker = threading.Thread(
            target=self._post_turn,
            args=(character_id, user_text, assistant_text),
            daemon=True,
            name=f"chat-postturn-{character_id}",
        )
        worker.start()

    def _post_turn(
        self, character_id: str, user_text: str, assistant_text: str
    ) -> None:
        # 1) 记忆提取
        try:
            self._extract_memories(character_id)
        except Exception:  # noqa: BLE001 - 绝不影响对话本身
            _logger.exception("自动记忆提取失败（角色 %s）", character_id)

        # 2) 关系更新
        try:
            self._update_relationship(character_id, user_text)
        except Exception:  # noqa: BLE001
            _logger.exception("关系更新失败（角色 %s）", character_id)

        # 3) 角色日记
        try:
            self._write_journal(character_id, user_text, assistant_text)
        except Exception:  # noqa: BLE001
            _logger.exception("写入角色日记失败（角色 %s）", character_id)

        # 4) 虚拟时间事件推进
        try:
            if self._simulation_service is not None:
                ticker = getattr(self._simulation_service, "tick", None)
                if callable(ticker):
                    ticker(character_id)
        except Exception:  # noqa: BLE001
            _logger.exception("虚拟事件推进失败（角色 %s）", character_id)

    def _extract_memories(self, character_id: str) -> None:
        memory = self._memory_service
        if memory is None:
            return
        extractor = getattr(memory, "extract_candidates", None)
        if not callable(extractor):
            return
        candidates = extractor(character_id, limit=5)
        if not candidates:
            return
        if not self._assembler.auto_extract:
            return
        remember_many = getattr(memory, "remember_many", None)
        if callable(remember_many):
            remember_many(character_id, list(candidates))

    def _update_relationship(self, character_id: str, user_text: str) -> None:
        relation = self._relationship_service
        if relation is None:
            return
        estimator = getattr(relation, "estimate_sentiment", None)
        applier = getattr(relation, "apply_interaction", None)
        if not callable(estimator) or not callable(applier):
            return
        sentiment = estimator(user_text)
        applier(character_id, USER_TARGET_ID, sentiment=sentiment)

    def _write_journal(
        self, character_id: str, user_text: str, assistant_text: str
    ) -> None:
        journal = self._journal_service
        if journal is None:
            return
        appender = getattr(journal, "append_turn", None)
        if not callable(appender):
            return
        with self._journal_lock:
            self._journal_buffers.setdefault(character_id, []).append((user_text, assistant_text))
            timer = self._journal_timers.get(character_id)
            if timer is None:
                timer = threading.Timer(3600.0, self._flush_journal, args=(character_id,))
                timer.daemon = True
                self._journal_timers[character_id] = timer
                timer.start()

    def _flush_journal(self, character_id: str) -> None:
        """每小时将这一小时的对话合并为一条日记，避免逐轮生成空洞记录。"""
        with self._journal_lock:
            turns = self._journal_buffers.pop(character_id, [])
            self._journal_timers.pop(character_id, None)
        if not turns or self._journal_service is None:
            return
        user_summary = "；".join(u.strip() for u, _ in turns if u.strip())
        assistant_summary = "；".join(a.strip() for _, a in turns if a.strip())
        try:
            self._journal_service.append_turn(
                character_id, user_summary, assistant_summary, self._virtual_now(character_id)
            )
        except Exception:
            _logger.exception("按小时汇总角色日记失败（角色 %s）", character_id)

    def shutdown(self) -> None:
        """退出前把尚未落盘的对话**写完**，再撤销汇总定时器。

        之前这里只取消定时器，缓冲里的对话就随进程一起没了——
        用户退出前聊的那一小时等于白聊，日记页上什么也看不到。
        """
        with self._journal_lock:
            character_ids = list(self._journal_buffers)
            timers = list(self._journal_timers.values())
            self._journal_timers.clear()
        for timer in timers:
            timer.cancel()
        for character_id in character_ids:
            self._flush_journal(character_id)

    def _virtual_now(self, character_id: str) -> str:
        """取角色的虚拟时间；不可用时退回真实时间 ISO 字符串。"""
        simulation = self._simulation_service
        if simulation is not None:
            nower = getattr(simulation, "now", None)
            if callable(nower):
                try:
                    value = nower(character_id)
                    if value:
                        return str(value)
                except Exception as exc:  # noqa: BLE001
                    _logger.debug("读取虚拟时间失败，改用真实时间：%s", exc)
        return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _safe_call(callback: Callable, *args) -> None:
    if callback is None:
        return
    try:
        callback(*args)
    except Exception:
        pass  # 回调异常不向上传播（线程契约：UI 侧自行处理）
