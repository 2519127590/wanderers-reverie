"""《幻境行记》Windows 桌面驻留宿主（pywebview 6.2 + Edge WebView2 + pywin32）。

用法（在仓库根目录执行；`python` 指已 `pip install -r requirements.txt` 的 Python 3.11+）：
  pythonw desktop\\host.pyw               # 桌面壁纸模式（默认）
  python  desktop\\host.pyw --windowed    # 普通调试窗口模式
  python  desktop\\host.pyw --no-hook     # 仅嵌入桌面、不装键盘钩子
  python  desktop\\host.pyw --stop        # 优雅退出并恢复原壁纸
  python  desktop\\host.pyw --status      # 查看当前运行状态
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import re
import signal
import sys
import threading
import time
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Optional

# 将 desktop/ 加入搜索路径（支持任意当前工作目录调用）
DESKTOP_DIR = Path(__file__).resolve().parent
PROJECT_DIR = DESKTOP_DIR.parent
if str(DESKTOP_DIR) not in sys.path:
    sys.path.insert(0, str(DESKTOP_DIR))

from keyboard_hook import DesktopKeyboardHook, KeyEventItem
from local_music import LocalMusicServer, pick_music_files_dialog
from mouse_hook import DesktopMouseLookController
from win32_desktop import (
    EmbedResult,
    SingleInstanceGuard,
    detach_and_refresh_desktop,
    embed_window_into_desktop,
    enable_dpi_awareness,
    get_primary_monitor_rect,
    is_pid_alive,
    read_pid_state,
    stop_running_host,
)

LOG_FILE = DESKTOP_DIR / "host.log"
PID_FILE = DESKTOP_DIR / "host.pid"
WEBVIEW_DATA_DIR = DESKTOP_DIR / ".webview-data"
PHOTOS_DIR = PROJECT_DIR / "photos"
INDEX_HTML = PROJECT_DIR / "index.html"


def setup_logging(verbose: bool = False) -> logging.Logger:
    DESKTOP_DIR.mkdir(parents=True, exist_ok=True)
    logger = logging.getLogger("hj.desktop")
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.handlers.clear()

    fmt = logging.Formatter(
        fmt="%(asctime)s [%(levelname)s] %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )

    fh = RotatingFileHandler(
        LOG_FILE,
        maxBytes=1 * 1024 * 1024,
        backupCount=2,
        encoding="utf-8",
    )
    fh.setFormatter(fmt)
    logger.addHandler(fh)

    # 仅在存在标准输出（python.exe，而非 pythonw.exe）时同步打到控制台
    if sys.stdout is not None:
        try:
            sh = logging.StreamHandler(sys.stdout)
            sh.setFormatter(fmt)
            logger.addHandler(sh)
        except Exception:
            pass

    return logger


def build_index_url(desktop_mode: bool, extra_query: str = "") -> str:
    uri = INDEX_HTML.resolve().as_uri()
    params: list[str] = []
    if desktop_mode:
        params.append("desktop=1")
    if extra_query:
        params.append(extra_query.lstrip("?&"))
    if params:
        uri = f"{uri}?{'&'.join(params)}"
    return uri


def sanitize_filename(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip()
    return cleaned or f"幻境行记_{int(time.time())}.png"


def make_key_dispatch_js(item: KeyEventItem) -> str:
    """生成注入页面的按键转发脚本：优先走 window.HJ.externalKey，兜底 synthetic KeyboardEvent。"""
    code_js = json.dumps(item.code)
    key_js = json.dumps(item.key)
    down_js = "true" if item.down else "false"
    shift_js = "true" if item.shift else "false"
    repeat_js = "true" if item.repeat else "false"
    ev_type = "'keydown'" if item.down else "'keyup'"
    return (
        "(function(){"
        "var H=window.HJ;"
        f"if(H&&typeof H.externalKey==='function'){{H.externalKey({code_js},{down_js},{shift_js});return;}}"
        f"window.dispatchEvent(new KeyboardEvent({ev_type},"
        f"{{code:{code_js},key:{key_js},shiftKey:{shift_js},repeat:{repeat_js},bubbles:true,cancelable:true}}));"
        "})();"
    )


class DesktopHostApp:
    """封装 WebView2 窗口生命周期、WorkerW 嵌入、按键转发与优雅退出。"""

    def __init__(self, args: argparse.Namespace, logger: logging.Logger):
        self.args = args
        self.logger = logger
        self.desktop_mode = not args.windowed
        self.window = None
        self.hwnd: int = 0
        self.embed_result: Optional[EmbedResult] = None
        self.hook: Optional[DesktopKeyboardHook] = None
        self.mouse_look: Optional[DesktopMouseLookController] = None
        self.guard: Optional[SingleInstanceGuard] = None
        self.music_server = LocalMusicServer(logger=self.logger)

        self._page_loaded = threading.Event()
        self._shutdown_once = threading.Event()
        self._webview_ctrl = None
        self._clr_action = None
        self._picking_music = threading.Lock()

        self._dl_handler_ref = None
        self._nav_handler_ref = None
        self._webmsg_handler_ref = None

    def _get_native_hwnd(self) -> int:
        if not self.window or not getattr(self.window, "native", None):
            return 0
        try:
            return int(self.window.native.Handle.ToInt64())
        except Exception:
            try:
                return int(self.window.native.Handle.ToInt32())
            except Exception:
                return 0

    def _setup_winforms_properties(self) -> None:
        """获取 WebView2 控件引用；绝不修改 ShowInTaskbar/FormBorderStyle 避免 WinForms 重建句柄导致 WebView2 E_ABORT。"""
        form = getattr(self.window, "native", None)
        if form is None:
            return
        try:
            from System import Action  # type: ignore

            self._clr_action = Action

            def _apply():
                if hasattr(form, "webview"):
                    self._webview_ctrl = form.webview

            if form.InvokeRequired:
                form.Invoke(Action(_apply))
            else:
                _apply()
        except Exception as exc:
            self.logger.warning("获取 WinForms WebView2 控件失败（非致命）：%s", exc)

    def _install_desktop_download_handler_on_ui(self, form) -> None:
        """在 WinForms UI 线程上接管 WebView2 下载事件，将 P 键拍照直接保存到 photos/。"""
        if not self.desktop_mode or self._dl_handler_ref is not None:
            return
        try:
            browser = getattr(form, "browser", None)
            wv = getattr(form, "webview", None)
            core = getattr(wv, "CoreWebView2", None) if wv is not None else None
            if core is None:
                return
            if browser is not None:
                try:
                    core.DownloadStarting -= browser.on_download_starting
                except Exception:
                    pass

            def _on_download(sender, dl_args):
                try:
                    PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
                    base = sanitize_filename(os.path.basename(str(dl_args.ResultFilePath)))
                    dest = PHOTOS_DIR / base
                    if dest.exists():
                        stem = dest.stem
                        suf = dest.suffix or ".png"
                        dest = PHOTOS_DIR / f"{stem}_{time.strftime('%H%M%S')}{suf}"
                    dl_args.ResultFilePath = str(dest)
                    dl_args.Handled = True
                    self.logger.info("桌面拍照已保存：%s", dest)
                except Exception as exc:
                    self.logger.error("保存拍照文件失败：%s", exc)
                    dl_args.Cancel = True

            self._dl_handler_ref = _on_download
            core.DownloadStarting += _on_download
            self.logger.info("已接管桌面模式拍照下载 -> %s", PHOTOS_DIR)
        except Exception as exc:
            self.logger.warning("安装桌面拍照下载处理器失败（非致命）：%s", exc)

    def _push_music_tracks(self, autoplay: bool) -> None:
        payload = self.music_server.get_tracks_payload()
        tracks = payload.get("tracks") or []
        if not tracks:
            return
        prefs = payload.get("prefs") or {}
        js = (
            "window.HJ && HJ.music && typeof HJ.music.onHostTracks==='function' && "
            f"HJ.music.onHostTracks({json.dumps(tracks, ensure_ascii=False)}, "
            f"{'true' if autoplay else 'false'}, {json.dumps(prefs, ensure_ascii=False)});"
        )
        self._dispatch_js_async(js)

    def _handle_pick_music_async(self) -> None:
        if not self._picking_music.acquire(blocking=False):
            return

        def _worker():
            try:
                files = pick_music_files_dialog(
                    initial_dir=self.music_server.last_dir,
                    logger=self.logger,
                )
                if self._shutdown_once.is_set():
                    return
                if files:
                    tracks = self.music_server.set_files(files)
                    if tracks:
                        self.logger.info("已选择本地音乐 %d 首", len(tracks))
                        self._push_music_tracks(autoplay=True)
                    else:
                        self._dispatch_js_async(
                            "window.HJ && HJ.music && HJ.music.onHostPickCancelled && HJ.music.onHostPickCancelled();"
                        )
                else:
                    self._dispatch_js_async(
                        "window.HJ && HJ.music && HJ.music.onHostPickCancelled && HJ.music.onHostPickCancelled();"
                    )
            except Exception as exc:
                self.logger.error("处理选择音乐消息失败：%s", exc)
            finally:
                self._picking_music.release()

        threading.Thread(target=_worker, name="HJMusicPicker", daemon=True).start()

    def _handle_web_message(self, raw_msg: str) -> bool:
        try:
            data = json.loads(raw_msg) if isinstance(raw_msg, str) else raw_msg
        except Exception:
            return False
        if not isinstance(data, dict):
            return False
        msg_type = data.get("type")
        if msg_type == "pickMusic":
            self._handle_pick_music_async()
            return True
        if msg_type == "saveMusicPrefs":
            self.music_server.save_prefs(
                index=data.get("index") if isinstance(data.get("index"), int) else None,
                volume=data.get("volume") if isinstance(data.get("volume"), (int, float)) else None,
                loop_mode=data.get("loopMode") if isinstance(data.get("loopMode"), str) else None,
            )
            return True
        if msg_type == "requestMusicRestore":
            if self.music_server.has_tracks():
                self._push_music_tracks(autoplay=False)
            return True
        return False

    def _navigate_via_core(self, target_url: str) -> bool:
        """直接调用 CoreWebView2.Navigate(str) 绕过 .NET System.Uri 把 file://?... 中的 ? 转义成 %3F 的缺陷。"""
        form = getattr(self.window, "native", None)
        if form is None:
            return False
        from System import Action  # type: ignore

        done = threading.Event()
        ok_box = [False]
        err_box: list[Optional[Exception]] = [None]

        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline and not self._shutdown_once.is_set():
            core_ready = [False]

            def _check_and_nav():
                try:
                    wv = getattr(form, "webview", None)
                    core = getattr(wv, "CoreWebView2", None) if wv is not None else None
                    if core is not None:
                        core_ready[0] = True
                        self._webview_ctrl = wv

                        def _on_nav_completed(sender, nav_args):
                            try:
                                cur = str(sender.Source or "")
                                if "index.html" in cur.lower():
                                    if getattr(nav_args, "IsSuccess", True):
                                        self._page_loaded.set()
                                        self.logger.info("前端页面加载完成：%s", cur)
                                        self._install_desktop_download_handler_on_ui(form)
                                        if self.music_server.has_tracks():
                                            threading.Timer(0.15, lambda: self._push_music_tracks(autoplay=False)).start()
                                    else:
                                        self.logger.error(
                                            "前端页面导航失败：url=%s, status=%s",
                                            cur,
                                            getattr(nav_args, "WebErrorStatus", "unknown"),
                                        )
                            except Exception as exc:
                                self.logger.warning("NavigationCompleted 回调异常：%s", exc)

                        self._nav_handler_ref = _on_nav_completed
                        core.NavigationCompleted += _on_nav_completed

                        browser = getattr(form, "browser", None)
                        orig_notify = getattr(browser, "on_script_notify", None) if browser is not None else None
                        if orig_notify is not None:
                            try:
                                core.WebMessageReceived -= orig_notify
                            except Exception:
                                orig_notify = None

                        def _on_web_message(sender, msg_args):
                            handled = False
                            try:
                                raw = msg_args.TryGetWebMessageAsString()
                                if raw:
                                    raw_str = str(raw)
                                    if raw_str.startswith("{") and self._handle_web_message(raw_str):
                                        handled = True
                            except Exception as exc:
                                self.logger.debug("WebMessageReceived 解析异常：%s", exc)
                            if not handled and orig_notify is not None:
                                try:
                                    orig_notify(sender, msg_args)
                                except Exception as exc:
                                    self.logger.debug("转发 on_script_notify 异常：%s", exc)

                        self._webmsg_handler_ref = _on_web_message
                        core.WebMessageReceived += _on_web_message

                        if self.desktop_mode:
                            # 宿主级桌面模式桥接（不修改任何前端文件）：
                            # 1) 注入 __HJ_DESKTOP_HOST__ 标识，方便前端感知桌面模式；
                            # 2) 屏蔽非真实意义的 window.blur，避免嵌在 WorkerW 且 WS_EX_NOACTIVATE 时画布冻结。
                            core.AddScriptToExecuteOnDocumentCreatedAsync(
                                "window.__HJ_DESKTOP_HOST__ = true;"
                                "(function(){"
                                "var o=window.addEventListener.bind(window);"
                                "window.addEventListener=function(t,l,p){"
                                "if(t==='blur')return;"
                                "return o(t,l,p);"
                                "};"
                                "})();"
                            )
                        core.Navigate(target_url)
                        ok_box[0] = True
                except Exception as exc:
                    err_box[0] = exc
                    core_ready[0] = True
                finally:
                    done.set()

            done.clear()
            try:
                if form.InvokeRequired:
                    form.Invoke(Action(_check_and_nav))
                else:
                    _check_and_nav()
            except Exception as exc:
                err_box[0] = exc
                break

            done.wait(timeout=2.0)
            if core_ready[0]:
                break
            time.sleep(0.05)

        if err_box[0] is not None:
            self.logger.error("CoreWebView2.Navigate 失败：%s", err_box[0])
            return False
        return ok_box[0]

    def _dispatch_js_async(self, script: str) -> None:
        """非阻塞异步执行 JS（由 WinForms STA UI 线程投递给 WebView2，绝不死锁）。"""
        if self._shutdown_once.is_set() or not self._page_loaded.is_set():
            return
        wv = self._webview_ctrl
        action_cls = self._clr_action
        if wv is not None and action_cls is not None:
            try:
                if not wv.IsDisposed and wv.IsHandleCreated:
                    wv.BeginInvoke(action_cls(lambda: wv.ExecuteScriptAsync(script)))
                    return
            except Exception as exc:
                self.logger.debug("BeginInvoke ExecuteScriptAsync 失败，回退 evaluate_js：%s", exc)
        if self.window is not None:
            try:
                self.window.evaluate_js(script)
            except Exception as exc:
                self.logger.debug("evaluate_js 失败：%s", exc)

    def _on_key_event(self, item: KeyEventItem) -> None:
        # 桌面观景模式：Tab 进/退；观景模式下按 Esc 立即退出并可靠恢复鼠标
        if item.code == "Tab" and self.mouse_look is not None:
            if item.down and not item.repeat:
                self.mouse_look.toggle()
            return
        if item.code == "Escape" and item.down and self.mouse_look is not None and self.mouse_look.active:
            self.mouse_look.exit("escape")
            return
        js = make_key_dispatch_js(item)
        self._dispatch_js_async(js)

    def _on_mouse_look_move(self, dx: float, dy: float) -> None:
        js = f"window.HJ && typeof HJ.externalMouseMove==='function' && HJ.externalMouseMove({dx:.1f},{dy:.1f});"
        self._dispatch_js_async(js)

    def _on_mouse_look_wheel(self, delta: float) -> None:
        js = f"window.HJ && typeof HJ.externalWheel==='function' && HJ.externalWheel({delta:.1f});"
        self._dispatch_js_async(js)

    def _on_mouse_look_state(self, active: bool) -> None:
        js = f"window.HJ && typeof HJ.setDesktopLook==='function' && HJ.setDesktopLook({'true' if active else 'false'});"
        self._dispatch_js_async(js)

    def _on_mod_break(self) -> None:
        if self.mouse_look is not None and self.mouse_look.active:
            self.mouse_look.exit("system_hotkey")

    def _log_page_state(self) -> None:
        if self.window is None or self._shutdown_once.is_set():
            return
        try:
            raw = self.window.evaluate_js(
                "JSON.stringify(window.HJ && HJ.app ? HJ.app.getState() : null)"
            )
            if raw:
                self.logger.info("页面运行态自检：%s", raw)
        except Exception as exc:
            self.logger.debug("读取页面运行态失败：%s", exc)

    def _watch_stop_signal(self) -> None:
        if not self.guard:
            return
        while not self._shutdown_once.is_set():
            if self.guard.wait_stop_signal(250):
                self.logger.info("收到 --stop 优雅退出信号")
                self.shutdown("stop_signal")
                return

    def _after_start(self) -> None:
        """在 pywebview 后台工作线程执行：嵌入 WorkerW、装键盘钩子、监听停止信号。"""
        try:
            # 等待 native form 就绪
            for _ in range(50):
                self.hwnd = self._get_native_hwnd()
                if self.hwnd:
                    break
                time.sleep(0.05)

            if not self.hwnd:
                self.logger.error("未能获取宿主窗口 HWND，即将退出")
                self.shutdown("no_hwnd")
                return

            self.logger.info(
                "宿主窗口已创建：hwnd=0x%X, mode=%s",
                self.hwnd,
                "desktop" if self.desktop_mode else "windowed",
            )
            self._setup_winforms_properties()

            # 直接用 CoreWebView2.Navigate 加载带 ?query 的 file:// URL，避开 System.Uri 转义 ? 为 %3F
            if not self._navigate_via_core(self._target_url):
                self.logger.error("导航到 %s 失败，即将退出", self._target_url)
                self.shutdown("navigate_failed")
                return

            if self.desktop_mode:
                self.embed_result = embed_window_into_desktop(self.hwnd, self.logger)
                if not self.embed_result.ok:
                    self.logger.error("桌面嵌入彻底失败：%s", self.embed_result.detail)
                    self.shutdown("embed_failed")
                    return

                # 仅桌面模式（且未指定 --no-hook）启用 WH_KEYBOARD_LL 与 Tab 观景模式 WH_MOUSE_LL 控制器
                if not self.args.no_hook:
                    self.mouse_look = DesktopMouseLookController(
                        on_move=self._on_mouse_look_move,
                        on_wheel=self._on_mouse_look_wheel,
                        on_state_change=self._on_mouse_look_state,
                        host_hwnd=self.hwnd,
                        target_workerw=self.embed_result.target_hwnd,
                        logger=self.logger,
                    )
                    self.hook = DesktopKeyboardHook(
                        on_key=self._on_key_event,
                        host_hwnd=self.hwnd,
                        target_workerw=self.embed_result.target_hwnd,
                        logger=self.logger,
                        on_mod_break=self._on_mod_break,
                    )
                    if not self.hook.start():
                        self.logger.warning("低级键盘钩子启动失败：壁纸将继续显示，但桌面键盘控制不可用")
                else:
                    self.logger.info("已指定 --no-hook，跳过安装 WH_KEYBOARD_LL 钩子")

                if self.guard:
                    self.guard.write_state(
                        {
                            "mode": "desktop",
                            "hwnd": self.hwnd,
                            "model": self.embed_result.model,
                            "fallback": self.embed_result.fallback,
                            "target_workerw": self.embed_result.target_hwnd,
                            "hook_active": bool(self.hook and self.hook.active),
                            "rect": list(self.embed_result.rect),
                        }
                    )

                # 启动停止信号监听线程（立即响应 --stop）
                threading.Thread(
                    target=self._watch_stop_signal,
                    name="HJStopWatcher",
                    daemon=True,
                ).start()

                # 等待首页导航完成并记录页面状态自检摘要
                if self._page_loaded.wait(timeout=8.0):
                    time.sleep(0.4)
                    self._log_page_state()
            else:
                self.logger.info("窗口调试模式（--windowed）：原生窗口直接接收键盘，不装全局钩子")
                if self._page_loaded.wait(timeout=8.0):
                    time.sleep(0.4)
                    self._log_page_state()
        except Exception:
            self.logger.exception("宿主初始化阶段发生未捕获异常")
            self.shutdown("init_exception")

    def shutdown(self, reason: str = "normal") -> None:
        if self._shutdown_once.is_set():
            return
        self._shutdown_once.set()
        self.logger.info("开始优雅退出（reason=%s）...", reason)

        if self.mouse_look is not None:
            try:
                self.mouse_look.exit("shutdown")
            except Exception as exc:
                self.logger.warning("退出观景模式异常：%s", exc)
            self.mouse_look = None

        if self.hook is not None:
            try:
                self.hook.stop()
            except Exception as exc:
                self.logger.warning("停止键盘钩子异常：%s", exc)
            self.hook = None

        try:
            self.music_server.stop()
        except Exception as exc:
            self.logger.warning("停止本地音乐服务异常：%s", exc)

        if self.desktop_mode and self.hwnd:
            detach_and_refresh_desktop(self.hwnd, self.embed_result, self.logger)

        # 若由 window_closed / main_exit 触发，WinForms 自身已在关闭流程中，不能重入 Close()
        if reason in ("window_closed", "main_exit"):
            return

        if self.window is not None:
            try:
                self.window.destroy()
            except Exception as exc:
                self.logger.debug("destroy() 异常：%s", exc)

    def run(self) -> int:
        if not INDEX_HTML.exists():
            self.logger.error("未找到前端入口文件：%s", INDEX_HTML)
            return 2

        dpi_mode = enable_dpi_awareness(self.logger)
        mon_x, mon_y, mon_w, mon_h = get_primary_monitor_rect()
        self.logger.info(
            "=== 《幻境行记》桌面宿主启动 === pid=%d, mode=%s, dpi=%s, primary=(%d,%d,%dx%d)",
            os.getpid(),
            "desktop" if self.desktop_mode else "windowed",
            dpi_mode,
            mon_x,
            mon_y,
            mon_w,
            mon_h,
        )

        # 仅桌面模式启用单实例锁，--windowed 允许独立调试
        if self.desktop_mode:
            self.guard = SingleInstanceGuard(PID_FILE)
            if not self.guard.acquire():
                existing = read_pid_state(PID_FILE)
                self.logger.info("检测到已有桌面宿主实例正在运行（%s），本次启动自动退出", existing)
                return 0
            self.guard.write_state({"mode": "desktop", "status": "starting"})

        self.music_server.start()

        # 配置 WebView2 启动参数（保留已有环境变量）：
        # - autoplay-policy：允许桌面模式通过键盘钩子启用环境音与拍照快门音；
        # - 禁用后台/遮挡节流：避免桌面图标层 SHELLDLL_DefView 覆盖在上方时被 Chromium 误判遮挡停帧。
        desired_flags = [
            "--autoplay-policy=no-user-gesture-required",
            "--disable-background-timer-throttling",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-features=CalculateNativeWinOcclusion",
        ]
        cur_args = os.environ.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "")
        for flag in desired_flags:
            if flag not in cur_args:
                cur_args = f"{cur_args} {flag}".strip()
        os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = cur_args

        import webview

        webview.settings["ALLOW_FILE_URLS"] = True
        webview.settings["ALLOW_DOWNLOADS"] = True

        WEBVIEW_DATA_DIR.mkdir(parents=True, exist_ok=True)
        url = build_index_url(self.desktop_mode, self.args.url_query)
        self._target_url = url
        self.logger.info("加载地址：%s", url)
        self.logger.info("WebView2 数据目录：%s", WEBVIEW_DATA_DIR)

        boot_html = "<!doctype html><html><body style='margin:0;background:#0B111E'></body></html>"
        if self.desktop_mode:
            # 初始先置屏外且 hidden=False：既保证 WebView2 Controller IsVisible=True，又避免嵌入前闪框
            self.window = webview.create_window(
                title="幻境行记 · 桌面壁纸",
                html=boot_html,
                width=mon_w,
                height=mon_h,
                x=-32000,
                y=-32000,
                resizable=False,
                frameless=True,
                easy_drag=False,
                shadow=False,
                focus=False,
                hidden=False,
                background_color="#0B111E",
            )
        else:
            self.window = webview.create_window(
                title="幻境行记 · 桌面宿主调试窗口",
                html=boot_html,
                width=self.args.width,
                height=self.args.height,
                resizable=True,
                frameless=False,
                background_color="#0B111E",
            )

        self.window.events.closed += lambda: self.shutdown("window_closed")

        def _handle_sig(signum, _frame):
            self.logger.info("收到系统信号 %s，准备退出", signum)
            self.shutdown(f"signal_{signum}")

        try:
            signal.signal(signal.SIGINT, _handle_sig)
            signal.signal(signal.SIGTERM, _handle_sig)
        except Exception:
            pass

        try:
            webview.start(
                func=self._after_start,
                gui="edgechromium",
                debug=bool(self.args.debug and not self.desktop_mode),
                private_mode=False,
                storage_path=str(WEBVIEW_DATA_DIR),
            )
        finally:
            self.shutdown("main_exit")
            if self.guard:
                self.guard.release()
            self.logger.info("=== 《幻境行记》桌面宿主已完全退出 ===")

        return 0


