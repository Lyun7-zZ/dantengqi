/**
 * 界面交互自检：通过 CDP 发送真实鼠标事件（不是 element.click()），
 * 因此能发现“图层挡住点击”这类问题。
 *
 *   node tools/serve.js 5173
 *   node tools/ui-check.mjs
 */

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
let URL_ = process.argv[2] ?? "http://127.0.0.1:5173/?nodice=1";
if (URL_ === "--file") {
  const p = process.argv[3];
  const q = process.argv[4] ? "?" + process.argv[4] : "";
  URL_ = "file:///" + encodeURI(resolve(p).replace(/\\/g, "/")) + q;
}
const BASE = URL_.split("?")[0];
const PORT = 9333;
const profile = mkdtempSync(join(tmpdir(), "danteng-edge-"));

const proc = spawn(EDGE, [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--window-size=1440,900",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page;
    } catch { /* 等浏览器起来 */ }
    await sleep(250);
  }
  throw new Error("没有找到页面 target");
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
};

try {
  const target = await findTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

  let seq = 0;
  const pending = new Map();

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === "Page.javascriptDialogOpening") {
      ws.send(JSON.stringify({ id: ++seq, method: "Page.handleJavaScriptDialog", params: { accept: true } }));
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result?.value;
  };

  await send("Page.enable");
  const { identifier } = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.__DSH_NODICE = true;",
  });
  await send("Page.navigate", { url: BASE });
  await sleep(350);

  // 等页面脚本就绪
  for (let i = 0; i < 40; i++) {
    const ready = await evaluate("!!(window.__danteng && window.__danteng.state)").catch(() => false);
    if (ready) break;
    await sleep(150);
  }

  async function center(selector) {
    return evaluate(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)});
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: r.width, h: r.height };
    })()`);
  }

  async function hit(selector) {
    return evaluate(`(() => {
      const e = document.querySelector(${JSON.stringify(selector)});
      if (!e) return null;
      const r = e.getBoundingClientRect();
      const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return t ? (t.className || t.tagName) : null;
    })()`);
  }

  async function click(selector, label = selector) {
    const pt = await center(selector);
    if (!pt) { check(`找到元素 ${label}`, false); return; }
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, button: "none" });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await sleep(60);
  }

  async function ensureStartMenu() {
    if (await evaluate("!document.getElementById('homeTop').hidden")) {
      await click("#menuStart", "开始游戏");
    }
  }

  const state = (expr) => evaluate(`(() => { const g = window.__danteng; const s = g.state; return (${expr}); })()`);

  // 0. 主菜单：未开始时应暂停，且能进入人机子菜单
  check("主菜单默认可见", (await evaluate("!document.getElementById('homeOverlay').hidden")) === true);
  const beforeStart = await evaluate("window.__danteng.started");
  check("未开始时处于暂停状态", beforeStart === false);

  const cBefore = await evaluate("document.getElementById('clk0').textContent");
  await sleep(1200);
  const cAfter = await evaluate("document.getElementById('clk0').textContent");
  check("未开始时计时不走", cBefore === cAfter, `${cBefore} → ${cAfter}`);

  await ensureStartMenu(); await click("#menuAI", "人机对战");
  check("打开人机难度子菜单", (await evaluate("!document.getElementById('homeAI').hidden")) === true);
  await click("#aiBack", "返回");
  check("可以从子菜单返回", (await evaluate("!document.getElementById('homeMain').hidden")) === true);
  await click("#menuStartBack", "返回一级菜单");
  check("开始游戏二级菜单可返回一级", (await evaluate("!document.getElementById('homeTop').hidden && document.getElementById('homeMain').hidden")) === true);

  await click("#menuRules", "游戏规则");
  check("主菜单可打开规则", (await evaluate("!document.getElementById('rulesOverlay').hidden")) === true);
  await click("#rulesClose", "知道了");

  check("默认棋盘为 18×18", (await evaluate("window.__danteng.boardCols===18 && window.__danteng.boardRows===18")) === true);
  check("确认弹窗层级高于棋谱库与结果页", (await evaluate("Number(getComputedStyle(document.getElementById('uiDialogOverlay')).zIndex) >= 300")) === true);
  check("棋盘仅有三档且无自定义", (await evaluate("(()=>{const s=document.getElementById('bsPreset'); return s && s.options.length===3 && !document.getElementById('bsCols') && !document.getElementById('bsRows') && [...s.options].every(o=>o.value!=='custom');})()")) === true);
  check("三档命名正确", (await evaluate("[...document.getElementById('bsPreset').options].map(o=>o.textContent).join('|')")) === "快速 · 8×8|休闲 · 12×12|标准 · 18×18");
  check("18×18 隐藏不适用的神经档", (await evaluate("document.querySelector('[data-level=\"neural\"]').hidden && document.querySelector('[data-level=\"experiment\"]').hidden")) === true);
  await evaluate("const p=document.getElementById('bsPreset'); p.value='12x12'; p.dispatchEvent(new Event('change')); true");
  check("三档均隐藏不适用的神经档", (await evaluate("document.querySelector('[data-level=\"neural\"]').hidden && document.querySelector('[data-level=\"experiment\"]').hidden")) === true);
  await ensureStartMenu();
  const menuHit = await evaluate("(()=>{const b=document.getElementById('menuLocal'); const r=b.getBoundingClientRect(); const e=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); const gm=document.getElementById('gameMenuOverlay'); return e ? `${e.tagName}#${e.id}|${e.closest('.overlay')?.id}|gmHidden=${gm?.hidden}|disp=${gm?getComputedStyle(gm).display:'?'}` : 'none';})()");
  check("玩家对战按钮未被遮挡", menuHit.startsWith("BUTTON#menuLocal"), menuHit);
  await ensureStartMenu(); await click("#menuLocal", "玩家对战");
  check("点击玩家对战进入对局", (await evaluate("window.__danteng.started")) === true);
  check("主菜单已隐藏", (await evaluate("document.getElementById('homeOverlay').hidden")) === true);

  // 0. 命中检测：格子中心点必须命中 .cell，而不是被图层挡住
  check("格子中心可被鼠标命中", (await hit('.cell[data-c="0"][data-r="10"]'))?.includes("cell"));
  check("墙位中心可被鼠标命中", (await hit('.slot[data-kind="v"][data-c="0"][data-r="9"]'))?.includes("slot"));

  // 热区收窄：距格线 1.8% 板宽的位置应仍属于格子，而不是墙位
  const nearLine = await evaluate(`(() => {
    const b = document.getElementById('board').getBoundingClientRect();
    const cols = window.__danteng.state.cols || 12;
    const x = b.x + b.width * (3 / cols + 0.018);
    const y = b.y + b.height * (5.5 / 12);
    const t = document.elementFromPoint(x, y);
    return t ? t.className : null;
  })()`);
  check("靠近格线但不压线时命中格子", String(nearLine).includes("cell"));

  // 1. 点击格子生成移动预览
  await click('.cell[data-c="0"][data-r="10"]', "A-11");
  check("点击格子生成移动预览", (await state("!!g.preview && g.preview.action.dir === 'up'")) === true);
  check("预览后确认按钮可用", (await evaluate("!document.getElementById('confirm').disabled")) === true);

  // 2. 确认落子
  await click("#confirm", "确认");
  check("确认后棋子移动到位", (await state("s.players[0].c === 0 && s.players[0].r === 10")) === true);
  check("行动后切换回合", (await state("s.turn === 1")) === true);

  // 橙方预选应使用橙色样式
  await click('.cell[data-c="11"][data-r="10"]', "L-11");
  check("橙方预选格带 p1 样式",
    (await evaluate("!!document.querySelector('.cell.preview.p1')")) === true);
  await click("#cancel", "取消");

  // 3. 封墙（棋盘中部，不是终点排）
  await click('.slot[data-kind="v"][data-c="0"][data-r="9"]', "墙 A-B-10");
  check("点击中部墙位生成预览", (await state("!!g.preview && g.preview.action.type === 'wall'")) === true);
  await click("#confirm", "确认");
  check("中部墙已放置", (await state("s.vWall[0 * 12 + 9] === 1")) === true);
  check("封墙计数 +1", (await state("s.wallsPlaced === 1")) === true);

  // 4. 已占用的墙位不响应
  const turnBefore = await state("s.turn");
  await click('.slot[data-kind="v"][data-c="0"][data-r="9"]', "已占用墙位");
  check("已占用墙位不响应",
    (await state("s.wallsPlaced === 1")) === true && (await state("s.turn")) === turnBefore);

  // 5. 非相邻格子不产生预览
  await click('.cell[data-c="5"][data-r="5"]', "远处格子");
  check("非相邻格子不产生预览", (await state("g.preview === null")) === true);

  // 6. 封顶（终点排）
  await click('.slot[data-kind="top"][data-c="2"]', "C 列顶端格线");
  check("点击顶端格线生成封顶预览",
    (await state("!!g.preview && g.preview.action.kind === 'top'")) === true);
  await click("#cancel", "取消");
  check("取消后预览清空", (await state("g.preview === null")) === true);

  // 列标签不再是墙位：站在别处时点击标签不应产生任何预览
  await click('.colSlot[data-c="4"]', "E 列标签");
  check("列标签不再作为墙位响应", (await state("g.preview === null")) === true);

  // 7. 重新开始（会弹确认框，脚本自动接受）
  await evaluate("window.__uiAutoConfirm = true; true");
  await click("#homeBtn", "菜单");
  await sleep(120);
  await click('[data-gm="restart"]', "重新开始");
  await sleep(200);
  check("重新开始后回到初始局面",
    (await state("s.plies === 0 && s.wallsPlaced === 0 && s.players[0].c === 0 && s.players[0].r === 11")) === true);

  // 8. 悔棋：只走一步时，对手也能撤回（这是之前静默失败的情况）
  await click('.cell[data-c="0"][data-r="10"]', "A-11");
  await click("#confirm", "确认");
  check("走一步后共 1 手", (await state("s.plies === 1")) === true);

  await click("#undo", "悔棋");
  check("悔棋弹出对方确认框", (await evaluate("!document.getElementById('undoOverlay').hidden")) === true);
  await click("#undoNo", "拒绝");
  check("对方拒绝后局面不变", (await state("s.plies === 1")) === true);

  await click("#undo", "悔棋");
  await click("#undoYes", "同意");
  await sleep(150);
  check("单步也能悔棋", (await state("s.plies === 0 && s.turn === 0")) === true);
  check("悔棋后棋子回位", (await state("s.players[0].c === 0 && s.players[0].r === 11")) === true);
  check("悔棋次数扣减到发起方", (await state("g.undoLeft[1] === 2")) === true);

  // 8b. 双方各走一步后，撤销最近一手
  await click('.cell[data-c="0"][data-r="10"]', "A-11");
  await click("#confirm", "确认");
  await click('.cell[data-c="11"][data-r="10"]', "L-11");
  await click("#confirm", "确认");
  check("双方各走一步后共 2 手", (await state("s.plies === 2")) === true);

  await click("#undo", "悔棋");
  await click("#undoYes", "同意");
  await sleep(150);
  check("撤销最近一手后剩 1 手", (await state("s.plies === 1 && s.turn === 1")) === true);
  check("被撤销的棋子回到原位", (await state("s.players[1].c === 11 && s.players[1].r === 11")) === true);

  // 9. 计时器在倒数（读取当前行棋方的计时块）
  const cur = await state("s.turn");
  const c0 = Number(await evaluate(`document.getElementById('clk${cur}').textContent`));
  await sleep(1300);
  const c1 = Number(await evaluate(`document.getElementById('clk${cur}').textContent`));
  check("计时器在倒数", c1 < c0, `${c0} → ${c1}`);

  // 10. 默认开启超时代走：把当前方本步与时间库清零，等待自动走子
  const pliesBefore = await state("s.plies");
  const turnBefore2 = await state("s.turn");
  check("默认开启超时代走", (await state("g.timeoutAutoMove")) === true);
  await evaluate(`(() => {
    const g = window.__danteng;
    const t = g.state.turn;
    g.clocks.moveLeft = 0.2;
    g.clocks.banks[t] = 0;
    g.lastTs = performance.now();
  })()`);
  await sleep(900);
  check("超时后系统自动走了一步", (await state("s.plies")) === pliesBefore + 1);
  check("超时后切换到对方回合", (await state("s.turn")) === 1 - turnBefore2);

  // 10b. 关闭超时代走后，超时判负
  await click("#homeBtn", "菜单");
  await sleep(150);
  await evaluate("window.__uiAutoConfirm = true; true");
  await click('[data-gm="home"]', "返回主菜单");
  await sleep(200);
  await ensureStartMenu(); await click("#menuLocal", "玩家对战");
  await sleep(200);
  const pliesBefore2 = await state("s.plies");
  const turnBefore3 = await state("s.turn");
  await evaluate(`(() => {
    const g = window.__danteng;
    g.timeoutAutoMove = false;
    const t = g.state.turn;
    g.clocks.moveLeft = 0.2;
    g.clocks.banks[t] = 0;
    g.lastTs = performance.now();
  })()`);
  await sleep(900);
  check("关闭后超时不再自动走子", (await state("s.plies")) === pliesBefore2);
  check("关闭后超时方判负", (await state("s.winner")) === 1 - turnBefore3);
  check("关闭后超时游戏结束", (await state("g.gameOver")) === true);

  // 10c. 不限时：计时不再推进，超时也不结算
  if (await evaluate("!document.getElementById('resultFull').hidden")) {
    await click("#rfHome", "返回主菜单");
  } else {
    await click("#toHome", "返回主菜单");
  }
  await sleep(250);
  await ensureStartMenu(); await click("#menuLocal", "玩家对战");
  await sleep(200);
  const pliesBefore3 = await state("s.plies");
  await evaluate(`(() => {
    const g = window.__danteng;
    g.untimed = true;
    const t = g.state.turn;
    g.clocks.moveLeft = 0.2;
    g.clocks.banks[t] = 0;
    g.lastTs = performance.now();
  })()`);
  await sleep(900);
  check("不限时后超时也不走子", (await state("s.plies")) === pliesBefore3);
  check("不限时后游戏不会结束", (await state("g.gameOver")) === false);

  // 11. 人机：从主菜单进入“人机 · 普通”
  await click("#homeBtn", "菜单");
  await sleep(150);
  await evaluate("window.__uiAutoConfirm = true; true");
  await click('[data-gm="home"]', "返回主菜单");
  await sleep(200);
  await ensureStartMenu(); await click("#menuAI", "人机对战");
  await click('.menuItem[data-level="normal"]', "普通");
  await sleep(150);
  check("进入人机模式", (await evaluate("window.__danteng.aiSeat !== null")) === true);
  check("顶部计时长条已渲染", /%$/.test(await evaluate("document.getElementById('turnBarFill').style.width")));
  const aiPlies = await state("s.plies");
  await click('.cell[data-c="0"][data-r="10"]', "A-11");
  await click("#confirm", "确认");
  await sleep(150);
  check("电脑思考时显示提示条", (await evaluate("!document.getElementById('thinking').hidden")) === true);
  await sleep(1400);
  check("人机模式电脑自动应手", (await state("s.plies")) === aiPlies + 2);
  check("AI action recorded", (await evaluate("window.__danteng.recorder.actions.length")) === 2);
  await evaluate("window.__gl.openReplay(window.__danteng.recorder); true");
  await sleep(150);
  check("AI replay opens", (await evaluate("!document.getElementById('replayBar').hidden && document.querySelectorAll('#board .cell').length > 0")) === true);
  await click('[data-rp="close"]', "退出复盘");
  await sleep(120);
  if (await evaluate("!document.getElementById('gameMenuOverlay').hidden")) {
    await click('[data-gm="resume"]', "继续对局");
  }
  check("电脑应手后轮回人类", (await state("s.turn")) === 0);

  // 12. 对局菜单：返回、设置、继续
  await click("#homeBtn", "菜单");
  await sleep(250);
  check("对局中菜单打开游戏菜单",
    (await evaluate("!document.getElementById('gameMenuOverlay').hidden")) === true
    && (await evaluate("window.__danteng.started")) === true
    && (await evaluate("window.__danteng.paused")) === true);

  await click('[data-gm="settings"]', "设置");
  check("对局中可打开设置", (await evaluate("!document.getElementById('settingsOverlay').hidden")) === true);
  check("设置面板有 5 个主题",
    (await evaluate("document.querySelectorAll('#themePicker .themeCard').length")) === 5);
  check("UI 扩展接口可用",
    (await evaluate("!!window.__dantengUI && window.__dantengUI.version === '1.0'")) === true);
  await evaluate("window.__dantengUI.registerBoardSkin({id:'review-board',name:'验收棋盘'}); window.__dantengUI.setBoardSkin('review-board'); window.__dantengUI.registerSound('review',()=>{}); window.__dantengUI.playSound('review'); true");
  check("棋盘皮肤接口生效",
    (await evaluate("document.documentElement.dataset.boardSkin")) === "review-board");
  await click('#themePicker [data-theme-choice="wood"]', "木质棋院");
  check("可以切换主题",
    (await evaluate("document.documentElement.dataset.theme")) === "wood"
    && (await evaluate("document.querySelector('#themePicker .themeCard.active')?.dataset.themeChoice")) === "wood");
  check("主题切换立即生效",
    (await evaluate("document.documentElement.dataset.theme==='wood' && getComputedStyle(document.getElementById('board')).backgroundColor !== 'rgb(29, 40, 49)'")) === true);
  await click('#themePicker [data-theme-choice="classic"]', "经典暗色");
  await evaluate(`(() => {
    document.getElementById('setMove').value = '40';
    document.getElementById('setBank').value = '200';
    document.getElementById('setUndo').value = '2';
  })()`);
  await click("#settingsSave", "保存");
  check("设置写入状态",
    (await evaluate("window.__danteng.settings.perMove")) === 40
    && (await evaluate("window.__danteng.settings.undoLimit")) === 2);
  check("设置关闭后回到游戏菜单",
    (await evaluate("!document.getElementById('gameMenuOverlay').hidden")) === true);
  await click('[data-gm="replay"]', "复盘本局");
  await sleep(150);
  check("游戏菜单复盘使用棋盘", (await evaluate("!document.getElementById('replayBar').hidden")) === true);
  await click('[data-rp="close"]', "退出复盘");
  await sleep(150);
  check("退出复盘返回游戏菜单",
    (await evaluate("!document.getElementById('gameMenuOverlay').hidden")) === true);
  await click('[data-gm="library"]', "棋谱库");
  await sleep(120);
  check("棋谱库入口可用", (await evaluate("typeof window.__openLibrary === 'function' && typeof window.__gl.openLibrary === 'function'")) === true);
  const libState = await evaluate("(()=>{const m=document.querySelector('.glModal'); return m ? `conn=${m.isConnected},hidden=${m.hidden},display=${getComputedStyle(m).display}` : 'none';})()");
  check("游戏菜单可打开棋谱库", libState.includes("hidden=false") && libState.includes("display=flex"), libState);
  await evaluate("document.querySelectorAll('.glModal').forEach(m=>m.hidden=true); true");

  await click('[data-gm="resume"]', "继续对局");
  check("继续对局后取消暂停",
    (await evaluate("window.__danteng.paused")) === false
    && (await evaluate("document.getElementById('gameMenuOverlay').hidden")) === true);

  await click("#homeBtn", "菜单");
  await evaluate("window.__uiAutoConfirm = true; true");
  await click('[data-gm="home"]', "返回主菜单");
  await sleep(150);
  check("可以从游戏菜单返回主菜单且不丢局",
    (await evaluate("!document.getElementById('homeOverlay').hidden")) === true
    && (await evaluate("window.__danteng.started")) === true
    && (await evaluate("!document.getElementById('homeBackBtn').hidden")) === true);
  await click("#homeBackBtn", "返回对局");
  await sleep(150);
  check("主菜单可返回对局",
    (await evaluate("!document.getElementById('gameMenuOverlay').hidden")) === true
    && (await evaluate("window.__danteng.started")) === true);
  await click('[data-gm="home"]', "返回主菜单");
  await sleep(120);

  await ensureStartMenu(); await click("#menuLocal", "玩家对战");
  check("新局按设置初始化悔棋次数", (await evaluate("window.__danteng.undoLeft[0]")) === 2);
  const cNew = Number(await evaluate("document.getElementById('clk0').textContent"));
  check("新局按设置初始化计时", cNew >= 38 && cNew <= 40, `显示 ${cNew}`);

  // 13. 越线：站在第 1 行时，点自己的格子即可越线
  await evaluate(`(() => {
    const g = window.__danteng;
    g.state.players[0] = { c: 0, r: 0 };
    g.state.players[1] = { c: 9, r: 4 };
    g.state.turn = 0;
    g.state.topWall[0] = 0;
  })()`);
  await click('.cell[data-c="0"][data-r="0"]', "自己所在的格子");
  check("点自己的格子触发越线预览",
    (await state("g.preview && g.preview.action.dir === 'up'")) === true);
  await click("#confirm", "确认");
  await sleep(450);
  check("越线后判定获胜", (await state("s.winner === 0")) === true);
  check("结算页显示获胜",
    (await evaluate("document.getElementById('panelTitle').textContent")) === "左方获胜");
  check("本地双人结算全屏左右分栏",
    (await evaluate("!document.getElementById('resultFull').hidden")) === true
    && (await evaluate("document.getElementById('rfLeft').textContent")) === "你赢了"
    && (await evaluate("document.getElementById('rfRight').textContent")) === "你输了");

  // 14. 掷骰选边：移除“跳过掷骰”的注入脚本后重新加载
  await send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  await send("Page.navigate", { url: BASE });
  for (let i = 0; i < 60; i++) {
    await sleep(150);
    const ready = await evaluate("!!(window.__danteng && window.__danteng.state)").catch(() => false);
    if (ready) break;
  }
  await ensureStartMenu(); await click("#menuLocal", "玩家对战");
  check("开局进入掷骰界面", (await evaluate("!document.getElementById('diceOverlay').hidden")) === true);

  // 新版开局先让玩家确认「超时代走 / 不限时」，点「开始掷骰」才掷
  const startBtn = await evaluate("!!document.querySelector('#diceChoices .btn.primary')");
  if (startBtn) await click("#diceChoices .btn.primary", "开始掷骰");

  let rolled = false;
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    rolled = await evaluate("!!document.querySelector('#diceChoices [data-priority]')");
    if (rolled) break;
  }
  check("掷骰后出现“先手 / 选边”选项", rolled);

  // 大点者选“先手”：小点者去选边
  const chooser = await evaluate("window.__danteng.diceChooser");
  await click('[data-priority="first"]', "我要先手");
  check("选先手后由对方选边", (await evaluate("!!document.querySelector('#diceChoices [data-side]')")) === true);
  check("先手方是大点者", (await evaluate("window.__danteng.diceFirstPerson")) === chooser);

  await click('[data-side="0"]', "执左");
  await sleep(120);
  check("选边后进入对局", (await evaluate("window.__danteng.started")) === true);
  check("先手方执右（对方选了左）", (await state("s.turn")) === 1);

  // 再开一局，测“我要选边”分支
  await send("Page.navigate", { url: BASE });
  for (let i = 0; i < 60; i++) {
    await sleep(150);
    const ready = await evaluate("!!(window.__danteng && window.__danteng.state)").catch(() => false);
    if (ready) break;
  }
  await ensureStartMenu(); await click("#menuLocal", "玩家对战");
  {
    const gate = await evaluate("!!document.querySelector('#diceChoices .btn.primary')");
    if (gate) await click("#diceChoices .btn.primary", "开始掷骰");
  }
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    rolled = await evaluate("!!document.querySelector('#diceChoices [data-priority]')");
    if (rolled) break;
  }
  await click('[data-priority="side"]', "我要选边");
  check("选边分支由自己选边", (await evaluate("!!document.querySelector('#diceChoices [data-side]')")) === true);
  const chooser2 = await evaluate("window.__danteng.diceChooser");
  check("选边时先手是对方", (await evaluate("window.__danteng.diceFirstPerson")) !== chooser2);
  await click('[data-side="0"]', "执左");
  await sleep(120);
  check("先手方执右（自己选了左）", (await state("s.turn")) === 1);

  // 15. 所有模式都有认输：本地局点两次即可结束
  check("对局中显示认输按钮", (await evaluate("!document.getElementById('resign').hidden")) === true);
  await click("#resign", "认输");
  await click("#resign", "认输");
  await sleep(500);
  check("认输后结束对局", (await evaluate("window.__danteng.gameOver")) === true);
  check("结算页说明是认输",
    (await evaluate("document.getElementById('panelDesc').textContent")).includes("认输"));

  check("认输后自动保存棋谱",
    (await evaluate("JSON.parse(localStorage.getItem('danteng.gamelib.games.v2')||'[]').length > 0")) === true);
  await evaluate("document.querySelector('#glResultBar button').click(); true");
  await sleep(120);
  const savedReason = await evaluate("(()=>{const a=JSON.parse(localStorage.getItem('danteng.gamelib.games.v2')||'[]'); return a.slice(-5).map(g=>`${g.endReason}|${g.result?.endReason}`).join(',');})()");
  check("手动保存不覆盖认输终局原因", savedReason.includes("resign"), savedReason);
  await evaluate("[...document.querySelectorAll('#glBar button')].find(b=>b.textContent.includes('棋谱库')).click(); true");
  await sleep(200);
  check("棋谱库弹窗可打开", (await evaluate("!!document.querySelector('.glModal:not([hidden])')")) === true);
  await evaluate("[...document.querySelectorAll('#libraryOverlay .libActions .btn')].find(b=>b.textContent.trim()==='复盘').click(); true");
  await sleep(200);
  check("棋谱库复盘可打开", (await evaluate("(()=>{const a=JSON.parse(localStorage.getItem('danteng.gamelib.games.v2')||'[]'); const g=a[0]; if(!g) return false; return !document.getElementById('replayBar').hidden && document.querySelectorAll('#board .cell').length === g.initialState.cols*g.initialState.rows;})()")) === true);
  await click('[data-rp="close"]', "退出复盘");

  // 平局后点「再来一局」：结算面板必须关掉，不能一直挂在屏幕中央
  await evaluate("window.__danteng.state.winner = 'draw'; window.__ui.showResult(); true");
  await sleep(120);
  check("平局结算面板已显示", (await evaluate("!document.getElementById('overlay').hidden")) === true);
  check("平局结算全屏覆盖", (await evaluate("(()=>{const o=document.getElementById('overlay'); const r=o.getBoundingClientRect(); return o.classList.contains('resultScreen') && Math.round(r.width)===innerWidth && Math.round(r.height)===innerHeight;})()")) === true);
  check("结算页有醒目复盘按钮", (await evaluate("!!document.getElementById('resultReplay') && !document.getElementById('resultReplay').hidden")) === true);
  await evaluate("document.getElementById('resultReplay').click(); document.getElementById('resultReplay').click(); true");
  await sleep(150);
  check("重复点击复盘不叠加",
    (await evaluate("document.querySelectorAll('#replayBar').length === 1 && document.querySelectorAll('#replayLayer').length === 1")) === true);
  await click('[data-rp="trace"]', "轨迹：全部");
  check("复盘轨迹可切换全部", (await evaluate("document.querySelector('[data-rp=\"trace\"]').textContent.includes('全部')")) === true);
  await click('[data-rp="trace"]', "轨迹：近5手");
  check("复盘轨迹可切回近5手", (await evaluate("document.querySelector('[data-rp=\"trace\"]').textContent.includes('近5手')")) === true);
  await click('[data-rp="settings"]', "复盘设置");
  check("复盘时可打开设置", (await evaluate("!document.getElementById('settingsOverlay').hidden")) === true);
  await click("#settingsCancel", "取消");
  check("关闭设置后仍在复盘", (await evaluate("!document.getElementById('replayBar').hidden")) === true);
  await click('[data-rp="close"]', "退出复盘");
  await sleep(120);
  if (await evaluate("!document.getElementById('resultFull').hidden")) {
    await click("#rfAgain", "再来一局");
  } else {
    await click("#again", "再来一局");
  }
  await sleep(200);
  check("再来一局后结算面板已关闭", (await evaluate("document.getElementById('overlay').hidden")) === true);

  // GL 棋谱库与宗师+入口
  check("棋谱库工具栏存在", (await evaluate("!!document.getElementById('glBar')")) === true);
  check("宗师+测试入口存在",
    (await evaluate("[...document.querySelectorAll('[data-level]')].some(b=>b.dataset.level==='grandmasterPlus')")) === true);
  await evaluate("window.__uiAutoConfirm = true; window.__uiAutoPrompt = '自动测试局面'; true");
  await evaluate("window.__gl.openLibrary('games'); true");
  await sleep(120);
  check("顶栏棋谱库可打开", (await evaluate("!!document.querySelector('.glModal:not([hidden])')")) === true);
  check("棋谱库有保存局面", (await evaluate("!!document.getElementById('glSavePos')")) === true);
  await click("#glSavePos", "保存当前局面");
  await sleep(120);
  check("保存局面写入本地库",
    (await evaluate("JSON.parse(localStorage.getItem('danteng.gamelib.positions.v2')||'[]').length > 0")) === true);
  await evaluate("document.querySelectorAll('.glModal').forEach(m=>m.hidden=true); true");
  if ((await evaluate("window.__danteng.recorder.actions.length")) === 0) {
    await click(".slot-v", "放墙");
    await click("#confirm", "确认");
    await sleep(150);
  }
  await evaluate("window.__rpTest = window.__danteng.recorder; window.__gl.openReplay(window.__rpTest); true");
  await sleep(150);
  check("复盘棋盘已渲染", (await evaluate("!document.getElementById('replayBar').hidden && document.querySelectorAll('#board .cell').length")) ===
    (await evaluate("window.__rpTest.initialState.cols * window.__rpTest.initialState.rows")));
  check("复盘层唯一且无重复",
    (await evaluate("document.querySelectorAll('#replayLayer').length === 1 && document.querySelectorAll('#replayBar').length === 1")) === true);
  await click('[data-rp="last"]', "末尾");
  await sleep(120);
  check("复盘标注层已创建", (await evaluate("!!document.getElementById('replayLayer')")) === true);
  await click('[data-rp="close"]', "退出复盘");
  await sleep(120);

  ws.close();
} catch (e) {
  console.error("UI-CHECK-ERROR", e && (e.stack || e.message || e));
  check("执行过程", false, e.message);
} finally {
  proc.kill();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.detail ? "  (" + r.detail + ")" : ""}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) process.exitCode = 1;
}
