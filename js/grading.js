/* 幻境行记 · 时段 × 天气 × 场景调色模块（经典脚本，挂 window.HJ.grading）
 * 负责人：天气特效师
 * 数据依据：docs/01_美术设定.md §1.2 / §3.1 / §3.2 / §3.3 / §3.4 / §3.5
 * 接口约定：任务书.md §5
 *   - HJ.grading.getParams(sceneId, time, weather)
 *       返回 { b, c, s, h, blend, overlayTop, overlayBottom, haze, glow, tint, vignette, filter }
 *   - HJ.grading.getGrading(time, weather, sceneId)
 *       返回 { filter, tint, vignette, params }
 *   - HJ.grading.applyOverlay(ctx, w, h, params, weight)
 *   - HJ.grading.formatFilter(p)
 */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function rgbaStr(c, k) {
    if (!c) return 'rgba(0,0,0,0)';
    var a = clamp(c[3] * (k == null ? 1 : k), 0, 1);
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a.toFixed(4) + ')';
  }

  // ---- 四大时段基础调色表（docs/01_美术设定.md §3.2） ----
  var TIME = {
    dawn: {
      b: 1.04, c: 0.97, s: 1.06, h: -6,
      blend: 'soft-light',
      top: [255, 196, 218, 0.34],
      bottom: [196, 230, 255, 0.22],
      glow: [255, 222, 208, 0.36],
      vignette: 0.18
    },
    day: {
      b: 1.06, c: 1.05, s: 1.12, h: 0,
      blend: 'soft-light',
      top: [170, 224, 255, 0.14],
      bottom: [255, 248, 224, 0.10],
      glow: [255, 250, 232, 0.30],
      vignette: 0.12
    },
    dusk: {
      b: 0.95, c: 1.08, s: 1.16, h: -10,
      blend: 'overlay',
      top: [255, 142, 76, 0.34],
      bottom: [116, 58, 108, 0.26],
      glow: [255, 182, 92, 0.46],
      vignette: 0.26
    },
    night: {
      b: 0.54, c: 1.12, s: 0.86, h: 12,
      blend: 'multiply',
      top: [14, 26, 64, 0.52],
      bottom: [22, 36, 78, 0.44],
      glow: [130, 178, 255, 0.22],
      vignette: 0.38
    }
  };

  // ---- 六大天气增量调色表（docs/01_美术设定.md §3.3） ----
  var WEATHER = {
    sunny:  { b: 1.03, c: 1.03, s: 1.05, h: 0,  tint: [255, 244, 214, 0.05], vig: 0.00 },
    rain:   { b: 0.80, c: 0.95, s: 0.72, h: 8,  tint: [62, 88, 122, 0.24],   vig: 0.10 },
    storm:  { b: 0.66, c: 1.06, s: 0.62, h: 12, tint: [24, 38, 62, 0.34],    vig: 0.18 },
    snow:   { b: 0.96, c: 0.92, s: 0.78, h: 6,  tint: [206, 230, 252, 0.18], vig: 0.06 },
    fog:    { b: 0.94, c: 0.84, s: 0.74, h: 2,  tint: [214, 226, 238, 0.28], vig: 0.04 },
    petals: { b: 1.02, c: 1.00, s: 1.06, h: -2, tint: [255, 224, 236, 0.06], vig: 0.00 }
  };

  // ---- 六场景原生光照修正表 SCENE_TIME_BIAS（docs/01_美术设定.md §3.4） ----
  // 每项 [bMul, cMul, sMul, hAdd]
  var BIAS = {
    meadow: {
      dawn:  [1.00, 1.00, 1.00, 0],
      day:   [1.00, 1.00, 1.00, 0],
      dusk:  [0.98, 1.02, 1.04, 0],
      night: [0.96, 1.02, 0.96, 0]
    },
    sakura: {
      dawn:  [1.06, 1.00, 1.02, 0],
      day:   [1.18, 0.98, 0.96, 8],
      dusk:  [1.02, 1.04, 1.05, -4],
      night: [1.12, 1.02, 0.96, 4]
    },
    lake: {
      dawn:  [1.22, 0.94, 0.86, -8],
      day:   [1.28, 0.92, 0.84, -4],
      dusk:  [1.16, 0.96, 0.92, -16],
      night: [1.68, 1.00, 1.06, -8]
    },
    sea: {
      dawn:  [0.96, 0.98, 0.96, 0],
      day:   [0.96, 1.00, 0.98, 0],
      dusk:  [0.92, 1.04, 1.04, -4],
      night: [0.84, 1.06, 0.88, 4]
    },
    autumn: {
      dawn:  [1.06, 0.98, 0.94, 6],
      day:   [1.12, 0.98, 0.92, 10],
      dusk:  [1.00, 1.02, 1.00, 0],
      night: [0.96, 1.04, 0.80, 14]
    },
    skyisland: {
      dawn:  [1.04, 0.98, 1.02, 0],
      day:   [1.12, 1.00, 1.00, 8],
      dusk:  [1.00, 1.04, 1.06, -4],
      night: [0.98, 1.04, 0.92, 6]
    }
  };

  // ---- 针对高难原生底图的罩层细调（避免 lake 夜景二次压暗、sea 夜景过亮、autumn 夜景发泥） ----
  var SCENE_OVERLAY = {
    lake: {
      // 原图本身是极光星空夜：夜晚轻柔收蓝保留极光；昼/晨叠冷青薄雾柔化星空
      dawn:  { top: [248, 206, 232, 0.30], bottom: [192, 228, 255, 0.24], haze: [200, 224, 252, 0.22] },
      day:   { top: [186, 228, 255, 0.22], bottom: [228, 244, 255, 0.16], haze: [184, 224, 252, 0.25] },
      dusk:  { top: [255, 152, 104, 0.34], bottom: [122, 70, 128, 0.24],  haze: [255, 186, 144, 0.14] },
      night: { top: [14, 26, 64, 0.16],    bottom: [20, 34, 76, 0.12],    haze: null }
    },
    sea: {
      // 原图 V=0.71 高曝晴昼：夜晚加大深蓝 multiply 压住海面高光
      night: { top: [10, 22, 62, 0.62],    bottom: [16, 34, 82, 0.55],    haze: null }
    },
    autumn: {
      // 原图强暖红：夜晚与冷色叠加中和红褐，防止发泥
      night: { top: [12, 28, 70, 0.56],    bottom: [18, 38, 84, 0.48],    haze: null }
    },
    sakura: {
      // 原图偏暮紫自带暖灯：白昼适度加清蓝提亮，夜晚略收保护灯火
      day:   { top: [176, 230, 255, 0.18], bottom: [255, 250, 232, 0.14], haze: null },
      night: { top: [14, 24, 62, 0.44],    bottom: [22, 34, 74, 0.38],    haze: null }
    }
  };

  function formatFilter(p) {
    return (
      'brightness(' + p.b.toFixed(3) + ') ' +
      'contrast(' + p.c.toFixed(3) + ') ' +
      'saturate(' + p.s.toFixed(3) + ') ' +
      'hue-rotate(' + (p.h || 0).toFixed(1) + 'deg)'
    );
  }

  /** 计算 (sceneId, time, weather) 的完整调色参数（严格遵循防脏防死黑 clamp 公式） */
  function getParams(sceneId, time, weather) {
    var tKey = TIME[time] ? time : 'day';
    var wKey = WEATHER[weather] ? weather : 'sunny';
    var t = TIME[tKey];
    var w = WEATHER[wKey];
    var bs = (BIAS[sceneId] && BIAS[sceneId][tKey]) || [1, 1, 1, 0];
    var ov = SCENE_OVERLAY[sceneId] && SCENE_OVERLAY[sceneId][tKey];

    var b = clamp(t.b * w.b * bs[0], 0.36, 1.32);
    var c = clamp(t.c * w.c * bs[1], 0.80, 1.28);
    var s = clamp(t.s * w.s * bs[2], 0.38, 1.42);
    var h = t.h + w.h + bs[3];
    var vignette = clamp(t.vignette + w.vig, 0.10, 0.62);

    // 雪/雾在强暖底图（autumn）上略增冷青罩，保持干净通透
    var top = (ov && ov.top) ? ov.top : t.top;
    var bottom = (ov && ov.bottom) ? ov.bottom : t.bottom;
    var haze = ov ? ov.haze : null;
    var tint = w.tint;
    if (sceneId === 'autumn' && (wKey === 'snow' || wKey === 'fog')) {
      tint = wKey === 'snow' ? [188, 222, 255, 0.24] : [196, 218, 242, 0.30];
    }

    var params = {
      b: b,
      c: c,
      s: s,
      h: h,
      blend: t.blend,
      overlayTop: top,
      overlayBottom: bottom,
      haze: haze,
      glow: t.glow,
      tint: tint,
      vignette: vignette,
      filter: ''
    };
    params.filter = formatFilter(params);
    return params;
  }

  /** 任务书 §5 兼容摘要接口：返回 { filter, tint, vignette, params } */
  function getGrading(timeName, weatherName, sceneId) {
    var p = getParams(sceneId || 'meadow', timeName, weatherName);
    return {
      filter: p.filter,
      tint: rgbaStr(p.tint, 1),
      vignette: p.vignette,
      params: p
    };
  }

  /** 工具：按权重绘制 Layer 1 时段渐变罩层与上空薄雾（供独立测试页或外部复用） */
  function applyOverlay(ctx, width, height, params, weight) {
    var w = weight == null ? 1 : weight;
    if (!params || w < 0.004) return;
    ctx.save();
    if (params.overlayTop && params.overlayBottom) {
      var g = ctx.createLinearGradient(0, 0, 0, height);
      g.addColorStop(0, rgbaStr(params.overlayTop, w));
      g.addColorStop(1, rgbaStr(params.overlayBottom, w));
      ctx.globalCompositeOperation = params.blend || 'soft-light';
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);
    }
    if (params.haze) {
      var hz = ctx.createLinearGradient(0, 0, 0, height * 0.6);
      hz.addColorStop(0, rgbaStr(params.haze, w));
      hz.addColorStop(1, rgbaStr(params.haze, 0));
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = hz;
      ctx.fillRect(0, 0, width, height * 0.6);
    }
    ctx.restore();
  }

  HJ.grading = {
    TIME: TIME,
    WEATHER: WEATHER,
    BIAS: BIAS,
    SCENE_OVERLAY: SCENE_OVERLAY,
    getParams: getParams,
    getGrading: getGrading,
    formatFilter: formatFilter,
    applyOverlay: applyOverlay,
    rgba: rgbaStr
  };
})();
