/* 幻境行记 · WebAudio 程序化轻环境音模块（经典脚本，挂 window.HJ.createAudio）
 * 负责人：天气特效师
 * 需求依据：任务书.md R11 & §5
 * 设计要点：
 *   - 默认关闭（enabled: false），绝不依赖任何外部音频文件
 *   - 必须等用户手势调用 unlock() 后才创建/resume AudioContext，零 autoplay 报错
 *   - 程序化合成：雨（双带滤波噪声）、风（LFO 慢变带通噪声）、海浪/溪流（周期起伏低通噪声）、
 *     鸟鸣/风铃/夜虫（稀疏合成音）、雷声（低频噪声爆发）
 *   - 全程软包络 + 限幅器防爆音；关闭时平滑淡出后彻底停掉全部振荡器与噪声源并挂起 AudioContext
 */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function noop() {}

  var PENTATONIC = [1046.5, 1174.66, 1318.51, 1567.98, 1760.0, 2093.0];

  /** 生成无缝循环噪声缓冲区（尾部与头部做 2048 采样平滑交叉淡变，杜绝循环咔哒声） */
  function createNoiseBuffer(ctx, type, seconds) {
    var sr = ctx.sampleRate || 44100;
    var len = Math.floor(sr * (seconds || 3));
    var buf = ctx.createBuffer(1, len, sr);
    var data = buf.getChannelData(0);

    if (type === 'white') {
      for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    } else if (type === 'pink') {
      var b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (var j = 0; j < len; j++) {
        var w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        data[j] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
    } else {
      // brown noise
      var last = 0;
      for (var k = 0; k < len; k++) {
        var wn = Math.random() * 2 - 1;
        last = (last + 0.022 * wn) / 1.022;
        data[k] = clamp(last * 3.4, -1, 1);
      }
    }

    // 首尾无缝交叉淡变（2048 采样 ≈ 46ms）
    var fade = Math.min(2048, len >> 3);
    for (var f = 0; f < fade; f++) {
      var t = f / fade;
      data[len - fade + f] = data[len - fade + f] * (1 - t) + data[f] * t;
    }
    return buf;
  }

  HJ.createAudio = function (opts) {
    opts = opts || {};
    var enabled = !!opts.enabled;
    var volume = clamp(opts.volume == null ? 0.065 : opts.volume, 0, 0.5);
    var scene = opts.scene || 'meadow';
    var weather = opts.weather || 'sunny';
    var time = opts.time || 'day';

    var unlocked = false;
    var paused = false;
    var running = false;
    var destroyed = false;

    var ctx = null;
    var buffers = null;
    var graph = null; // 连续底噪节点集
    var oneShots = []; // 活跃一次性发声（鸟鸣/风铃/雷声/夜虫）
    var stopTimer = 0;
    var pauseTimer = 0;
    var lastThunderAt = -10;

    // 稀疏事件计时器
    var timers = {
      thunder: rand(4.5, 9.5),
      bird: rand(5.0, 11.0),
      chime: rand(6.0, 13.0),
      cricket: rand(5.0, 10.0)
    };

    function getAudioCtor() {
      return typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    }

    function ensureContext() {
      if (ctx || destroyed) return ctx;
      var Ctor = getAudioCtor();
      if (!Ctor) return null;
      try {
        ctx = new Ctor();
        buffers = {
          white: createNoiseBuffer(ctx, 'white', 3),
          pink: createNoiseBuffer(ctx, 'pink', 3.5),
          brown: createNoiseBuffer(ctx, 'brown', 4)
        };
      } catch (e) {
        ctx = null;
        return null;
      }
      return ctx;
    }

    function smoothSet(param, target, tc) {
      if (!ctx || !param) return;
      var now = ctx.currentTime;
      try {
        param.cancelScheduledValues(now);
        param.setTargetAtTime(target, now, tc == null ? 0.45 : tc);
      } catch (e) { /* 忽略兼容异常 */ }
    }

    function computeTargets() {
      var isRain = weather === 'rain';
      var isStorm = weather === 'storm';
      var isSnow = weather === 'snow';
      var isFog = weather === 'fog';
      var isPetals = weather === 'petals';

      // 雨：滤波双带噪声
      var rainBody = isStorm ? 0.34 : isRain ? 0.22 : 0.0001;
      var rainHiss = isStorm ? 0.11 : isRain ? 0.068 : 0.0001;
      var rainFreq = isStorm ? 960 : 1280;

      // 风：慢变带通噪声
      var windGain = 0.055;
      if (scene === 'meadow' || scene === 'skyisland') windGain = 0.095;
      else if (scene === 'lake' || scene === 'sea') windGain = 0.08;
      if (isStorm) windGain += 0.15;
      else if (isSnow) windGain += 0.05;
      else if (isPetals) windGain += 0.03;
      else if (isFog) windGain *= 0.65;
      var windFreq = isStorm ? 480 : isSnow ? 520 : scene === 'skyisland' ? 420 : 340;
      var windLfoRate = isStorm ? 0.18 : 0.095;

      // 海浪 / 溪水 / 飞瀑：周期起伏低通噪声
      var waveGain = 0.0001;
      var waveFreq = 260;
      var waveLfoRate = 0.125; // ~8s 海浪起伏周期
      if (scene === 'sea') {
        waveGain = isStorm ? 0.34 : isRain ? 0.26 : 0.24;
        waveFreq = isStorm ? 360 : 250;
        waveLfoRate = isStorm ? 0.17 : 0.125;
      } else if (scene === 'sakura' || scene === 'autumn') {
        waveGain = isRain || isStorm ? 0.08 : 0.055;
        waveFreq = 680;
        waveLfoRate = 0.24;
      } else if (scene === 'skyisland') {
        waveGain = 0.065;
        waveFreq = 520;
        waveLfoRate = 0.15;
      }

      return {
        rainBody: rainBody,
        rainHiss: rainHiss,
        rainFreq: rainFreq,
        windGain: windGain,
        windFreq: windFreq,
        windLfoRate: windLfoRate,
        waveGain: waveGain,
        waveFreq: waveFreq,
        waveLfoRate: waveLfoRate
      };
    }

    function applyTargets(tc) {
      if (!graph || !ctx) return;
      var tg = computeTargets();
      smoothSet(graph.rainBodyGain.gain, tg.rainBody, tc);
      smoothSet(graph.rainHissGain.gain, tg.rainHiss, tc);
      smoothSet(graph.rainBodyFilter.frequency, tg.rainFreq, tc);
      smoothSet(graph.windGain.gain, tg.windGain, tc);
      smoothSet(graph.windFilter.frequency, tg.windFreq, tc);
      smoothSet(graph.windLfo.frequency, tg.windLfoRate, tc);
      smoothSet(graph.waveGain.gain, tg.waveGain, tc);
      smoothSet(graph.waveFilter.frequency, tg.waveFreq, tc);
      smoothSet(graph.waveLfo.frequency, tg.waveLfoRate, tc);
    }

    function makeLoopSource(buf, offset) {
      var src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.start(0, offset || 0);
      return src;
    }

    function startGraph() {
      if (destroyed || !unlocked || !enabled || paused) return;
      clearTimeout(stopTimer);
      stopTimer = 0;

      var c = ensureContext();
      if (!c) return;
      if (c.state === 'suspended') {
        try { c.resume().catch(noop); } catch (e) { /* 忽略 */ }
      }

      if (graph) {
        // 尚在淡出尾声被重新开启：平滑拉回音量即可
        running = true;
        var now0 = c.currentTime;
        graph.masterGain.gain.cancelScheduledValues(now0);
        graph.masterGain.gain.setValueAtTime(Math.max(0.0001, graph.masterGain.gain.value), now0);
        graph.masterGain.gain.linearRampToValueAtTime(volume, now0 + 0.35);
        graph.pauseGain.gain.cancelScheduledValues(now0);
        graph.pauseGain.gain.setValueAtTime(Math.max(0.0001, graph.pauseGain.gain.value), now0);
        graph.pauseGain.gain.linearRampToValueAtTime(1, now0 + 0.25);
        applyTargets(0.45);
        return;
      }

      var now = c.currentTime;

      // 主链：mixBus → 柔限幅器 → masterGain（0 平滑淡入） → pauseGain → destination
      var mixBus = c.createGain();
      mixBus.gain.value = 1;

      var limiter = c.createDynamicsCompressor();
      limiter.threshold.value = -10;
      limiter.knee.value = 12;
      limiter.ratio.value = 6;
      limiter.attack.value = 0.01;
      limiter.release.value = 0.2;

      var masterGain = c.createGain();
      masterGain.gain.setValueAtTime(0.0001, now);
      masterGain.gain.linearRampToValueAtTime(volume, now + 0.55);

      var pauseGain = c.createGain();
      pauseGain.gain.setValueAtTime(1, now);

      mixBus.connect(limiter);
      limiter.connect(masterGain);
      masterGain.connect(pauseGain);
      pauseGain.connect(c.destination);

      // 1) 雨声双带支路
      var rainBodySrc = makeLoopSource(buffers.pink, 0.2);
      var rainBodyFilter = c.createBiquadFilter();
      rainBodyFilter.type = 'bandpass';
      rainBodyFilter.frequency.value = 1200;
      rainBodyFilter.Q.value = 0.55;
      var rainBodyGain = c.createGain();
      rainBodyGain.gain.value = 0.0001;
      rainBodySrc.connect(rainBodyFilter);
      rainBodyFilter.connect(rainBodyGain);
      rainBodyGain.connect(mixBus);

      var rainHissSrc = makeLoopSource(buffers.white, 0.7);
      var rainHp = c.createBiquadFilter();
      rainHp.type = 'highpass';
      rainHp.frequency.value = 2500;
      var rainLp = c.createBiquadFilter();
      rainLp.type = 'lowpass';
      rainLp.frequency.value = 5800;
      var rainHissGain = c.createGain();
      rainHissGain.gain.value = 0.0001;
      rainHissSrc.connect(rainHp);
      rainHp.connect(rainLp);
      rainLp.connect(rainHissGain);
      rainHissGain.connect(mixBus);

      // 2) 风声慢变带通支路（含 LFO 振荡器）
      var windSrc = makeLoopSource(buffers.pink, 1.4);
      var windFilter = c.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 360;
      windFilter.Q.value = 2.4;
      var windGain = c.createGain();
      windGain.gain.value = 0.0001;
      var windLfo = c.createOscillator();
      windLfo.type = 'sine';
      windLfo.frequency.value = 0.10;
      var windLfoDepth = c.createGain();
      windLfoDepth.gain.value = 135;
      windLfo.connect(windLfoDepth);
      windLfoDepth.connect(windFilter.frequency);
      windLfo.start(now);
      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(mixBus);

      // 3) 海浪 / 溪水周期起伏支路（含 LFO 振荡器）
      var waveSrc = makeLoopSource(buffers.brown, 0.5);
      var waveFilter = c.createBiquadFilter();
      waveFilter.type = 'lowpass';
      waveFilter.frequency.value = 260;
      waveFilter.Q.value = 0.7;
      var waveMod = c.createGain();
      waveMod.gain.value = 0.65;
      var waveGain = c.createGain();
      waveGain.gain.value = 0.0001;
      var waveLfo = c.createOscillator();
      waveLfo.type = 'sine';
      waveLfo.frequency.value = 0.125;
      var waveAmpDepth = c.createGain();
      waveAmpDepth.gain.value = 0.34;
      var waveFreqDepth = c.createGain();
      waveFreqDepth.gain.value = 150;
      waveLfo.connect(waveAmpDepth);
      waveAmpDepth.connect(waveMod.gain);
      waveLfo.connect(waveFreqDepth);
      waveFreqDepth.connect(waveFilter.frequency);
      waveLfo.start(now);
      waveSrc.connect(waveFilter);
      waveFilter.connect(waveMod);
      waveMod.connect(waveGain);
      waveGain.connect(mixBus);

      graph = {
        mixBus: mixBus,
        limiter: limiter,
        masterGain: masterGain,
        pauseGain: pauseGain,
        rainBodySrc: rainBodySrc,
        rainBodyFilter: rainBodyFilter,
        rainBodyGain: rainBodyGain,
        rainHissSrc: rainHissSrc,
        rainHp: rainHp,
        rainLp: rainLp,
        rainHissGain: rainHissGain,
        windSrc: windSrc,
        windFilter: windFilter,
        windGain: windGain,
        windLfo: windLfo,
        windLfoDepth: windLfoDepth,
        waveSrc: waveSrc,
        waveFilter: waveFilter,
        waveMod: waveMod,
        waveGain: waveGain,
        waveLfo: waveLfo,
        waveAmpDepth: waveAmpDepth,
        waveFreqDepth: waveFreqDepth,
        sources: [rainBodySrc, rainHissSrc, windSrc, windLfo, waveSrc, waveLfo]
      };

      running = true;
      applyTargets(0.5);
    }

    function stopOneShots(immediate) {
      if (!ctx) { oneShots.length = 0; return; }
      var now = ctx.currentTime;
      for (var i = 0; i < oneShots.length; i++) {
        var v = oneShots[i];
        try {
          if (v.gain) {
            v.gain.gain.cancelScheduledValues(now);
            v.gain.gain.setValueAtTime(Math.max(0.0001, v.gain.gain.value), now);
            v.gain.gain.linearRampToValueAtTime(0.0001, now + (immediate ? 0.015 : 0.08));
          }
          for (var j = 0; j < v.nodes.length; j++) {
            try { v.nodes[j].stop(now + (immediate ? 0.02 : 0.10)); } catch (e1) { /* 已停 */ }
          }
        } catch (e) { /* 忽略 */ }
      }
      if (immediate) oneShots.length = 0;
    }

    function teardownGraph(suspendCtx) {
      running = false;
      stopOneShots(true);
      if (graph) {
        for (var i = 0; i < graph.sources.length; i++) {
          try { graph.sources[i].stop(); } catch (e1) { /* 已停 */ }
          try { graph.sources[i].disconnect(); } catch (e2) { /* 忽略 */ }
        }
        try { graph.mixBus.disconnect(); } catch (e3) {}
        try { graph.limiter.disconnect(); } catch (e4) {}
        try { graph.masterGain.disconnect(); } catch (e5) {}
        try { graph.pauseGain.disconnect(); } catch (e6) {}
        graph = null;
      }
      if (suspendCtx && ctx && ctx.state === 'running') {
        try { ctx.suspend().catch(noop); } catch (e7) {}
      }
    }

    function fadeOutAndStop() {
      clearTimeout(stopTimer);
      stopTimer = 0;
      if (!graph || !ctx) {
        running = false;
        return;
      }
      running = false;
      stopOneShots(false);
      var now = ctx.currentTime;
      try {
        graph.masterGain.gain.cancelScheduledValues(now);
        graph.masterGain.gain.setValueAtTime(Math.max(0.0001, graph.masterGain.gain.value), now);
        graph.masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.16);
        graph.masterGain.gain.setValueAtTime(0, now + 0.18);
      } catch (e) { /* 忽略 */ }
      stopTimer = setTimeout(function () {
        stopTimer = 0;
        if (!enabled) teardownGraph(true);
      }, 210);
    }

    function registerVoice(nodes, gainNode, endSec) {
      var entry = { nodes: nodes, gain: gainNode };
      oneShots.push(entry);
      var lastNode = nodes[nodes.length - 1];
      if (lastNode) {
        lastNode.onended = function () {
          var idx = oneShots.indexOf(entry);
          if (idx >= 0) oneShots.splice(idx, 1);
          for (var i = 0; i < nodes.length; i++) {
            try { nodes[i].disconnect(); } catch (e) {}
          }
          try { gainNode.disconnect(); } catch (e2) {}
        };
      }
      // 保险清理（避免极端后台节流下未触发 onended）
      setTimeout(function () {
        var idx = oneShots.indexOf(entry);
        if (idx >= 0) oneShots.splice(idx, 1);
      }, Math.ceil((endSec + 0.5) * 1000));
    }

    // ---- 一次性程序化声景事件 ----

    /** 雷声：低频滤波噪声爆发 + 远山滚动衰减（2.5s 防抖，兼容外部闪电联动） */
    function playThunder() {
      if (!running || !graph || !ctx || paused || !enabled) return;
      var now = ctx.currentTime;
      if (now - lastThunderAt < 2.5) return;
      lastThunderAt = now;
      timers.thunder = rand(5.5, 11.5);
      var dur = rand(2.8, 4.2);

      var src = ctx.createBufferSource();
      src.buffer = buffers.brown;
      src.loop = true;

      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(rand(170, 240), now);
      lp.frequency.exponentialRampToValueAtTime(48, now + dur);
      lp.Q.value = 1.2;

      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.30, now + 0.06);
      g.gain.exponentialRampToValueAtTime(0.13, now + 0.55);
      g.gain.linearRampToValueAtTime(0.20, now + 0.95);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      src.connect(lp);
      lp.connect(g);
      g.connect(graph.mixBus);
      src.start(now, rand(0, 1.5));
      src.stop(now + dur + 0.05);
      registerVoice([src], g, dur + 0.1);
    }

    /** 远景鸟鸣：2–3 声极轻柔正弦滑音 */
    function playBird() {
      if (!running || !graph || !ctx || paused || !enabled) return;
      var now = ctx.currentTime;
      var chirps = Math.random() < 0.55 ? 2 : 3;
      var baseFreq = rand(2150, 2950);
      var nodes = [];
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.connect(graph.mixBus);

      var cursor = now;
      for (var i = 0; i < chirps; i++) {
        var osc = ctx.createOscillator();
        osc.type = 'sine';
        var f0 = baseFreq * rand(0.95, 1.08);
        var f1 = f0 * rand(1.18, 1.38);
        var len = rand(0.09, 0.15);
        osc.frequency.setValueAtTime(f0, cursor);
        osc.frequency.exponentialRampToValueAtTime(f1, cursor + len * 0.55);
        osc.frequency.exponentialRampToValueAtTime(f0 * 0.96, cursor + len);

        g.gain.setValueAtTime(0.0001, cursor);
        g.gain.linearRampToValueAtTime(0.032, cursor + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, cursor + len);

        osc.connect(g);
        osc.start(cursor);
        osc.stop(cursor + len + 0.02);
        nodes.push(osc);
        cursor += len + rand(0.07, 0.14);
      }
      registerVoice(nodes, g, cursor - now + 0.1);
    }

    /** 日式/仙侠五声风铃：清透玻璃泛音双振荡器 */
    function playChime() {
      if (!running || !graph || !ctx || paused || !enabled) return;
      var now = ctx.currentTime;
      var f = PENTATONIC[(Math.random() * PENTATONIC.length) | 0];
      var dur = rand(1.9, 2.7);

      var o1 = ctx.createOscillator();
      o1.type = 'sine';
      o1.frequency.setValueAtTime(f, now);

      var o2 = ctx.createOscillator();
      o2.type = 'sine';
      o2.frequency.setValueAtTime(f * 2.756, now);

      var g2 = ctx.createGain();
      g2.gain.setValueAtTime(0.22, now);

      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.028, now + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      o1.connect(g);
      o2.connect(g2);
      g2.connect(g);
      g.connect(graph.mixBus);

      o1.start(now);
      o2.start(now);
      o1.stop(now + dur + 0.03);
      o2.stop(now + dur + 0.03);
      registerVoice([o1, o2], g, dur + 0.1);
    }

    /** 静夜微虫鸣：柔和振幅调制高频余韵 */
    function playCricket() {
      if (!running || !graph || !ctx || paused || !enabled) return;
      var now = ctx.currentTime;
      var dur = rand(0.45, 0.85);

      var osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(rand(3700, 4250), now);

      var am = ctx.createOscillator();
      am.type = 'sine';
      am.frequency.setValueAtTime(rand(12, 17), now);
      var amDepth = ctx.createGain();
      amDepth.gain.value = 0.007;

      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.012, now + 0.08);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      am.connect(amDepth);
      amDepth.connect(g.gain);
      osc.connect(g);
      g.connect(graph.mixBus);

      osc.start(now);
      am.start(now);
      osc.stop(now + dur + 0.03);
      am.stop(now + dur + 0.03);
      registerVoice([osc, am], g, dur + 0.1);
    }

    // ---- 对外接口（完整对齐任务书 R11 / §5 与 main.js） ----
    var api = {
      /** 必须在用户手势（keydown/pointerdown/M 键）内调用以解锁 AudioContext */
      unlock: function () {
        if (destroyed) return;
        unlocked = true;
        if (ctx && ctx.state === 'suspended' && enabled && !paused) {
          try { ctx.resume().catch(noop); } catch (e) {}
        }
        if (enabled && !paused && !running) {
          startGraph();
        }
      },

      setEnabled: function (flag) {
        if (destroyed) return;
        var next = !!flag;
        if (next === enabled) {
          if (next && unlocked && !paused && !running) startGraph();
          return;
        }
        enabled = next;
        if (enabled) {
          if (unlocked && !paused) startGraph();
        } else {
          fadeOutAndStop();
        }
      },

      setScene: function (sceneId) {
        if (!sceneId || sceneId === scene) return;
        scene = sceneId;
        if (running) applyTargets(0.75);
      },

      setWeather: function (weatherName) {
        if (!weatherName || weatherName === weather) return;
        weather = weatherName;
        if (running) applyTargets(0.75);
      },

      setTime: function (timeName) {
        if (!timeName || timeName === time) return;
        time = timeName;
        if (running) applyTargets(0.8);
      },

      setPaused: function (flag) {
        if (destroyed) return;
        var next = !!flag;
        if (next === paused) return;
        paused = next;
        clearTimeout(pauseTimer);
        pauseTimer = 0;

        if (paused) {
          if (graph && ctx && running) {
            var now = ctx.currentTime;
            try {
              graph.pauseGain.gain.cancelScheduledValues(now);
              graph.pauseGain.gain.setValueAtTime(Math.max(0.0001, graph.pauseGain.gain.value), now);
              graph.pauseGain.gain.linearRampToValueAtTime(0.0001, now + 0.12);
            } catch (e) {}
            pauseTimer = setTimeout(function () {
              pauseTimer = 0;
              if (paused && ctx && ctx.state === 'running') {
                try { ctx.suspend().catch(noop); } catch (e2) {}
              }
            }, 150);
          }
        } else {
          if (enabled && unlocked) {
            if (!graph) {
              startGraph();
            } else if (ctx) {
              if (ctx.state === 'suspended') {
                try { ctx.resume().catch(noop); } catch (e3) {}
              }
              var now2 = ctx.currentTime;
              try {
                graph.pauseGain.gain.cancelScheduledValues(now2);
                graph.pauseGain.gain.setValueAtTime(Math.max(0.0001, graph.pauseGain.gain.value), now2);
                graph.pauseGain.gain.linearRampToValueAtTime(1, now2 + 0.25);
              } catch (e4) {}
            }
          }
        }
      },

      setVolume: function (v) {
        volume = clamp(+v || 0, 0, 0.5);
        if (graph && ctx && running && enabled) {
          smoothSet(graph.masterGain.gain, volume, 0.15);
        }
      },

      getVolume: function () {
        return volume;
      },

      triggerThunder: function () {
        if (running && enabled && !paused) playThunder();
      },

      /** 拍照机械快门合成音（R16，可选调用；不依赖环境音开启状态，零外部音频） */
      playShutter: function () {
        if (destroyed || !unlocked || paused) return;
        var c = ensureContext();
        if (!c || !buffers) return;
        if (c.state === 'suspended') {
          try { c.resume().catch(noop); } catch (e) {}
        }
        var now = c.currentTime;
        // 1) 前帘清脆咔声（短促带通白噪）
        var s1 = c.createBufferSource();
        s1.buffer = buffers.white;
        var f1 = c.createBiquadFilter();
        f1.type = 'bandpass';
        f1.frequency.setValueAtTime(2400, now);
        f1.Q.value = 1.6;
        var g1 = c.createGain();
        g1.gain.setValueAtTime(0.0001, now);
        g1.gain.linearRampToValueAtTime(0.075, now + 0.004);
        g1.gain.exponentialRampToValueAtTime(0.0001, now + 0.042);
        s1.connect(f1);
        f1.connect(g1);
        g1.connect(c.destination);
        s1.start(now, rand(0, 1.5));
        s1.stop(now + 0.05);

        // 2) 后帘微沉落锁（约 55ms 后轻回弹）
        var t2 = now + 0.055;
        var s2 = c.createBufferSource();
        s2.buffer = buffers.pink;
        var f2 = c.createBiquadFilter();
        f2.type = 'bandpass';
        f2.frequency.setValueAtTime(1150, t2);
        f2.Q.value = 1.4;
        var g2 = c.createGain();
        g2.gain.setValueAtTime(0.0001, t2);
        g2.gain.linearRampToValueAtTime(0.055, t2 + 0.005);
        g2.gain.exponentialRampToValueAtTime(0.0001, t2 + 0.055);
        s2.connect(f2);
        f2.connect(g2);
        g2.connect(c.destination);
        s2.start(t2, rand(0, 1.5));
        s2.stop(t2 + 0.065);

        s2.onended = function () {
          try { s1.disconnect(); f1.disconnect(); g1.disconnect(); } catch (e1) {}
          try { s2.disconnect(); f2.disconnect(); g2.disconnect(); } catch (e2) {}
          if (!enabled && !running && c.state === 'running') {
            try { c.suspend().catch(noop); } catch (e3) {}
          }
        };
      },

      update: function (dt) {
        if (destroyed || !running || !enabled || paused || !ctx || ctx.state !== 'running') return;
        dt = clamp(dt || 0, 0, 0.1);

        // 1) 雷雨远雷
        if (weather === 'storm') {
          timers.thunder -= dt;
          if (timers.thunder <= 0) {
            playThunder();
            timers.thunder = rand(5.5, 11.5);
          }
        }

        // 2) 晴/落樱清晨或白昼的稀疏鸟鸣
        var canBird = (weather === 'sunny' || weather === 'petals') &&
          (time === 'dawn' || time === 'day') &&
          (scene === 'meadow' || scene === 'sakura' || scene === 'sea' || scene === 'autumn');
        if (canBird) {
          timers.bird -= dt;
          if (timers.bird <= 0) {
            playBird();
            timers.bird = rand(7.5, 15.5);
          }
        }

        // 3) 樱里/仙岛/秋谷或落樱天气的稀疏五声风铃
        var canChime = (weather === 'petals' || weather === 'sunny' || weather === 'fog') &&
          (scene === 'sakura' || scene === 'skyisland' || scene === 'autumn' || weather === 'petals');
        if (canChime) {
          timers.chime -= dt;
          if (timers.chime <= 0) {
            playChime();
            timers.chime = rand(8.5, 17.0);
          }
        }

        // 4) 晴/雾夜晚的稀疏微虫鸣
        var canCricket = time === 'night' &&
          (weather === 'sunny' || weather === 'fog' || weather === 'petals') &&
          (scene === 'meadow' || scene === 'sakura' || scene === 'autumn');
        if (canCricket) {
          timers.cricket -= dt;
          if (timers.cricket <= 0) {
            playCricket();
            timers.cricket = rand(6.5, 14.0);
          }
        }
      },

      getState: function () {
        var oscCount = (graph ? graph.sources.length : 0);
        for (var i = 0; i < oneShots.length; i++) oscCount += oneShots[i].nodes.length;
        return {
          enabled: enabled,
          unlocked: unlocked,
          paused: paused,
          running: running,
          contextState: ctx ? ctx.state : 'uninitialized',
          activeOscillators: oscCount,
          scene: scene,
          weather: weather,
          time: time,
          volume: volume
        };
      },

      destroy: function () {
        destroyed = true;
        clearTimeout(stopTimer);
        clearTimeout(pauseTimer);
        teardownGraph(false);
        if (ctx) {
          try { ctx.close().catch(noop); } catch (e) {}
          ctx = null;
        }
        buffers = null;
      }
    };

    return api;
  };
})();
