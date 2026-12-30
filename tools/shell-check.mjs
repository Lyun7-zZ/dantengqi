/**
 * 共享 UI 外壳与交互逻辑门禁测试：
 *   node tools/serve.js 5173 &
 *   node tools/shell-check.mjs [baseUrl]
 *
 * 覆盖：
 * - 弹窗栈返回（游戏菜单 → 设置/规则/棋谱库 → Esc/取消 回到游戏菜单）
 * - 自定义确认弹窗覆盖在棋谱库/结果页之上，且 0 原生 confirm
 * - 复盘只读不改 S.state 引用，单实例不叠加
 * - 多视口下顶栏/棋盘/底栏不溢出屏幕
 */

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolve as pathResolve } from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const argvUrl = process.argv[2] || "";
let BASE = "http://127.0.0.1:5173";
if (argvUrl === "--file" || argvUrl.startsWith("file:")) {
  const fp = argvUrl === "--file" ? (process.argv[3] || "dist/蛋疼棋.html") : argvUrl.replace(/^file:\/\//, "");
  BASE = argvUrl.startsWith("file:") ? argvUrl : "file:///" + encodeURI(pathResolve(fp).replace(/\\/g, "/"));
} else if (argvUrl) {
  BASE = argvUrl.replace(/\/$/, "");
}
function modeUrl(mode) {
  if (BASE.startsWith("file:")) return `${BASE}?play=${mode}&nodice=1`;
  return `${BASE}/?play=${mode}&nodice=1`;
}
const PORT = 9510;
const profile = mkdtempSync(join(tmpdir(), "shell-check-"));
const proc = spawn(EDGE, [
  "--no-proxy-server",
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank",
], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const p = list.find((t) => t.type === "page");
      if (p) return p;
    } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error("no page target");
}
const target = await findTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const send = (method, params = {}) => new Promise((res) => {
  const id = ++seq;
  pending.set(id, res);
  ws.send(JSON.stringify({ id, method, params }));
});
const ev = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
};

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};
async function clickCss(sel) {
  const pt = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return null; const r=el.getBoundingClientRect(); if(!r.width || !r.height) return null; const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); return {x:r.left+r.width/2,y:r.top+r.height/2,hitOk: !!(hit && (el===hit || el.contains(hit)))};})()`);
  if (!pt) { check(`找到可点击元素 ${sel}`, false); return false; }
  if (!pt.hitOk) check(`元素未被遮挡 ${sel}`, false);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, button: "none" });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  await sleep(90);
  return true;
}
async function key(k) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k });
  await sleep(90);
}
async function vp(width, height, mobile = false) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  await sleep(220);
}

await send("Page.enable"); await send("Runtime.enable");

try {
  for (const mode of ["turn"]) {
    await vp(1440, 900);
    await send("Page.navigate", { url: modeUrl(mode) });
    for (let i = 0; i < 120; i++) { await sleep(150); if (await ev("!!window.__danteng && !!document.getElementById('homeTop')").catch(() => false)) break; }
    await ev("window.__nativeConfirm = 0; window.confirm = () => { window.__nativeConfirm++; return false; }; true");

    check(`[${mode}] 一级菜单只含开始游戏与功能入口`, (await ev("!document.getElementById('homeTop').hidden && document.getElementById('homeMain').hidden")) === true);
    check(`[${mode}] 所有弹窗均为兄弟节点互不嵌套（防 HTML 少闭合标签）`,
      (await ev("![...document.querySelectorAll('.overlay')].some(o => o.querySelector('.overlay'))")) === true);
    check(`[${mode}] 异步按钮已移除并替换为排行榜标签`,
      (await ev("!document.getElementById('modeAsync') && document.getElementById('modeBoard')?.textContent.trim() === '排行榜' && document.getElementById('modeTurn')?.textContent.trim() === '游戏'")) === true);
    const topBarY0 = await ev("Math.round(document.querySelector('.homeTopBar').getBoundingClientRect().top)");
    await clickCss("#modeBoard");
    const topBarYLb = await ev("Math.round(document.querySelector('.homeTopBar').getBoundingClientRect().top)");
    check(`[${mode}] 排行榜标签打开排行榜面板`,
      (await ev("!document.getElementById('lbPanel').hidden && document.getElementById('homePanel').hidden")) === true);
    await clickCss("#modeTurn");
    const topBarYBack = await ev("Math.round(document.querySelector('.homeTopBar').getBoundingClientRect().top)");
    check(`[${mode}] 切回游戏标签恢复主菜单`,
      (await ev("document.getElementById('lbPanel').hidden && !document.getElementById('homePanel').hidden")) === true);
    check(`[${mode}] 切换游戏/排行榜时顶部横条位置固定不动`,
      topBarY0 === topBarYLb && topBarY0 === topBarYBack, `y=${topBarY0}/${topBarYLb}/${topBarYBack}`);

    // 矮屏笔记本（1280×720）下主菜单各层级完整显示、顶部标签不裁切、不出现面板内滚动
    await vp(1280, 720);
    for (const step of ["root", "start", "ai"]) {
      if (step === "start") await clickCss("#menuStart");
      if (step === "ai") await clickCss("#menuAI");
      await sleep(80);
      const fits = await ev(`(()=>{const t=document.querySelector('.homeTopBar').getBoundingClientRect();const p=document.getElementById('homePanel');const r=p.getBoundingClientRect();return t.top>=0 && r.bottom<=innerHeight && p.scrollHeight<=p.clientHeight+1;})()`);
      check(`[${mode}] 1280×720 主菜单 ${step} 层级完整无裁切无内滚`, fits === true);
    }
    await clickCss("#aiBack");
    await clickCss("#menuStartBack");
    await vp(1440, 900);
    check(`[${mode}] 未进入游戏时不加载棋盘 DOM 且整个游戏外壳不参与渲染`, (await ev("document.querySelectorAll('#board .cell').length === 0 && document.querySelectorAll('#walls .slot').length === 0 && getComputedStyle(document.querySelector('.app')).display === 'none'")) === true);
    check(`[${mode}] 主菜单不使用全屏毛玻璃滤镜`, (await ev("getComputedStyle(document.getElementById('homeOverlay')).backdropFilter === 'none'")) === true);
    check(`[${mode}] 未开局时没有常驻计时器在跑`, (await ev("window.__danteng.clockLoopRunning === false")) === true);
    const hasLazyW = await ev(`(()=>{const d=Object.getOwnPropertyDescriptor(globalThis,'__DANTENG_WORKER_SRC__'); if(!d||typeof d.get!=='function') return false; window.__wHits=0; Object.defineProperty(globalThis,'__DANTENG_WORKER_SRC__',{configurable:true,get(){window.__wHits++;return d.get.call(this);}}); window.__restoreW=()=>Object.defineProperty(globalThis,'__DANTENG_WORKER_SRC__',d); return true;})()`);
    await clickCss("#menuStart");
    check(`[${mode}] 点击开始游戏进入二级菜单`, (await ev("!document.getElementById('homeMain').hidden")) === true);
    check("[turn] 棋盘规格已移出主菜单并放入开局准备面板",
      (await ev("document.getElementById('startOpts').contains(document.getElementById('bsSize')) && !document.getElementById('homePanel').contains(document.getElementById('bsSize'))")) === true);
    check("[turn] 联机面板具备棋盘规格选择按钮（3 枚）",
      (await ev("document.querySelectorAll('#netMain .netSizeBtn[data-net-preset]').length === 3")) === true);
    check("[turn] 主菜单不再保留重复的左上角返回按钮",
      (await ev("!document.getElementById('homeLevelBack')")) === true);
    if (mode === "turn") {
      await ev("const p=document.getElementById('bsPreset'); p.value='12x12'; p.dispatchEvent(new Event('change')); true");
      check("[turn] 规格切换为 12×12 且不提前建盘", (await ev("window.__danteng.boardCols===12 && window.__danteng.boardRows===12 && document.querySelectorAll('#board .cell').length===0")) === true);
    }
    await clickCss("#menuLocal");
    await sleep(300);
    check(`[${mode}] 二级菜单点击玩家对战进入对局`, (await ev("window.__danteng.started && document.getElementById('homeOverlay').hidden")) === true);
    check(`[${mode}] 开局后才按所选规格创建棋盘`, (await ev("document.querySelectorAll('#board .cell').length === window.__danteng.state.cols * window.__danteng.state.rows && getComputedStyle(document.querySelector('.app')).display === 'flex'")) === true);
    if (hasLazyW) {
      await sleep(120);
      check(`[${mode}] AI 权重源码字符串在本地对局中保持惰性未加载`, (await ev("window.__wHits")) === 0);
      await ev("window.__restoreW(); true");
    }

    // 多视口几何检查：顶栏、棋盘、底栏都在视口内
    for (const [w, h] of [[375, 812], [768, 1024], [1440, 900]]) {
      await vp(w, h, w < 600);
      await sleep(180);
      const g = await ev(`(()=>{const r=(s)=>{const b=document.querySelector(s).getBoundingClientRect();return [Math.round(b.left),Math.round(b.top),Math.round(b.right),Math.round(b.bottom)];};return {sw:document.documentElement.scrollWidth,iw:innerWidth,ih:innerHeight,top:r('#topbar'),board:r('#boardWrap'),bar:r('#actionbar')};})()`);
      const ok = g.sw <= g.iw && g.top[2] <= g.iw && g.board[0] >= 0 && g.board[2] <= g.iw
        && g.bar[3] <= g.ih + 1 && g.top[1] >= -1 && g.board[1] >= g.top[3] - 1;
      check(`[${mode}] ${w}×${h} 顶/盘/底栏均在视口内且不重叠`, ok, JSON.stringify(g));
    }
    await vp(1440, 900);

    // 游戏菜单 → 设置 → Esc 回到游戏菜单
    await clickCss("#homeBtn");
    check(`[${mode}] 对局中菜单打开游戏内菜单且不结束对局`,
      (await ev("!document.getElementById('gameMenuOverlay').hidden && window.__danteng.started")) === true);
    await clickCss('[data-gm="settings"]');
    check(`[${mode}] 游戏菜单可打开设置且弹窗高于菜单`,
      (await ev("!document.getElementById('settingsOverlay').hidden && Number(document.getElementById('settingsOverlay').style.zIndex) > Number(document.getElementById('gameMenuOverlay').style.zIndex)")) === true);
    check(`[${mode}] 开关滑块轨道尺寸与圆球位置正常（不被旧样式压扁/越界）`,
      (await ev(`(()=>{
        const okOne = (el, visible) => {
          const r = visible ? el.getBoundingClientRect() : { width: parseFloat(getComputedStyle(el).width), height: parseFloat(getComputedStyle(el).height) };
          const aft = getComputedStyle(el, '::after');
          const tx = new DOMMatrixReadOnly(aft.transform || 'none').e;
          const kw = parseFloat(aft.width) || 0;
          const left = (parseFloat(aft.left) || 0) + 2 + tx;
          return r.width >= 40 && r.height >= 22 && kw > 0 && left >= 0 && left + kw <= r.width + 0.5;
        };
        return okOne(document.getElementById('setUntimed'), true) && okOne(document.getElementById('optUntimed'), false);
      })()`)) === true);
    await key("Escape");
    check(`[${mode}] Esc 关闭设置后自动回到游戏菜单`,
      (await ev("document.getElementById('settingsOverlay').hidden && !document.getElementById('gameMenuOverlay').hidden")) === true);

    // 规则返回
    await clickCss('[data-gm="rules"]');
    check(`[${mode}] 游戏菜单可打开规则`, (await ev("!document.getElementById('rulesOverlay').hidden")) === true);
    await key("Escape");
    check(`[${mode}] Esc 关闭规则后回到游戏菜单`, (await ev("!document.getElementById('gameMenuOverlay').hidden")) === true);

    // 棋谱库与顶部弹窗不被遮挡
    await clickCss('[data-gm="library"]');
    check(`[${mode}] 游戏菜单可打开棋谱与存档`, (await ev("!!document.querySelector('.glModal:not([hidden])')")) === true);
    // 直接在外部设 hidden 关闭库（兼容旧调用方式），栈必须自动同步解除 inert
    await ev("document.querySelectorAll('.glModal').forEach(m=>m.hidden=true); true");
    await sleep(80);
    await clickCss('[data-gm="resume"]');
    check(`[${mode}] 继续对局后菜单关闭、暂停解除`,
      (await ev("document.getElementById('gameMenuOverlay').hidden && window.__danteng.paused===false")) === true);

    // 棋盘内复盘：不修改 S.state，单实例
    const sameRef = await ev(`(()=>{const g=window.__danteng; const orig=g.state; window.__origStateRef=orig; window.__gl.openReplay(window.__danteng.recorder || {states:g.history.map(h=>h.state)}); return true;})()`);
    await sleep(200);
    await ev("document.getElementById('replayBar')?.querySelector('[data-rp=\"last\"]')?.click(); true");
    await sleep(120);
    check(`[${mode}] 复盘层唯一且覆盖当前棋盘`,
      (await ev("!document.getElementById('replayBar').hidden && document.querySelectorAll('#replayBar').length===1")) === true);
    check(`[${mode}] 复盘不修改实时状态 S.state`,
      (await ev("window.__danteng.state === window.__origStateRef && window.__danteng.replayMode === true")) === true);
    await clickCss('[data-rp="close"]');
    check(`[${mode}] 退出复盘恢复原状态`, (await ev("document.getElementById('replayBar').hidden && window.__danteng.replayMode === false")) === true);
    if (await ev("!document.getElementById('gameMenuOverlay').hidden")) {
      await clickCss('[data-gm="resume"]');
    }

    // 棋谱库上打开输入框：确认弹窗必须在库之上
    await ev("window.__gl.openLibrary('positions'); true");
    await sleep(120);
    await clickCss("#glSavePos");
    await sleep(120);
    if (mode === "turn") {
      check(`[${mode}] 棋谱库内保存局面的输入框不被库遮挡`,
        (await ev("!document.getElementById('uiDialogOverlay').hidden && Number(document.getElementById('uiDialogOverlay').style.zIndex) > Number(document.getElementById('libraryOverlay').style.zIndex)")) === true);
      await clickCss("#uiDialogCancel");
      check(`[${mode}] 取消输入后返回棋谱库`,
        (await ev("document.getElementById('uiDialogOverlay').hidden && !document.getElementById('libraryOverlay').hidden")) === true);
    }
    await ev("document.querySelectorAll('.glModal').forEach(m=>m.hidden=true); true");
    await sleep(80);
    check(`[${mode}] 全程未触发原生 window.confirm`, (await ev("window.__nativeConfirm")) === 0);

    if (mode === "turn") {
      // 验证设置跨页面刷新持久化（防 SETTINGS_KEY 暂时性死区导致静默回退默认值的旧 Bug）
      await ev("localStorage.setItem('danteng.settings.v1', JSON.stringify({perMove:33,bank:240,undoLimit:5,untimed:true,timeoutAutoMove:false})); true");
      await send("Page.reload");
      for (let i = 0; i < 80; i++) { await sleep(150); if (await ev("!!window.__danteng").catch(() => false)) break; }
      check("[turn] 设置跨刷新持久化保留（不丢回默认值）",
        (await ev("window.__danteng.settings.perMove===33 && window.__danteng.settings.bank===240 && window.__danteng.settings.untimed===true && window.__danteng.settings.timeoutAutoMove===false")) === true,
        await ev("JSON.stringify(window.__danteng.settings)"));
      await ev("localStorage.removeItem('danteng.settings.v1'); localStorage.removeItem('danteng.boardPreset.v1'); true");

      // 真实 Worker 后台计算端到端：困难档走子必须由 Worker 完成且不出现「AI 后台异常」提示
      await ev(`(()=>{
        window.__hardWkPosts = 0;
        const orig = Worker.prototype.postMessage;
        window.__restoreWkPost = () => { Worker.prototype.postMessage = orig; };
        Worker.prototype.postMessage = function(m) { if (m && m.level === 'hard') window.__hardWkPosts++; return orig.call(this, m); };
        return true;
      })()`);
      await clickCss("#menuStart");
      await clickCss("#menuAI");
      await clickCss('#homeAI [data-level="hard"]');
      for (let i = 0; i < 40; i++) { await sleep(100); if (await ev("window.__danteng.started")) break; }
      check(`[${mode}] 困难档开局就绪用于验证 Worker 后台计算`, (await ev("window.__danteng.started && window.__danteng.aiSeat !== null")) === true);
      const moveOk = await ev(`(()=>{
        const g = window.__danteng;
        if (!g.state || g.aiSeat === null) return 'not-started';
        const human = 1 - g.aiSeat;
        if (g.state.turn !== human) return 'ai-first';
        const p = g.state.players[human];
        const cell = document.querySelector('.cell[data-c="' + p.c + '"][data-r="' + (p.r - 1) + '"]');
        if (!cell) return 'no-cell';
        cell.click();
        document.getElementById('confirm').click();
        return 'moved';
      })()`);
      if (moveOk === "moved") {
        for (let i = 0; i < 50; i++) { await sleep(150); if ((await ev("window.__danteng.state?.plies || 0")) >= 2) break; }
      }
      const wkCheck = await ev(`(()=>({
        posts: window.__hardWkPosts,
        plies: window.__danteng.state?.plies || 0,
        toastErr: document.getElementById('toast').textContent.includes('AI 后台异常'),
      }))()`);
      check(`[${mode}] 困难档 AI 通过 Worker 后台完成应手且不弹后台异常`,
        wkCheck.posts >= 1 && (moveOk === "ai-first" || wkCheck.plies >= 2) && !wkCheck.toastErr, JSON.stringify(wkCheck) + " move=" + moveOk);
      await ev("window.__restoreWkPost?.(); true");

      // 结算按钮纵向分层 + 主菜单→棋谱库→复盘→退出复盘→关库× 不落入空棋盘死状态（用户反馈路径回归）
      await ev("(()=>{const g=window.__danteng; g.state.winner = g.aiSeat; g.gameOver = true; window.__ui.showResult(); [...document.querySelectorAll('#resultExtraActions button')].find(b=>b.textContent==='保存棋谱')?.click(); return true;})()");
      await sleep(150);
      const stackOk = await ev(`(()=>{const rows=[...document.getElementById('resultExtraActions').children].map(r=>r.getBoundingClientRect()); return rows.length>=2 && rows[1].top>=rows[0].bottom-2;})()`);
      check(`[${mode}] 结算页按钮分组纵向分层不错位`, stackOk === true);
      await clickCss("#toHome");
      await clickCss("#menuSlots");
      await sleep(150);
      await ev("[...document.querySelectorAll('#libraryOverlay button')].find(b=>b.offsetParent && b.textContent.trim()==='复盘')?.click(); true");
      await sleep(150);
      await clickCss('[data-rp="close"]');
      await clickCss('#libraryOverlay button[aria-label="关闭棋谱库"]');
      check(`[${mode}] 主菜单进库复盘→退出→关库×后干净回主菜单`,
        (await ev("document.getElementById('libraryOverlay').hidden && !document.getElementById('homeOverlay').hidden && !window.__danteng.replayMode && !(document.getElementById('turnChip')?.textContent || '').includes('复盘') && document.getElementById('modalBackdrop').hidden && !document.getElementById('appRoot').inert")) === true);
    }
  }
} catch (e) {
  check("执行过程无异常", false, e.message);
} finally {
  ws.close();
  proc.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exitCode = 1;
