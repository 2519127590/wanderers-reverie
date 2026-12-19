"""Windows 桌面层（WorkerW / Progman）嵌入、前台判定、单实例与优雅停止工具。

同时兼容两代 Windows 桌面窗口模型：
1. 经典模型（Windows 10 / Windows 11 <= 23H2）：
   向 Progman 发送 0x052C 后，SHELLDLL_DefView 移入顶层 WorkerW，其后出现同级空 WorkerW。
2. Raised Desktop 模型（Windows 11 24H2+，build 26100+）：
   SHELLDLL_DefView 保持为 Progman 的首个直接子窗口，Progman 下同时创建直接子窗口 WorkerW
   位于图标层下方；把宿主窗口嵌入该子 WorkerW（置顶于其子窗口顶部）即可位于桌面图标下层。
"""

from __future__ import annotations

import ctypes
import json
import logging
import os
import time
from ctypes import wintypes
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

import win32api
import win32con
import win32gui
import win32process

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

# ---- 64 位安全的 ctypes 签名 ----
LRESULT = ctypes.c_ssize_t
WPARAM = ctypes.c_size_t
LPARAM = ctypes.c_ssize_t

user32.SendMessageTimeoutW.argtypes = [
    wintypes.HWND,
    wintypes.UINT,
    WPARAM,
    LPARAM,
    wintypes.UINT,
    wintypes.UINT,
    ctypes.POINTER(ctypes.c_size_t),
]
user32.SendMessageTimeoutW.restype = LRESULT

user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
user32.FindWindowW.restype = wintypes.HWND

user32.FindWindowExW.argtypes = [
    wintypes.HWND,
    wintypes.HWND,
    wintypes.LPCWSTR,
    wintypes.LPCWSTR,
]
user32.FindWindowExW.restype = wintypes.HWND

user32.GetForegroundWindow.argtypes = []
user32.GetForegroundWindow.restype = wintypes.HWND

user32.GetWindowThreadProcessId.argtypes = [
    wintypes.HWND,
    ctypes.POINTER(wintypes.DWORD),
]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD

user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetClassNameW.restype = ctypes.c_int

user32.GetParent.argtypes = [wintypes.HWND]
user32.GetParent.restype = wintypes.HWND

user32.IsChild.argtypes = [wintypes.HWND, wintypes.HWND]
user32.IsChild.restype = wintypes.BOOL

user32.IsWindow.argtypes = [wintypes.HWND]
user32.IsWindow.restype = wintypes.BOOL

user32.SetParent.argtypes = [wintypes.HWND, wintypes.HWND]
user32.SetParent.restype = wintypes.HWND

user32.SetWindowPos.argtypes = [
    wintypes.HWND,
    wintypes.HWND,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    ctypes.c_int,
    wintypes.UINT,
]
user32.SetWindowPos.restype = wintypes.BOOL

user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.ShowWindow.restype = wintypes.BOOL

user32.SetLayeredWindowAttributes.argtypes = [
    wintypes.HWND,
    wintypes.COLORREF,
    ctypes.c_ubyte,
    wintypes.DWORD,
]
user32.SetLayeredWindowAttributes.restype = wintypes.BOOL

user32.RedrawWindow.argtypes = [
    wintypes.HWND,
    ctypes.c_void_p,
    ctypes.c_void_p,
    wintypes.UINT,
]
user32.RedrawWindow.restype = wintypes.BOOL

user32.InvalidateRect.argtypes = [wintypes.HWND, ctypes.c_void_p, wintypes.BOOL]
user32.InvalidateRect.restype = wintypes.BOOL

user32.GetSystemMetrics.argtypes = [ctypes.c_int]
user32.GetSystemMetrics.restype = ctypes.c_int


class GUITHREADINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("hwndActive", wintypes.HWND),
        ("hwndFocus", wintypes.HWND),
        ("hwndCapture", wintypes.HWND),
        ("hwndMenuOwner", wintypes.HWND),
        ("hwndMoveSize", wintypes.HWND),
        ("hwndCaret", wintypes.HWND),
        ("rcCaret", wintypes.RECT),
    ]


