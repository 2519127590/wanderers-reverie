"""《幻境行记》桌面驻留宿主（R15）真机自动化自测脚本。

用法：
  python desktop\\selftest.py [--save-dir <截图输出目录>]

测试项（全部基于真实进程、真实 Win32 桌面层与真实 SendInput 按键）：
  1. --windowed 模式启动、页面加载与优雅退出
  2. 桌面模式 WorkerW/SetParent/WS_CHILD/无任务栏/钩子启动与页面运行态校验
  3. 单实例防多开校验
  4. 桌面层实机截屏 + SendInput 模拟按 D（平移）/ R（切天气）/ E（切场景）前后画面对比
  5. 前台隔离校验：记事本在前台时按 W / R / E 不触发壁纸且正常放行
  6. 关闭桌面壁纸.bat（--stop）优雅退出、清理 PID、无僵尸进程
  7. --no-hook 模式启动与退出
  8. 4 个批处理脚本 --dry-run 校验与“未替用户安装开机自启”红线核验
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Optional

import win32con
import win32gui
import win32process
from PIL import ImageChops, ImageGrab

DESKTOP_DIR = Path(__file__).resolve().parent
PROJECT_DIR = DESKTOP_DIR.parent
PYTHON_EXE = os.environ.get("HJ_PYTHON") or sys.executable or r"D:\python\python.exe"
HOST_SCRIPT = str(DESKTOP_DIR / "host.pyw")
PID_FILE = DESKTOP_DIR / "host.pid"
LOG_FILE = DESKTOP_DIR / "host.log"

user32 = ctypes.WinDLL("user32", use_last_error=True)
try:
    user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception:
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass


# ---- SendInput 封装 ----
INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", ctypes.c_ushort),
        ("wScan", ctypes.c_ushort),
        ("dwFlags", ctypes.c_uint),
        ("time", ctypes.c_uint),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", ctypes.c_long),
        ("dy", ctypes.c_long),
        ("mouseData", ctypes.c_uint),
        ("dwFlags", ctypes.c_uint),
        ("time", ctypes.c_uint),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class _INPUT_UNION(ctypes.Union):
    _fields_ = [("ki", KEYBDINPUT), ("mi", MOUSEINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", ctypes.c_uint), ("u", _INPUT_UNION)]


def send_vk(vk: int, down: bool) -> None:
    inp = INPUT(type=INPUT_KEYBOARD)
    inp.u.ki = KEYBDINPUT(
        wVk=vk,
        wScan=0,
        dwFlags=0 if down else KEYEVENTF_KEYUP,
        time=0,
        dwExtraInfo=0,
    )
    user32.SendInput(1, ctypes.byref(inp), ctypes.sizeof(INPUT))


def tap_vk(vk: int, hold_sec: float = 0.06) -> None:
    send_vk(vk, True)
    time.sleep(hold_sec)
    send_vk(vk, False)


def toggle_desktop() -> None:
    send_vk(0x5B, True)  # LWIN
    send_vk(0x44, True)  # D
    time.sleep(0.05)
    send_vk(0x44, False)
    send_vk(0x5B, False)
    time.sleep(0.6)


def mean_abs_diff(img_a, img_b, box: Optional[tuple[int, int, int, int]] = None) -> float:
    a = img_a.crop(box) if box else img_a
    b = img_b.crop(box) if box else img_b
    diff = ImageChops.difference(a, b)
    hist = diff.histogram()
    total = sum((i % 256) * c for i, c in enumerate(hist))
    cnt = sum(hist)
    return total / max(1, cnt)


def mean_rgb(img, box: tuple[int, int, int, int]) -> tuple[float, float, float]:
    sub = img.crop(box).resize((64, 36))
    pixels = list(sub.get_flattened_data() if hasattr(sub, "get_flattened_data") else sub.getdata())
    n = max(1, len(pixels))
    r = sum(p[0] for p in pixels) / n
    g = sum(p[1] for p in pixels) / n
    b = sum(p[2] for p in pixels) / n
    return (round(r, 1), round(g, 1), round(b, 1))


def read_log_tail(offset: int) -> tuple[str, int]:
    if not LOG_FILE.exists():
        return ("", 0)
    data = LOG_FILE.read_bytes()
    return (data[offset:].decode("utf-8", errors="replace"), len(data))


def wait_for_pid_ready(timeout: float = 12.0) -> Optional[dict]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if PID_FILE.exists():
            try:
                st = json.loads(PID_FILE.read_text(encoding="utf-8"))
                if st.get("hwnd"):
                    return st
            except Exception:
                pass
        time.sleep(0.15)
    return None


def ensure_clean_before_start() -> None:
    subprocess.run(
        [PYTHON_EXE, HOST_SCRIPT, "--stop"],
        cwd=str(PROJECT_DIR),
        capture_output=True,
        text=True,
    )
    time.sleep(0.3)


def run_selftest(save_dir: Path) -> int:
    save_dir.mkdir(parents=True, exist_ok=True)
    results: list[dict] = []

    def record(name: str, passed: bool, detail: str) -> None:
        results.append({"name": name, "pass": passed, "detail": detail})
        mark = "PASS" if passed else "FAIL"
        print(f"[{mark}] {name}: {detail}")

    ensure_clean_before_start()
    log_pos = LOG_FILE.stat().st_size if LOG_FILE.exists() else 0

    # ==========================================================
    # Test 1: --windowed 模式启动、加载与优雅关闭
    # ==========================================================
    proc_w = subprocess.Popen(
        [PYTHON_EXE, HOST_SCRIPT, "--windowed", "--url-query", "scene=meadow&weather=sunny&time=day&nointro=1"],
        cwd=str(PROJECT_DIR),
    )
    hwnd_w = 0
    for _ in range(50):
        hwnd_w = win32gui.FindWindow(None, "幻境行记 · 桌面宿主调试窗口")
        if hwnd_w and win32gui.IsWindowVisible(hwnd_w):
            break
        time.sleep(0.2)

    t1_log = ""
    if hwnd_w:
        # 等待页面加载完成与底图渲染
        deadline = time.monotonic() + 8.0
        while time.monotonic() < deadline:
            t1_log, _ = read_log_tail(log_pos)
            if "页面运行态自检：" in t1_log:
                break
            time.sleep(0.2)
        time.sleep(0.6)
        rect_w = win32gui.GetWindowRect(hwnd_w)
        try:
            ImageGrab.grab(bbox=rect_w).save(save_dir / "selftest_1_windowed.png")
        except Exception:
            pass
        win32gui.PostMessage(hwnd_w, win32con.WM_CLOSE, 0, 0)

    t0 = time.monotonic()
    w_clean_exit = False
    try:
        w_rc = proc_w.wait(timeout=8.0)
        w_clean_exit = w_rc == 0
    except subprocess.TimeoutExpired:
        proc_w.terminate()
        proc_w.wait(timeout=4.0)
        w_rc = -1
    w_close_dt = time.monotonic() - t0
    t1_log, log_pos = read_log_tail(log_pos)
    t1_loaded = "前端页面加载完成：" in t1_log and '"bgLoaded":true' in t1_log
    record(
        "T1_windowed_mode",
        bool(hwnd_w and t1_loaded and w_clean_exit),
        f"hwnd=0x{hwnd_w:X}, loaded={t1_loaded}, clean_exit={w_clean_exit} (rc={w_rc}, {w_close_dt:.2f}s)",
    )

    # ==========================================================
    # Test 2: 桌面模式 WorkerW 嵌入 + 样式/层级/钩子/运行态
    # ==========================================================
    proc_d = subprocess.Popen(
        [
            PYTHON_EXE,
            HOST_SCRIPT,
            "--url-query",
            "scene=meadow&weather=sunny&time=day&nointro=1",
        ],
        cwd=str(PROJECT_DIR),
    )
    desktop_shown = False
    notepad_proc = None
    try:
        st = wait_for_pid_ready(timeout=12.0)
        deadline = time.monotonic() + 10.0
        t2_log = ""
        while time.monotonic() < deadline:
            t2_log, _ = read_log_tail(log_pos)
            if "页面运行态自检：" in t2_log:
                break
            time.sleep(0.2)

        hwnd_d = int(st["hwnd"]) if st else 0
        target_w = int(st.get("target_workerw", 0)) if st else 0
        actual_parent = int(win32gui.GetParent(hwnd_d)) if hwnd_d else 0
        style_d = win32gui.GetWindowLong(hwnd_d, win32con.GWL_STYLE) if hwnd_d else 0
        ex_d = win32gui.GetWindowLong(hwnd_d, win32con.GWL_EXSTYLE) if hwnd_d else 0
        is_child = bool(style_d & win32con.WS_CHILD)
        no_taskbar = bool(ex_d & win32con.WS_EX_TOOLWINDOW) and not bool(ex_d & win32con.WS_EX_APPWINDOW)
        no_activate = bool(ex_d & win32con.WS_EX_NOACTIVATE)
        bg_ok = '"bgLoaded":true' in t2_log
        not_paused = '"paused":false' in t2_log
        hook_ok = bool(st and st.get("hook_active")) and ("WH_KEYBOARD_LL 钩子已启动" in t2_log)
        embed_ok = bool(st and not st.get("fallback") and actual_parent == target_w and target_w != 0)

        record(
            "T2_desktop_workerw_embed",
            all([embed_ok, is_child, no_taskbar, no_activate, hook_ok, bg_ok, not_paused]),
            f"model={st.get('model') if st else None}, hwnd=0x{hwnd_d:X}, parent=0x{actual_parent:X}, "
            f"child={is_child}, no_taskbar={no_taskbar}, hook={hook_ok}, bgLoaded={bg_ok}, paused={not not_paused}",
        )

        # ==========================================================
        # Test 3: 单实例防多开
        # ==========================================================
        dup_offset = LOG_FILE.stat().st_size if LOG_FILE.exists() else 0
        dup = subprocess.run(
            [PYTHON_EXE, HOST_SCRIPT],
            cwd=str(PROJECT_DIR),
            capture_output=True,
            text=True,
            timeout=10,
        )
        dup_log, _ = read_log_tail(dup_offset)
        dup_detected = "检测到已有桌面宿主实例正在运行" in dup_log
        still_same_pid = PID_FILE.exists() and json.loads(PID_FILE.read_text(encoding="utf-8")).get("pid") == proc_d.pid
        record(
            "T3_single_instance",
            dup.returncode == 0 and dup_detected and still_same_pid,
            f"second_rc={dup.returncode}, detected={dup_detected}, original_pid_alive={still_same_pid}",
        )

        # ==========================================================
        # Test 4: 桌面截屏 + SendInput 模拟 D / R / E + R18 Tab 观景模式
    # ==========================================================
        # ==========================================================
        toggle_desktop()
        desktop_shown = True
        progman = win32gui.FindWindow("Progman", None)
        fg = win32gui.GetForegroundWindow()
        fg_cls = win32gui.GetClassName(fg) if fg else ""
        if fg_cls not in ("Progman", "WorkerW"):
            try:
                win32gui.SetForegroundWindow(progman)
                time.sleep(0.25)
                fg = win32gui.GetForegroundWindow()
                fg_cls = win32gui.GetClassName(fg) if fg else ""
            except Exception:
                pass

        time.sleep(0.5)
        img_init = ImageGrab.grab()
        img_init.save(save_dir / "selftest_2_desktop_initial.png")

        # 中央纯净景框（避开左侧图标与顶部状态栏）
        roi_center = (560, 260, 1520, 920)
        rgb_init = mean_rgb(img_init, roi_center)

        # 4a) 长按 D 1.0s 向右平移镜头
        send_vk(0x44, True)
        time.sleep(1.0)
        send_vk(0x44, False)
        time.sleep(0.45)
        img_after_d = ImageGrab.grab()
        img_after_d.save(save_dir / "selftest_3_after_D.png")
        diff_d = mean_abs_diff(img_init, img_after_d, roi_center)

        # 4b) 按 R 切天气（晴 -> 雨）
        tap_vk(0x52)
        time.sleep(2.0)
        img_after_r = ImageGrab.grab()
        img_after_r.save(save_dir / "selftest_4_after_R_rain.png")
        diff_r = mean_abs_diff(img_after_d, img_after_r, roi_center)

        # 4c) 按 E 切场景（风起草原 -> 樱落之里）
        tap_vk(0x45)
        time.sleep(1.6)
        img_after_e = ImageGrab.grab()
        img_after_e.save(save_dir / "selftest_5_after_E_sakura.png")
        diff_e = mean_abs_diff(img_after_r, img_after_e, roi_center)
        rgb_sakura = mean_rgb(img_after_e, roi_center)

        # 此刻壁纸在桌面层（绿色草原 rgb_init G > B），按 D 后镜头平移（diff_d > 5），
        # 按 R 后调色与雨丝变化（diff_r > 4），按 E 后切至樱落之里（diff_e > 15）
        t4_ok = (fg_cls in ("Progman", "WorkerW")) and diff_d > 5.0 and diff_r > 4.0 and diff_e > 15.0
        record(
            "T4_desktop_render_and_keys",
            t4_ok,
            f"fg={fg_cls}, rgb_meadow={rgb_init}, diff_D={diff_d:.2f}, diff_R={diff_r:.2f}, "
            f"diff_E={diff_e:.2f}, rgb_sakura={rgb_sakura}",
        )

        # ==========================================================
        # Test 10 (R18): 桌面 Tab 进入观景模式 -> SendInput 鼠标移动转视角 -> Esc 退出恢复光标
        # ==========================================================
        class _PT(ctypes.Structure):
            _fields_ = [("x", ctypes.c_long), ("y", ctypes.c_long)]
        pt_before = _PT()
        user32.GetCursorPos(ctypes.byref(pt_before))
        tap_vk(0x09)  # Tab 进入观景模式
        time.sleep(0.45)
        img_look0 = ImageGrab.grab()
        for _ in range(4):
            inp_m = INPUT(type=0)
            inp_m.u.mi = MOUSEINPUT(dx=-60, dy=-20, mouseData=0, dwFlags=0x0001, time=0, dwExtraInfo=0)
            user32.SendInput(1, ctypes.byref(inp_m), ctypes.sizeof(INPUT))
            time.sleep(0.06)
        time.sleep(0.65)
        img_look1 = ImageGrab.grab()
        img_look1.save(save_dir / "selftest_10_desktop_look.png")
        diff_look = mean_abs_diff(img_look0, img_look1, roi_center)
        tap_vk(0x1B)  # Esc 退出观景模式并恢复光标
        time.sleep(0.35)
        pt_after = _PT()
        user32.GetCursorPos(ctypes.byref(pt_after))
        cur_log, _ = read_log_tail(log_pos)
        look_entered = "已进入观景模式" in cur_log
        look_exited = "已退出观景模式" in cur_log
        cursor_restored = abs(pt_after.x - pt_before.x) <= 3 and abs(pt_after.y - pt_before.y) <= 3
        record(
            "T10_desktop_scenic_look_mode",
            look_entered and look_exited and cursor_restored and diff_look > 4.0,
            f"entered={look_entered}, exited={look_exited}, diff_look={diff_look:.2f}, "
            f"cursor_before=({pt_before.x},{pt_before.y}), cursor_after=({pt_after.x},{pt_after.y})",
        )

        # ==========================================================
        # Test 5: 前台隔离（独立第三方编辑器窗口在前台按 W / R / E：
        #         1) 编辑器实收 "wre" 文本，证明钩子 100% 放行；
        #         2) 壁纸右侧画面与宿主转发计数完全不变，证明零误触发；
        #         说明：不启动系统记事本以避免触碰用户已打开的 Win11 记事本会话标签页。）
        # ==========================================================
        editor_out = save_dir / "isolation_editor_text.txt"
        editor_out.unlink(missing_ok=True)
        editor_script = (
            "import ctypes, tkinter as tk, sys\n"
            "from pathlib import Path\n"
            "root = tk.Tk()\n"
            "root.title('HJ_Isolation_Editor')\n"
            "root.geometry('480x260+40+40')\n"
            "txt = tk.Text(root, font=('Consolas', 14))\n"
            "txt.pack(fill='both', expand=True)\n"
            "def on_ready():\n"
            "    root.update_idletasks()\n"
            "    try:\n"
            "        # 仅对本临时测试窗口关闭 IME 组字，避免中文输入法吞留候选串影响明文校验\n"
            "        ctypes.windll.imm32.ImmAssociateContext(txt.winfo_id(), 0)\n"
            "        ctypes.windll.imm32.ImmAssociateContext(root.winfo_id(), 0)\n"
            "    except Exception:\n"
            "        pass\n"
            "    root.lift(); root.focus_force(); txt.focus_set()\n"
            "def on_close():\n"
            "    Path(sys.argv[1]).write_text(txt.get('1.0', 'end-1c'), encoding='utf-8')\n"
            "    root.destroy()\n"
            "root.protocol('WM_DELETE_WINDOW', on_close)\n"
            "root.after(100, on_ready)\n"
            "root.mainloop()\n"
        )
        notepad_proc = subprocess.Popen(
            [PYTHON_EXE, "-c", editor_script, str(editor_out)],
            cwd=str(PROJECT_DIR),
        )
        ed_hwnd = 0
        for _ in range(40):
            ed_hwnd = win32gui.FindWindow(None, "HJ_Isolation_Editor")
            if ed_hwnd and win32gui.IsWindowVisible(ed_hwnd):
                break
            time.sleep(0.15)
        if ed_hwnd:
            try:
                win32gui.SetForegroundWindow(ed_hwnd)
            except Exception:
                pass
            time.sleep(0.45)

        ed_fg = win32gui.GetForegroundWindow()
        ed_fg_cls = win32gui.GetClassName(ed_fg) if ed_fg else ""
        ed_fg_title = win32gui.GetWindowText(ed_fg) if ed_fg else ""

        roi_right = (960, 260, 1780, 920)
        img_ed_before = ImageGrab.grab()
        # 在独立编辑器前台依次发送 W、R、E（若误拦截，编辑器收不到字符且壁纸会切场景）
        tap_vk(0x57)  # W
        time.sleep(0.15)
        tap_vk(0x52)  # R
        time.sleep(0.15)
        tap_vk(0x45)  # E
        time.sleep(1.2)
        img_ed_after = ImageGrab.grab()
        img_ed_after.save(save_dir / "selftest_6_foreground_isolated.png")
        diff_ed = mean_abs_diff(img_ed_before, img_ed_after, roi_right)

        if ed_hwnd:
            win32gui.PostMessage(ed_hwnd, win32con.WM_CLOSE, 0, 0)
        try:
            notepad_proc.wait(timeout=4.0)
        except subprocess.TimeoutExpired:
            notepad_proc.terminate()
            notepad_proc.wait(timeout=3.0)
        notepad_proc = None
        received_text = editor_out.read_text(encoding="utf-8").strip() if editor_out.exists() else ""
        time.sleep(0.25)

        # 恢复原先桌面窗口布局
        toggle_desktop()
        desktop_shown = False

        # ==========================================================
        # Test 6: 关闭桌面壁纸.bat（--stop）优雅退出 & 核对钩子转发/放行计数
        # ==========================================================
        stop_log_off = LOG_FILE.stat().st_size if LOG_FILE.exists() else 0
        t0 = time.monotonic()
        stop_bat = subprocess.run(
            ["cmd", "/c", str(PROJECT_DIR / "关闭桌面壁纸.bat")],
            cwd=str(PROJECT_DIR),
            capture_output=True,
            text=True,
            timeout=15,
        )
        stop_dt = time.monotonic() - t0
        try:
            d_rc = proc_d.wait(timeout=5.0)
        except subprocess.TimeoutExpired:
            proc_d.terminate()
            proc_d.wait(timeout=4.0)
            d_rc = -1

        stop_log, _ = read_log_tail(stop_log_off)
        # 桌面阶段发送了 D(2)+R(2)+E(2)+Tab(2)+Esc(2) = 10 次转发；
        # 前台编辑器阶段发送了 W+R+E = 6 次非桌面放行（且编辑器实收 "wre"，零转发增加！）
        m_stats = re.search(r"累计转发=(\d+),\s*非桌面放行=(\d+)", stop_log)
        fwd_n = int(m_stats.group(1)) if m_stats else -1
        byp_n = int(m_stats.group(2)) if m_stats else -1

        t5_ok = (
            (ed_fg_title == "HJ_Isolation_Editor")
            and (received_text.lower() == "wre")
            and (fwd_n == 10)
            and (byp_n >= 6)
            and (diff_ed < 10.0)
        )
        record(
            "T5_foreground_isolation_editor",
            t5_ok,
            f"fg='{ed_fg_title}'({ed_fg_cls}), editor_received='{received_text}', "
            f"forwarded_total={fwd_n} (expected 10), bypassed_non_desktop={byp_n}, right_roi_diff={diff_ed:.2f}",
        )

        pid_cleaned = not PID_FILE.exists()
        status_after = subprocess.run(
            [PYTHON_EXE, HOST_SCRIPT, "--status"],
            cwd=str(PROJECT_DIR),
            capture_output=True,
            text=True,
        )
        t6_ok = (
            stop_bat.returncode == 0
            and d_rc == 0
            and pid_cleaned
            and status_after.returncode == 1
            and "=== 《幻境行记》桌面宿主已完全退出 ===" in stop_log
        )
        record(
            "T6_graceful_stop_and_cleanup",
            t6_ok,
            f"bat_rc={stop_bat.returncode}, host_rc={d_rc}, elapsed={stop_dt:.2f}s, "
            f"pid_removed={pid_cleaned}, status_rc={status_after.returncode}",
        )

    finally:
        if desktop_shown:
            try:
                toggle_desktop()
            except Exception:
                pass
        if notepad_proc and notepad_proc.poll() is None:
            try:
                notepad_proc.terminate()
            except Exception:
                pass
        if proc_d.poll() is None:
            ensure_clean_before_start()
            try:
                proc_d.wait(timeout=3.0)
            except Exception:
                proc_d.terminate()

    # ==========================================================
    # Test 7: --no-hook 模式启动与 --stop 退出
    # ==========================================================
    proc_nh = subprocess.Popen(
        [PYTHON_EXE, HOST_SCRIPT, "--no-hook", "--url-query", "nointro=1"],
        cwd=str(PROJECT_DIR),
    )
    st_nh = wait_for_pid_ready(timeout=10.0)
    time.sleep(1.2)
    nh_ok_start = bool(st_nh and st_nh.get("hwnd") and st_nh.get("hook_active") is False)
    stop_nh = subprocess.run(
        [PYTHON_EXE, HOST_SCRIPT, "--stop"],
        cwd=str(PROJECT_DIR),
        capture_output=True,
        text=True,
        timeout=12,
    )
    try:
        nh_rc = proc_nh.wait(timeout=5.0)
    except subprocess.TimeoutExpired:
        proc_nh.terminate()
        nh_rc = -1
    record(
        "T7_no_hook_mode",
        nh_ok_start and stop_nh.returncode == 0 and nh_rc == 0 and not PID_FILE.exists(),
        f"hook_active={st_nh.get('hook_active') if st_nh else None}, stop_rc={stop_nh.returncode}, host_rc={nh_rc}",
    )

    # ==========================================================
    # Test 8: 四个批处理脚本 --dry-run 且未替用户安装开机自启
    # ==========================================================
    bats = ["开启桌面壁纸.bat", "关闭桌面壁纸.bat", "安装开机自启.bat", "卸载开机自启.bat"]
    bat_ok = True
    bat_details = []
    for b in bats:
        r = subprocess.run(
            ["cmd", "/c", str(PROJECT_DIR / b), "--dry-run"],
            cwd=str(PROJECT_DIR),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        ok = r.returncode == 0 and "[DRY-RUN]" in r.stdout
        bat_ok = bat_ok and ok
        bat_details.append(f"{b}={r.returncode}")

    startup_lnk = (
        Path(os.environ.get("APPDATA", ""))
        / "Microsoft"
        / "Windows"
        / "Start Menu"
        / "Programs"
        / "Startup"
        / "幻境行记桌面壁纸.lnk"
    )
    not_installed = not startup_lnk.exists()
    record(
        "T8_batch_scripts_and_no_autostart_install",
        bat_ok and not_installed,
        f"{', '.join(bat_details)}, autostart_untouched={not_installed}",
    )

    # ==========================================================
    # Test 9: R17 本地音乐服务（Range/206、持久化）与音乐快捷键覆盖
    # ==========================================================
    import urllib.request
    import wave
    from keyboard_hook import KEY_MAP
    from local_music import LocalMusicServer

    expected_vks = {0x4F, 0x4E, 0x4C, 0xDB, 0xDD, 0xBD, 0xBB}
    missing_vks = sorted(expected_vks - set(KEY_MAP.keys()))

    tmp_wav = save_dir / "t9_test_tone.wav"
    with wave.open(str(tmp_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(8000)
        wf.writeframes(b"\x00\x00" * 4000)
    tmp_playlist = save_dir / "t9_music_playlist.json"
    srv = LocalMusicServer(playlist_file=tmp_playlist)
    port = srv.start()
    http200_ok = False
    http206_ok = False
    persist_ok = False
    try:
        tracks = srv.set_files([str(tmp_wav)])
        srv.save_prefs(index=0, volume=0.35, loop_mode="single")
        if tracks:
            turl = tracks[0]["url"]
            with urllib.request.urlopen(turl, timeout=4) as r200:
                body200 = r200.read()
                http200_ok = r200.status == 200 and len(body200) == tmp_wav.stat().st_size
            req206 = urllib.request.Request(turl, headers={"Range": "bytes=0-99"})
            with urllib.request.urlopen(req206, timeout=4) as r206:
                body206 = r206.read()
                http206_ok = (
                    r206.status == 206
                    and len(body206) == 100
                    and r206.headers.get("Content-Range", "").startswith("bytes 0-99/")
                )
    finally:
        srv.stop()

    srv2 = LocalMusicServer(playlist_file=tmp_playlist)
    srv2.load_saved()
    p2 = srv2.get_tracks_payload()
    persist_ok = (
        len(p2["tracks"]) == 1
        and p2["prefs"]["volume"] == 0.35
        and p2["prefs"]["loopMode"] == "single"
    )
    record(
        "T9_music_host_and_keys",
        (not missing_vks) and port > 0 and http200_ok and http206_ok and persist_ok,
        f"missing_vks={missing_vks}, port={port}, http200={http200_ok}, http206={http206_ok}, persist={persist_ok}",
    )

    passed_n = sum(1 for r in results if r["pass"])
    total_n = len(results)
    summary = {"passed": passed_n, "total": total_n, "results": results}
    (save_dir / "selftest_report.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"\nSUMMARY: {passed_n}/{total_n} PASSED")
    return 0 if passed_n == total_n else 1


def main() -> int:
    parser = argparse.ArgumentParser(description="《幻境行记》桌面宿主自动化自测")
    parser.add_argument(
        "--save-dir",
        default=str(Path(tempfile.gettempdir()) / "hj_desktop_selftest"),
        help="测试截屏与报告保存目录（默认系统临时目录，不污染工程文件夹）",
    )
    args = parser.parse_args()
    return run_selftest(Path(args.save_dir))


if __name__ == "__main__":
    sys.exit(main())
