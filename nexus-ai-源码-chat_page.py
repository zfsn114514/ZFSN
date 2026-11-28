"""聊天主页：角色侧边栏 + 对话中心 + 角色信息面板。

布局（水平三栏，支持窗口缩放）：

    ┌──────────┬──────────────────────┬───────────┐
    │ 角色侧栏  │  顶栏(角色名+状态)    │ 角色信息   │
    │ +新建角色 │  聊天滚动区           │ 头像/人格  │
    │ 角色列表  │  错误横幅(条件显示)    │ 编辑按钮   │
    │          │  输入栏(语音+发送/停止)│ 扩展占位   │
    └──────────┴──────────────────────┴───────────┘

未来扩展（记忆管理 / 角色日记 / 关系图谱 / 生活时间线）在信息面板与
主导航中保留入口占位，V0.1 不实现。
"""
from __future__ import annotations

from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QFontMetrics, QKeyEvent
from PySide6.QtWidgets import (
    QFrame,
    QHBoxLayout,
    QLabel,
    QListWidget,
    QListWidgetItem,
    QPushButton,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

from nexus_ai.ui.dialogs.character_editor import CharacterEditorDialog
from nexus_ai.ui.dialogs.provider_config import ProviderConfigDialog
from nexus_ai.ui.viewmodels.chat_vm import ChatViewModel
from nexus_ai.ui.viewmodels.character_vm import CharacterViewModel
from nexus_ai.ui.viewmodels.interfaces import Character, VoiceService
from nexus_ai.ui.viewmodels.provider_vm import ProviderViewModel
from nexus_ai.ui.widgets.avatar import AvatarLabel
from nexus_ai.ui.widgets.chat_area import ChatArea
from nexus_ai.ui.widgets.status_pill import StatusPill
from nexus_ai.ui.widgets.voice_panel import VoicePanel

SIDEBAR_WIDTH = 224
INFO_WIDTH = 236


def _read_file_bytes(path: str) -> bytes:
    """读图片文件（UI 层只做 IO，不做业务判断）。"""
    from pathlib import Path

    return Path(path).read_bytes()


# ---------------------------------------------------------------------------
# 角色侧边栏
# ---------------------------------------------------------------------------
class CharacterSidebar(QFrame):
    character_selected = Signal(str)
    new_character_requested = Signal()

    def __init__(self, vm: CharacterViewModel, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._vm = vm
        self.setObjectName("sidePanel")
        self.setFixedWidth(SIDEBAR_WIDTH)
        self._building = False

        layout = QVBoxLayout(self)
        layout.setContentsMargins(12, 14, 12, 12)
        layout.setSpacing(8)

        header = QHBoxLayout()
        self._title = QLabel("角色")
        self._title.setObjectName("panelTitle")
        self._count = QLabel("")
        self._count.setObjectName("mutedSmall")
        header.addWidget(self._title)
        header.addStretch(1)
        header.addWidget(self._count)
        layout.addLayout(header)

        self._new_btn = QPushButton("＋ 新建角色")
        self._new_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self._new_btn.clicked.connect(self.new_character_requested.emit)
        layout.addWidget(self._new_btn)

        # 加载 / 空状态 / 错误状态
        self._state = QLabel("正在加载角色…")
        self._state.setObjectName("stateLabel")
        self._state.setWordWrap(True)
        self._state.setAlignment(Qt.AlignmentFlag.AlignCenter)
        layout.addWidget(self._state)

        self._error_label = QLabel("")
        self._error_label.setObjectName("stateError")
        self._error_label.setWordWrap(True)
        self._error_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._retry_btn = QPushButton("重试")
        self._retry_btn.clicked.connect(self._vm.refresh)
        layout.addWidget(self._error_label)
        layout.addWidget(self._retry_btn)

        self._list = QListWidget()
        self._list.setObjectName("charList")
        self._list.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self._list.itemSelectionChanged.connect(self._on_selection_changed)
        layout.addWidget(self._list, 1)

        self.show_loading()
        self._vm.characters_loaded.connect(self.show_characters)
        self._vm.load_failed.connect(self.show_error)

    # ------------------------------------------------------------------
    # 三种界面状态
    # ------------------------------------------------------------------
    def show_loading(self) -> None:
        self._state.setText("正在加载角色…")
        self._state.setVisible(True)
        self._error_label.setVisible(False)
        self._retry_btn.setVisible(False)
        self._list.setVisible(False)
        self._count.setText("")

    def show_error(self, message: str) -> None:
        self._state.setVisible(False)
        self._error_label.setText(f"加载失败：{message}")
        self._error_label.setVisible(True)
        self._retry_btn.setVisible(True)
        self._list.setVisible(False)

    def show_characters(self, characters: list) -> None:
        self._building = True
        self._list.clear()
        for character in characters:
            self._make_item(character)
        self._count.setText(f"{len(characters)} 位")
        self._state.setVisible(False)
        self._error_label.setVisible(False)
        self._retry_btn.setVisible(False)
        self._list.setVisible(bool(characters))
        if not characters:
            self._state.setText("还没有角色，点击上方「新建角色」创建一个吧。")
            self._state.setVisible(True)
        self._building = False

    def selected_character_id(self) -> str | None:
        item = self._list.currentItem()
        return item.data(Qt.ItemDataRole.UserRole) if item else None

    def select_character(self, character_id: str) -> None:
        for row in range(self._list.count()):
            item = self._list.item(row)
            if item.data(Qt.ItemDataRole.UserRole) == character_id:
                self._list.setCurrentItem(item)
                return

    # ------------------------------------------------------------------
    def _make_item(self, character: Character) -> None:
        item = QListWidgetItem()
        item.setData(Qt.ItemDataRole.UserRole, character.id)
        row = QWidget()
        row_layout = QHBoxLayout(row)
        row_layout.setContentsMargins(6, 6, 6, 6)
        row_layout.setSpacing(10)
        avatar = AvatarLabel(character.name, size=34, color=character.avatar_color)
        text_box = QVBoxLayout()
        text_box.setSpacing(1)
        name = QLabel(character.name)
        name.setTextFormat(Qt.TextFormat.PlainText)
        name.setStyleSheet("font-size: 13px; font-weight: 600; color: #e8ebf1; background: transparent;")
        persona_text = character.persona or character.greeting or "（暂无简介）"
        persona = QLabel(self._elide(persona_text, 150))
        persona.setTextFormat(Qt.TextFormat.PlainText)
        persona.setObjectName("mutedSmall")
        persona.setStyleSheet("background: transparent;")
        text_box.addWidget(name)
        text_box.addWidget(persona)
        row_layout.addWidget(avatar)
        row_layout.addLayout(text_box, 1)
        item.setSizeHint(row.sizeHint())
        self._list.addItem(item)
        self._list.setItemWidget(item, row)

    @staticmethod
    def _elide(text: str, width_px: int) -> str:
        metrics = QFontMetrics(QLabel().font())
        return metrics.elidedText(text, Qt.TextElideMode.ElideRight, width_px)

    def _on_selection_changed(self) -> None:
        if self._building:
            return
        cid = self.selected_character_id()
        if cid:
            self.character_selected.emit(cid)


# ---------------------------------------------------------------------------
# 角色信息面板
# ---------------------------------------------------------------------------
class CharacterInfoPanel(QFrame):
    edit_requested = Signal(object)  # Character

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setObjectName("infoPanel")
        self.setFixedWidth(INFO_WIDTH)
        self._character: Character | None = None

        layout = QVBoxLayout(self)
        layout.setContentsMargins(16, 18, 16, 16)
        layout.setSpacing(10)

        self._avatar = AvatarLabel("?", size=72)
        wrap = QHBoxLayout()
        wrap.addStretch(1)
        wrap.addWidget(self._avatar)
        wrap.addStretch(1)
        layout.addLayout(wrap)

        self._name = QLabel("未选择角色")
        self._name.setObjectName("charName")
        self._name.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._name.setTextFormat(Qt.TextFormat.PlainText)
        layout.addWidget(self._name)

        self._tags = QLabel("")
        self._tags.setObjectName("mutedSmall")
        self._tags.setWordWrap(True)
        self._tags.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._tags.setTextFormat(Qt.TextFormat.PlainText)
        layout.addWidget(self._tags)

        self._persona = QLabel("在左侧选择一个角色，或创建新角色。")
        self._persona.setObjectName("muted")
        self._persona.setWordWrap(True)
        self._persona.setTextFormat(Qt.TextFormat.PlainText)
        layout.addWidget(self._persona)

        layout.addStretch(1)

        self._edit_btn = QPushButton("✎ 编辑角色")
        self._edit_btn.setEnabled(False)
        self._edit_btn.clicked.connect(self._on_edit_clicked)
        layout.addWidget(self._edit_btn)

        future = QLabel(
            "即将上线：\n· 记忆管理\n· 角色日记\n· 关系图谱\n· 生活时间线"
        )
        future.setObjectName("mutedSmall")
        future.setWordWrap(True)
        layout.addWidget(future)

    def _on_edit_clicked(self) -> None:
        if self._character is not None:
            self.edit_requested.emit(self._character)

    def set_character(self, character: Character | None) -> None:
        self._character = character
        if character is None:
            self._avatar.set_character("?")
            self._name.setText("未选择角色")
            self._tags.setText("")
            self._persona.setText("在左侧选择一个角色，或创建新角色。")
            self._edit_btn.setEnabled(False)
            return
        self._avatar.set_character(character.name, character.avatar_color)
        self._name.setText(character.name)
        self._tags.setText(" · ".join(character.tags) if character.tags else "暂无标签")
        self._persona.setText(character.persona or "（暂无人格设定）")
        self._edit_btn.setEnabled(True)


# ---------------------------------------------------------------------------
# 输入编辑框（Enter 发送 / Shift+Enter 换行）
# ---------------------------------------------------------------------------
class ChatInputEdit(QTextEdit):
    send_requested = Signal()

    def keyPressEvent(self, event: QKeyEvent) -> None:  # noqa: N802 (Qt 命名)
        if event.key() in (Qt.Key.Key_Return, Qt.Key.Key_Enter) and not (
            event.modifiers() & Qt.KeyboardModifier.ShiftModifier
        ):
            self.send_requested.emit()
            return
        super().keyPressEvent(event)


# ---------------------------------------------------------------------------
# 输入栏（语音控制 + 发送/停止）
# ---------------------------------------------------------------------------
class InputBar(QFrame):
    send_requested = Signal(str)
    stop_requested = Signal()
    #: 选中图片（文件路径）时发出
    image_picked = Signal(str)
    #: 发送时带上附件清单
    send_with_attachments = Signal(str, list)

    #: 输入框高度范围（像素）：够写三四行，也不会把对话区挤掉
    INPUT_MIN_H = 72
    INPUT_MAX_H = 200

    def __init__(self, voice_service: VoiceService | None, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setObjectName("inputBar")
        self._generating = False
        # 待发送的附件（图片描述符）
        self._attachments: list = []

        layout = QVBoxLayout(self)
        layout.setContentsMargins(12, 10, 12, 10)
        layout.setSpacing(8)

        # 附件缩略图条（有附件时才可见）
        self._attachment_bar = QHBoxLayout()
        self._attachment_bar.setContentsMargins(0, 0, 0, 0)
        self._attachment_bar.setSpacing(6)
        self._attachment_widget = QWidget()
        self._attachment_widget.setLayout(self._attachment_bar)
        self._attachment_widget.setVisible(False)
        layout.addWidget(self._attachment_widget)

        self._input = ChatInputEdit()
        self._input.setObjectName("chatInput")
        self._input.setPlaceholderText("输入消息…（Enter 发送，Shift+Enter 换行）")
        self._input.setFixedHeight(self.INPUT_MIN_H)
        self._input.send_requested.connect(self._emit_send)
        layout.addWidget(self._input)

        row = QHBoxLayout()
        row.setSpacing(8)
        self._attach_btn = QPushButton("📎")
        self._attach_btn.setObjectName("navIconButton")
        self._attach_btn.setFixedWidth(34)
        self._attach_btn.setToolTip("选择图片发给模型（需要模型支持视觉）")
        self._attach_btn.clicked.connect(self._emit_attach)
        row.addWidget(self._attach_btn)
        if voice_service is not None:
            self._voice = VoicePanel(voice_service)
            self._voice.text_captured.connect(self._on_voice_text)
            row.addWidget(self._voice)
        else:
            self._voice = None
        row.addStretch(1)

        self._stop_btn = QPushButton("■ 停止生成")
        self._stop_btn.setObjectName("dangerOutline")
        self._stop_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self._stop_btn.setToolTip("中断当前的流式生成")
        self._stop_btn.clicked.connect(self.stop_requested.emit)
        self._stop_btn.setVisible(False)
        row.addWidget(self._stop_btn)

        self._send_btn = QPushButton("发送")
        self._send_btn.setObjectName("primary")
        self._send_btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self._send_btn.setDefault(True)
        self._send_btn.clicked.connect(self._emit_send)
        row.addWidget(self._send_btn)

        layout.addLayout(row)
        self._input.textChanged.connect(self._update_send_enabled)
        self._input.textChanged.connect(self._auto_grow)
        self._update_send_enabled()

    # ------------------------------------------------------------------
    def _emit_attach(self) -> None:
        """打开文件选择框（选图片发给模型）。"""
        from PySide6.QtWidgets import QFileDialog

        path, _selected = QFileDialog.getOpenFileName(
            self,
            "选择图片",
            "",
            "图片 (*.png *.jpg *.jpeg *.webp *.gif);;所有文件 (*)",
        )
        if path:
            self.image_picked.emit(path)

    def set_attachments(self, attachments: list) -> None:
        """设置待发送的附件（描述符列表），并显示文件名标签。"""
        self._attachments = list(attachments or [])
        while self._attachment_bar.count():
            item = self._attachment_bar.takeAt(0)
            widget = item.widget()
            if widget is not None:
                widget.setParent(None)
                widget.deleteLater()
        for attachment in self._attachments:
            chip = QLabel(str(attachment.get("name") or "图片"))
            chip.setObjectName("attachmentChip")
            chip.setToolTip(str(attachment.get("path") or ""))
            self._attachment_bar.addWidget(chip)
        self._attachment_bar.addStretch(1)
        self._attachment_widget.setVisible(bool(self._attachments))
        self._update_send_enabled()

    def _emit_send(self) -> None:
        if not self._generating:
            text = self._input.toPlainText().strip()
            if self._attachments:
                self.send_with_attachments.emit(text, list(self._attachments))
                self.set_attachments([])
            elif text:
                self.send_requested.emit(text)

    def _update_send_enabled(self) -> None:
        has_text = bool(self._input.toPlainText().strip()) or bool(self._attachments)
        self._send_btn.setEnabled(has_text and not self._generating)

    def _auto_grow(self) -> None:
        """输入框随内容增高（封顶 ``INPUT_MAX_H``）。

        固定高度会把超过三行的输入裁掉——用户看不到自己写了什么，
        回车发送后才发现内容被截断。高度按文档真实排版算，超出上限则
        输入框内部滚动。
        """
        doc = self._input.document()
        viewport_w = max(1, self._input.viewport().width())
        doc.setTextWidth(viewport_w)
        layout = doc.documentLayout()
        layout.documentSize()
        need = int(layout.documentSize().height())
        # QSS 里 QTextEdit 加了上下内边距，视口比控件矮一点
        margin = max(0, self._input.height() - self._input.viewport().height())
        target = min(self.INPUT_MAX_H, max(self.INPUT_MIN_H, need + margin + 8))
        if target != self._input.height():
            self._input.setFixedHeight(target)

    def set_generating(self, active: bool) -> None:
        self._generating = active
        self._stop_btn.setVisible(active)
        self._send_btn.setText("生成中…" if active else "发送")
        self._update_send_enabled()

    def clear_input(self) -> None:
        self._input.clear()

    def insert_text(self, text: str) -> None:
        """语音识别结果回填输入框。"""
        current = self._input.toPlainText()
        sep = "" if not current.strip() else " "
        self._input.setPlainText(current + sep + text)
        cursor = self._input.textCursor()
        cursor.movePosition(cursor.MoveOperation.End)
        self._input.setTextCursor(cursor)

    def focus_input(self) -> None:
        self._input.setFocus()

    def _on_voice_text(self, text: str) -> None:
        self.insert_text(text)
        self.focus_input()


# ---------------------------------------------------------------------------
# 聊天主页
# ---------------------------------------------------------------------------
class ChatPage(QWidget):
    def __init__(
        self,
        chat_vm: ChatViewModel,
        character_vm: CharacterViewModel,
        provider_vm: ProviderViewModel,
        voice_service: VoiceService | None,
        model_router: object | None = None,
        parent: QWidget | None = None,
    ) -> None:
        super().__init__(parent)
        self.chat_vm = chat_vm
        self.character_vm = character_vm
        self.provider_vm = provider_vm
        self._voice_service = voice_service
        self._model_router = model_router
        self._active_stream_msg_id: str | None = None

        root = QHBoxLayout(self)
        root.setContentsMargins(0, 0, 0, 0)
        root.setSpacing(0)

        # ---- 左：角色侧边栏 ----
        self.sidebar = CharacterSidebar(character_vm)
        self.sidebar.new_character_requested.connect(self._open_new_character)
        self.sidebar.character_selected.connect(self._on_character_selected)
        root.addWidget(self.sidebar)

        # ---- 中：对话中心 ----
        center = QVBoxLayout()
        center.setContentsMargins(0, 0, 0, 0)
        center.setSpacing(0)

        top_bar = QFrame()
        top_bar.setObjectName("topBar")
        top_bar.setFixedHeight(52)
        top_layout = QHBoxLayout(top_bar)
        top_layout.setContentsMargins(20, 8, 20, 8)
        top_layout.setSpacing(12)
        self._page_title = QLabel("Nexus 对话")
        self._page_title.setObjectName("pageTitle")
        self._page_title.setTextFormat(Qt.TextFormat.PlainText)
        self._status_pill = StatusPill()
        # **先订阅再取当前值**：反过来的话，状态恰好在两句之间变化时，
        # 药丸会永远停在旧值（状态栏却是对的）——本地模型探活很快，
        # 这个窗口期真的会被撞上。
        provider_vm.status_changed.connect(self._status_pill.set_status)
        self._status_pill.set_status(provider_vm.status)
        # 状态药丸只有 error 态可点，连接正常时用户就没有入口去换模型了——
        # 这里补一个常驻的"模型服务"按钮，随时能开 Provider 配置对话框。
        self._provider_btn = QPushButton("⚙ 模型服务")
        self._provider_btn.setObjectName("ghost")
        self._provider_btn.setToolTip("配置模型服务（地址 / API Key / 模型）")
        self._provider_btn.clicked.connect(self._open_provider_config)
        top_layout.addWidget(self._page_title)
        top_layout.addStretch(1)
        top_layout.addWidget(self._status_pill)
        top_layout.addWidget(self._provider_btn)
        center.addWidget(top_bar)

        self.chat_area = ChatArea()
        center.addWidget(self.chat_area, 1)

        # 错误横幅（默认隐藏；按错误类型切换「重试」/「配置」按钮）
        self._error_banner = QFrame()
        self._error_banner.setObjectName("errorBanner")
        banner_layout = QHBoxLayout(self._error_banner)
        banner_layout.setContentsMargins(12, 6, 12, 6)
        self._error_text = QLabel("")
        self._error_text.setObjectName("errorBannerText")
        self._error_text.setWordWrap(True)
        self._error_text.setTextFormat(Qt.TextFormat.PlainText)
        self._retry_btn = QPushButton("↻ 重试")
        self._retry_btn.clicked.connect(self._retry_last)
        self._config_btn = QPushButton("⚙ 打开 Provider 配置")
        self._config_btn.clicked.connect(self._open_provider_config)
        self._dismiss_btn = QPushButton("关闭")
        self._dismiss_btn.setObjectName("ghost")
        self._dismiss_btn.clicked.connect(self.hide_error_banner)
        banner_layout.addWidget(self._error_text, 1)
        banner_layout.addWidget(self._retry_btn)
        banner_layout.addWidget(self._config_btn)
        banner_layout.addWidget(self._dismiss_btn)
        self._error_banner.setVisible(False)
        center.addWidget(self._error_banner)

        self.input_bar = InputBar(voice_service)
        self.input_bar.send_requested.connect(self._send_text)
        self.input_bar.send_with_attachments.connect(self._send_with_attachments)
        self.input_bar.image_picked.connect(self._on_image_picked)
        self.input_bar.stop_requested.connect(self.chat_vm.stop_generation)
        center.addWidget(self.input_bar)

        center_widget = QWidget()
        center_widget.setLayout(center)
        root.addWidget(center_widget, 1)

        # ---- 右：角色信息面板 ----
        self.info_panel = CharacterInfoPanel()
        self.info_panel.edit_requested.connect(self._open_edit_character)
        root.addWidget(self.info_panel)

        # ---- ViewModel 信号接线 ----
        character_vm.characters_loaded.connect(self._on_characters_loaded)
        chat_vm.history_loading.connect(self._on_history_loading)
        chat_vm.history_loaded.connect(self._on_history_loaded)
        chat_vm.message_added.connect(self._on_message_added)
        chat_vm.stream_started.connect(self._on_stream_started)
        chat_vm.stream_chunk.connect(self._on_stream_chunk)
        chat_vm.stream_finished.connect(self._on_stream_finished)
        chat_vm.stream_failed.connect(self._on_stream_failed)
        chat_vm.generation_active.connect(self.input_bar.set_generating)
        chat_vm.history_cleared.connect(self.chat_area.clear_messages)
        chat_vm.message_removed.connect(self.chat_area.remove_message)
        # error 态药丸可点击 → 打开 Provider 配置
        self._status_pill.clicked.connect(self._open_provider_config)

        # 首次加载
        self.sidebar.show_loading()
        character_vm.refresh()

    # ------------------------------------------------------------------
    # 角色选择
    # ------------------------------------------------------------------
    def _on_characters_loaded(self, characters: list) -> None:
        if self.sidebar.selected_character_id() is None and characters:
            self.sidebar.select_character(characters[0].id)

    def _on_character_selected(self, character_id: str) -> None:
        character = self.character_vm.get_character(character_id)
        if character is None:
            return
        self.chat_area.set_character_context(character.name, character.avatar_color)
        self._page_title.setText(character.name)
        self.info_panel.set_character(character)
        self.chat_vm.set_character(character)

    def _open_new_character(self) -> None:
        dialog = CharacterEditorDialog(
            self.character_vm,
            character=None,
            parent=self,
            provider_vm=self.provider_vm,
            bindings=self._model_bindings(),
            on_bind=self._bind_model,
            voice_service=self._voice_service,
        )
        dialog.exec()

    def _open_edit_character(self, character: Character) -> None:
        dialog = CharacterEditorDialog(
            self.character_vm,
            character=character,
            parent=self,
            provider_vm=self.provider_vm,
            bindings=self._model_bindings(),
            on_bind=self._bind_model,
            voice_service=self._voice_service,
        )
        dialog.exec()
        updated = self.character_vm.get_character(character.id)
        if updated is not None:
            self.info_panel.set_character(updated)

    # ------------------------------------------------------------------
    # 角色 → 模型绑定
    # ------------------------------------------------------------------
    def _model_bindings(self) -> dict:
        """当前所有角色的模型绑定（供角色编辑对话框显示"已绑定"）。"""
        router = self._model_router
        if router is None:
            return {}
        try:
            lister = getattr(router, "list_bindings", None)
            if callable(lister):
                return dict(lister())
        except Exception:  # noqa: BLE001 - 取不到就当没有绑定
            return {}
        return {}

    def _bind_model(self, character_id: str, provider_id: str, model_id: str) -> bool:
        """把角色绑定到某个 Provider 的模型（由角色编辑对话框调用）。"""
        router = self._model_router
        if router is None:
            return False
        binder = getattr(router, "bind", None)
        if not callable(binder):
            return False
        try:
            binder(character_id, provider_id, model_id)
        except Exception:  # noqa: BLE001 - 绑定失败由界面提示
            return False
        return True

    # ------------------------------------------------------------------
    # 发送 / 流式 / 错误
    # ------------------------------------------------------------------
    def _send_text(self, text: str) -> None:
        self.hide_error_banner()
        self.chat_vm.send(text)
        self.input_bar.clear_input()
        self.input_bar.focus_input()

    def _send_with_attachments(self, text: str, attachments: list) -> None:
        """带图片发送。"""
        self.hide_error_banner()
        self.chat_vm.send(text, attachments=attachments)
        self.input_bar.clear_input()
        self.input_bar.set_attachments([])
        self.input_bar.focus_input()

    def _on_image_picked(self, path: str) -> None:
        """把选中的图片存进缓存目录，变成附件描述符。"""
        from nexus_ai.services.chat.attachments import (
            ImageTooLargeError,
            UnsupportedImageError,
            describe_image,
            save_image,
        )

        try:
            data = _read_file_bytes(path)
            attachment = save_image(data, path)
        except (UnsupportedImageError, ImageTooLargeError) as exc:
            self._show_error(f"图片无法附加：{exc}")
            return
        except OSError as exc:
            self._show_error(f"读取图片失败：{exc}")
            return
        current = list(self.input_bar._attachments)
        current.append(attachment)
        self.input_bar.set_attachments(current)

    def _on_history_loading(self) -> None:
        self.chat_area.clear_messages()

    def _on_history_loaded(self, messages: list) -> None:
        self.chat_area.load_history(messages)

    def _on_message_added(self, message) -> None:
        self.chat_area.add_message(message)

    def _on_stream_started(self, message_id: str) -> None:
        self._active_stream_msg_id = message_id

    def _on_stream_chunk(self, message_id: str, delta: str) -> None:
        self.chat_area.append_chunk(message_id, delta)

    def _on_stream_finished(self, message_id: str) -> None:
        if self._active_stream_msg_id == message_id:
            self._active_stream_msg_id = None
        self.chat_area.finish_message(message_id)

    # -- 错误分类与重试 ----------------------------------------------------
    # 关键词启发式：网络类错误可重试；配置类错误引导用户修改 Provider。
    _NETWORK_ERROR_KEYWORDS = (
        "网络", "连接", "超时", "timeout", "timed out", "unreachable",
        "refused", "reset", "断开", "eof", "dns",
    )
    _CONFIG_ERROR_KEYWORDS = (
        "401", "403", "密钥", "api key", "api_key", "unauthorized",
        "认证", "鉴权", "模型", "model", "无效", "invalid", "配置",
    )

    @classmethod
    def classify_error(cls, error: str) -> str:
        """把错误文本粗分类为 ``network``（可重试）或 ``config``（引导配置）。"""
        lowered = (error or "").lower()
        if any(k in lowered for k in cls._CONFIG_ERROR_KEYWORDS):
            return "config"
        return "network"

    def _on_stream_failed(self, error: str) -> None:
        if self._active_stream_msg_id is not None:
            self.chat_area.mark_error(self._active_stream_msg_id, error)
            self._active_stream_msg_id = None
        kind = self.classify_error(error)
        self._error_text.setText(
            f"请求失败：{error}" + ("\n可尝试：检查网络、模型服务。" if kind == "network" else "")
        )
        self._error_banner.setVisible(True)
        # 网络类 → 提供重试；配置类 → 提供 Provider 配置
        self._retry_btn.setVisible(kind == "network")
        self._config_btn.setVisible(kind == "config")

    def _show_error(self, error: str) -> None:
        """在错误横幅上显示一条提示（不牵涉生成状态）。"""
        self._error_text.setText(error)
        self._error_banner.setVisible(True)
        self._retry_btn.setVisible(False)
        self._config_btn.setVisible(False)

    def hide_error_banner(self) -> None:
        self._error_banner.setVisible(False)

    def _retry_last(self) -> None:
        self.hide_error_banner()
        if self.chat_vm.retry_last():
            self.input_bar.focus_input()

    def _open_provider_config(self) -> None:
        dialog = ProviderConfigDialog(self.provider_vm, parent=self)
        dialog.exec()