user32.GetGUIThreadInfo.argtypes = [wintypes.DWORD, ctypes.POINTER(GUITHREADINFO)]
user32.GetGUIThreadInfo.restype = wintypes.BOOL

kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
kernel32.CreateMutexW.restype = wintypes.HANDLE

kernel32.CreateEventW.argtypes = [
    ctypes.c_void_p,
    wintypes.BOOL,
    wintypes.BOOL,
    wintypes.LPCWSTR,
]
kernel32.CreateEventW.restype = wintypes.HANDLE

kernel32.OpenEventW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
kernel32.OpenEventW.restype = wintypes.HANDLE

kernel32.SetEvent.argtypes = [wintypes.HANDLE]
kernel32.SetEvent.restype = wintypes.BOOL

kernel32.ResetEvent.argtypes = [wintypes.HANDLE]
kernel32.ResetEvent.restype = wintypes.BOOL

kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
kernel32.WaitForSingleObject.restype = wintypes.DWORD

kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.CloseHandle.restype = wintypes.BOOL

kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.OpenProcess.restype = wintypes.HANDLE

kernel32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
kernel32.TerminateProcess.restype = wintypes.BOOL

# ---- 常量 ----
MUTEX_NAME = r"Local\HJWallpaperDesktopHost_Mutex"
STOP_EVENT_NAME = r"Local\HJWallpaperDesktopHost_StopEvent"

SMTO_NORMAL = 0x0000
EVENT_MODIFY_STATE = 0x0002
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_TERMINATE = 0x0001
SYNCHRONIZE = 0x00100000
WAIT_OBJECT_0 = 0x00000000
WAIT_TIMEOUT = 0x00000102
INFINITE = 0xFFFFFFFF
ERROR_ALREADY_EXISTS = 183

GUI_INMENUMODE = 0x00000004
GUI_POPUPMENUMODE = 0x00000010
GUI_SYSTEMMENUMODE = 0x00000008

HWND_TOP = 0
HWND_BOTTOM = 1

EDIT_CLASSES = {
    "Edit",
    "RichEdit20W",
    "RichEditD2DPT",
    "SearchEditBoxWrapperClass",
    "DirectUIHWND",
}


@dataclass
class DesktopTarget:
    model: str  # "win11_raised" | "classic_workerw" | "fallback"
    target_hwnd: int
    progman_hwnd: int
    defview_hwnd: int
    detail: str


@dataclass
class EmbedResult:
    ok: bool
    fallback: bool
    model: str
    hwnd: int
    target_hwnd: int
    progman_hwnd: int
    defview_hwnd: int
    rect: tuple[int, int, int, int]
    detail: str


def enable_dpi_awareness(logger: Optional[logging.Logger] = None) -> str:
    """启用 Per-Monitor V2 DPI 感知，确保物理像素坐标准确。"""
    try:
        # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)-4
        fn = user32.SetProcessDpiAwarenessContext
        fn.argtypes = [ctypes.c_void_p]
        fn.restype = wintypes.BOOL
        if fn(ctypes.c_void_p(-4)):
            return "per_monitor_v2"
    except Exception:
        pass
    try:
        user32.SetProcessDPIAware()
        return "system_dpi_aware"
    except Exception as exc:
        if logger:
            logger.warning("DPI 感知设置失败：%s", exc)
        return "unaware"


def get_class_name(hwnd: int) -> str:
    if not hwnd:
        return ""
    buf = ctypes.create_unicode_buffer(256)
    n = user32.GetClassNameW(hwnd, buf, 256)
    return buf.value[:n] if n > 0 else ""


