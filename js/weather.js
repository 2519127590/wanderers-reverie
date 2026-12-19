/* 幻境行记 · 天气与氛围特效模块（经典脚本，挂 window.HJ.createWeather）
 * 负责人：天气特效师
 * 设计依据：任务书.md R2/R4/R5/R12/R13 & §5，docs/01_美术设定.md §2.2 / §3.1–§3.7
 * 特点：
 *   - 纯 Canvas 2D 程序化实现，零外部图片/库，不触碰业务 DOM
 *   - 6 种天气（sunny/rain/storm/snow/fog/petals）× 4 时段（dawn/day/dusk/night）柔和过渡（1.5–3s）
 *   - 3 层清晰视差：星空 0.55 / 场景灯火锚点 1.0 / 中景云影光束雾带 1.4–1.85 / 前景粒子 2.2–3.0
 *   - 6 场景季节定制精灵（樱瓣/五角枫叶/蒲公英绒球/仙岛光尘/极光冰晶/海风轻羽）
 *   - 场景专属氛围：碧海灯塔夜间旋转光柱、星落冰湖极光微脉动、云上仙岛灵树光晕、水面波光与雨点涟漪
 *   - 固定粒子池一次性预分配并全程复用，严格遵守高/中/低三档上限（1400 / 800 / 400），挂机零增长
 */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});

  var WEATHERS = ['sunny', 'rain', 'storm', 'snow', 'fog', 'petals'];
  var TIMES = ['dawn', 'day', 'dusk', 'night'];
  var CAPS = [400, 800, 1400]; // 低 / 中 / 高画质粒子硬上限（R12）

  // 独立使用兜底表（主工程会先加载 grading.js，优先走 HJ.grading）
  var FALLBACK_TIME = {
    dawn:  { glow: [255, 222, 208, 0.36], vignette: 0.18 },
    day:   { glow: [255, 250, 232, 0.30], vignette: 0.12 },
    dusk:  { glow: [255, 182, 92, 0.46],  vignette: 0.26 },
    night: { glow: [130, 178, 255, 0.22], vignette: 0.38 }
  };
  var FALLBACK_WEATHER = {
    sunny:  { tint: [255, 244, 214, 0.05], vig: 0.00 },
    rain:   { tint: [62, 88, 122, 0.24],   vig: 0.10 },
    storm:  { tint: [24, 38, 62, 0.34],    vig: 0.18 },
    snow:   { tint: [206, 230, 252, 0.18], vig: 0.06 },
    fog:    { tint: [214, 226, 238, 0.28], vig: 0.04 },
    petals: { tint: [255, 224, 236, 0.06], vig: 0.00 }
  };

  // 6 种季节粒子定制色板（docs/01_美术设定.md §3.6）：[主色, 高光色, 阴影色]
  var SEASON_PALETTE = {
    sakura:    ['#FFB7D5', '#FFEBF4', '#E57AA6'],
    maple:     ['#EB5A28', '#F7A631', '#B52C1D'],
    dandelion: ['#FFFFFF', '#F3FCE8', '#FCEFA8'],
    lantern:   ['#FFF2BC', '#A8F2FF', '#F2C4FF'],
    snow:      ['#EBF9FF', '#9BFFEA', '#B8D4FF'],
    cloud:     ['#FFFFFF', '#D6F3FF', '#FFF4DA']
  };

  var TAU = Math.PI * 2;
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function damp(a, b, rate, dt) { return a + (b - a) * (1 - Math.exp(-rate * dt)); }
  function rgba(c, k) {
    var a = clamp(c[3] * (k == null ? 1 : k), 0, 1);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a.toFixed(4) + ')';
  }
  function makeRng(seed) {
    var s = seed >>> 0;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  // ---- 离屏程序化精灵缓存（零外部图片，热路径直接 drawImage） ----
  function makeRadialSprite(size, stops) {
    var c = makeCanvas(size, size);
    var g = c.getContext('2d');
    var half = size * 0.5;
    var gr = g.createRadialGradient(half, half, 0, half, half, half);
    for (var i = 0; i < stops.length; i++) gr.addColorStop(stops[i][0], stops[i][1]);
    g.fillStyle = gr;
    g.fillRect(0, 0, size, size);
    return c;
  }

  /** 无缝平铺雾带纹理（512×192，x±w 三联包裹消除一切接缝） */
  function makeMistTexture(w, h, seed, alphaMax, dark) {
    var c = makeCanvas(w, h);
    var g = c.getContext('2d');
    var rnd = makeRng(seed);
    var rgb = dark ? '16,24,42' : '255,255,255';
    var puffs = dark ? 24 : 38;
    for (var i = 0; i < puffs; i++) {
      var x = rnd() * w;
      var y = h * (0.34 + rnd() * 0.32);
      var rx = (dark ? 54 : 36) + rnd() * (dark ? 82 : 64);
      var maxRy = Math.min(y, h - y) * 0.92;
      var ry = Math.min(rx * (0.40 + rnd() * 0.22), maxRy);
      var al = alphaMax * (0.45 + rnd() * 0.55);
      for (var k = -1; k <= 1; k++) {
        g.save();
        g.translate(x + k * w, y);
        g.scale(1, ry / rx);
        var gr = g.createRadialGradient(0, 0, 0, 0, 0, rx);
        gr.addColorStop(0, 'rgba(' + rgb + ',' + al.toFixed(4) + ')');
        gr.addColorStop(0.52, 'rgba(' + rgb + ',' + (al * 0.42).toFixed(4) + ')');
        gr.addColorStop(1, 'rgba(' + rgb + ',0)');
        g.fillStyle = gr;
        g.beginPath();
        g.arc(0, 0, rx, 0, TAU);
        g.fill();
        g.restore();
      }
    }
    return c;
  }

  /** 按季节生成 3 个色相变体的 32×32 程序化精灵 */
  function makeSeasonSprites(season) {
    var pal = SEASON_PALETTE[season] || SEASON_PALETTE.sakura;
    var out = [];
    for (var idx = 0; idx < 3; idx++) {
      var c = makeCanvas(32, 32);
      var g = c.getContext('2d');
      var main = pal[idx];
      var hi = pal[(idx + 1) % 3];
      var sh = pal[(idx + 2) % 3];
      g.translate(16, 16);

      if (season === 'sakura') {
        // 樱花瓣：尖底 + 顶端轻柔心形缺口 + 粉白通透渐变
        var sg = g.createLinearGradient(0, -12, 0, 12);
        sg.addColorStop(0, hi);
        sg.addColorStop(0.55, main);
        sg.addColorStop(1, sh);
        g.fillStyle = sg;
        g.beginPath();
        g.moveTo(0, 12);
        g.bezierCurveTo(-11, 6, -12, -8, -4, -12);
        g.quadraticCurveTo(0, -7, 0, -7);
        g.quadraticCurveTo(0, -7, 4, -12);
        g.bezierCurveTo(12, -8, 11, 6, 0, 12);
        g.closePath();
        g.fill();
      } else if (season === 'maple') {
        // 五角枫叶剪影 + 暖红金渐变 + 细叶柄
        var mg = g.createRadialGradient(0, 2, 1, 0, 0, 13);
        mg.addColorStop(0, hi);
        mg.addColorStop(0.65, main);
        mg.addColorStop(1, sh);
        g.fillStyle = mg;
        g.beginPath();
        g.moveTo(0, 13);
        g.lineTo(-1, 8);
        g.lineTo(-8, 9);
        g.lineTo(-6, 4);
        g.lineTo(-13, 1);
        g.lineTo(-7, -2);
        g.lineTo(-9, -9);
        g.lineTo(-3, -6);
        g.lineTo(0, -14);
        g.lineTo(3, -6);
        g.lineTo(9, -9);
        g.lineTo(7, -2);
        g.lineTo(13, 1);
        g.lineTo(6, 4);
        g.lineTo(8, 9);
        g.lineTo(1, 8);
        g.closePath();
        g.fill();
      } else if (season === 'dandelion') {
        // 蒲公英绒毛球：柔光外晕 + 放射纤丝 + 微小种子芯
        var dg = g.createRadialGradient(0, 0, 0, 0, 0, 14);
        dg.addColorStop(0, 'rgba(255,255,255,0.95)');
        dg.addColorStop(0.45, 'rgba(246,252,235,0.45)');
        dg.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = dg;
        g.beginPath();
        g.arc(0, 0, 14, 0, TAU);
        g.fill();
        g.strokeStyle = main;
        g.globalAlpha = 0.72;
        g.lineWidth = 0.9;
        for (var r = 0; r < 10; r++) {
          var a = (r / 10) * TAU;
          g.beginPath();
          g.moveTo(0, 0);
          g.lineTo(Math.cos(a) * 10.5, Math.sin(a) * 10.5);
          g.stroke();
        }
        g.globalAlpha = 1;
        g.fillStyle = sh;
        g.beginPath();
        g.arc(0, 3, 1.8, 0, TAU);
        g.fill();
      } else if (season === 'lantern') {
        // 仙岛灵树光尘与微瓣：柔和发光菱形光斑
        var lg = g.createRadialGradient(0, 0, 0, 0, 0, 15);
        lg.addColorStop(0, '#FFFFFF');
        lg.addColorStop(0.28, main);
        lg.addColorStop(0.68, 'rgba(210,238,255,0.22)');
        lg.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = lg;
        g.beginPath();
        g.arc(0, 0, 15, 0, TAU);
        g.fill();
        g.fillStyle = '#FFFFFF';
        g.beginPath();
        g.moveTo(0, -7);
        g.quadraticCurveTo(2.5, 0, 0, 7);
        g.quadraticCurveTo(-2.5, 0, 0, -7);
        g.fill();
      } else if (season === 'snow') {
        // 星落冰湖极光冰晶：六芒微闪晶星
        var ig = g.createRadialGradient(0, 0, 0, 0, 0, 14);
        ig.addColorStop(0, '#FFFFFF');
        ig.addColorStop(0.35, main);
        ig.addColorStop(1, 'rgba(155,255,234,0)');
        g.fillStyle = ig;
        g.beginPath();
        g.arc(0, 0, 14, 0, TAU);
        g.fill();
        g.strokeStyle = '#FFFFFF';
        g.lineWidth = 1.25;
        g.lineCap = 'round';
        for (var k = 0; k < 3; k++) {
          var ka = (k * Math.PI) / 3;
          g.beginPath();
          g.moveTo(-Math.cos(ka) * 9, -Math.sin(ka) * 9);
          g.lineTo(Math.cos(ka) * 9, Math.sin(ka) * 9);
          g.stroke();
        }
      } else {
        // 碧海云岛：海风轻羽与晴空白絮
        var cg = g.createLinearGradient(-12, -4, 12, 4);
        cg.addColorStop(0, hi);
        cg.addColorStop(0.55, main);
        cg.addColorStop(1, sh);
        g.fillStyle = cg;
        g.beginPath();
        g.moveTo(-13, 2);
        g.quadraticCurveTo(-2, -8, 13, -3);
        g.quadraticCurveTo(3, 7, -13, 2);
        g.closePath();
        g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.65)';
        g.lineWidth = 0.8;
        g.beginPath();
        g.moveTo(-11, 1.5);
        g.quadraticCurveTo(0, -2, 10, -2.5);
        g.stroke();
      }
      out.push(c);
    }
    return out;
  }

  // ---- 主工厂：window.HJ.createWeather ----
  HJ.createWeather = function (opts) {
    opts = opts || {};
    var W = Math.max(1, opts.width || (typeof window !== 'undefined' ? window.innerWidth : 1920));
    var H = Math.max(1, opts.height || (typeof window !== 'undefined' ? window.innerHeight : 1080));
    var dpr = opts.dpr || 1;
    var quality = clamp(opts.quality == null ? 2 : (opts.quality | 0), 0, 2);

    var weather = 'sunny';
    var time = 'day';
    var season = 'dandelion';
    var destroyed = false;

    // 天气与时段过渡权重（1.5–3s 柔和切换）
    var wW = { sunny: 1, rain: 0, storm: 0, snow: 0, fog: 0, petals: 0 };
    var tW = { dawn: 0, day: 1, dusk: 0, night: 0 };

    var t = 0;
    var lastOffX = null;
    var lastOffY = null;
    var gustPhase = 0;
    var gustStrength = 0;

    // 雷雨闪电状态机（间隔 4–10s 随机，双峰闪白 + 远景分叉电弧）
    var flash = 0;
    var flashT = 0;
    var nextFlash = 4.5 + Math.random() * 5.0;
    var boltX = 0.5;
    var boltSeed = 1;
    var boltPts = new Array(10);
    for (var bi = 0; bi < 10; bi++) boltPts[bi] = { x: 0, y: 0, bx: 0, by: 0, hasBranch: false };
    var lightningListeners = [];

    // 偶发流星（晴朗夜晚点缀，复用单对象）
    var meteor = { active: false, x: 0, y: 0, vx: 0, vy: 0, age: 0, life: 0.7, next: 9 + Math.random() * 8 };

    // 预生成所有离屏精灵（只分配一次）
    var sprites = {
      warmGlow: makeRadialSprite(96, [
        [0, 'rgba(255,232,174,1)'],
        [0.24, 'rgba(255,200,118,0.62)'],
        [0.58, 'rgba(255,168,82,0.18)'],
        [1, 'rgba(255,150,60,0)']
      ]),
      coolGlow: makeRadialSprite(96, [
        [0, 'rgba(216,255,244,1)'],
        [0.26, 'rgba(130,240,224,0.58)'],
        [0.62, 'rgba(116,184,255,0.16)'],
        [1, 'rgba(90,150,255,0)']
      ]),
      fireflyWarm: makeRadialSprite(32, [
        [0, 'rgba(255,255,224,1)'],
        [0.28, 'rgba(222,255,146,0.72)'],
        [0.65, 'rgba(182,238,108,0.18)'],
        [1, 'rgba(150,220,90,0)']
      ]),
      fireflyCool: makeRadialSprite(32, [
        [0, 'rgba(240,255,255,1)'],
        [0.28, 'rgba(146,248,236,0.72)'],
        [0.65, 'rgba(128,196,255,0.18)'],
        [1, 'rgba(100,170,255,0)']
      ]),
      dust: makeRadialSprite(24, [
        [0, 'rgba(255,252,236,1)'],
        [0.38, 'rgba(255,242,202,0.45)'],
        [1, 'rgba(255,235,180,0)']
      ]),
      snowBokeh: makeRadialSprite(32, [
        [0, 'rgba(255,255,255,0.96)'],
        [0.42, 'rgba(236,248,255,0.62)'],
        [0.78, 'rgba(220,238,255,0.16)'],
        [1, 'rgba(220,238,255,0)']
      ]),
      fogTex: makeMistTexture(512, 192, 4219, 0.21, false),
      cloudShadow: makeMistTexture(512, 192, 9137, 0.14, true),
      seasons: {}
    };
    var seasonKeys = Object.keys(SEASON_PALETTE);
    for (var sk = 0; sk < seasonKeys.length; sk++) {
      sprites.seasons[seasonKeys[sk]] = makeSeasonSprites(seasonKeys[sk]);
    }

    // ---- 固定容量粒子池（一次性预分配，运行中零 push/splice，防内存泄漏） ----
    var RAIN_MAX = 900;
    var RIPPLE_MAX = 36;
    var SNOW_MAX = 520;
    var PETAL_MAX = 240;
    var DUST_MAX = 96;
    var FLY_MAX = 48;
    var STAR_MAX = 200;
    var GLINT_MAX = 34;

    function allocPool(n, initFn) {
      var arr = new Array(n);
      for (var i = 0; i < n; i++) {
        arr[i] = {};
        initFn(arr[i], true, i);
      }
      return arr;
    }

    function initRain(p, any) {
      p.z = Math.random(); // 0=远景细雨, 1=近景粗雨
      p.x = Math.random() * W * 1.45 - W * 0.22;
      p.y = any ? Math.random() * H : -28 - Math.random() * H * 0.22;
      p.len = 15 + p.z * 34;
      p.v = 840 + p.z * 920;
      p.par = 1.45 + p.z * 1.50; // 1.45 ~ 2.95 视差
      p.a = 0.22 + p.z * 0.38;
    }

    function initRipple(p, any) {
      p.nx = 0.06 + Math.random() * 0.88;
      p.ny = Math.random(); // 在当前场景 waterY 或地面带内映射
      p.age = any ? Math.random() * 0.9 : 0;
      p.life = 0.55 + Math.random() * 0.55;
      p.maxR = 10 + Math.random() * 18;
      p.splashH = 4 + Math.random() * 6;
    }

    function initSnow(p, any) {
      p.z = Math.random();
      p.x = Math.random() * W;
      p.y = any ? Math.random() * H : -14 - Math.random() * 40;
      p.r = 1.15 + p.z * 3.4;
      p.v = 26 + p.z * 78;
      p.ph = Math.random() * TAU;
      p.freq = 0.6 + Math.random() * 1.1;
      p.amp = 12 + (1 - p.z * 0.4) * 26;
      p.par = 1.45 + p.z * 1.50;
      p.a = 0.42 + p.z * 0.52;
    }

    function initPetal(p, any) {
      p.z = Math.random();
      p.x = Math.random() * W * 1.25 - W * 0.12;
      p.y = any ? Math.random() * H : -26 - Math.random() * 70;
      p.size = 7 + p.z * 12;
      p.vy = 22 + p.z * 46;
      p.vx = 18 + p.z * 36;
      p.rot = Math.random() * TAU;
      p.vr = (Math.random() - 0.5) * 3.2;
      p.flip = Math.random() * TAU;
      p.vflip = 1.4 + Math.random() * 2.4;
      p.ph = Math.random() * TAU;
      p.ci = (Math.random() * 3) | 0;
      p.par = 1.65 + p.z * 1.35; // 1.65 ~ 3.0
    }

    function initDust(p) {
      p.z = Math.random();
      p.x = Math.random() * W;
      p.y = Math.random() * H;
      p.r = 2.0 + p.z * 4.5;
      p.vx = (Math.random() - 0.35) * 10;
      p.vy = -3 - Math.random() * 9;
      p.ph = Math.random() * TAU;
      p.sp = 0.55 + Math.random() * 1.1;
      p.par = 1.45 + p.z * 1.0;
    }

    function initFly(p) {
      p.z = Math.random();
      p.x = Math.random() * W;
      p.ny = Math.random(); // 映射到 scene.fireflyY
      p.y = H * (0.52 + p.ny * 0.38);
      p.ph = Math.random() * TAU;
      p.sp = 0.45 + Math.random() * 0.95;
      p.drift = (Math.random() - 0.5) * 0.6;
      p.r = 4.5 + p.z * 5.5;
      p.par = 1.55 + p.z * 0.9;
    }

    function initStar(p) {
      p.x = Math.random();
      p.y = Math.pow(Math.random(), 1.45) * 0.56;
      p.r = Math.random() < 0.12 ? 1.85 : 0.75 + Math.random() * 0.85;
      p.ph = Math.random() * TAU;
      p.sp = 0.55 + Math.random() * 1.9;
      p.tint = Math.random() < 0.25 ? '#CFE6FF' : Math.random() < 0.22 ? '#FFF1D0' : '#FFFFFF';
      p.sparkle = p.r > 1.65;
    }

    function initGlint(p) {
      p.nx = 0.05 + Math.random() * 0.90;
      p.ny = Math.random();
      p.ph = Math.random() * TAU;
      p.sp = 1.2 + Math.random() * 2.2;
      p.len = 6 + Math.random() * 16;
    }

    var rainPool = allocPool(RAIN_MAX, initRain);
    var ripplePool = allocPool(RIPPLE_MAX, initRipple);
    var snowPool = allocPool(SNOW_MAX, initSnow);
    var petalPool = allocPool(PETAL_MAX, initPetal);
    var dustPool = allocPool(DUST_MAX, initDust);
    var flyPool = allocPool(FLY_MAX, initFly);
    var starPool = allocPool(STAR_MAX, initStar);
    var glintPool = allocPool(GLINT_MAX, initGlint);

    var POOLS_TOTAL = RAIN_MAX + RIPPLE_MAX + SNOW_MAX + PETAL_MAX + DUST_MAX + FLY_MAX + STAR_MAX + GLINT_MAX;

    var DEFAULT_SCENE = { id: '', sun: [0.22, 0.18], fireflyY: [0.56, 0.88], waterY: null, lights: [] };
    var counts = { rain: 0, ripples: 0, snow: 0, petals: 0, dust: 0, flies: 0, stars: 0, glints: 0, active: 0 };

    function computeCounts(scene) {
      var cap = CAPS[quality];
      var qScale = cap / 1400;
      var rainW = clamp(wW.rain * 0.86 + wW.storm * 1.0, 0, 1);
      var cloudy = clamp(wW.rain + wW.storm + wW.fog * 0.75, 0, 1);
      var night = tW.night;

      var cRain = Math.floor(RAIN_MAX * qScale * rainW);
      var cRip = quality === 0 ? 0 : Math.floor((quality === 1 ? 16 : RIPPLE_MAX) * clamp(wW.rain + wW.storm, 0, 1));
      var cSnow = Math.floor(SNOW_MAX * qScale * clamp(wW.snow, 0, 1));
      var cPetal = Math.floor(PETAL_MAX * qScale * clamp(wW.petals, 0, 1));
      var dustW = clamp(wW.sunny * (1 - night * 0.7) + wW.petals * 0.35 + tW.dawn * 0.2 + tW.dusk * 0.25, 0, 1);
      var cDust = Math.floor(DUST_MAX * qScale * dustW);
      var flyW = (scene && scene.fireflyY) ? clamp((night + tW.dusk * 0.28) * (1 - cloudy * 0.85) * (1 - wW.snow * 0.65), 0, 1) : 0;
      var cFly = Math.floor(FLY_MAX * qScale * flyW);

      // 过渡期双重天气叠加时按比例限流，保证总粒子数绝不超过 CAPS[quality]
      var sum = cRain + cRip + cSnow + cPetal + cDust + cFly;
      if (sum > cap && sum > 0) {
        var ratio = cap / sum;
        cRain = Math.floor(cRain * ratio);
        cRip = Math.floor(cRip * ratio);
        cSnow = Math.floor(cSnow * ratio);
        cPetal = Math.floor(cPetal * ratio);
        cDust = Math.floor(cDust * ratio);
        cFly = Math.floor(cFly * ratio);
        sum = cRain + cRip + cSnow + cPetal + cDust + cFly;
      }

      var starW = clamp(night * (1 - cloudy * 0.86), 0, 1);
      counts.rain = cRain;
      counts.ripples = cRip;
      counts.snow = cSnow;
      counts.petals = cPetal;
      counts.dust = cDust;
      counts.flies = cFly;
      counts.stars = starW > 0.02 ? Math.floor(STAR_MAX * (quality === 0 ? 0.32 : quality === 1 ? 0.62 : 1)) : 0;
      counts.glints = (scene && scene.waterY && quality > 0) ? Math.floor(GLINT_MAX * (quality === 1 ? 0.55 : 1)) : 0;
      counts.active = sum;
    }

    function buildBolt(bx) {
      boltX = bx;
      boltSeed = (boltSeed * 1103515245 + 12345) & 0x7fffffff;
      var rnd = makeRng(boltSeed);
      var cx = bx * W;
      var cy = -10;
      var stepY = (H * (0.28 + rnd() * 0.20)) / 9;
      for (var i = 0; i < 10; i++) {
        boltPts[i].x = cx;
        boltPts[i].y = cy;
        boltPts[i].hasBranch = i >= 2 && i <= 6 && rnd() < 0.42;
        if (boltPts[i].hasBranch) {
          var dir = rnd() < 0.5 ? -1 : 1;
          boltPts[i].bx = cx + dir * (28 + rnd() * 56);
          boltPts[i].by = cy + stepY * (1.2 + rnd() * 1.4);
        }
        cx += (rnd() - 0.5) * 44;
        cy += stepY;
      }
    }

    function fireLightning() {
      flashT = 0.0001;
      buildBolt(0.16 + Math.random() * 0.68);
      nextFlash = 4.0 + Math.random() * 6.0;
      for (var i = 0; i < lightningListeners.length; i++) {
        try { lightningListeners[i](boltX); } catch (e) { /* 忽略外部回调异常 */ }
      }
    }

    function resolveOffset(st) {
      if (st.offsetX != null) return [st.offsetX, st.offsetY || 0];
      return [-(st.camX || 0) * W * 0.12, -(st.camY || 0) * H * 0.06];
    }

    function sceneToScreen(st, nx, ny, par) {
      var vw = st.view;
      var off = resolveOffset(st);
      if (!vw || !vw.w) {
        return [nx * W + off[0] * (par - 1), ny * H + off[1] * (par - 1)];
      }
      return [
        vw.x + nx * vw.w + off[0] * (par - 1),
        vw.y + ny * vw.h + off[1] * (par - 1)
      ];
    }

    function getTimeTable(name) {
      if (HJ.grading && HJ.grading.TIME && HJ.grading.TIME[name]) return HJ.grading.TIME[name];
      return FALLBACK_TIME[name] || FALLBACK_TIME.day;
    }

    function getWeatherTable(name) {
      if (HJ.grading && HJ.grading.WEATHER && HJ.grading.WEATHER[name]) return HJ.grading.WEATHER[name];
      return FALLBACK_WEATHER[name] || FALLBACK_WEATHER.sunny;
    }

    // ---- 对外接口（完整对齐任务书 §5 与 main.js） ----
    var api = {
      setWeather: function (name, o) {
        if (destroyed || WEATHERS.indexOf(name) < 0) return;
        weather = name;
        if (o && o.immediate) {
          for (var i = 0; i < WEATHERS.length; i++) wW[WEATHERS[i]] = WEATHERS[i] === name ? 1 : 0;
        }
      },

      setSeason: function (colorHint) {
        if (destroyed) return;
        if (SEASON_PALETTE[colorHint]) season = colorHint;
      },

      setTime: function (timeName, o) {
        if (destroyed || TIMES.indexOf(timeName) < 0) return;
        time = timeName;
        if (o && o.immediate) {
          for (var i = 0; i < TIMES.length; i++) tW[TIMES[i]] = TIMES[i] === timeName ? 1 : 0;
        }
      },

      resize: function (w, h, newDpr) {
        if (destroyed) return;
        var oldW = W, oldH = H;
        W = Math.max(1, w || W);
        H = Math.max(1, h || H);
        if (newDpr) dpr = newDpr;
        if (oldW > 0 && oldH > 0 && (oldW !== W || oldH !== H)) {
          var sx = W / oldW, sy = H / oldH;
          var i;
          for (i = 0; i < RAIN_MAX; i++) { rainPool[i].x *= sx; rainPool[i].y *= sy; }
          for (i = 0; i < SNOW_MAX; i++) { snowPool[i].x *= sx; snowPool[i].y *= sy; }
          for (i = 0; i < PETAL_MAX; i++) { petalPool[i].x *= sx; petalPool[i].y *= sy; }
          for (i = 0; i < DUST_MAX; i++) { dustPool[i].x *= sx; dustPool[i].y *= sy; }
          for (i = 0; i < FLY_MAX; i++) { flyPool[i].x *= sx; flyPool[i].y *= sy; }
        }
      },

      setQuality: function (q) {
        if (destroyed) return;
        quality = clamp(q | 0, 0, 2);
      },

      getGrading: function (timeName, weatherName, sceneId) {
        var tn = timeName || time;
        var wn = weatherName || weather;
        if (HJ.grading && typeof HJ.grading.getGrading === 'function') {
          return HJ.grading.getGrading(tn, wn, sceneId);
        }
        var tt = getTimeTable(tn), ww = getWeatherTable(wn);
        return {
          filter: '',
          tint: rgba(ww.tint, 1),
          vignette: clamp(tt.vignette + ww.vig, 0.10, 0.62)
        };
      },

      triggerLightning: function () {
        if (destroyed) return;
        fireLightning();
      },

      onLightning: function (cb) {
        if (typeof cb === 'function') lightningListeners.push(cb);
      },

      update: function (dt, state) {
        if (destroyed) return;
        state = state || {};
        dt = clamp(dt || 0, 0, 0.1);
        var rm = state.reducedMotion ? 0.5 : 1;
        var mdt = dt * rm;
        t += mdt;

        // 1.5–3s 柔和权重过渡（不随 reducedMotion 变慢）
        var i;
        for (i = 0; i < WEATHERS.length; i++) {
          var wn = WEATHERS[i];
          wW[wn] = damp(wW[wn], wn === weather ? 1 : 0, 1.35, dt);
        }
        for (i = 0; i < TIMES.length; i++) {
          var tn = TIMES[i];
          tW[tn] = damp(tW[tn], tn === time ? 1 : 0, 1.55, dt);
        }

        // 阵风曲线（让雨、雪、花瓣有自然呼吸起伏）
        gustPhase += mdt * 0.42;
        gustStrength = 0.5 + 0.5 * Math.sin(gustPhase) * Math.cos(gustPhase * 0.47);
        var windBase = 34 + wW.storm * 195 + wW.rain * 38 + gustStrength * (28 + wW.storm * 80);

        // 相机视差增量
        var off = resolveOffset(state);
        var dOffX = lastOffX == null ? 0 : off[0] - lastOffX;
        var dOffY = lastOffY == null ? 0 : off[1] - lastOffY;
        lastOffX = off[0];
        lastOffY = off[1];

        var scene = state.scene || DEFAULT_SCENE;
        if (state.season && SEASON_PALETTE[state.season]) season = state.season;
        computeCounts(scene);

        var p;
        // ---- 更新雨丝 ----
        var rainSpeedMul = 1 + wW.storm * 0.42;
        var slantVel = (140 + wW.storm * 360 + gustStrength * 85) * (wW.storm > 0.25 ? 1.15 : 0.82);
        for (i = 0; i < counts.rain; i++) {
          p = rainPool[i];
          p.x += slantVel * (0.55 + p.z * 0.65) * mdt + dOffX * p.par;
          p.y += p.v * rainSpeedMul * mdt + dOffY * (p.par * 0.35);
          if (p.y > H + 34 || p.x > W * 1.25 || p.x < -W * 0.25) {
            initRain(p, false);
          }
        }

        // ---- 更新雨滴涟漪 ----
        for (i = 0; i < counts.ripples; i++) {
          p = ripplePool[i];
          p.age += mdt * (1 + wW.storm * 0.35);
          if (p.age >= p.life) initRipple(p, false);
        }

        // ---- 更新雪花 ----
        for (i = 0; i < counts.snow; i++) {
          p = snowPool[i];
          p.ph += mdt * p.freq;
          var sway = Math.sin(p.ph) * p.amp + Math.cos(p.ph * 0.53) * 8;
          p.x += (sway + windBase * 0.42 * (0.5 + p.z * 0.6)) * mdt + dOffX * p.par;
          p.y += p.v * mdt + dOffY * (p.par * 0.4);
          if (p.y > H + 16) initSnow(p, false);
          if (p.x > W + 18) p.x -= W + 36;
          else if (p.x < -18) p.x += W + 36;
        }

        // ---- 更新季节花瓣/落叶/蒲公英/光尘 ----
        var isDandelion = season === 'dandelion';
        var isLantern = season === 'lantern';
        var isCloud = season === 'cloud';
        for (i = 0; i < counts.petals; i++) {
          p = petalPool[i];
          p.ph += mdt * (isCloud ? 1.0 : 1.35);
          p.rot += p.vr * mdt * (isLantern ? 0.4 : 1);
          p.flip += p.vflip * mdt;

          var swirlX = Math.sin(p.ph) * (isCloud ? 22 : 46) + Math.cos(p.ph * 0.61) * 18;
          var driftX = (isCloud ? windBase * 1.55 : windBase * 0.85) * (0.55 + p.z * 0.7);
          var fallY = p.vy;
          if (isDandelion) {
            fallY = p.vy * 0.34 - Math.sin(p.ph * 0.8) * 16 - gustStrength * 14;
          } else if (isLantern) {
            fallY = -p.vy * 0.42 + Math.cos(p.ph * 0.9) * 14;
          } else if (isCloud) {
            fallY = p.vy * 0.28 + Math.sin(p.ph * 1.1) * 12;
          } else {
            fallY = p.vy + Math.cos(p.ph * 0.75) * 15;
          }

          p.x += (swirlX + driftX) * mdt + dOffX * p.par;
          p.y += fallY * mdt + dOffY * (p.par * 0.45);

          if (isLantern) {
            if (p.y < -28) { initPetal(p, false); p.y = H + 20; }
            else if (p.y > H + 40) { initPetal(p, false); p.y = H + 10; }
          } else {
            if (p.y > H + 28) initPetal(p, false);
            else if (p.y < -60) p.y = H + 10;
          }
          if (p.x > W + 40) p.x -= W + 80;
          else if (p.x < -40) p.x += W + 80;
        }

        // ---- 更新晴天微尘光点 ----
        for (i = 0; i < counts.dust; i++) {
          p = dustPool[i];
          p.ph += mdt * p.sp;
          p.x += (p.vx + Math.sin(p.ph) * 8) * mdt + dOffX * p.par;
          p.y += (p.vy + Math.cos(p.ph * 0.7) * 4) * mdt + dOffY * (p.par * 0.35);
          if (p.y < -14) p.y = H + 12;
          else if (p.y > H + 14) p.y = -12;
          if (p.x > W + 14) p.x -= W + 28;
          else if (p.x < -14) p.x += W + 28;
        }

        // ---- 更新夜间流萤 ----
        var fyMin = (scene && scene.fireflyY) ? scene.fireflyY[0] * H : H * 0.54;
        var fyMax = (scene && scene.fireflyY) ? scene.fireflyY[1] * H : H * 0.90;
        for (i = 0; i < counts.flies; i++) {
          p = flyPool[i];
          p.ph += mdt * p.sp;
          p.x += (Math.cos(p.ph * 0.72) * 16 + p.drift * 14) * mdt + dOffX * p.par;
          p.y += Math.sin(p.ph * 1.15) * 11 * mdt + dOffY * (p.par * 0.4);
          if (p.y < fyMin) p.y = damp(p.y, fyMin + 12, 1.2, mdt);
          if (p.y > fyMax) p.y = damp(p.y, fyMax - 12, 1.2, mdt);
          if (p.x > W + 16) p.x -= W + 32;
          else if (p.x < -16) p.x += W + 32;
        }

        // ---- 雷雨随机闪电（4–10s 间隔，双峰闪白） ----
        if (wW.storm > 0.45) {
          nextFlash -= dt;
          if (nextFlash <= 0 && flashT === 0) fireLightning();
        }
        if (flashT > 0) {
          flashT += dt;
          var env;
          if (flashT < 0.06) env = flashT / 0.06;
          else if (flashT < 0.15) env = 1.0 - ((flashT - 0.06) / 0.09) * 0.78;
          else if (flashT < 0.22) env = 0.22 + ((flashT - 0.15) / 0.07) * 0.68;
          else env = Math.max(0, 0.90 - (flashT - 0.22) / 0.46);
          flash = env * Math.max(wW.storm, 0.25);
          if (flashT >= 0.70) { flashT = 0; flash = 0; }
        }

        // ---- 晴夜偶发流星（高/中画质） ----
        if (quality > 0 && tW.night > 0.6 && (wW.rain + wW.storm + wW.fog) < 0.35) {
          if (!meteor.active) {
            meteor.next -= mdt;
            if (meteor.next <= 0) {
              meteor.active = true;
              meteor.age = 0;
              meteor.life = 0.55 + Math.random() * 0.35;
              meteor.x = W * (0.20 + Math.random() * 0.65);
              meteor.y = H * (0.04 + Math.random() * 0.18);
              var dirM = Math.random() < 0.5 ? 1 : -1;
              meteor.vx = dirM * (360 + Math.random() * 240);
              meteor.vy = 160 + Math.random() * 110;
              meteor.next = 11 + Math.random() * 14;
            }
          } else {
            meteor.age += mdt;
            meteor.x += meteor.vx * mdt;
            meteor.y += meteor.vy * mdt;
            if (meteor.age >= meteor.life) meteor.active = false;
          }
        } else {
          meteor.active = false;
        }
      },

      draw: function (ctx, state) {
        if (destroyed || !ctx || W <= 0 || H <= 0) return;
        state = state || {};
        var curDpr = state.dpr || dpr || 1;
        var scene = state.scene || DEFAULT_SCENE;
        var sceneId = state.sceneId || scene.id || '';
        var ae = clamp(state.audioEnergy || 0, 0, 1);
        var off = resolveOffset(state);

        var night = tW.night;
        var dusk = tW.dusk;
        var dawn = tW.dawn;
        var cloudy = clamp(wW.rain + wW.storm + wW.fog * 0.78, 0, 1);
        var sunLit = clamp((1 - night * 0.92) * (1 - cloudy * 0.85), 0, 1);

        ctx.save();

        // ============================================================
        // Layer 2：中景氛围（星空、极光、云影、丁达尔光束、场景灯火、雾带）
        // ============================================================

        // 2.1 夜晚星幕提亮（防死黑）+ 星空 + 流星
        if (night > 0.02) {
          ctx.globalCompositeOperation = 'screen';
          var skyGrad = ctx.createLinearGradient(0, 0, 0, H * 0.62);
          var skyBoost = sceneId === 'lake' ? 0.10 : 0.16;
          skyGrad.addColorStop(0, 'rgba(68,104,196,' + (skyBoost * night).toFixed(4) + ')');
          skyGrad.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = skyGrad;
          ctx.fillRect(0, 0, W, H * 0.62);

          // 星落冰湖：极光轻柔呼吸脉动（与原图极光色相呼应）
          if (sceneId === 'lake' && quality > 0) {
            var aurA = night * (1 - cloudy * 0.7) * (0.065 + 0.03 * Math.sin(t * 0.65) + ae * 0.055);
            if (aurA > 0.005) {
              var ag = ctx.createRadialGradient(
                W * (0.50 + Math.sin(t * 0.18) * 0.06), H * 0.18, 0,
                W * 0.50, H * 0.22, Math.min(W * 0.48, H * 0.65)
              );
              ag.addColorStop(0, 'rgba(102,240,204,' + aurA.toFixed(4) + ')');
              ag.addColorStop(0.55, 'rgba(146,120,255,' + (aurA * 0.55).toFixed(4) + ')');
              ag.addColorStop(1, 'rgba(0,0,0,0)');
              ctx.fillStyle = ag;
              ctx.fillRect(0, 0, W, H);
            }
          }

          // 星空（视差 0.55：比远山更远）
          var starA = night * (1 - cloudy * 0.86);
          if (starA > 0.02 && counts.stars > 0) {
            ctx.globalCompositeOperation = 'lighter';
            var starOffX = off[0] * 0.55;
            var starOffY = off[1] * 0.35;
            for (var si = 0; si < counts.stars; si++) {
              var sp = starPool[si];
              var sx = (((sp.x * W + starOffX) % W) + W) % W;
              var sy = sp.y * H + starOffY;
              if (sy < -4 || sy > H * 0.65) continue;
              var tw = 0.34 + 0.66 * (0.5 + 0.5 * Math.sin(t * sp.sp + sp.ph));
              ctx.globalAlpha = starA * tw;
              ctx.fillStyle = sp.tint;
              ctx.fillRect(sx, sy, sp.r, sp.r);
              if (sp.sparkle && quality === 2 && tw > 0.72) {
                var arm = sp.r * 2.6;
                ctx.globalAlpha = starA * (tw - 0.65) * 1.1;
                ctx.fillRect(sx - arm * 0.5 + sp.r * 0.5, sy + sp.r * 0.35, arm, 0.75);
                ctx.fillRect(sx + sp.r * 0.35, sy - arm * 0.5 + sp.r * 0.5, 0.75, arm);
              }
            }
            ctx.globalAlpha = 1;
          }

          // 流星
          if (meteor.active) {
            var mp = meteor.age / meteor.life;
            var ma = Math.sin(mp * Math.PI) * night * 0.75;
            var tailX = meteor.x - meteor.vx * 0.14;
            var tailY = meteor.y - meteor.vy * 0.14;
            var mg = ctx.createLinearGradient(meteor.x, meteor.y, tailX, tailY);
            mg.addColorStop(0, 'rgba(245,252,255,' + ma.toFixed(3) + ')');
            mg.addColorStop(1, 'rgba(180,220,255,0)');
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = mg;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(meteor.x, meteor.y);
            ctx.lineTo(tailX, tailY);
            ctx.stroke();
          }
        }

        // 2.2 清晨低空冷粉晨雾 / 黄昏金橙侧边暮光
        if (dawn > 0.04) {
          ctx.globalCompositeOperation = 'screen';
          var dm = ctx.createLinearGradient(0, H * 0.52, 0, H);
          dm.addColorStop(0, 'rgba(255,214,230,0)');
          dm.addColorStop(1, 'rgba(220,236,255,' + (0.13 * dawn).toFixed(4) + ')');
          ctx.fillStyle = dm;
          ctx.fillRect(0, H * 0.52, W, H * 0.48);
        }
        if (dusk > 0.04) {
          ctx.globalCompositeOperation = 'screen';
          var dg = ctx.createLinearGradient(0, H * 0.12, W, H * 0.88);
          dg.addColorStop(0, 'rgba(255,176,92,' + (0.14 * dusk * (1 - cloudy * 0.6)).toFixed(4) + ')');
          dg.addColorStop(0.6, 'rgba(255,134,96,' + (0.05 * dusk).toFixed(4) + ')');
          dg.addColorStop(1, 'rgba(120,66,134,0)');
          ctx.fillStyle = dg;
          ctx.fillRect(0, 0, W, H);
        }

        // 2.3 晴天缓慢流动云影（中景视差 1.45，仅晴/落樱且非夜晚）
        var shadowA = (wW.sunny + wW.petals * 0.4) * sunLit * (quality > 0 ? 1 : 0);
        if (shadowA > 0.04) {
          ctx.globalCompositeOperation = 'multiply';
          var cTex = sprites.cloudShadow;
          for (var ci = 0; ci < 2; ci++) {
            var cScale = 2.0 + ci * 0.7;
            var ctw = cTex.width * cScale * (W / 1280);
            var cth = cTex.height * cScale * (H / 720) * 1.45;
            var cv = 1.42 + ci * 0.18;
            var cox = (((t * (7 + ci * 5) + off[0] * cv) % ctw) + ctw) % ctw;
            var cy = H * (0.48 + ci * 0.22) - cth * 0.5;
            ctx.globalAlpha = clamp(shadowA * (0.34 - ci * 0.08), 0, 0.36);
            for (var cx0 = cox - ctw; cx0 < W; cx0 += ctw) {
              var cd0 = Math.round(cx0), cd1 = Math.round(cx0 + ctw);
              if (cd1 > cd0) ctx.drawImage(cTex, cd0, cy, cd1 - cd0, cth);
            }
          }
          ctx.globalAlpha = 1;
        }

        // 2.4 晴天丁达尔光束（高/中画质开启，低画质关闭以保帧率，docs §3.7）
        var rayA = (wW.sunny + wW.petals * 0.42) * sunLit * (quality === 2 ? 1 : quality === 1 ? 0.75 : 0);
        if (rayA > 0.02 && scene.sun) {
          var sunPos = sceneToScreen(state, scene.sun[0], scene.sun[1], 1.52);
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.translate(sunPos[0], sunPos[1]);
          var rayR = Math.round(255);
          var rayG = Math.round(244 - dusk * 44 - dawn * 12);
          var rayB = Math.round(218 - dusk * 86 + dawn * 10);
          var rayCount = quality === 2 ? 5 : 3;
          var baseAng = scene.sun[0] > 0.5 ? 2.15 : 0.42;
          for (var ri = 0; ri < rayCount; ri++) {
            var ang = baseAng + ri * 0.19 + Math.sin(t * 0.08 + ri * 1.3) * 0.045;
            ctx.save();
            ctx.rotate(ang);
            var rLen = Math.max(W, H) * 1.35;
            var rWd = (46 + ri * 28) * (W / 1440);
            var rAl = (0.075 + 0.035 * Math.sin(t * 0.38 + ri * 1.9) + ae * 0.025) * rayA;
            var rGrad = ctx.createLinearGradient(0, 0, rLen, 0);
            rGrad.addColorStop(0, 'rgba(' + rayR + ',' + rayG + ',' + rayB + ',' + rAl.toFixed(4) + ')');
            rGrad.addColorStop(0.55, 'rgba(' + rayR + ',' + rayG + ',' + rayB + ',' + (rAl * 0.36).toFixed(4) + ')');
            rGrad.addColorStop(1, 'rgba(' + rayR + ',' + rayG + ',' + rayB + ',0)');
            ctx.fillStyle = rGrad;
            ctx.beginPath();
            ctx.moveTo(0, -rWd * 0.14);
            ctx.lineTo(rLen, -rWd);
            ctx.lineTo(rLen, rWd);
            ctx.lineTo(0, rWd * 0.14);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          }
          ctx.restore();
        }

        // 2.5 水面反射波光（晴/落樱/月夜，响应轻微音频能量）
        if (counts.glints > 0 && scene.waterY) {
          var glintA = clamp((wW.sunny + wW.petals * 0.6) * (1 - cloudy * 0.85) * (0.85 - night * 0.35), 0, 1);
          if (glintA > 0.05) {
            ctx.globalCompositeOperation = 'lighter';
            var wy0 = scene.waterY[0], wy1 = scene.waterY[1];
            var gColor = dusk > 0.45 ? '255,222,162' : night > 0.45 ? '186,232,255' : '255,252,240';
            for (var gi = 0; gi < counts.glints; gi++) {
              var gp = glintPool[gi];
              var pulse = Math.pow(0.5 + 0.5 * Math.sin(t * gp.sp + gp.ph), 5);
              if (pulse < 0.08) continue;
              var gPos = sceneToScreen(state, gp.nx, wy0 + gp.ny * (wy1 - wy0), 1.0);
              var gl = gp.len * (0.7 + gp.ny * 0.9) * (1 + ae * 0.35);
              var ga = glintA * pulse * (0.48 + ae * 0.25);
              ctx.fillStyle = 'rgba(' + gColor + ',' + ga.toFixed(3) + ')';
              ctx.beginPath();
              ctx.moveTo(gPos[0] - gl, gPos[1]);
              ctx.lineTo(gPos[0], gPos[1] - 1.35);
              ctx.lineTo(gPos[0] + gl, gPos[1]);
              ctx.lineTo(gPos[0], gPos[1] + 1.35);
              ctx.closePath();
              ctx.fill();
            }
          }
        }

        // 2.6 场景灯火暖光晕 + 碧海灯塔夜间旋转光柱 + 云上仙岛灵树光辉
        var lightA = clamp(night + dusk * 0.38 + dawn * 0.14, 0, 1);
        if (lightA > 0.02 && scene.lights && scene.lights.length) {
          ctx.globalCompositeOperation = 'lighter';
          for (var li = 0; li < scene.lights.length; li++) {
            var lp = sceneToScreen(state, scene.lights[li][0], scene.lights[li][1], 1.0);
            var breath = 0.92 + 0.08 * Math.sin(t * 1.4 + li * 2.3) + ae * 0.14;
            var isTree = sceneId === 'skyisland' && li === 3;
            var rad = Math.min(W, H) * (isTree ? 0.15 : 0.088) * breath;
            ctx.globalAlpha = clamp((isTree ? 0.36 : 0.44) * lightA * breath, 0, 0.85);
            ctx.drawImage(isTree ? sprites.coolGlow : sprites.warmGlow, lp[0] - rad, lp[1] - rad, rad * 2, rad * 2);
          }
          ctx.globalAlpha = 1;

          // 碧海云岛：灯塔顶灯 (0.72, 0.40) 夜间旋转暖光柱（柔边三层体积光，docs §2.2）
          if (sceneId === 'sea' && quality > 0 && (night + dusk * 0.35) > 0.06) {
            var lh = sceneToScreen(state, 0.72, 0.40, 1.0);
            var beamAlpha = clamp((night * 0.88 + dusk * 0.28) * (1 + ae * 0.14), 0, 1);
            var sweep = Math.sin(t * 0.44);
            var facing = Math.max(0, Math.cos(t * 0.44));
            ctx.save();
            ctx.translate(lh[0], lh[1]);
            // 沿远海水平微俯仰扫掠，多层羽化光锥消除硬边
            var bAng = Math.PI + sweep * 0.14 - 0.04;
            ctx.rotate(bAng);
            var bLen = W * (0.52 + 0.16 * (1 - facing * 0.35));
            var baseSpread = H * (0.048 + 0.036 * facing);
            var conePasses = [
              { spread: 2.05, al: 0.075 },
              { spread: 1.32, al: 0.125 },
              { spread: 0.72, al: 0.175 }
            ];
            for (var cp = 0; cp < conePasses.length; cp++) {
              var pass = conePasses[cp];
              var spW = baseSpread * pass.spread;
              var bg = ctx.createLinearGradient(0, 0, bLen, 0);
              bg.addColorStop(0, 'rgba(255,232,172,' + (pass.al * beamAlpha).toFixed(4) + ')');
              bg.addColorStop(0.32, 'rgba(255,214,136,' + (pass.al * 0.48 * beamAlpha).toFixed(4) + ')');
              bg.addColorStop(0.75, 'rgba(255,204,120,' + (pass.al * 0.12 * beamAlpha).toFixed(4) + ')');
              bg.addColorStop(1, 'rgba(255,200,112,0)');
              ctx.fillStyle = bg;
              ctx.beginPath();
              ctx.moveTo(0, -3);
              ctx.lineTo(bLen, -spW);
              ctx.lineTo(bLen, spW);
              ctx.lineTo(0, 3);
              ctx.closePath();
              ctx.fill();
            }
            // 背侧柔光短锥
            var bg2 = ctx.createLinearGradient(0, 0, -bLen * 0.36, 0);
            bg2.addColorStop(0, 'rgba(255,226,162,' + (0.11 * beamAlpha).toFixed(4) + ')');
            bg2.addColorStop(1, 'rgba(255,200,112,0)');
            ctx.fillStyle = bg2;
            ctx.beginPath();
            ctx.moveTo(0, -3);
            ctx.lineTo(-bLen * 0.36, -baseSpread * 0.75);
            ctx.lineTo(-bLen * 0.36, baseSpread * 0.75);
            ctx.lineTo(0, 3);
            ctx.closePath();
            ctx.fill();
            ctx.restore();
            // 面向镜头时灯芯柔和光晕
            if (facing > 0.25) {
              var flareR = Math.min(W, H) * (0.055 + 0.04 * facing);
              ctx.globalAlpha = 0.48 * facing * beamAlpha;
              ctx.drawImage(sprites.warmGlow, lh[0] - flareR, lh[1] - flareR, flareR * 2, flareR * 2);
              ctx.globalAlpha = 1;
            }
          }
        }

        // 2.7 中景流动雾带（雾天气为主，雨/雪/清晨带轻薄层次）
        var fogIntensity = clamp(wW.fog * 1.05 + (wW.rain + wW.storm) * 0.34 + wW.snow * 0.32 + dawn * 0.14, 0, 1.25);
        var midFogLayers = quality === 0 ? 2 : quality === 1 ? 3 : 3;
        if (fogIntensity > 0.03) {
          ctx.globalCompositeOperation = 'source-over';
          var fTex = sprites.fogTex;
          for (var fi = 0; fi < midFogLayers; fi++) {
            var fv = 1.42 + fi * 0.24;
            var fSc = 1.65 + fi * 0.32;
            var ftw = fTex.width * fSc * (W / 1280);
            var fth = fTex.height * fSc * (H / 720) * 1.38;
            var fSpeed = (9 + fi * 6.5) * (1 + wW.storm * 0.7);
            var fox = (((t * fSpeed + off[0] * fv) % ftw) + ftw) % ftw;
            var fy = H * (0.28 + fi * 0.17) - fth * 0.5;
            ctx.globalAlpha = clamp(fogIntensity * (0.46 - fi * 0.05) * (1 - night * 0.32), 0, 0.72);
            for (var fx0 = fox - ftw; fx0 < W; fx0 += ftw) {
              var fd0 = Math.round(fx0), fd1 = Math.round(fx0 + ftw);
              if (fd1 > fd0) ctx.drawImage(fTex, fd0, fy, fd1 - fd0, fth);
            }
          }
          ctx.globalAlpha = 1;
        }

        // ============================================================
        // Layer 3：前景天气粒子（涟漪、雨丝、雪花、落樱、浮尘、流萤、近景雾丝）
        // ============================================================

        // 3.1 水面 / 地面雨点涟漪（高/中画质，docs §3.3 & §3.7）
        if (counts.ripples > 0) {
          ctx.globalCompositeOperation = 'screen';
          var rBand0 = scene.waterY ? scene.waterY[0] : 0.80;
          var rBand1 = scene.waterY ? scene.waterY[1] : 0.96;
          var rBaseAlpha = scene.waterY ? 0.42 : 0.24;
          var rainMask = clamp(wW.rain + wW.storm, 0, 1);
          ctx.lineWidth = 1.05;
          for (var rpi = 0; rpi < counts.ripples; rpi++) {
            var rp = ripplePool[rpi];
            var prog = rp.age / rp.life;
            if (prog <= 0 || prog >= 1) continue;
            var rPos = sceneToScreen(state, rp.nx, rBand0 + rp.ny * (rBand1 - rBand0), 1.0);
            var depthScale = 0.62 + rp.ny * 0.78;
            var rx = rp.maxR * depthScale * prog;
            var ry = rx * 0.26;
            var ra = (1 - prog) * (1 - prog) * rBaseAlpha * rainMask;
            ctx.strokeStyle = 'rgba(220,238,255,' + ra.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(rPos[0], rPos[1], rx, ry, 0, 0, TAU);
            ctx.stroke();
            if (prog < 0.28 && quality === 2) {
              var spA = (1 - prog / 0.28) * ra * 1.15;
              var spH = rp.splashH * depthScale * Math.sin((prog / 0.28) * Math.PI);
              ctx.strokeStyle = 'rgba(232,244,255,' + spA.toFixed(3) + ')';
              ctx.beginPath();
              ctx.moveTo(rPos[0], rPos[1]);
              ctx.lineTo(rPos[0] - 1.5, rPos[1] - spH);
              ctx.moveTo(rPos[0], rPos[1]);
              ctx.lineTo(rPos[0] + 1.5, rPos[1] - spH * 0.85);
              ctx.stroke();
            }
          }
        }

        // 3.2 分层斜落雨丝（远 / 中 / 近 3 批次，高帧率批绘制）
        if (counts.rain > 0) {
          ctx.globalCompositeOperation = 'source-over';
          // 倾角：小雨 13°–18°（tan≈0.23–0.32），雷雨 22°–28°（tan≈0.40–0.53）
          var slant = 0.24 + wW.storm * 0.24 + gustStrength * 0.06;
          var rAlphaK = clamp(wW.rain + wW.storm, 0, 1);
          var rainRGB = dusk > 0.45 ? '238,224,220' : night > 0.45 ? '186,214,248' : '218,236,255';
          var layerStyles = [
            { min: 0.00, max: 0.35, lw: 0.80, al: 0.22 * rAlphaK },
            { min: 0.35, max: 0.72, lw: 1.15, al: 0.36 * rAlphaK },
            { min: 0.72, max: 1.01, lw: 1.60, al: 0.52 * rAlphaK }
          ];
          for (var rl = 0; rl < 3; rl++) {
            var ls = layerStyles[rl];
            ctx.beginPath();
            for (var rni = 0; rni < counts.rain; rni++) {
              var rn = rainPool[rni];
              if (rn.z < ls.min || rn.z >= ls.max) continue;
              ctx.moveTo(rn.x, rn.y);
              ctx.lineTo(rn.x - rn.len * slant, rn.y - rn.len);
            }
            ctx.strokeStyle = 'rgba(' + rainRGB + ',' + ls.al.toFixed(3) + ')';
            ctx.lineWidth = ls.lw;
            ctx.stroke();
          }
        }

        // 3.3 分层飘雪 + 远山冷白底部积雪雾感（docs §3.3）
        if (wW.snow > 0.02) {
          ctx.globalCompositeOperation = 'source-over';
          var snowMist = ctx.createLinearGradient(0, H * 0.62, 0, H);
          snowMist.addColorStop(0, 'rgba(224,240,255,0)');
          snowMist.addColorStop(1, 'rgba(228,242,255,' + (0.24 * wW.snow * (1 - night * 0.45)).toFixed(4) + ')');
          ctx.fillStyle = snowMist;
          ctx.fillRect(0, H * 0.62, W, H * 0.38);

          if (counts.snow > 0) {
            var snowTint = dusk > 0.45 ? '255,244,238' : night > 0.45 ? '220,238,255' : '255,255,255';
            // 远中景雪花批绘制
            ctx.fillStyle = 'rgba(' + snowTint + ',' + (0.76 * wW.snow).toFixed(3) + ')';
            ctx.beginPath();
            for (var sni = 0; sni < counts.snow; sni++) {
              var sn = snowPool[sni];
              if (sn.z >= 0.76 && quality > 0) continue;
              ctx.moveTo(sn.x + sn.r, sn.y);
              ctx.arc(sn.x, sn.y, sn.r, 0, TAU);
            }
            ctx.fill();

            // 近景柔焦雪花（离屏柔化精灵）
            if (quality > 0) {
              for (var sbi = 0; sbi < counts.snow; sbi++) {
                var sb = snowPool[sbi];
                if (sb.z < 0.76) continue;
                var sr = sb.r * 1.9;
                ctx.globalAlpha = clamp(sb.a * wW.snow, 0, 0.92);
                ctx.drawImage(sprites.snowBokeh, sb.x - sr, sb.y - sr, sr * 2, sr * 2);
              }
              ctx.globalAlpha = 1;
            }
          }
        }

        // 3.4 落樱 / 季节定制粒子（3D 翻滚缩放 + 离屏定制精灵）
        if (counts.petals > 0 && wW.petals > 0.01) {
          var pSet = sprites.seasons[season] || sprites.seasons.sakura;
          var additivePetal = season === 'lantern' || season === 'snow';
          var baseTx = ctx.getTransform ? ctx.getTransform() : null;
          ctx.globalCompositeOperation = additivePetal ? 'lighter' : 'source-over';
          for (var pi = 0; pi < counts.petals; pi++) {
            var pt = petalPool[pi];
            var cs = Math.cos(pt.rot);
            var snr = Math.sin(pt.rot);
            var flip = additivePetal ? (0.72 + 0.28 * Math.abs(Math.sin(pt.flip))) : (0.28 + 0.72 * Math.abs(Math.sin(pt.flip)));
            var halfSz = pt.size;
            ctx.setTransform(
              curDpr * cs * flip,
              curDpr * snr * flip,
              -curDpr * snr,
              curDpr * cs,
              curDpr * pt.x,
              curDpr * pt.y
            );
            ctx.globalAlpha = clamp((0.62 + pt.z * 0.34) * wW.petals * (additivePetal ? (0.75 + 0.25 * Math.sin(t * 2.4 + pt.ph)) : 1), 0, 0.96);
            ctx.drawImage(pSet[pt.ci], -halfSz, -halfSz, halfSz * 2, halfSz * 2);
          }
          if (baseTx) ctx.setTransform(baseTx);
          else ctx.setTransform(curDpr, 0, 0, curDpr, 0, 0);
          ctx.globalAlpha = 1;
        }

        // 3.5 晴天飘浮微尘与光点
        var dustA = clamp((wW.sunny * (1 - night * 0.65) + wW.petals * 0.38) * (1 - cloudy * 0.75), 0, 1);
        if (dustA > 0.02 && counts.dust > 0) {
          ctx.globalCompositeOperation = 'lighter';
          for (var di = 0; di < counts.dust; di++) {
            var dp = dustPool[di];
            var dPulse = 0.24 + 0.76 * Math.pow(Math.sin(t * dp.sp + dp.ph), 2);
            ctx.globalAlpha = clamp(dustA * dPulse * (0.48 + ae * 0.22), 0, 0.85);
            var dr = dp.r;
            ctx.drawImage(sprites.dust, dp.x - dr, dp.y - dr, dr * 2, dr * 2);
          }
          ctx.globalAlpha = 1;
        }

        // 3.6 夜间流萤 / 仙岛灵树光尘
        var flyA = (scene.fireflyY) ? clamp((night + dusk * 0.25) * (1 - cloudy * 0.82) * (1 - wW.snow * 0.6), 0, 1) : 0;
        if (flyA > 0.02 && counts.flies > 0) {
          ctx.globalCompositeOperation = 'lighter';
          var useCoolFly = sceneId === 'lake' || sceneId === 'skyisland';
          var fSp = useCoolFly ? sprites.fireflyCool : sprites.fireflyWarm;
          for (var fli = 0; fli < counts.flies; fli++) {
            var fp = flyPool[fli];
            var fPulse = 0.22 + 0.78 * Math.pow(Math.max(0, Math.sin(t * 1.45 * fp.sp + fp.ph)), 1.6);
            ctx.globalAlpha = clamp(flyA * fPulse * (0.78 + ae * 0.35), 0, 0.95);
            var fr = fp.r * (0.88 + 0.22 * fPulse + ae * 0.16);
            ctx.drawImage(fSp, fp.x - fr, fp.y - fr, fr * 2, fr * 2);
          }
          ctx.globalAlpha = 1;
        }

        // 3.7 前景近景雾丝（高画质 2 层，视差 2.4–2.8，增强景深穿雾感）
        if (quality === 2 && wW.fog > 0.05) {
          ctx.globalCompositeOperation = 'source-over';
          var fgTex = sprites.fogTex;
          for (var fgi = 0; fgi < 2; fgi++) {
            var fgv = 2.38 + fgi * 0.42;
            var fgSc = 2.35 + fgi * 0.45;
            var fgtw = fgTex.width * fgSc * (W / 1280);
            var fgth = fgTex.height * fgSc * (H / 720) * 1.15;
            var fgox = (((t * (18 + fgi * 10) + off[0] * fgv) % fgtw) + fgtw) % fgtw;
            var fgy = H * (0.64 + fgi * 0.20) - fgth * 0.5;
            ctx.globalAlpha = clamp(wW.fog * (0.34 - fgi * 0.08) * (1 - night * 0.35), 0, 0.42);
            for (var fgx = fgox - fgtw; fgx < W; fgx += fgtw) {
              var fgd0 = Math.round(fgx), fgd1 = Math.round(fgx + fgtw);
              if (fgd1 > fgd0) ctx.drawImage(fgTex, fgd0, fgy, fgd1 - fgd0, fgth);
            }
          }
          ctx.globalAlpha = 1;
        }

        // ============================================================
        // Layer 4：天气色罩 → 雷雨压云/闪电 → 主光源柔光 → 电影暗角
        // ============================================================

        // 4.1 天气色罩（支持 autumn 雪/雾冷青补偿）
        ctx.globalCompositeOperation = 'source-over';
        for (var wi = 0; wi < WEATHERS.length; wi++) {
          var wKey = WEATHERS[wi];
          var wk = wW[wKey];
          if (wk < 0.008) continue;
          var tint = getWeatherTable(wKey).tint;
          if (sceneId === 'autumn' && (wKey === 'snow' || wKey === 'fog')) {
            tint = wKey === 'snow' ? [188, 222, 255, 0.24] : [196, 218, 242, 0.30];
          }
          ctx.fillStyle = rgba(tint, wk);
          ctx.fillRect(0, 0, W, H);
        }

        // 4.2 雷雨重云压顶 + 双峰闪白 + 云层亮弧 + 远景分叉闪电
        if (wW.storm > 0.02) {
          var stormCloud = ctx.createLinearGradient(0, 0, 0, H * 0.54);
          stormCloud.addColorStop(0, 'rgba(10,16,30,' + (0.48 * wW.storm).toFixed(4) + ')');
          stormCloud.addColorStop(0.6, 'rgba(18,28,48,' + (0.20 * wW.storm).toFixed(4) + ')');
          stormCloud.addColorStop(1, 'rgba(18,28,48,0)');
          ctx.fillStyle = stormCloud;
          ctx.fillRect(0, 0, W, H * 0.54);
        }

        if (flash > 0.01) {
          // 顶部雷云局部照亮（0.72 峰值，全屏填充避免任何径向裁切线，docs §3.3）
          ctx.globalCompositeOperation = 'screen';
          var cloudFlash = ctx.createRadialGradient(boltX * W, H * 0.05, 0, boltX * W, H * 0.12, Math.max(W * 0.48, H * 0.68));
          cloudFlash.addColorStop(0, 'rgba(232,244,255,' + (0.72 * flash).toFixed(4) + ')');
          cloudFlash.addColorStop(0.42, 'rgba(192,218,255,' + (0.34 * flash).toFixed(4) + ')');
          cloudFlash.addColorStop(1, 'rgba(160,196,255,0)');
          ctx.fillStyle = cloudFlash;
          ctx.fillRect(0, 0, W, H);

          // 瞬时远景分叉电弧（仅在峰值短瞬显现）
          if (flash > 0.52 && quality > 0) {
            var bA = clamp((flash - 0.52) / 0.48, 0, 1);
            ctx.globalCompositeOperation = 'lighter';
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            // 外柔光
            ctx.strokeStyle = 'rgba(176,214,255,' + (0.45 * bA).toFixed(3) + ')';
            ctx.lineWidth = 6.5;
            ctx.beginPath();
            ctx.moveTo(boltPts[0].x, boltPts[0].y);
            for (var b0 = 1; b0 < 10; b0++) ctx.lineTo(boltPts[b0].x, boltPts[b0].y);
            ctx.stroke();
            // 内电芯 + 分支
            ctx.strokeStyle = 'rgba(246,252,255,' + (0.88 * bA).toFixed(3) + ')';
            ctx.lineWidth = 1.9;
            ctx.beginPath();
            ctx.moveTo(boltPts[0].x, boltPts[0].y);
            for (var b1 = 1; b1 < 10; b1++) ctx.lineTo(boltPts[b1].x, boltPts[b1].y);
            for (var b2 = 2; b2 <= 6; b2++) {
              if (boltPts[b2].hasBranch) {
                ctx.moveTo(boltPts[b2].x, boltPts[b2].y);
                ctx.lineTo(boltPts[b2].bx, boltPts[b2].by);
              }
            }
            ctx.stroke();
          }

          // 整屏大气闪白（docs §3.3：rgba(226,242,255,0.42)）
          ctx.globalCompositeOperation = 'source-over';
          ctx.fillStyle = 'rgba(226,242,255,' + (0.42 * flash).toFixed(4) + ')';
          ctx.fillRect(0, 0, W, H);
        }

        // 4.3 主光源径向柔光（雾天扩散倍率 ×1.45，轻度音频能量联动）
        if (scene.sun) {
          var gPos2 = sceneToScreen(state, scene.sun[0], scene.sun[1], 1.2);
          var glowMul = clamp((1 - cloudy * 0.65) * (1 + wW.fog * 0.25) * (1 + ae * 0.16), 0.12, 1.35);
          var glowRadius = Math.max(W, H) * 0.54 * (1 + wW.fog * 0.45);
          ctx.globalCompositeOperation = 'screen';
          for (var ti = 0; ti < TIMES.length; ti++) {
            var tKey = TIMES[ti];
            var tk = tW[tKey];
            if (tk < 0.008) continue;
            var gCol = getTimeTable(tKey).glow;
            var rg = ctx.createRadialGradient(gPos2[0], gPos2[1], 0, gPos2[0], gPos2[1], glowRadius);
            rg.addColorStop(0, rgba(gCol, tk * glowMul));
            rg.addColorStop(0.45, rgba(gCol, tk * glowMul * 0.34));
            rg.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = rg;
            ctx.fillRect(0, 0, W, H);
          }
        }

        // 4.4 电影柔和暗角（clamp 0.10–0.62）
        var vig = 0;
        for (var vt = 0; vt < TIMES.length; vt++) vig += getTimeTable(TIMES[vt]).vignette * tW[TIMES[vt]];
        for (var vw = 0; vw < WEATHERS.length; vw++) vig += getWeatherTable(WEATHERS[vw]).vig * wW[WEATHERS[vw]];
        vig = clamp(vig, 0.10, 0.62);
        ctx.globalCompositeOperation = 'source-over';
        var vg = ctx.createRadialGradient(
          W * 0.5, H * 0.5, Math.min(W, H) * 0.34,
          W * 0.5, H * 0.5, Math.hypot(W, H) * 0.63
        );
        vg.addColorStop(0, 'rgba(6,10,20,0)');
        vg.addColorStop(0.68, 'rgba(6,10,20,' + (vig * 0.28).toFixed(4) + ')');
        vg.addColorStop(1, 'rgba(6,10,20,' + vig.toFixed(4) + ')');
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, W, H);

        ctx.restore();
      },

      stats: function () {
        return {
          active: counts.active,
          maxCap: CAPS[quality],
          quality: quality,
          pools: POOLS_TOTAL,
          rain: counts.rain,
          ripples: counts.ripples,
          snow: counts.snow,
          petals: counts.petals,
          dust: counts.dust,
          flies: counts.flies,
          stars: counts.stars,
          flash: +flash.toFixed(3),
          weather: weather,
          time: time,
          season: season
        };
      },

      destroy: function () {
        destroyed = true;
        rainPool = [];
        ripplePool = [];
        snowPool = [];
        petalPool = [];
        dustPool = [];
        flyPool = [];
        starPool = [];
        glintPool = [];
        lightningListeners = [];
        sprites = null;
      }
    };

    return api;
  };
})();
