/* 幻境行记 · WebGL 2.5D 弧面全景深度渲染引擎（经典脚本，挂 window.HJ.createScene3D）
 * 依赖：js/vendor/three.min.js (Three.js 0.149.0, MIT License, 本地离线打包，零外网)
 * 特点：
 *   - 弧面全景深度位移网格（参考 DepthFlow 深度视差网格思路，完全自研 GLSL Shader）
 *   - 透视相机 YXZ 欧拉角（支持 yaw/pitch/roll + FOV 调节 + 21:9 自适应等效视角，极限姿态零黑边）
 *   - HTTP 协议直读 assets/bg 与 assets/depth；file:// 协议自动注入 assets/bgdata 与 assets/depthdata（零 CORS 污染）
 *   - 深度梯度 × 掠射角防撕裂柔化采样 + 与 grading.js 完全一致的 brightness/contrast/saturate/hue 调色
 *   - 双槽位跨景交叉淡入淡出（1.0s + 轻微推镜）
 *   - WebGL 不可用或 ?render=2d 时优雅返回 null，由 main.js 自动回退 2D Canvas 渲染
 */
(function () {
  'use strict';
  var HJ = (window.HJ = window.HJ || {});

  var DEG = Math.PI / 180;
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v; };

  // 网格密度按画质档位：0 省电 / 1 均衡 / 2 高清
  var SEGMENTS = [
    [96, 54],
    [144, 81],
    [192, 108]
  ];

  // 主景弧面覆盖角度（对应完整 2688×1536 底图），外延 skirt 区域镜像柔延确保极限角度零黑边
  var CORE_HALF_LON = 58 * DEG;   // 主图水平 ±58°（总 116°）
  var CORE_HALF_LAT = 33 * DEG;   // 主图垂直 ±33°（总 66°）
  var FULL_HALF_LON = 82 * DEG;   // 网格水平总跨度 ±82°（164°）
  var FULL_HALF_LAT = 48 * DEG;   // 网格垂直总跨度 ±48°（96°）

  // 深度映射距离（DepthFlow 黄金比例 ~1.72:1）：立体感鲜明且消除近景物体边缘撕裂
  var FAR_RADIUS = 16.5;
  var NEAR_RADIUS = 9.6;

  var VERT_SHADER = [
    'precision highp float;',
    'uniform sampler2D uDepthTex;',
    'uniform float uHasDepth;',
    'uniform float uFarR;',
    'uniform float uNearR;',
    'uniform float uDepthScale;',
    'uniform float uPush;',
    'uniform vec2 uDepthTexel;',
    'varying vec2 vImgUv;',
    'varying float vDepthGrad;',
    'varying float vEdgeFade;',
    'varying float vDepth;',
    '',
    '// uv 在 [0,1] 外时镜像折叠，避免边缘出现硬缝',
    'vec2 mirrorUv(vec2 uv) {',
    '  vec2 m = mod(uv, 2.0);',
    '  return vec2(',
    '    m.x < 0.0 ? (m.x + 2.0 > 1.0 ? 2.0 - (m.x + 2.0) : m.x + 2.0) : (m.x > 1.0 ? 2.0 - m.x : m.x),',
    '    m.y < 0.0 ? (m.y + 2.0 > 1.0 ? 2.0 - (m.y + 2.0) : m.y + 2.0) : (m.y > 1.0 ? 2.0 - m.y : m.y)',
    '  );',
    '}',
    '',
    'float sampleDepth(vec2 uv) {',
    '  if (uHasDepth < 0.5) return 0.25;',
    '  vec2 c = clamp(mirrorUv(uv), vec2(0.002), vec2(0.998));',
    '  float d0 = texture2D(uDepthTex, c).r;',
    '  vec2 o = uDepthTexel * 5.5;',
    '  float dx1 = texture2D(uDepthTex, clamp(mirrorUv(uv + vec2(o.x, 0.0)), vec2(0.002), vec2(0.998))).r;',
    '  float dx2 = texture2D(uDepthTex, clamp(mirrorUv(uv - vec2(o.x, 0.0)), vec2(0.002), vec2(0.998))).r;',
    '  float dy1 = texture2D(uDepthTex, clamp(mirrorUv(uv + vec2(0.0, o.y)), vec2(0.002), vec2(0.998))).r;',
    '  float dy2 = texture2D(uDepthTex, clamp(mirrorUv(uv - vec2(0.0, o.y)), vec2(0.002), vec2(0.998))).r;',
    '  float d1 = texture2D(uDepthTex, clamp(mirrorUv(uv + vec2(o.x, o.y)), vec2(0.002), vec2(0.998))).r;',
    '  float d2 = texture2D(uDepthTex, clamp(mirrorUv(uv + vec2(-o.x, o.y)), vec2(0.002), vec2(0.998))).r;',
    '  float d3 = texture2D(uDepthTex, clamp(mirrorUv(uv + vec2(o.x, -o.y)), vec2(0.002), vec2(0.998))).r;',
    '  float d4 = texture2D(uDepthTex, clamp(mirrorUv(uv + vec2(-o.x, -o.y)), vec2(0.002), vec2(0.998))).r;',
    '  return d0 * 0.24 + (dx1 + dx2 + dy1 + dy2) * 0.12 + (d1 + d2 + d3 + d4) * 0.07;',
    '}',
    '',
    'void main() {',
    '  // position.x = lon(rad), position.y = lat(rad), uv = 核心图映射 UV（可超出 [0,1] 形成裙边）',
    '  float lon = position.x;',
    '  float lat = position.y;',
    '  vec2 imgUv = uv;',
    '  vImgUv = imgUv;',
    '',
    '  // 边缘外延裙边轻度平滑衰减深度起伏，防止超宽屏/极限转头边缘翻折',
    '  vec2 outDist = max(abs(imgUv - 0.5) - 0.48, vec2(0.0));',
    '  float edgeAmt = clamp(length(outDist) * 3.8, 0.0, 1.0);',
    '  vEdgeFade = edgeAmt;',
    '',
    '  float d = sampleDepth(imgUv);',
    '  vec2 go = uDepthTexel * 3.0;',
    '  float gx = abs(sampleDepth(imgUv + vec2(go.x, 0.0)) - sampleDepth(imgUv - vec2(go.x, 0.0)));',
    '  float gy = abs(sampleDepth(imgUv + vec2(0.0, go.y)) - sampleDepth(imgUv - vec2(0.0, go.y)));',
    '  vDepthGrad = clamp((gx + gy) * 2.2, 0.0, 1.0);',
    '',
    '  float dEff = mix(d, 0.22, edgeAmt * 0.72);',
    '  vDepth = dEff;',
    '  float shaped = pow(clamp(dEff, 0.0, 1.0), 0.90) * uDepthScale;',
    '  float r = mix(uFarR, uNearR, clamp(shaped, 0.0, 1.0));',
    '  r = max(6.8, r - uPush);',
    '',
    '  vec3 dir = vec3(sin(lon) * cos(lat), sin(lat), -cos(lon) * cos(lat));',
    '  vec3 worldPos = dir * r;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);',
    '}'
  ].join('\n');

  var FRAG_SHADER = [
    'precision highp float;',
    'uniform sampler2D uColorTex;',
    'uniform vec2 uColorTexel;',
    'uniform vec4 uGrade;', // x=brightness, y=contrast, z=saturate, w=hueDeg
    'uniform float uOpacity;',
    'varying vec2 vImgUv;',
    'varying float vDepthGrad;',
    'varying float vEdgeFade;',
    'varying float vDepth;',
    '',
    'vec2 mirrorUv(vec2 uv) {',
    '  vec2 m = mod(uv, 2.0);',
    '  return vec2(',
    '    m.x < 0.0 ? (m.x + 2.0 > 1.0 ? 2.0 - (m.x + 2.0) : m.x + 2.0) : (m.x > 1.0 ? 2.0 - m.x : m.x),',
    '    m.y < 0.0 ? (m.y + 2.0 > 1.0 ? 2.0 - (m.y + 2.0) : m.y + 2.0) : (m.y > 1.0 ? 2.0 - m.y : m.y)',
    '  );',
    '}',
    '',
    '// W3C CSS filter hue-rotate(deg) 标准矩阵',
    'vec3 applyHue(vec3 col, float deg) {',
    '  float a = deg * 0.017453292519943295;',
    '  float c = cos(a);',
    '  float s = sin(a);',
    '  mat3 m = mat3(',
    '    0.213 + c * 0.787 - s * 0.213, 0.213 - c * 0.213 + s * 0.143, 0.213 - c * 0.213 - s * 0.787,',
    '    0.715 - c * 0.715 - s * 0.715, 0.715 + c * 0.285 + s * 0.140, 0.715 - c * 0.715 + s * 0.715,',
    '    0.072 - c * 0.072 + s * 0.928, 0.072 - c * 0.072 - s * 0.283, 0.072 + c * 0.928 + s * 0.072',
    '  );',
    '  return m * col;',
    '}',
    '',
    'void main() {',
    '  vec2 uv = clamp(mirrorUv(vImgUv), vec2(0.0006), vec2(0.9994));',
    '  vec3 col = texture2D(uColorTex, uv).rgb;',
    '',
    '  // 深度悬崖处与外延裙边轻柔散焦，缓解单图 2.5D 大角度拉伸硬边',
    '  float blurAmt = clamp(vDepthGrad * 0.55 + vEdgeFade * 0.9, 0.0, 1.0);',
    '  if (blurAmt > 0.08) {',
    '    vec2 o = uColorTexel * (1.2 + blurAmt * 3.8);',
    '    vec3 b = (',
    '      texture2D(uColorTex, clamp(mirrorUv(vImgUv + vec2(o.x, 0.0)), vec2(0.0006), vec2(0.9994))).rgb +',
    '      texture2D(uColorTex, clamp(mirrorUv(vImgUv - vec2(o.x, 0.0)), vec2(0.0006), vec2(0.9994))).rgb +',
    '      texture2D(uColorTex, clamp(mirrorUv(vImgUv + vec2(0.0, o.y)), vec2(0.0006), vec2(0.9994))).rgb +',
    '      texture2D(uColorTex, clamp(mirrorUv(vImgUv - vec2(0.0, o.y)), vec2(0.0006), vec2(0.9994))).rgb',
    '    ) * 0.25;',
    '    col = mix(col, b, blurAmt * 0.42);',
    '  }',
    '',
    '  // 远景轻微空气透视（极克制，保留画作通透感）',
    '  float farTint = smoothstep(0.32, 0.02, vDepth);',
    '  col = mix(col, col * vec3(1.01, 1.02, 1.04) + vec3(0.005, 0.008, 0.014), farTint * 0.14);',
    '',
    '  // 应用调色：brightness -> contrast -> saturate -> hue-rotate（与 2D CSS filter 严格对齐）',
    '  col *= uGrade.x;',
    '  col = (col - 0.5) * uGrade.y + 0.5;',
    '  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));',
    '  col = mix(vec3(luma), col, uGrade.z);',
    '  if (abs(uGrade.w) > 0.05) col = applyHue(col, uGrade.w);',
    '  col = clamp(col, 0.0, 1.0);',
    '',
    '  gl_FragColor = vec4(col, uOpacity);',
    '}'
  ].join('\n');

  /** 构建弧面全景网格：position.xy 存 (lon, lat)，uv 存对应底图归一化坐标 */
  function buildDomeGeometry(segX, segY) {
    var cols = segX + 1;
    var rows = segY + 1;
    var positions = new Float32Array(cols * rows * 3);
    var uvs = new Float32Array(cols * rows * 2);
    var indices = new Uint32Array(segX * segY * 6);

    var p = 0, u = 0;
    for (var iy = 0; iy < rows; iy++) {
      var ty = iy / segY; // 0 bottom -> 1 top
      var lat = -FULL_HALF_LAT + ty * (FULL_HALF_LAT * 2);
      var v = 0.5 + lat / (CORE_HALF_LAT * 2);
      for (var ix = 0; ix < cols; ix++) {
        var tx = ix / segX; // 0 left -> 1 right
        var lon = -FULL_HALF_LON + tx * (FULL_HALF_LON * 2);
        var uvx = 0.5 + lon / (CORE_HALF_LON * 2);
        positions[p++] = lon;
        positions[p++] = lat;
        positions[p++] = 0;
        uvs[u++] = uvx;
        uvs[u++] = v;
      }
    }

    var k = 0;
    for (var y = 0; y < segY; y++) {
      for (var x = 0; x < segX; x++) {
        var a = y * cols + x;
        var b = a + 1;
        var c = a + cols;
        var d = c + 1;
        indices[k++] = a;
        indices[k++] = b;
        indices[k++] = d;
        indices[k++] = a;
        indices[k++] = d;
        indices[k++] = c;
      }
    }

    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    // 禁用视锥误剔除（因为 vertex shader 把 lon/lat 展开成半径 5.8~18 的弧面）
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -8), 32);
    return geo;
  }

  function makeFallbackTexture(stops) {
    var c = document.createElement('canvas');
    c.width = 64; c.height = 128;
    var g = c.getContext('2d');
    var gr = g.createLinearGradient(0, 0, 0, 128);
    gr.addColorStop(0, (stops && stops[0]) || '#2E5A88');
    gr.addColorStop(0.55, (stops && stops[1]) || '#6E9AB5');
    gr.addColorStop(1, (stops && stops[2]) || '#3D5B47');
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 128);
    var tex = new THREE.CanvasTexture(c);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.MirroredRepeatWrapping;
    tex.wrapT = THREE.MirroredRepeatWrapping;
    tex.flipY = true;
    tex.needsUpdate = true;
    return tex;
  }

  function makeFlatDepthTexture() {
    var data = new Uint8Array([64, 64, 64, 255]);
    var tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    tex.needsUpdate = true;
    return tex;
  }

  function injectScriptOnce(src, cb) {
    var s = document.createElement('script');
    s.src = src;
    s.onload = function () { s.remove(); cb(true); };
    s.onerror = function () { s.remove(); cb(false); };
    document.head.appendChild(s);
  }

  HJ.createScene3D = function (opts) {
    opts = opts || {};
    var canvas = opts.canvas;
    if (!canvas || !window.THREE) return null;

    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas: canvas,
        antialias: true,
        alpha: false,
        preserveDrawingBuffer: true, // 支持 P 键直接 drawImage 合成导出
        powerPreference: 'high-performance'
      });
    } catch (err) {
      console.warn('[幻境行记] WebGL 不可用，已自动回退 2D 视图', err);
      return null;
    }

    renderer.setClearColor(0x0B111E, 1);
    renderer.outputEncoding = THREE.LinearEncoding;

    var sceneGraph = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.2, 60);
    camera.rotation.order = 'YXZ';

    var flatDepthTex = makeFlatDepthTexture();
    var isFileProto = location.protocol === 'file:';
    var qLevel = clamp(opts.quality == null ? 2 : opts.quality | 0, 0, 2);

    var curGeo = buildDomeGeometry(SEGMENTS[qLevel][0], SEGMENTS[qLevel][1]);

    function makeSlot(renderOrder) {
      var mat = new THREE.ShaderMaterial({
        vertexShader: VERT_SHADER,
        fragmentShader: FRAG_SHADER,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        uniforms: {
          uColorTex: { value: null },
          uDepthTex: { value: flatDepthTex },
          uHasDepth: { value: 0 },
          uFarR: { value: FAR_RADIUS },
          uNearR: { value: NEAR_RADIUS },
          uDepthScale: { value: 1.0 },
          uPush: { value: 0.0 },
          uDepthTexel: { value: new THREE.Vector2(1 / 672, 1 / 384) },
          uColorTexel: { value: new THREE.Vector2(1 / 2688, 1 / 1536) },
          uGrade: { value: new THREE.Vector4(1, 1, 1, 0) },
          uOpacity: { value: 1.0 }
        }
      });
      var mesh = new THREE.Mesh(curGeo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = renderOrder;
      mesh.visible = false;
      sceneGraph.add(mesh);
      return { mesh: mesh, mat: mat };
    }

    var slotBack = makeSlot(0);
    var slotFront = makeSlot(1);

    HJ.BG_DATA = HJ.BG_DATA || {};
    HJ.DEPTH_DATA = HJ.DEPTH_DATA || {};

    var texCache = {};
    var maxAniso = 1;
    try { maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 1); } catch (e) { maxAniso = 1; }

    function makeImageTexture(img, isDepth) {
      var tex = new THREE.Texture(img);
      tex.flipY = true;
      tex.wrapS = THREE.MirroredRepeatWrapping;
      tex.wrapT = THREE.MirroredRepeatWrapping;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      if (!isDepth) tex.anisotropy = maxAniso;
      tex.needsUpdate = true;
      return tex;
    }

    function loadImgFromSrc(src, cb) {
      var img = new Image();
      img.decoding = 'async';
      img.onload = function () { cb(img); };
      img.onerror = function () { cb(null); };
      img.src = src;
    }

    function ensureSceneTextures(sc) {
      if (!sc) return null;
      var entry = texCache[sc.id];
      if (entry) return entry;
      entry = texCache[sc.id] = {
        colorTex: makeFallbackTexture(sc.fallback),
        depthTex: flatDepthTex,
        colorReady: false,
        depthReady: false,
        colorW: 2688,
        colorH: 1536,
        depthW: 672,
        depthH: 384,
        done: false
      };

      var checkDone = function () {
        if (entry.colorReady && entry.depthReady) entry.done = true;
      };

      function applyColor(img) {
        if (!img) { entry.done = true; return; }
        var old = entry.colorTex;
        entry.colorTex = makeImageTexture(img, false);
        entry.colorW = img.naturalWidth || 2688;
        entry.colorH = img.naturalHeight || 1536;
        entry.colorReady = true;
        if (old && old.dispose) old.dispose();
        checkDone();
      }
      function applyDepth(img) {
        if (!img) { entry.depthReady = false; entry.done = entry.colorReady; return; }
        var old = entry.depthTex;
        entry.depthTex = makeImageTexture(img, true);
        entry.depthW = img.naturalWidth || 672;
        entry.depthH = img.naturalHeight || 384;
        entry.depthReady = true;
        if (old && old !== flatDepthTex && old.dispose) old.dispose();
        checkDone();
      }

      // 颜色底图加载：file:// 直接走内嵌 bgdata 避免 WebGL 安全污染；HTTP 直读原图
      if (isFileProto) {
        var useBgData = function () {
          if (HJ.BG_DATA[sc.id]) loadImgFromSrc(HJ.BG_DATA[sc.id], applyColor);
          else loadImgFromSrc(sc.bg, applyColor);
        };
        if (HJ.BG_DATA[sc.id]) useBgData();
        else injectScriptOnce('assets/bgdata/bg_' + sc.id + '.js', useBgData);
      } else {
        loadImgFromSrc(sc.bg, function (img) {
          if (img) applyColor(img);
          else injectScriptOnce('assets/bgdata/bg_' + sc.id + '.js', function () {
            if (HJ.BG_DATA[sc.id]) loadImgFromSrc(HJ.BG_DATA[sc.id], applyColor);
          });
        });
      }

      // 深度图加载：file:// 走 depthdata/*.js；HTTP 直读 assets/depth/depth_*.png
      var depthPngUrl = 'assets/depth/depth_' + sc.id + '.png';
      var depthJsUrl = 'assets/depthdata/depth_' + sc.id + '.js';
      if (isFileProto) {
        var useDepthData = function () {
          if (HJ.DEPTH_DATA[sc.id]) loadImgFromSrc(HJ.DEPTH_DATA[sc.id], applyDepth);
          else entry.done = entry.colorReady;
        };
        if (HJ.DEPTH_DATA[sc.id]) useDepthData();
        else injectScriptOnce(depthJsUrl, useDepthData);
      } else {
        loadImgFromSrc(depthPngUrl, function (img) {
          if (img) applyDepth(img);
          else injectScriptOnce(depthJsUrl, function () {
            if (HJ.DEPTH_DATA[sc.id]) loadImgFromSrc(HJ.DEPTH_DATA[sc.id], applyDepth);
          });
        });
      }

      return entry;
    }

    function bindSlot(slot, sc, opacity, push, grade) {
      if (!sc || opacity <= 0.002) {
        slot.mesh.visible = false;
        return;
      }
      var e = ensureSceneTextures(sc);
      var u = slot.mat.uniforms;
      u.uColorTex.value = e.colorTex;
      u.uDepthTex.value = e.depthTex;
      u.uHasDepth.value = e.depthReady ? 1.0 : 0.0;
      u.uDepthTexel.value.set(1 / e.depthW, 1 / e.depthH);
      u.uColorTexel.value.set(1 / e.colorW, 1 / e.colorH);
      u.uPush.value = push || 0;
      u.uOpacity.value = clamp(opacity, 0, 1);
      u.uGrade.value.set(grade.b, grade.c, grade.s, grade.h || 0);
      slot.mesh.visible = true;
    }

    var vpW = 1920, vpH = 1080;
    function resize(w, h, dpr) {
      vpW = Math.max(1, w);
      vpH = Math.max(1, h);
      renderer.setPixelRatio(Math.min(dpr || 1, 1.5));
      renderer.setSize(vpW, vpH, false);
      camera.aspect = vpW / vpH;
      camera.updateProjectionMatrix();
    }

    function setQuality(q) {
      var next = clamp(q | 0, 0, 2);
      if (next === qLevel) return;
      qLevel = next;
      var oldGeo = curGeo;
      curGeo = buildDomeGeometry(SEGMENTS[qLevel][0], SEGMENTS[qLevel][1]);
      slotBack.mesh.geometry = curGeo;
      slotFront.mesh.geometry = curGeo;
      if (oldGeo && oldGeo.dispose) oldGeo.dispose();
    }

    function computeEffectiveFov(baseFov, aspect) {
      // 超宽屏（21:9 等）自动收紧垂直 FOV，保证水平视角不越过弧面主覆盖区导致边缘拉花
      var maxHalfHFov = 50 * DEG;
      var halfVFov = (baseFov * 0.5) * DEG;
      var curHalfH = Math.atan(Math.tan(halfVFov) * aspect);
      if (curHalfH > maxHalfHFov) {
        halfVFov = Math.atan(Math.tan(maxHalfHFov) / aspect);
      }
      return clamp((halfVFov * 2) / DEG, 26, 62);
    }

    function render(p) {
      var aspect = vpW / Math.max(1, vpH);
      var effFov = computeEffectiveFov(p.fov || 46, aspect);
      if (Math.abs(camera.fov - effFov) > 0.01) {
        camera.fov = effFov;
        camera.updateProjectionMatrix();
      }
      camera.position.set(p.camPos.x, p.camPos.y, p.camPos.z);
      camera.rotation.set(p.pitch || 0, p.yaw || 0, p.roll || 0);

      var grade = p.grade || { b: 1, c: 1, s: 1, h: 0 };
      if (p.fromScene && p.transP > 0 && p.transP < 1) {
        var tp = clamp(p.transP, 0, 1);
        bindSlot(slotBack, p.fromScene, 1.0, tp * 0.45, grade);
        bindSlot(slotFront, p.scene, tp, -(1 - tp) * 0.55, grade);
      } else {
        bindSlot(slotBack, p.scene, 1.0, 0, grade);
        slotFront.mesh.visible = false;
      }

      renderer.render(sceneGraph, camera);
    }

    var disposed = false;
    return {
      ok: true,
      mode: 'webgl3d',
      getCanvas: function () { return canvas; },
      resize: resize,
      setQuality: setQuality,
      preload: function (sc) { if (!disposed) ensureSceneTextures(sc); },
      isColorReady: function (id) { return !!(texCache[id] && texCache[id].colorReady); },
      isDepthReady: function (id) { return !!(texCache[id] && texCache[id].depthReady); },
      isSceneDone: function (id) { return !!(texCache[id] && texCache[id].colorReady); },
      render: render,
      destroy: function () {
        if (disposed) return;
        disposed = true;
        try {
          Object.keys(texCache).forEach(function (k) {
            var e = texCache[k];
            if (e.colorTex && e.colorTex.dispose) e.colorTex.dispose();
            if (e.depthTex && e.depthTex !== flatDepthTex && e.depthTex.dispose) e.depthTex.dispose();
          });
          if (flatDepthTex && flatDepthTex.dispose) flatDepthTex.dispose();
          if (curGeo && curGeo.dispose) curGeo.dispose();
          slotBack.mat.dispose();
          slotFront.mat.dispose();
          renderer.dispose();
        } catch (e) { /* 忽略 */ }
      }
    };
  };
})();
