"""《幻境行记》桌面宿主本地音乐模块（R17）。

职责：
1. LocalMusicServer：绑定 127.0.0.1 随机空闲端口的轻量 HTTP 服务，
   仅按整数索引提供已选本地音频流（杜绝路径穿越），完整支持 HTTP Range / 206。
2. 播放列表与偏好持久化：保存在 desktop/music_playlist.json（不污染前端或系统目录）。
3. pick_music_files_dialog：通过 Windows 原生多选文件对话框（GetOpenFileNameW）选歌，
   若遇到非取消的意外异常自动回退到 tkinter.filedialog。
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Optional

PLAYLIST_FILE = Path(__file__).resolve().parent / "music_playlist.json"

AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus", ".wma"}
LOOP_MODES = ("list", "single", "shuffle")

MIME_MAP = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".opus": "audio/ogg",
    ".wma": "audio/x-ms-wma",
}

_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
_TRACK_PATH_RE = re.compile(r"^/track/(\d+)$")


def _clamp_vol(val: float) -> float:
    return round(max(0.0, min(1.0, float(val))), 2)


class LocalMusicServer:
    """仅监听 127.0.0.1 随机端口的本地音频流服务（线程安全）。"""

    def __init__(
        self,
        playlist_file: Optional[Path] = None,
        logger: Optional[logging.Logger] = None,
    ):
        self._playlist_file = Path(playlist_file) if playlist_file else PLAYLIST_FILE
        self._logger = logger
        self._lock = threading.Lock()
        self._files: list[Path] = []
        self._index: int = 0
        self._volume: float = 0.45
        self._loop_mode: str = "list"
        self._last_dir: str = ""

        self._server: Optional[ThreadingHTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self._port: int = 0

    @property
    def port(self) -> int:
        return self._port

    @property
    def last_dir(self) -> str:
        with self._lock:
            return self._last_dir

    def has_tracks(self) -> bool:
        with self._lock:
            return len(self._files) > 0

    def _get_track_path(self, idx: int) -> Optional[Path]:
        with self._lock:
            if 0 <= idx < len(self._files):
                return self._files[idx]
            return None

    def _make_handler(self):
        parent = self

        class _MusicHTTPHandler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format, *args):  # noqa: A002
                # 静音高频 Range 请求日志
                return

            def _send_cors(self) -> None:
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Headers", "Range")
                self.send_header("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges")
                self.send_header("Cache-Control", "no-store")

            def do_OPTIONS(self):  # noqa: N802
                self.send_response(204)
                self._send_cors()
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_HEAD(self):  # noqa: N802
                self._serve(head_only=True)

            def do_GET(self):  # noqa: N802
                self._serve(head_only=False)

            def _serve(self, head_only: bool) -> None:
                m = _TRACK_PATH_RE.match(self.path.split("?", 1)[0])
                if not m:
                    self.send_response(404)
                    self._send_cors()
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return

                idx = int(m.group(1))
                fp = parent._get_track_path(idx)
                if fp is None or not fp.is_file():
                    self.send_response(404)
                    self._send_cors()
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return

                try:
                    total = fp.stat().st_size
                except OSError:
                    self.send_response(404)
                    self._send_cors()
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return

                mime = MIME_MAP.get(fp.suffix.lower(), "application/octet-stream")
                range_hdr = (self.headers.get("Range") or "").strip()
                start, end = 0, total - 1
                is_partial = False

                if range_hdr and total > 0:
                    rm = _RANGE_RE.match(range_hdr)
                    if rm:
                        s_str, e_str = rm.group(1), rm.group(2)
                        if s_str == "" and e_str != "":
                            suffix_len = int(e_str)
                            start = max(0, total - suffix_len)
                            end = total - 1
                        else:
                            start = int(s_str) if s_str != "" else 0
                            end = int(e_str) if e_str != "" else total - 1
                        if start >= total or end < start:
                            self.send_response(416)
                            self._send_cors()
                            self.send_header("Content-Range", f"bytes */{total}")
                            self.send_header("Content-Length", "0")
                            self.end_headers()
                            return
                        end = min(end, total - 1)
                        is_partial = True

                length = (end - start + 1) if total > 0 else 0
                self.send_response(206 if is_partial else 200)
                self._send_cors()
                self.send_header("Content-Type", mime)
                self.send_header("Accept-Ranges", "bytes")
                if is_partial:
                    self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
                self.send_header("Content-Length", str(length))
                self.end_headers()

                if head_only or length <= 0:
                    return

                try:
                    with fp.open("rb") as f:
                        f.seek(start)
                        remaining = length
                        while remaining > 0:
                            chunk = f.read(min(65536, remaining))
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                            remaining -= len(chunk)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                    return

        return _MusicHTTPHandler

    def start(self) -> int:
        if self._server is not None:
            return self._port
        self.load_saved()
        server = ThreadingHTTPServer(("127.0.0.1", 0), self._make_handler())
        server.daemon_threads = True
        self._server = server
        self._port = int(server.server_address[1])
        self._thread = threading.Thread(
            target=server.serve_forever,
            name="HJLocalMusicServer",
            daemon=True,
        )
        self._thread.start()
        if self._logger:
            self._logger.info(
                "本地音乐服务已启动：http://127.0.0.1:%d/ （已恢复 %d 首）",
                self._port,
                len(self._files),
            )
        return self._port

    def stop(self) -> None:
        srv = self._server
        self._server = None
        if srv is not None:
            try:
                srv.shutdown()
            except Exception:
                pass
            try:
                srv.server_close()
            except Exception:
                pass
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)
        self._thread = None
        self._port = 0

    def load_saved(self) -> None:
        if not self._playlist_file.exists():
            return
        try:
            data = json.loads(self._playlist_file.read_text(encoding="utf-8"))
        except Exception as exc:
            if self._logger:
                self._logger.warning("读取 music_playlist.json 失败：%s", exc)
            return
        if not isinstance(data, dict):
            return

        valid_files: list[Path] = []
        raw_files = data.get("files")
        if isinstance(raw_files, list):
            for p_str in raw_files:
                if not isinstance(p_str, str):
                    continue
                p = Path(p_str)
                if p.is_file() and p.suffix.lower() in AUDIO_EXTS:
                    valid_files.append(p.resolve())

        with self._lock:
            self._files = valid_files
            if isinstance(data.get("volume"), (int, float)):
                self._volume = _clamp_vol(data["volume"])
            lm = data.get("loopMode")
            if lm in LOOP_MODES:
                self._loop_mode = lm
            idx = data.get("index", 0)
            if isinstance(idx, int) and valid_files:
                self._index = max(0, min(idx, len(valid_files) - 1))
            else:
                self._index = 0
            ld = data.get("lastDir")
            if isinstance(ld, str) and ld:
                self._last_dir = ld

    def _save_locked(self) -> None:
        payload = {
            "files": [str(p) for p in self._files],
            "index": self._index,
            "volume": self._volume,
            "loopMode": self._loop_mode,
            "lastDir": self._last_dir,
        }
        try:
            self._playlist_file.parent.mkdir(parents=True, exist_ok=True)
            self._playlist_file.write_text(
                json.dumps(payload, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
        except Exception as exc:
            if self._logger:
                self._logger.warning("写入 music_playlist.json 失败：%s", exc)

    def set_files(self, paths: list[str]) -> list[dict]:
        valid: list[Path] = []
        for p_str in paths:
            try:
                p = Path(p_str).resolve()
                if p.is_file() and p.suffix.lower() in AUDIO_EXTS:
                    valid.append(p)
            except OSError:
                continue

        with self._lock:
            if not valid:
                return []
            self._files = valid
            self._index = 0
            self._last_dir = str(valid[0].parent)
            self._save_locked()
        return self.get_tracks_payload()["tracks"]

    def save_prefs(
        self,
        index: Optional[int] = None,
        volume: Optional[float] = None,
        loop_mode: Optional[str] = None,
    ) -> None:
        with self._lock:
            if isinstance(index, int):
                if self._files:
                    self._index = max(0, min(index, len(self._files) - 1))
                else:
                    self._index = 0
            if isinstance(volume, (int, float)):
                self._volume = _clamp_vol(volume)
            if isinstance(loop_mode, str) and loop_mode in LOOP_MODES:
                self._loop_mode = loop_mode
            self._save_locked()

    def get_tracks_payload(self) -> dict:
        with self._lock:
            base = f"http://127.0.0.1:{self._port}" if self._port else ""
            tracks = [
                {
                    "name": p.stem,
                    "url": f"{base}/track/{i}",
                    "ext": p.suffix.lower(),
                }
                for i, p in enumerate(self._files)
            ]
            prefs = {
                "index": self._index,
                "volume": self._volume,
                "loopMode": self._loop_mode,
            }
        return {"tracks": tracks, "prefs": prefs}


def _parse_open_filename_result(raw: str) -> list[str]:
    """解析 GetOpenFileNameW 返回值：单选为完整路径，多选为 dir\\0file1\\0file2。"""
    if not raw:
        return []
    parts = [p for p in raw.split("\x00") if p]
    if not parts:
        return []
    if len(parts) == 1:
        return [parts[0]]
    folder = parts[0]
    return [os.path.join(folder, name) for name in parts[1:]]


def pick_music_files_dialog(
    initial_dir: Optional[str] = None,
    logger: Optional[logging.Logger] = None,
) -> list[str]:
    """在独立线程唤起 Windows 原生多选音频对话框（兼容中文路径）。"""
    init_dir = initial_dir if (initial_dir and Path(initial_dir).is_dir()) else ""
    if not init_dir:
        music_dir = Path.home() / "Music"
        init_dir = str(music_dir) if music_dir.is_dir() else str(Path.home())

    com_inited = False
    try:
        try:
            import pythoncom  # type: ignore

            pythoncom.CoInitialize()
            com_inited = True
        except Exception:
            pass

        import pywintypes  # type: ignore
        import win32con
        import win32gui

        filt = (
            "音频文件 (*.mp3;*.wav;*.flac;*.ogg;*.m4a;*.aac;*.opus;*.wma)\0"
            "*.mp3;*.wav;*.flac;*.ogg;*.m4a;*.aac;*.opus;*.wma\0"
            "所有文件 (*.*)\0*.*\0"
        )
        flags = (
            win32con.OFN_EXPLORER
            | win32con.OFN_ALLOWMULTISELECT
            | win32con.OFN_FILEMUSTEXIST
            | win32con.OFN_PATHMUSTEXIST
            | win32con.OFN_NOCHANGEDIR
        )
        try:
            fname, _custom_filter, _flags = win32gui.GetOpenFileNameW(
                hwndOwner=0,
                InitialDir=init_dir,
                Flags=flags,
                Filter=filt,
                Title="幻境行记 · 选择本地音乐（可多选）",
                MaxFile=65535,
            )
            return _parse_open_filename_result(fname)
        except pywintypes.error as exc:
            # winerror == 0 表示用户点击取消或关闭对话框
            if getattr(exc, "winerror", None) == 0:
                return []
            if logger:
                logger.warning("GetOpenFileNameW 异常，回退 tkinter 对话框：%s", exc)
    except Exception as exc:
        if logger:
            logger.warning("原生选歌对话框不可用，回退 tkinter：%s", exc)
    finally:
        if com_inited:
            try:
                import pythoncom  # type: ignore

                pythoncom.CoUninitialize()
            except Exception:
                pass

    # 回退方案：tkinter.filedialog
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        try:
            root.attributes("-topmost", True)
        except Exception:
            pass
        selected = filedialog.askopenfilenames(
            parent=root,
            title="幻境行记 · 选择本地音乐（可多选）",
            initialdir=init_dir,
            filetypes=[
                ("音频文件", "*.mp3 *.wav *.flac *.ogg *.m4a *.aac *.opus *.wma"),
                ("所有文件", "*.*"),
            ],
        )
        root.destroy()
        return [str(p) for p in selected if p]
    except Exception as exc:
        if logger:
            logger.error("tkinter 选歌对话框也失败：%s", exc)
        return []
