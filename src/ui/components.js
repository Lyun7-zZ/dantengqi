/**
 * 共享 UI 组件层：确认/输入框、设置、规则、棋谱与存档中心、对局菜单、主菜单层级、棋盘尺寸自适应。
 * 回合制与同时行动共用这一层，保证交互与视觉完全一致。
 */

import { uiDom, uiClear, uiBtn, uiModeName, uiFmtDate, uiReasonLabel } from "./dom.js";
import { uiModal } from "./modal.js";
import { uiToast } from "./toast.js";
import { initThemePicker } from "../theme.js";
import { listSkins, setBoardSkin, setPieceSkin } from "../ui-ext.js";

/* ---------------------------------------------------------------- 确认 / 输入 */

let dialogState = null;

export function uiBindDialogs() {
  const ov = document.getElementById("uiDialogOverlay");
  if (!ov || ov.dataset.shellBound) return;
  ov.dataset.shellBound = "1";
  ov.className = "overlay uiDialogOverlay";
  ov.innerHTML = `
    <div class="panel modalCard uiDialogCard" role="document">
      <div class="panelHead">
        <div><h2 id="uiDialogTitle">请确认</h2></div>
        <button type="button" class="iconBtn" id="uiDialogX" aria-label="关闭">✕</button>
      </div>
      <div class="panelBody">
        <p id="uiDialogMessage" class="dialogMessage"></p>
        <input id="uiDialogInput" class="textInput" type="text" maxlength="60" autocomplete="off" hidden />
      </div>
      <div class="panelFoot">
        <button class="btn ghost" id="uiDialogCancel" type="button">取消</button>
        <button class="btn primary" id="uiDialogOk" type="button" data-autofocus>确定</button>
      </div>
    </div>`;

  ov.querySelector("#uiDialogOk").addEventListener("click", () => uiDialogAccept());
  ov.querySelector("#uiDialogCancel").addEventListener("click", () => uiDialogCancel());
  ov.querySelector("#uiDialogX").addEventListener("click", () => uiDialogCancel());
  ov.querySelector("#uiDialogInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); uiDialogAccept(); }
  });
}

function uiDialogFinish(value) {
  const ov = document.getElementById("uiDialogOverlay");
  const st = dialogState;
  if (st) { st.value = value; dialogState = null; }
  if (ov && uiModal.isOpen(ov)) uiModal.close(ov, "dialog");
  else if (ov) ov.hidden = true;
  if (st) st.resolve(value);
}

function uiDialogAccept() {
  const input = document.getElementById("uiDialogInput");
  const val = input && !input.hidden ? (input.value.trim() || null) : true;
  uiDialogFinish(val);
}

function uiDialogCancel() { uiDialogFinish(null); }

export function uiConfirm(message, { title = "请确认", okText = "确定", danger = false } = {}) {
  if (window.__uiAutoConfirm === true) return Promise.resolve(true);
  uiBindDialogs();
  const ov = document.getElementById("uiDialogOverlay");
  ov.querySelector("#uiDialogTitle").textContent = title;
  ov.querySelector("#uiDialogMessage").textContent = message;
  const input = ov.querySelector("#uiDialogInput");
  input.hidden = true;
  const ok = ov.querySelector("#uiDialogOk");
  ok.textContent = okText;
  ok.className = danger ? "btn danger" : "btn primary";
  return new Promise((resolve) => {
    dialogState = { resolve, value: null };
    uiModal.open(ov, {
      id: "uiDialog",
      closable: true,
      autoFocus: false,
      onClose: () => {
        if (dialogState) {
          const d = dialogState;
          dialogState = null;
          d.resolve(d.value ?? null);
        }
      },
    });
    ok.focus();
  });
}

export function uiPrompt(message, defaultValue = "", { title = "请输入", okText = "保存" } = {}) {
  if (window.__uiAutoConfirm === true) {
    return Promise.resolve(window.__uiAutoPrompt !== undefined ? window.__uiAutoPrompt : defaultValue);
  }
  uiBindDialogs();
  const ov = document.getElementById("uiDialogOverlay");
  ov.querySelector("#uiDialogTitle").textContent = title;
  ov.querySelector("#uiDialogMessage").textContent = message;
  const input = ov.querySelector("#uiDialogInput");
  input.hidden = false;
  input.value = defaultValue;
  const ok = ov.querySelector("#uiDialogOk");
  ok.textContent = okText;
  ok.className = "btn primary";
  return new Promise((resolve) => {
    dialogState = { resolve, value: null };
    uiModal.open(ov, {
      id: "uiDialog",
      closable: true,
      autoFocus: false,
      onClose: () => {
        if (dialogState) {
          const d = dialogState;
          dialogState = null;
          d.resolve(d.value ?? null);
        }
      },
    });
    input.focus();
    input.select();
  });
}

