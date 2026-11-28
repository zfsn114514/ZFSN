"""实时语音对话界面。

设计目标：**像打电话一样**——一个大的角色形象 + 连续的状态动画 +
一行行滚动的对话记录，而不是"录音按钮 + 转文字按钮"的拼凑。

状态动画由 :class:`_StateOrb` 绘制：
* 空闲：静止的圆环；
* 聆听：随麦克风电平起伏的波纹；
* 思考：旋转的点；
* 说话：向外扩散的声波。
"""
from __future__ import annotations

import math

from PySide6.QtCore import QRectF, Qt, QTimer, Signal
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import (
    QFrame,
    QHBoxLayout,
    QLabel,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QTextBrowser,
    QVBoxLayout,
    QWidget,
)

from nexus_ai.services.voice.realtime import RealtimeState

#: 各状态对应的配色与文案
_STATE_STYLE = {
    RealtimeState.IDLE: ("#777184", "待机中"),
    RealtimeState.LISTENING: ("#8BCEB4", "正在聆听…"),
    RealtimeState.THINKING: ("#E9C47A", "正在思考…"),
    RealtimeState.SPEAKING: ("#A78BFA", "正在说话…"),
    RealtimeState.ERROR: ("#F08B91", "出错了"),
}


class _StateOrb(QWidget):
    """状态动画球（自己绘制，不依赖任何图片资源）。"""

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self.setMinimumSize(180, 180)
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Expanding)
        self._state = RealtimeState.IDLE
        self._level = 0.0        # 麦克风电平 0..1
        self._phase = 0.0
        self._color = QColor("#777184")
        self._timer = QTimer(self)
        self._timer.setInterval(33)  # ~30fps
        self._timer.timeout.connect(self._tick)

    def set_state(self, state: str) -> None:
        self._state = state
        color, _text = _STATE_STYLE.get(state, ("#8b93a1", ""))
        self._color = QColor(color)
        self.update()

    def set_level(self, level: float) -> None:
        """麦克风电平（0..1），让"聆听"状态随说话起伏。"""
        self._level = max(0.0, min(1.0, float(level)))
        self.update()

    def start_animation(self) -> None:
        if not self._timer.isActive():
            self._timer.start()

    def stop_animation(self) -> None:
        self._timer.stop()

    def _tick(self) -> None:
        self._phase = (self._phase + 0.06) % (2 * math.pi)
        self.update()

    def paintEvent(self, event) -> None:  # noqa: N802 (Qt 命名)
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        rect = QRectF(self.rect()).adjusted(16, 16, -16, -16)
        center = rect.center()
        radius = min(rect.width(), rect.height()) / 2.0

        painter.setPen(Qt.PenStyle.NoPen)
        # 球的尺寸跟着**真实麦克风电平**变化：说话时鼓起来，安静时收回去。
        level = max(0.0, min(1.0, float(self._level)))
        painter.setBrush(QColor(self._color.red(), self._color.green(), self._color.blue(), 40))
        painter.drawEllipse(
            center, radius * (0.42 + 0.20 * level), radius * (0.42 + 0.20 * level)
        )

        painter.setBrush(self._color)
        painter.drawEllipse(
            center, radius * (0.30 + 0.14 * level), radius * (0.30 + 0.14 * level)
        )

        if self._state == RealtimeState.LISTENING:
            # 麦克风波纹：半径随说话起伏，振幅跟着电平
            for index in range(3):
                wave = (self._phase / (2 * math.pi) + index / 3.0) % 1.0
                r = radius * (0.45 + wave * (0.25 + 0.45 * level))
                alpha = int(150 * (1.0 - wave))
                painter.setPen(QPen(QColor(self._color.red(), self._color.green(),
                                           self._color.blue(), alpha), 2))
                painter.setBrush(Qt.BrushStyle.NoBrush)
                painter.drawEllipse(center, r, r)
        elif self._state == RealtimeState.THINKING:
            # 思考：转圈的小点
            painter.setPen(Qt.PenStyle.NoPen)
            for index in range(8):
                angle = self._phase + index * math.pi / 4
                dot = center + radius * 0.5 * math.cos(angle), radius * 0.5 * math.sin(angle)
                alpha = int(60 + 195 * (index / 8.0))
                painter.setBrush(QColor(self._color.red(), self._color.green(),
                                        self._color.blue(), alpha))
                painter.drawEllipse(QRectF(dot.x() - 4, dot.y() - 4, 8, 8))
        elif self._state == RealtimeState.SPEAKING:
            # 说话：扩散的声波
            for index in range(3):
                wave = (self._phase / (2 * math.pi) + index / 3.0) % 1.0
                r = radius * (0.4 + wave * 0.55)
                alpha = int(170 * (1.0 - wave))
                painter.setPen(QPen(QColor(self._color.red(), self._color.green(),
                                           self._color.blue(), alpha), 2.5))
                painter.setBrush(Qt.BrushStyle.NoBrush)
                painter.drawEllipse(center, r, r)
        painter.end()


