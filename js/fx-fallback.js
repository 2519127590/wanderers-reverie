/* 幻境行记 · 兜底调色 + 兜底天气（主程维护）
 * 作用：天气特效师的 js/grading.js / js/weather.js 未就绪或运行出错时自动顶上，保证壁纸永远能跑。
 * 接口与任务书 §5 完全一致：HJ.createFallbackWeather(opts) 返回与 HJ.createWeather 同形对象。
 * 数据：docs/01_美术设定.md §3.2 / §3.3 / §3.4 / §3.6 / §3.7
 */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function damp(a, b, rate, dt) { return a + (b - a) * (1 - Math.exp(-rate * dt)); }
  function rgba(c, k) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (c[3] * (k == null ? 1 : k)).toFixed(4) + ')'; }

  // ---------------- 调色表 ----------------
  var TIME = {
    dawn:  { b: 1.04, c: 0.97, s: 1.06, h: -6, blend: 'soft-light', top: [255, 196, 218, 0.34], bottom: [196, 230, 255, 0.22], glow: [255, 222, 208, 0.36], vignette: 0.18 },
    day:   { b: 1.06, c: 1.05, s: 1.12, h: 0,  blend: 'soft-light', top: [170, 224, 255, 0.14], bottom: [255, 248, 224, 0.10], glow: [255, 250, 232, 0.30], vignette: 0.12 },
    dusk:  { b: 0.95, c: 1.08, s: 1.16, h: -10, blend: 'overlay',   top: [255, 142, 76, 0.34],  bottom: [116, 58, 108, 0.26],  glow: [255, 182, 92, 0.46],  vignette: 0.26 },
    night: { b: 0.54, c: 1.12, s: 0.86, h: 12, blend: 'multiply',   top: [14, 26, 64, 0.52],    bottom: [22, 36, 78, 0.44],   glow: [130, 178, 255, 0.22], vignette: 0.38 }
  };
  var WEATHER = {
    sunny:  { b: 1.03, c: 1.03, s: 1.05, h: 0,  tint: [255, 244, 214, 0.05], vig: 0.00 },
    rain:   { b: 0.80, c: 0.95, s: 0.72, h: 8,  tint: [62, 88, 122, 0.24],   vig: 0.10 },
    storm:  { b: 0.66, c: 1.06, s: 0.62, h: 12, tint: [24, 38, 62, 0.34],    vig: 0.18 },
    snow:   { b: 0.96, c: 0.92, s: 0.78, h: 6,  tint: [206, 230, 252, 0.18], vig: 0.06 },
    fog:    { b: 0.94, c: 0.84, s: 0.74, h: 2,  tint: [214, 226, 238, 0.28], vig: 0.04 },
    petals: { b: 1.02, c: 1.00, s: 1.06, h: -2, tint: [255, 224, 236, 0.06], vig: 0.00 }
  };
  // 场景 × 时段偏置 (b, c, s, h)
  var BIAS = {
    meadow:    { dawn: [1.00, 1.00, 1.00, 0], day: [1.00, 1.00, 1.00, 0], dusk: [0.98, 1.02, 1.04, 0], night: [0.96, 1.02, 0.96, 0] },
    sakura:    { dawn: [1.06, 1.00, 1.02, 0], day: [1.18, 0.98, 0.96, 8], dusk: [1.02, 1.04, 1.05, -4], night: [1.12, 1.02, 0.96, 4] },
    lake:      { dawn: [1.22, 0.94, 0.86, -8], day: [1.28, 0.92, 0.84, -4], dusk: [1.16, 0.96, 0.92, -16], night: [1.68, 1.00, 1.06, -8] },
    sea:       { dawn: [0.96, 0.98, 0.96, 0], day: [0.96, 1.00, 0.98, 0], dusk: [0.92, 1.04, 1.04, -4], night: [0.84, 1.06, 0.88, 4] },
    autumn:    { dawn: [1.06, 0.98, 0.94, 6], day: [1.12, 0.98, 0.92, 10], dusk: [1.00, 1.02, 1.00, 0], night: [0.96, 1.04, 0.80, 14] },
    skyisland: { dawn: [1.04, 0.98, 1.02, 0], day: [1.12, 1.00, 1.00, 8], dusk: [1.00, 1.04, 1.06, -4], night: [0.98, 1.04, 0.92, 6] }
  };
  var LAKE_HAZE = [184, 224, 252, 0.22];

  /** 返回主程用的底图调色参数（Layer 0 滤镜 + Layer 1 时段罩层） */
  HJ.fallbackGrading = {
    TIME: TIME, WEATHER: WEATHER, BIAS: BIAS,
    getParams: function (sceneId, time, weather) {
      var t = TIME[time] || TIME.day, w = WEATHER[weather] || WEATHER.sunny;
      var bs = (BIAS[sceneId] && BIAS[sceneId][time]) || [1, 1, 1, 0];
      return {
        b: clamp(t.b * w.b * bs[0], 0.36, 1.32),
        c: clamp(t.c * w.c * bs[1], 0.80, 1.28),
        s: clamp(t.s * w.s * bs[2], 0.38, 1.42),
        h: t.h + w.h + bs[3],
        blend: t.blend,
        overlayTop: t.top,
        overlayBottom: t.bottom,
        haze: (sceneId === 'lake' && (time === 'day' || time === 'dawn')) ? LAKE_HAZE : null
      };
    }
  };

  // ---------------- 兜底天气 ----------------
  var SEASON_COLORS = {
    sakura: ['#FFB7D5', '#FFEBF4', '#E57AA6'],
    maple: ['#EB5A28', '#F7A631', '#B52C1D'],
    dandelion: ['#FFFFFF', '#F3FCE8', '#FCEFA8'],
    lantern: ['#FFF2BC', '#A8F2FF', '#F2C4FF'],
    snow: ['#EBF9FF', '#9BFFEA', '#B8D4FF'],
    cloud: ['#FFFFFF', '#D6F3FF', '#FFF4DA']
  };
  var CAPS = [400, 800, 1400];
  var NAMES = ['sunny', 'rain', 'storm', 'snow', 'fog', 'petals'];
  var TIMES = ['dawn', 'day', 'dusk', 'night'];

  function makeSprite(size, inner, outer) {
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var g = c.getContext('2d');
    var gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gr.addColorStop(0, inner);
    gr.addColorStop(0.35, outer);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, size, size);
    return c;
  }
  function makeFogTexture() {
    var w = 512, h = 128, c = document.createElement('canvas');
    c.width = w; c.height = h;
    var g = c.getContext('2d');
    for (var i = 0; i < 26; i++) {
      var x = Math.random() * w, y = h * (0.35 + Math.random() * 0.3), r = 30 + Math.random() * 60;
      for (var k = -1; k <= 1; k++) {
        var gr = g.createRadialGradient(x + k * w, y, 0, x + k * w, y, r);
        gr.addColorStop(0, 'rgba(255,255,255,0.22)');
        gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = gr;
        g.fillRect(x + k * w - r, y - r, r * 2, r * 2);
      }
    }
    return c;
  }

  HJ.createFallbackWeather = function (opts) {
    opts = opts || {};
    var W = opts.width || innerWidth, H = opts.height || innerHeight, dpr = opts.dpr || 1;
    var quality = opts.quality == null ? 2 : opts.quality;
    var weather = 'sunny', time = 'day', season = 'dandelion';
    var wW = {}, tW = {};
    NAMES.forEach(function (n) { wW[n] = n === weather ? 1 : 0; });
    TIMES.forEach(function (n) { tW[n] = n === time ? 1 : 0; });
    var t = 0, lastOff = null, flash = 0, flashT = 0, nextFlash = 5;

    var glowSprite = makeSprite(64, 'rgba(255,214,140,1)', 'rgba(255,190,110,0.35)');
    var flySprite = makeSprite(32, 'rgba(230,255,190,1)', 'rgba(200,255,150,0.3)');
    var fogTex = makeFogTexture();

    // 粒子池：一次性按高档上限分配，之后只复用（R12）
    function pool(n, init) { var a = new Array(n); for (var i = 0; i < n; i++) { a[i] = {}; init(a[i], true); } return a; }
    var RAIN_N = 700, SNOW_N = 380, PETAL_N = 200, DUST_N = 90, FLY_N = 40, STAR_N = 180;
    function initRain(p, any) { p.x = Math.random() * W * 1.3 - W * 0.15; p.y = any ? Math.random() * H : -20 - Math.random() * 60; p.z = Math.random(); p.len = 10 + p.z * 22; p.v = 900 + p.z * 700; }
    function initSnow(p, any) { p.x = Math.random() * W; p.y = any ? Math.random() * H : -10; p.z = Math.random(); p.r = 1.2 + p.z * 3.3; p.v = 30 + p.z * 70; p.ph = Math.random() * 6.28; }
    function initPetal(p, any) { p.x = Math.random() * W * 1.2 - W * 0.1; p.y = any ? Math.random() * H : -20; p.z = Math.random(); p.s = 3 + p.z * 5; p.v = 30 + p.z * 50; p.rot = Math.random() * 6.28; p.vr = (Math.random() - 0.5) * 3; p.ph = Math.random() * 6.28; p.c = (Math.random() * 3) | 0; }
    function initDust(p) { p.x = Math.random() * W; p.y = Math.random() * H; p.z = Math.random(); p.ph = Math.random() * 6.28; p.vx = (Math.random() - 0.3) * 8; p.vy = -2 - Math.random() * 6; }
    function initFly(p) { p.x = Math.random() * W; p.y = H * (0.55 + Math.random() * 0.35); p.ph = Math.random() * 6.28; p.sp = 0.4 + Math.random() * 0.8; }
    function initStar(p) { p.x = Math.random(); p.y = Math.pow(Math.random(), 1.4) * 0.55; p.r = Math.random() < 0.1 ? 1.6 : 0.8 + Math.random() * 0.6; p.ph = Math.random() * 6.28; p.sp = 0.6 + Math.random() * 1.8; }
    var rain = pool(RAIN_N, initRain), snow = pool(SNOW_N, initSnow), petals = pool(PETAL_N, initPetal);
    var dust = pool(DUST_N, initDust), flies = pool(FLY_N, initFly), stars = pool(STAR_N, initStar);

    function count(n, w) { var k = CAPS[quality] / 1400; return Math.floor(n * k * clamp(w, 0, 1)); }
    function sceneToScreen(st, nx, ny, v) {
      var vw = st.view; if (!vw) return [nx * W, ny * H];
      return [vw.x + nx * vw.w + (st.offsetX || 0) * (v - 1), vw.y + ny * vw.h];
    }

    var api = {
      setWeather: function (name, o) {
        if (NAMES.indexOf(name) < 0) return;
        weather = name;
        if (o && o.immediate) NAMES.forEach(function (n) { wW[n] = n === name ? 1 : 0; });
      },
      setSeason: function (hint) { if (SEASON_COLORS[hint]) season = hint; },
      setTime: function (name, o) {
        if (TIMES.indexOf(name) < 0) return;
        time = name;
        if (o && o.immediate) TIMES.forEach(function (n) { tW[n] = n === name ? 1 : 0; });
      },
      resize: function (w, h, d) { W = w; H = h; dpr = d || dpr; },
      setQuality: function (q) { quality = clamp(q | 0, 0, 2); },
      getGrading: function (tn, wn) {
        var tt = TIME[tn] || TIME.day, ww = WEATHER[wn] || WEATHER.sunny;
        return { filter: '', tint: rgba(ww.tint), vignette: clamp(tt.vignette + ww.vig, 0.1, 0.62) };
      },
      update: function (dt, st) {
        st = st || {};
        var rm = st.reducedMotion ? 0.5 : 1;
        dt *= rm; t += dt;
        NAMES.forEach(function (n) { wW[n] = damp(wW[n], n === weather ? 1 : 0, 1.6, dt / rm); });
        TIMES.forEach(function (n) { tW[n] = damp(tW[n], n === time ? 1 : 0, 1.8, dt / rm); });
        // 视差：底图位移增量 × 层速度
        var off = st.offsetX || 0, d = lastOff == null ? 0 : off - lastOff; lastOff = off;
        var i, p, nR = count(RAIN_N, wW.rain + wW.storm), nS = count(SNOW_N, wW.snow), nP = count(PETAL_N, wW.petals);
        var wind = 40 + wW.storm * 160 + Math.sin(t * 0.3) * 25;
        for (i = 0; i < nR; i++) {
          p = rain[i]; p.x += (wind * 2.2 + 0) * dt * (0.5 + p.z) + d * (2.2 + p.z * 0.8); p.y += p.v * dt;
          if (p.y > H + 30 || p.x > W * 1.2 || p.x < -W * 0.2) initRain(p, false);
        }
        for (i = 0; i < nS; i++) {
          p = snow[i]; p.ph += dt; p.x += (Math.sin(p.ph) * 18 + wind * 0.4) * dt + d * (1.6 + p.z * 1.2); p.y += p.v * dt;
          if (p.y > H + 10) initSnow(p, false);
          if (p.x > W + 10) p.x -= W + 20; else if (p.x < -10) p.x += W + 20;
        }
        for (i = 0; i < nP; i++) {
          p = petals[i]; p.ph += dt * 1.3; p.rot += p.vr * dt;
          p.x += (Math.sin(p.ph) * 40 + wind * 0.9) * dt + d * (2.2 + p.z * 0.8); p.y += (p.v + Math.cos(p.ph * 0.7) * 12) * dt;
          if (p.y > H + 20) initPetal(p, false);
          if (p.x > W + 30) p.x -= W + 60; else if (p.x < -30) p.x += W + 60;
        }
        for (i = 0; i < DUST_N; i++) {
          p = dust[i]; p.x += p.vx * dt + d * 1.5; p.y += p.vy * dt;
          if (p.y < -10) p.y = H + 5; if (p.x > W + 10) p.x -= W + 20; else if (p.x < -10) p.x += W + 20;
        }
        for (i = 0; i < FLY_N; i++) {
          p = flies[i]; p.ph += dt * p.sp; p.x += Math.cos(p.ph * 0.7) * 14 * dt + d * 1.6; p.y += Math.sin(p.ph) * 9 * dt;
          if (p.x > W + 10) p.x -= W + 20; else if (p.x < -10) p.x += W + 20;
        }
        // 雷雨闪电：4–10s 随机间隔，双峰闪白
        if (wW.storm > 0.5) {
          nextFlash -= dt;
          if (nextFlash <= 0) { flashT = 0.0001; nextFlash = 4 + Math.random() * 6; }
        }
        if (flashT > 0) {
          flashT += dt;
          var a = flashT < 0.08 ? flashT / 0.08 : flashT < 0.18 ? 1 - (flashT - 0.08) / 0.1 * 0.8 : flashT < 0.26 ? 0.2 + (flashT - 0.18) / 0.08 * 0.7 : Math.max(0, 0.9 - (flashT - 0.26) / 0.45);
          flash = a * wW.storm;
          if (flashT > 0.75) { flashT = 0; flash = 0; }
        }
      },
      draw: function (ctx, st) {
        st = st || {};
        var i, p, ae = st.audioEnergy || 0;
        var night = tW.night, cloudy = clamp(wW.rain + wW.storm + wW.fog * 0.8, 0, 1);
        var sunLit = (1 - night) * (1 - cloudy);
        var scene = st.scene || {};
        ctx.save();
        // ---- Layer 2：中景氛围 ----
        // 夜晚星幕提亮 + 星空
        if (night > 0.02) {
          ctx.globalCompositeOperation = 'screen';
          var gs = ctx.createLinearGradient(0, 0, 0, H * 0.6);
          gs.addColorStop(0, 'rgba(68,104,196,' + (0.16 * night).toFixed(3) + ')');
          gs.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = gs; ctx.fillRect(0, 0, W, H * 0.6);
          var sa = night * (1 - cloudy * 0.85);
          if (sa > 0.02) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = '#ffffff';
            var so = (st.offsetX || 0) * 0.6;
            for (i = 0; i < STAR_N; i++) {
              p = stars[i];
              var x = ((p.x * W + so) % W + W) % W;
              ctx.globalAlpha = sa * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * p.sp + p.ph)));
              ctx.fillRect(x, p.y * H, p.r, p.r);
            }
            ctx.globalAlpha = 1;
          }
        }
        // 晴天丁达尔光束（中景视差 1.5）
        var rayA = wW.sunny * sunLit * (quality > 0 ? 1 : 0.5);
        if (rayA > 0.02 && scene.sun) {
          var sp = sceneToScreen(st, scene.sun[0], scene.sun[1], 1.5);
          ctx.globalCompositeOperation = 'screen';
          ctx.translate(sp[0], sp[1]);
          var nr = quality === 0 ? 2 : 4;
          for (i = 0; i < nr; i++) {
            var ang = 0.55 + i * 0.22 + Math.sin(t * 0.07 + i) * 0.04;
            ctx.rotate(ang);
            var len = Math.max(W, H) * 1.3, wd = 60 + i * 30;
            var gr = ctx.createLinearGradient(0, 0, len, 0);
            var al = (0.10 + 0.04 * Math.sin(t * 0.4 + i * 1.7)) * rayA;
            gr.addColorStop(0, 'rgba(255,246,220,' + al.toFixed(3) + ')');
            gr.addColorStop(1, 'rgba(255,246,220,0)');
            ctx.fillStyle = gr;
            ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(len, -wd); ctx.lineTo(len, wd); ctx.closePath(); ctx.fill();
            ctx.rotate(-ang);
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        // 场景灯火暖晕（夜晚 + 黄昏少量），带呼吸与音频联动
        var lightA = clamp(night + tW.dusk * 0.35, 0, 1);
        if (lightA > 0.02 && scene.lights && scene.lights.length) {
          ctx.globalCompositeOperation = 'lighter';
          for (i = 0; i < scene.lights.length; i++) {
            var lp = sceneToScreen(st, scene.lights[i][0], scene.lights[i][1], 1);
            var br = 0.92 + 0.08 * Math.sin(t * 1.3 + i * 2.1) + ae * 0.15;
            var rr = Math.min(W, H) * 0.09 * br;
            ctx.globalAlpha = 0.42 * lightA * br;
            ctx.drawImage(glowSprite, lp[0] - rr, lp[1] - rr, rr * 2, rr * 2);
          }
          ctx.globalAlpha = 1;
        }
        // 雾带（雾为主，雨雪带少量），多层不同速度
        var fogA = clamp(wW.fog + (wW.rain + wW.storm) * 0.35 + wW.snow * 0.3, 0, 1.2);
        if (fogA > 0.02) {
          ctx.globalCompositeOperation = 'source-over';
          var layers = quality === 0 ? 2 : quality === 1 ? 3 : 5;
          for (i = 0; i < layers; i++) {
            var v = 1.4 + i * 0.3, sc = (1.6 + i * 0.35);
            var tw = fogTex.width * sc * (W / 1280), th = fogTex.height * sc * (H / 720) * 1.4;
            var ox = (((t * (8 + i * 6) + (st.offsetX || 0) * v) % tw) + tw) % tw;
            var y = H * (0.30 + i * 0.12) - th / 2;
            ctx.globalAlpha = clamp(fogA * (0.55 - i * 0.05), 0, 0.8);
            for (var x0 = ox - tw; x0 < W; x0 += tw) {
              var dx0 = Math.round(x0), dx1 = Math.round(x0 + tw);
              if (dx1 > dx0) ctx.drawImage(fogTex, dx0, y, dx1 - dx0, th);
            }
          }
          ctx.globalAlpha = 1;
        }
        // ---- Layer 3：前景粒子 ----
        ctx.globalCompositeOperation = 'source-over';
        var nR = count(RAIN_N, wW.rain + wW.storm);
        if (nR > 0) {
          var slant = 0.18 + wW.storm * 0.28;
          for (var layer = 0; layer < 2; layer++) {
            ctx.beginPath();
            for (i = layer; i < nR; i += 2) {
              p = rain[i];
              ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.len * slant, p.y - p.len);
            }
            ctx.strokeStyle = layer ? 'rgba(220,235,255,0.42)' : 'rgba(200,220,245,0.22)';
            ctx.lineWidth = layer ? 1.4 : 0.8;
            ctx.stroke();
          }
        }
        var nS = count(SNOW_N, wW.snow);
        if (nS > 0) {
          ctx.fillStyle = 'rgba(255,255,255,0.85)';
          ctx.beginPath();
          for (i = 0; i < nS; i++) { p = snow[i]; ctx.moveTo(p.x + p.r, p.y); ctx.arc(p.x, p.y, p.r, 0, 6.2832); }
          ctx.fill();
        }
        var nP = count(PETAL_N, wW.petals);
        if (nP > 0) {
          var cols = SEASON_COLORS[season] || SEASON_COLORS.sakura;
          for (i = 0; i < nP; i++) {
            p = petals[i];
            var c = Math.cos(p.rot), s = Math.sin(p.rot), fl = 0.35 + 0.65 * Math.abs(Math.sin(p.ph * 1.7));
            ctx.setTransform(dpr * c * fl, dpr * s * fl, -dpr * s, dpr * c, dpr * p.x, dpr * p.y);
            ctx.fillStyle = cols[p.c];
            ctx.globalAlpha = 0.85;
            ctx.beginPath(); ctx.ellipse(0, 0, p.s, p.s * 0.55, 0, 0, 6.2832); ctx.fill();
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.globalAlpha = 1;
        }
        // 晴天浮尘光点
        var dA = wW.sunny * (1 - night) * 0.8 + wW.petals * 0.3;
        if (dA > 0.02) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = '#fff6d8';
          var nD = count(DUST_N, 1) || 20;
          for (i = 0; i < nD; i++) {
            p = dust[i];
            ctx.globalAlpha = dA * (0.25 + 0.35 * Math.sin(t * 1.1 + p.ph) * Math.sin(t * 1.1 + p.ph));
            var r2 = 1 + p.z * 1.6;
            ctx.fillRect(p.x, p.y, r2, r2);
          }
          ctx.globalAlpha = 1;
        }
        // 夜间流萤
        var fA = night * (1 - cloudy) * (scene.fireflyY ? 1 : 0);
        if (fA > 0.02) {
          ctx.globalCompositeOperation = 'lighter';
          for (i = 0; i < FLY_N; i++) {
            p = flies[i];
            ctx.globalAlpha = fA * (0.3 + 0.7 * Math.max(0, Math.sin(t * 1.6 * p.sp + p.ph))) * (0.8 + ae * 0.4);
            ctx.drawImage(flySprite, p.x - 6, p.y - 6, 12, 12);
          }
          ctx.globalAlpha = 1;
        }
        // ---- Layer 4：天气色罩 → 雷雨压云/闪电 → 主光晕 → 暗角 ----
        ctx.globalCompositeOperation = 'source-over';
        NAMES.forEach(function (n) {
          var k = wW[n]; if (k < 0.01) return;
          ctx.fillStyle = rgba(WEATHER[n].tint, k);
          ctx.fillRect(0, 0, W, H);
        });
        if (wW.storm > 0.02) {
          var gc = ctx.createLinearGradient(0, 0, 0, H * 0.5);
          gc.addColorStop(0, 'rgba(12,18,32,' + (0.45 * wW.storm).toFixed(3) + ')');
          gc.addColorStop(1, 'rgba(12,18,32,0)');
          ctx.fillStyle = gc; ctx.fillRect(0, 0, W, H * 0.5);
        }
        if (flash > 0.01) {
          ctx.fillStyle = 'rgba(226,242,255,' + (0.42 * flash).toFixed(3) + ')';
          ctx.fillRect(0, 0, W, H);
          var gf = ctx.createLinearGradient(0, 0, 0, H * 0.4);
          gf.addColorStop(0, 'rgba(235,245,255,' + (0.5 * flash).toFixed(3) + ')');
          gf.addColorStop(1, 'rgba(235,245,255,0)');
          ctx.fillStyle = gf; ctx.fillRect(0, 0, W, H * 0.4);
        }
        if (scene.sun) {
          var sp2 = sceneToScreen(st, scene.sun[0], scene.sun[1], 1.2);
          var glowK = (1 - cloudy * 0.7) * (1 + wW.fog * 0.45) * (1 + ae * 0.2);
          ctx.globalCompositeOperation = 'screen';
          TIMES.forEach(function (n) {
            var k = tW[n]; if (k < 0.01) return;
            var gcol = TIME[n].glow, R = Math.max(W, H) * 0.55;
            var rg = ctx.createRadialGradient(sp2[0], sp2[1], 0, sp2[0], sp2[1], R);
            rg.addColorStop(0, rgba(gcol, k * glowK));
            rg.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
          });
        }
        var vig = 0;
        TIMES.forEach(function (n) { vig += TIME[n].vignette * tW[n]; });
        NAMES.forEach(function (n) { vig += WEATHER[n].vig * wW[n]; });
        vig = clamp(vig, 0.10, 0.62);
        ctx.globalCompositeOperation = 'source-over';
        var vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.62);
        vg.addColorStop(0, 'rgba(6,10,20,0)');
        vg.addColorStop(1, 'rgba(6,10,20,' + vig.toFixed(3) + ')');
        ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
        ctx.restore();
      },
      /** 调试/验收：当前活跃粒子数 */
      stats: function () {
        return { rain: count(RAIN_N, wW.rain + wW.storm), snow: count(SNOW_N, wW.snow), petals: count(PETAL_N, wW.petals), pools: RAIN_N + SNOW_N + PETAL_N + DUST_N + FLY_N + STAR_N };
      },
      destroy: function () { rain = snow = petals = dust = flies = stars = []; }
    };
    api.isFallback = true;
    return api;
  };
})();
