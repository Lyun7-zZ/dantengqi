/**
 * 账号（登录/注册/退出）与排行榜前端模块（回合制专用）。
 */

import { uiDom, uiBtn, uiClear } from "./dom.js";
import { uiModal } from "./modal.js";
import { uiToast } from "./toast.js";

export const UI_AI_LEVELS = ["easy", "normal", "hard", "master", "grandmaster", "grandmasterPlus", "hell"];
export const UI_LEVEL_NAMES = {
  easy: "简单", normal: "普通", hard: "困难", master: "大师",
  grandmaster: "宗师", grandmasterPlus: "宗师+", hell: "地狱",
};
const AUTH_KEY = "danteng.auth.v1";

let authCache = null; // { token, name, user }

function loadStoredAuth() {
  if (authCache !== null) return authCache;
  try {
    const raw = JSON.parse(localStorage.getItem(AUTH_KEY) || "null");
    authCache = raw && raw.token ? { token: raw.token, name: raw.name || "", user: raw.user || null } : null;
  } catch { authCache = null; }
  return authCache;
}

export function uiGetAuth() { return loadStoredAuth(); }

function emitAuthChange() {
  try { document.dispatchEvent(new CustomEvent("danteng:auth")); } catch { /* ignore */ }
  uiRenderAccountBar();
}

function saveAuth(token, user) {
  authCache = token ? { token, name: user?.name || authCache?.name || "", user: user || authCache?.user || null } : null;
  try {
    if (authCache) localStorage.setItem(AUTH_KEY, JSON.stringify(authCache));
    else localStorage.removeItem(AUTH_KEY);
  } catch { /* 隐私模式忽略 */ }
  emitAuthChange();
}

function apiOfflineCheck() {
  if (location.protocol === "file:") {
    throw new Error("离线单文件没有连接服务器，请打开在线站点使用账号与排行榜");
  }
}

async function authRequest(path, method = "GET", body = null, token = "") {
  apiOfflineCheck();
  const headers = {};
  if (body !== null) headers["Content-Type"] = "application/json";
  if (token) headers["Authorization"] = "Bearer " + token;
  const res = await fetch(path, { method, headers, body: body !== null ? JSON.stringify(body) : undefined });
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("application/json")) {
    const e = new Error("当前站点未提供账号服务器接口");
    e.offlineServer = true;
    throw e;
  }
  const j = await res.json();
  if (!res.ok || j.ok === false) {
    const e = new Error(j.error || `请求失败（${res.status}）`);
    e.status = res.status;
    throw e;
  }
  return j;
}

export function uiVerifyAuth() {
  const st = loadStoredAuth();
  if (!st || !st.token) { uiRenderAccountBar(); return Promise.resolve(null); }
  uiRenderAccountBar();
  return authRequest("/api/auth/me", "GET", null, st.token)
    .then((j) => {
      saveAuth(st.token, j.user);
      return j.user;
    })
    .catch((e) => {
      if (e && e.status === 401) saveAuth(null, null);
      else uiRenderAccountBar(); // 网络/静态预览暂不可达时保留本地会话展示
      return null;
    });
}

/* ---------------------------------------------------------------- 登录 / 注册弹窗 */

let authMode = "login";
let authAfter = null;

export function uiOpenAuthDialog({ mode = "login", onDone = null } = {}) {
  uiModal.init();
  authMode = mode === "register" ? "register" : "login";
  authAfter = onDone;
  let ov = document.getElementById("authOverlay");
  if (!ov) {
    ov = uiDom("div", { class: "overlay", id: "authOverlay" });
    document.body.appendChild(ov);
  }
  renderAuthCard(ov);
  uiModal.open(ov, { id: "auth", closable: true });
  setTimeout(() => ov.querySelector("#authName")?.focus(), 30);
}