def get_primary_monitor_rect() -> tuple[int, int, int, int]:
    """返回主屏物理像素矩形 (left, top, width, height)。"""
    try:
        hmon = win32api.MonitorFromPoint((0, 0), win32con.MONITOR_DEFAULTTOPRIMARY)
        info = win32api.GetMonitorInfo(hmon)
        left, top, right, bottom = info["Monitor"]
        w = max(1, right - left)
        h = max(1, bottom - top)
        return (left, top, w, h)
    except Exception:
        w = max(1, user32.GetSystemMetrics(0))
        h = max(1, user32.GetSystemMetrics(1))
        return (0, 0, w, h)


def _send_spawn_workerw(progman: int, logger: Optional[logging.Logger] = None) -> None:
    """向 Progman 发送 0x052C 唤起桌面背景 WorkerW 层。"""
    res = ctypes.c_size_t(0)
    # 0xD, 0x1 同时适配 Win10 与 Win11 24H2+ Raised Desktop
    ok = user32.SendMessageTimeoutW(
        progman, 0x052C, 0xD, 0x1, SMTO_NORMAL, 1000, ctypes.byref(res)
    )
    if logger:
        logger.info("SendMessageTimeout(Progman=0x%X, 0x052C, 0xD, 0x1) -> ok=%s res=%s", progman, bool(ok), res.value)


def locate_desktop_workerw(logger: Optional[logging.Logger] = None) -> DesktopTarget:
    """定位位于桌面图标（SHELLDLL_DefView）下方的 WorkerW 宿主层。"""
    progman = int(user32.FindWindowW("Progman", None) or 0)
    if not progman:
        return DesktopTarget(
            model="fallback",
            target_hwnd=0,
            progman_hwnd=0,
            defview_hwnd=0,
            detail="未找到 Progman 窗口",
        )

    _send_spawn_workerw(progman, logger)
    time.sleep(0.08)

    # 1) 检查 Windows 11 24H2+ Raised Desktop 模型：
    #    SHELLDLL_DefView 和 WorkerW 均为 Progman 的直接子窗口，且 WorkerW 位于图标层下方。
    progman_defview = int(user32.FindWindowExW(progman, 0, "SHELLDLL_DefView", None) or 0)
    progman_workerw = int(user32.FindWindowExW(progman, 0, "WorkerW", None) or 0)
    if progman_defview and progman_workerw:
        detail = (
            f"Win11 24H2+ Raised Desktop: Progman=0x{progman:X}, "
            f"DefView=0x{progman_defview:X}, ChildWorkerW=0x{progman_workerw:X}"
        )
        if logger:
            logger.info("WorkerW 定位成功：%s", detail)
        return DesktopTarget(
            model="win11_raised",
            target_hwnd=progman_workerw,
            progman_hwnd=progman,
            defview_hwnd=progman_defview,
            detail=detail,
        )

    # 2) 检查经典 Win10 / Win11 <= 23H2 模型：
    #    某顶层 WorkerW 持有 SHELLDLL_DefView，其后相邻顶层 WorkerW 即壁纸层。
    def _find_classic() -> tuple[int, int]:
        found_workerw = 0
        found_defview = 0

        def _enum_cb(hwnd, _):
            nonlocal found_workerw, found_defview
            dv = int(user32.FindWindowExW(hwnd, 0, "SHELLDLL_DefView", None) or 0)
            if dv:
                found_defview = dv
                sib = int(user32.FindWindowExW(0, hwnd, "WorkerW", None) or 0)
                if sib:
                    found_workerw = sib
                    return False
            return True

        try:
            win32gui.EnumWindows(_enum_cb, None)
        except Exception:
            pass
        return found_workerw, found_defview

    classic_w, classic_dv = _find_classic()
    if not classic_w:
        # 兼容极少数旧版 Explorer：再试一次 (0, 0)
        res = ctypes.c_size_t(0)
        user32.SendMessageTimeoutW(progman, 0x052C, 0, 0, SMTO_NORMAL, 1000, ctypes.byref(res))
        time.sleep(0.08)
        progman_defview = int(user32.FindWindowExW(progman, 0, "SHELLDLL_DefView", None) or 0)
        progman_workerw = int(user32.FindWindowExW(progman, 0, "WorkerW", None) or 0)
        if progman_defview and progman_workerw:
            detail = (
                f"Win11 24H2+ Raised Desktop (retry): Progman=0x{progman:X}, "
                f"DefView=0x{progman_defview:X}, ChildWorkerW=0x{progman_workerw:X}"
            )
            if logger:
                logger.info("WorkerW 定位成功：%s", detail)
            return DesktopTarget(
                model="win11_raised",
                target_hwnd=progman_workerw,
                progman_hwnd=progman,
                defview_hwnd=progman_defview,
                detail=detail,
            )
        classic_w, classic_dv = _find_classic()

    if classic_w:
        detail = (
            f"Classic WorkerW: Progman=0x{progman:X}, "
            f"DefView=0x{classic_dv:X}, TargetWorkerW=0x{classic_w:X}"
        )
        if logger:
            logger.info("WorkerW 定位成功：%s", detail)
        return DesktopTarget(
            model="classic_workerw",
            target_hwnd=classic_w,
            progman_hwnd=progman,
            defview_hwnd=classic_dv,
            detail=detail,
        )

    # 3) Win11 24H2+ 极端情况：Progman 持有 SHELLDLL_DefView 但尚未出现子 WorkerW，
    #    可直接嵌入 Progman 并置于 SHELLDLL_DefView 之后
    if progman_defview:
        detail = (
            f"Win11 24H2+ Progman-Direct: Progman=0x{progman:X}, "
            f"DefView=0x{progman_defview:X}"
        )
        if logger:
            logger.info("桌面层定位成功（Progman 直嵌图标下方）：%s", detail)
        return DesktopTarget(
            model="win11_raised_progman",
            target_hwnd=progman,
            progman_hwnd=progman,
            defview_hwnd=progman_defview,
            detail=detail,
        )

    detail = (
        f"未能找到可用 WorkerW（Progman=0x{progman:X}, "
        f"ProgmanDefView=0x{progman_defview:X}），将启用置底无边框兜底"
    )
    if logger:
        logger.warning(detail)
    return DesktopTarget(
        model="fallback",
        target_hwnd=0,
        progman_hwnd=progman,
        defview_hwnd=progman_defview or classic_dv,
        detail=detail,
    )


