/**
 * 入口：初始化主题与弹窗栈，决定加载回合制还是同时行动控制器。
 * 切换玩法标签时直接导航到对应 play 参数重新加载页面，保证控制器与界面永远一致。
 */

import { applyTheme, initThemePicker, loadTheme } from "./src/theme.js";
import { installUIExtensions } from "./src/ui-ext.js";
import { uiModal } from "./src/ui/modal.js";
import { uiSetHomeLevel } from "./src/ui/components.js";

uiModal.init();
installUIExtensions();
applyTheme(loadTheme());

const params = new URLSearchParams(location.search);
const urlPlay = params.get("play");
let play = "turn";
try {
  const saved = sessionStorage.getItem("danteng.play");
  if (urlPlay === "async" || urlPlay === "turn") play = urlPlay;
  else if (saved === "async" || saved === "turn") play = saved;
} catch {
  play = urlPlay === "async" ? "async" : "turn";
}

const LABELS = {
  turn: {
    root: "用墙拖慢对手，率先越过终点线",
    start: "选择一种对战方式",
    ai: "选择电脑难度",
    levels: "简单 / 普通 / 困难 / 大师 / 宗师 / 地狱",
    net: "房间码 · 服务器联机",
    visibleLevels: ["easy", "normal", "hard", "master", "grandmaster", "grandmasterPlus", "hell"],
  },
  async: {
    root: "同时行动 · 各自选定后一起结算",
    start: "选择一种对战方式（10×12 棋盘）",
    ai: "选择电脑难度（同时行动）",
    levels: "简单 / 普通 / 困难 / 大师",
    net: "房间码 · 服务器联机（10×12）",
    visibleLevels: ["easy", "normal", "hard", "master"],
  },
};

const turnBtn = document.getElementById("modeTurn");
const asyncBtn = document.getElementById("modeAsync");

function applyMode(next) {
  play = next;
  document.documentElement.dataset.play = next;
  try { sessionStorage.setItem("danteng.play", next); } catch { /* 隐私模式忽略 */ }

  const cfg = LABELS[next];
  turnBtn.classList.toggle("active", next === "turn");
  asyncBtn.classList.toggle("active", next === "async");
  turnBtn.setAttribute("aria-pressed", String(next === "turn"));
  asyncBtn.setAttribute("aria-pressed", String(next === "async"));

  const modeBadge = document.getElementById("modeBadge");
  if (modeBadge) modeBadge.textContent = next === "turn" ? "回合制" : "同时行动";

  const rt = document.getElementById("rulesTurn");
  const ra = document.getElementById("rulesAsync");
  if (rt) rt.hidden = next !== "turn";
  if (ra) ra.hidden = next !== "async";

  uiSetHomeLevel("root", { labels: cfg, showSize: next === "turn" });

  const aiSpan = document.querySelector("#menuAI span");
  if (aiSpan) aiSpan.textContent = cfg.levels;
  const netSpan = document.querySelector("#menuNet span");
  if (netSpan) netSpan.textContent = cfg.net;

  document.querySelectorAll("#homeAI [data-level]").forEach((btn) => {
    const show = cfg.visibleLevels.includes(btn.dataset.level);
    btn.hidden = !show;
    btn.setAttribute("aria-hidden", String(!show));
  });

  document.body.classList.add("inHome");
}

function choose(next) {
  if (next === play) return;
  document.body.classList.remove("inGame");
  document.body.classList.add("inHome");
  try { sessionStorage.setItem("danteng.play", next); } catch { /* ignore */ }
  try { sessionStorage.removeItem("danteng.autostart"); } catch { /* ignore */ }
  const url = new URL(location.href);
  url.searchParams.set("play", next);
  url.searchParams.delete("room");
  location.assign(url.href);
}

turnBtn.addEventListener("click", () => choose("turn"));
asyncBtn.addEventListener("click", () => choose("async"));

if (params.get("play") !== play) {
  const url = new URL(location.href);
  url.searchParams.set("play", play);
  history.replaceState(null, "", url.href);
}

applyMode(play);
initThemePicker();

// 兼容外部可能注入的旧切换钩子：现在标签切换即完成控制器切换，开局时无需再跳转。
window.__dantengHandoff = function (loaded) {
  return play !== loaded;
};

await import(play === "async" ? "./app-async.js" : "./app.js");
