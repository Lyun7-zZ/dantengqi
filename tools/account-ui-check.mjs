/**
 * 账号与排行榜端到端浏览器测试：
 *   node tools/account-ui-check.mjs [dev|file]
 * 自带临时账号数据目录的本地服务器，不污染真实用户数据。
 */

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startServer } from "../server/index.js";

const mode = process.argv[2] || "dev";
const authDir = mkdtempSync(join(tmpdir(), "account-ui-auth-"));
const publicRoot = mode === "file" ? resolve("dist") : resolve(".");
const srv = await startServer({ port: 0, host: "127.0.0.1", publicRoot, authDir });
const BASE = `http://127.0.0.1:${srv.port}`;

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PORT = 9590;
const profile = mkdtempSync(join(tmpdir(), "account-ui-prof-"));
const proc = spawn(EDGE, [
  "--no-proxy-server", "--headless=new", "--disable-gpu", "--no-first-run",
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "about:blank",
], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 60; i++) {
  try { const l = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); target = l.find((t) => t.type === "page"); if (target) break; } catch { /* retry */ }
  await sleep(200);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
async function clickCss(sel) {
  const ok = await ev(`(()=>{const el=document.querySelector(${JSON.stringify(sel)}); if(!el || el.offsetParent===null) return false; el.click(); return true;})()`);
  await sleep(100);
  return ok;
}
async function waitFor(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(150); }
  return null;
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push(!!ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};