def embed_window_into_desktop(hwnd: int, logger: Optional[logging.Logger] = None) -> EmbedResult:
    """将给定顶层 HWND 嵌入桌面图标下层 WorkerW，失败则退化为置底无边框窗口。"""
    mon_x, mon_y, mon_w, mon_h = get_primary_monitor_rect()
    target = locate_desktop_workerw(logger)

    # 先清理顶层窗口边框与任务栏样式
    try:
        style = win32gui.GetWindowLong(hwnd, win32con.GWL_STYLE)
        exstyle = win32gui.GetWindowLong(hwnd, win32con.GWL_EXSTYLE)
    except Exception as exc:
        return EmbedResult(
            ok=False,
            fallback=True,
            model="error",
            hwnd=hwnd,
            target_hwnd=0,
            progman_hwnd=target.progman_hwnd,
            defview_hwnd=target.defview_hwnd,
            rect=(mon_x, mon_y, mon_w, mon_h),
            detail=f"读取宿主窗口样式失败：{exc}",
        )

    strip_style = (
        win32con.WS_CAPTION
        | win32con.WS_THICKFRAME
        | win32con.WS_MINIMIZEBOX
        | win32con.WS_MAXIMIZEBOX
        | win32con.WS_SYSMENU
        | win32con.WS_BORDER
        | win32con.WS_DLGFRAME
        | win32con.WS_POPUP
    )
    base_ex = (
        (exstyle & ~(win32con.WS_EX_APPWINDOW | win32con.WS_EX_DLGMODALFRAME | win32con.WS_EX_CLIENTEDGE | win32con.WS_EX_WINDOWEDGE))
        | win32con.WS_EX_TOOLWINDOW
        | win32con.WS_EX_NOACTIVATE
    )

    if target.target_hwnd and target.model in ("win11_raised", "classic_workerw", "win11_raised_progman"):
        try:
            # 1. 设成 WS_CHILD；Win11 24H2+ Raised Desktop 下 Progman 带 WS_EX_NOREDIRECTIONBITMAP，
            #    子窗口必须带 WS_EX_LAYERED + SetLayeredWindowAttributes(alpha=255) 才能被 DWM 合成显示。
            need_layered = target.model in ("win11_raised", "win11_raised_progman")
            child_style = (
                (style & ~strip_style)
                | win32con.WS_CHILD
                | win32con.WS_VISIBLE
                | win32con.WS_CLIPSIBLINGS
                | win32con.WS_CLIPCHILDREN
            )
            child_ex = base_ex | (win32con.WS_EX_LAYERED if need_layered else 0)
            win32gui.SetWindowLong(hwnd, win32con.GWL_STYLE, child_style)
            win32gui.SetWindowLong(hwnd, win32con.GWL_EXSTYLE, child_ex)
            if need_layered:
                user32.SetLayeredWindowAttributes(hwnd, 0, 255, win32con.LWA_ALPHA)

            prev_parent = user32.SetParent(hwnd, target.target_hwnd)
            actual_parent = int(user32.GetParent(hwnd) or 0)
            if actual_parent != target.target_hwnd:
                raise RuntimeError(
                    f"SetParent 未生效：expected=0x{target.target_hwnd:X}, actual=0x{actual_parent:X}, prev=0x{int(prev_parent or 0):X}"
                )

            # 2. 将主屏左上角换算到目标容器客户区坐标（兼容多屏负坐标）
            try:
                rel_x, rel_y = win32gui.ScreenToClient(target.target_hwnd, (mon_x, mon_y))
            except Exception:
                rel_x, rel_y = 0, 0

            # 3. 置入正确 Z 序：
            #    - win11_raised / classic_workerw：置于 WorkerW 内部最顶（仍在 SHELLDLL_DefView 图标层之下）
            #    - win11_raised_progman：直接置于 SHELLDLL_DefView 之后
            insert_after = target.defview_hwnd if target.model == "win11_raised_progman" else HWND_TOP
            flags = (
                win32con.SWP_NOACTIVATE
                | win32con.SWP_FRAMECHANGED
                | win32con.SWP_SHOWWINDOW
            )
            user32.SetWindowPos(hwnd, insert_after, rel_x, rel_y, mon_w, mon_h, flags)
            user32.ShowWindow(hwnd, win32con.SW_SHOWNOACTIVATE)

            if logger:
                logger.info(
                    "SetParent 成功：model=%s, hwnd=0x%X -> parent=0x%X, layered=%s, client_pos=(%d,%d), size=(%dx%d), style=0x%X, ex=0x%X",
                    target.model,
                    hwnd,
                    actual_parent,
                    need_layered,
                    rel_x,
                    rel_y,
                    mon_w,
                    mon_h,
                    win32gui.GetWindowLong(hwnd, win32con.GWL_STYLE) & 0xFFFFFFFF,
                    win32gui.GetWindowLong(hwnd, win32con.GWL_EXSTYLE) & 0xFFFFFFFF,
                )

            return EmbedResult(
                ok=True,
                fallback=False,
                model=target.model,
                hwnd=hwnd,
                target_hwnd=target.target_hwnd,
                progman_hwnd=target.progman_hwnd,
                defview_hwnd=target.defview_hwnd,
                rect=(rel_x, rel_y, mon_w, mon_h),
                detail=target.detail,
            )
        except Exception as exc:
            if logger:
                logger.error("WorkerW 嵌入异常，将退化为置底无边框模式：%s", exc)
            try:
                user32.SetParent(hwnd, 0)
            except Exception:
                pass

    # 兜底模式：无边框置底全屏窗口（不崩溃、不破坏桌面）
    try:
        fb_style = (style & ~(strip_style | win32con.WS_CHILD)) | win32con.WS_POPUP | win32con.WS_VISIBLE
        win32gui.SetWindowLong(hwnd, win32con.GWL_STYLE, fb_style)
        win32gui.SetWindowLong(hwnd, win32con.GWL_EXSTYLE, base_ex)
        user32.SetWindowPos(
            hwnd,
            HWND_BOTTOM,
            mon_x,
            mon_y,
            mon_w,
            mon_h,
            win32con.SWP_NOACTIVATE | win32con.SWP_FRAMECHANGED | win32con.SWP_SHOWWINDOW,
        )
        user32.ShowWindow(hwnd, win32con.SW_SHOWNOACTIVATE)
        if logger:
            logger.warning(
                "已退化为无边框置底全屏窗口：hwnd=0x%X, rect=(%d,%d,%d,%d)",
                hwnd,
                mon_x,
                mon_y,
                mon_w,
                mon_h,
            )
        return EmbedResult(
            ok=True,
            fallback=True,
            model="fallback",
            hwnd=hwnd,
            target_hwnd=0,
            progman_hwnd=target.progman_hwnd,
            defview_hwnd=target.defview_hwnd,
            rect=(mon_x, mon_y, mon_w, mon_h),
            detail=f"fallback_bottom: {target.detail}",
        )
    except Exception as exc:
        if logger:
            logger.exception("置底窗口兜底也失败：%s", exc)
        return EmbedResult(
            ok=False,
            fallback=True,
            model="error",
            hwnd=hwnd,
            target_hwnd=0,
            progman_hwnd=target.progman_hwnd,
            defview_hwnd=target.defview_hwnd,
            rect=(mon_x, mon_y, mon_w, mon_h),
            detail=f"兜底失败：{exc}",
        )


