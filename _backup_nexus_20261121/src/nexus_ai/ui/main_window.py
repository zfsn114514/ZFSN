"""主窗口：左侧导航 + 页面栈。

导航项（V0.2 共 7 项，全部可点、无灰色占位）
------------------------------------------------
* 💬 对话 —— 聊天主界面
* 🧠 记忆 —— 角色记住的关于你的事
* 🕸 关系 —— 角色之间的关系状态
* 📔 日记 —— 角色用第一人称记录的日子
* ⏱ 时间线 —— 虚拟生活时间线
* 🧪 人格调试器 —— 结构化人格与 System Prompt 预览
* ⚙ 设置 —— Provider、语音与通用设置

新增一个页面的完整步骤：``XxxPage`` 类 + ``XxxViewModel`` + ``Services`` 槽位
（缺位时由 Mock 兜底），在页面栈里占一个索引，导航按钮改成可点即完成，
不需要改动其他页面。
"""
from __future__ import annotations

from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QButtonGroup,
    QFrame,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QPushButton,
    QStackedWidget,
    QVBoxLayout,
    QWidget,
)

from nexus_ai.ui.pages.chat_page import ChatPage
from nexus_ai.ui.pages.journal_page import JournalPage
from nexus_ai.ui.pages.memory_page import MemoryPage
from nexus_ai.ui.pages.persona_debugger_page import PersonaDebuggerPage
from nexus_ai.ui.pages.relationship_page import RelationshipPage
from nexus_ai.ui.pages.settings_page import SettingsPage
from nexus_ai.ui.pages.timeline_page import TimelinePage
from nexus_ai.ui.viewmodels.interfaces import Services
from nexus_ai.ui.viewmodels.chat_vm import ChatViewModel
from nexus_ai.ui.viewmodels.character_vm import CharacterViewModel
from nexus_ai.ui.viewmodels.journal_vm import JournalViewModel
from nexus_ai.ui.viewmodels.memory_vm import MemoryViewModel
from nexus_ai.ui.viewmodels.persona_debugger_vm import PersonaDebuggerViewModel
from nexus_ai.ui.viewmodels.provider_vm import ProviderViewModel
from nexus_ai.ui.viewmodels.relationship_vm import RelationshipViewModel
from nexus_ai.ui.viewmodels.settings_vm import SettingsViewModel
from nexus_ai.ui.viewmodels.timeline_vm import TimelineViewModel

APP_VERSION = "v0.2.0"

#: 尚未实现的扩展模块（保留禁用占位按钮，布局空间已预留）
FUTURE_MODULES = [
    ("📈 性能监控", "性能监控中心（即将推出）"),
]


