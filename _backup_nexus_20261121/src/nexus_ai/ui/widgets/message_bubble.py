"""消息气泡：支持流式追加、自适应宽度、错误态。

关键点：
* 使用只读 QTextEdit + WrapAtWordBoundaryOrAnywhere —— 超长无空格文本也能
  正常换行，不破坏布局。
* 宽度取「文档理想宽度」与容器最大宽度的较小值；高度按换行后文档高度
  动态计算（气泡宽度 = 文本宽度 + 内边距）。
* 流式输出时在末尾追加光标符号，结束后移除。
* 外层 MessageBubble 是透明行容器：助手消息头像在左、用户消息头像在右。
"""
from __future__ import annotations

import time

from PySide6.QtCore import QRect, Qt
from PySide6.QtGui import QTextOption
from PySide6.QtWidgets import QFrame, QHBoxLayout, QLabel, QTextEdit, QVBoxLayout, QWidget

from nexus_ai.ui.viewmodels.interfaces import ChatMessage
from nexus_ai.ui.widgets.avatar import AvatarLabel

STREAM_CURSOR = "▌"
_PAD_H = 10        # 气泡内水平留白
_GAP = 10          # 气泡与头像间距
_MIN_TEXT_W = 40

#: ``(水平差值, 垂直差值)`` —— 控件尺寸与视口尺寸的固定差，懒加载后缓存
_TEXT_MARGINS: tuple[int, int] | None = None


def _text_margins() -> tuple[int, int]:
    """量测 QTextEdit「控件尺寸 - 视口尺寸」的固定差值。

    QSS 给 ``#bubbleText`` 加了边距，QTextEdit 内部也有留白，
    视口因此比控件小。差值与内容无关，用一个离屏探针量一次即可。

    必须在**最终视口宽度**上排版，否则按错误宽度算出的行数与渲染不一致，
    气泡就会裁掉最后一行。
    """
    global _TEXT_MARGINS
    if _TEXT_MARGINS is None:
        probe = QTextEdit()
        probe.setObjectName("bubbleText")
        probe.setFrameShape(QFrame.Shape.NoFrame)
        probe.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        probe.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        probe.setWordWrapMode(QTextOption.WrapMode.WrapAtWordBoundaryOrAnywhere)
        probe.document().setDocumentMargin(0)
        probe.setMinimumHeight(0)
        probe.setMaximumHeight(16777215)
        # 必须 polish：QSS 的边距是在 polish 时才生效的，
        # 否则量到的是"无样式"的差值，与真实控件对不上。
        probe.ensurePolished()
        probe.resize(200, 200)
        _TEXT_MARGINS = (
            max(0, probe.width() - probe.viewport().width()),
            max(0, probe.height() - probe.viewport().height()),
        )
        probe.deleteLater()
    return _TEXT_MARGINS