function renderAuthCard(ov) {
  uiClear(ov);
  const setMode = (m) => {
    authMode = m;
    renderAuthCard(ov);
    setTimeout(() => ov.querySelector("#authName")?.focus(), 10);
  };
  const errBox = uiDom("p", { class: "authErr", id: "authErr", role: "alert", hidden: true });
  const nameInput = uiDom("input", {
    type: "text", id: "authName", class: "textInput", maxlength: 16,
    placeholder: "2–16 位中文、字母、数字、下划线", autocomplete: "username",
  });
  const passInput = uiDom("input", {
    type: "password", id: "authPass", class: "textInput", maxlength: 64,
    placeholder: "6–64 位密码", autocomplete: authMode === "login" ? "current-password" : "new-password",
  });
  const eyeBtn = uiBtn("显示", "ghost sm authEye", (e) => {
    const show = passInput.type === "password";
    passInput.type = show ? "text" : "password";
    e.currentTarget.textContent = show ? "隐藏" : "显示";
  }, { id: "authEyeBtn" });

  const doSubmit = async () => {
    errBox.hidden = true;
    const name = nameInput.value.trim();
    const password = passInput.value;
    const submitBtn = ov.querySelector("#authSubmit");
    submitBtn.disabled = true;
    submitBtn.textContent = "请稍候…";
    try {
      const path = authMode === "login" ? "/api/auth/login" : "/api/auth/register";
      const j = await authRequest(path, "POST", { name, password });
      saveAuth(j.token, j.user);
      uiModal.closeById("auth", "done");
      uiToast(authMode === "login" ? `欢迎回来，${j.user.name}` : `注册成功，欢迎加入，${j.user.name}`);
      if (typeof authAfter === "function") authAfter(j.user);
      // 若排行榜当前开着，顺带刷新
      if (!document.getElementById("lbPanel")?.hidden) uiLoadLeaderboard();
    } catch (e) {
      errBox.textContent = e.message || "操作失败，请重试";
      errBox.hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = authMode === "login" ? "登录" : "注册并登录";
    }
  };

  nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); passInput.focus(); } });
  passInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doSubmit(); } });

  const card = uiDom("div", { class: "panel modalCard authCard", role: "document" },
    uiDom("div", { class: "panelHead" },
      uiDom("div", {},
        uiDom("h2", { text: "账号" }),
        uiDom("p", { class: "sub", text: "登录后，人机对战的胜利会自动计入排行榜" }),
      ),
      uiBtn("✕", "iconBtn", () => uiModal.closeById("auth", "close"), { class: "iconBtn", "aria-label": "关闭" }),
    ),
    uiDom("div", { class: "panelBody" },
      uiDom("div", { class: "segControl authSeg" },
        uiBtn("登录", authMode === "login" ? "activeTab" : "", () => setMode("login"), { id: "authTabLogin" }),
        uiBtn("注册新账号", authMode === "register" ? "activeTab" : "", () => setMode("register"), { id: "authTabRegister" }),
      ),
      uiDom("label", { class: "authField" }, uiDom("span", { text: "账号名" }), nameInput),
      uiDom("label", { class: "authField" }, uiDom("span", { text: "密码" }), uiDom("div", { class: "passWrap" }, passInput, eyeBtn)),
      errBox,
      uiDom("p", { class: "authNote", text: "密码经加盐哈希加密保存在服务器；每个账号只能有一个同名身份。" }),
    ),
    uiDom("div", { class: "panelFoot" },
      uiBtn("取消", "ghost", () => uiModal.closeById("auth", "close")),
      uiBtn(authMode === "login" ? "登录" : "注册并登录", "primary", doSubmit, { id: "authSubmit", dataset: { autofocus: "1" } }),
    ),
  );
  // 修正主提交按钮 autofocus 属性到 input 上，避免自动聚焦按钮
  card.querySelector("#authSubmit").removeAttribute("data-autofocus");
  ov.appendChild(card);
  card.querySelectorAll(".authSeg .btn").forEach((b) => {
    const on = (b.id === "authTabLogin") === (authMode === "login");
    b.classList.toggle("active", on);
      });
}

/* ---------------------------------------------------------------- 账号条 */

export function uiRenderAccountBar() {
  const bar = document.getElementById("accountBar");
  const st = loadStoredAuth();
  if (!bar) return;
  uiClear(bar);
  if (st && st.name) {
    bar.classList.add("loggedIn");
    bar.append(
      uiDom("button", {
        class: "accountChip", type: "button", id: "accountLbBtn",
        title: "查看我的排行榜与成绩",
        onClick: () => uiSwitchHomeView("leaderboard"),
      },
        uiDom("span", { class: "accountName", text: st.name }),
        uiDom("small", { class: "accountScore", text: st.user ? `积分 ${st.user.score ?? 0}` : "已登录" }),
      ),
      uiBtn("退出", "ghost sm", async () => {
        try { if (!apiOfflineCheckSilent()) await authRequest("/api/auth/logout", "POST", {}, st.token); } catch { /* ignore */ }
        saveAuth(null, null);
        uiToast("已退出账号");
        if (!document.getElementById("lbPanel")?.hidden) uiLoadLeaderboard();
      }, { id: "accountLogoutBtn", class: "btn ghost sm accountLogoutBtn" }),
    );
  } else {
    bar.classList.remove("loggedIn");
    bar.append(
      uiDom("span", { class: "accountHint", text: "未登录" }),
      uiBtn("登录 / 注册", "primary sm", () => uiOpenAuthDialog({ mode: "login" }), { id: "accountLoginBtn" }),
    );
  }
}

