// 幻境行记 · 主程全量自测（Edge 无头 + CDP，零外部依赖，Node 22+ 自带 WebSocket）
// 覆盖：R1–R14 全量 + 天气/调色/音频三模块真整合 + R15 前端配合（externalKey / synthetic / desktop=1）+ R16 交互反馈
// 用法：node tools/selftest.mjs <url> [输出目录] [--quick]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EDGE = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
].find(p => fs.existsSync(p));
const url = process.argv[2];
const outDir = path.resolve(process.argv[3] || 'tools/_selftest');
const quick = process.argv.includes('--quick');
if (!url || !EDGE) { console.error('用法：node tools/selftest.mjs <url> [outDir]；且需要本机 Edge'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
const dlDir = path.join(outDir, 'downloads');
fs.rmSync(dlDir, { recursive: true, force: true });
fs.mkdirSync(dlDir, { recursive: true });

const port = 9300 + Math.floor(Math.random() * 500);
const profile = path.resolve('tools', '.edge-tmp-' + Date.now());
const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--window-size=1920,1080', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
  '--mute-audio', '--autoplay-policy=no-user-gesture-required', 'about:blank'
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const logs = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail === undefined ? '' : detail });
  console.log(`${ok ? '✔' : '✘'} ${name}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
}

async function getTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const pg = list.find(t => t.type === 'page');
      if (pg) return pg;
    } catch { /* 还没起来 */ }
    await sleep(250);
  }
  throw new Error('Edge 调试端口未就绪');
}

let ws, seq = 0;
const pending = new Map();
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej, method }));
}
async function evalJS(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('evaluate 失败：' + expr + ' → ' + JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description));
  return r.result.value;
}
const state = () => evalJS('HJ.app.getState()');
const KEYS = {
  KeyA: ['a', 65], KeyD: ['d', 68], KeyW: ['w', 87], KeyS: ['s', 83], KeyQ: ['q', 81], KeyE: ['e', 69],
  KeyR: ['r', 82], KeyT: ['t', 84], KeyP: ['p', 80], KeyH: ['h', 72], KeyM: ['m', 77], KeyX: ['x', 88],
  KeyO: ['o', 79], KeyN: ['n', 78], KeyL: ['l', 76], KeyB: ['b', 66], KeyV: ['v', 86], Tab: ['Tab', 9],
  BracketLeft: ['[', 219], BracketRight: [']', 221], Minus: ['-', 189], Equal: ['=', 187],
  Space: [' ', 32], Escape: ['Escape', 27], Digit1: ['1', 49], Digit3: ['3', 51], Digit6: ['6', 54], ArrowDown: ['ArrowDown', 40]
};
async function keyDown(code, mods = 0) {
  const [key, vk] = KEYS[code];
  await send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: mods & 8 ? key.toUpperCase() : key, windowsVirtualKeyCode: vk, modifiers: mods });
}
async function keyUp(code, mods = 0) {
  const [key, vk] = KEYS[code];
  await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key, windowsVirtualKeyCode: vk, modifiers: mods });
}
async function press(code, mods = 0) { await keyDown(code, mods); await sleep(30); await keyUp(code, mods); await sleep(60); }
async function hold(code, ms) { await keyDown(code); await sleep(ms); await keyUp(code); }
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const f = path.join(outDir, name + '.png');
  fs.writeFileSync(f, Buffer.from(r.data, 'base64'));
  return f;
}
async function navigate(u) {
  await send('Page.navigate', { url: u });
  await sleep(300);
  for (let i = 0; i < 40; i++) {
    try { if (await evalJS('!!(window.HJ && HJ.app && document.readyState==="complete")')) break; } catch { /* 页面切换中 */ }
    await sleep(150);
  }
}
async function setSize(w, h) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(350);
}

async function main() {
  const target = await getTarget();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(p.method + ': ' + m.error.message)) : p.res(m.result);
      return;
    }
    if (m.method === 'Runtime.consoleAPICalled') {
      const text = m.params.args.map(a => a.value !== undefined ? a.value : a.description || a.type).join(' ');
      logs.push({ kind: 'console.' + m.params.type, text });
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      logs.push({ kind: 'exception', text: (d.exception && d.exception.description) || d.text });
    } else if (m.method === 'Log.entryAdded') {
      logs.push({ kind: 'log.' + m.params.entry.level, text: m.params.entry.text + (m.params.entry.url ? ' ' + m.params.entry.url : '') });
    } else if (m.method === 'Network.requestWillBeSent') {
      const u = m.params.request.url;
      if (!/^(file:|data:|blob:|about:|http:\/\/127\.0\.0\.1|http:\/\/localhost)/.test(u)) logs.push({ kind: 'external-request', text: u });
    }
  };
  await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir }).catch(() => {});
  await setSize(1920, 1080);

  // ---------- 1. 首次启动 + 开场 + 特效模块真整合 ----------
  await navigate(url);
  await evalJS('localStorage.clear(); try { indexedDB.deleteDatabase("hj.wanderer.music.db.v1"); } catch (e) {}');
  await navigate(url);
  await sleep(600);
  await shot('01_intro');
  let s = await state();
  check('R10 首次默认：场景1/晴/白昼/无音', s.scene === 'meadow' && s.weather === 'sunny' && s.time === 'day' && s.sound === false, { scene: s.scene, weather: s.weather, time: s.time, sound: s.sound });
  check('§5 天气/调色/音频/音乐四模块真整合（非兜底）', s.weatherFallback === false && s.gradingModule === true && s.audioModule === true && s.musicModule === true && s.weatherStats && s.weatherStats.pools > 0, { weatherFallback: s.weatherFallback, gradingModule: s.gradingModule, audioModule: s.audioModule, musicModule: s.musicModule, pools: s.weatherStats && s.weatherStats.pools });
  const ambVol = await evalJS('HJ.app.audio() && HJ.app.audio().getVolume ? HJ.app.audio().getVolume() : (HJ.app.audio() && HJ.app.audio().getState().volume)');
  check('R17 壁纸自带环境音默认音量已降至柔和轻档位（≤0.08）', typeof ambVol === 'number' && ambVol > 0 && ambVol <= 0.08, { ambVol });
  check('R14 开场显示中', await evalJS('!document.getElementById("intro").classList.contains("gone")'));
  await press('KeyX');
  await sleep(450);
  check('R14 任意键跳过开场', await evalJS('document.getElementById("intro").classList.contains("gone")'));
  await sleep(1200);
  s = await state();
  check('R1 底图已加载 / DPR≤1.5', s.bgLoaded && s.dpr <= 1.5, { bgLoaded: s.bgLoaded, dpr: s.dpr });
  check('R18 默认启用 WebGL 2.5D 深度渲染且深度图已就绪', s.renderMode === 'webgl3d' && s.depthLoaded === true, { renderMode: s.renderMode, depthLoaded: s.depthLoaded });
  check('主循环在跑', s.frames > 10, s.frames);
  await shot('02_meadow_sunny_day');

  // ---------- 2. WASD + 按键脉冲 + 边缘充能 + 环形切景 ----------
  const x0 = (await state()).camX;
  await keyDown('KeyA');
  await sleep(260);
  const aHeld = await evalJS('document.querySelector(\'kbd[data-key="KeyA"]\').classList.contains("held")');
  await sleep(340);
  await keyUp('KeyA');
  const x1 = (await state()).camX;
  await sleep(460);
  const x2 = (await state()).camX;
  check('R16 按住 A 键帽柔和高亮脉冲', aHeld);
  check('R2/R16 A 键左移 + 松手 0.4s 惯性缓停', x1 < x0 && x2 < x1, { x0, x1, x2 });

  // 打卡：风起草原观景点在最左端（走入 -0.75 以内后停留 0.6s 打卡，不提前触发边缘切景）
  await hold('KeyA', 950);
  await sleep(950);
  s = await state();
  check('R9 观景点打卡（风车崖畔 camX≤-0.75）', s.scene === 'meadow' && s.camX <= -0.75 && s.collected.includes('meadow'), { scene: s.scene, camX: s.camX, collected: s.collected });
  check('R9 明信片弹出', await evalJS('document.getElementById("postcard").classList.contains("show")'));
  await shot('03_postcard');
  check('R7 HUD 行记 1/6', (await evalJS('document.getElementById("hudStatus").textContent')).includes('行记 1/6'));

  // 到左边缘继续推：先验证边缘流光充能提示出现，再推满切到第 6 景
  await evalJS('HJ.app.setCam(-1, 0.2)');
  await keyDown('KeyA');
  await sleep(260);
  const edgeVisible = await evalJS('document.getElementById("edgeLeft").classList.contains("show")');
  await shot('03b_edge_charge');
  await sleep(450);
  await keyUp('KeyA');
  await sleep(160);
  s = await state();
  check('R16 边缘推镜流光充能提示显现', edgeVisible);
  check('R3 到左边缘继续推 → 环形切到 6 云上仙岛', s.scene === 'skyisland', s.scene);
  check('R3 切景过渡中/标题卡', await evalJS('document.getElementById("titlecard").classList.contains("show")'));
  await sleep(280); await shot('04_transition_titlecard');
  await sleep(1100);
  await press('KeyE'); await sleep(1250);
  check('R3 E 下一景（6→1 环形）', (await state()).scene === 'meadow');
  await press('KeyQ'); await sleep(1250);
  check('R3 Q 上一景（1→6）', (await state()).scene === 'skyisland');
  await press('Digit3'); await sleep(200);
  s = await state();
  check('R3 数字键直达 + 有过渡', s.scene === 'lake' && s.transitioning, { scene: s.scene, transitioning: s.transitioning });
  await sleep(1250);
  await hold('KeyW', 700);
  check('R2 W 推近', (await state()).zoom > 0.3, (await state()).zoom);
  await hold('KeyS', 900);

  // ---------- 3. 天气 / 时段 + R16 Toast 反馈 & 按键脉冲 ----------
  const seenW = [];
  let rToast = '', rPulse = false;
  for (let i = 0; i < 6; i++) {
    await keyDown('KeyR');
    await sleep(35);
    if (i === 0) {
      rPulse = await evalJS('document.querySelector(\'kbd[data-key="KeyR"]\').classList.contains("pulse")');
      rToast = await evalJS('document.getElementById("toast").textContent');
    }
    await keyUp('KeyR');
    await sleep(60);
    seenW.push((await state()).weather);
  }
  check('R4 R 循环 6 种天气', seenW.join() === 'rain,storm,snow,fog,petals,sunny', seenW);
  check('R16 切天气轻 Toast + R 键脉冲', rToast.includes('天气 ·') && rPulse, { rToast, rPulse });
  await press('KeyR', 8);
  check('R4 Shift+R 反向', (await state()).weather === 'petals', (await state()).weather);

  const seenT = [];
  let tToast = '';
  for (let i = 0; i < 4; i++) {
    await press('KeyT');
    if (i === 0) tToast = await evalJS('document.getElementById("toast").textContent');
    seenT.push((await state()).time);
  }
  check('R5 T 循环 4 时段', seenT.join() === 'dusk,night,dawn,day', seenT);
  check('R16 切时段轻 Toast', tToast.includes('时段 ·'), tToast);
  await press('KeyT', 8);
  check('R5 Shift+T 反向', (await state()).time === 'dawn');
  await shot('04b_toast_feedback');

  // ---------- 4. 拍照（闪白取景框 + 合成快门音 + PNG 导出） ----------
  await keyDown('KeyP');
  await sleep(40);
  const flashOn = await evalJS('document.getElementById("flash").classList.contains("on")');
  await keyUp('KeyP');
  let files = [];
  for (let i = 0; i < 28; i++) {
    await sleep(150);
    files = fs.readdirSync(dlDir).filter(f => f.endsWith('.png'));
    if (files.includes('幻境行记_星落冰湖_落樱_清晨.png')) break;
  }
  check('R16 P 拍照即刻闪白取景框', flashOn);
  check('R8 P 拍照导出 PNG（文件名规则）', files.some(f => f === '幻境行记_星落冰湖_落樱_清晨.png'), files);

  // ---------- 5. 帮助 / 声音 / 巡游 / HUD 点击 + P0-4 帮助打开退隐底层 ----------
  await press('KeyT'); await sleep(80); // 触发顶部 Toast，验证打开 H 时同步退隐
  await press('KeyH'); await sleep(380);
  check('R7 H 打开帮助', (await state()).helpOpen);
  const helpHide = await evalJS(`({
    bodyClass: document.body.classList.contains('help-open'),
    hudOp: parseFloat(getComputedStyle(document.getElementById('hud')).opacity),
    pcOp: parseFloat(getComputedStyle(document.getElementById('postcard')).opacity),
    toastOp: parseFloat(getComputedStyle(document.getElementById('toast')).opacity),
    edgeOp: parseFloat(getComputedStyle(document.getElementById('edgeLeft')).opacity)
  })`);
  check('R16/P0-4 打开漫游指南退隐底层 HUD/明信片/Toast/边缘提示', helpHide.bodyClass && helpHide.hudOp === 0 && helpHide.pcOp === 0 && helpHide.toastOp === 0 && helpHide.edgeOp === 0, helpHide);
  const helpText = await evalJS('document.getElementById("help").textContent');
  check('R16/R17 帮助面板游戏化（模式徽章/速查条/音乐栏/行记进度）', helpText.includes('浏览器预览') && helpText.includes('行记 1/6') && helpText.includes('桌面') && helpText.includes('本地音乐') && await evalJS('!!document.getElementById("helpQuick") && !!document.getElementById("helpMusic")'), true);
  await shot('05_help');
  await press('Escape'); await sleep(320);
  check('R7 Esc 关闭帮助并恢复 HUD', !(await state()).helpOpen && !await evalJS('document.body.classList.contains("help-open")'));
  // 还原刚才触发 Toast 用的时段
  await press('KeyT', 8); await sleep(80);

  // ---------- 5b. R17 本地音乐播放（生成内存合法 WAV 验证 选歌/播停/切歌/循环/音量/HUD） ----------
  const wavLoaded = await evalJS(`(function(){
    function makeWav(freq, name) {
      var sr = 8000, n = 16000, buf = new ArrayBuffer(44 + n * 2), dv = new DataView(buf);
      function ws(off, str){ for(var i=0;i<str.length;i++) dv.setUint8(off+i, str.charCodeAt(i)); }
      ws(0,'RIFF'); dv.setUint32(4, 36+n*2, true); ws(8,'WAVE'); ws(12,'fmt ');
      dv.setUint32(16,16,true); dv.setUint16(20,1,true); dv.setUint16(22,1,true);
      dv.setUint32(24,sr,true); dv.setUint32(28,sr*2,true); dv.setUint16(32,2,true); dv.setUint16(34,16,true);
      ws(36,'data'); dv.setUint32(40,n*2,true);
      for(var i=0;i<n;i++) dv.setInt16(44+i*2, Math.sin(2*Math.PI*freq*i/sr)*4000, true);
      return new File([buf], name, { type: 'audio/wav' });
    }
    var files = [makeWav(440, '风吟晨曲.wav'), makeWav(554, '星夜回响.wav')];
    HJ.music.loadFiles(files, true);
    return HJ.music.getState();
  })()`);
  await sleep(160);
  check('R17 本地音乐载入两首并进入播放', wavLoaded && wavLoaded.count === 2 && wavLoaded.index === 0 && wavLoaded.playing === true, wavLoaded);
  const hudMusicTxt = await evalJS('document.getElementById("hudStatus").textContent');
  check('R17 HUD 状态胶囊展示当前音乐', hudMusicTxt.includes('♫') && hudMusicTxt.includes('风吟晨曲'), hudMusicTxt);
  await press('KeyN'); await sleep(120);
  const mPaused = await evalJS('HJ.music.getState()');
  check('R17 N 键暂停音乐', mPaused.playing === false, mPaused);
  await press('KeyN'); await sleep(120);
  const mResumed = await evalJS('HJ.music.getState()');
  check('R17 N 键恢复播放', mResumed.playing === true, mResumed);
  await press('BracketRight'); await sleep(120);
  const mNext = await evalJS('HJ.music.getState()');
  check('R17 ] 键切到下一首', mNext.index === 1 && mNext.trackName === '星夜回响', mNext);
  await press('BracketLeft'); await sleep(120);
  const mPrev = await evalJS('HJ.music.getState()');
  check('R17 [ 键切回上一首', mPrev.index === 0 && mPrev.trackName === '风吟晨曲', mPrev);
  const seenLoop = [];
  for (let i = 0; i < 3; i++) {
    await press('KeyL');
    seenLoop.push(await evalJS('HJ.music.getState().loopMode'));
  }
  check('R17 L 键循环切换 loopMode（单曲→随机→列表）', seenLoop.join() === 'single,shuffle,list', seenLoop);
  const v0 = await evalJS('HJ.music.getState().volume');
  await press('Minus'); await sleep(80);
  const vDown = await evalJS('HJ.music.getState().volume');
  await press('Equal'); await sleep(80);
  const vUp = await evalJS('HJ.music.getState().volume');
  check('R17 -/= 键调节音乐音量', vDown < v0 && Math.abs(vUp - v0) < 0.02, { v0, vDown, vUp });
  // 设置非默认循环与音量，随后验证刷新记忆
  await press('KeyL'); // -> single
  await press('Minus'); // -> 0.35
  await sleep(120);
  const savedMusicPrefs = await evalJS('HJ.music.getState()');
  // 暂停避免后续步骤播放声音
  await press('KeyN'); await sleep(80);

  // 浏览器模式直接点击底部 HUD 天气项
  const wBeforeClick = (await state()).weather;
  await evalJS('document.querySelector(\'.hk[data-action="weather"]\').click()');
  await sleep(120);
  const wAfterClick = (await state()).weather;
  check('R16 浏览器模式可点击 HUD 切换天气', wAfterClick !== wBeforeClick, { wBeforeClick, wAfterClick });
  // 还原回落樱以便后续测试一致
  await press('KeyR', 8);

  await press('KeyM');
  await sleep(250);
  const audioOnState = await evalJS('HJ.app.audio() && HJ.app.audio().getState()');
  check('R11 M 开声音（AudioContext 活跃）', (await state()).sound === true && audioOnState && audioOnState.enabled === true && audioOnState.activeOscillators > 0, audioOnState);
  await press('KeyM');
  await sleep(320);
  const audioOffState = await evalJS('HJ.app.audio() && HJ.app.audio().getState()');
  check('R11 M 关声音（彻底停源归 0）', (await state()).sound === false && audioOffState && audioOffState.enabled === false && audioOffState.activeOscillators === 0, audioOffState);

  await press('Space'); await sleep(200);
  check('R6 Space 开启巡游', (await state()).touring);
  await sleep(1200);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 400, y: 400 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 480, y: 460 });
  await sleep(150);
  check('R6 鼠标移动退出巡游', !(await state()).touring);
  check('R7 HUD 有操作时可见', !(await evalJS('document.getElementById("hud").classList.contains("idle")')));
  await sleep(4500);
  check('R7 无操作 4s HUD 淡出', await evalJS('document.getElementById("hud").classList.contains("idle")'));
  check('R1 鼠标静止 2s 隐藏', await evalJS('document.body.classList.contains("cursor-hidden")'));

  // ---------- 6. R15 前端对接：HJ.externalKey + synthetic KeyboardEvent + preventDefault ----------
  check('R2 键盘事件 preventDefault', await evalJS(`(function(){var e=new KeyboardEvent('keydown',{code:'Space',key:' ',cancelable:true,bubbles:true});window.dispatchEvent(e);var r=e.defaultPrevented;var e2=new KeyboardEvent('keydown',{code:'Space',key:' ',cancelable:true,bubbles:true});window.dispatchEvent(e2);return r;})()`));
  await sleep(100);
  if ((await state()).touring) await press('Escape');

  const extX0 = (await state()).camX;
  await evalJS('HJ.externalKey("KeyD", true, false)');
  await sleep(450);
  const extHeld = await evalJS('document.querySelector(\'kbd[data-key="KeyD"]\').classList.contains("held")');
  await evalJS('HJ.externalKey("KeyD", false, false)');
  await sleep(120);
  const extX1 = (await state()).camX;
  check('R15 HJ.externalKey 驱动移动与键帽高亮', extX1 > extX0 && extHeld, { extX0, extX1, extHeld });

  const extW0 = (await state()).weather;
  await evalJS('HJ.externalKey("KeyR", true, false); HJ.externalKey("KeyR", false, false);');
  await sleep(120);
  const extW1 = (await state()).weather;
  check('R15 HJ.externalKey 切换天气', extW1 !== extW0, { extW0, extW1 });
  // 还原
  await evalJS('HJ.externalKey("KeyR", true, true); HJ.externalKey("KeyR", false, true);');
  await sleep(100);

  const synSc0 = (await state()).scene;
  await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyE',key:'e',bubbles:true,cancelable:true}))`);
  await sleep(150);
  const synSc1 = (await state()).scene;
  check('R15 synthetic KeyboardEvent（isTrusted=false）正常切景', synSc1 !== synSc0, { synSc0, synSc1 });
  await sleep(1100);
  await press('KeyQ'); // 回到星落冰湖
  await sleep(1200);

  // ---------- 7. 存档恢复 ----------
  const before = await state();
  await navigate(url + (url.includes('?') ? '&' : '?') + 'nointro=1');
  await sleep(800);
  s = await state();
  check('R10 刷新恢复 场景/天气/时段/收录', s.scene === before.scene && s.weather === before.weather && s.time === before.time && s.collected.join() === before.collected.join(), { before: [before.scene, before.weather, before.time, before.collected], after: [s.scene, s.weather, s.time, s.collected] });
  const restoredMusic = await evalJS('HJ.music.getState()');
  // 1) R17 测试时先等前一步完，防止短音频 auto-ended 抢拍
  check('R17 刷新恢复音乐偏好（loopMode/volume/lastTrackName）', restoredMusic.loopMode === savedMusicPrefs.loopMode && Math.abs(restoredMusic.volume - savedMusicPrefs.volume) < 0.02 && restoredMusic.lastTrackName === savedMusicPrefs.lastTrackName, { saved: [savedMusicPrefs.loopMode, savedMusicPrefs.volume, savedMusicPrefs.lastTrackName], restored: [restoredMusic.loopMode, restoredMusic.volume, restoredMusic.lastTrackName, restoredMusic.count] });

  // ---------- 7b. R15 桌面模式 ?desktop=1 失焦保活 + 避让布局 + R16 P0-1/P0-2/P0-3 专项校验 ----------
  const baseUrl = url.split('?')[0];
  await setSize(1536, 864);
  await navigate(baseUrl + '?desktop=1&nointro=1&scene=meadow&weather=sunny&time=day');
  await sleep(700);
  const deskInit = await evalJS(`(function(){
    var sc = document.querySelector('.hud-scene');
    var bar = sc.querySelector('.accent-bar');
    var nm = document.getElementById('hudName');
    var en = document.getElementById('hudEn');
    var rSc = sc.getBoundingClientRect(), rBar = bar.getBoundingClientRect(), rNm = nm.getBoundingClientRect(), rEn = en.getBoundingClientRect();
    return {
      isDesktop: HJ.app.getState().isDesktop,
      hasClass: document.body.classList.contains('desktop-mode'),
      guideVisible: document.getElementById('hudGuide').classList.contains('show'),
      keysBottom: parseFloat(getComputedStyle(document.getElementById('hudKeys')).bottom),
      barRightGap: +(rSc.right - rBar.right).toFixed(1),
      barTopDelta: +(rBar.top - rNm.top).toFixed(1),
      barBottomDelta: +(rBar.bottom - rEn.bottom).toFixed(1)
    };
  })()`);
  check('R15 ?desktop=1 启用桌面避让布局（避开任务栏）', deskInit.isDesktop && deskInit.hasClass && deskInit.keysBottom >= 56 && deskInit.guideVisible, deskInit);
  check('R16/P0-2 桌面右翼 .accent-bar 纵向对齐且右侧留 8px 内距', deskInit.barRightGap >= 7 && deskInit.barRightGap <= 9 && deskInit.barTopDelta >= 0 && deskInit.barTopDelta <= 6 && Math.abs(deskInit.barBottomDelta) <= 6, { barRightGap: deskInit.barRightGap, barTopDelta: deskInit.barTopDelta, barBottomDelta: deskInit.barBottomDelta });
  await shot('05b_desktop_mode_hud');

  // P0-1：1536×864 与 1280×720 桌面模式/浏览器模式漫游指南零溢出
  await press('KeyH'); await sleep(360);
  const help864Desk = await evalJS(`(function(){
    var p = document.querySelector('.help-panel');
    return { scrollH: p.scrollHeight, clientH: p.clientHeight, overflow: p.scrollHeight > p.clientHeight + 1 };
  })()`);
  check('R16/P0-1 1536×864 桌面模式漫游指南零溢出', !help864Desk.overflow, help864Desk);
  await press('Escape'); await sleep(180);

  await setSize(1280, 720);
  await press('KeyH'); await sleep(360);
  const help720Desk = await evalJS(`(function(){
    var p = document.querySelector('.help-panel');
    return { scrollH: p.scrollHeight, clientH: p.clientHeight, overflow: p.scrollHeight > p.clientHeight + 1 };
  })()`);
  await shot('05c_help_720p_desktop');
  check('R16/P0-1 1280×720 桌面模式漫游指南零溢出', !help720Desk.overflow, help720Desk);
  await press('Escape'); await sleep(200);

  await navigate(baseUrl + '?nointro=1&scene=sea&weather=sunny&time=day');
  await sleep(600);
  const p03 = await evalJS(`(function(){
    var sc = document.querySelector('.hud-scene');
    var bgBefore = getComputedStyle(sc, '::before').backgroundImage;
    var trackH = parseFloat(getComputedStyle(document.querySelector('.hc-track')).height);
    return { hasGlow: bgBefore.includes('radial-gradient'), trackH };
  })()`);
  check('R16/P0-3 常规模式左下径向雾影托底 + 2px 罗盘轨道', p03.hasGlow && p03.trackH >= 2, p03);
  await press('KeyH'); await sleep(360);
  const help720Web = await evalJS(`(function(){
    var p = document.querySelector('.help-panel');
    return { scrollH: p.scrollHeight, clientH: p.clientHeight, overflow: p.scrollHeight > p.clientHeight + 1 };
  })()`);
  await shot('05d_help_720p_browser');
  check('R16/P0-1 1280×720 浏览器模式漫游指南零溢出', !help720Web.overflow, help720Web);
  await press('Escape'); await sleep(200);

  // 1920×1080 碧海云岛白昼晴常规模式实拍（P0-3 最亮底图目测）
  await setSize(1920, 1080);
  await sleep(450);
  await shot('05e_sea_sunny_day_p03');
  await navigate(baseUrl + '?desktop=1&nointro=1&scene=meadow&weather=sunny&time=day');
  await sleep(700);
  // 模拟 window.blur：桌面模式绝不暂停
  await evalJS('window.dispatchEvent(new Event("blur"))');
  const dt0 = (await state()).t;
  await sleep(500);
  const dt1 = (await state()).t;
  check('R15 桌面模式 blur 不暂停主循环', dt1 > dt0 && !(await state()).paused, { dt0, dt1 });

  // 验证 R16 首次引导期：无操作 4.6s 时 HUD 仍保持可见（需 8s 才淡出）
  await sleep(4200);
  const stillGuide = await evalJS('!document.getElementById("hud").classList.contains("idle")');
  check('R16 开场未操作 4.6s 仍保留底部按键引导（8s 才淡出）', stillGuide);

  // ---------- 8. Wallpaper Engine 模拟 ----------
  await navigate(baseUrl + '?nointro=1');
  await sleep(500);
  await evalJS(`window.wallpaperPropertyListener.applyUserProperties({scene:{value:'4'},weather:{value:'storm'},time:{value:'night'},autotour:{value:false},quality:{value:'medium'}})`);
  await sleep(300);
  s = await state();
  check('R13 applyUserProperties 生效', s.scene === 'sea' && s.weather === 'storm' && s.time === 'night' && s.qLevel === 1 && !s.autotour, { scene: s.scene, weather: s.weather, time: s.time, qLevel: s.qLevel });
  await evalJS(`window.wallpaperPropertyListener.applyUserProperties({scene:{value:'follow'},weather:{value:'follow'}})`);
  check('R13 follow 不改当前', (await state()).scene === 'sea');
  await sleep(2500);
  await shot('06_we_sea_storm_night');
  await evalJS('window.wallpaperPropertyListener.setPaused(true)');
  const tA = (await state()).t; await sleep(600); const tB = (await state()).t;
  check('R13 setPaused(true) 停止推进', tA === tB, { tA, tB });
  await evalJS('window.wallpaperPropertyListener.setPaused(false)');
  await sleep(300);
  check('R13 setPaused(false) 恢复', (await state()).t > tB);
  await evalJS(`window.wallpaperPropertyListener.applyUserProperties({quality:{value:'auto'}, autotour:{value:true}})`);

  // ---------- 9. 多分辨率不露黑边 ----------
  const sizes = [[1920, 1080], [2560, 1440], [1920, 1200], [2560, 1080], [3440, 1440], [1280, 1024]];
  const edgeBad = [];
  for (const [w, h] of sizes) {
    await setSize(w, h);
    for (const cx of [-1, 0, 1]) for (const z of [0, 1]) {
      await evalJS(`HJ.app.setCam(${cx}, ${z})`); await sleep(60);
      const v = await evalJS('HJ.app.viewRect()');
      if (!(v.x <= 0.5 && v.y <= 0.5 && v.x + v.w >= v.W - 0.5 && v.y + v.h >= v.H - 0.5)) edgeBad.push({ w, h, cx, z, v });
    }
  }
  check('R1/R2 16:9·16:10·21:9·5:4 × 相机极限 不露黑边', edgeBad.length === 0, edgeBad.slice(0, 3));
  await setSize(2560, 1080);
  await evalJS('HJ.app.setCam(1, 0)'); await sleep(400);
  await shot('07_ultrawide_21x9');
  await setSize(1920, 1080);

  // ---------- 10. 截图矩阵（真实天气 + 调色） ----------
  if (!quick) {
    const combos = [['meadow', 'sunny', 'day'], ['sakura', 'petals', 'dawn'], ['lake', 'snow', 'night'], ['lake', 'sunny', 'day'],
      ['sea', 'rain', 'dusk'], ['autumn', 'fog', 'dusk'], ['skyisland', 'sunny', 'night'], ['meadow', 'storm', 'day']];
    for (const [sc, w, t] of combos) {
      await navigate(baseUrl + `?nointro=1&nohud=1&notour=1&scene=${sc}&weather=${w}&time=${t}`);
      await sleep(2600);
      await shot(`10_${sc}_${w}_${t}`);
    }
  }

  // ---------- 11. R18 2.5D 深度立体视角、第一人称行走、head-bob 与 2D 回退 ----------
  await navigate(baseUrl + '?nointro=1&scene=sakura&weather=petals&time=dawn&notour=1');
  await sleep(1200);
  await evalJS('HJ.app.setCam(0, 0.2); HJ.app.setLook(0, 0);');
  await sleep(150);
  // 鼠标连续转视角（externalMouseMove）
  await evalJS('HJ.externalMouseMove(-240, -100)');
  await sleep(450);
  const lk = await state();
  check('R18 鼠标转视角达 ±22°+/±9°+ 并平滑阻尼', Math.abs(lk.yawDeg) >= 22 && Math.abs(lk.pitchDeg) >= 9, { yawDeg: lk.yawDeg, pitchDeg: lk.pitchDeg });
  await shot('11_r18_sakura_look_right_up');

  // 21:9 极限转头 + 走位零黑边像素检查
  await setSize(2560, 1080);
  await evalJS('HJ.app.setCam(1, 0.9); HJ.app.setLook(28, 13);');
  await sleep(300);
  await shot('11b_r18_21x9_extreme');
  const cornerCheck = await evalJS(`(function(){
    var c3 = document.getElementById('stage3d');
    var c2 = document.getElementById('stage');
    var off = document.createElement('canvas'); off.width = 64; off.height = 36;
    var g = off.getContext('2d'); g.drawImage(c3, 0, 0, 64, 36); g.drawImage(c2, 0, 0, 64, 36);
    var d = g.getImageData(0, 0, 64, 36).data;
    var dark = 0, total = 0;
    // 抽样四周边缘像素
    for (var x = 0; x < 64; x++) {
      for (var y of [0, 35]) {
        var i = (y * 64 + x) * 4; total++;
        if (d[i] < 4 && d[i+1] < 4 && d[i+2] < 4) dark++;
      }
    }
    for (var y = 0; y < 36; y++) {
      for (var x of [0, 63]) {
        var i = (y * 64 + x) * 4; total++;
        if (d[i] < 4 && d[i+1] < 4 && d[i+2] < 4) dark++;
      }
    }
    return { dark, total, ratio: +(dark / total).toFixed(3) };
  })()`);
  check('R18 21:9 极限偏航/俯仰/位移边缘零黑边', cornerCheck.ratio < 0.05, cornerCheck);
  await setSize(1920, 1080);

  // 第一人称 WASD：在 yaw = +25° 下按 W 应同时改变 posX（向左前）与 posZ（向前）
  await evalJS('HJ.app.setCam(0, 0.2); HJ.app.setLook(25, 0);');
  await sleep(120);
  const fp0 = await state();
  await keyDown('KeyW');
  await sleep(380);
  const bobWalk = await state();
  await keyUp('KeyW');
  await sleep(680);
  const fp1 = await state();
  const fpStopped = fp1.bobAmp;
  check('R18 第一人称 WASD 按朝向迈步（yaw≠0 时 posX/posZ 联动）', fp1.posX < fp0.posX - 0.05 && fp1.posZ < fp0.posZ - 0.15, { fp0: [fp0.posX, fp0.posZ], fp1: [fp1.posX, fp1.posZ] });
  check('R18 走路抖动 head-bob（行走激活、停下归零）', bobWalk.bobAmp > 0.1 && (Math.abs(bobWalk.bobY) + Math.abs(bobWalk.bobRoll)) > 0.001 && fpStopped < 0.02, { walkAmp: bobWalk.bobAmp, walkY: bobWalk.bobY, walkRoll: bobWalk.bobRoll, stopAmp: fpStopped });

  // B 键开关 head-bob 并刷新记忆
  await press('KeyB'); await sleep(120);
  const bobOff = (await state()).headBob;
  await navigate(baseUrl + '?nointro=1&scene=sakura&weather=petals&time=dawn&notour=1');
  await sleep(700);
  const bobPersisted = (await state()).headBob;
  await press('KeyB'); await sleep(80); // 还原默认开启
  check('R18 B 键关闭走路抖动并刷新持久化', bobOff === false && bobPersisted === false, { bobOff, bobPersisted });

  // 滚轮调广角 FOV
  const fov0 = (await state()).fov;
  await evalJS('HJ.externalWheel(240)');
  await sleep(350);
  const fov1 = (await state()).fov;
  check('R18 滚轮调节广角 FOV', fov1 > fov0 + 1.5, { fov0, fov1 });

  // 转头后拍照检查（P 键）
  await evalJS('HJ.app.setCam(-0.4, 0.5); HJ.app.setLook(-20, 6);');
  await sleep(250);
  await press('KeyP');
  let p3dFiles = [];
  for (let i = 0; i < 24; i++) {
    await sleep(150);
    p3dFiles = fs.readdirSync(dlDir).filter(f => f.includes('樱落之里') && f.endsWith('.png'));
    if (p3dFiles.length > 0) break;
  }
  check('R18/R8 2.5D 转头视角 P 键导出纯净 PNG', p3dFiles.length > 0, p3dFiles);

  // ?render=2d 回退检查
  await navigate(baseUrl + '?render=2d&nointro=1&scene=meadow&weather=sunny&time=day&notour=1');
  await sleep(900);
  const fb2d = await state();
  check('R18 ?render=2d 自动回退 2D 渲染且底图就绪', fb2d.renderMode === 'canvas2d' && fb2d.bgLoaded === true, { renderMode: fb2d.renderMode, bgLoaded: fb2d.bgLoaded });

  // ---------- 12. 帧率（3D 2.5D + 雨夜高画质） ----------
  await navigate(baseUrl + '?nointro=1&scene=meadow&weather=rain&time=day&quality=2&notour=1');
  await sleep(1000);
  const f0 = (await state()).frames; await sleep(3000); const f1 = (await state()).frames;
  check('R12/R18 3D 2.5D 帧率（无头软件渲染，仅供参考）', (f1 - f0) / 3 > 10, { fps: +((f1 - f0) / 3).toFixed(1) });

  // ---------- 汇总（严格 0 报错，不再豁免队友模块） ----------
  const errors = logs.filter(l => l.kind === 'exception' || l.kind === 'console.error' || l.kind === 'log.error' || l.kind === 'external-request');
  check('R12 全程 0 console error / 0 未捕获异常 / 0 外网请求', errors.length === 0, errors.slice(0, 5));
  const warns = logs.filter(l => l.kind === 'console.warn' || l.kind === 'log.warning');
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify({ url, results, errors, warns: warns.slice(0, 30) }, null, 2));
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n合计 ${results.length} 项，通过 ${results.length - failed}，失败 ${failed}；截图与报告：${outDir}`);
  return failed;
}

let code = 1;
try { code = await main(); } catch (e) { console.error('自测脚本异常：', e); code = 3; }
try { ws && ws.close(); } catch { /* 忽略 */ }
edge.kill();
await sleep(800);
try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* Edge 可能仍占用 */ }
process.exit(code ? 1 : 0);