class MessageBubble(QWidget):
    def __init__(
        self,
        message: ChatMessage,
        character_name: str,
        avatar_color: str = "",
        max_width: int = 560,
        parent: QWidget | None = None,
    ) -> None:
        super().__init__(parent)
        self.message = message
        self._max_width = max(160, max_width)
        self._is_user = message.role == "user"

        # ---- 内层气泡框 ----
        self.bubble = QFrame()
        self.bubble.setObjectName("bubbleUser" if self._is_user else "bubbleAssistant")
        if message.error:
            self.bubble.setProperty("error", True)

        self._meta = QLabel(self._meta_text())
        self._meta.setObjectName("bubbleMetaUser" if self._is_user else "bubbleMeta")
        self._meta.setTextFormat(Qt.TextFormat.PlainText)

        self._text = QTextEdit()
        self._text.setObjectName("bubbleText")
        self._text.setReadOnly(True)
        self._text.setFrameShape(QFrame.Shape.NoFrame)
        self._text.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self._text.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self._text.setWordWrapMode(QTextOption.WrapMode.WrapAtWordBoundaryOrAnywhere)
        self._text.document().setDocumentMargin(0)
        self._text.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        self._text.setText(message.content + (STREAM_CURSOR if message.streaming else ""))

        bubble_layout = QVBoxLayout(self.bubble)
        bubble_layout.setContentsMargins(_PAD_H, 7, _PAD_H, 7)
        bubble_layout.setSpacing(2)
        bubble_layout.addWidget(self._meta)
        bubble_layout.addWidget(self._text)

        # ---- 外层行 ----
        self._avatar = AvatarLabel(
            "你" if self._is_user else character_name,
            size=32,
            color="#4a5568" if self._is_user else avatar_color,
        )
        row = QHBoxLayout(self)
        row.setContentsMargins(0, 3, 0, 3)
        row.setSpacing(_GAP)
        if self._is_user:
            row.addStretch(1)
            row.addWidget(self.bubble, 0, Qt.AlignmentFlag.AlignBottom)
            row.addWidget(self._avatar, 0, Qt.AlignmentFlag.AlignBottom)
        else:
            row.addWidget(self._avatar, 0, Qt.AlignmentFlag.AlignBottom)
            row.addWidget(self.bubble, 0, Qt.AlignmentFlag.AlignBottom)
            row.addStretch(1)

        self._relayout()

    # ------------------------------------------------------------------
    def _meta_text(self) -> str:
        author = "你" if self._is_user else self.message.role
        ts = self.message.timestamp or time.strftime("%H:%M")
        suffix = " · 生成中…" if self.message.streaming and not self.message.error else ""
        if self.message.error:
            suffix = " · 出错了"
        return f"{author}  {ts}{suffix}"

    # ------------------------------------------------------------------
    # 内容更新
    # ------------------------------------------------------------------
    def append_stream(self, delta: str) -> None:
        """流式追加文本，保持光标在末尾。"""
        text = self._text.toPlainText()
        had_cursor = text.endswith(STREAM_CURSOR)
        if had_cursor:
            text = text[: -len(STREAM_CURSOR)]
        self._text.setPlainText(text + delta + STREAM_CURSOR)
        self.message.content = text + delta
        self._relayout()

    def finish_stream(self) -> None:
        """生成结束：移除光标、刷新元信息。"""
        self.message.streaming = False
        text = self._text.toPlainText()
        if text.endswith(STREAM_CURSOR):
            self._text.setPlainText(text[: -len(STREAM_CURSOR)])
        self._meta.setText(self._meta_text())
        self._relayout()

    def set_error(self, error: str) -> None:
        """标记为失败态：换错误配色并展示错误说明。"""
        self.message.streaming = False
        self.message.error = error
        self.bubble.setProperty("error", True)
        self.bubble.style().unpolish(self.bubble)
        self.bubble.style().polish(self.bubble)
        self._meta.setText(self._meta_text())
        self._relayout()

    # ------------------------------------------------------------------
    # 布局自适应
    # ------------------------------------------------------------------
    def relayout(self, max_width: int) -> None:
        """容器宽度变化时由 ChatArea 调用。"""
        self._max_width = max(160, max_width)
        self._relayout()

    def _relayout(self) -> None:
        doc = self._text.document()
        max_text = self._max_width - _PAD_H * 2 - 2  # 气泡内边距 + 边框余量
        # 先把文档按可用最大宽度换行，再取"实际所需宽度"，
        # 避免 idealWidth 依赖上次的窄 textWidth 造成气泡无法变宽的反馈循环。
        doc.setTextWidth(max_text)
        ideal = doc.idealWidth()
        text_w = int(min(max_text, max(_MIN_TEXT_W, ideal)))

        # QTextEdit 的视口比控件窄（QSS 边距 + 内部留白），
        # 差值是常数：用一个离屏探针量一次，全局复用。
        # 必须在**最终视口宽度**上排版，行数才与渲染一致。
        dx, dy = _text_margins()
        wrap_w = max(1, text_w - dx)

        # 用字体度量直接算换行后的高度：**QTextDocument 的排版是惰性的**，
        # setTextWidth 之后立刻读 doc.size() 拿到的是上一次的旧值，
        # 会把高度算小、裁掉最后一行。
        self._text.ensurePolished()
        metrics = self._text.fontMetrics()
        rect = metrics.boundingRect(
            QRect(0, 0, wrap_w, 0),
            Qt.AlignmentFlag.AlignLeft | Qt.TextFlag.TextWordWrap,
            self._text.toPlainText(),
        )
        text_h = int(rect.height())

        self._text.setFixedWidth(text_w)
        # 高度 = 换行后的文本高度 + 视口差值 + 余量
        self._text.setFixedHeight(text_h + dy + 2)