def detach_and_refresh_desktop(
    hwnd: int,
    embed: Optional[EmbedResult],
    logger: Optional[logging.Logger] = None,
) -> None:
    """优雅脱离 WorkerW 并触发桌面重绘，恢复原有壁纸，绝不改系统壁纸注册表。"""
    try:
        if hwnd and user32.IsWindow(hwnd):
            user32.ShowWindow(hwnd, win32con.SW_HIDE)
            if embed and not embed.fallback and embed.target_hwnd:
                user32.SetParent(hwnd, 0)
    except Exception as exc:
        if logger:
            logger.warning("脱离 WorkerW 时出现非致命异常：%s", exc)

    rdw_flags = (
        win32con.RDW_INVALIDATE
        | win32con.RDW_ERASE
        | win32con.RDW_FRAME
        | win32con.RDW_ALLCHILDREN
        | win32con.RDW_UPDATENOW
    )
    refresh_targets = []
    if embed:
        for h in (embed.target_hwnd, embed.progman_hwnd, embed.defview_hwnd):
            if h and h not in refresh_targets:
                refresh_targets.append(h)
    else:
        pm = int(user32.FindWindowW("Progman", None) or 0)
        if pm:
            refresh_targets.append(pm)

    for h in refresh_targets:
        try:
            if user32.IsWindow(h):
                user32.InvalidateRect(h, None, True)
                user32.RedrawWindow(h, None, None, rdw_flags)
        except Exception:
            pass

    if logger:
        logger.info("已隐藏宿主窗口并刷新桌面层（%s）", ", ".join(f"0x{h:X}" for h in refresh_targets))


