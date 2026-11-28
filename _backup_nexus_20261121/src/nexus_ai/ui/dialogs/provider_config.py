"""模型 Provider 配置 + 连接测试窗口。

* 连接测试由 ProviderService 在自身线程执行（V0.1 Mock 用后台线程模拟），
  UI 全程可交互：按钮进入 loading 态、状态区显示「正在连接…」，
  结果（成功/失败/取消）经 ViewModel 信号回到 GUI 线程。
* 测试成功后把可用模型列表填入模型下拉框。
"""
from __future__ import annotations

from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDialog,
    QFormLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QPushButton,
    QVBoxLayout,
    QWidget,
)

from nexus_ai.ui.viewmodels.interfaces import ProviderConfig
from nexus_ai.ui.viewmodels.provider_vm import ProviderViewModel

_PROVIDER_TYPES = [
    ("openai_compatible", "OpenAI 兼容接口"),
    ("ollama", "Ollama 本地服务"),
    ("custom", "自定义"),
]


class ProviderConfigDialog(QDialog):
    def __init__(self, vm: ProviderViewModel, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._vm = vm
        self._current: ProviderConfig | None = None
        self.setWindowTitle("模型 Provider 配置")
        self.setMinimumSize(720, 480)

        root = QVBoxLayout(self)
        body = QHBoxLayout()
        body.setSpacing(16)
        root.addLayout(body, 1)

        # ---- 左：Provider 列表 ----
        left = QVBoxLayout()
        left_title = QLabel("已配置 Provider")
        left_title.setObjectName("panelTitle")
        self._list = QListWidget()
        self._list.itemSelectionChanged.connect(self._on_select_provider)
        self._new_btn = QPushButton("＋ 新建 Provider")
        self._new_btn.clicked.connect(self._on_new)
        left.addWidget(left_title)
        left.addWidget(self._list, 1)
        left.addWidget(self._new_btn)
        left_widget = QWidget()
        left_widget.setLayout(left)
        left_widget.setFixedWidth(200)
        body.addWidget(left_widget)

        # ---- 右：表单 ----
        form_box = QVBoxLayout()
        form_box.setSpacing(10)
        form = QFormLayout()
        form.setSpacing(10)

        self._name_edit = QLineEdit()
        self._name_edit.setPlaceholderText("例如：OpenAI 官方 / 本地 Ollama")
        form.addRow(QLabel("名称"), self._name_edit)

        self._type_combo = QComboBox()
        for _code, label in _PROVIDER_TYPES:
            self._type_combo.addItem(label)
        form.addRow(QLabel("类型"), self._type_combo)

        self._url_edit = QLineEdit()
        self._url_edit.setPlaceholderText("https://api.example.com/v1")
        form.addRow(QLabel("接口地址"), self._url_edit)

        self._key_edit = QLineEdit()
        self._key_edit.setEchoMode(QLineEdit.EchoMode.Password)
        self._key_edit.setPlaceholderText("sk-…（本地服务可留空）")
        form.addRow(QLabel("API Key"), self._key_edit)

        self._model_combo = QComboBox()
        self._model_combo.setEditable(True)
        self._model_combo.setPlaceholderText("模型 ID，测试成功后可从列表选择")
        form.addRow(QLabel("默认模型"), self._model_combo)

        self._enabled_check = QCheckBox("启用该 Provider")
        self._enabled_check.setChecked(True)
        form.addRow(self._enabled_check)

        form_box.addLayout(form)

        # ---- 连接测试区 ----
        self._test_status = QLabel("尚未测试连接。")
        self._test_status.setObjectName("muted")
        self._test_status.setWordWrap(True)
        self._test_detail = QLabel("")
        self._test_detail.setObjectName("mutedSmall")
        self._test_detail.setWordWrap(True)
        form_box.addWidget(self._test_status)
        form_box.addWidget(self._test_detail)

        test_row = QHBoxLayout()
        self._test_btn = QPushButton("测试连接")
        self._test_btn.clicked.connect(self._on_test)
        self._cancel_test_btn = QPushButton("取消测试")
        self._cancel_test_btn.setObjectName("ghost")
        self._cancel_test_btn.clicked.connect(self._vm.cancel_connection_test)
        self._cancel_test_btn.setVisible(False)
        test_row.addWidget(self._test_btn)
        test_row.addWidget(self._cancel_test_btn)
        test_row.addStretch(1)
        form_box.addLayout(test_row)

        form_box.addStretch(1)

        bottom_row = QHBoxLayout()
        self._error_label = QLabel("")
        self._error_label.setObjectName("formError")
        bottom_row.addWidget(self._error_label, 1)
        self._save_btn = QPushButton("保存配置")
        self._save_btn.setObjectName("primary")
        self._save_btn.clicked.connect(self._on_save)
        close_btn = QPushButton("关闭")
        close_btn.clicked.connect(self.accept)
        bottom_row.addWidget(close_btn)
        bottom_row.addWidget(self._save_btn)
        form_box.addLayout(bottom_row)

        form_widget = QWidget()
        form_widget.setLayout(form_box)
        body.addWidget(form_widget, 1)

        # ---- ViewModel 接线 ----
        self._vm.test_started.connect(self._on_test_started)
        self._vm.test_finished.connect(self._on_test_finished)
        self._vm.provider_saved.connect(self._on_provider_saved)
        self._vm.save_failed.connect(
            lambda err: self._error_label.setText(f"保存失败：{err}")
        )

        self._reload_list()

    # ------------------------------------------------------------------
    def _reload_list(self) -> None:
        self._list.blockSignals(True)
        self._list.clear()
        providers = self._vm.list_providers()
        for cfg in providers:
            item = QListWidgetItem(cfg.name or cfg.id)
            item.setData(Qt.ItemDataRole.UserRole, cfg.id)
            self._list.addItem(item)
        self._list.blockSignals(False)
        if providers and self._current is None:
            self._list.setCurrentRow(0)

    def _on_select_provider(self) -> None:
        items = self._list.selectedItems()
        if not items:
            return
        pid = items[0].data(Qt.ItemDataRole.UserRole)
        for cfg in self._vm.list_providers():
            if cfg.id == pid:
                self._fill_form(cfg)
                return

    def _fill_form(self, cfg: ProviderConfig) -> None:
        self._current = cfg
        self._name_edit.setText(cfg.name)
        type_index = next(
            (i for i, (code, _) in enumerate(_PROVIDER_TYPES) if code == cfg.provider_type), 0
        )
        self._type_combo.setCurrentIndex(type_index)
        self._url_edit.setText(cfg.base_url)
        self._key_edit.setText(cfg.api_key)
        self._model_combo.setCurrentText(cfg.model_id)
        self._enabled_check.setChecked(cfg.enabled)
        self._test_status.setText("尚未测试连接。")
        self._test_detail.setText("")

    def _on_new(self) -> None:
        self._current = None
        self._name_edit.clear()
        self._type_combo.setCurrentIndex(0)
        self._url_edit.clear()
        self._key_edit.clear()
        self._model_combo.clear()
        self._enabled_check.setChecked(True)
        self._test_status.setText("尚未测试连接。")
        self._test_detail.setText("")
        self._name_edit.setFocus()

    # ------------------------------------------------------------------
    def _collect_config(self) -> ProviderConfig:
        type_index = self._type_combo.currentIndex()
        base = self._current
        return ProviderConfig(
            id=base.id if base else "",
            name=self._name_edit.text().strip() or "未命名 Provider",
            provider_type=_PROVIDER_TYPES[type_index][0],
            base_url=self._url_edit.text().strip(),
            api_key=self._key_edit.text().strip(),
            model_id=self._model_combo.currentText().strip(),
            enabled=self._enabled_check.isChecked(),
        )

    def _on_test(self) -> None:
        self._error_label.setText("")
        self._vm.start_connection_test(self._collect_config())

    def _on_test_started(self) -> None:
        self._test_btn.setEnabled(False)
        self._test_btn.setText("测试中…")
        self._cancel_test_btn.setVisible(True)
        self._test_status.setText("正在连接…（可随时取消，UI 不会卡住）")

    def _on_test_finished(self, result) -> None:
        self._test_btn.setEnabled(True)
        self._test_btn.setText("测试连接")
        self._cancel_test_btn.setVisible(False)
        if result.cancelled:
            self._test_status.setText("测试已取消。")
            self._test_detail.setText("")
            return
        if result.ok:
            self._test_status.setText(f"✓ {result.message}")
            self._test_detail.setText(
                f"延迟 {result.latency_ms:.0f}ms · 可用模型 {len(result.model_list)} 个："
                f"{', '.join(result.model_list) or '（无）'}"
            )
            current = self._model_combo.currentText().strip()
            self._model_combo.clear()
            self._model_combo.addItems(result.model_list)
            if current:
                idx = self._model_combo.findText(current)
                self._model_combo.setCurrentIndex(idx if idx >= 0 else 0)
        else:
            self._test_status.setText(f"✗ {result.message}")
            self._test_detail.setText("请检查接口地址、密钥与本地服务状态。")

    # ------------------------------------------------------------------
    def _on_save(self) -> None:
        self._error_label.setText("")
        self._save_btn.setEnabled(False)
        self._save_btn.setText("保存中…")
        self._vm.save_provider(self._collect_config())

    def _on_provider_saved(self, cfg: ProviderConfig) -> None:
        self._save_btn.setEnabled(True)
        self._save_btn.setText("保存配置")
        self._current = cfg
        self._reload_list()
        # 重新选中刚保存的项
        for row in range(self._list.count()):
            item = self._list.item(row)
            if item.data(Qt.ItemDataRole.UserRole) == cfg.id:
                self._list.setCurrentRow(row)
                break