class VoicePage(QWidget):
    """实时语音对话页。"""

    #: 退出语音模式（回到普通聊天）
    exit_requested = Signal()
    #: 需要切换到某个角色
    character_requested = Signal(str)

    def __init__(self, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._character_id = ""
        self._character_name = ""

        root = QVBoxLayout(self)
        root.setContentsMargins(32, 24, 32, 24)
        root.setSpacing(16)

        title = QLabel("实时语音对话")
        title.setObjectName("pageTitle")
        root.addWidget(title)

        hint = QLabel(
            "像打电话一样直接说话：人物会听见并用声音回应。"
            "人物说话时你可以随时插话打断。"
        )
        hint.setObjectName("mutedSmall")
        hint.setWordWrap(True)
        root.addWidget(hint)

        # ---- 中间：形象 + 状态 ----
        center = QHBoxLayout()
        center.setSpacing(24)

        self._orb = _StateOrb()
        center.addWidget(self._orb, 1)

        side = QVBoxLayout()
        side.setSpacing(10)
        self._avatar = QLabel("NEXUS")
        self._avatar.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._avatar.setStyleSheet("font-size: 13px; letter-spacing: 3px; color: #D4C4FF; font-weight: 700;")
        side.addWidget(self._avatar)
        self._name = QLabel("未选择角色")
        self._name.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._name.setStyleSheet("font-size: 16px; font-weight: 600;")
        side.addWidget(self._name)
        self._state_label = QLabel("待机中")
        self._state_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._state_label.setObjectName("muted")
        side.addWidget(self._state_label)
        side.addStretch(1)
        center.addLayout(side)
        root.addLayout(center)

        # ---- 对话记录 ----
        self._transcript = QTextBrowser()
        self._transcript.setObjectName("voiceTranscript")
        self._transcript.setMinimumHeight(120)
        self._transcript.setOpenExternalLinks(False)
        root.addWidget(self._transcript, 1)

        # ---- 实时识别字幕（partial）----
        # 旧实现把 partial 文本直接丢掉了，只拿它的长度去伪造电平；
        # 用户看不到"它现在听到了什么"，实时语音少了最重要的一块反馈。
        self._partial_label = QLabel("")
        self._partial_label.setObjectName("muted")
        self._partial_label.setWordWrap(True)
        self._partial_label.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._partial_label.setVisible(False)
        root.addWidget(self._partial_label)

        # ---- 控制 ----
        buttons = QHBoxLayout()
        self._toggle_btn = QPushButton("▶ 开始语音对话")
        self._toggle_btn.setObjectName("primary")
        self._toggle_btn.clicked.connect(self._on_toggle)
        self._mute_btn = QPushButton("🔇 停止朗读")
        self._mute_btn.setObjectName("ghost")
        self._mute_btn.clicked.connect(self._on_stop_speaking)
        self._exit_btn = QPushButton("退出语音模式")
        self._exit_btn.setObjectName("ghost")
        self._exit_btn.clicked.connect(self.exit_requested.emit)
        buttons.addWidget(self._toggle_btn)
        buttons.addWidget(self._mute_btn)
        buttons.addStretch(1)
        buttons.addWidget(self._exit_btn)
        root.addLayout(buttons)

        self._orb.set_state(RealtimeState.IDLE)
        self._orb.stop_animation()

    def showEvent(self, event) -> None:  # noqa: N802
        super().showEvent(event)
        self._orb.start_animation()

    def hideEvent(self, event) -> None:  # noqa: N802
        super().hideEvent(event)
        self._orb.stop_animation()

    # ------------------------------------------------------------------
    def set_character(self, character_id: str, name: str) -> None:
        self._character_id = character_id
        self._character_name = name
        self._name.setText(name or "未选择角色")
        self._avatar.setText("NEXUS")

    def set_state(self, state: str) -> None:
        self._orb.set_state(state)
        _color, text = _STATE_STYLE.get(state, ("#8b93a1", state))
        self._state_label.setText(text)

    def set_level(self, level: float) -> None:
        self._orb.set_level(level)

    def append_user_text(self, text: str) -> None:
        self._transcript.append(f"<b style='color:#b9c4e6'>你：</b>{text}")

    def append_partial_text(self, text: str) -> None:
        """显示识别中的中间结果（实时字幕）。

        每次 partial 覆盖上一次；最终结果落进对话记录后自动收起。
        """
        self._partial_label.setText(f"正在识别：{text}" if text else "")
        self._partial_label.setVisible(bool(text))

    def clear_partial_text(self) -> None:
        """收起实时字幕（最终结果已入记录时调用）。"""
        self._partial_label.setText("")
        self._partial_label.setVisible(False)

    def append_reply_text(self, text: str) -> None:
        # 流式刷新最后一条
        self._transcript.append(f"<b style='color:#4caf7d'>{self._character_name or '对方'}：</b>{text}")

    def append_error(self, message: str) -> None:
        self._transcript.append(f"<span style='color:#e05c5c'>⚠ {message}</span>")

    def clear_transcript(self) -> None:
        self._transcript.clear()

    def set_running(self, running: bool) -> None:
        self._toggle_btn.setText("■ 结束语音对话" if running else "▶ 开始语音对话")

    # ------------------------------------------------------------------
    def _on_toggle(self) -> None:
        toggle = getattr(self, "_on_toggle_requested", None)
        if callable(toggle):
            toggle()

    def _on_stop_speaking(self) -> None:
        stopper = getattr(self, "_on_stop_speech_requested", None)
        if callable(stopper):
            stopper()