def get_foreground_info() -> tuple[int, str, str]:
    """返回 (fg_hwnd, fg_class, focus_class)，仅用于桌面隔离判定与调试。"""
    fg = int(user32.GetForegroundWindow() or 0)
    if not fg:
        return (0, "", "")
    cls = get_class_name(fg)
    focus_cls = ""
    try:
        pid = wintypes.DWORD(0)
        tid = user32.GetWindowThreadProcessId(fg, ctypes.byref(pid))
        if tid:
            gti = GUITHREADINFO()
            gti.cbSize = ctypes.sizeof(GUITHREADINFO)
            if user32.GetGUIThreadInfo(tid, ctypes.byref(gti)):
                if gti.hwndFocus:
                    focus_cls = get_class_name(int(gti.hwndFocus))
    except Exception:
        pass
    return (fg, cls, focus_cls)


def is_desktop_foreground(host_hwnd: int = 0, target_workerw: int = 0) -> tuple[bool, str]:
    """严格判定当前前台是否为 Windows 桌面（或宿主本身），同时排除图标重命名与右键菜单。

    返回 (is_desktop, reason_or_class)。
    """
    fg = int(user32.GetForegroundWindow() or 0)
    if not fg:
        return (False, "none")

    if host_hwnd and (fg == host_hwnd or bool(user32.IsChild(host_hwnd, fg))):
        return (True, "host")

    cls = get_class_name(fg)
    is_desktop_cls = False
    if cls in ("Progman", "SHELLDLL_DefView"):
        is_desktop_cls = True
    elif cls == "WorkerW":
        # 仅认可持有桌面图标的 WorkerW、我们嵌入的 WorkerW、或 Progman 的子 WorkerW
        if target_workerw and fg == target_workerw:
            is_desktop_cls = True
        elif user32.FindWindowExW(fg, 0, "SHELLDLL_DefView", None):
            is_desktop_cls = True
        else:
            parent = int(user32.GetParent(fg) or 0)
            if parent and get_class_name(parent) == "Progman":
                is_desktop_cls = True

    if not is_desktop_cls:
        return (False, cls or "unknown")

    # 进一步检查线程 GUI 状态：排除桌面右键菜单、重命名图标输入框
    try:
        pid = wintypes.DWORD(0)
        tid = user32.GetWindowThreadProcessId(fg, ctypes.byref(pid))
        if tid:
            gti = GUITHREADINFO()
            gti.cbSize = ctypes.sizeof(GUITHREADINFO)
            if user32.GetGUIThreadInfo(tid, ctypes.byref(gti)):
                if gti.flags & (GUI_INMENUMODE | GUI_POPUPMENUMODE | GUI_SYSTEMMENUMODE):
                    return (False, f"{cls}:menu")
                if gti.hwndFocus:
                    fcls = get_class_name(int(gti.hwndFocus))
                    if fcls in EDIT_CLASSES:
                        return (False, f"{cls}:{fcls}")
    except Exception:
        pass

    return (True, cls)


