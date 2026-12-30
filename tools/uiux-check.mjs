import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9451;
const url = "http://127.0.0.1:5173/?nodice=1";
const profile = mkdtempSync(join(tmpdir(), "danteng-viewport-"));
const proc = spawn(EDGE, ["--no-proxy-server", "--headless=new", "--disable-gpu", "--no-first-run", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function target() {
  for (let i = 0; i < 60; i++) { try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); const p = l.find((x) => x.type === "page"); if (p) return p; } catch {} await sleep(250); }
  throw new Error("no target");
}
const t = await target();
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let id = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send("Page.enable"); await send("Runtime.enable");
await send("Page.navigate", { url }); await sleep(1200);
for (const [width, height] of [[375, 812], [768, 1024], [1440, 900]]) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await sleep(350);
  const home = await ev(`(()=>{const r={sw:document.documentElement.scrollWidth,iw:innerWidth,sh:document.documentElement.scrollHeight,ih:innerHeight}; const b=document.getElementById('board').getBoundingClientRect(); r.board=[Math.round(b.left),Math.round(b.right),Math.round(b.top),Math.round(b.bottom)]; return r;})()`);
  await ev("document.getElementById('menuLocal').click()"); await sleep(250);
  const game = await ev(`(()=>{const r={sw:document.documentElement.scrollWidth,iw:innerWidth}; for(const id of ['topbar','boardWrap','actionbar']){const e=document.getElementById(id)||document.querySelector('.'+id); if(e){const b=e.getBoundingClientRect(); r[id]=[Math.round(b.left),Math.round(b.right),Math.round(b.top),Math.round(b.bottom)];}} return r;})()`);
  const geomOk = home.sw <= home.iw && game.sw <= game.iw
    && game.boardWrap && game.boardWrap[0] >= 0 && game.boardWrap[1] <= width
    && game.topbar && game.topbar[1] <= width && game.actionbar && game.actionbar[1] <= width;
  console.log(`${geomOk ? "PASS" : "FAIL"} ${width}x${height} 无横向溢出`, JSON.stringify({ home: home.sw, game: game.sw, boardWrap: game.boardWrap }));
  if (!geomOk) process.exitCode = 1;
  await send("Page.navigate", { url }); await sleep(700);

  // 排行榜视图与登录弹窗同样不得横向溢出
  await ev("document.getElementById('modeBoard')?.click(); true"); await sleep(250);
  const lbSw = await ev("document.documentElement.scrollWidth");
  await ev("document.querySelector('#lbPanel button')?.click(); true"); await sleep(150);
  await ev("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true");
  await ev("document.getElementById('accountLoginBtn')?.click(); true"); await sleep(200);
  const authCardW = await ev("document.querySelector('.authCard')?.getBoundingClientRect().width || 0");
  const extraOk = lbSw <= width && authCardW > 0 && authCardW <= width;
  console.log(`${extraOk ? "PASS" : "FAIL"} ${width}x${height} 排行榜与登录弹窗无横向溢出`, JSON.stringify({ lbSw, authCardW: Math.round(authCardW) }));
  if (!extraOk) process.exitCode = 1;
  await send("Page.navigate", { url }); await sleep(700);
}
ws.close(); proc.kill();
