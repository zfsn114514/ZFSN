"""Provider 管理 ViewModel：状态订阅 + 连接测试。"""
from __future__ import annotations

from PySide6.QtCore import QObject, Signal

from nexus_ai.ui.async_runner import AsyncRunner
from nexus_ai.ui.viewmodels.interfaces import (
    ConnectionTestResult,
    ProviderConfig,
    ProviderService,
    ProviderStatus,
)


class ProviderViewModel(QObject):
    status_changed = Signal(object)            # ProviderStatus
    test_started = Signal()
    test_finished = Signal(object)             # ConnectionTestResult
    provider_saved = Signal(object)            # ProviderConfig
    save_failed = Signal(str)

    def __init__(self, service: ProviderService, parent: QObject | None = None) -> None:
        super().__init__(parent)
        self._service = service
        self._runner = AsyncRunner(self)
        self.current_test_id: str | None = None
        self.status: ProviderStatus = ProviderStatus()
        # 订阅 Provider 状态推送（回调可能来自任意线程，靠信号 marshal）
        service.subscribe_status(self.status_changed.emit)
        self.status = service.get_status()

    # ------------------------------------------------------------------
    def list_providers(self) -> list[ProviderConfig]:
        return self._service.list_providers()

    def refresh_status(self) -> None:
        self.status = self._service.get_status()
        self.status_changed.emit(self.status)

    def save_provider(self, config: ProviderConfig) -> None:
        self._runner.run(
            lambda: self._service.save_provider(config),
            on_success=self.provider_saved.emit,
            on_error=self.save_failed.emit,
        )

    # ------------------------------------------------------------------
    def start_connection_test(self, config: ProviderConfig) -> None:
        if self.current_test_id is not None:
            return  # 已有测试进行中
        self.test_started.emit()
        self.current_test_id = self._service.test_connection(config, self._on_result)

    def cancel_connection_test(self) -> None:
        if self.current_test_id is not None:
            self._service.cancel_test(self.current_test_id)

    def _on_result(self, result: ConnectionTestResult) -> None:
        self.current_test_id = None
        self.test_finished.emit(result)