# ---- 单实例互斥锁与停止事件 ----

class SingleInstanceGuard:
    """基于 Win32 命名 Mutex 的单实例锁 + 命名 Event 优雅停止通道。"""

    def __init__(self, pid_file: Path):
        self.pid_file = pid_file
        self.mutex_handle: int = 0
        self.stop_event_handle: int = 0
        self.already_running: bool = False

    def acquire(self) -> bool:
        handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
        last_err = ctypes.get_last_error()
        if not handle:
            raise OSError(f"CreateMutexW 失败，错误码={last_err}")
        self.mutex_handle = int(handle)
        if last_err == ERROR_ALREADY_EXISTS:
            self.already_running = True
            return False

        ev = kernel32.CreateEventW(None, True, False, STOP_EVENT_NAME)
        if not ev:
            raise OSError(f"CreateEventW 失败，错误码={ctypes.get_last_error()}")
        self.stop_event_handle = int(ev)
        kernel32.ResetEvent(self.stop_event_handle)
        return True

    def write_state(self, data: dict) -> None:
        payload = {"pid": os.getpid(), "started_at": time.strftime("%Y-%m-%d %H:%M:%S")}
        payload.update(data)
        self.pid_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.pid_file.with_suffix(".pid.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.pid_file)

    def wait_stop_signal(self, timeout_ms: int = 250) -> bool:
        if not self.stop_event_handle:
            return False
        res = kernel32.WaitForSingleObject(self.stop_event_handle, timeout_ms)
        return res == WAIT_OBJECT_0

    def release(self) -> None:
        # 仅在 pid 文件记录的是本进程时才清理，避免误删新实例
        try:
            if self.pid_file.exists():
                info = read_pid_state(self.pid_file)
                if not info or info.get("pid") == os.getpid():
                    self.pid_file.unlink(missing_ok=True)
        except Exception:
            pass
        if self.stop_event_handle:
            try:
                kernel32.CloseHandle(self.stop_event_handle)
            except Exception:
                pass
            self.stop_event_handle = 0
        if self.mutex_handle:
            try:
                kernel32.CloseHandle(self.mutex_handle)
            except Exception:
                pass
            self.mutex_handle = 0


def read_pid_state(pid_file: Path) -> Optional[dict]:
    if not pid_file.exists():
        return None
    try:
        return json.loads(pid_file.read_text(encoding="utf-8"))
    except Exception:
        return None


def is_pid_alive(pid: int) -> bool:
    if not pid or pid <= 0:
        return False
    h = kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, False, pid)
    if not h:
        return False
    try:
        res = kernel32.WaitForSingleObject(h, 0)
        return res == WAIT_TIMEOUT
    finally:
        kernel32.CloseHandle(h)


