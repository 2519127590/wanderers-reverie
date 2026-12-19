"""WH_MOUSE_LL 低级鼠标捕获控制器：桌面「观景模式（Tab 进 / Esc 或 Tab 退）」。

核心安全原则：
1. 绝不调用 SetSystemCursor 修改全局系统光标资源，杜绝进程异常终止导致光标消失的风险。
2. 64 位安全的 ctypes 签名，回调严格保持 < 0.1ms（只算相对偏移与入队）。
3. 仅在用户主动按 Tab 进入观景模式且桌面处于前台时生效；吞掉 WM_MOUSEMOVE 与点击防误碰桌面图标。
4. 切离桌面前台（Alt+Tab / Win+D 切换 / 弹窗）、按 Esc/Tab 或宿主退出时立即自动退出并可靠恢复鼠标位置。
"""

from __future__ import annotations

import atexit
import ctypes
import logging
import threading
import time
from ctypes import wintypes
from typing import Callable, Optional

from win32_desktop import get_primary_monitor_rect, is_desktop_foreground

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

LRESULT = ctypes.c_ssize_t
WPARAM = ctypes.c_size_t
LPARAM = ctypes.c_ssize_t

WH_MOUSE_LL = 14
WM_MOUSEMOVE = 0x0200
WM_LBUTTONDOWN = 0x0201
WM_LBUTTONUP = 0x0202
WM_RBUTTONDOWN = 0x0204
WM_RBUTTONUP = 0x0205
WM_MBUTTONDOWN = 0x0207
WM_MBUTTONUP = 0x0208
WM_MOUSEWHEEL = 0x020A
WM_QUIT = 0x0012


class MSLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("pt", wintypes.POINT),
        ("mouseData", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


MOUSEHOOKPROC = ctypes.WINFUNCTYPE(LRESULT, ctypes.c_int, WPARAM, LPARAM)

user32.SetWindowsHookExW.argtypes = [ctypes.c_int, MOUSEHOOKPROC, wintypes.HINSTANCE, wintypes.DWORD]
user32.SetWindowsHookExW.restype = ctypes.c_void_p

user32.UnhookWindowsHookEx.argtypes = [ctypes.c_void_p]
user32.UnhookWindowsHookEx.restype = wintypes.BOOL

user32.CallNextHookEx.argtypes = [ctypes.c_void_p, ctypes.c_int, WPARAM, LPARAM]
user32.CallNextHookEx.restype = LRESULT

user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
user32.GetMessageW.restype = wintypes.BOOL

user32.PostThreadMessageW.argtypes = [wintypes.DWORD, wintypes.UINT, WPARAM, LPARAM]
user32.PostThreadMessageW.restype = wintypes.BOOL

user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
user32.GetCursorPos.restype = wintypes.BOOL

user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
user32.SetCursorPos.restype = wintypes.BOOL

kernel32.GetCurrentThreadId.argtypes = []
kernel32.GetCurrentThreadId.restype = wintypes.DWORD


def _signed_wheel_delta(mouse_data: int) -> int:
    hi = (mouse_data >> 16) & 0xFFFF
    return hi - 0x10000 if hi >= 0x8000 else hi


class DesktopMouseLookController:
    """管理桌面「观景模式」的低级鼠标钩子与 60Hz 位移合并推送。"""

    def __init__(
        self,
        on_move: Callable[[float, float], None],
        on_wheel: Callable[[float], None],
        on_state_change: Callable[[bool], None],
        host_hwnd: int = 0,
        target_workerw: int = 0,
        logger: Optional[logging.Logger] = None,
    ):
        self._on_move = on_move
        self._on_wheel = on_wheel
        self._on_state_change = on_state_change
        self._host_hwnd = host_hwnd
        self._target_workerw = target_workerw
        self._logger = logger

        self._lock = threading.Lock()
        self._active = False
        self._anchor_x = 0
        self._anchor_y = 0
        self._saved_x = 0
        self._saved_y = 0
        self._acc_dx = 0.0
        self._acc_dy = 0.0
        self._acc_wheel = 0.0

        self._hook_handle: Optional[int] = None
        self._hook_proc: Optional[MOUSEHOOKPROC] = None
        self._hook_tid = 0
        self._ready = threading.Event()
        self._stop_flag = threading.Event()
        self._hook_thread: Optional[threading.Thread] = None
        self._pump_thread: Optional[threading.Thread] = None

        self.move_events = 0
        self.wheel_events = 0

        atexit.register(self._atexit_cleanup)

    @property
    def active(self) -> bool:
        return self._active

    def set_targets(self, host_hwnd: int, target_workerw: int) -> None:
        self._host_hwnd = host_hwnd
        self._target_workerw = target_workerw

    def toggle(self) -> bool:
        if self._active:
            self.exit("toggle")
            return False
        return self.enter()

    def enter(self) -> bool:
        with self._lock:
            if self._active:
                return True
            on_desk, _ = is_desktop_foreground(self._host_hwnd, self._target_workerw)
            if not on_desk:
                return False

            pt = wintypes.POINT()
            user32.GetCursorPos(ctypes.byref(pt))
            self._saved_x = int(pt.x)
            self._saved_y = int(pt.y)

            mx, my, mw, mh = get_primary_monitor_rect()
            self._anchor_x = int(mx + mw // 2)
            self._anchor_y = int(my + mh // 2)
            user32.SetCursorPos(self._anchor_x, self._anchor_y)

            self._acc_dx = 0.0
            self._acc_dy = 0.0
            self._acc_wheel = 0.0
            self._stop_flag.clear()
            self._ready.clear()
            self._active = True

        self._hook_thread = threading.Thread(
            target=self._hook_loop, name="HJMouseLookHook", daemon=True
        )
        self._hook_thread.start()
        self._ready.wait(timeout=2.0)

        if not self._hook_handle:
            self.exit("hook_failed")
            return False

        self._pump_thread = threading.Thread(
            target=self._pump_loop, name="HJMouseLookPump", daemon=True
        )
        self._pump_thread.start()

        if self._logger:
            self._logger.info(
                "已进入观景模式（saved=(%d,%d), anchor=(%d,%d), hook=0x%X）",
                self._saved_x,
                self._saved_y,
                self._anchor_x,
                self._anchor_y,
                self._hook_handle,
            )
        try:
            self._on_state_change(True)
        except Exception:
            pass
        return True

    def exit(self, reason: str = "normal") -> None:
        with self._lock:
            if not self._active:
                return
            self._active = False
            self._stop_flag.set()
            saved_x, saved_y = self._saved_x, self._saved_y
            tid = self._hook_tid

        if tid:
            try:
                user32.PostThreadMessageW(tid, WM_QUIT, 0, 0)
            except Exception:
                pass

        cur = threading.current_thread()
        if self._hook_thread and self._hook_thread is not cur and self._hook_thread.is_alive():
            self._hook_thread.join(timeout=1.5)
        if self._pump_thread and self._pump_thread is not cur and self._pump_thread.is_alive():
            self._pump_thread.join(timeout=1.0)

        # 可靠恢复光标原位
        try:
            user32.SetCursorPos(saved_x, saved_y)
        except Exception:
            pass

        if self._logger:
            self._logger.info(
                "已退出观景模式（reason=%s, restore=(%d,%d), move_events=%d, wheel_events=%d）",
                reason,
                saved_x,
                saved_y,
                self.move_events,
                self.wheel_events,
            )
        try:
            self._on_state_change(False)
        except Exception:
            pass

    def _atexit_cleanup(self) -> None:
        try:
            if self._active:
                self.exit("atexit")
        except Exception:
            pass

    def _hook_loop(self) -> None:
        self._hook_tid = int(kernel32.GetCurrentThreadId())

        def _callback(nCode: int, wParam: int, lParam: int) -> int:
            if nCode < 0 or self._stop_flag.is_set() or not self._active:
                return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

            try:
                ms = ctypes.cast(lParam, ctypes.POINTER(MSLLHOOKSTRUCT)).contents
            except Exception:
                return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

            if wParam == WM_MOUSEMOVE:
                dx = ms.pt.x - self._anchor_x
                dy = ms.pt.y - self._anchor_y
                if dx or dy:
                    # 钳制单次异常尖峰
                    dx = max(-220, min(220, dx))
                    dy = max(-220, min(220, dy))
                    with self._lock:
                        self._acc_dx += dx
                        self._acc_dy += dy
                        self.move_events += 1
                return 1  # 吞掉移动，光标锚定且不干扰桌面图标

            if wParam == WM_MOUSEWHEEL:
                delta = _signed_wheel_delta(ms.mouseData)
                if delta:
                    with self._lock:
                        self._acc_wheel += -delta * 0.65
                        self.wheel_events += 1
                return 1

            # 观景模式期间拦截左右中键点击，避免误点桌面图标或弹出右键菜单
            if wParam in (
                WM_LBUTTONDOWN,
                WM_LBUTTONUP,
                WM_RBUTTONDOWN,
                WM_RBUTTONUP,
                WM_MBUTTONDOWN,
                WM_MBUTTONUP,
            ):
                return 1

            return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

        self._hook_proc = MOUSEHOOKPROC(_callback)
        handle = user32.SetWindowsHookExW(WH_MOUSE_LL, self._hook_proc, None, 0)
        if not handle:
            if self._logger:
                self._logger.error("WH_MOUSE_LL 安装失败 winerr=%d", ctypes.get_last_error())
            self._ready.set()
            return

        self._hook_handle = int(handle)
        self._ready.set()

        msg = wintypes.MSG()
        try:
            while not self._stop_flag.is_set():
                ret = user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                if ret <= 0:
                    break
        finally:
            if self._hook_handle:
                try:
                    user32.UnhookWindowsHookEx(self._hook_handle)
                except Exception:
                    pass
                self._hook_handle = None
            self._hook_tid = 0

    def _pump_loop(self) -> None:
        last_fg_check = 0.0
        while not self._stop_flag.is_set() and self._active:
            now = time.monotonic()
            # 200ms 前台守护：切离桌面立刻自动退出并恢复鼠标
            if now - last_fg_check >= 0.2:
                last_fg_check = now
                on_desk, _ = is_desktop_foreground(self._host_hwnd, self._target_workerw)
                if not on_desk:
                    threading.Thread(
                        target=self.exit,
                        args=("foreground_lost",),
                        daemon=True,
                    ).start()
                    return

            dx = dy = wh = 0.0
            with self._lock:
                if self._acc_dx or self._acc_dy:
                    dx, dy = self._acc_dx, self._acc_dy
                    self._acc_dx = 0.0
                    self._acc_dy = 0.0
                if self._acc_wheel:
                    wh = self._acc_wheel
                    self._acc_wheel = 0.0

            if dx or dy:
                try:
                    self._on_move(dx, dy)
                except Exception:
                    pass
            if wh:
                try:
                    self._on_wheel(wh)
                except Exception:
                    pass

            time.sleep(0.016)