def parse_args(argv: list[str]) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="《幻境行记》Windows 桌面驻留宿主")
    p.add_argument("--windowed", action="store_true", help="普通窗口调试模式（不嵌入桌面、不装键盘钩子）")
    p.add_argument("--no-hook", action="store_true", help="仅嵌入桌面，不安装低级键盘钩子")
    p.add_argument("--stop", action="store_true", help="优雅关闭正在运行的桌面宿主并恢复原壁纸")
    p.add_argument("--status", action="store_true", help="查看当前桌面宿主运行状态")
    p.add_argument("--debug", action="store_true", help="仅 --windowed 模式有效：允许 WebView2 DevTools")
    p.add_argument("--width", type=int, default=1280, help="--windowed 窗口宽度（默认 1280）")
    p.add_argument("--height", type=int, default=720, help="--windowed 窗口高度（默认 720）")
    p.add_argument("--url-query", default="", help="附加 URL 查询参数（如 nointro=1）")
    p.add_argument("--verbose", action="store_true", help="输出更详细的调试日志")
    return p.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    logger = setup_logging(verbose=args.verbose)

    if args.status:
        state = read_pid_state(PID_FILE)
        if state and is_pid_alive(int(state.get("pid", 0))):
            print(json.dumps({"running": True, **state}, ensure_ascii=False, indent=2))
            return 0
        print(json.dumps({"running": False}, ensure_ascii=False))
        return 1

    if args.stop:
        ok, msg = stop_running_host(PID_FILE, logger=logger)
        if sys.stdout is not None:
            print(msg)
        return 0 if ok else 1

    app = DesktopHostApp(args, logger)
    return app.run()


if __name__ == "__main__":
    sys.exit(main())