def stop_running_host(
    pid_file: Path,
    timeout_sec: float = 6.0,
    logger: Optional[logging.Logger] = None,
) -> tuple[bool, str]:
    """向正在运行的桌面宿主发送优雅停止事件；超时才兜底强杀并刷新桌面。"""
    state = read_pid_state(pid_file)
    pid = int(state["pid"]) if state and state.get("pid") else 0

    ev = kernel32.OpenEventW(EVENT_MODIFY_STATE, False, STOP_EVENT_NAME)
    signaled = False
    if ev:
        try:
            signaled = bool(kernel32.SetEvent(ev))
        finally:
            kernel32.CloseHandle(ev)

    if not signaled and (not pid or not is_pid_alive(pid)):
        if pid_file.exists():
            try:
                pid_file.unlink(missing_ok=True)
            except Exception:
                pass
        msg = "未检测到正在运行的《幻境行记》桌面宿主"
        if logger:
            logger.info("--stop: %s", msg)
        return (True, msg)

    if logger:
        logger.info("--stop: 已发出停止事件 (signaled=%s, pid=%s)，等待优雅退出...", signaled, pid)

    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        if pid and not is_pid_alive(pid):
            try:
                pid_file.unlink(missing_ok=True)
            except Exception:
                pass
            msg = f"桌面宿主 (PID={pid}) 已优雅退出"
            if logger:
                logger.info("--stop: %s", msg)
            return (True, msg)
        if not pid and not pid_file.exists():
            return (True, "桌面宿主已优雅退出")
        time.sleep(0.1)

    # 超时兜底终止，避免僵尸进程
    if pid and is_pid_alive(pid):
        if logger:
            logger.warning("--stop: 等待 %.1fs 超时，尝试终止 PID=%d", timeout_sec, pid)
        hp = kernel32.OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, False, pid)
        if hp:
            try:
                kernel32.TerminateProcess(hp, 1)
                kernel32.WaitForSingleObject(hp, 3000)
            finally:
                kernel32.CloseHandle(hp)
        # 刷新桌面层避免残留画面
        detach_and_refresh_desktop(0, None, logger)
        try:
            pid_file.unlink(missing_ok=True)
        except Exception:
            pass
        if not is_pid_alive(pid):
            return (True, f"桌面宿主 (PID={pid}) 已终止并刷新桌面")
        return (False, f"无法终止桌面宿主 (PID={pid})")

    return (True, "桌面宿主已停止")
