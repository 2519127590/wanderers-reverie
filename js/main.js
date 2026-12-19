/* 幻境行记 · 主程：启动、主循环、输入、状态机、2.5D 第一人称相机、切景、巡游、拍照、存档、桌面宿主 & Wallpaper Engine 接入
 * 经典脚本，依赖 window.HJ 上的 scene3d / scenes / grading / weather / audio / music / hud / storage / fx-fallback
 * 渲染管线：优先 WebGL 2.5D 弧面全景深度网格（#stage3d）+ 透明 2D 天气与罩层（#stage）；不可用或 ?render=2d 时自动回退 2D Canvas
 */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});
  var SCENES = HJ.SCENES, WEATHERS = HJ.WEATHERS, TIMES = HJ.TIMES;
  var N = SCENES.length;
  var DEG = Math.PI / 180;

  var WEATHER_TOAST = {
    sunny: '晴空', rain: '细雨', storm: '雷雨', snow: '飞雪', fog: '轻雾', petals: '落樱'
  };

  // ---------------- 配置 ----------------
  var CFG = {
    overscan: 1.14,       // 2D 回退最小过扫倍率（R2）
    zoomRange: 0.16,      // 2D 回退推近额外倍率 → 最大 1.30
    dprMax: 1.5,          // R1
    // R18 第一人称 2.5D 相机参数
    yawMax: 28 * DEG,     // 左右转头 ±28°
    pitchMax: 13 * DEG,   // 上下俯仰 ±13°
    posXMax: 1.65,        // 左右可走范围 ±1.65m（对应 camX ∈ [-1, 1]）
    posZMin: -1.70,       // 向前可走至 -1.70m（对应 zoom = 1）
    posZMax: 0.75,        // 向后可退至 +0.75m（对应 zoom = 0）
    fovDefault: 46,
    fovMin: 36,
    fovMax: 56,
    lookSens: 0.0022,     // 鼠标转视角灵敏度（rad/px）
    lookDamp: 14,         // 视角阻尼（平滑带一点惯性）
    walkSpeed: 1.38,      // 第一人称基础步速（m/s，从容耐逛且兼顾边缘切景）
    walkBoost: 0.55,      // 长按加速：最多 +55%
    walkAccel: 9.0,       // ~0.25s 达全速（R16）
    walkDecel: 7.5,       // 松手 ~0.35s 内缓停（R16）
    edgeCushion: 0.14,    // 边界缓冲带宽度（|camX| > 0.86 柔和减速）
    // Head-bob 走路抖动
    bobFreqBase: 4.5,
    bobFreqSpeed: 1.8,
    bobAmpY: 0.042,
    bobAmpX: 0.022,
    bobAmpRoll: 0.0085,
    // 兼容既有流程参数
    edgeHold: 0.5,        // 到边后继续推 0.5s 切景（R3）
    enterCamX: 0.6,       // 进入相邻场景时的相机归一化位置
    transDur: 1.0,        // 切景过渡（R3：0.8–1.2s）
    transWaitMax: 1.5,    // 新底图未解码完最多等待
    spotHold: 0.6,        // 观景点停留（R9）
    spotEdge: 0.75,
    idleTour: 45,         // R6
    tourMin: 25, tourMax: 40,
    cursorIdle: 2,        // R1
    gradeRate: 1.8,       // 调色缓动（约 1.7s 到位）
    fpsLow: 45
  };

  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };
  var damp = function (a, b, rate, dt) { return a + (b - a) * (1 - Math.exp(-rate * dt)); };
  var ease = function (p) { return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2; };
  var rand = function (a, b) { return a + Math.random() * (b - a); };
  var mod = function (a, n) { return ((a % n) + n) % n; };
  function rgbaArr(c, k) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + clamp(c[3] * k, 0, 1).toFixed(4) + ')'; }
  function posZToZoom(pz) { return clamp((CFG.posZMax - pz) / (CFG.posZMax - CFG.posZMin), 0, 1); }
  function zoomToPosZ(z) { return CFG.posZMax - clamp(z, 0, 1) * (CFG.posZMax - CFG.posZMin); }

  var qs = new URLSearchParams(location.search);
  var reducedMotion = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var isDesktopInit = qs.get('desktop') === '1' || !!window.__HJ_DESKTOP_HOST__;
  var force2D = qs.get('render') === '2d';

  // ---------------- 状态 ----------------
  var S = {
    sceneIdx: 0, weather: 'sunny', time: 'day',
    autotour: true, sound: false, quality: 'auto', headBob: true,
    collected: [], completeShown: false,
    // 运行时
    qLevel: 2, touring: false, wePaused: false, hidden: false, blurred: false,
    isWE: false, isDesktop: isDesktopInit, showHud: true,
    // 兼容归一化位置 + 真实 2.5D 第一人称位置与视角
    posX: 0, posZ: zoomToPosZ(0.2), velX: 0, velZ: 0,
    camX: 0, camVX: 0, zoom: 0.2, zoomV: 0,
    yaw: 0, pitch: 0, yawTarget: 0, pitchTarget: 0,
    fov: CFG.fovDefault, fovTarget: CFG.fovDefault,
    bobPhase: 0, bobAmp: 0, bobX: 0, bobY: 0, bobRoll: 0,
    pointerLocked: false, desktopLook: false,
    holdX: 0, holdZ: 0, edgeTimer: 0, edgeDir: 0,
    mouseNX: 0, mouseNY: 0, parX: 0, parY: 0,
    idle: 0, cursorIdle: 0, spotTimer: 0, spotDone: false,
    tourNext: 30, tourPhase: 0, tourCount: 0,
    trans: null, t: 0, audioTarget: 0, audioEnergy: 0, frames: 0
  };

  // ---- 读档（R10 / R18）----
  (function restore() {
    var o = HJ.storage && HJ.storage.load();
    if (!o) return;
    var sc = HJ.getScene(o.scene);
    if (sc) S.sceneIdx = sc.index;
    if (WEATHERS.indexOf(o.weather) >= 0) S.weather = o.weather;
    if (TIMES.indexOf(o.time) >= 0) S.time = o.time;
    if (typeof o.autotour === 'boolean') S.autotour = o.autotour;
    if (typeof o.sound === 'boolean') S.sound = o.sound;
    if (typeof o.headBob === 'boolean') S.headBob = o.headBob;
    if (o.quality === 'auto' || o.quality === 0 || o.quality === 1 || o.quality === 2) S.quality = o.quality;
    if (Array.isArray(o.collected)) S.collected = o.collected.filter(function (id, i, a) { return HJ.getScene(id) && a.indexOf(id) === i; });
    S.completeShown = !!o.completeShown;
  })();
  // ---- URL 参数（调试/验收/宿主启动用） ----
  (function urlParams() {
    var sc = qs.get('scene');
    if (sc) { var s = HJ.getScene(/^\d$/.test(sc) ? +sc - 1 : sc); if (s) S.sceneIdx = s.index; }
    if (WEATHERS.indexOf(qs.get('weather')) >= 0) S.weather = qs.get('weather');
    if (TIMES.indexOf(qs.get('time')) >= 0) S.time = qs.get('time');
    if (/^[012]$/.test(qs.get('quality') || '')) S.quality = +qs.get('quality');
    if (qs.get('nohud') === '1') S.showHud = false;
    if (qs.get('notour') === '1') S.autotour = false;
  })();
  S.qLevel = S.quality === 'auto' ? (reducedMotion ? 1 : 2) : S.quality;

  var saveTimer = 0;
  function save(now) {
    clearTimeout(saveTimer);
    var doit = function () {
      HJ.storage && HJ.storage.save({
        scene: SCENES[S.sceneIdx].id, weather: S.weather, time: S.time,
        autotour: S.autotour, sound: S.sound, quality: S.quality, headBob: S.headBob,
        collected: S.collected.slice(), completeShown: S.completeShown, v: 2
      });
    };
    if (now) doit(); else saveTimer = setTimeout(doit, 300);
  }

  // ---------------- 双层画布（WebGL 2.5D + 2D 天气/罩层） ----------------
  var canvas3d = document.getElementById('stage3d');
  var canvas = document.getElementById('stage');
  var scene3d = null;
  var use3D = false;

  if (!force2D && canvas3d && typeof HJ.createScene3D === 'function') {
    try {
      scene3d = HJ.createScene3D({ canvas: canvas3d, quality: S.qLevel });
      use3D = !!(scene3d && scene3d.ok);
    } catch (err) {
      console.warn('[幻境行记] 3D 渲染初始化异常，自动回退 2D', err);
      scene3d = null;
      use3D = false;
    }
  }
  if (!use3D && canvas3d) {
    canvas3d.style.display = 'none';
  }

  var ctx = canvas.getContext('2d', { alpha: use3D });
  var W = 0, H = 0, DPR = 1;
  function resize() {
    W = Math.max(1, window.innerWidth);
    H = Math.max(1, window.innerHeight);
    var cap = S.qLevel === 0 ? 1 : CFG.dprMax;
    DPR = Math.min(window.devicePixelRatio || 1, cap);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    if (use3D) scene3d.resize(W, H, DPR);
    safeWeather('resize', W, H, DPR);
    render();
  }

  // ---------------- 底图加载（2D 回退 + 过渡就绪判据） ----------------
  var bgCache = {};
  function loadBg(scene) {
    var e = bgCache[scene.id];
    if (e) return e;
    e = bgCache[scene.id] = { img: null, done: false, ok: false };
    if (use3D) scene3d.preload(scene);
    var img = new Image();
    img.decoding = 'async';
    img.onload = function () {
      var fin = function () { e.img = img; e.ok = true; e.done = true; };
      if (img.decode) img.decode().then(fin, fin); else fin();
    };
    img.onerror = function () {
      e.done = true;
      console.warn('[幻境行记] 底图缺失或无法读取，已用渐变兜底：' + scene.bg);
    };
    img.src = scene.bg;
    return e;
  }
  function isSceneReady(sc) {
    if (use3D) return scene3d.isSceneDone(sc.id);
    return loadBg(sc).done;
  }
  function preloadAround(idx) {
    loadBg(SCENES[mod(idx + 1, N)]);
    loadBg(SCENES[mod(idx - 1, N)]);
  }

  // ---------------- 调色提供者 ----------------
  var gradeCache = {};
  function gradeParams(sceneId, time, weather) {
    var key = sceneId + '|' + time + '|' + weather;
    var p = gradeCache[key];
    if (p) return p;
    try {
      if (HJ.grading && typeof HJ.grading.getParams === 'function') p = HJ.grading.getParams(sceneId, time, weather);
    } catch (err) { console.warn('[幻境行记] grading.getParams 出错，改用兜底调色', err); p = null; }
    if (!p || typeof p.b !== 'number' || typeof p.c !== 'number' || typeof p.s !== 'number') p = HJ.fallbackGrading.getParams(sceneId, time, weather);
    gradeCache[key] = p;
    return p;
  }
  var G = { b: 1, c: 1, s: 1, h: 0 };
  var timeW = {};
  TIMES.forEach(function (t) { timeW[t] = t === S.time ? 1 : 0; });
  function snapGrade() {
    var p = gradeParams(SCENES[S.sceneIdx].id, S.time, S.weather);
    G.b = p.b; G.c = p.c; G.s = p.s; G.h = p.h || 0;
  }

  // ---------------- 环境音 ----------------
  var audio = null;
  try { if (typeof HJ.createAudio === 'function') audio = HJ.createAudio({ enabled: false }); } catch (err) { console.warn('[幻境行记] createAudio 失败', err); audio = null; }
  function callA(fn) {
    if (!audio || typeof audio[fn] !== 'function') return undefined;
    try { return audio[fn].apply(audio, Array.prototype.slice.call(arguments, 1)); } catch (err) { console.warn('[幻境行记] audio.' + fn + ' 出错', err); }
    return undefined;
  }
  function syncAudio() {
    var sc = SCENES[S.sceneIdx];
    callA('setScene', sc.id);
    callA('setWeather', S.weather);
    callA('setTime', S.time);
    callA('setEnabled', S.sound);
  }

  // ---------------- 天气模块 ----------------
  var weather = null, weatherIsFallback = false;
  function createWeather(useFallback) {
    var o = { width: W || innerWidth, height: H || innerHeight, dpr: DPR, quality: S.qLevel };
    var factory = (!useFallback && typeof HJ.createWeather === 'function') ? HJ.createWeather : HJ.createFallbackWeather;
    weatherIsFallback = factory === HJ.createFallbackWeather;
    try { weather = factory(o); } catch (err) {
      console.warn('[幻境行记] createWeather 失败，改用兜底天气', err);
      weather = HJ.createFallbackWeather(o); weatherIsFallback = true;
    }
    var sc = SCENES[S.sceneIdx];
    callW('setSeason', sc.season);
    callW('setTime', S.time, { immediate: true });
    callW('setWeather', S.weather, { immediate: true });
    callW('setQuality', S.qLevel);
    if (!weatherIsFallback && weather && typeof weather.onLightning === 'function') {
      callW('onLightning', function () {
        if (!S.sound || isPaused()) return;
        setTimeout(function () {
          if (S.sound && !isPaused()) callA('triggerThunder');
        }, 260);
      });
    }
  }
  function callW(fn) {
    if (!weather || typeof weather[fn] !== 'function') return undefined;
    return weather[fn].apply(weather, Array.prototype.slice.call(arguments, 1));
  }
  function safeWeather(fn) {
    var args = arguments;
    try { return callW.apply(null, args); } catch (err) {
      if (!weatherIsFallback) {
        console.warn('[幻境行记] weather.' + fn + ' 出错，已切换兜底天气', err);
        try { callW('destroy'); } catch (e2) { /* 忽略 */ }
        createWeather(true);
        try { return callW.apply(null, args); } catch (e3) { /* 忽略 */ }
      }
    }
    return undefined;
  }

  // ---------------- HUD ----------------
  var music = null;
  function helpContext() {
    return {
      sceneIdx: S.sceneIdx,
      collected: S.collected,
      weather: S.weather,
      time: S.time,
      touring: S.touring,
      sound: S.sound,
      headBob: S.headBob,
      renderMode: use3D ? 'webgl3d' : 'canvas2d',
      music: music ? music.getState() : null
    };
  }

  var hud = HJ.createHUD({
    scenes: SCENES,
    isDesktop: S.isDesktop,
    onTeleport: function (i) { userInput(); hud.pulseKey('Digit' + (i + 1)); setHelp(false); gotoScene(i, 0); },
    onCloseHelp: function () { userInput(); },
    onAction: function (act) {
      hud.skipIntro();
      callA('unlock');
      userInput();
      switch (act) {
        case 'nextScene': hud.pulseKey('KeyE'); gotoScene(S.sceneIdx + 1, 1); break;
        case 'weather': hud.pulseKey('KeyR'); cycleWeather(1, true); break;
        case 'time': hud.pulseKey('KeyT'); cycleTime(1, true); break;
        case 'photo': hud.pulseKey('KeyP'); takePhoto(); break;
        case 'help': hud.pulseKey('KeyH'); setHelp(!hud.isHelpOpen()); break;
        case 'sound': hud.pulseKey('KeyM'); setSound(!S.sound); break;
        case 'look': hud.pulseKey('KeyV'); toggleBrowserLook(); break;
        case 'headBob': hud.pulseKey('KeyB'); toggleHeadBob(); break;
        case 'tour': hud.pulseKey('Space'); if (S.touring) { S.autotour = false; stopTour(false); save(); } break;
        case 'musicPick': hud.pulseKey('KeyO'); if (music) music.pickFiles(); break;
        case 'musicToggle': hud.pulseKey('KeyN'); if (music) music.togglePlay(); break;
        case 'musicPrev': hud.pulseKey('KeyN'); if (music) music.prev(); break;
        case 'musicNext': hud.pulseKey('KeyN'); if (music) music.next(false); break;
        case 'musicLoop': hud.pulseKey('KeyN'); if (music) music.cycleLoop(); break;
        case 'musicVolDown': hud.pulseKey('KeyN'); if (music) music.adjustVolume(-0.1); break;
        case 'musicVolUp': hud.pulseKey('KeyN'); if (music) music.adjustVolume(0.1); break;
        default: break;
      }
    }
  });

  // ---------------- 本地音乐播放器（R17） ----------------
  try {
    if (typeof HJ.createMusic === 'function') {
      music = HJ.createMusic({
        isDesktop: S.isDesktop,
        onChange: refreshStatus,
        onToast: function (msg, ms) { hud.toast(msg, ms); }
      });
      HJ.music = music;
    }
  } catch (err) { console.warn('[幻境行记] createMusic 失败', err); music = null; }

  function refreshStatus() {
    hud.setStatus({
      weather: S.weather,
      time: S.time,
      collected: S.collected.length,
      touring: S.touring,
      sound: S.sound,
      lookActive: !!(S.pointerLocked || S.desktopLook),
      music: music ? music.getState() : null
    });
    hud.refreshHelp(helpContext());
  }
  function setHelp(on) {
    if (on && S.pointerLocked && document.exitPointerLock) {
      try { document.exitPointerLock(); } catch (e) { /* 忽略 */ }
    }
    hud.setHelp(on, helpContext());
  }

  // ---------------- 自由视角 & 走路抖动（R18） ----------------
  function toggleHeadBob() {
    S.headBob = !S.headBob;
    if (!S.headBob) { S.bobAmp = 0; S.bobX = 0; S.bobY = 0; S.bobRoll = 0; }
    save();
    hud.refreshHelp(helpContext());
    hud.toast(S.headBob ? '走路抖动 · 开启' : '走路抖动 · 关闭', 1600);
  }

  function applyLookDelta(dx, dy) {
    S.yawTarget = clamp(S.yawTarget - dx * CFG.lookSens, -CFG.yawMax, CFG.yawMax);
    S.pitchTarget = clamp(S.pitchTarget - dy * CFG.lookSens, -CFG.pitchMax, CFG.pitchMax);
  }

  function toggleBrowserLook() {
    if (S.isDesktop) return; // 桌面模式由宿主 Tab 控制
    if (hud.isHelpOpen()) setHelp(false);
    if (document.pointerLockElement === canvas || document.pointerLockElement === canvas3d) {
      try { document.exitPointerLock(); } catch (e) { /* 忽略 */ }
      return;
    }
    var target = use3D ? canvas3d : canvas;
    if (target && typeof target.requestPointerLock === 'function') {
      try {
        var res = target.requestPointerLock();
        if (res && typeof res.catch === 'function') res.catch(function () { /* 忽略未满足手势 */ });
      } catch (e) { /* 忽略无头/沙箱拦截 */ }
    }
  }

  function setDesktopLookState(active) {
    var next = !!active;
    if (next === S.desktopLook) return;
    S.desktopLook = next;
    userInput();
    if (hud.setLookBadge) {
      hud.setLookBadge(next ? '观景模式 · 移动鼠标转视角 · Esc / Tab 退出' : '', next);
    }
    refreshStatus();
  }

  document.addEventListener('pointerlockchange', function () {
    S.pointerLocked = !!(document.pointerLockElement === canvas || document.pointerLockElement === canvas3d);
    if (hud.setLookBadge) {
      hud.setLookBadge(S.pointerLocked ? '自由视角 · 移动鼠标环顾 · Esc 退出' : '', S.pointerLocked);
    }
    refreshStatus();
  });

  // ---------------- 切景 / 天气 / 时段 ----------------
  function gotoScene(idx, dir) {
    idx = mod(idx, N);
    if (idx === S.sceneIdx && !S.trans) return;
    var from = S.sceneIdx;
    S.trans = {
      from: from,
      fromCamX: S.camX, fromZoom: S.zoom,
      p: 0, wait: 0, dir: dir || 0
    };
    S.sceneIdx = idx;
    if (dir > 0) S.camX = -CFG.enterCamX;
    else if (dir < 0) S.camX = CFG.enterCamX;
    else { S.camX = 0; S.velX = 0; S.camVX = 0; }
    S.posX = S.camX * CFG.posXMax;
    // 切景柔和回正俯仰与偏航，带来迈入新世界的开阔感
    S.yawTarget = 0;
    S.pitchTarget = 0;
    S.edgeTimer = 0; S.edgeDir = 0; S.spotTimer = 0; S.spotDone = false;
    hud.setEdgeHint(0, 0, '');
    var sc = SCENES[idx];
    loadBg(sc); preloadAround(idx);
    safeWeather('setSeason', sc.season);
    callA('setScene', sc.id);
    hud.setScene(sc);
    hud.showTitleCard(sc);
    hud.setCompass(S.camX, S.zoom, sc, S.collected.indexOf(sc.id) >= 0);
    hud.refreshHelp(helpContext());
    save();
  }
  function setWeather(name, opt) {
    opt = opt || {};
    if (WEATHERS.indexOf(name) < 0 || name === S.weather) return;
    S.weather = name;
    safeWeather('setWeather', name, opt);
    callA('setWeather', name);
    refreshStatus(); save();
    if (opt.notify) {
      hud.toast('天气 · ' + (WEATHER_TOAST[name] || HJ.WEATHER_NAMES[name] || name), 1800);
    }
  }
  function setTime(name, opt) {
    opt = opt || {};
    if (TIMES.indexOf(name) < 0 || name === S.time) return;
    S.time = name;
    safeWeather('setTime', name, opt);
    callA('setTime', name);
    refreshStatus(); save();
    if (opt.notify) {
      hud.toast('时段 · ' + (HJ.TIME_NAMES[name] || name), 1800);
    }
  }
  function cycleWeather(step, notify) {
    setWeather(WEATHERS[mod(WEATHERS.indexOf(S.weather) + step, WEATHERS.length)], { notify: !!notify });
  }
  function cycleTime(step, notify) {
    setTime(TIMES[mod(TIMES.indexOf(S.time) + step, TIMES.length)], { notify: !!notify });
  }

  function setSound(on, silent) {
    S.sound = !!on;
    if (S.sound) callA('unlock');
    callA('setEnabled', S.sound);
    refreshStatus(); save();
    if (!silent) hud.toast(audio ? (S.sound ? '环境音已开启' : '环境音已关闭') : (S.sound ? '环境音已开启（音频模块未就绪，暂无声音）' : '环境音已关闭'));
  }

  function setQualityLevel(level) {
    level = clamp(level | 0, 0, 2);
    var changedDpr = (level === 0) !== (S.qLevel === 0);
    S.qLevel = level;
    safeWeather('setQuality', level);
    if (use3D) scene3d.setQuality(level);
    if (changedDpr) resize();
  }

  // ---------------- 自动巡游（R6 / R18） ----------------
  function startTour(silent) {
    if (S.touring) return;
    S.touring = true;
    S.tourNext = rand(CFG.tourMin, CFG.tourMax);
    S.tourPhase = Math.asin(clamp(S.camX / 0.62, -1, 1));
    hud.setEdgeHint(0, 0, '');
    refreshStatus();
    if (!silent) hud.toast('已进入自动巡游（任意操作即可接管）', 2400);
  }
  function stopTour(silent) {
    if (!S.touring) return;
    S.touring = false;
    S.velX = 0; S.velZ = 0; S.camVX = 0;
    refreshStatus();
    if (!silent) hud.toast('已退出自动巡游');
  }
  function tourStep() {
    S.tourCount++;
    var r = Math.random();
    if (S.tourCount % 4 === 0) {
      var nx = mod(S.sceneIdx + 1, N);
      gotoScene(nx, 0);
      if (Math.random() < 0.6) { setWeather(SCENES[nx].defaultWeather); setTime(SCENES[nx].defaultTime); }
    } else if (r < 0.5) {
      var ws = WEATHERS.filter(function (w) { return w !== S.weather && w !== 'storm'; });
      setWeather(ws[(Math.random() * ws.length) | 0]);
    } else {
      cycleTime(1, false);
    }
    S.tourNext = rand(CFG.tourMin, CFG.tourMax);
  }

  // ---------------- 打卡（R9） ----------------
  function spotReached(sc) {
    var sp = sc.spot;
    if (!sp) return false;
    if (sp.side === 'left' && S.camX <= -CFG.spotEdge) return true;
    if (sp.side === 'right' && S.camX >= CFG.spotEdge) return true;
    if (sp.zoom != null && S.zoom >= sp.zoom) return true;
    return false;
  }
  function collect(sc) {
    S.spotDone = true;
    var isNew = S.collected.indexOf(sc.id) < 0;
    if (isNew) S.collected.push(sc.id);
    hud.showPostcard(sc, S.collected.length, N);
    refreshStatus();
    save();
    if (isNew && S.collected.length >= N && !S.completeShown) {
      S.completeShown = true; save();
      setTimeout(function () { hud.showComplete(); }, 3600);
    }
  }

  // ---------------- 主循环 ----------------
  var WS = { camX: 0, camY: 0, zoom: 0, audioEnergy: 0, camVX: 0, offsetX: 0, offsetY: 0, view: { x: 0, y: 0, w: 0, h: 0 }, scene: null, sceneId: '', season: '', time: '', weather: '', t: 0, W: 0, H: 0, dpr: 1, quality: 2, reducedMotion: reducedMotion, transition: 0 };

  function isPaused() { return S.wePaused || S.hidden || (S.blurred && !S.isWE && !S.isDesktop); }

  function update(dt) {
    if (!S.isDesktop && window.__HJ_DESKTOP_HOST__) {
      S.isDesktop = true;
      hud.setMode('desktop');
    }

    S.t += dt;
    S.cursorIdle += dt;

    var ax = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    var az = (keys.fwd ? 1 : 0) - (keys.back ? 1 : 0);
    var moving = (ax !== 0 || az !== 0);

    if (moving) {
      S.idle = 0;
      hud.wake(true);
    } else {
      S.idle += dt;
    }

    hud.tick(dt);
    hud.setMoveKeys(keys);

    if (S.cursorIdle >= CFG.cursorIdle && !S.pointerLocked) document.body.classList.add('cursor-hidden');
    if (!S.touring && !moving && S.autotour && S.idle >= CFG.idleTour && !hud.isHelpOpen() && !S.desktopLook && !S.pointerLocked) startTour(false);

    S.holdX = ax ? S.holdX + dt : 0;
    S.holdZ = az ? S.holdZ + dt : 0;

    // 鼠标轻视差（仅在未进入自由视角 / 观景模式时启用）
    S.parX = damp(S.parX, (S.pointerLocked || S.desktopLook) ? 0 : S.mouseNX, 2.5, dt);
    S.parY = damp(S.parY, (S.pointerLocked || S.desktopLook) ? 0 : S.mouseNY, 2.5, dt);

    if (S.touring) {
      // 巡游：舒缓摇移 + 立体偏航/俯仰 + 轻推拉
      S.tourPhase += dt * (Math.PI * 2 / (reducedMotion ? 120 : 70));
      S.posX = damp(S.posX, CFG.posXMax * 0.56 * Math.sin(S.tourPhase), 0.6, dt);
      S.posZ = damp(S.posZ, zoomToPosZ(0.25 + 0.18 * Math.sin(S.tourPhase * 0.53)), 0.5, dt);
      S.yawTarget = (reducedMotion ? 4 : 11) * DEG * Math.sin(S.tourPhase * 0.72);
      S.pitchTarget = (reducedMotion ? 1.5 : 3.5) * DEG * Math.sin(S.tourPhase * 0.44);
      S.velX = 0; S.velZ = 0;
      S.tourNext -= dt;
      if (S.tourNext <= 0 && !S.trans) tourStep();
    } else {
      // 第一人称 WASD 行走（基于当前朝向 yaw 投影）
      var holdAmt = Math.max(S.holdX, S.holdZ);
      var boost = 1 + CFG.walkBoost * clamp((holdAmt - 0.35) / 1.15, 0, 1);
      var mag = Math.hypot(ax, az);
      var nx = mag > 0 ? ax / mag : 0;
      var nz = mag > 0 ? az / mag : 0;

      // Three.js YXZ 相机朝向 -Z：前向 ( -sin(yaw), -cos(yaw) )，右向 ( cos(yaw), -sin(yaw) )
      var sy = Math.sin(S.yaw), cy = Math.cos(S.yaw);
      var fwdX = -sy, fwdZ = -cy;
      var rightX = cy, rightZ = -sy;

      var tvx = (rightX * nx + fwdX * nz) * CFG.walkSpeed * boost;
      var tvz = (rightZ * nx + fwdZ * nz) * CFG.walkSpeed * boost;

      // 边界柔和减速带
      if (tvx !== 0 && tvx * S.posX > CFG.posXMax * (1 - CFG.edgeCushion)) {
        var distX = clamp((CFG.posXMax - Math.abs(S.posX)) / (CFG.posXMax * CFG.edgeCushion), 0, 1);
        tvx *= (0.42 + 0.58 * distX);
      }

      S.velX = damp(S.velX, tvx, moving ? CFG.walkAccel : CFG.walkDecel, dt);
      S.velZ = damp(S.velZ, tvz, moving ? CFG.walkAccel : CFG.walkDecel, dt);
      if (!moving && Math.abs(S.velX) < 0.004) S.velX = 0;
      if (!moving && Math.abs(S.velZ) < 0.004) S.velZ = 0;

      S.posX += S.velX * dt;
      S.posZ += S.velZ * dt;
    }

    // 软/硬边界限位并同步归一化 camX / zoom
    if (S.posX >= CFG.posXMax) { S.posX = CFG.posXMax; if (S.velX > 0) S.velX = 0; }
    else if (S.posX <= -CFG.posXMax) { S.posX = -CFG.posXMax; if (S.velX < 0) S.velX = 0; }
    if (S.posZ >= CFG.posZMax) { S.posZ = CFG.posZMax; if (S.velZ > 0) S.velZ = 0; }
    else if (S.posZ <= CFG.posZMin) { S.posZ = CFG.posZMin; if (S.velZ < 0) S.velZ = 0; }

    S.camX = S.posX / CFG.posXMax;
    S.camVX = S.velX / CFG.posXMax;
    S.zoom = posZToZoom(S.posZ);
    S.zoomV = -S.velZ / (CFG.posZMax - CFG.posZMin);

    // 视角阻尼平滑（未锁定鼠标时叠加克制轻视差 ±3.5°/±2.0°）
    var targetY = S.yawTarget;
    var targetP = S.pitchTarget;
    if (!S.pointerLocked && !S.desktopLook && !S.touring) {
      targetY = clamp(S.yawTarget - S.parX * (3.5 * DEG), -CFG.yawMax, CFG.yawMax);
      targetP = clamp(S.pitchTarget - S.parY * (2.0 * DEG), -CFG.pitchMax, CFG.pitchMax);
    }
    S.yaw = damp(S.yaw, targetY, CFG.lookDamp, dt);
    S.pitch = damp(S.pitch, targetP, CFG.lookDamp, dt);
    S.fov = damp(S.fov, S.fovTarget, 10, dt);

    // Head-bob 走路抖动（仅实际移动时推进，停下平滑归零）
    var speedNow = Math.hypot(S.velX, S.velZ);
    var bobTarget = (!S.touring && S.headBob && speedNow > 0.08) ? clamp(speedNow / (CFG.walkSpeed * 0.85), 0, 1) : 0;
    S.bobAmp = damp(S.bobAmp, bobTarget, bobTarget > 0 ? 11 : 16, dt);
    if (S.bobAmp < 0.005) S.bobAmp = 0;
    if (S.bobAmp > 0) {
      var stepRate = CFG.bobFreqBase + CFG.bobFreqSpeed * clamp(speedNow / CFG.walkSpeed, 0, 1.4);
      S.bobPhase += dt * stepRate;
      var scale = reducedMotion ? 0.25 : 1.0;
      S.bobY = Math.sin(S.bobPhase * 2) * CFG.bobAmpY * S.bobAmp * scale;
      S.bobX = Math.cos(S.bobPhase) * CFG.bobAmpX * S.bobAmp * scale;
      S.bobRoll = Math.sin(S.bobPhase) * CFG.bobAmpRoll * S.bobAmp * scale;
    } else {
      S.bobX = 0; S.bobY = 0; S.bobRoll = 0;
    }

    // 到左/右边缘继续推 0.5s → 流光充能并环形切景（R3 / R16）
    var pushing = !S.touring && ((ax > 0 && S.camX >= 0.992) || (ax < 0 && S.camX <= -0.992));
    if (pushing && !S.trans) {
      var dir = ax > 0 ? 1 : -1;
      if (S.edgeDir !== dir) { S.edgeDir = dir; S.edgeTimer = 0; }
      S.edgeTimer += dt;
      var nextSc = SCENES[mod(S.sceneIdx + dir, N)];
      hud.setEdgeHint(dir, S.edgeTimer / CFG.edgeHold, nextSc.name);
      if (S.edgeTimer >= CFG.edgeHold) {
        gotoScene(S.sceneIdx + dir, dir);
        S.velX = dir * CFG.walkSpeed * 0.55;
      }
    } else if (S.edgeTimer > 0 || S.edgeDir !== 0) {
      S.edgeTimer = 0;
      S.edgeDir = 0;
      hud.setEdgeHint(0, 0, '');
    }

    // 过渡推进：新底图未就绪时最多等 1.5s
    if (S.trans) {
      if (isSceneReady(SCENES[S.sceneIdx]) || S.trans.wait >= CFG.transWaitMax) S.trans.p += dt / CFG.transDur;
      else S.trans.wait += dt;
      if (S.trans.p >= 1) S.trans = null;
    }

    // 观景点打卡（巡游时不代玩家打卡）
    var sc = SCENES[S.sceneIdx];
    if (!S.touring && !S.trans && !S.spotDone && spotReached(sc)) {
      S.spotTimer += dt;
      if (S.spotTimer >= CFG.spotHold) collect(sc);
    } else if (!spotReached(sc)) S.spotTimer = 0;

    // 视野滑轨罗盘同步
    hud.setCompass(S.camX, S.zoom, sc, S.collected.indexOf(sc.id) >= 0);

    // 调色缓动
    var gp = gradeParams(sc.id, S.time, S.weather);
    G.b = damp(G.b, gp.b, CFG.gradeRate, dt);
    G.c = damp(G.c, gp.c, CFG.gradeRate, dt);
    G.s = damp(G.s, gp.s, CFG.gradeRate, dt);
    G.h = damp(G.h, gp.h || 0, CFG.gradeRate, dt);
    for (var i = 0; i < TIMES.length; i++) timeW[TIMES[i]] = damp(timeW[TIMES[i]], TIMES[i] === S.time ? 1 : 0, CFG.gradeRate, dt);

    S.audioEnergy = damp(S.audioEnergy, S.audioTarget, 6, dt);

    fillWS(sc);
    safeWeather('update', dt, WS);
    callA('update', dt);
  }

  /** 计算 2D 回退底图 cover + 过扫后的目标矩形（CSS px） */
  function computeView(img, camX, zoom, extra, out) {
    var iw = img ? img.naturalWidth : 2688, ih = img ? img.naturalHeight : 1536;
    var k = CFG.overscan + CFG.zoomRange * zoom + (extra || 0) + 0.004 * Math.sin(S.t * 0.25);
    var s = Math.max(W / iw, H / ih) * k;
    var dw = iw * s, dh = ih * s;
    var slackX = (dw - W) / 2, slackY = (dh - H) / 2;
    var cx = clamp(camX - (S.yaw / CFG.yawMax) * 0.35 + S.parX * 0.06, -1, 1);
    var cy = clamp(0.12 * zoom - (S.pitch / CFG.pitchMax) * 0.35 + S.parY * 0.08 + S.bobY * 2.0, -1, 1);
    out.x = (W - dw) / 2 - cx * slackX;
    out.y = (H - dh) / 2 - cy * slackY;
    out.w = dw; out.h = dh;
    out.slackX = slackX; out.slackY = slackY;
    return out;
  }

  var VIEW_A = {}, VIEW_B = {};
  function fillWS(sc) {
    var e = bgCache[sc.id];
    computeView(e && e.img, S.camX, S.zoom, 0, VIEW_A);
    // 将 3D 偏航/俯仰轻微映射进天气视差层，让星空、云雾与雨雪随镜头同步立体流动
    WS.camX = clamp(S.camX - (S.yaw / CFG.yawMax) * 0.55, -1.6, 1.6);
    WS.camY = clamp(S.parY + (S.pitch / CFG.pitchMax) * 0.45 + S.bobY * 1.6, -1.2, 1.2);
    WS.zoom = S.zoom; WS.camVX = S.camVX;
    WS.audioEnergy = S.audioEnergy;
    WS.view.x = VIEW_A.x; WS.view.y = VIEW_A.y; WS.view.w = VIEW_A.w; WS.view.h = VIEW_A.h;
    WS.offsetX = VIEW_A.x - (W - VIEW_A.w) / 2;
    WS.offsetY = VIEW_A.y - (H - VIEW_A.h) / 2;
    WS.scene = sc; WS.sceneId = sc.id; WS.season = sc.season;
    WS.time = S.time; WS.weather = S.weather; WS.t = S.t;
    WS.W = W; WS.H = H; WS.dpr = DPR; WS.quality = S.qLevel;
    WS.transition = S.trans ? S.trans.p : 0;
  }

  function filterStr() {
    return 'brightness(' + G.b.toFixed(3) + ') contrast(' + G.c.toFixed(3) + ') saturate(' + G.s.toFixed(3) + ') hue-rotate(' + G.h.toFixed(1) + 'deg)';
  }

  function drawSceneLayer(c, sc, camX, zoom, extra, shiftPx, alpha, imgOverride) {
    var e = bgCache[sc.id];
    var img = imgOverride || (e && e.ok ? e.img : null);
    var v = computeView(img, camX, zoom, extra, VIEW_B);
    c.globalAlpha = alpha;
    if (img) {
      var x = clamp(v.x + shiftPx, W - v.w, 0), y = clamp(v.y, H - v.h, 0);
      c.drawImage(img, x, y, v.w, v.h);
    } else {
      var g = c.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, sc.fallback[0]); g.addColorStop(0.55, sc.fallback[1]); g.addColorStop(1, sc.fallback[2]);
      c.fillStyle = g; c.fillRect(0, 0, W, H);
    }
    c.globalAlpha = 1;
  }

  /** Layer 0 场景（3D WebGL 或 2D Canvas）→ Layer 1 时段罩层 */
  function drawBase(c, imgOverride) {
    var sc = SCENES[S.sceneIdx];
    c.setTransform(DPR, 0, 0, DPR, 0, 0);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.filter = 'none';

    if (use3D && !imgOverride) {
      // 上层 2D 画布清透明，仅绘时段罩层与天气特效
      c.clearRect(0, 0, W, H);
      var breath = 0.006 * Math.sin(S.t * 0.25);
      var p3d = S.trans ? ease(clamp(S.trans.p, 0, 1)) : 0;
      scene3d.render({
        scene: sc,
        fromScene: S.trans ? SCENES[S.trans.from] : null,
        transP: p3d,
        transDir: S.trans ? S.trans.dir : 0,
        camPos: { x: S.posX + S.bobX, y: S.bobY + breath, z: S.posZ },
        yaw: S.yaw,
        pitch: S.pitch,
        roll: S.bobRoll,
        fov: S.fov,
        grade: G
      });
    } else {
      c.fillStyle = '#0B111E';
      c.fillRect(0, 0, W, H);
      c.filter = filterStr();
      var tr = imgOverride ? null : S.trans;
      if (tr) {
        var p = ease(clamp(tr.p, 0, 1));
        var push = W * 0.035 * tr.dir;
        drawSceneLayer(c, SCENES[tr.from], tr.fromCamX, tr.fromZoom, 0.03 * p, -push * p, 1, null);
        drawSceneLayer(c, sc, S.camX, S.zoom, 0.045 * (1 - p), push * (1 - p), p, null);
      } else {
        drawSceneLayer(c, sc, S.camX, S.zoom, 0, 0, 1, imgOverride);
      }
      c.filter = 'none';
    }

    // 时段渐变罩层
    for (var i = 0; i < TIMES.length; i++) {
      var tn = TIMES[i], w = timeW[tn];
      if (w < 0.004) continue;
      var gp = gradeParams(sc.id, tn, S.weather);
      if (gp.overlayTop && gp.overlayBottom) {
        var g = c.createLinearGradient(0, 0, 0, H);
        g.addColorStop(0, rgbaArr(gp.overlayTop, w));
        g.addColorStop(1, rgbaArr(gp.overlayBottom, w));
        c.globalCompositeOperation = use3D ? 'source-over' : (gp.blend || 'soft-light');
        c.fillStyle = g;
        c.fillRect(0, 0, W, H);
      }
      if (gp.haze) {
        var hz = c.createLinearGradient(0, 0, 0, H * 0.6);
        hz.addColorStop(0, rgbaArr(gp.haze, w));
        hz.addColorStop(1, rgbaArr(gp.haze, 0));
        c.globalCompositeOperation = 'screen';
        c.fillStyle = hz;
        c.fillRect(0, 0, W, H * 0.6);
      }
    }
    c.globalCompositeOperation = 'source-over';
  }

  function render() {
    if (!W) return;
    fillWS(SCENES[S.sceneIdx]);
    drawBase(ctx, null);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    safeWeather('draw', ctx, WS);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
  }

  // ---- FPS 监测与自动降档（R12）----
  var fps = { acc: 0, n: 0, warm: 4, value: 60, warned: {} };
  function fpsMonitor(dt) {
    if (fps.warm > 0) { fps.warm -= dt; return; }
    fps.acc += dt; fps.n++;
    if (fps.acc >= 3) {
      fps.value = fps.n / fps.acc;
      fps.acc = 0; fps.n = 0;
      if (S.quality === 'auto' && fps.value < CFG.fpsLow && S.qLevel > 0) {
        setQualityLevel(S.qLevel - 1);
        if (!fps.warned[S.qLevel]) {
          fps.warned[S.qLevel] = true;
          hud.toast('画质已调至「' + HJ.QUALITY_NAMES[S.qLevel] + '」以保持流畅', 2400);
        }
        fps.warm = 2;
      }
    }
  }

  var last = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    if (!last) last = now;
    var dt = (now - last) / 1000;
    last = now;
    if (isPaused()) return;
    if (dt > 0.1) { fps.warm = Math.max(fps.warm, 1); }
    dt = Math.min(dt, 0.05);
    S.frames++;
    update(dt);
    render();
    fpsMonitor(dt);
  }

  // ---------------- 输入（R2 + R15 + R18：原生 / synthetic / HJ.externalKey / externalMouseMove） ----------------
  var keys = { left: false, right: false, fwd: false, back: false };
  var MOVE = { KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', KeyW: 'fwd', ArrowUp: 'fwd', KeyS: 'back', ArrowDown: 'back' };
  var PREVENT = /^(Key[WASDQERTPHMONLBV]|Arrow(Up|Down|Left|Right)|Space|Digit[1-6]|Numpad[1-6]|BracketLeft|BracketRight|Minus|Equal|NumpadAdd|NumpadSubtract)$/;

  function isTyping(e) {
    var t = e && e.target;
    return !!(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)));
  }
  function userInput() {
    S.idle = 0;
    hud.wake(true);
    if (S.touring) stopTour(false);
  }

  function handleKey(code, down, shift, repeat) {
    if (!code) return;
    if (!down) {
      if (MOVE[code]) {
        keys[MOVE[code]] = false;
        hud.setMoveKeys(keys);
      }
      return;
    }
    hud.skipIntro();
    callA('unlock');
    if (MOVE[code]) {
      userInput();
      keys[MOVE[code]] = true;
      hud.setMoveKeys(keys);
      return;
    }
    if (repeat) return;
    if (code === 'Space') {
      S.idle = 0;
      hud.wake(true);
      hud.pulseKey(code);
      if (S.touring) { S.autotour = false; stopTour(false); }
      else { S.autotour = true; startTour(false); }
      save();
      return;
    }
    if (code === 'Escape') {
      var hadHelp = hud.isHelpOpen();
      if (S.desktopLook) setDesktopLookState(false);
      userInput();
      if (hadHelp) setHelp(false);
      return;
    }
    userInput();
    var m = /^(?:Digit|Numpad)([1-6])$/.exec(code);
    if (m) {
      hud.pulseKey(code);
      gotoScene(+m[1] - 1, 0);
      return;
    }
    switch (code) {
      case 'KeyQ': hud.pulseKey(code); gotoScene(S.sceneIdx - 1, -1); break;
      case 'KeyE': hud.pulseKey(code); gotoScene(S.sceneIdx + 1, 1); break;
      case 'KeyR': hud.pulseKey(code); cycleWeather(shift ? -1 : 1, true); break;
      case 'KeyT': hud.pulseKey(code); cycleTime(shift ? -1 : 1, true); break;
      case 'KeyP': hud.pulseKey(code); takePhoto(); break;
      case 'KeyH': hud.pulseKey(code); setHelp(!hud.isHelpOpen()); break;
      case 'KeyM': hud.pulseKey(code); setSound(!S.sound); break;
      case 'KeyV': hud.pulseKey(code); toggleBrowserLook(); break;
      case 'KeyB': hud.pulseKey(code); toggleHeadBob(); break;
      case 'KeyO': hud.pulseKey(code); if (music) music.pickFiles(); break;
      case 'KeyN': hud.pulseKey(code); if (music) { if (shift) music.pickFiles(); else music.togglePlay(); } break;
      case 'BracketLeft': hud.pulseKey('KeyN'); if (music) music.prev(); break;
      case 'BracketRight': hud.pulseKey('KeyN'); if (music) music.next(false); break;
      case 'KeyL': hud.pulseKey('KeyN'); if (music) music.cycleLoop(); break;
      case 'Minus':
      case 'NumpadSubtract': hud.pulseKey('KeyN'); if (music) music.adjustVolume(-0.1); break;
      case 'Equal':
      case 'NumpadAdd': hud.pulseKey('KeyN'); if (music) music.adjustVolume(0.1); break;
      default: break;
    }
  }

  /** 桌面宿主外部输入接口（R15 / R18） */
  HJ.externalKey = function (code, down, shift) {
    handleKey(String(code || ''), !!down, !!shift, false);
  };
  HJ.externalMouseMove = function (dx, dy) {
    if (!isFinite(dx) || !isFinite(dy)) return;
    hud.skipIntro();
    userInput();
    applyLookDelta(dx, dy);
  };
  HJ.externalWheel = function (delta) {
    if (!isFinite(delta)) return;
    userInput();
    S.fovTarget = clamp(S.fovTarget + delta * 0.015, CFG.fovMin, CFG.fovMax);
  };
  HJ.setDesktopLook = setDesktopLookState;

  window.addEventListener('keydown', function (e) {
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    var code = e.code;
    if (PREVENT.test(code)) e.preventDefault();
    handleKey(code, true, !!e.shiftKey, !!e.repeat);
  });
  window.addEventListener('keyup', function (e) {
    handleKey(e.code, false, !!e.shiftKey, false);
  });
  function releaseKeys() {
    keys.left = keys.right = keys.fwd = keys.back = false;
    hud.setMoveKeys(keys);
  }

  var lastMX = -1, lastMY = -1;
  window.addEventListener('mousemove', function (e) {
    if (S.pointerLocked) {
      applyLookDelta(e.movementX || 0, e.movementY || 0);
      userInput();
      return;
    }
    S.mouseNX = (e.clientX / Math.max(1, W)) * 2 - 1;
    S.mouseNY = (e.clientY / Math.max(1, H)) * 2 - 1;
    S.cursorIdle = 0;
    document.body.classList.remove('cursor-hidden');
    if (lastMX >= 0 && Math.abs(e.clientX - lastMX) + Math.abs(e.clientY - lastMY) > 3) userInput();
    lastMX = e.clientX; lastMY = e.clientY;
  }, { passive: true });

  // 浏览器模式：点击画布空白处（非 HUD/帮助面板）进入自由视角 Pointer Lock
  window.addEventListener('pointerdown', function (e) {
    hud.skipIntro();
    callA('unlock');
    userInput();
    if (!S.isDesktop && !hud.isHelpOpen() && (e.target === canvas || e.target === canvas3d)) {
      if (e.button === 0 && !S.pointerLocked) {
        toggleBrowserLook();
      }
    }
  });
  window.addEventListener('wheel', function (e) {
    if (hud.isHelpOpen()) return;
    // R18：滚轮平滑调整广角 FOV（兼具远近视感，3D 模式下更通透自然）
    if (use3D) {
      S.fovTarget = clamp(S.fovTarget + e.deltaY * 0.015, CFG.fovMin, CFG.fovMax);
    } else {
      S.velZ = clamp(S.velZ + e.deltaY * 0.008, -3.5, 3.5);
    }
    userInput();
  }, { passive: true });

  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', function () {
    S.hidden = document.hidden;
    if (S.hidden) releaseKeys();
    callA('setPaused', isPaused());
  });
  window.addEventListener('blur', function () {
    if (S.isDesktop) return;
    S.blurred = true;
    releaseKeys();
    callA('setPaused', isPaused());
  });
  window.addEventListener('focus', function () { S.blurred = false; callA('setPaused', isPaused()); });
  window.addEventListener('beforeunload', function () { save(true); });

  // ---------------- 拍照（R8 / R16 / R18：精准合成当前 2.5D 视角 + 天气特效，不含 HUD） ----------------
  function photoName() {
    return '幻境行记_' + SCENES[S.sceneIdx].name + '_' + HJ.WEATHER_NAMES[S.weather] + '_' + HJ.TIME_NAMES[S.time] + '.png';
  }
  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
  }
  function photoDone(blob, name) {
    if (!blob) { hud.toast('拍照失败：浏览器未能生成图片'); return; }
    download(blob, name);
    var msg = S.isDesktop ? ('已定格画面 · 已存至 photos/' + name) : ('已定格画面 · ' + name);
    hud.toast(msg, 2600);
  }
  function takePhoto() {
    var name = photoName();
    callA('unlock');
    callA('playShutter');
    hud.flash();
    render();
    if (use3D) {
      try {
        var off = document.createElement('canvas');
        off.width = canvas.width; off.height = canvas.height;
        var oc = off.getContext('2d', { alpha: false });
        oc.drawImage(scene3d.getCanvas(), 0, 0, off.width, off.height);
        oc.drawImage(canvas, 0, 0, off.width, off.height);
        off.toBlob(function (b) { photoDone(b, name); }, 'image/png');
        return;
      } catch (err) {
        if (err && err.name === 'SecurityError') { photoViaEmbedded(name); return; }
        console.warn('[幻境行记] 3D 拍照合成失败，尝试兜底', err);
      }
    }
    try {
      canvas.toBlob(function (b) { photoDone(b, name); }, 'image/png');
    } catch (err2) {
      if (err2 && err2.name === 'SecurityError') photoViaEmbedded(name);
      else { console.warn('[幻境行记] 拍照失败', err2); hud.toast('拍照失败'); }
    }
  }
  HJ.BG_DATA = HJ.BG_DATA || {};
  function loadEmbedded(sc, cb) {
    var useData = function () {
      var d = HJ.BG_DATA[sc.id];
      if (!d) return cb(null);
      var img = new Image();
      img.onload = function () { cb(img); };
      img.onerror = function () { cb(null); };
      img.src = d;
    };
    if (HJ.BG_DATA[sc.id]) return useData();
    var s = document.createElement('script');
    s.src = 'assets/bgdata/bg_' + sc.id + '.js';
    s.onload = function () { s.remove(); useData(); };
    s.onerror = function () { s.remove(); cb(null); };
    document.head.appendChild(s);
  }
  function photoViaEmbedded(name) {
    var sc = SCENES[S.sceneIdx];
    loadEmbedded(sc, function (img) {
      var e = bgCache[sc.id];
      if (!img && e && e.ok) {
        hud.toast('双击直开模式下浏览器禁止导出画面：请用「启动预览.bat」或本地服务器打开后再拍照', 3600);
        return;
      }
      try {
        var off = document.createElement('canvas');
        off.width = canvas.width; off.height = canvas.height;
        var oc = off.getContext('2d', { alpha: false });
        drawBase(oc, img || null);
        oc.setTransform(DPR, 0, 0, DPR, 0, 0);
        safeWeather('draw', oc, WS);
        off.toBlob(function (b) { photoDone(b, name); }, 'image/png');
      } catch (err2) {
        console.warn('[幻境行记] 拍照失败', err2);
        hud.toast('拍照失败：当前打开方式不允许导出画面');
      }
    });
  }

  // ---------------- Wallpaper Engine（R13） ----------------
  var weQueue = [];
  function applyWE(props) {
    S.isWE = true;
    if (!S.isDesktop) hud.setMode('we');
    if (!props) return;
    var v = function (k) { return props[k] && props[k].value !== undefined ? props[k].value : undefined; };
    var sc = v('scene');
    if (sc !== undefined && String(sc) !== 'follow' && String(sc) !== '0') {
      var idx = parseInt(sc, 10) - 1;
      if (idx >= 0 && idx < N && idx !== S.sceneIdx) gotoScene(idx, 0);
    }
    var wv = v('weather');
    if (wv !== undefined && WEATHERS.indexOf(String(wv)) >= 0) setWeather(String(wv));
    var tv = v('time');
    if (tv !== undefined && TIMES.indexOf(String(tv)) >= 0) setTime(String(tv));
    var at = v('autotour');
    if (at !== undefined) {
      S.autotour = !!at;
      if (S.autotour) startTour(true); else stopTour(true);
      save();
    }
    var so = v('sound');
    if (so !== undefined) setSound(!!so, true);
    var q = v('quality');
    if (q !== undefined) {
      var map = { auto: 'auto', high: 2, medium: 1, low: 0, '2': 2, '1': 1, '0': 0 };
      var qq = map[String(q)];
      if (qq !== undefined) {
        S.quality = qq;
        setQualityLevel(qq === 'auto' ? 2 : qq);
        fps.warm = 3;
        save();
      }
    }
    var sh = v('showhud');
    if (sh !== undefined) { S.showHud = !!sh; hud.setVisible(S.showHud); }
    refreshStatus();
  }
  var booted = false;
  window.wallpaperPropertyListener = {
    applyUserProperties: function (props) {
      if (booted) applyWE(props); else weQueue.push(props);
    },
    setPaused: function (paused) {
      S.wePaused = !!paused;
      S.isWE = true;
      if (S.wePaused) releaseKeys();
      callA('setPaused', isPaused());
      if (music) music.setWEPaused(S.wePaused);
    }
  };
  function registerWEAudio() {
    if (typeof window.wallpaperRegisterAudioListener !== 'function') return;
    S.isWE = true;
    if (!S.isDesktop) hud.setMode('we');
    try {
      window.wallpaperRegisterAudioListener(function (arr) {
        if (!arr || !arr.length) return;
        var sum = 0, n = 0, half = arr.length >> 1;
        for (var i = 0; i < 16; i++) { sum += (arr[i] || 0) + (arr[half + i] || 0); n += 2; }
        S.audioTarget = clamp(sum / n * 1.6, 0, 1);
      });
    } catch (err) { console.warn('[幻境行记] 注册 WE 音频监听失败', err); }
  }

  // ---------------- 启动 ----------------
  function boot() {
    var sc = SCENES[S.sceneIdx];
    loadBg(sc);
    snapGrade();
    hud.setScene(sc);
    hud.setVisible(S.showHud);
    hud.setCompass(S.camX, S.zoom, sc, S.collected.indexOf(sc.id) >= 0);
    W = window.innerWidth; H = window.innerHeight;
    createWeather(false);
    resize();
    syncAudio();
    refreshStatus();
    if (music && S.isDesktop) music.requestHostRestore();
    booted = true;
    while (weQueue.length) applyWE(weQueue.shift());
    registerWEAudio();
    hud.playIntro(qs.get('nointro') === '1');
    var wait = setInterval(function () { if (isSceneReady(SCENES[S.sceneIdx])) { clearInterval(wait); preloadAround(S.sceneIdx); } }, 200);
    requestAnimationFrame(frame);
  }

  // 对外 API（调试 / 验收 / 特效师与桌面宿主联调）
  HJ.app = {
    getState: function () {
      var sid = SCENES[S.sceneIdx].id;
      return {
        scene: sid, sceneIdx: S.sceneIdx, weather: S.weather, time: S.time,
        camX: +S.camX.toFixed(3), zoom: +S.zoom.toFixed(3),
        posX: +S.posX.toFixed(3), posZ: +S.posZ.toFixed(3),
        yawDeg: +(S.yaw / DEG).toFixed(2), pitchDeg: +(S.pitch / DEG).toFixed(2),
        fov: +S.fov.toFixed(2),
        headBob: S.headBob, bobAmp: +S.bobAmp.toFixed(3), bobY: +S.bobY.toFixed(4), bobRoll: +S.bobRoll.toFixed(5),
        lookActive: !!(S.pointerLocked || S.desktopLook),
        renderMode: use3D ? 'webgl3d' : 'canvas2d',
        depthLoaded: use3D ? scene3d.isDepthReady(sid) : false,
        touring: S.touring, autotour: S.autotour,
        sound: S.sound, quality: S.quality, qLevel: S.qLevel, collected: S.collected.slice(),
        transitioning: !!S.trans, paused: isPaused(), isDesktop: S.isDesktop, isWE: S.isWE,
        hasInteracted: hud.hasInteracted(), t: +S.t.toFixed(2), frames: S.frames,
        fps: +fps.value.toFixed(1), helpOpen: hud.isHelpOpen(), weatherFallback: weatherIsFallback,
        audioModule: !!audio, musicModule: !!music, gradingModule: !!(HJ.grading && HJ.grading.getParams),
        music: music ? music.getState() : null,
        weatherStats: safeWeather('stats') || null,
        bgLoaded: use3D ? scene3d.isColorReady(sid) : !!(bgCache[sid] && bgCache[sid].ok),
        dpr: DPR, size: [W, H]
      };
    },
    gotoScene: function (i) { gotoScene(i, 0); },
    setWeather: setWeather, setTime: setTime, takePhoto: takePhoto, applyWE: applyWE,
    externalKey: HJ.externalKey,
    externalMouseMove: HJ.externalMouseMove,
    externalWheel: HJ.externalWheel,
    setDesktopLook: HJ.setDesktopLook,
    setLook: function (yawDeg, pitchDeg) {
      S.yawTarget = clamp((+yawDeg || 0) * DEG, -CFG.yawMax, CFG.yawMax);
      S.pitchTarget = clamp((+pitchDeg || 0) * DEG, -CFG.pitchMax, CFG.pitchMax);
      S.yaw = S.yawTarget;
      S.pitch = S.pitchTarget;
    },
    toggleHeadBob: toggleHeadBob,
    weather: function () { return weather; },
    audio: function () { return audio; },
    music: function () { return music; },
    viewRect: function () {
      var e = bgCache[SCENES[S.sceneIdx].id];
      var v = computeView(e && e.img, S.camX, S.zoom, 0, {});
      return { x: v.x, y: v.y, w: v.w, h: v.h, W: W, H: H };
    },
    setCam: function (x, z) {
      S.camX = clamp(+x || 0, -1, 1);
      S.posX = S.camX * CFG.posXMax;
      if (z != null) {
        S.zoom = clamp(+z, 0, 1);
        S.posZ = zoomToPosZ(S.zoom);
      }
    }
  };

  boot();
})();