/* ---------------------------------------------------------------- 设置 */

let settingsCtx = null;

export function uiOpenSettings({ settings, onSave, liveApply = false, isOnline = false }) {
  uiModal.init();
  const ov = document.getElementById("settingsOverlay");
  ov.className = "overlay settingsOverlay";
  const subText = liveApply
    ? "保存后立即应用到本局，并保存为默认开局配置 · 主题立即生效"
    : (isOnline ? "联机计时由服务器统一 · 此处配置保存为本地/人机默认开局偏好" : "作为默认开局配置，下次开局直接生效 · 主题立即生效");
  ov.innerHTML = `
    <div class="panel modalCard settingsCard" role="document">
      <div class="panelHead">
        <div><h2>设置</h2><p class="sub">${subText}</p></div>
        <button type="button" class="iconBtn" id="settingsCloseX" aria-label="关闭设置">✕</button>
      </div>
      <div class="panelBody">
        <div class="sectionLabel">计时与悔棋</div>
        <div class="formGrid">
          <label class="fieldRow" for="setMove"><span>每步时间（秒）<small>5 – 120 秒</small></span><input type="number" id="setMove" min="5" max="120" step="5" /></label>
          <label class="fieldRow" for="setBank"><span>时间库（秒）<small>0 – 900 秒</small></span><input type="number" id="setBank" min="0" max="900" step="30" /></label>
          <label class="fieldRow" for="setUndo"><span>悔棋次数<small>0 – 10 次</small></span><input type="number" id="setUndo" min="0" max="10" step="1" /></label>
        </div>
        <div class="switchGrid">
          <label class="switchRow" for="setUntimed">
            <span class="switchCopy"><b>不限时</b><small>不计时，适合休闲对局</small></span>
            <input type="checkbox" id="setUntimed" class="switchInput" />
          </label>
          <label class="switchRow" id="setAutoRow" for="setTimeoutAuto">
            <span class="switchCopy"><b>超时代走</b><small>关闭则超时判负</small></span>
            <input type="checkbox" id="setTimeoutAuto" class="switchInput" />
          </label>
          <label class="switchRow" for="setSound">
            <span class="switchCopy"><b>对局音效</b><small>落子与结算提示音</small></span>
            <input type="checkbox" id="setSound" class="switchInput" />
          </label>
        </div>
        <div class="sectionLabel">界面主题</div>
        <div class="themePicker" id="themePicker" role="group" aria-label="界面主题"></div>
      </div>
      <div class="panelFoot">
        <button class="btn ghost" id="settingsCancel" type="button">取消</button>
        <button class="btn primary" id="settingsSave" type="button">保存</button>
      </div>
    </div>`;

  const clamp = (v, lo, hi) => {
    const n = Number(v);
    return Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
  };
  ov.querySelector("#setMove").value = settings.perMove;
  ov.querySelector("#setBank").value = settings.bank;
  ov.querySelector("#setUndo").value = settings.undoLimit;
  const uEl = ov.querySelector("#setUntimed");
  const tEl = ov.querySelector("#setTimeoutAuto");
  uEl.checked = !!settings.untimed;
  tEl.checked = settings.timeoutAutoMove !== false;
  ov.querySelector("#setSound").checked = settings.sound !== false;
  const syncToggle = () => {
    tEl.disabled = uEl.checked;
    ov.querySelector("#setAutoRow").classList.toggle("disabled", uEl.checked);
  };
  uEl.addEventListener("change", syncToggle);
  syncToggle();

  settingsCtx = { onSave, clamp };
  initThemePicker();

  const closeFn = () => uiModal.close(ov, "close");
  ov.querySelector("#settingsCloseX").addEventListener("click", closeFn);
  ov.querySelector("#settingsCancel").addEventListener("click", closeFn);
  ov.querySelector("#settingsSave").addEventListener("click", () => {
    const ctx = settingsCtx;
    if (ctx) {
      const next = {
        perMove: ctx.clamp(ov.querySelector("#setMove").value, 5, 120),
        bank: ctx.clamp(ov.querySelector("#setBank").value, 0, 900),
        undoLimit: ctx.clamp(ov.querySelector("#setUndo").value, 0, 10),
        untimed: uEl.checked,
        timeoutAutoMove: tEl.checked,
        sound: ov.querySelector("#setSound").checked,
      };
      if (ctx.onSave) ctx.onSave(next);
    }
    uiModal.close(ov, "save");
  });

  uiModal.open(ov, { id: "settings", closable: true });
}