function apiOfflineCheckSilent() {
  return location.protocol === "file:";
}

/* ---------------------------------------------------------------- AI 通关上报 */

let guestPromptShown = false;

export function uiReportAiResult({ gameId, difficulty, winner, humanSeat, plies }) {
  if (!UI_AI_LEVELS.includes(difficulty)) return Promise.resolve(false);
  if (winner !== humanSeat || (humanSeat !== 0 && humanSeat !== 1)) return Promise.resolve(false);
  if (!gameId) return Promise.resolve(false);

  const st = loadStoredAuth();
  if (!st || !st.token) {
    if (!guestPromptShown) {
      guestPromptShown = true;
      setTimeout(() => uiToast("本局未登录账号，通关未计入排行榜（可在主菜单登录/注册）"), 600);
    }
    return Promise.resolve(false);
  }
  if (location.protocol === "file:") return Promise.resolve(false);

  return authRequest("/api/leaderboard/report", "POST", {
    gameId, difficulty, winner, humanSeat, plies,
  }, st.token)
    .then((j) => {
      if (j.user) {
        authCache = { ...st, user: j.user };
        try { localStorage.setItem(AUTH_KEY, JSON.stringify(authCache)); } catch { /* ignore */ }
        emitAuthChange();
      }
      const ov = document.getElementById("overlay");
      const head = document.querySelector("#overlay .resultCard .panelHead");
      const resultShown = ov && !ov.hidden && head;
      if (resultShown) {
        // 结果卡片内嵌持久徽章展示上榜结果，不再同时弹重复 Toast
        let badge = document.getElementById("lbResultBadge");
        if (!badge) {
          badge = uiDom("div", { class: "lbResultBadge", id: "lbResultBadge" });
          head.appendChild(badge);
        }
        badge.textContent = j.duplicate
          ? `🏆 本局已记录 · 综合积分 ${j.user?.score ?? "—"}`
          : `🏆 本局通关已计入排行榜 · 综合积分 ${j.user?.score ?? "—"} · 总榜第 ${j.rank ?? "—"} 名`;
      } else if (!j.duplicate) {
        uiToast(`🏆 通关已计入排行榜！当前积分 ${j.user?.score ?? "—"} · 排名 #${j.rank ?? "—"}`);
      }
      if (!document.getElementById("lbPanel")?.hidden) uiLoadLeaderboard();
      return true;
    })
    .catch((e) => {
      if (e && e.status === 401) {
        saveAuth(null, null);
        uiToast("登录已过期，请重新登录后再让成绩上榜", true);
      } else {
        uiToast("排行榜上报失败：" + (e.message || "网络异常"), true);
      }
      return false;
    });
}

/* ---------------------------------------------------------------- 排行榜视图 */

let lbTab = "overall";
let lbData = null;

export function uiSwitchHomeView(view) {
  const panel = document.getElementById("homePanel");
  const lb = document.getElementById("lbPanel");
  const turnBtn = document.getElementById("modeTurn");
  const boardBtn = document.getElementById("modeBoard");
  if (!panel || !lb) return;

  if (view === "leaderboard") {
    panel.hidden = true;
    lb.hidden = false;
    turnBtn?.classList.remove("active");
    boardBtn?.classList.add("active");
    turnBtn?.setAttribute("aria-pressed", "false");
    boardBtn?.setAttribute("aria-pressed", "true");
    document.body.classList.add("viewingLb");
    // 已有缓存数据时切回榜单静默刷新，不再闪「正在加载」占位
    uiLoadLeaderboard();
  } else {
    lb.hidden = true;
    panel.hidden = false;
    boardBtn?.classList.remove("active");
    turnBtn?.classList.add("active");
    boardBtn?.setAttribute("aria-pressed", "false");
    turnBtn?.setAttribute("aria-pressed", "true");
    document.body.classList.remove("viewingLb");
  }
}

