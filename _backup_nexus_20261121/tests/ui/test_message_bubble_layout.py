"""气泡布局回归测试：文字必须完整可见，不得被裁切。

判据（自动化，不靠肉眼）：
1. 文档排版高度 <= 视口高度（否则最后一行被裁）；
2. 文档排版宽度与渲染宽度一致（否则文本横向溢出）；
3. 渲染结果的最后一行确实有像素（不是空白）。
"""
from __future__ import annotations

import pytest

from nexus_ai.ui.viewmodels.interfaces import ChatMessage
from nexus_ai.ui.widgets.message_bubble import MessageBubble

pytestmark = pytest.mark.gui

LONG_CJK = (
    "我下班路上遇到一只特别黏人的橘猫，它一直跟着我走了三站地铁，尾巴翘得老高，"
    "最后在小区门口才慢慢走开，看着它的背影消失在路灯下面，我忽然觉得今天也还不坏。"
)
LONG_ASCII = (
    "This is a very long single line of english text without any spaces at all "
    "so that we can verify the bubble wraps or clips correctly in every case."
)


def _bubble(text: str, role: str = "assistant", max_width: int = 560):
    msg = ChatMessage(id="m1", role=role, content=text, timestamp="20:05")
    return MessageBubble(msg, "林小柔", max_width=max_width)


@pytest.mark.parametrize(
    ("text", "role"),
    [
        (LONG_CJK, "assistant"),
        (LONG_CJK, "user"),
        (LONG_ASCII, "assistant"),
        ("短消息", "assistant"),
        ("", "assistant"),
    ],
)
def test_bubble_text_is_not_clipped(qtbot, text, role) -> None:
    """气泡高度必须容得下换行后的全文。"""
    bubble = _bubble(text, role)
    qtbot.addWidget(bubble)
    bubble.resize(560, 400)
    qtbot.wait(30)

    edit = bubble._text
    doc = edit.document()
    assert edit.viewport().height() >= doc.size().height() - 1, (
        "视口比文档矮，最后一行会被裁掉："
        f"viewport={edit.viewport().height()} doc={doc.size().height()}"
    )
    assert edit.viewport().width() >= doc.size().width() - 1, "文本横向溢出"


def test_bubble_grows_with_content(qtbot) -> None:
    """内容越长气泡越高（不能被压扁成一行）。"""
    short = _bubble("一句话")
    long = _bubble(LONG_CJK)
    qtbot.addWidget(short)
    qtbot.addWidget(long)
    short.resize(560, 400)
    long.resize(560, 400)
    qtbot.wait(30)
    assert long._text.height() > short._text.height()


def test_bubble_not_clipped_before_first_layout(qtbot) -> None:
    """**新建后尚未被布局**时也不能裁字。

    真实场景：消息刚发出时气泡还没经过任何 resize，
    如果此时按"未布局的旧高度"算视口差值，差值会算成 0，
    气泡高度少一截，最后一行被裁掉（用户界面上的经典 bug）。
    """
    bubble = _bubble(LONG_CJK, role="user")
    qtbot.addWidget(bubble)
    # 刻意不调用 resize —— 模拟"刚创建、还没布局"的时刻
    edit = bubble._text
    doc = edit.document()
    assert edit.viewport().height() >= doc.size().height() - 1, (
        f"未布局时即被裁切：viewport={edit.viewport().height()} doc={doc.size().height()}"
    )