/* ---------------------------------------------------------------- 规则 */

export function uiOpenRules(play = "turn") {
  uiModal.init();
  const ov = document.getElementById("rulesOverlay");
  if (!ov) return;
  if (!ov.dataset.shellBound) {
    ov.dataset.shellBound = "1";
    ov.querySelector("#rulesClose")?.addEventListener("click", () => uiModal.close(ov, "close"));
    ov.querySelector("#rulesCloseX")?.addEventListener("click", () => uiModal.close(ov, "close"));
  }
  const rt = ov.querySelector("#rulesTurn");
  const ra = ov.querySelector("#rulesAsync");
  if (rt) rt.hidden = play !== "turn";
  if (ra) ra.hidden = play !== "async";
  uiModal.open(ov, { id: "rules", closable: true });
}

/* ---------------------------------------------------------------- 对局菜单 */

export function uiOpenGameMenu({ info = "", onAction }) {
  uiModal.init();
  const ov = document.getElementById("gameMenuOverlay");
  if (!ov) return;
  ov.className = "overlay gameMenuOverlay";
  ov.id = "gameMenuOverlay";
  uiClear(ov);

  const item = (action, title, desc, extraClass = "") =>
    uiDom("button", {
      type: "button", class: `gmItem ${extraClass}`.trim(), dataset: { gm: action },
      onClick: () => onAction && onAction(action),
    }, uiDom("b", { text: title }), desc ? uiDom("span", { text: desc }) : null);

  const card = uiDom("div", { class: "panel modalCard gameMenuCard", role: "document" },
    uiDom("div", { class: "panelHead centerHead" },
      uiDom("div", { class: "headIcon", text: "☰", "aria-hidden": "true" }),
      uiDom("h2", { text: "对局菜单" }),
      info ? uiDom("p", { class: "sub", id: "gameMenuInfo", text: info }) : null,
    ),
    uiDom("div", { class: "panelBody gmBody" },
      item("resume", "继续对局", "回到棋盘，计时继续", "gmResume primary"),
      uiDom("div", { class: "gmGrid" },
        item("settings", "设置", "计时、悔棋与主题"),
        item("rules", "游戏规则", "查看当前规则"),
        item("library", "棋谱与存档", "对局、存档与局面"),
        item("replay", "复盘本局", "在当前棋盘逐步查看"),
      ),
      uiDom("div", { class: "gmRowActions" },
        uiBtn("保存棋谱", "ghost gmSmall", () => onAction && onAction("save"), { dataset: { gm: "save" } }),
      ),
    ),
    uiDom("div", { class: "panelFoot gmFoot" },
      uiBtn("重新开始", "ghost", () => onAction && onAction("restart"), { dataset: { gm: "restart" } }),
      uiBtn("返回主菜单", "ghost dangerText", () => onAction && onAction("home"), { dataset: { gm: "home" } }),
    ),
  );
  ov.appendChild(card);
  uiModal.open(ov, { id: "gameMenu", closable: true, autoFocus: false });
  card.querySelector(".gmResume").focus({ preventScroll: true });
}

export function uiCloseGameMenu(reason = "close") {
  if (uiModal.isOpen("gameMenu")) uiModal.closeById("gameMenu", reason);
  else {
    const ov = document.getElementById("gameMenuOverlay");
    if (ov) ov.hidden = true;
  }
}

/* ---------------------------------------------------------------- 棋谱与存档中心 */

let libHooks = null;
let libTab = "games";

function libBadge(winner, fallbackText = "") {
  let text = fallbackText, cls = "";
  if (winner === "draw") { text = "平局"; cls = "draw"; }
  else if (winner === 0) { text = "左胜"; cls = "win"; }
  else if (winner === 1) { text = "右胜"; cls = "win"; }
  return uiDom("span", { class: `badge ${cls}`, text });
}

