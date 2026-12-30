/**
 * 入口：回合制游戏 + 账号/排行榜。
 * 旧链接中的 ?play=async 或 ?view=leaderboard 自动打开排行榜页（原异步模式位置已改为排行榜）。
 */

import { applyTheme, initThemePicker, loadTheme } from "./src/theme.js";
import { installUIExtensions } from "./src/ui-ext.js";
import { uiModal } from "./src/ui/modal.js";
import { uiSetHomeLevel } from "./src/ui/components.js";
import {
  uiSwitchHomeView, uiLoadLeaderboard, uiRenderAccountBar, uiVerifyAuth, uiOpenAuthDialog,
} from "./src/ui/account.js";

uiModal.init();
installUIExtensions();
applyTheme(loadTheme());
initThemePicker();

const params = new URLSearchParams(location.search);
document.documentElement.dataset.play = "turn";
document.body.classList.add("inHome");
document.body.classList.remove("inGame");
try { sessionStorage.setItem("danteng.play", "turn"); } catch { /* 隐私模式忽略 */ }

const LABELS = {
  root: "用墙拖慢对手，率先越过终点线",
  start: "选择一种对战方式",
  ai: "选择电脑难度",
};

const turnBtn = document.getElementById("modeTurn");
const boardBtn = document.getElementById("modeBoard");
turnBtn?.addEventListener("click", () => uiSwitchHomeView("game"));
boardBtn?.addEventListener("click", () => uiSwitchHomeView("leaderboard"));
document.getElementById("lbRefreshBtn")?.addEventListener("click", () => uiLoadLeaderboard());

uiSetHomeLevel("root", {
  labels: LABELS,
  showSize: true,
});
const aiSpan = document.querySelector("#menuAI span");
if (aiSpan) aiSpan.textContent = "简单 / 普通 / 困难 / 大师 / 宗师 / 地狱";
document.querySelectorAll("#homeAI [data-level]").forEach((btn) => {
  const show = ["easy", "normal", "hard", "master", "grandmaster", "grandmasterPlus", "hell"].includes(btn.dataset.level);
  btn.hidden = !show;
  btn.setAttribute("aria-hidden", String(!show));
});

uiRenderAccountBar();
window.__dantengHandoff = () => false;

await import("./app.js");

uiVerifyAuth();

if (params.get("view") === "leaderboard" || params.get("play") === "async" || params.get("play") === "leaderboard") {
  uiSwitchHomeView("leaderboard");
}