let lbErrorMsg = "";
let lbFetching = false;

export function uiLoadLeaderboard() {
  const listEl = document.getElementById("lbBody");
  if (!listEl || lbFetching) return Promise.resolve();
  lbFetching = true;
  lbErrorMsg = "";
  const refreshBtn = document.getElementById("lbRefreshBtn");
  if (refreshBtn) { refreshBtn.disabled = true; refreshBtn.textContent = "刷新中…"; }

  // 首次加载（无缓存数据）才显示加载占位；已有数据时静默更新，不闪空白
  if (!lbData) {
    listEl.innerHTML = `<div class="lbLoading">正在加载排行榜…</div>`;
    renderLbMyCard();
    ensureLbTabs();
    syncLbTabsActive();
  }

  return authRequest("/api/leaderboard", "GET")
    .then((j) => {
      lbData = j;
      renderLeaderboard();
    })
    .catch((e) => {
      if (lbData) {
        // 有旧数据时保留旧榜单，仅提示刷新失败，不清空好数据
        uiToast("排行榜刷新失败，暂显示上次数据：" + (e?.message || "网络异常"), true);
      } else {
        lbErrorMsg = e?.message || "请确认通过在线站点访问";
        renderLeaderboard();
      }
    })
    .finally(() => {
      lbFetching = false;
      if (refreshBtn) { refreshBtn.disabled = false; refreshBtn.textContent = "刷新"; }
    });
}

const TAB_DEFS = [["overall", "综合总榜"], ...UI_AI_LEVELS.map((lv) => [lv, UI_LEVEL_NAMES[lv]])];

function ensureLbTabs() {
  const tabsEl = document.getElementById("lbTabs");
  if (!tabsEl || tabsEl.dataset.bound === "1") return;
  tabsEl.dataset.bound = "1";
  uiClear(tabsEl);
  for (const [id, label] of TAB_DEFS) {
    tabsEl.appendChild(uiBtn(label, "tabBtn", () => {
      if (lbTab === id) return;
      lbTab = id;
      syncLbTabsActive();
      renderLbBody();
    }, {
      dataset: { lbTab: id },
      role: "tab",
      ariaSelected: lbTab === id ? "true" : "false",
      class: `btn tabBtn${lbTab === id ? " active" : ""}`,
    }));
  }
}

function syncLbTabsActive() {
  const tabsEl = document.getElementById("lbTabs");
  if (!tabsEl) return;
  tabsEl.querySelectorAll("[data-lb-tab]").forEach((b) => {
    const on = b.dataset.lbTab === lbTab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
    b.setAttribute("tabindex", on ? "0" : "-1");
  });
}

function renderLbMyCard() {
  const myEl = document.getElementById("lbMyCard");
  if (!myEl) return;
  uiClear(myEl);
  const st = loadStoredAuth();
  if (st && st.name) {
    myEl.classList.add("hasUser");
    const myRow = lbData?.overall?.find((r) => r.name === st.name);
    const rankIdx = myRow && lbData?.overall ? lbData.overall.indexOf(myRow) : -1;
    myEl.append(
      uiDom("span", { class: "lbMyTitle", text: `当前账号：${st.name}` }),
      uiDom("span", { class: "lbMyStats", text: !lbData
        ? "已登录 · 联网后可同步你的排行数据"
        : myRow
          ? `综合积分 ${myRow.score} · 总通关 ${myRow.totalWins} · 总榜第 ${rankIdx + 1} 名`
          : "暂未上榜 —— 去「人机对战」赢一局即可登榜！" }),
    );
  } else {
    myEl.classList.remove("hasUser");
    myEl.append(
      uiDom("span", { class: "lbMyStats", text: "未登录账号 —— 登录后通关成绩才会记录并排名" }),
      uiBtn("登录 / 注册", "ghost sm", () => uiOpenAuthDialog({ mode: "login" }), { class: "btn ghost sm" }),
    );
  }
}

function renderLeaderboard() {
  renderLbMyCard();
  ensureLbTabs();
  syncLbTabsActive();
  renderLbBody();
}