function renderLibList() {
  const ov = document.getElementById("libraryOverlay");
  if (!ov || !libHooks) return;
  const list = ov.querySelector("#libList");
  uiClear(list);
  ov.querySelectorAll("[data-lib-tab]").forEach((b) => {
    const active = b.dataset.libTab === libTab;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", String(active));
  });

  if (libTab === "games") {
    const games = libHooks.loadGames ? libHooks.loadGames() : [];
    if (!games.length) list.appendChild(emptyState("还没有已完对局", "对局结束（越线、认输、超时）后会自动保存到本机。"));
    for (const g of games) {
      const cols = g.initialState?.cols ?? "?";
      const rows = g.initialState?.rows ?? "?";
      const title = uiDom("div", { class: "libTitle" },
        libBadge(g.result?.winner),
        uiDom("b", { text: `${uiModeName(g.mode)} · ${cols}×${rows}` }),
        uiDom("span", { class: "mutedSmall", text: `${g.plies ?? g.actions?.length ?? 0} 手` }),
      );
      const sub = uiDom("div", { class: "libSub", text: `${uiFmtDate(g.createdAt)} · ${uiReasonLabel(g.result?.endReason, g.result?.winner)}` });
      const acts = uiDom("div", { class: "libActions" },
        uiBtn("复盘", "primary sm", () => libHooks.onReplayGame?.(g)),
        uiBtn("导出", "ghost sm", () => libHooks.onExport?.(g, "game")),
        uiBtn("贡献", "ghost sm", () => libHooks.onContributeGame?.(g)),
        uiBtn("删除", "ghost sm dangerText", () => libHooks.onDeleteGame?.(g, () => renderLibList())),
      );
      list.appendChild(libRow(title, sub, acts));
    }
  } else if (libTab === "slots") {
    const slots = libHooks.loadSlots ? libHooks.loadSlots() : [];
    if (!slots.length) list.appendChild(emptyState("还没有暂存档", "在对局中暂停后选择“暂存续弈”，稍后可以从这里继续。"));
    for (const s of slots) {
      const st = s.state || {};
      const title = uiDom("div", { class: "libTitle" },
        uiDom("b", { text: s.name || "未命名存档" }),
        uiDom("span", { class: "mutedSmall", text: `${st.cols ?? "?"}×${st.rows ?? "?"} · ${st.plies ?? 0} 手` }),
      );
      const sub = uiDom("div", { class: "libSub", text: uiFmtDate(s.savedAt) });
      const acts = uiDom("div", { class: "libActions" },
        uiBtn("继续", "primary sm", () => libHooks.onLoadSlot?.(s)),
        uiBtn("导出", "ghost sm", () => libHooks.onExportSlot?.(s)),
        uiBtn("删除", "ghost sm dangerText", async () => {
          if (await uiConfirm(`删除存档「${s.name}」？`, { title: "删除存档", okText: "删除", danger: true })) {
            libHooks.onDeleteSlot?.(s.id);
            renderLibList();
          }
        }),
      );
      const row = libRow(title, sub, acts);
      row.classList.add("slotRow");
      list.appendChild(row);
    }
  } else {
    const positions = libHooks.loadPositions ? libHooks.loadPositions() : [];
    if (!positions.length) list.appendChild(emptyState("还没有收藏局面", "点击上方“保存当前局面”可收藏棋盘上的当前布局。"));
    for (const p of positions) {
      const st = p.state || {};
      const title = uiDom("div", { class: "libTitle" },
        uiDom("b", { text: p.name || "未命名局面" }),
        uiDom("span", { class: "mutedSmall", text: `${st.cols ?? "?"}×${st.rows ?? "?"}` }),
      );
      const sub = uiDom("div", { class: "libSub", text: uiFmtDate(p.createdAt) });
      const acts = uiDom("div", { class: "libActions" },
        uiBtn("载入", "primary sm", () => libHooks.onLoadPosition?.(p)),
        uiBtn("导出", "ghost sm", () => libHooks.onExport?.(p, "position")),
        uiBtn("贡献", "ghost sm", () => libHooks.onContributePosition?.(p)),
        uiBtn("删除", "ghost sm dangerText", async () => {
          if (await uiConfirm(`删除局面「${p.name || "未命名"}」？`, { title: "删除局面", okText: "删除", danger: true })) {
            libHooks.onDeletePosition?.(p.positionId);
            renderLibList();
          }
        }),
      );
      list.appendChild(libRow(title, sub, acts));
    }
  }
}

function libRow(title, sub, acts) {
  return uiDom("div", { class: "libCard" }, uiDom("div", { class: "libInfo" }, title, sub), acts);
}

function emptyState(title, desc) {
  return uiDom("div", { class: "emptyState" },
    uiDom("div", { class: "emptyIcon", text: "🗂️", "aria-hidden": "true" }),
    uiDom("b", { text: title }),
    uiDom("p", { text: desc }),
  );
}

