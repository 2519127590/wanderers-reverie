/* 幻境行记 · HUD / 标题卡 / 明信片 / 帮助 / Toast / 开场 / 按键脉冲（纯 DOM，不碰 Canvas）
 * 用法：var hud = HJ.createHUD({ scenes, isDesktop, onTeleport(index), onCloseHelp(), onAction(action) })
 */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});

  var KEY_ROWS = [
    [['W', 'A', 'S', 'D'], '第一人称走动（推边 0.5s 切景）'],
    [['Tab', '/', 'V'], '桌面观景 / 浏览器鼠标自由视角'],
    [['滚轮', '/', 'B'], '广角视野缩放 / 走路抖动开关'],
    [['Q', '/', 'E', '1', '–', '6'], '环形切景 / 直达对应场景'],
    [['R', '/', 'T'], '切天气 / 时段（Shift 反向）'],
    [['O', '/', 'N'], '选本地音乐 / 播放暂停'],
    [['[', '/', ']', 'L', '-', '='], '切歌 · 循环 · 音量 ±10%'],
    [['M', '/', 'P', 'Space'], '轻环境音 / 拍照 / 自动巡游'],
    [['H', '/', 'Esc'], '开关漫游指南 / 退出弹层或视角']
  ];

  var KEY_ALIAS = {
    ArrowUp: 'KeyW', ArrowDown: 'KeyS', ArrowLeft: 'KeyA', ArrowRight: 'KeyD'
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  /** 重新触发 CSS 动画 */
  function replay(el, cls) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  }

  HJ.createHUD = function (opts) {
    opts = opts || {};
    var scenes = opts.scenes || HJ.SCENES;
    var el = {
      hud: $('hud'), sceneBox: $('hud') ? $('hud').querySelector('.hud-scene') : null,
      name: $('hudName'), en: $('hudEn'), poem: $('hudPoem'),
      status: $('hudStatus'), keys: $('hudKeys'), guide: $('hudGuide'),
      hcLeft: $('hcLeft'), hcRight: $('hcRight'), hcSpot: $('hcSpot'), hcPin: $('hcPin'),
      edgeLeft: $('edgeLeft'), edgeLeftFill: $('edgeLeftFill'), edgeLeftName: $('edgeLeftName'),
      edgeRight: $('edgeRight'), edgeRightFill: $('edgeRightFill'), edgeRightName: $('edgeRightName'),
      tc: $('titlecard'), tcName: $('tcName'), tcEn: $('tcEn'), tcPoem: $('tcPoem'),
      complete: $('complete'),
      pc: $('postcard'), pcSpot: $('pcSpot'), pcStamp: $('pcStamp'), pcName: $('pcName'),
      pcEn: $('pcEn'), pcPoem: $('pcPoem'), pcCount: $('pcCount'),
      toast: $('toast'), help: $('help'), helpKeys: $('helpKeys'), helpScenes: $('helpScenes'),
      helpClose: $('helpClose'), helpBadge: $('helpModeBadge'), helpSub: $('helpSub'),
      helpNow: $('helpNow'), helpProg: $('helpProgress'), helpSceneHint: $('helpSceneHint'),
      helpMusic: $('helpMusic'),
      helpFoot: $('helpFoot'), intro: $('intro'), flash: $('flash'),
      lookBadge: $('lookBadge'), hkLook: $('hkLook')
    };

    var idle = 0;
    var IDLE_HIDE = 4;        // R7：正常漫游 4s 淡出
    var FIRST_GUIDE_HIDE = 8; // R16：开场后保留至首次操作，最多 8s 淡出
    var hasInteracted = false;
    var helpOpen = false;
    var timers = {};
    var introState = 'none';
    var mode = opts.isDesktop ? 'desktop' : 'browser';
    var prevSt = null;
    var lastCompassKey = '';
    var lastEdgeDir = 0;
    var lastEdgePct = -1;
    var moveHeld = { left: false, right: false, fwd: false, back: false };

    // 预索引底部按键 DOM，避免热路径 querySelector
    var kbdMap = {};
    var kbdList = el.keys ? el.keys.querySelectorAll('kbd[data-key]') : [];
    for (var i = 0; i < kbdList.length; i++) {
      kbdMap[kbdList[i].getAttribute('data-key')] = kbdList[i];
    }
    var hkMove = el.keys ? el.keys.querySelector('.hk[data-action="move"]') : null;
    var hkScene = el.keys ? el.keys.querySelector('.hk[data-action="nextScene"]') : null;

    function later(key, ms, fn) {
      clearTimeout(timers[key]);
      timers[key] = setTimeout(fn, ms);
    }

    // ---- 运行模式 UI 文案同步 ----
    function applyModeUI() {
      var isDesk = mode === 'desktop';
      document.body.classList.toggle('desktop-mode', isDesk);
      if (el.hkLook) {
        el.hkLook.innerHTML = isDesk
          ? '<kbd data-key="Tab">Tab</kbd> 观景'
          : '<kbd data-key="KeyV">V</kbd> 视角';
      }
      if (el.guide) {
        el.guide.textContent = isDesk
          ? '按 Tab 移动鼠标转视角 · WASD 漫游 · H 漫游指南 · O 选音乐'
          : (mode === 'we'
            ? '可在 Wallpaper Engine 右侧面板切换场景、天气与时段'
            : '点画/按 V 自由转视角 · WASD 漫游 · B 抖动开关 · H 指南');
      }
      if (el.helpBadge) {
        el.helpBadge.textContent = isDesk
          ? '桌面壁纸模式 · 全键盘'
          : (mode === 'we' ? 'Wallpaper Engine' : '浏览器预览 · 键盘/点击');
      }
      if (el.helpSub) {
        el.helpSub.textContent = isDesk
          ? '直接挂在 Windows 桌面的二次元风景画卷——桌面模式全键盘操控，如需点击 HUD 或六景列表请用浏览器预览。'
          : '一场只属于风景的静谧漫游——桌面壁纸模式用全键盘操作，当前浏览器模式可直接点击 HUD 与下方六景列表。';
      }
      if (el.helpSceneHint) {
        el.helpSceneHint.textContent = isDesk ? '按数字键 1–6 直达' : '点击或按 1–6 传送';
      }
      if (el.helpFoot) {
        el.helpFoot.textContent = isDesk
          ? '2.5D 深度立体视角（大角度略穿帮）· Tab 观景 / Esc 退出 · 拍照存 photos/。'
          : '2.5D 深度立体视角（大角度略穿帮）· 点画/V 转视角 · B 抖动 · 45s 自动巡游。';
      }
    }
    applyModeUI();

    // ---- 帮助面板按键表 ----
    el.helpKeys.innerHTML = KEY_ROWS.map(function (r) {
      var keys = r[0].map(function (k) {
        return (k === '–' || k === '/') ? '<span class="kbd-sep">' + k + '</span>' : '<span class="kbd">' + esc(k) + '</span>';
      }).join('');
      return '<tr><td>' + keys + '</td><td>' + esc(r[1]) + '</td></tr>';
    }).join('');

    function normalizeHelpInfo(arg1, arg2) {
      if (arg1 && typeof arg1 === 'object') return arg1;
      return { sceneIdx: arg1 || 0, collected: Array.isArray(arg2) ? arg2 : [] };
    }

    function shortTrack(name, maxLen) {
      var s = String(name || '');
      return s.length > (maxLen || 10) ? s.slice(0, maxLen || 10) + '…' : s;
    }

    function renderHelpMusic(m) {
      if (!el.helpMusic) return;
      var isDesk = mode === 'desktop';
      var hasTracks = !!(m && m.count > 0);
      var volPct = m ? Math.round((m.volume || 0) * 100) : 45;
      var loopLbl = (m && m.loopLabel) || '列表循环';
      var label;
      if (hasTracks) {
        label = (m.playing ? '♫ 播放中：' : '♫ 已暂停：') +
          '<b>' + esc(shortTrack(m.trackName, 20)) + '</b>' +
          ' <span class="hm-idx">(' + (m.index + 1) + '/' + m.count + ')</span>';
      } else if (m && m.lastTrackName) {
        label = '♫ 上次曲目：' + esc(shortTrack(m.lastTrackName, 16)) + ' · 按 O 重新选择';
      } else {
        label = '♫ 未选本地音乐 · ' + (isDesk ? '按 O 弹出系统选歌框' : '支持多选 MP3 / WAV / FLAC');
      }
      var ctrl = '';
      if (isDesk) {
        ctrl = '<span class="hm-meta">' + esc(loopLbl) + ' · 音量 ' + volPct + '%</span>' +
          '<span class="hm-keys">O 选歌 · N 播/停 · [ ] 切歌 · L 循环 · - / = 音量</span>';
      } else {
        ctrl = '<div class="hm-btns">' +
          '<button type="button" data-action="musicPick">选歌 O</button>' +
          '<button type="button" data-action="musicPrev" title="上一首 [">‹</button>' +
          '<button type="button" data-action="musicToggle">' + (m && m.playing ? '暂停 N' : '播放 N') + '</button>' +
          '<button type="button" data-action="musicNext" title="下一首 ]">›</button>' +
          '<button type="button" data-action="musicLoop" title="循环模式 L">' + esc(loopLbl) + '</button>' +
          '<button type="button" data-action="musicVolDown" title="音量 -10%">−</button>' +
          '<span class="hm-vol">' + volPct + '%</span>' +
          '<button type="button" data-action="musicVolUp" title="音量 +10%">+</button>' +
          '</div>';
      }
      el.helpMusic.innerHTML = '<span class="hm-info">' + label + '</span>' + ctrl;
    }

    function renderHelpScenes(info) {
      var curIndex = info.sceneIdx || 0;
      var collected = info.collected || [];
      if (el.helpNow) {
        var curSc = scenes[curIndex] || scenes[0];
        var wName = info.weather ? (HJ.WEATHER_NAMES[info.weather] || info.weather) : '';
        var tName = info.time ? (HJ.TIME_NAMES[info.time] || info.time) : '';
        var extras = [];
        if (info.touring) extras.push('自动巡游中');
        if (info.sound) extras.push('环境音开');
        if (info.headBob === false) extras.push('抖动关');
        if (info.renderMode === 'canvas2d') extras.push('2D回退');
        if (info.music && info.music.playing) extras.push('♫ ' + shortTrack(info.music.trackName, 8));
        var nowStr = '当前：<b>' + esc(curSc.name) + '</b>' +
          (wName ? ' · ' + esc(wName) : '') +
          (tName ? ' · ' + esc(tName) : '') +
          (extras.length ? ' · ' + esc(extras.join(' / ')) : '');
        el.helpNow.innerHTML = nowStr;
      }
      renderHelpMusic(info.music || null);
      if (el.helpProg) {
        var gems = scenes.map(function (s) {
          return collected.indexOf(s.id) >= 0 ? '◆' : '◇';
        }).join('');
        el.helpProg.innerHTML = '<span class="hs-gems">' + gems + '</span><span>行记 ' + collected.length + '/' + scenes.length + '</span>';
      }
      el.helpScenes.innerHTML = scenes.map(function (s, idx) {
        var got = collected.indexOf(s.id) >= 0;
        var meta = (HJ.WEATHER_NAMES[s.defaultWeather] || '') + ' · ' + (HJ.TIME_NAMES[s.defaultTime] || '');
        var spotTag = got ? ('已收录 · ' + s.spot.name) : '待探索 · 观景点';
        var cls = (idx === curIndex ? 'cur ' : '') + (got ? 'got' : '');
        var tip = mode === 'desktop'
          ? ('按数字键 ' + (idx + 1) + ' 切至 ' + s.name)
          : ('点击传送到 ' + s.name + '（数字键 ' + (idx + 1) + '）');
        return '<li data-i="' + idx + '" class="' + cls.trim() + '" title="' + esc(tip) + '">' +
          '<span class="gem">' + (got ? '◆' : '◇') + '</span>' +
          '<span><span class="nm">' + (idx + 1) + ' · ' + esc(s.name) + '</span><span class="en">' + esc(s.en) + '</span></span>' +
          '<span class="meta">' + esc(meta) + '<span class="spot-tag">' + esc(spotTag) + '</span></span></li>';
      }).join('');
    }

    // ---- 浏览器模式点击交互（桌面模式自动忽略） ----
    el.helpScenes.addEventListener('click', function (e) {
      if (mode === 'desktop') return;
      var li = e.target.closest ? e.target.closest('li[data-i]') : null;
      if (li && opts.onTeleport) opts.onTeleport(+li.getAttribute('data-i'));
    });
    el.helpClose.addEventListener('click', function () {
      api.setHelp(false);
      if (opts.onCloseHelp) opts.onCloseHelp();
    });
    el.help.addEventListener('click', function (e) {
      if (e.target === el.help) {
        api.setHelp(false);
        if (opts.onCloseHelp) opts.onCloseHelp();
      }
    });
    if (el.keys) {
      el.keys.addEventListener('click', function (e) {
        if (mode === 'desktop') return;
        var hk = e.target.closest ? e.target.closest('.hk[data-action]') : null;
        if (!hk) return;
        var act = hk.getAttribute('data-action');
        if (act && act !== 'move' && opts.onAction) {
          e.stopPropagation();
          opts.onAction(act);
        }
      });
    }
    if (el.helpMusic) {
      el.helpMusic.addEventListener('click', function (e) {
        if (mode === 'desktop') return;
        var btn = e.target.closest ? e.target.closest('button[data-action]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-action');
        if (act && opts.onAction) {
          e.stopPropagation();
          opts.onAction(act);
        }
      });
    }
    if (el.status) {
      el.status.addEventListener('click', function (e) {
        if (mode === 'desktop') return;
        var btn = e.target.closest ? e.target.closest('[data-action]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-action');
        if (act && opts.onAction) {
          e.stopPropagation();
          opts.onAction(act);
        }
      });
    }

    function markInteracted() {
      if (hasInteracted) return;
      hasInteracted = true;
      if (el.guide) {
        el.guide.classList.remove('show');
        el.guide.classList.add('done');
      }
    }

    function showFirstGuide() {
      if (hasInteracted || !el.guide) return;
      el.guide.classList.remove('done');
      el.guide.classList.add('show');
    }

    function pulseKbd(kbdEl, hkEl, timerId) {
      if (kbdEl) {
        kbdEl.classList.remove('pulse');
        void kbdEl.offsetWidth;
        kbdEl.classList.add('pulse');
        later('kbd_' + timerId, 220, function () { kbdEl.classList.remove('pulse'); });
      }
      if (hkEl) replay(hkEl, 'pulse');
    }

    var api = {
      setMode: function (nextMode) {
        if (!nextMode || nextMode === mode) return;
        mode = nextMode;
        applyModeUI();
      },

      /** 每帧调用：首次引导期最多保留 8s，首次操作后按 R7 4s 淡出 */
      tick: function (dt) {
        idle += dt;
        var limit = hasInteracted ? IDLE_HIDE : FIRST_GUIDE_HIDE;
        if (idle >= limit && !helpOpen) el.hud.classList.add('idle');
      },

      /** 任意输入时调用：HUD 立即淡入；userAction 默认为 true（记为已完成首次操作） */
      wake: function (userAction) {
        if (userAction !== false) markInteracted();
        idle = 0;
        el.hud.classList.remove('idle');
      },

      setVisible: function (on) { el.hud.classList.toggle('off', !on); },

      setScene: function (s) {
        el.name.textContent = s.name;
        el.en.textContent = s.en;
        el.poem.textContent = s.poem;
        document.documentElement.style.setProperty('--scene-accent', s.accent);
      },

      /** 实时更新极简视野罗盘与观景点方位提示 */
      setCompass: function (camX, zoom, scene, isCollected) {
        if (!el.hcPin) return;
        var pct = Math.round((50 + camX * 44) * 10) / 10;
        var side = scene && scene.spot ? scene.spot.side : '';
        var nearL = camX <= -0.88 ? 1 : 0;
        var nearR = camX >= 0.88 ? 1 : 0;
        var key = pct + '|' + side + '|' + (isCollected ? 1 : 0) + '|' + nearL + '|' + nearR;
        if (key === lastCompassKey) return;
        lastCompassKey = key;

        el.hcPin.style.left = pct + '%';
        if (el.hcLeft) el.hcLeft.classList.toggle('near', !!nearL);
        if (el.hcRight) el.hcRight.classList.toggle('near', !!nearR);
        if (el.hcSpot) {
          if (side === 'left') el.hcSpot.style.left = '8%';
          else if (side === 'right') el.hcSpot.style.left = '92%';
          else el.hcSpot.style.left = '50%';
          el.hcSpot.classList.toggle('got', !!isCollected);
          el.hcSpot.classList.toggle('pulse', !isCollected);
        }
      },

      /** 边缘推镜切景充能提示：dir=-1 左 / 1 右 / 0 隐藏 */
      setEdgeHint: function (dir, progress, nextSceneName) {
        var p = Math.max(0, Math.min(1, progress || 0));
        var pct = Math.round(p * 100);
        if (dir === lastEdgeDir && pct === lastEdgePct) return;
        lastEdgeDir = dir;
        lastEdgePct = pct;

        if (el.edgeLeft) {
          var showL = dir < 0 && p > 0.01;
          el.edgeLeft.classList.toggle('show', showL);
          if (showL) {
            if (el.edgeLeftName && nextSceneName) el.edgeLeftName.textContent = nextSceneName;
            if (el.edgeLeftFill) el.edgeLeftFill.style.transform = 'scaleY(' + p.toFixed(3) + ')';
          }
        }
        if (el.edgeRight) {
          var showR = dir > 0 && p > 0.01;
          el.edgeRight.classList.toggle('show', showR);
          if (showR) {
            if (el.edgeRightName && nextSceneName) el.edgeRightName.textContent = nextSceneName;
            if (el.edgeRightFill) el.edgeRightFill.style.transform = 'scaleY(' + p.toFixed(3) + ')';
          }
        }
      },

      /** 实时更新 W/A/S/D 按住状态（柔和持续高亮） */
      setMoveKeys: function (k) {
        var l = !!k.left, r = !!k.right, f = !!k.fwd, b = !!k.back;
        if (l === moveHeld.left && r === moveHeld.right && f === moveHeld.fwd && b === moveHeld.back) return;
        moveHeld.left = l; moveHeld.right = r; moveHeld.fwd = f; moveHeld.back = b;
        if (kbdMap.KeyA) kbdMap.KeyA.classList.toggle('held', l);
        if (kbdMap.KeyD) kbdMap.KeyD.classList.toggle('held', r);
        if (kbdMap.KeyW) kbdMap.KeyW.classList.toggle('held', f);
        if (kbdMap.KeyS) kbdMap.KeyS.classList.toggle('held', b);
        if (hkMove) hkMove.classList.toggle('active', l || r || f || b);
      },

      /** 单次功能键脉冲高亮（0.22s，不抢戏，克制） */
      pulseKey: function (code) {
        var mapped = KEY_ALIAS[code] || code;
        if (/^(?:Digit|Numpad)[1-6]$/.test(mapped)) {
          pulseKbd(kbdMap.KeyQ, hkScene, 'KeyQ');
          pulseKbd(kbdMap.KeyE, null, 'KeyE');
          return;
        }
        if (mapped === 'Space') {
          if (el.status) {
            el.status.classList.add('ping');
            later('statusPing', 360, function () { el.status.classList.remove('ping'); });
          }
          return;
        }
        var kbdEl = kbdMap[mapped];
        if (!kbdEl) return;
        var hkEl = kbdEl.closest ? kbdEl.closest('.hk') : null;
        pulseKbd(kbdEl, hkEl, mapped);
      },

      /** st: { weather, time, collected(n), touring, sound, music } —— 分段渐变切换 */
      setStatus: function (st) {
        var wText = HJ.WEATHER_NAMES[st.weather] || st.weather;
        var tText = HJ.TIME_NAMES[st.time] || st.time;
        var cText = '行记 ' + st.collected + '/' + scenes.length;
        var m = st.music || null;
        var mKey = m ? (m.count + '|' + (m.playing ? 1 : 0) + '|' + m.trackName + '|' + m.loopMode + '|' + m.volume) : '';
        var changed = !prevSt ||
          prevSt.weather !== st.weather ||
          prevSt.time !== st.time ||
          prevSt.collected !== st.collected ||
          prevSt.touring !== st.touring ||
          prevSt.sound !== st.sound ||
          prevSt.mKey !== mKey;
        if (!changed) return;

        var chTour = prevSt && prevSt.touring !== st.touring;
        var chW = prevSt && prevSt.weather !== st.weather;
        var chT = prevSt && prevSt.time !== st.time;
        var chC = prevSt && prevSt.collected !== st.collected;
        var chS = prevSt && prevSt.sound !== st.sound;
        var chM = prevSt && prevSt.mKey !== mKey;

        var parts = [];
        if (st.touring) {
          parts.push('<span class="st-seg tour st-btn' + (chTour ? ' swap' : '') + '" data-action="tour" title="点击退出巡游"><span class="dot"></span>巡游中</span>');
          parts.push('<span class="st-sep">·</span>');
        }
        parts.push('<span class="st-seg st-btn' + (chW ? ' swap' : '') + '" data-action="weather" title="点击切换天气（R）">' + esc(wText) + '</span>');
        parts.push('<span class="st-sep">·</span>');
        parts.push('<span class="st-seg st-btn' + (chT ? ' swap' : '') + '" data-action="time" title="点击切换时段（T）">' + esc(tText) + '</span>');
        parts.push('<span class="st-sep">·</span>');
        parts.push('<span class="st-seg st-btn' + (chC ? ' swap' : '') + '" data-action="help" title="点击查看漫游指南（H）">' + esc(cText) + '</span>');
        if (m && m.count > 0) {
          var mText = m.playing ? ('♫ ' + shortTrack(m.trackName, 10)) : '♫ 已暂停';
          parts.push('<span class="st-sep">·</span>');
          parts.push('<span class="st-seg music st-btn' + (chM ? ' swap' : '') + (m.playing ? ' playing' : '') + '" data-action="musicToggle" title="点击播放/暂停音乐（N）">' + esc(mText) + '</span>');
        }
        if (st.sound) {
          parts.push('<span class="st-seg note st-btn' + (chS ? ' swap' : '') + '" data-action="sound" title="点击关闭环境音（M）">♪</span>');
        }

        el.status.innerHTML = parts.join('');
        if (prevSt) {
          el.status.classList.add('ping');
          later('statusPing', 380, function () { el.status.classList.remove('ping'); });
        }
        prevSt = {
          weather: st.weather, time: st.time, collected: st.collected,
          touring: !!st.touring, sound: !!st.sound, mKey: mKey
        };
      },

      showTitleCard: function (s) {
        el.tcName.textContent = s.name;
        el.tcEn.textContent = s.en;
        el.tcPoem.textContent = s.poem;
        replay(el.tc, 'show');
        if (el.sceneBox) {
          el.sceneBox.classList.add('during-card');
          later('cardDim', 2100, function () { el.sceneBox.classList.remove('during-card'); });
        }
      },
      showPostcard: function (s, n, total) {
        el.pcSpot.textContent = '行记收录 · ' + s.spot.name;
        el.pcStamp.textContent = ('0' + (s.index + 1)).slice(-2) + ' / ' + ('0' + total).slice(-2);
        el.pcName.textContent = s.name;
        el.pcEn.textContent = s.en;
        el.pcPoem.textContent = s.poem;
        el.pcCount.textContent = '已收录 ' + n + '/' + total;
        el.pc.classList.add('show');
        later('pc', 3500, function () { el.pc.classList.remove('show'); });
      },
      isPostcardOpen: function () { return el.pc.classList.contains('show'); },
      showComplete: function () { replay(el.complete, 'show'); },

      toast: function (msg, ms) {
        el.toast.textContent = msg;
        el.toast.classList.add('show');
        replay(el.toast, 'pop');
        later('toast', ms || 1900, function () { el.toast.classList.remove('show'); });
      },
      flash: function () { replay(el.flash, 'on'); },

      /** 极简自由视角 / 桌面观景模式提示胶囊（进入显示 3.2s 后自动淡隐） */
      setLookBadge: function (msg, active) {
        if (!el.lookBadge) return;
        document.body.classList.toggle('look-active', !!active);
        if (active && msg) {
          el.lookBadge.textContent = msg;
          el.lookBadge.classList.add('show');
          later('lookBadge', 3200, function () { el.lookBadge.classList.remove('show'); });
        } else {
          clearTimeout(timers.lookBadge);
          el.lookBadge.classList.remove('show');
        }
      },

      setHelp: function (on, arg1, arg2) {
        helpOpen = !!on;
        if (helpOpen) {
          renderHelpScenes(normalizeHelpInfo(arg1, arg2));
          api.wake(true);
        }
        document.body.classList.toggle('help-open', helpOpen);
        el.help.classList.toggle('open', helpOpen);
        el.help.setAttribute('aria-hidden', helpOpen ? 'false' : 'true');
      },
      isHelpOpen: function () { return helpOpen; },
      refreshHelp: function (arg1, arg2) {
        if (helpOpen) renderHelpScenes(normalizeHelpInfo(arg1, arg2));
      },

      /** 开场：0–0.8s 底色淡出，2.7s 起整体淡出，3.5s 结束，然后进入温和首次引导期 */
      playIntro: function (skip) {
        if (skip) {
          el.intro.classList.add('gone');
          el.hud.classList.remove('during-intro');
          introState = 'done';
          showFirstGuide();
          return;
        }
        introState = 'playing';
        el.hud.classList.add('during-intro');
        later('introOut', 2700, function () {
          if (introState !== 'playing') return;
          el.intro.classList.add('out');
          el.hud.classList.remove('during-intro');
          api.wake(false);
          showFirstGuide();
          later('introGone', 820, function () { el.intro.classList.add('gone'); introState = 'done'; });
        });
      },
      /** 任意键跳过开场；返回是否真的跳过了 */
      skipIntro: function () {
        if (introState !== 'playing') return false;
        introState = 'skipping';
        clearTimeout(timers.introOut);
        el.intro.classList.add('skip');
        el.hud.classList.remove('during-intro');
        api.wake(true);
        later('introGone', 320, function () { el.intro.classList.add('gone'); introState = 'done'; });
        return true;
      },
      introDone: function () { return introState === 'done' || introState === 'none'; },
      hasInteracted: function () { return hasInteracted; }
    };
    return api;
  };
})();
