"""WH_KEYBOARD_LL 低级键盘钩子：仅在桌面处于前台时拦截并转发《幻境行记》控制键。

核心设计原则：
1. 64 位安全的 ctypes 签名，绝不截断 HHOOK / LRESULT / LPARAM。
2. 钩子回调严格保持 < 0.1ms（只做前台类名判定与入队），永不阻塞 Windows 消息链。
3. 非桌面前台时 100% 放行，不拦截、不记录其它软件按键内容。
4. 按下 Ctrl / Alt / Win 时 100% 放行系统快捷键（Win+D、Alt+Tab、Ctrl+C 等）。
5. 完整处理防卡键：一旦前景切离桌面，立刻向页面补发已按下键的 keyup。
6. 允许 LLKHF_INJECTED 注入事件通过，支持 SendInput / keybd_event 自测与虚拟键盘。
"""

from __future__ import annotations

import ctypes
import logging
import queue
import threading
import time
from ctypes import wintypes
from dataclasses import dataclass
from typing import Callable, Optional

from win32_desktop import is_desktop_foreground

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

LRESULT = ctypes.c_ssize_t
WPARAM = ctypes.c_size_t
LPARAM = ctypes.c_ssize_t

WH_KEYBOARD_LL = 13
WM_KEYDOWN = 0x0100
WM_KEYUP = 0x0101
WM_SYSKEYDOWN = 0x0104
WM_SYSKEYUP = 0x0105
WM_QUIT = 0x0012

VK_SHIFT = 0x10
VK_LSHIFT = 0xA0
VK_RSHIFT = 0xA1
VK_CONTROL = 0x11
VK_LCONTROL = 0xA2
VK_RCONTROL = 0xA3
VK_MENU = 0x12  # Alt
VK_LMENU = 0xA4
VK_RMENU = 0xA5
VK_LWIN = 0x5B
VK_RWIN = 0x5C

MOD_SHIFT_VKS = {VK_SHIFT, VK_LSHIFT, VK_RSHIFT}
MOD_BLOCK_VKS = {VK_CONTROL, VK_LCONTROL, VK_RCONTROL, VK_MENU, VK_LMENU, VK_RMENU, VK_LWIN, VK_RWIN}


class KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("vkCode", wintypes.DWORD),
        ("scanCode", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


HOOKPROC = ctypes.WINFUNCTYPE(LRESULT, ctypes.c_int, WPARAM, LPARAM)

user32.SetWindowsHookExW.argtypes = [ctypes.c_int, HOOKPROC, wintypes.HINSTANCE, wintypes.DWORD]
user32.SetWindowsHookExW.restype = ctypes.c_void_p

user32.UnhookWindowsHookEx.argtypes = [ctypes.c_void_p]
user32.UnhookWindowsHookEx.restype = wintypes.BOOL

user32.CallNextHookEx.argtypes = [ctypes.c_void_p, ctypes.c_int, WPARAM, LPARAM]
user32.CallNextHookEx.restype = LRESULT

user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
user32.GetMessageW.restype = wintypes.BOOL

user32.PostThreadMessageW.argtypes = [wintypes.DWORD, wintypes.UINT, WPARAM, LPARAM]
user32.PostThreadMessageW.restype = wintypes.BOOL

user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
user32.GetAsyncKeyState.restype = ctypes.c_short

kernel32.GetCurrentThreadId.argtypes = []
kernel32.GetCurrentThreadId.restype = wintypes.DWORD


# 任务书 R15 规定的支持键位：vkCode -> (KeyboardEvent.code, key_normal, key_shift, is_hold_move)
KEY_MAP: dict[int, tuple[str, str, str, bool]] = {
    0x57: ("KeyW", "w", "W", True),        # W
    0x41: ("KeyA", "a", "A", True),        # A
    0x53: ("KeyS", "s", "S", True),        # S
    0x44: ("KeyD", "d", "D", True),        # D
    0x51: ("KeyQ", "q", "Q", False),       # Q
    0x45: ("KeyE", "e", "E", False),       # E
    0x52: ("KeyR", "r", "R", False),       # R / Shift+R
    0x54: ("KeyT", "t", "T", False),       # T / Shift+T
    0x50: ("KeyP", "p", "P", False),       # P
    0x48: ("KeyH", "h", "H", False),       # H
    0x4D: ("KeyM", "m", "M", False),       # M
    0x42: ("KeyB", "b", "B", False),       # B（开关走路抖动 head-bob）
    0x56: ("KeyV", "v", "V", False),       # V（浏览器自由视角，桌面转发保留）
    0x09: ("Tab", "Tab", "Tab", False),    # Tab（桌面观景模式开关）
    0x4F: ("KeyO", "o", "O", False),       # O（选择本地音乐）
    0x4E: ("KeyN", "n", "N", False),       # N（播放/暂停；Shift+N 选歌）
    0x4C: ("KeyL", "l", "L", False),       # L（循环模式）
    0xDB: ("BracketLeft", "[", "{", False),   # [（上一首）
    0xDD: ("BracketRight", "]", "}", False),  # ]（下一首）
    0xBD: ("Minus", "-", "_", False),         # -（音量减）
    0xBB: ("Equal", "=", "+", False),         # =（音量加）
    0x6D: ("NumpadSubtract", "-", "-", False),  # Numpad -（音量减）
    0x6B: ("NumpadAdd", "+", "+", False),       # Numpad +（音量加）
    0x20: ("Space", " ", " ", False),      # Space
    0x1B: ("Escape", "Escape", "Escape", False),  # Esc
    0x31: ("Digit1", "1", "!", False),     # 1
    0x32: ("Digit2", "2", "@", False),     # 2
    0x33: ("Digit3", "3", "#", False),     # 3
    0x34: ("Digit4", "4", "$", False),     # 4
    0x35: ("Digit5", "5", "%", False),     # 5
    0x36: ("Digit6", "6", "^", False),     # 6
    0x61: ("Numpad1", "1", "1", False),    # Numpad 1
    0x62: ("Numpad2", "2", "2", False),    # Numpad 2
    0x63: ("Numpad3", "3", "3", False),    # Numpad 3
    0x64: ("Numpad4", "4", "4", False),    # Numpad 4
    0x65: ("Numpad5", "5", "5", False),    # Numpad 5
    0x66: ("Numpad6", "6", "6", False),    # Numpad 6
}


@dataclass(frozen=True)
class KeyEventItem:
    code: str
    key: str
    down: bool
    shift: bool
    repeat: bool


def _is_key_down(vk: int) -> bool:
    return bool(user32.GetAsyncKeyState(vk) & 0x8000)


class DesktopKeyboardHook:
    """独立线程运行的 WH_KEYBOARD_LL 钩子 + 异步分发队列。"""

    def __init__(
        self,
        on_key: Callable[[KeyEventItem], None],
        host_hwnd: int = 0,
        target_workerw: int = 0,
        logger: Optional[logging.Logger] = None,
        on_mod_break: Optional[Callable[[], None]] = None,
    ):
        self._on_key = on_key
        self._host_hwnd = host_hwnd
        self._target_workerw = target_workerw
        self._logger = logger
        self._on_mod_break = on_mod_break

        self._queue: queue.Queue[Optional[KeyEventItem]] = queue.Queue(maxsize=256)
        self._pressed: dict[int, tuple[str, str]] = {}  # vk -> (code, key)
        self._mod_down: set[int] = set()  # 实时跟踪修饰键，避免 SendInput 连发时 GetAsyncKeyState 滞后
        self._lock = threading.Lock()

        self._hook_handle: Optional[int] = None
        self._hook_proc: Optional[HOOKPROC] = None  # 必须保活引用防止 GC
        self._hook_tid: int = 0
        self._ready_event = threading.Event()
        self._start_error: Optional[str] = None
        self._stop_flag = threading.Event()

        self._hook_thread: Optional[threading.Thread] = None
        self._dispatch_thread: Optional[threading.Thread] = None

        # 统计（仅计数，绝不记录非桌面窗口的按键明文）
        self.forwarded_count: int = 0
        self.bypassed_non_desktop: int = 0

    @property
    def active(self) -> bool:
        return bool(self._hook_handle) and not self._stop_flag.is_set()

    def start(self, timeout: float = 3.0) -> bool:
        if self._hook_thread and self._hook_thread.is_alive():
            return True

        self._stop_flag.clear()
        self._ready_event.clear()
        self._start_error = None

        self._dispatch_thread = threading.Thread(
            target=self._dispatch_loop, name="HJKeyDispatcher", daemon=True
        )
        self._dispatch_thread.start()

        self._hook_thread = threading.Thread(
            target=self._hook_loop, name="HJKeyboardHook", daemon=True
        )
        self._hook_thread.start()

        self._ready_event.wait(timeout)
        if self._start_error or not self._hook_handle:
            if self._logger:
                self._logger.error("WH_KEYBOARD_LL 钩子安装失败：%s", self._start_error or "timeout")
            self.stop()
            return False

        if self._logger:
            self._logger.info(
                "WH_KEYBOARD_LL 钩子已启动：handle=0x%X, tid=%d",
                self._hook_handle,
                self._hook_tid,
            )
        return True

    def stop(self) -> None:
        self._stop_flag.set()
        self._release_all_pressed()

        if self._hook_tid:
            try:
                user32.PostThreadMessageW(self._hook_tid, WM_QUIT, 0, 0)
            except Exception:
                pass

        if self._hook_thread and self._hook_thread.is_alive():
            self._hook_thread.join(timeout=2.0)

        try:
            self._queue.put_nowait(None)
        except queue.Full:
            pass

        if self._dispatch_thread and self._dispatch_thread.is_alive():
            self._dispatch_thread.join(timeout=2.0)

        if self._logger:
            logger_msg = (
                f"WH_KEYBOARD_LL 钩子已停止（累计转发={self.forwarded_count}, "
                f"非桌面放行={self.bypassed_non_desktop}）"
            )
            self._logger.info(logger_msg)

    def _enqueue(self, item: KeyEventItem) -> None:
        try:
            self._queue.put_nowait(item)
        except queue.Full:
            # 队列满时丢弃最旧一条，保证新按键不卡死
            try:
                self._queue.get_nowait()
                self._queue.put_nowait(item)
            except Exception:
                pass

    def _release_all_pressed(self) -> None:
        items: list[KeyEventItem] = []
        with self._lock:
            if self._pressed:
                for code, key in self._pressed.values():
                    items.append(KeyEventItem(code=code, key=key, down=False, shift=False, repeat=False))
                self._pressed.clear()
        for it in items:
            self._enqueue(it)

    def _dispatch_loop(self) -> None:
        while True:
            try:
                item = self._queue.get(timeout=0.5)
            except queue.Empty:
                if self._stop_flag.is_set():
                    break
                continue

            if item is None:
                break
            try:
                self._on_key(item)
            except Exception as exc:
                if self._logger:
                    self._logger.debug("按键分发回调异常（已忽略）：%s", exc)

    def _hook_loop(self) -> None:
        self._hook_tid = int(kernel32.GetCurrentThreadId())

        def _callback(nCode: int, wParam: int, lParam: int) -> int:
            if nCode < 0 or self._stop_flag.is_set():
                return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

            try:
                kb = ctypes.cast(lParam, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
                vk = int(kb.vkCode)
            except Exception:
                return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

            is_down = wParam in (WM_KEYDOWN, WM_SYSKEYDOWN)
            is_up = wParam in (WM_KEYUP, WM_SYSKEYUP)
            if not (is_down or is_up):
                return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

            # 实时追踪修饰键状态（永远放行修饰键本身）
            if vk in MOD_SHIFT_VKS or vk in MOD_BLOCK_VKS:
                if is_down:
                    self._mod_down.add(vk)
                else:
                    self._mod_down.discard(vk)
                return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

            spec = KEY_MAP.get(vk)
            if spec is None:
                return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

            code, key_normal, key_shift, is_hold_move = spec

            # 1) 任何 Ctrl / Alt / Win 组合键一律放行（保证 Win+D、Alt+Tab、Ctrl+C 等完全不受影响）
            block_mod = any(m in self._mod_down for m in MOD_BLOCK_VKS) or (
                _is_key_down(VK_CONTROL)
                or _is_key_down(VK_MENU)
                or _is_key_down(VK_LWIN)
                or _is_key_down(VK_RWIN)
            )
            if block_mod:
                if is_down and self._on_mod_break is not None:
                    threading.Thread(target=self._on_mod_break, daemon=True).start()
                if is_up:
                    self._release_if_pressed(vk)
                return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

            # 2) 严格检查是否处于桌面前台
            on_desktop, _reason = is_desktop_foreground(self._host_hwnd, self._target_workerw)
            if not on_desktop:
                self.bypassed_non_desktop += 1
                # 若离开桌面时仍有键处于按下状态，立刻向页面补发 keyup 防卡键，但不吞掉系统事件
                if self._pressed:
                    self._release_all_pressed()
                return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

            shift = any(m in self._mod_down for m in MOD_SHIFT_VKS) or _is_key_down(VK_SHIFT)
            key_str = key_shift if shift else key_normal

            if is_down:
                with self._lock:
                    is_repeat = vk in self._pressed
                    self._pressed[vk] = (code, key_str)
                # 单次触发功能键（R/T/Q/E/P/H/M/Space/Esc/1-6）长按重复时只吞不连发；
                # WASD 仅首次按下发 keydown（页面内持续移动直至 keyup），避免洪泛 WebView2。
                if not is_repeat:
                    self.forwarded_count += 1
                    self._enqueue(
                        KeyEventItem(
                            code=code,
                            key=key_str,
                            down=True,
                            shift=shift,
                            repeat=False,
                        )
                    )
                elif is_hold_move:
                    # 移动键长按时，页面内 keys[dir] 已为 true；无需高频刷 ExecuteScript
                    pass
                return 1  # 吞掉桌面按键，防止图标跳选与系统提示音

            # is_up
            was_pressed = False
            with self._lock:
                prev = self._pressed.pop(vk, None)
                if prev is not None:
                    was_pressed = True
                    code, key_str = prev
            if was_pressed:
                self.forwarded_count += 1
                self._enqueue(
                    KeyEventItem(
                        code=code,
                        key=key_str,
                        down=False,
                        shift=shift,
                        repeat=False,
                    )
                )
                return 1
            return user32.CallNextHookEx(self._hook_handle, nCode, wParam, lParam)

        self._hook_proc = HOOKPROC(_callback)
        handle = user32.SetWindowsHookExW(WH_KEYBOARD_LL, self._hook_proc, None, 0)
        if not handle:
            err = ctypes.get_last_error()
            self._start_error = f"SetWindowsHookExW failed (winerr={err})"
            self._ready_event.set()
            return

        self._hook_handle = int(handle)
        self._ready_event.set()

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

    def _release_if_pressed(self, vk: int) -> None:
        with self._lock:
            prev = self._pressed.pop(vk, None)
        if prev is not None:
            code, key_str = prev
            self._enqueue(KeyEventItem(code=code, key=key_str, down=False, shift=False, repeat=False))
