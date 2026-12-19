/* 幻境行记 · 本地音乐播放模块（经典脚本，挂 window.HJ.createMusic）
 * 需求依据：任务书.md R17
 * 设计要点：
 *   - 零外网 / 零 CDN / 零新增依赖；单 HTML5 Audio 实例
 *   - 桌面宿主模式：经 window.chrome.webview.postMessage 与 desktop/host.pyw 通信，
 *     唤起 Windows 原生多选文件框，由本机 loopback HTTP 服务（支持 Range/206）供流，
 *     播放列表与偏好持久化在 desktop/music_playlist.json
 *   - 浏览器模式：隐藏 <input type="file"> 选歌，播放列表经 IndexedDB（上限 200 MB）记忆，
 *     偏好存 localStorage；file:// 禁用 IDB 时自动静默降级
 */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});

  var PREFS_KEY = 'hj.wanderer.music.prefs.v1';
  var IDB_NAME = 'hj.wanderer.music.db.v1';
  var IDB_STORE = 'playlist';
  var IDB_KEY = 'current';
  var MAX_IDB_BYTES = 200 * 1024 * 1024;

  var LOOP_MODES = ['list', 'single', 'shuffle'];
  var LOOP_LABELS = { list: '列表循环', single: '单曲循环', shuffle: '随机播放' };

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function stripExt(name) {
    var s = String(name || '未命名曲目');
    // 只取文件名部分，兼容路径分隔符
    var slash = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    if (slash >= 0) s = s.slice(slash + 1);
    var dot = s.lastIndexOf('.');
    return dot > 0 ? s.slice(0, dot) : s;
  }

  function hasHostBridge() {
    try {
      return !!(window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function');
    } catch (e) {
      return false;
    }
  }

  function postHost(obj) {
    if (!hasHostBridge()) return false;
    try {
      window.chrome.webview.postMessage(JSON.stringify(obj));
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadPrefs() {
    var def = { volume: 0.45, loopMode: 'list', index: 0, lastTrackName: '' };
    try {
      var raw = window.localStorage && window.localStorage.getItem(PREFS_KEY);
      if (!raw) return def;
      var o = JSON.parse(raw);
      if (!o || typeof o !== 'object') return def;
      return {
        volume: clamp(typeof o.volume === 'number' ? o.volume : 0.45, 0, 1),
        loopMode: LOOP_MODES.indexOf(o.loopMode) >= 0 ? o.loopMode : 'list',
        index: Math.max(0, o.index | 0),
        lastTrackName: typeof o.lastTrackName === 'string' ? o.lastTrackName : ''
      };
    } catch (e) {
      return def;
    }
  }

  function savePrefsLocal(p) {
    try {
      if (window.localStorage) window.localStorage.setItem(PREFS_KEY, JSON.stringify(p));
    } catch (e) { /* 静默忽略 */ }
  }

  // ---- IndexedDB（浏览器模式持久化，失败静默降级） ----
  function openIDB(cb) {
    try {
      if (!window.indexedDB) return cb(null);
      var req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = function () { cb(req.result); };
      req.onerror = function () { cb(null); };
      req.onblocked = function () { cb(null); };
    } catch (e) {
      cb(null);
    }
  }

  function saveTracksIDB(fileEntries) {
    try {
      var total = 0;
      var payload = [];
      for (var i = 0; i < fileEntries.length; i++) {
        var fe = fileEntries[i];
        var sz = fe.blob && typeof fe.blob.size === 'number' ? fe.blob.size : 0;
        total += sz;
        if (total > MAX_IDB_BYTES) return;
        payload.push({ name: fe.name, type: fe.type || '', blob: fe.blob });
      }
      openIDB(function (db) {
        if (!db) return;
        try {
          var tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put({ tracks: payload, savedAt: Date.now() }, IDB_KEY);
          tx.oncomplete = function () { try { db.close(); } catch (e) {} };
          tx.onerror = function () { try { db.close(); } catch (e) {} };
        } catch (e) {
          try { db.close(); } catch (e2) {}
        }
      });
    } catch (e) { /* 静默忽略 */ }
  }

  function loadTracksIDB(cb) {
    openIDB(function (db) {
      if (!db) return cb(null);
      try {
        var tx = db.transaction(IDB_STORE, 'readonly');
        var req = tx.objectStore(IDB_STORE).get(IDB_KEY);
        req.onsuccess = function () {
          var val = req.result;
          try { db.close(); } catch (e) {}
          cb(val && Array.isArray(val.tracks) ? val.tracks : null);
        };
        req.onerror = function () {
          try { db.close(); } catch (e) {}
          cb(null);
        };
      } catch (e) {
        try { db.close(); } catch (e2) {}
        cb(null);
      }
    });
  }

  HJ.createMusic = function (opts) {
    opts = opts || {};
    var onChange = typeof opts.onChange === 'function' ? opts.onChange : function () {};
    var onToast = typeof opts.onToast === 'function' ? opts.onToast : function () {};

    var prefs = loadPrefs();
    var tracks = []; // { name, url, source: 'blob'|'host', size }
    var blobUrls = [];
    var index = 0;
    var playing = false;
    var weWasPlaying = false;
    var destroyed = false;
    var consecutiveErrors = 0;
    var currentLoadedUrl = '';

    var audioEl = null;
    try {
      audioEl = new Audio();
      audioEl.preload = 'auto';
      audioEl.volume = prefs.volume;
    } catch (e) {
      audioEl = null;
    }

    function notify() {
      if (destroyed) return;
      onChange(getState());
    }

    function persistPrefs(syncHost) {
      var cur = tracks[index];
      prefs.index = index;
      if (cur && cur.name) prefs.lastTrackName = cur.name;
      savePrefsLocal(prefs);
      if (syncHost !== false && hasHostBridge()) {
        postHost({
          type: 'saveMusicPrefs',
          index: index,
          volume: prefs.volume,
          loopMode: prefs.loopMode
        });
      }
    }

    function revokeBlobUrls() {
      for (var i = 0; i < blobUrls.length; i++) {
        try { URL.revokeObjectURL(blobUrls[i]); } catch (e) { /* 忽略 */ }
      }
      blobUrls = [];
    }

    function loadTrackSource(idx, resetTime) {
      if (!audioEl || !tracks.length) return false;
      index = clamp(idx | 0, 0, tracks.length - 1);
      var tr = tracks[index];
      if (!tr || !tr.url) return false;
      if (currentLoadedUrl !== tr.url) {
        audioEl.src = tr.url;
        currentLoadedUrl = tr.url;
      } else if (resetTime) {
        try { audioEl.currentTime = 0; } catch (e) {}
      }
      return true;
    }

    function startPlayback(toastMsg) {
      if (!audioEl || !tracks.length) return;
      var tr = tracks[index];
      if (!loadTrackSource(index, false)) return;
      audioEl.volume = prefs.volume;
      playing = true;
      persistPrefs(true);
      notify();
      try {
        var p = audioEl.play();
        if (p && typeof p.then === 'function') {
          p.then(function () {
            consecutiveErrors = 0;
            playing = true;
            notify();
          }).catch(function () {
            // 浏览器自动播放拦截或中断：回退暂停状态，不报 console error
            if (audioEl.paused) {
              playing = false;
              notify();
            }
          });
        }
      } catch (e) {
        playing = false;
        notify();
      }
      if (toastMsg) onToast(toastMsg, 2200);
      else onToast('正在播放 · ' + tr.name, 2000);
    }

    function pickNextIndex(step, fromEnded) {
      var len = tracks.length;
      if (!len) return 0;
      if (fromEnded && prefs.loopMode === 'single') return index;
      if (prefs.loopMode === 'shuffle' && len > 1) {
        var next = index;
        for (var tries = 0; tries < 6 && next === index; tries++) {
          next = (Math.random() * len) | 0;
        }
        return next;
      }
      return (index + step + len) % len;
    }

    function onEnded() {
      if (destroyed || !tracks.length) return;
      consecutiveErrors = 0;
      if (prefs.loopMode === 'single') {
        try { audioEl.currentTime = 0; } catch (e) {}
        startPlayback('单曲循环 · ' + tracks[index].name);
        return;
      }
      index = pickNextIndex(1, true);
      startPlayback('正在播放 · ' + tracks[index].name);
    }

    function onPlayEvt() {
      if (destroyed) return;
      if (!playing) { playing = true; notify(); }
    }

    function onPauseEvt() {
      if (destroyed) return;
      if (playing && audioEl && audioEl.paused) { playing = false; notify(); }
    }

    function onErrorEvt() {
      if (destroyed || !tracks.length || !currentLoadedUrl) return;
      consecutiveErrors++;
      if (consecutiveErrors < tracks.length) {
        onToast('无法播放当前音频，已跳过', 2200);
        index = (index + 1) % tracks.length;
        startPlayback('切歌 · ' + tracks[index].name + ' (' + (index + 1) + '/' + tracks.length + ')');
      } else {
        playing = false;
        onToast('当前播放列表的音频无法播放，请按 O 重新选择', 2600);
        notify();
      }
    }

    if (audioEl) {
      audioEl.addEventListener('ended', onEnded);
      audioEl.addEventListener('play', onPlayEvt);
      audioEl.addEventListener('pause', onPauseEvt);
      audioEl.addEventListener('error', onErrorEvt);
    }

    // ---- 绑定隐藏 <input type="file"> ----
    var fileInput = typeof document !== 'undefined' ? document.getElementById('musicFileInput') : null;
    function onFileChange() {
      if (!fileInput) return;
      var files = fileInput.files;
      if (files && files.length > 0) {
        api.loadFiles(files, true);
      }
      fileInput.value = '';
      try { fileInput.blur(); } catch (e) {}
    }
    if (fileInput) {
      fileInput.addEventListener('change', onFileChange);
    }

    function getState() {
      var cur = tracks[index];
      return {
        count: tracks.length,
        index: tracks.length ? index : 0,
        playing: playing,
        trackName: cur ? cur.name : '',
        volume: Math.round(prefs.volume * 100) / 100,
        loopMode: prefs.loopMode,
        loopLabel: LOOP_LABELS[prefs.loopMode] || '列表循环',
        lastTrackName: prefs.lastTrackName || '',
        hasHostBridge: hasHostBridge()
      };
    }

    var api = {
      pickFiles: function () {
        if (destroyed) return;
        if (hasHostBridge()) {
          postHost({ type: 'pickMusic' });
          onToast('正在打开本地音乐选择窗口…', 1800);
          return;
        }
        if (fileInput) {
          try { fileInput.click(); } catch (e) {
            onToast('当前环境无法打开文件选择框', 2200);
          }
        } else {
          onToast('未找到音乐文件选择控件', 2200);
        }
      },

      togglePlay: function () {
        if (destroyed) return;
        if (!tracks.length) {
          if (prefs.lastTrackName && !hasHostBridge()) {
            onToast('上次播放《' + prefs.lastTrackName + '》，请选择本地音乐', 2400);
          }
          api.pickFiles();
          return;
        }
        if (!audioEl) return;
        if (playing && !audioEl.paused) {
          try { audioEl.pause(); } catch (e) {}
          playing = false;
          notify();
          onToast('音乐已暂停 · ' + tracks[index].name, 1800);
        } else {
          startPlayback('正在播放 · ' + tracks[index].name);
        }
      },

      prev: function () {
        if (destroyed) return;
        if (!tracks.length) {
          onToast('尚未选择本地音乐，按 O 选择音乐', 2000);
          return;
        }
        index = pickNextIndex(-1, false);
        startPlayback('切歌 · ' + tracks[index].name + ' (' + (index + 1) + '/' + tracks.length + ')');
      },

      next: function (fromEnded) {
        if (destroyed) return;
        if (!tracks.length) {
          onToast('尚未选择本地音乐，按 O 选择音乐', 2000);
          return;
        }
        index = pickNextIndex(1, !!fromEnded);
        var msg = fromEnded
          ? ('正在播放 · ' + tracks[index].name)
          : ('切歌 · ' + tracks[index].name + ' (' + (index + 1) + '/' + tracks.length + ')');
        startPlayback(msg);
      },

      cycleLoop: function () {
        if (destroyed) return;
        var pos = LOOP_MODES.indexOf(prefs.loopMode);
        prefs.loopMode = LOOP_MODES[(pos + 1) % LOOP_MODES.length];
        persistPrefs(true);
        notify();
        onToast('循环模式 · ' + (LOOP_LABELS[prefs.loopMode] || prefs.loopMode), 1800);
      },

      adjustVolume: function (delta) {
        api.setVolume(prefs.volume + (+delta || 0));
      },

      setVolume: function (v) {
        if (destroyed) return;
        var next = Math.round(clamp(+v || 0, 0, 1) * 100) / 100;
        prefs.volume = next;
        if (audioEl) audioEl.volume = next;
        persistPrefs(true);
        notify();
        onToast('音乐音量 · ' + Math.round(next * 100) + '%', 1500);
      },

      playIndex: function (idx) {
        if (destroyed || !tracks.length) return;
        var n = clamp(idx | 0, 0, tracks.length - 1);
        index = n;
        startPlayback('正在播放 · ' + tracks[index].name);
      },

      loadFiles: function (fileList, autoplay, skipSaveIDB) {
        if (destroyed || !fileList || !fileList.length) return;
        var list = [];
        var idbEntries = [];
        var oldUrls = blobUrls.slice();
        blobUrls = [];

        for (var i = 0; i < fileList.length; i++) {
          var f = fileList[i];
          if (!f) continue;
          var objUrl = '';
          try { objUrl = URL.createObjectURL(f); } catch (e) { continue; }
          blobUrls.push(objUrl);
          var cleanName = stripExt(f.name);
          list.push({ name: cleanName, url: objUrl, source: 'blob', size: f.size || 0 });
          idbEntries.push({ name: f.name || cleanName, type: f.type || '', blob: f });
        }

        if (!list.length) {
          blobUrls = oldUrls;
          return;
        }

        if (audioEl) {
          try { audioEl.pause(); } catch (e) {}
        }
        currentLoadedUrl = '';
        consecutiveErrors = 0;
        tracks = list;
        index = 0;
        playing = false;

        // 旧 URL 延后释放避免中断解码
        setTimeout(function () {
          for (var j = 0; j < oldUrls.length; j++) {
            try { URL.revokeObjectURL(oldUrls[j]); } catch (e) {}
          }
        }, 200);

        if (!skipSaveIDB) saveTracksIDB(idbEntries);

        var shouldPlay = autoplay !== false;
        if (shouldPlay) {
          startPlayback('已载入 ' + tracks.length + ' 首音乐 · 正在播放 ' + tracks[0].name);
        } else {
          loadTrackSource(index, true);
          persistPrefs(false);
          notify();
        }
      },

      /** 由 desktop/host.pyw 回调：载入原生对话框选出的本地音乐列表或恢复上次列表 */
      onHostTracks: function (list, autoplay, hostPrefs) {
        if (destroyed || !Array.isArray(list) || !list.length) return;
        if (hostPrefs && typeof hostPrefs === 'object') {
          if (typeof hostPrefs.volume === 'number') {
            prefs.volume = Math.round(clamp(hostPrefs.volume, 0, 1) * 100) / 100;
            if (audioEl) audioEl.volume = prefs.volume;
          }
          if (LOOP_MODES.indexOf(hostPrefs.loopMode) >= 0) {
            prefs.loopMode = hostPrefs.loopMode;
          }
        }
        if (audioEl) {
          try { audioEl.pause(); } catch (e) {}
        }
        revokeBlobUrls();
        currentLoadedUrl = '';
        consecutiveErrors = 0;

        var parsed = [];
        for (var i = 0; i < list.length; i++) {
          var item = list[i];
          if (!item || !item.url) continue;
          parsed.push({ name: stripExt(item.name || item.url), url: String(item.url), source: 'host', size: 0 });
        }
        if (!parsed.length) return;

        tracks = parsed;
        if (hostPrefs && typeof hostPrefs.index === 'number') {
          index = clamp(hostPrefs.index | 0, 0, tracks.length - 1);
        } else {
          index = 0;
        }
        playing = false;

        if (autoplay) {
          startPlayback('已载入 ' + tracks.length + ' 首音乐 · 正在播放 ' + tracks[index].name);
        } else {
          loadTrackSource(index, true);
          savePrefsLocal({
            volume: prefs.volume,
            loopMode: prefs.loopMode,
            index: index,
            lastTrackName: tracks[index].name
          });
          notify();
        }
      },

      onHostPickCancelled: function () {
        if (destroyed) return;
        onToast('已取消选择音乐', 1600);
      },

      requestHostRestore: function () {
        if (destroyed || !hasHostBridge()) return;
        postHost({ type: 'requestMusicRestore' });
      },

      setWEPaused: function (paused) {
        if (destroyed || !audioEl) return;
        if (paused) {
          weWasPlaying = playing && !audioEl.paused;
          if (weWasPlaying) {
            try { audioEl.pause(); } catch (e) {}
            playing = false;
            notify();
          }
        } else if (weWasPlaying && tracks.length) {
          weWasPlaying = false;
          startPlayback();
        }
      },

      getState: getState,

      destroy: function () {
        destroyed = true;
        if (fileInput) {
          try { fileInput.removeEventListener('change', onFileChange); } catch (e) {}
        }
        if (audioEl) {
          try {
            audioEl.pause();
            audioEl.removeEventListener('ended', onEnded);
            audioEl.removeEventListener('play', onPlayEvt);
            audioEl.removeEventListener('pause', onPauseEvt);
            audioEl.removeEventListener('error', onErrorEvt);
            audioEl.src = '';
          } catch (e) {}
          audioEl = null;
        }
        revokeBlobUrls();
      }
    };

    // ---- 浏览器模式自动从 IndexedDB 恢复上次歌单（绝不自动出声） ----
    if (!hasHostBridge()) {
      loadTracksIDB(function (saved) {
        if (destroyed || tracks.length > 0 || !saved || !saved.length) return;
        var restoreIdx = clamp(prefs.index | 0, 0, saved.length - 1);
        var list = [];
        for (var i = 0; i < saved.length; i++) {
          var item = saved[i];
          if (!item || !item.blob) continue;
          var objUrl = '';
          try { objUrl = URL.createObjectURL(item.blob); } catch (e) { continue; }
          blobUrls.push(objUrl);
          list.push({ name: stripExt(item.name), url: objUrl, source: 'blob', size: item.blob.size || 0 });
        }
        if (!list.length) return;
        tracks = list;
        index = clamp(restoreIdx, 0, tracks.length - 1);
        loadTrackSource(index, true);
        notify();
      });
    }

    return api;
  };
})();