class MainWindow(QMainWindow):
    PAGE_CHAT = 0
    PAGE_MEMORY = 1
    PAGE_RELATIONSHIP = 2
    PAGE_JOURNAL = 3
    PAGE_TIMELINE = 4
    PAGE_PERSONA = 5
    PAGE_SETTINGS = 6

    def __init__(self, services: Services, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setWindowTitle("Nexus AI")
        self.resize(1280, 800)
        self.setMinimumSize(960, 640)

        # ---- ViewModel 组装（未注入的业务槽位已在 Services 兜底为 Mock）----
        self.character_vm = CharacterViewModel(services.characters, self)
        self.chat_vm = ChatViewModel(services.chat, self)
        self.memory_vm = MemoryViewModel(services.memory, services.characters, self)
        self.provider_vm = ProviderViewModel(services.providers, self)
        self.settings_vm = SettingsViewModel(services.settings, self)
        self.relationship_vm = RelationshipViewModel(
            services.relationship, services.characters, self
        )
        self.journal_vm = JournalViewModel(
            services.journal, services.characters, self
        )
        self.timeline_vm = TimelineViewModel(
            services.simulation, services.characters, services.settings, self
        )
        self.persona_debugger_vm = PersonaDebuggerViewModel(
            services.characters,
            services.persona,
            services.memory,
            services.relationship,
            services.simulation,
            self,
        )

        central = QWidget()
        root = QHBoxLayout(central)
        root.setContentsMargins(0, 0, 0, 0)
        root.setSpacing(0)
        self.setCentralWidget(central)

        # ---- 左侧导航 ----
        nav = QFrame()
        nav.setObjectName("navBar")
        nav.setFixedWidth(168)
        nav_layout = QVBoxLayout(nav)
        nav_layout.setContentsMargins(10, 16, 10, 16)
        nav_layout.setSpacing(4)

        logo = QLabel("◆ Nexus")
        logo.setObjectName("appLogo")
        logo.setTextFormat(Qt.TextFormat.PlainText)
        nav_layout.addWidget(logo)
        nav_layout.addSpacing(12)

        self._nav_group = QButtonGroup(self)
        self._nav_group.setExclusive(True)

        self._chat_nav = self._make_nav_button("💬  对话", self.PAGE_CHAT)
        self._memory_nav = self._make_nav_button("🧠  记忆", self.PAGE_MEMORY)
        self._relationship_nav = self._make_nav_button("🕸  关系", self.PAGE_RELATIONSHIP)
        self._journal_nav = self._make_nav_button("📔  日记", self.PAGE_JOURNAL)
        self._timeline_nav = self._make_nav_button("⏱  时间线", self.PAGE_TIMELINE)
        self._persona_nav = self._make_nav_button("🧪  人格调试器", self.PAGE_PERSONA)
        self._settings_nav = self._make_nav_button("⚙  设置", self.PAGE_SETTINGS)
        self._chat_nav.setChecked(True)
        for button in (
            self._chat_nav,
            self._memory_nav,
            self._relationship_nav,
            self._journal_nav,
            self._timeline_nav,
            self._persona_nav,
            self._settings_nav,
        ):
            nav_layout.addWidget(button)

        nav_layout.addSpacing(10)
        for label, tooltip in FUTURE_MODULES:
            btn = QPushButton(label)
            btn.setObjectName("navBtn")
            btn.setEnabled(False)
            btn.setToolTip(tooltip)
            btn.setCursor(Qt.CursorShape.ForbiddenCursor)
            nav_layout.addWidget(btn)
        nav_layout.addStretch(1)

        footer = QLabel(f"Nexus AI {APP_VERSION}")
        footer.setObjectName("mutedSmall")
        nav_layout.addWidget(footer)

        root.addWidget(nav)

        # ---- 页面栈 ----
        self.stack = QStackedWidget()
        self.chat_page = ChatPage(
            chat_vm=self.chat_vm,
            character_vm=self.character_vm,
            provider_vm=self.provider_vm,
            voice_service=services.voice,
        )
        self.memory_page = MemoryPage(self.memory_vm)
        self.relationship_page = RelationshipPage(self.relationship_vm)
        self.journal_page = JournalPage(self.journal_vm)
        self.timeline_page = TimelinePage(self.timeline_vm)
        self.persona_page = PersonaDebuggerPage(self.persona_debugger_vm)
        self.settings_page = SettingsPage(self.settings_vm)
        self.stack.addWidget(self.chat_page)            # PAGE_CHAT
        self.stack.addWidget(self.memory_page)          # PAGE_MEMORY
        self.stack.addWidget(self.relationship_page)    # PAGE_RELATIONSHIP
        self.stack.addWidget(self.journal_page)         # PAGE_JOURNAL
        self.stack.addWidget(self.timeline_page)        # PAGE_TIMELINE
        self.stack.addWidget(self.persona_page)         # PAGE_PERSONA
        self.stack.addWidget(self.settings_page)        # PAGE_SETTINGS
        root.addWidget(self.stack, 1)

        # 记忆变更后无需跨页刷新（聊天页在下一轮对话时自然读到新记忆），
        # 但保留信号以便未来接入状态提示。
        self.memory_page.memory_changed.connect(self._on_memory_changed)

        self.statusBar().showMessage(
            f"就绪 · PySide6 + qasync · 模型状态：{self.provider_vm.status.state}"
        )
        self.provider_vm.status_changed.connect(self._on_status_changed)

    def closeEvent(self, event) -> None:  # noqa: N802 (Qt 命名)
        # 关闭窗口时结束未完成的生成，防止后台回调访问已销毁的控件
        try:
            self.chat_vm.stop_generation()
        except RuntimeError:
            pass
        super().closeEvent(event)

    # ------------------------------------------------------------------
    def _make_nav_button(self, text: str, page_index: int) -> QPushButton:
        btn = QPushButton(text)
        btn.setObjectName("navBtn")
        btn.setCheckable(True)
        btn.setCursor(Qt.CursorShape.PointingHandCursor)
        self._nav_group.addButton(btn)
        btn.clicked.connect(lambda: self.switch_page(page_index))
        return btn

    def switch_page(self, page_index: int) -> None:
        self.stack.setCurrentIndex(page_index)

    def _on_status_changed(self, status) -> None:
        state_text = {
            "connected": "已连接",
            "connecting": "连接中",
            "disconnected": "未连接",
            "error": "错误",
        }.get(status.state, status.state)
        self.statusBar().showMessage(f"模型状态：{state_text}")

    def _on_memory_changed(self) -> None:
        total = int(self.memory_vm.stats.get("total", 0))
        self.statusBar().showMessage(f"记忆已更新 · 当前共 {total} 条")