export function uiOpenLibrary({ tab = "games", hooks }) {
  uiModal.init();
  libHooks = hooks;
  libTab = tab === "positions" ? "positions" : tab === "slots" ? "slots" : "games";
  const ov = document.getElementById("libraryOverlay") || document.createElement("div");
  ov.id = "libraryOverlay";
  ov.className = "overlay glModal libraryOverlay";
  ov.hidden = false;
  uiClear(ov);

  const tabs = [
    ["games", "已完对局"],
    ["slots", "暂存续弈"],
    ["positions", "收藏局面"],
  ];
  const tabBar = uiDom("div", { class: "tabBar", role: "tablist" },
    tabs.map(([id, label]) => uiBtn(label, "tabBtn", () => { libTab = id; renderLibList(); }, { dataset: { libTab: id }, role: "tab" })),
  );

  const tools = uiDom("div", { class: "libToolbar" },
    uiBtn("导入 JSON", "ghost sm", () => libHooks.onImport?.()),
    uiBtn("保存当前局面", "ghost sm", async () => {
      await libHooks.onSavePosition?.();
      if (libTab === "positions") renderLibList();
      else { libTab = "positions"; renderLibList(); }
    }, { id: "glSavePos" }),
    uiBtn("保存当前对局", "ghost sm", () => {
      libHooks.onSaveCurrentGame?.();
      if (libTab === "games") renderLibList();
    }, { id: "libSaveGame" }),
  );

  const card = uiDom("div", { class: "panel modalCard libraryCard", role: "document" },
    uiDom("div", { class: "panelHead" },
      uiDom("div", {},
        uiDom("h2", { text: "棋谱与存档" }),
        uiDom("p", { class: "sub", text: "保存在本机浏览器 · 可导出 JSON 备份或自愿贡献研究库" }),
      ),
      uiBtn("✕", "iconBtn", () => uiModal.close(ov, "close"), { class: "iconBtn", "aria-label": "关闭棋谱库" }),
    ),
    uiDom("div", { class: "libHeaderExtras" }, tabBar, tools),
    uiDom("div", { class: "panelBody libBody" }, uiDom("div", { class: "libList", id: "libList" })),
  );
  ov.appendChild(card);
  renderLibList();
  uiModal.open(ov, { id: "library", closable: true });
}

/* ---------------------------------------------------------------- 主菜单层级 */

export function uiSetHomeLevel(level, { labels = {}, showSize = true } = {}) {
  const top = document.getElementById("homeTop");
  const main = document.getElementById("homeMain");
  const ai = document.getElementById("homeAI");
  const common = document.getElementById("homeCommon");
  const sub = document.getElementById("homeSub");
  const back = document.getElementById("homeLevelBack");
  const sizeBox = document.getElementById("bsSize");

  if (!top || !main || !ai || !common) return;
  top.hidden = level !== "root";
  main.hidden = level !== "start";
  ai.hidden = level !== "ai";
  common.hidden = level !== "root";
  if (back) back.hidden = level === "root";
  if (sizeBox) sizeBox.hidden = !showSize || (level !== "root" && level !== "start");
  if (sub && labels[level]) sub.textContent = labels[level];
}

export function uiHomeLevelState() {
  const top = document.getElementById("homeTop");
  const main = document.getElementById("homeMain");
  const ai = document.getElementById("homeAI");
  if (top && !top.hidden) return "root";
  if (main && !main.hidden) return "start";
  if (ai && !ai.hidden) return "ai";
  return "root";
}

/* ---------------------------------------------------------------- 棋盘尺寸自适应 */

export function uiFitBoard(getState) {
  const stage = document.getElementById("stage") || document.querySelector(".stage");
  const wrap = document.getElementById("boardWrap");
  if (!stage || !wrap) return;
  if (!document.getElementById("cells")?.children.length) return;
  const st = getState ? getState() : null;
  const cols = Number(st?.cols || wrap.style.getPropertyValue("--cols") || getComputedStyle(wrap).getPropertyValue("--cols")) || 18;
  const rows = Number(st?.rows || wrap.style.getPropertyValue("--rows") || getComputedStyle(wrap).getPropertyValue("--rows")) || 18;
  wrap.style.setProperty("--cols", cols);
  wrap.style.setProperty("--rows", rows);

  const stageRect = stage.getBoundingClientRect();
  const cs = getComputedStyle(stage);
  const padX = parseFloat(cs.paddingLeft || "0") + parseFloat(cs.paddingRight || "0");
  const padY = parseFloat(cs.paddingTop || "0") + parseFloat(cs.paddingBottom || "0");
  const bannerH = document.getElementById("stageBanner")?.offsetHeight || 0;
  const availW = stageRect.width - padX - 44;  // 右侧行标签 + 间距
  const availH = stageRect.height - padY - bannerH - 36; // 顶部横幅 + 列标签 + 间距
  const h = Math.max(160, Math.min(availH, (availW * rows) / cols));
  wrap.style.setProperty("--board-h", `${Math.floor(h)}px`);
  wrap.style.setProperty("--h", `${Math.floor(h)}px`);
}