function renderLbBody() {
  const bodyEl = document.getElementById("lbBody");
  if (!bodyEl) return;
  bodyEl.setAttribute("role", "tabpanel");
  uiClear(bodyEl);
  if (!lbData) {
    bodyEl.appendChild(uiDom("div", { class: "emptyState" },
      uiDom("div", { class: "emptyIcon", text: "🏆" }),
      uiDom("b", { text: lbErrorMsg ? "暂时无法加载排行榜" : "正在加载排行榜…" }),
      uiDom("p", { text: lbErrorMsg || "请稍候" }),
      lbErrorMsg ? uiBtn("重新加载", "ghost sm", () => uiLoadLeaderboard(), { id: "lbRetryBtn", class: "btn ghost sm", style: { marginTop: "10px" } }) : null,
    ));
    return;
  }

  const st = loadStoredAuth();
  if (lbTab === "overall") {
    const rows = lbData.overall || [];
    if (!rows.length) {
      bodyEl.appendChild(uiDom("div", { class: "emptyState" },
        uiDom("div", { class: "emptyIcon", text: "🏆" }),
        uiDom("b", { text: "排行榜还没有成绩" }),
        uiDom("p", { text: "登录账号并在「人机对战」中击败电脑，你的账号就会出现在这里！" }),
      ));
      return;
    }
    const head = uiDom("thead", {}, uiDom("tr", {},
      uiDom("th", { text: "排名" }),
      uiDom("th", { class: "alignLeft", text: "账号" }),
      UI_AI_LEVELS.map((lv) => uiDom("th", { class: "lbColLv", text: UI_LEVEL_NAMES[lv], title: `通关${UI_LEVEL_NAMES[lv]}次数` })),
      uiDom("th", { text: "总通关" }),
      uiDom("th", { class: "scoreTh", text: "积分" }),
    ));
    const tbody = uiDom("tbody");
    rows.forEach((r, i) => {
      const isMe = st && st.name === r.name;
      tbody.appendChild(uiDom("tr", { class: isMe ? "meRow" : "" },
        uiDom("td", { text: i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : String(i + 1), class: i < 3 ? "medalTd" : "" }),
        uiDom("td", { class: "alignLeft nameTd" }, r.name, isMe ? uiDom("span", { class: "meTag", text: "我" }) : null),
        UI_AI_LEVELS.map((lv) => uiDom("td", { class: "numTd lbColLv", text: String(r.wins?.[lv] ?? 0) })),
        uiDom("td", { class: "numTd strongTd", text: String(r.totalWins) }),
        uiDom("td", { class: "numTd scoreTd", text: String(r.score) }),
      ));
    });
    bodyEl.appendChild(uiDom("div", { class: "lbTableWrap" }, uiDom("table", { class: "lbTable" }, head, tbody)));
  } else {
    const lv = lbTab;
    const rows = lbData.byLevel?.[lv] || [];
    if (!rows.length) {
      bodyEl.appendChild(uiDom("div", { class: "emptyState" },
        uiDom("b", { text: `「${UI_LEVEL_NAMES[lv]}」难度暂时还没有人通关` }),
        uiDom("p", { text: "快来拿下这个难度的首个通关记录吧！" }),
      ));
      return;
    }
    const head = uiDom("thead", {}, uiDom("tr", {},
      uiDom("th", { text: "排名" }),
      uiDom("th", { class: "alignLeft", text: "账号" }),
      uiDom("th", { text: `${UI_LEVEL_NAMES[lv]}通关` }),
      uiDom("th", { text: "总通关" }),
      uiDom("th", { class: "scoreTh", text: "积分" }),
    ));
    const tbody = uiDom("tbody");
    rows.forEach((r, i) => {
      const isMe = st && st.name === r.name;
      tbody.appendChild(uiDom("tr", { class: isMe ? "meRow" : "" },
        uiDom("td", { text: i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : String(i + 1), class: i < 3 ? "medalTd" : "" }),
        uiDom("td", { class: "alignLeft nameTd" }, r.name, isMe ? uiDom("span", { class: "meTag", text: "我" }) : null),
        uiDom("td", { class: "numTd strongTd", text: String(r.count) }),
        uiDom("td", { class: "numTd", text: String(r.totalWins) }),
        uiDom("td", { class: "numTd scoreTd", text: String(r.score) }),
      ));
    });
    bodyEl.appendChild(uiDom("div", { class: "lbTableWrap" }, uiDom("table", { class: "lbTable" }, head, tbody)));
  }
}