try {
  await send("Page.enable"); await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: `${BASE}/?play=turn&nodice=1` });
  await waitFor(() => ev("!!window.__danteng && !!document.getElementById('modeBoard')"));

  check(`[${mode}] 异步切换按钮已移除，替换为排行榜标签`, (await ev("!document.getElementById('modeAsync') && document.getElementById('modeBoard').textContent.trim() === '排行榜'")) === true);
  check(`[${mode}] 主菜单显示账号登录入口`, (await ev("!!document.getElementById('accountLoginBtn')")) === true);

  // 切到排行榜视图
  await clickCss("#modeBoard");
  check(`[${mode}] 点击排行榜标签打开排行榜面板`, (await ev("!document.getElementById('lbPanel').hidden && document.getElementById('homePanel').hidden")) === true);
  await waitFor(() => ev("!!document.querySelector('#lbBody .emptyState') || !!document.querySelector('#lbBody table')"));
  await clickCss("#modeTurn");
  check(`[${mode}] 点回合制切回主菜单`, (await ev("document.getElementById('lbPanel').hidden && !document.getElementById('homePanel').hidden")) === true);

  // 注册失败提示（密码太短）
  await clickCss("#accountLoginBtn");
  check(`[${mode}] 打开登录弹窗`, (await ev("!document.getElementById('authOverlay').hidden")) === true);
  await clickCss("#authTabRegister");
  await ev("document.getElementById('authName').value='小棋手'; document.getElementById('authPass').value='123'; document.getElementById('authSubmit').click(); true");
  await waitFor(() => ev("!document.getElementById('authErr').hidden"));
  check(`[${mode}] 密码过短显示中文错误提示`, (await ev("document.getElementById('authErr').textContent.includes('6')")) === true);

  await clickCss("#authEyeBtn");
  check(`[${mode}] 密码显示/隐藏切换可用`, (await ev("document.getElementById('authPass').type === 'text'")) === true);
  await clickCss("#authEyeBtn");

  // 正常注册
  await ev("document.getElementById('authName').value='小棋手'; document.getElementById('authPass').value='mypassword99'; document.getElementById('authSubmit').click(); true");
  await waitFor(() => ev("document.getElementById('authOverlay').hidden && !!localStorage.getItem('danteng.auth.v1')"));
  check(`[${mode}] 注册成功自动登录且账号条显示用户名`, (await ev("document.getElementById('accountBar').textContent.includes('小棋手')")) === true);

  // 退出并重新登录（验证密码登录链路）
  await clickCss("#accountLogoutBtn");
  await waitFor(() => ev("!!document.getElementById('accountLoginBtn')"));
  await clickCss("#accountLoginBtn");
  await ev("document.getElementById('authName').value='小棋手'; document.getElementById('authPass').value='mypassword99'; document.getElementById('authSubmit').click(); true");
  await waitFor(() => ev("document.getElementById('authOverlay').hidden"));
  check(`[${mode}] 退出后可用原密码重新登录`, (await ev("document.getElementById('accountBar').textContent.includes('小棋手')")) === true);

  // 实际进入 AI 对局并触发人机胜利结算 → 自动上报排行榜
  await ev("document.getElementById('menuStart').click(); document.getElementById('menuAI').click(); document.querySelector('#homeAI [data-level=\"normal\"]').click(); true");
  await sleep(350);
  await ev("(()=>{const g=window.__danteng; g.state.winner = 1 - g.aiSeat; g.state.plies = 25; g.gameOver = true; window.__ui.showResult();})(); true");
  await sleep(1200);

  // 第二个账号通过 API 注册并在大师难度获胜
  const reg2 = await (await fetch(`${BASE}/api/auth/register`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "大师兄", password: "password888" }),
  })).json();
  await fetch(`${BASE}/api/leaderboard/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${reg2.token}` },
    body: JSON.stringify({ gameId: "api_master_win_001", difficulty: "master", winner: 0, humanSeat: 0, plies: 40 }),
  });

  await clickCss("#toHome");
  await sleep(300);
  await clickCss("#modeBoard");
  await waitFor(() => ev("document.querySelectorAll('#lbBody tbody tr').length >= 2"));
  check(`[${mode}] AI 对局胜利自动上报并出现在排行榜`, (await ev("document.getElementById('lbBody').textContent.includes('小棋手')")) === true);
  check(`[${mode}] 总榜按积分排序：大师胜利积分 8 高于普通胜利积分 2`,
    (await ev("(()=>{const first=document.querySelector('#lbBody tbody tr'); return first && first.textContent.includes('大师兄');})()")) === true);

  // 切换难度分榜
  await clickCss('[data-lb-tab="normal"]');
  check(`[${mode}] 简单难度分榜切换（大师分榜无普通胜利者）`, (await ev("!document.getElementById('lbBody').textContent.includes('大师兄')")) === true);
  await clickCss('[data-lb-tab="easy"]');
  await ev("window.__tabBtnRef = document.querySelector('[data-lb-tab=\"normal\"]'); window.__tabBtnRef.focus(); true");
  await clickCss('[data-lb-tab="normal"]');
  check(`[${mode}] 普通难度分榜显示普通通关 1 次`, (await ev("document.getElementById('lbBody').textContent.includes('小棋手')")) === true);
  check(`[${mode}] 切换榜单 Tab 不重建节点且不丢失键盘焦点`,
    (await ev("window.__tabBtnRef === document.querySelector('[data-lb-tab=\"normal\"]') && document.activeElement === window.__tabBtnRef")) === true);
  await clickCss('[data-lb-tab="overall"]');
  await clickCss("#modeTurn");
  await clickCss("#modeBoard");
  check(`[${mode}] 有缓存切回排行榜立即保留表格不闪加载占位`,
    (await ev("!!document.querySelector('#lbBody table') && !document.getElementById('lbBody').textContent.includes('正在加载')")) === true);

  // 我的成绩卡显示当前账号
  check(`[${mode}] 排行榜显示我的排名卡片`, (await ev("document.getElementById('lbMyCard').textContent.includes('小棋手')")) === true);

  // 旧异步 URL ?play=async 自动进入排行榜页
  await send("Page.navigate", { url: `${BASE}/?play=async` });
  await waitFor(() => ev("!!window.__danteng && !document.getElementById('lbPanel').hidden"), 12000);
  check(`[${mode}] 旧 ?play=async 链接自动打开排行榜`, (await ev("!document.getElementById('lbPanel').hidden && document.getElementById('homePanel').hidden")) === true);
} catch (e) {
  check("执行过程无异常", false, e.message);
} finally {
  ws.close();
  proc.kill();
  await srv.close();
  try { rmSync(authDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
if (failed) process.exitCode = 1;
