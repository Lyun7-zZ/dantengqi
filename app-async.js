/**
 * M2：棋盘与本地同屏对局界面。
 * 只负责渲染与输入，规则全部来自 src/ 下的内核。
 */

import {
  createState, resolveRound, validateAction,
  legalDirs, stepTarget, autoMove, traceMove, distanceOf,
} from "./src/rules-async.js";
import { COL_NAMES, COLS, ROWS, wallName } from "./src/board.js";
import {
  createClock, tickClock, resetTurn, displayTime,
  clockSnapshot, clockRestore,
} from "./src/clock.js";
import { GAME_CONFIG } from "./src/config.js";
import { AI } from "./src/ai-async.js";
import { WsClient, PROTOCOL_VERSION, RULES_VERSION } from "./src/net/ws-client.js";
import {
  loadSlots, saveSlot, deleteSlot, defaultSlotName, slotFileName, MAX_SLOTS,
} from "./src/storage.js";

import { uiModal } from "./src/ui/modal.js";
import { uiToast, uiToastClear } from "./src/ui/toast.js";
import { uiDom, uiBtn, uiClear, uiModeName, uiReasonLabel, uiFmtDate } from "./src/ui/dom.js";
import {
  uiConfirm, uiPrompt, uiOpenSettings, uiOpenRules, uiOpenLibrary,
  uiOpenGameMenu, uiCloseGameMenu, uiSetHomeLevel, uiHomeLevelState, uiFitBoard, uiBindDialogs,
} from "./src/ui/components.js";


document.documentElement.dataset.play = "async";

const CELL_W = 10;          // 每列宽度（%）
const CELL_H = 100 / ROWS;  // 每行高度（%）

const el = (id) => document.getElementById(id);
const boardEl = el("board");
const cellsEl = el("cells");
const wallsEl = el("walls");
const piecesEl = el("pieces");
const colLabelsEl = el("colLabels");
const rowLabelsEl = el("rowLabels");
const metaEl = el("meta");
const statusEl = el("status");
const confirmBtn = el("confirm");
const cancelBtn = el("cancel");
const undoBtn = el("undo");
const storeBtn = el("store");
const startOpts = el("startOpts");
if (startOpts) startOpts.hidden = true;
const restartBtn = el("restart");
const overlay = el("overlay");
const resultFull = el("resultFull");
const homeOverlay = el("homeOverlay");
const homeMain = el("homeMain");
const homeAI = el("homeAI");
const homeCommon = el("homeCommon");
const homeFine = el("homeFine");
const rulesOverlay = el("rulesOverlay");
const rulesBtn = el("rulesBtn");
const rulesClose = el("rulesClose");
const settingsOverlay = el("settingsOverlay");
const setMove = el("setMove");
const setBank = el("setBank");
const setUndo = el("setUndo");
const settingsSave = el("settingsSave");
const settingsCancel = el("settingsCancel");
const toHomeBtn = el("toHome");
const resignBtn = el("resign");
const boardWrap = el("boardWrap");
const pauseBtn = el("pause");
const pauseOverlay = el("pauseOverlay");
const pauseDesc = el("pauseDesc");
const pauseMainActions = el("pauseMainActions");
const pauseAnswer = el("pauseAnswer");
const pauseResumeBtn = el("pauseResume");
const pauseSaveBtn = el("pauseSave");
const pauseExitBtn = el("pauseExit");
const pauseAcceptBtn = el("pauseAccept");
const pauseDeclineBtn = el("pauseDecline");
const dropOverlay = el("dropOverlay");
const dropCount = el("dropCount");
const dropEnd = el("dropEnd");
const dropSave = el("dropSave");
const saveOverlay = el("saveOverlay");
const saveName = el("saveName");
const slotsOverlay = el("slotsOverlay");
const slotList = el("slotList");
const netOverlay = el("netOverlay");
const netMain = el("netMain");
const netJoin = el("netJoin");
const netRoom = el("netRoom");
const roomInput = el("roomInput");
const roomCodeEl = el("roomCode");
const netStatusEl = el("netStatus");
const netHintEl = el("netHint");
const diceOverlay = el("diceOverlay");
const diceEls = [el("dice0"), el("dice1")];
const diceNameEls = [el("diceName0"), el("diceName1")];
const diceDesc = el("diceDesc");
const diceChoices = el("diceChoices");
const diceTitle = el("diceTitle");
const diceSub = el("diceSub");
let diceGen = 0;
const undoOverlay = el("undoOverlay");
const undoDesc = el("undoDesc");
const undoYes = el("undoYes");
const undoNo = el("undoNo");
const panelIcon = el("panelIcon");
const panelTitle = el("panelTitle");
const panelDesc = el("panelDesc");
const againBtn = el("again");
const toastEl = el("toast");

const clockEls = [el("clock0"), el("clock1")];
const turnBarEl = el("turnBar");
const turnBarFill = el("turnBarFill");
const thinkingEl = el("thinking");
const thinkingTextEl = el("thinkingText");
const clkEls = [el("clk0"), el("clk1")];
const bankEls = [el("bank0"), el("bank1")];

const NO_DICE = new URLSearchParams(location.search).has("nodice") || window.__DSH_NODICE === true;

const SETTINGS_KEY = "danteng.settings.v1";

const S = {
  state: null,
  clocks: null,
  settings: loadSettings(),
  started: false,  // 开局后才计时、才接受操作
  mode: "local",   // local | easy | normal | hard
  aiSeat: null,    // 电脑坐哪一边（0 左 / 1 右）；本地双人为 null
  firstSeat: 0,    // 先手坐哪一边
  pendingMode: "local",
  diceChooser: 0,
  diceFirst: 0,
  aiThinking: false,
  preview: null,   // { action, valid, label }
  gameOver: false,
  history: [],     // [{ state, clocks }]
  undoLeft: [3, 3],
  pendingUndo: null,
  undoOverlayOpen: false,
  toastTimer: null,
  lastTs: 0,
  paused: false,    // 暂停中（封盘）
  mySeat: null,
  inputSeat: 0,
  locked: [null, null],
  turnStartedAt: 0,
  undoTimer: null,
  handshakeTimer: null,
};

const cellEls = new Map();   // "c,r"
const slotEls = new Map();   // "v:c:r" | "h:c:r" | "t:c"
const colLabelEls = new Map(); // 列标签（只用于越线提示）
const pieceEls = [];
let ghostEl = null;
let exitBadge = null;
let boardBuilt = false;
const STEP_MS = 240;
let motionUntil = 0;
let motionHold = new Set();

function activeSeat() {
  if (S.mode === "online") return S.mySeat ?? 0;
  if (S.aiSeat != null) return 1 - S.aiSeat;
  return S.inputSeat ?? 0;
}

const slotKey = (kind, c, r) => (kind === "top" ? `t:${c}` : `${kind}:${c}:${r}`);
const cellKey = (c, r) => `${c},${r}`;

/* ---------------------------------------------------------------- 构建 */

function viewState() {
  return S.replay ? S.replay.states[S.replay.idx] : S.state;
}

function clearBoardDom() {
  boardBuilt = false;
  cellsEl.innerHTML = "";
  wallsEl.innerHTML = "";
  colLabelsEl.innerHTML = "";
  rowLabelsEl.innerHTML = "";
  piecesEl.innerHTML = "";
  pieceEls.length = 0;
  cellEls.clear();
  slotEls.clear();
  colLabelEls.clear();
  boardEl.querySelector("#replayLayer")?.remove();
}

function buildBoard() {
  boardBuilt = true;
  cellsEl.innerHTML = "";
  wallsEl.innerHTML = "";
  colLabelsEl.innerHTML = "";
  rowLabelsEl.innerHTML = "";
  cellEls.clear();
  slotEls.clear();
  colLabelEls.clear();
  boardWrap.style.setProperty("--cols", COLS);
  boardWrap.style.setProperty("--rows", ROWS);

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const d = document.createElement("div");
      d.className = "cell" + ((c + r) % 2 ? " odd" : "");
      d.style.left = `${c * CELL_W}%`;
      d.style.top = `${r * CELL_H}%`;
      d.dataset.c = c;
      d.dataset.r = r;
      d.addEventListener("click", () => onCellClick(c, r));
      cellsEl.appendChild(d);
      cellEls.set(cellKey(c, r), d);
    }
  }

  // 列标签：只显示坐标，站在第 1 行时可点击越线
  for (let c = 0; c < COLS; c++) {
    const d = document.createElement("div");
    d.className = "colSlot";
    d.dataset.c = c;
    d.textContent = COL_NAMES[c];
    d.addEventListener("click", () => onColLabelClick(c));
    colLabelsEl.appendChild(d);
    colLabelEls.set(c, d);
  }

  for (let r = 0; r < ROWS; r++) {
    const d = document.createElement("div");
    d.className = "rowSlot";
    d.textContent = String(r + 1);
    rowLabelsEl.appendChild(d);
  }

  for (let c = 0; c < COLS - 1; c++) {
    for (let r = 0; r < ROWS; r++) {
      const d = document.createElement("div");
      d.className = "slot slot-v";
      d.dataset.kind = "v";
      d.dataset.c = c;
      d.dataset.r = r;
      d.style.left = `${(c + 1) * CELL_W}%`;
      d.style.top = `${r * CELL_H}%`;
      d.innerHTML = `<i class="bar"></i>`;
      d.addEventListener("click", () => onWallClick("v", c, r));
      wallsEl.appendChild(d);
      slotEls.set(slotKey("v", c, r), d);
    }
  }

  for (let c = 0; c < COLS; c++) {
    for (let r = 0; r < ROWS - 1; r++) {
      const d = document.createElement("div");
      d.className = "slot slot-h";
      d.dataset.kind = "h";
      d.dataset.c = c;
      d.dataset.r = r;
      d.style.left = `${c * CELL_W}%`;
      d.style.top = `${(r + 1) * CELL_H}%`;
      d.innerHTML = `<i class="bar"></i>`;
      d.addEventListener("click", () => onWallClick("h", c, r));
      wallsEl.appendChild(d);
      slotEls.set(slotKey("h", c, r), d);
    }
  }

  // 上端格线：与其他墙位一样压在格线上
  for (let c = 0; c < COLS; c++) {
    const d = document.createElement("div");
    d.className = "slot slot-top";
    d.dataset.kind = "top";
    d.dataset.c = c;
    d.dataset.r = 0;
    d.style.left = `${c * CELL_W}%`;
    d.style.top = "0";
    d.innerHTML = `<i class="bar"></i>`;
    d.addEventListener("click", () => onTopSlotClick(c));
    wallsEl.appendChild(d);
    slotEls.set(slotKey("top", c, 0), d);
  }

  piecesEl.innerHTML = "";
  pieceEls.length = 0;
  for (let p = 0; p < 2; p++) {
    const d = document.createElement("div");
    d.className = `piece p${p}`;
    d.innerHTML = `<span class="piece-mark" aria-hidden="true">${p === 0 ? "○" : "◆"}</span>`;
    piecesEl.appendChild(d);
    pieceEls.push(d);
  }

  ghostEl = document.createElement("div");
  ghostEl.className = "piece ghost";
  ghostEl.style.display = "none";
  piecesEl.appendChild(ghostEl);

  exitBadge = document.createElement("div");
  exitBadge.className = "exitBadge";
  exitBadge.style.display = "none";
  exitBadge.innerHTML = "<span>▲ 越线</span>";
  exitBadge.addEventListener("click", () => {
  const seat = activeSeat();
  const me = S.state?.players?.[seat];
  if (!me || S.locked[seat]) return;
  if (me.r !== 0 || blocksSeat(S.state, seat, "top", me.c, 0)) return;
  if (S.preview && S.preview.action.type === "exit") {
    commit();
    return;
  }
  setPreview({ type: "exit" }, "越线");
});
  piecesEl.appendChild(exitBadge);
  uiFitBoard(viewState);
}

function paint(opts) {
  if (!boardBuilt) {
    metaEl.textContent = "";
    statusEl.textContent = "";
    thinkingEl.hidden = true;
    return;
  }
  const st = viewState();
  const seat = st ? activeSeat() : 0;
  const keepMotion = motionUntil > performance.now();
  const hold = opts?.hold instanceof Set ? opts.hold : null;

  for (const [, d] of cellEls) d.classList.remove("move-target", "move-target-far", "move-via", "preview", "p1", "exit-cell");
  for (const [, d] of slotEls) { d.classList.remove("preview", "invalid", "p1", "owner0", "owner1", "replay-owner0", "replay-owner1"); d.querySelector(".wallStep")?.remove(); }
  if (!keepMotion) {
    for (const el of pieceEls) el.classList.remove("act-land", "act-bump", "act-exit", "act-store");
    for (const [, d] of slotEls) d.classList.remove("arrive", "reject");
  }
  for (const [, d] of colLabelEls) d.classList.remove("can-exit", "exit-target", "p1");
  if (ghostEl) ghostEl.style.display = "none";
  if (exitBadge) {
    exitBadge.style.display = "none";
    exitBadge.classList.remove("p1");
  }
  if (!st) return;

  for (const [key, d] of slotEls) {
    const parts = key.split(":");
    let raw = 0;
    if (parts[0] === "v") raw = st.vWall[+parts[1] * ROWS + +parts[2]];
    else if (parts[0] === "h") raw = st.hWall[+parts[1] * (ROWS - 1) + +parts[2]];
    else raw = st.topWall[+parts[1]];
    d.classList.toggle("placed", raw !== 0);
    if (raw === 1 || raw === 3) d.classList.add("owner0");
    if (raw === 2 || raw === 3) d.classList.add("owner1");
  }

  for (let p = 0; p < 2; p++) {
    pieceEls[p].classList.toggle("has-bank", st.bank[p] > 0);
    if (hold?.has(p) || (keepMotion && motionHold.has(p))) continue;
    const { c, r } = st.players[p];
    pieceEls[p].style.left = `${c * CELL_W}%`;
    pieceEls[p].style.top = `${r * CELL_H}%`;
  }
  const [a, b] = st.players;
  const same = a.c === b.c && a.r === b.r;
  pieceEls[0].classList.toggle("shift-left", same);
  pieceEls[1].classList.toggle("shift-right", same);

  if (S.replayMode) {
    metaEl.textContent = `复盘 · 第 ${S.replay.idx} / ${S.replay.states.length - 1} 回合`;
    statusEl.textContent = `正在查看第 ${S.replay.idx} 回合后的局面`;
    confirmBtn.disabled = true;
    cancelBtn.disabled = true;
    undoBtn.disabled = true;
    resignBtn.hidden = true;
    pauseBtn.hidden = true;
    if (storeBtn) storeBtn.hidden = true;
    const chip = document.getElementById("turnChip");
    if (chip) { chip.textContent = "复盘模式"; chip.classList.remove("p1"); }
    thinkingEl.hidden = true;
    return;
  }

  if (!S.started) {
    paintLobby();
    return;
  }

  const picking = !S.gameOver && !S.locked[seat];
  if (picking) {
    const me = st.players[seat];
    const origin = previewOrigin(st, seat);
    for (const dir of legalDirs(st, origin.c, origin.r, seat)) {
      const t = stepTarget(st, origin.c, origin.r, dir, seat);
      if (!t || t.exit) continue;
      const cell = cellEls.get(cellKey(t.c, t.r));
      if (!cell) continue;
      cell.classList.add("move-target");
      if (seat === 1) cell.classList.add("p1");
    }
    if (st.bank[seat] >= 1 && S.preview?.action?.type !== "move") {
      for (const dir of legalDirs(st, me.c, me.r, seat)) {
        const mid = stepTarget(st, me.c, me.r, dir, seat);
        if (!mid || mid.exit) continue;
        for (const dir2 of legalDirs(st, mid.c, mid.r, seat)) {
          const far = stepTarget(st, mid.c, mid.r, dir2, seat);
          if (!far || far.exit || (far.c === me.c && far.r === me.r)) continue;
          const cell = cellEls.get(cellKey(far.c, far.r));
          if (!cell || cell.classList.contains("move-target")) continue;
          cell.classList.add("move-target-far");
          if (seat === 1) cell.classList.add("p1");
        }
      }
    }
    if (me.r === 0 && !blocksSeat(st, seat, "top", me.c, 0)) {
      const label = colLabelEls.get(me.c);
      if (label) {
        label.classList.add("can-exit", "exit-target");
        if (seat === 1) label.classList.add("p1");
      }
      const own = cellEls.get(cellKey(me.c, me.r));
      if (own) {
        own.classList.add("exit-cell");
        if (seat === 1) own.classList.add("p1");
      }
    }
  }

  if (exitBadge && picking) {
    const me = st.players[seat];
    if (me.r === 0 && !blocksSeat(st, seat, "top", me.c, 0)) {
      exitBadge.style.display = "flex";
      exitBadge.style.left = `${me.c * CELL_W}%`;
      exitBadge.classList.toggle("p1", seat === 1);
    }
  }

  if (S.preview?.action.type === "wall") {
    const slot = slotEls.get(slotKey(S.preview.action.kind, S.preview.action.c, S.preview.action.r));
    if (slot) slot.classList.add(S.preview.valid ? "preview" : "invalid");
  } else if (S.preview?.action.type === "move") {
    const traced = traceMove(st, seat, S.preview.action.dirs);
    if (traced.ok) {
      const cell = cellEls.get(cellKey(traced.c, traced.r));
      if (cell) {
        cell.classList.add("preview");
        if (seat === 1) cell.classList.add("p1");
      }
      ghostEl.style.display = "block";
      ghostEl.className = `piece ghost p${seat}`;
      ghostEl.style.left = `${traced.c * CELL_W}%`;
      ghostEl.style.top = `${traced.r * CELL_H}%`;
    }
    if (S.preview.action.dirs?.length === 2) {
      const mid = traceMove(st, seat, [S.preview.action.dirs[0]]);
      if (mid.ok) {
        const via = cellEls.get(cellKey(mid.c, mid.r));
        if (via) {
          via.classList.add("move-via");
          if (seat === 1) via.classList.add("p1");
        }
      }
    }
  }

  metaEl.textContent = `第 ${st.plies + 1} 回合 · 墙 ${st.wallsPlaced} · 存点 ${st.bank[0]}/${st.bank[1]}`;
  const who = S.aiSeat != null ? "你" : (S.mode === "online" ? "你" : (seat === 0 ? "左方" : "右方"));
  const idle = st.bank[seat] > 0
    ? `${who}有 1 个存点。点相邻格走一格，再点下一格走两格`
    : `${who}：走一格、放墙，或存点`;
  const waiting = S.aiSeat != null
    ? "正在和电脑一起结算"
    : (S.mode === "online" ? "已选定，等待对方一起结算" : "这一步已定，等待一起结算");
  const extending = S.preview?.valid
    && S.preview.action.type === "move"
    && S.preview.action.dirs?.length === 1
    && st.bank[seat] > 0;
  const chip = document.getElementById("turnChip");
  if (chip) {
    const s0 = S.locked[0] && S.locked[1] ? 0 : (S.inputSeat ?? 0);
    chip.classList.toggle("p1", s0 === 1);
    chip.textContent = S.gameOver ? "对局结束" : (S.mode === "online" ? (s0 === S.mySeat ? "● 你的行动" : "● 对方行动") : (s0 === 0 ? "● 左方行动" : "● 右方行动"));
  }
  statusEl.textContent = S.locked[seat]
    ? waiting
    : (extending
      ? "再点下一格走两格，或确认只走这一格"
      : (S.preview
        ? (S.preview.valid ? `确认${S.preview.label}？` : "这一步不合法")
        : idle));

  confirmBtn.disabled = !S.preview || !S.preview.valid || S.gameOver || !!S.locked[seat];
  cancelBtn.disabled = !S.preview;
  if (storeBtn) {
    storeBtn.hidden = false;
    storeBtn.textContent = st.bank[seat] > 0 ? "已存" : "存点";
    storeBtn.disabled = S.gameOver || !!S.locked[seat] || st.bank[seat] !== 0;
  }
  undoBtn.textContent = `悔棋 ${S.undoLeft[seat]}`;
  undoBtn.disabled = S.gameOver || !!S.locked[seat]
    || (S.mode === "online" && (seat !== S.mySeat || !NET.client))
    || S.undoLeft[seat] <= 0 || S.history.length < 2;
  resignBtn.hidden = !S.started || S.gameOver;
  paintClocks();
}

function paintLobby() {
  metaEl.textContent = "第 1 手 · 墙 0";
  statusEl.textContent = "点击格子移动，或点击格线放墙";
  confirmBtn.disabled = true;
  cancelBtn.disabled = true;
  if (storeBtn) {
    storeBtn.hidden = true;
    storeBtn.disabled = true;
  }
  undoBtn.textContent = `悔棋 ${S.settings.undoLimit}`;
  undoBtn.disabled = true;
  resignBtn.hidden = true;
  thinkingEl.hidden = true;
  const per = S.clocks?.perMove ?? S.settings.perMove;
  for (let p = 0; p < 2; p++) {
    clkEls[p].textContent = String(per);
    bankEls[p].textContent = `库 ${Math.ceil(S.clocks?.banks?.[p] ?? S.settings.bank)}`;
    clockEls[p].classList.remove("active", "warn", "inbank");
    clockEls[p].classList.toggle("p1", p === 1);
  }
  turnBarFill.style.width = "100%";
  turnBarEl.classList.remove("p1", "warn");
}

function paintClocks() {
  if (!S.clocks || !S.state) return;
  const c = S.clocks;
  const turn = activeSeat();
  const online = S.mode === "online" && Array.isArray(S.think);
  for (let p = 0; p < 2; p++) {
    const box = clockEls[p];
    const choosing = online
      ? !S.gameOver && !S.locked[p]
      : p === turn && !S.gameOver && !S.locked[p];
    const main = online
      ? (S.think[p] > 0 ? S.think[p] : c.banks[p])
      : (choosing ? displayTime(c, turn) : c.perMove);
    const mainSec = Math.max(0, Math.ceil(main));
    clkEls[p].textContent = String(mainSec);
    bankEls[p].textContent = `库 ${Math.ceil(c.banks[p])} · 存 ${S.state.bank[p]}`;
    box.classList.toggle("active", choosing);
    box.classList.toggle("p1", p === 1);
    const cw = document.getElementById(`clockWho${p}`);
    if (cw) cw.textContent = S.mode === "online" ? (p === S.mySeat ? "你" : "对方") : (S.aiSeat !== null ? (p === S.aiSeat ? "电脑" : "你") : (p === 0 ? "左方" : "右方"));
    box.classList.toggle("warn", choosing && mainSec <= 5);
    box.classList.toggle("inbank", choosing && (online ? S.think[p] <= 0 : c.inBank));
  }

  // 顶部计时长条：联机显示自己的时间，同屏显示正在输入的一方
  const barSeat = online ? (S.mySeat ?? 0) : turn;
  const remain = online
    ? (S.think[barSeat] > 0 ? S.think[barSeat] : c.banks[barSeat])
    : displayTime(c, turn);
  const ratio = S.gameOver ? 1 : Math.min(1, Math.max(0, remain / Math.max(1, c.perMove)));
  turnBarFill.style.width = `${(ratio * 100).toFixed(1)}%`;
  turnBarEl.classList.toggle("p1", barSeat === 1);
  turnBarEl.classList.toggle("warn", !S.gameOver && remain <= 5);

  // 对方正在行动 / 电脑正在思考
  let hint = "";
  if (S.started && !S.gameOver) {
    if (S.mode === "online") {
      if (S.locked[S.mySeat]) hint = "已提交，等待对方一起结算";
    } else if (S.aiSeat !== null && !S.locked[S.aiSeat]) {
      hint = "电脑正在思考…";
    }
  }
  thinkingEl.hidden = hint === "";
  if (hint) thinkingTextEl.textContent = hint;
}

/* ---------------------------------------------------------------- 交互 */

function blocksSeat(st, seat, kind, c, r) {
  const raw = kind === "v"
    ? st.vWall[c * ROWS + r]
    : kind === "h"
      ? st.hWall[c * (ROWS - 1) + r]
      : st.topWall[c];
  return raw !== 0 && raw !== seat + 1;
}

function previewOrigin(st, seat) {
  const me = st.players[seat];
  const action = S.preview?.action;
  if (!action || action.type !== "move" || !action.dirs || action.dirs.length !== 1) return me;
  if (st.bank[seat] < 1) return me;
  const traced = traceMove(st, seat, action.dirs);
  return traced.ok ? { c: traced.c, r: traced.r } : me;
}

function dirBetween(from, c, r) {
  if (c === from.c && r === from.r - 1) return "up";
  if (c === from.c && r === from.r + 1) return "down";
  if (c === from.c - 1 && r === from.r) return "left";
  if (c === from.c + 1 && r === from.r) return "right";
  return null;
}

function twoStepPaths(st, seat, c, r) {
  const me = st.players[seat];
  const paths = [];
  for (const dir of legalDirs(st, me.c, me.r, seat)) {
    const mid = stepTarget(st, me.c, me.r, dir, seat);
    if (!mid || mid.exit) continue;
    for (const dir2 of legalDirs(st, mid.c, mid.r, seat)) {
      const far = stepTarget(st, mid.c, mid.r, dir2, seat);
      if (far && !far.exit && far.c === c && far.r === r) paths.push([dir, dir2]);
    }
  }
  return paths;
}

function setPreview(action, label) {
  const check = validateAction(S.state, activeSeat(), action);
  S.preview = { action, valid: check.ok, label };
  if (!check.ok && check.error === "blocks-path") {
    toast("这面墙会封死对方的全部通路", true);
  }
  paint();
}

function clearPreview() {
  S.preview = null;
  paint();
}

function onCellClick(c, r) {
  if (S.gameOver || !S.started || S.locked[activeSeat()]) return;
  const st = S.state;
  const seat = activeSeat();
  const me = st.players[seat];

  if (c === me.c && r === me.r) {
    if (me.r === 0 && !blocksSeat(st, seat, "top", me.c, 0)) {
      if (S.preview && S.preview.action.type === "exit") commit();
      else setPreview({ type: "exit" }, "越线");
    }
    return;
  }

  if (S.preview && S.preview.action.type === "move" && S.preview.valid) {
    const traced = traceMove(st, seat, S.preview.action.dirs);
    if (traced.ok && traced.c === c && traced.r === r) {
      commit();
      return;
    }
  }

  const from = previewOrigin(st, seat);
  const extending = !(from.c === me.c && from.r === me.r);
  const dir = dirBetween(from, c, r);
  if (!dir) {
    if (!extending && st.bank[seat] >= 1) {
      const paths = twoStepPaths(st, seat, c, r);
      if (paths.length === 1) {
        setPreview({ type: "move", dirs: paths[0] }, "走两格");
        return;
      }
      if (paths.length > 1) {
        toast("有多条路，先点第一格");
        return;
      }
    }
    toast("只能走到相邻格");
    return;
  }
  const dirs = extending ? S.preview.action.dirs.concat(dir) : [dir];
  setPreview({ type: "move", dirs }, dirs.length === 2 ? "走两格" : "走一格");
}

function onWallClick(kind, c, r) {
  if (S.gameOver || !S.started || S.locked[activeSeat()]) return;
  const st = S.state;
  if (S.preview && S.preview.action.type === "wall") {
    const a = S.preview.action;
    if (a.kind === kind && a.c === c && a.r === r && S.preview.valid) {
      commit();
      return;
    }
  }
  const raw = kind === "v" ? st.vWall[c * ROWS + r] : st.hWall[c * (ROWS - 1) + r];
  if (raw !== 0) return;
  setPreview({ type: "wall", kind, c, r }, `封墙 ${wallName(kind, c, r)}`);
}

function onTopSlotClick(c) {
  if (S.gameOver || !S.started || S.locked[activeSeat()]) return;
  const st = S.state;
  const seat = activeSeat();
  const me = st.players[seat];
  if (me.c === c && me.r === 0 && !blocksSeat(st, seat, "top", c, 0)) {
    if (S.preview && S.preview.action.type === "exit") commit();
    else setPreview({ type: "exit" }, "越线");
    return;
  }
  if (st.topWall[c] !== 0) return;
  if (S.preview && S.preview.action.type === "wall"
      && S.preview.action.kind === "top" && S.preview.action.c === c) {
    if (S.preview.valid) commit();
    return;
  }
  setPreview({ type: "wall", kind: "top", c, r: 0 }, `封顶 ${COL_NAMES[c]}-0`);
}

function onColLabelClick(c) {
  if (S.gameOver || !S.started || S.locked[activeSeat()]) return;
  const seat = activeSeat();
  const me = S.state.players[seat];
  if (me.c !== c || me.r !== 0 || blocksSeat(S.state, seat, "top", c, 0)) return;
  if (S.preview && S.preview.action.type === "exit") commit();
  else setPreview({ type: "exit" }, "越线");
}

function cancelMotion() {
  motionUntil = 0;
  motionHold = new Set();
}

function motionPlan(events) {
  const hold = new Set();
  for (const e of events || []) {
    if (e.type === "move" && e.steps > 0) hold.add(e.player);
  }
  return hold;
}

function movePath(from, dirs, board, player) {
  const pts = [];
  let c = from.c;
  let r = from.r;
  for (const dir of dirs || []) {
    const t = stepTarget(board, c, r, dir, player);
    if (!t || t.exit) break;
    c = t.c;
    r = t.r;
    pts.push({ c, r });
  }
  return pts;
}

function pulseClass(el, name) {
  el.classList.remove(name);
  void el.offsetWidth;
  el.classList.add(name);
}

/** 回合结算后的走子、封墙、存点、越线。hold 住的棋子先留在原格，再逐格走过去。 */
function playRoundMotion(prev, events, actions, board) {
  if (!events?.length) return;
  const hold = motionPlan(events);
  motionHold = hold;
  let longest = 0;
  for (const e of events) {
    if (e.type === "move") longest = Math.max(longest, Math.max(1, e.steps) * STEP_MS + 300);
    else if (e.type === "exit") longest = Math.max(longest, e.ok ? 620 : 420);
    else longest = Math.max(longest, 460);
  }
  motionUntil = performance.now() + longest;

  for (const e of events) {
    if (e.type === "wall" && e.placed) {
      const slot = slotEls.get(slotKey(e.kind, e.c, e.r));
      if (slot) slot.classList.add("arrive");
    } else if (e.type === "wall" && !e.placed && actions?.[e.player]?.type === "wall") {
      const a = actions[e.player];
      const slot = slotEls.get(slotKey(a.kind, a.c, a.r));
      if (slot) slot.classList.add("reject");
    } else if (e.type === "store") {
      pulseClass(pieceEls[e.player], "act-store");
    } else if (e.type === "exit") {
      pulseClass(pieceEls[e.player], e.ok ? "act-exit" : "act-bump");
    } else if (e.type === "move") {
      const el = pieceEls[e.player];
      const pts = movePath(prev[e.player], e.dirs, board, e.player);
      if (!pts.length) {
        if (e.collided) pulseClass(el, "act-bump");
        continue;
      }
      pts.forEach((pt, i) => {
        setTimeout(() => {
          el.style.left = `${pt.c * CELL_W}%`;
          el.style.top = `${pt.r * CELL_H}%`;
          pulseClass(el, i === pts.length - 1 && e.collided ? "act-bump" : "act-land");
        }, STEP_MS * i + 30);
      });
    }
  }
}

function settleRound(prev, events, actions, board) {
  const hold = motionPlan(events);
  paint({ hold });
  playRoundMotion(prev, events, actions, board);
}

function describeEvents(events) {
  return events.map((e) => {
    const who = e.player === 0 ? "左" : "右";
    if (e.type === "move") return e.collided ? `${who}撞墙` : `${who}走${e.steps}格`;
    if (e.type === "exit") return e.ok ? `${who}越线` : `${who}越线被挡`;
    if (e.type === "store") return `${who}存点`;
    if (e.type === "wall") {
      if (e.both) return e.player === 0 ? "同一处两边放墙" : "";
      return e.placed ? `${who}放墙` : `${who}放墙失败`;
    }
    return who;
  }).filter(Boolean).join("，");
}

function ensureAILock() {
  if (S.aiSeat == null || S.gameOver || !S.started) return;
  if (S.locked[S.aiSeat]) return;
  const think = AI[S.mode] || AI.master;
  S.locked[S.aiSeat] = think(S.state, S.aiSeat, Math.random);
}

function finishRound(actions, nextState, events) {
  const label = describeEvents(events);
  const prev = S.state.players.map((p) => ({ c: p.c, r: p.r }));
  cancelMotion();
  S.state = nextState;
  resetTurn(S.clocks);
  S.turnStartedAt = performance.now();
  S.history.push({
    state: nextState,
    clocks: clockSnapshot(S.clocks),
    actions: actions.map((a) => a),
    label,
  });
  S.locked = [null, null];
  S.preview = null;
  S.inputSeat = 0;
  S.lastTs = performance.now();
  if (events.some((e) => e.both)) toast("同一位置两边都放了墙，谁都过不去");
  else if (events.some((e) => e.collided)) toast("撞上了对方这一回合放的墙，停在墙前");
  const exited = events.some((e) => e.type === "exit" && e.ok);
  if (nextState.winner !== null) S.gameOver = true;
  ensureAILock();
  settleRound(prev, events, actions, nextState);
  if (nextState.winner !== null) setTimeout(showResult, exited ? 640 : 420);
}

function commit() {
  if (!S.preview || !S.preview.valid || S.locked[activeSeat()]) return;
  const seat = activeSeat();
  const action = S.preview.action;

  if (S.mode === "online") {
    if (!NET.client || seat !== S.mySeat) {
      toast("还不能操作", true);
      return;
    }
    S.locked[seat] = action;
    S.preview = null;
    NET.client.send({ t: "action", ply: S.state.plies, action });
    paint();
    return;
  }

  S.locked[seat] = action;
  S.preview = null;
  if (S.aiSeat == null && !(S.locked[0] && S.locked[1])) {
    S.inputSeat = S.locked[0] ? 1 : 0;
    resetTurn(S.clocks);
    S.turnStartedAt = performance.now();
    toast(`${seat === 0 ? "左方" : "右方"}已选定`);
    paint();
    return;
  }
  const chosen = [S.locked[0], S.locked[1]];
  const res = resolveRound(S.state, chosen);
  if (!res.ok) {
    toast("这一步不能这样走：" + res.error, true);
    S.locked[seat] = null;
    paint();
    return;
  }
  finishRound(chosen, res.state, res.events);
}

function onTimeout() {
  if (S.gameOver || !S.state || S.locked[activeSeat()]) return;
  const mv = autoMove(S.state, activeSeat());
  if (!mv || mv.type === "move" && !mv.dirs) return;
  S.preview = { action: mv, valid: true, label: "超时代走" };
  toast("超时，系统代走");
  commit();
}

/** 悔棋：撤销最近一手，由对方在确认框中同意。 */
function undo() {
  if (S.gameOver || !S.started || S.aiThinking) return;
  if (S.undoOverlayOpen) return;

  if (S.mode === "online") {
    if (!NET.client || S.locked[S.mySeat]) { toast("本步已选定，不能悔棋", true); return; }
    if (S.history.length < 2) { toast("还没有可以悔的棋"); return; }
    NET.client.send({ t: "undo", op: "request" });
    toast("已发送悔棋请求，等待对方回应（30 秒）");
    clearTimeout(S.undoTimer);
    S.undoTimer = setTimeout(() => toast("对方未回应，悔棋请求已过期", true), 30000);
    return;
  }

  try {
    const p = activeSeat();
    if (S.undoLeft[p] <= 0) {
      toast("本局悔棋次数已用完", true);
      return;
    }
    if (S.history.length < 2) {
      toast("还没有可以悔的棋");
      return;
    }

    const last = S.history[S.history.length - 1];
    S.pendingUndo = { last, requester: p };
    S.undoOverlayOpen = true;
    document.getElementById("undoTitle").textContent = "请求悔棋";
    undoDesc.textContent = `撤销上一回合？（本方可悔 ${S.undoLeft[p]} 次）`;
    uiModal.open(undoOverlay, { id: "undoPrompt", closable: false });
  } catch (e) {
    toast("悔棋失败：" + e.message, true);
  }
}

function finishUndo(agree) {
  const req = S.pendingUndo;
  S.pendingUndo = null;
  S.undoOverlayOpen = false;
  uiModal.closeById("undoPrompt", "answer");
  undoOverlay.hidden = true;
  if (!agree || !req) return;

  const { last, requester } = req;

  S.history.pop();

  const target = S.history[S.history.length - 1];
  S.state = target.state;
  clockRestore(S.clocks, target.clocks);
  S.undoLeft[requester] -= 1;
  S.preview = null;
  S.locked = [null, null];
  S.inputSeat = 0;
  S.lastTs = performance.now();
  cancelMotion();
  ensureAILock();
  paint();
  toast(`已撤销上一回合`);
}

/* ---------------------------------------------------------------- 结算 */

function showResult() {
  const st = S.state;
  if (!st) return;
  uiToastClear();
  uiModal.closeAll("result");
  overlay.classList.remove("resultScreen");
  if (st.winner === "draw") {
    panelIcon.textContent = "🤝";
    panelTitle.textContent = "平局";
    panelDesc.textContent = `两人在同一回合越线。共 ${st.plies} 手，封墙 ${st.wallsPlaced} 面。`;
  } else {
    panelIcon.textContent = "🏆";
    if (S.mode === "online") panelTitle.textContent = st.winner === S.mySeat ? "你赢了" : "你输了";
    else if (S.aiSeat !== null) panelTitle.textContent = st.winner === 1 - S.aiSeat ? "你赢了" : "你输了";
    else panelTitle.textContent = st.winner === 0 ? "左方获胜" : "右方获胜";
    const loser = 1 - st.winner;
    panelDesc.textContent = S.endReason === "resign"
      ? `认输结束。共 ${st.plies} 手，封墙 ${st.wallsPlaced} 面。`
      : `对手距终点还剩 ${distanceOf(st, loser)} 步。共 ${st.plies} 手，封墙 ${st.wallsPlaced} 面。`;
  }
  const extra = document.getElementById("resultExtraActions");
  if (extra) {
    uiClear(extra);
    extra.append(
      uiDom("div", { class: "resultActionRow" },
        uiBtn("复盘本局", "primary sm", () => enterHistoryReplay("result"), { id: "resultReplay" }),
        uiBtn("棋谱与存档", "ghost sm", () => openLibrary("games"), { id: "resultLibrary" }),
      ),
    );
  }
  overlay.hidden = false;
  overlay.classList.add("resultScreen");
  uiModal.open(overlay, { id: "resultModal", closable: false });
}

/* ---------------------------------------------------------------- 其他 */

function overlaysOpen() {
  return uiModal.anyOpen() || !homeOverlay.hidden || S.replayMode || !pauseOverlay.hidden;
}

function toast(msg, isError = false) {
  uiToast(msg, isError);
}



function clamp(v, lo, hi) {
  const n = Number(v);
  return Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
}

function loadSettings() {
  const base = {
    perMove: GAME_CONFIG.perMove,
    bank: GAME_CONFIG.bank,
    undoLimit: GAME_CONFIG.undoLimit,
    untimed: false,
    timeoutAutoMove: true,
    sound: true,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    return {
      perMove: clamp(saved.perMove ?? base.perMove, 5, 120),
      bank: clamp(saved.bank ?? base.bank, 0, 900),
      undoLimit: clamp(saved.undoLimit ?? base.undoLimit, 0, 10),
      untimed: !!saved.untimed,
      timeoutAutoMove: saved.timeoutAutoMove !== false,
      sound: saved.sound !== false,
    };
  } catch {
    return base;
  }
}

function paintHomeFine() {
  const st = S.settings;
  homeFine.textContent = st.untimed
    ? `不限时 · 悔棋 ${st.undoLimit} 次`
    : `每步 ${st.perMove} 秒 · 时间库 ${st.bank} 秒 · 悔棋 ${st.undoLimit} 次 · ${st.timeoutAutoMove ? "超时代走" : "超时判负"}`;
}

function persistSettings() {
  document.documentElement.dataset.sound = S.settings.sound === false ? "off" : "on";
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S.settings)); } catch { /* ignore */ }
  paintHomeFine();
}

function newGame(announce = false) {
  cancelMotion();
  S.state = createState(S.firstSeat);
  S.clocks = createClock({ perMove: S.settings.perMove, bank: S.settings.bank });
  S.history = [{ state: S.state, clocks: clockSnapshot(S.clocks) }];
  buildBoard();
  S.untimed = S.mode === "online" ? false : !!S.settings.untimed;
  S.timeoutAutoMove = S.settings.timeoutAutoMove !== false;
  S.undoLeft = [S.settings.undoLimit, S.settings.undoLimit];
  S.locked = [null, null];
  S.inputSeat = 0;
  S.preview = null;
  S.gameOver = false;
  S.aiThinking = false;
  S.endReason = null;
  S.pendingUndo = null;
  S.undoOverlayOpen = false;
  S.lastTs = performance.now();
  uiModal.closeAll("newGame");
  overlay.hidden = true;
  undoOverlay.hidden = true;
  resultFull.hidden = true;
  boardWrap.hidden = false;
  disarmResign();
  startClockLoop();
  paint();
  if (announce) toast("已重新开始");
}

/** 从主菜单开局。 */
function leaveHomeView() {
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  boardWrap.hidden = false;
  S.homeReturnAvailable = false;
  const back = document.getElementById("homeBackBtn");
  if (back) back.hidden = true;
}

function startGame(mode) {
  if (window.__dantengHandoff?.("async", mode)) return;
  uiModal.closeAll("start");
  uiToastClear();
  leaveHomeView();
  diceGen++;
  S.pendingMode = mode;
  S.mode = mode;
  S.aiPerson = mode === "local" ? null : 1;
  startOpts.hidden = true;

  if (NO_DICE) {
    if (S.aiPerson !== null) { S.aiSeat = 1; S.firstSeat = 0; S.started = true; newGame(); S.started = true; ensureAILock(); paint(); return; }
    finishDice(0, 0, 0);
    return;
  }

  if (S.aiPerson !== null) {
    openAiSide();
    return;
  }
  // 同屏双人：无先后手，直接进入双方轮流输入的同时结算
  startLocalMatch();
}

function startLocalMatch() {
  uiModal.closeAll("start");
  S.aiSeat = null;
  S.firstSeat = 0;
  S.started = true;
  diceOverlay.hidden = true;
  renderChoices([]);
  leaveHomeView();
  newGame();
  S.started = true;
  S.lastTs = performance.now();
  ensureAILock();
  paint();
  toast("同时行动：左方先选定，右方再选定，然后一起结算");
}

function personNames() {
  return S.pendingMode === "local" ? ["玩家 1", "玩家 2"] : ["你", "电脑"];
}

function renderChoices(items) {
  diceChoices.innerHTML = "";
  diceChoices.hidden = items.length === 0;
  for (const it of items) {
    const b = document.createElement("button");
    b.className = "btn " + (it.primary ? "primary" : "ghost");
    b.textContent = it.label;
    if (it.priority) b.dataset.priority = it.priority;
    if (it.side !== undefined) b.dataset.side = String(it.side);
    b.addEventListener("click", it.onClick);
    diceChoices.appendChild(b);
  }
}

function rollDice() {
  const gen = diceGen;
  if (diceTitle) diceTitle.textContent = "掷骰选边";
  if (diceSub) diceSub.textContent = "点数大者二选一：先手或选边，另一项归对方";
  const names = personNames();
  diceNameEls[0].textContent = names[0];
  diceNameEls[1].textContent = names[1];
  diceDesc.textContent = "掷骰中…";
  for (const d of diceEls) {
    d.classList.add("rolling");
    d.classList.remove("win");
  }

  const timer = setInterval(() => {
    for (const d of diceEls) d.textContent = String(1 + Math.floor(Math.random() * 6));
  }, 60);

  setTimeout(() => {
    clearInterval(timer);
    if (gen !== diceGen) return;
    const a = 1 + Math.floor(Math.random() * 6);
    const b = 1 + Math.floor(Math.random() * 6);
    diceEls[0].textContent = String(a);
    diceEls[1].textContent = String(b);
    for (const d of diceEls) d.classList.remove("rolling");

    if (a === b) {
      diceDesc.textContent = `都是 ${a} 点，重掷`;
      setTimeout(() => { if (gen === diceGen) rollDice(); }, 650);
      return;
    }

    S.diceChooser = a > b ? 0 : 1;
    S.diceLoser = 1 - S.diceChooser;
    diceEls[S.diceChooser].classList.add("win");
    showPriority();
  }, GAME_CONFIG.diceDelay);
}

/** 异步人机没有先后手：人选题边，电脑坐另一边。 */
function openAiSide() {
  diceGen++;
  leaveHomeView();
  uiModal.open(diceOverlay, { id: "dice", closable: false });
  const cd = document.getElementById("diceCancel");
  if (cd) cd.hidden = false;
  if (diceTitle) diceTitle.textContent = "选择执子方向";
  if (diceSub) diceSub.textContent = "双方同时行动：你选一边，电脑坐另一边";
  diceNameEls[0].textContent = "左";
  diceNameEls[1].textContent = "右";
  diceEls[0].textContent = "A";
  diceEls[1].textContent = "J";
  for (const d of diceEls) d.classList.remove("rolling", "win");
  diceDesc.textContent = "执左从左下角出发，执右从右下角出发。";
  renderChoices([
    { label: "执左（A-12）", side: 0, primary: true, onClick: () => finishAiSide(0) },
    { label: "执右（J-12）", side: 1, onClick: () => finishAiSide(1) },
  ]);
}

function finishAiSide(humanSide) {
  uiModal.closeAll("start");
  S.aiSeat = 1 - humanSide;
  S.firstSeat = humanSide;
  S.started = true;
  diceOverlay.hidden = true;
  renderChoices([]);
  leaveHomeView();
  newGame();
  S.started = true;
  S.lastTs = performance.now();
  ensureAILock();
  paint();
  toast(`你执${humanSide === 0 ? "左" : "右"}，和电脑同时行动`);
}

/** 点数大者：先手 或 选边，二选一。 */
function showPriority() {
  const names = personNames();
  const chooser = S.diceChooser;
  diceDesc.textContent = `${names[chooser]} 点数更大：选择先手，或选择执子方向`;
  renderChoices([
    { label: "我要先手", priority: "first", primary: true, onClick: () => choosePriority("first") },
    { label: "我要选边", priority: "side", onClick: () => choosePriority("side") },
  ]);

  if (S.aiPerson === chooser) {
    const gen = diceGen;
    diceDesc.textContent += "（电脑选择中…）";
    setTimeout(() => {
      if (gen !== diceGen) return;
      choosePriority(Math.random() < 0.6 ? "first" : "side");
    }, 700);
  }
}

function choosePriority(kind) {
  const chooser = S.diceChooser;
  const loser = S.diceLoser;
  const names = personNames();

  S.diceFirstPerson = kind === "first" ? chooser : loser;
  S.diceSideActor = kind === "first" ? loser : chooser;

  diceDesc.textContent = kind === "first"
    ? `${names[chooser]} 先手，${names[loser]} 选择执子方向`
    : `${names[chooser]} 选择执子方向，${names[loser]} 先手`;

  renderChoices([
    { label: "执左（A-12）", side: 0, primary: true, onClick: () => chooseSide(0) },
    { label: "执右（J-12）", side: 1, onClick: () => chooseSide(1) },
  ]);

  if (S.aiPerson === S.diceSideActor) {
    const gen = diceGen;
    diceDesc.textContent += "（电脑选择中…）";
    setTimeout(() => {
      if (gen !== diceGen) return;
      chooseSide(Math.random() < 0.5 ? 0 : 1);
    }, 700);
  }
}

function chooseSide(side) {
  finishDice(side, S.diceSideActor, S.diceFirstPerson);
}

/**
 * side: 选边者选择的方向（0 左 / 1 右）。
 * firstPerson: 先手的人。
 */
function finishDice(side, sidePicker, firstPerson) {
  const seatOfPerson = [0, 0];
  seatOfPerson[sidePicker] = side;
  seatOfPerson[1 - sidePicker] = 1 - side;
  S.aiSeat = S.aiPerson === null ? null : seatOfPerson[S.aiPerson];
  S.firstSeat = seatOfPerson[firstPerson];
  S.started = true;
  uiModal.closeAll("start");
  diceOverlay.hidden = true;
  renderChoices([]);
  leaveHomeView();
  newGame();
  S.started = true;
  S.lastTs = performance.now();
  ensureAILock();
  paint();
  const firstWho = S.aiSeat === null
    ? (S.firstSeat === 0 ? "左方" : "右方")
    : (S.firstSeat === S.aiSeat ? "电脑" : "你");
  toast(`${firstWho}选边完成，双方同时行动`);
}

/* ---------------------------------------------------------------- 主菜单 / 对局菜单 / 设置规则 */

function homeLabels() {
  return {
    root: "同时行动 · 各自选定后一起结算",
    start: "选择一种对战方式（10×12 棋盘）",
    ai: "选择电脑难度（同时行动）",
  };
}

function setHomeSizeVisibility() {
  uiSetHomeLevel(uiHomeLevelState(), { labels: homeLabels(), showSize: false });
}

function closeGameMenuState() {
  if (S.mode !== "online" && !S.gameOver) {
    S.paused = false;
    S.lastTs = performance.now();
    S.turnStartedAt = performance.now();
    ensureAILock();
  }
  paint();
}

async function handleGameMenuAction(action) {
  if (action === "resume") { closeGameMenu(); return; }
  if (action === "settings") { openSettings(true); return; }
  if (action === "rules") { openRules(true); return; }
  if (action === "library") { openLibrary("games"); return; }
  if (action === "replay") { enterHistoryReplay("gameMenu"); return; }
  if (action === "restart") {
    if (S.mode === "online") { toast("联机对局请返回房间重新开始", true); return; }
    closeGameMenu();
    if (await uiConfirm("确定重新开始当前对局？", { title: "重新开始" })) {
      S.started = true;
      leaveHomeView();
      newGame(true);
      S.started = true;
      ensureAILock();
      S.lastTs = performance.now();
    }
    return;
  }
  if (action === "home") {
    if (S.mode === "online" && S.started && !S.gameOver) {
      if (!await uiConfirm("返回主菜单将认输并离开对局，确定？", { title: "返回主菜单", okText: "认输并返回", danger: true })) return;
      NET.client?.send({ t: "resign" });
      uiModal.closeAll("home");
      setTimeout(() => { stopNet(); goHome(); }, 300);
      return;
    }
    openHomeFromGame();
  }
}

function openGameMenu() {
  if (!uiModal.isOpen("gameMenu") && S.mode !== "online" && !S.gameOver) S.paused = true;
  S.preview = null;
  const st = viewState();
  const info = `${S.mode === "local" ? "同时行动 · 同屏" : S.mode === "online" ? "同时行动 · 联机" : "同时行动 · 人机"} · 第 ${(st?.plies ?? 0) + 1} 回合 · 墙 ${st?.wallsPlaced ?? 0}`;
  uiOpenGameMenu({ info, onAction: handleGameMenuAction });
  paint();
}

function hideGameMenu() {
  uiCloseGameMenu("hide");
  const ov = document.getElementById("gameMenuOverlay");
  if (ov) ov.hidden = true;
}

function closeGameMenu() {
  uiCloseGameMenu("resume");
  const ov = document.getElementById("gameMenuOverlay");
  if (ov) ov.hidden = true;
  closeGameMenuState();
}

function showHomeBase() {
  uiModal.closeAll("home");
  hideGameMenu();
  homeOverlay.hidden = false;
  document.body.classList.add("inHome");
  document.body.classList.remove("inGame");
  uiSetHomeLevel("root", { labels: homeLabels(), showSize: false });
  paintHomeFine();
  paint();
}

function openHomeFromGame() {
  if (!S.started || S.gameOver) { goHome(); return; }
  showHomeBase();
  S.homeReturnAvailable = true;
  S.paused = true;
  S.preview = null;
  const back = document.getElementById("homeBackBtn");
  if (back) back.hidden = false;
}

function returnToGameFromHome() {
  if (!S.homeReturnAvailable) return;
  S.homeReturnAvailable = false;
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  const back = document.getElementById("homeBackBtn");
  if (back) back.hidden = true;
  S.paused = false;
  S.lastTs = performance.now();
  if (S.started && !S.gameOver) openGameMenu();
  else paint();
}

function goHome() {
  diceGen++;
  closeDrop();
  stopClockLoop();
  clearTimeout(S.handshakeTimer);
  stopNet();
  S.started = false;
  S.gameOver = false;
  S.paused = false;
  S.preview = null;
  S.homeReturnAvailable = false;
  boardWrap.hidden = false;
  overlay.hidden = true;
  resultFull.hidden = true;
  overlay.classList.remove("resultScreen");
  uiModal.closeAll("home");
  clearBoardDom();
  showHomeBase();
}

function openRules() { uiOpenRules("async"); }
function closeRules() { uiModal.closeById("rules", "close"); }

function openSettings() {
  const liveApply = !!(S.started && !S.gameOver && S.mode !== "online");
  uiOpenSettings({
    settings: S.settings,
    liveApply,
    isOnline: S.mode === "online",
    onSave(next) {
      const prev = S.settings;
      S.settings = next;
      persistSettings();
      if (liveApply && S.clocks) {
        const bankDiff = next.bank - prev.bank;
        const undoDiff = next.undoLimit - prev.undoLimit;
        S.clocks.perMove = next.perMove;
        S.clocks.bank = next.bank;
        S.clocks.banks = S.clocks.banks.map((b) => Math.max(0, b + bankDiff));
        S.undoLeft = S.undoLeft.map((u) => Math.max(0, Math.min(next.undoLimit, u + undoDiff)));
        S.untimed = next.untimed;
        S.timeoutAutoMove = next.timeoutAutoMove;
        toast("设置已保存，并已应用到本局");
      } else {
        toast(S.mode === "online" ? "已保存为本地默认配置（联机计时由服务器统一）" : "已保存为默认开局配置");
      }
      paint();
    },
  });
}
function closeSettings() { uiModal.closeById("settings", "close"); }

function stepHomeBack() {
  const lv = uiHomeLevelState();
  if (lv === "ai") { uiSetHomeLevel("start", { labels: homeLabels(), showSize: false }); return true; }
  if (lv === "start") { uiSetHomeLevel("root", { labels: homeLabels(), showSize: false }); return true; }
  return false;
}

confirmBtn.addEventListener("click", commit);
cancelBtn.addEventListener("click", clearPreview);
undoBtn.addEventListener("click", undo);
storeBtn.addEventListener("click", () => {
  if (S.gameOver || !S.started || S.paused || S.replayMode || S.locked[activeSeat()]) return;
  setPreview({ type: "store" }, "存点");
  commit();
});
undoYes.addEventListener("click", () => {
  if (S.mode === "online") {
    uiModal.closeById("undoPrompt", "answer");
    undoOverlay.hidden = true;
    S.undoOverlayOpen = false;
    const op = S.prompt === "rematch" ? "rematch" : S.prompt === "pause" ? "pause" : "undo";
    NET.client?.send({ t: op, op: "accept" });
    S.prompt = null;
    return;
  }
  finishUndo(true);
});
undoNo.addEventListener("click", () => {
  if (S.mode === "online") {
    uiModal.closeById("undoPrompt", "answer");
    undoOverlay.hidden = true;
    S.undoOverlayOpen = false;
    const op = S.prompt === "rematch" ? "rematch" : S.prompt === "pause" ? "pause" : "undo";
    NET.client?.send({ t: op, op: "decline" });
    S.prompt = null;
    return;
  }
  finishUndo(false);
});

el("menuStart").addEventListener("click", () => uiSetHomeLevel("start", { labels: homeLabels(), showSize: false }));
el("menuStartBack").addEventListener("click", () => uiSetHomeLevel("root", { labels: homeLabels(), showSize: false }));
el("homeLevelBack")?.addEventListener("click", () => { if (!stepHomeBack() && S.homeReturnAvailable) returnToGameFromHome(); });
el("menuLocal").addEventListener("click", () => startGame("local"));
el("menuAI").addEventListener("click", () => uiSetHomeLevel("ai", { labels: homeLabels(), showSize: false }));
el("aiBack").addEventListener("click", () => uiSetHomeLevel("start", { labels: homeLabels(), showSize: false }));
homeAI.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-level]");
  if (btn) startGame(btn.dataset.level);
});
el("menuNet").addEventListener("click", () => {
  if (window.__dantengHandoff?.("async", "net")) return;
  leaveHomeView();
  openNet();
});
el("netBack").addEventListener("click", () => { uiModal.closeById("net"); netOverlay.hidden = true; });
el("netCloseX")?.addEventListener("click", () => { if (!netRoom.hidden) stopNet(); uiModal.closeById("net"); netOverlay.hidden = true; });
el("netCreate").addEventListener("click", createRoom);
el("netJoinBtn").addEventListener("click", () => { netMain.hidden = true; netJoin.hidden = false; roomInput.focus(); });
el("joinGo").addEventListener("click", joinRoom);
el("roomInput").addEventListener("keydown", (e) => { if (e.key === "Enter") joinRoom(); });
el("joinBack").addEventListener("click", () => { netJoin.hidden = true; netMain.hidden = false; });
el("cancelRoom").addEventListener("click", () => { stopNet(); uiModal.closeById("net"); netOverlay.hidden = true; goHome(); });
el("copyRoom").addEventListener("click", copyRoomLink);
el("menuRules").addEventListener("click", () => openRules());
el("menuSlots").addEventListener("click", () => openLibrary("games"));
el("topLibBtn")?.addEventListener("click", () => openLibrary("games"));
el("slotsClose")?.addEventListener("click", () => { uiModal.closeById("slots"); slotsOverlay.hidden = true; });
el("slotsLibrary")?.addEventListener("click", () => { uiModal.closeById("slots"); slotsOverlay.hidden = true; openLibrary("games"); });
el("saveCancel").addEventListener("click", () => { uiModal.closeById("saveSlot"); saveOverlay.hidden = true; });
el("saveConfirm").addEventListener("click", confirmSave);
el("dropSave").addEventListener("click", openSaveDialog);
el("dropEnd").addEventListener("click", () => { closeDrop(); endOnlineGame({ winner: 1 - S.mySeat }); });
el("menuSettings").addEventListener("click", () => openSettings());
rulesBtn.addEventListener("click", () => openRules());
el("homeBtn").addEventListener("click", () => {
  if (S.replayMode) return;
  if (S.started) openGameMenu();
  else goHome();
});
document.getElementById("homeBackBtn")?.addEventListener("click", returnToGameFromHome);
toHomeBtn.addEventListener("click", () => { uiModal.closeAll("home"); goHome(); });
el("rfAgain")?.addEventListener("click", () => { uiModal.closeAll("again"); againBtn.click(); });
el("rfHome")?.addEventListener("click", () => { uiModal.closeAll("home"); goHome(); });
el("diceCancel")?.addEventListener("click", () => { uiModal.closeById("dice"); diceOverlay.hidden = true; goHome(); });

restartBtn.addEventListener("click", async () => {
  if (S.state && S.state.plies > 0 && S.started && !S.gameOver) {
    if (!await uiConfirm("当前对局还没结束，确定重新开始？", { title: "重新开始" })) return;
  }
  startGame(S.mode);
});

pauseBtn.addEventListener("click", () => {
  if (!S.started || S.gameOver || S.paused || S.replayMode) return;
  if (S.mode === "online") {
    NET.client?.send({ t: "pause", op: "request" });
    toast("已请求暂停，等待对方同意");
    return;
  }
  beginPause();
});

pauseResumeBtn.addEventListener("click", () => {
  if (S.mode === "online") {
    NET.client?.send({ t: "pause", op: "resume" });
    pauseDesc.textContent = "已请求继续，等待对方同意…";
    return;
  }
  endPause();
});

pauseSaveBtn.addEventListener("click", savePausedGame);

pauseExitBtn.addEventListener("click", async () => {
  if (!await uiConfirm("退出后本局将结束，确定退出？", { title: "退出对局", okText: "退出", danger: true })) return;
  if (S.mode === "online") {
    NET.client?.send({ t: "resign" });
    uiModal.closeAll("home");
    setTimeout(() => { stopNet(); goHome(); }, 300);
    return;
  }
  goHome();
});

pauseAcceptBtn.addEventListener("click", () => {
  NET.client?.send({ t: "pause", op: "resume-accept" });
  pauseAnswer.hidden = true;
});

pauseDeclineBtn.addEventListener("click", () => {
  NET.client?.send({ t: "pause", op: "resume-decline" });
  pauseAnswer.hidden = true;
  pauseMainActions.hidden = false;
  pauseDesc.textContent = "已拒绝对方继续，对局保持暂停。";
});

function disarmResign() {
  S.resignArmedAt = 0;
  resignBtn.classList.remove("armed");
  resignBtn.textContent = "认输";
}

resignBtn.addEventListener("click", () => {
  if (!S.started || S.gameOver || S.replayMode) return;
  if (!S.resignArmedAt || Date.now() - S.resignArmedAt > 3000) {
    S.resignArmedAt = Date.now();
    resignBtn.classList.add("armed");
    resignBtn.textContent = "再点确认认输";
    toast("3 秒内再点一次「确认认输」以结束本局", true);
    return;
  }
  disarmResign();
  S.endReason = "resign";
  if (S.mode === "online") {
    if (NET.client) NET.client.send({ t: "resign" });
    return;
  }
  const loser = S.aiSeat !== null ? 1 - S.aiSeat : activeSeat();
  endLocalGame(1 - loser);
});

againBtn.addEventListener("click", () => {
  uiModal.closeById("resultModal", "again");
  if (S.mode === "online") {
    if (!NET.client) return;
    NET.client.send({ t: "rematch", op: "request" });
    toast("已请求再来一局，等待对方同意");
    return;
  }
  uiModal.closeAll("again");
  leaveHomeView();
  S.started = true;
  newGame(true);
  S.started = true;
  ensureAILock();
  S.lastTs = performance.now();
});
boardEl.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  clearPreview();
});

window.addEventListener("keydown", (e) => {
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target?.isContentEditable;
  if (e.code === "Backquote" && !typing) {
    const d = document.getElementById("decoy");
    if (d) { e.preventDefault(); d.hidden = !d.hidden; }
    return;
  }
  if (!homeOverlay.hidden) {
    if (e.key === "Escape") {
      e.preventDefault();
      if (!stepHomeBack() && S.homeReturnAvailable) returnToGameFromHome();
    }
    return;
  }
  if (S.replayMode) {
    if (uiModal.anyOpen()) return;
    if (e.key === "Escape") { e.preventDefault(); exitReplay(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); stepReplay(-1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); stepReplay(1); }
    else if (e.key === " " || e.code === "Space") { e.preventDefault(); toggleReplayPlay(); }
    return;
  }
  if (uiModal.anyOpen()) return;
  if (e.key === "Escape" && !typing) { clearPreview(); return; }
  if (e.key === "Enter" && !typing && S.preview && S.preview.valid) commit();
});

// 计时循环：100ms 一跳，用真实时间差推进，避免定时器漂移
let clockTimer = null;
function startClockLoop() {
  if (clockTimer) return;
  S.lastTs = performance.now();
  clockTimer = setInterval(() => {
    const now = performance.now();
    const dt = (now - S.lastTs) / 1000;
    S.lastTs = now;
    if (!S.state || !S.clocks || !S.started || S.gameOver || S.paused || S.replayMode || overlaysOpen() || document.hidden) return;
    if (S.mode === "online" || S.untimed) return;
    if (S.locked[activeSeat()]) return;
    if (dt <= 0) return;
    const r = tickClock(S.clocks, activeSeat(), Math.min(dt, 0.5));
    paintClocks();
    if (r.timedOut) onTimeout();
  }, 100);
}
function stopClockLoop() {
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
}


/* ---------------------------------------------------------------- 联机（服务器） */

const RECONNECT_KEY = "danteng.reconnect.async";

const NET = {
  client: null,
  room: null,
  seat: null,
  token: null,
  reconnecting: false,
};

function wsEndpoint() {
  const q = new URLSearchParams(location.search).get("server");
  if (q) return q;
  if (!location.host) return "ws://127.0.0.1:6657/ws";
  return (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws";
}

function loadReconnect() {
  try { return JSON.parse(sessionStorage.getItem(RECONNECT_KEY) || "null"); } catch { return null; }
}
function saveReconnect(v) {
  try { sessionStorage.setItem(RECONNECT_KEY, JSON.stringify(v)); } catch { /* ignore */ }
}
function clearReconnect() {
  try { sessionStorage.removeItem(RECONNECT_KEY); } catch { /* ignore */ }
}

function setNetStatus(text) { netStatusEl.textContent = text; }

async function ensureSocket() {
  if (NET.client && NET.client.isOpen) return NET.client;
  const saved = loadReconnect();
  const client = new WsClient({
    url: wsEndpoint(),
    onMessage: handleServerMessage,
    onOpen: () => {
      client.send({
        t: "hello",
        version: PROTOCOL_VERSION,
        rules: RULES_VERSION,
        ...(saved ? { room: saved.room, token: saved.token } : {}),
      });
    },
    onClose: () => {
      if (!NET.room || NET.reconnecting) return;
      NET.reconnecting = true;
      setNetStatus("连接断开，正在重连…");
      setTimeout(async () => {
        NET.reconnecting = false;
        try { await ensureSocket(); } catch { setNetStatus("重连失败，请重新创建房间"); }
      }, 1200);
    },
  });
  NET.client = client;
  await client.connect();
  return client;
}

function openNet() {
  netMain.hidden = false;
  netJoin.hidden = true;
  netRoom.hidden = true;
  roomInput.value = "";
  uiModal.open(netOverlay, { id: "net", closable: true });
}

function stopNet() {
  if (NET.client) { try { NET.client.close(); } catch { /* ignore */ } }
  NET.client = null;
  NET.room = null;
  NET.seat = null;
  NET.token = null;
  NET.reconnecting = false;
  clearReconnect();
  S.mySeat = null;
  if (S.mode === "online") S.mode = "local";
}

async function createRoom() {
  netMain.hidden = true;
  netJoin.hidden = true;
  netRoom.hidden = false;
  roomCodeEl.textContent = "------";
  setNetStatus("正在连接服务器…");
  try {
    const c = await ensureSocket();
    c.send({ t: "create", mode: "async", cols: 10, rows: 12 });
  } catch (e) {
    setNetStatus("连不上服务器：" + e.message);
    toast("连不上服务器", true);
  }
}

async function joinRoom() {
  const code = String(roomInput.value || "").trim().toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 6);
  if (code.length !== 6) { toast("房间码是 6 位", true); return; }
  netMain.hidden = true;
  netJoin.hidden = true;
  netRoom.hidden = false;
  roomCodeEl.textContent = code;
  setNetStatus("正在连接服务器…");
  try {
    const c = await ensureSocket();
    c.send({ t: "join", room: code });
  } catch (e) {
    setNetStatus("连不上服务器：" + e.message);
    toast("连不上服务器", true);
  }
}

function handleServerMessage(msg) {
  switch (msg.t) {
    case "welcome": {
      if (!msg.room) { setNetStatus("已连接服务器"); return; }
      NET.room = msg.room;
      NET.seat = msg.seat;
      NET.token = msg.token;
      saveReconnect({ room: msg.room, token: msg.token });
      roomCodeEl.textContent = msg.room;
      netMain.hidden = true;
      netJoin.hidden = true;
      netRoom.hidden = false;
      setNetStatus(msg.resumed ? "已恢复对局" : "等待对手加入…");
      return;
    }
    case "room": {
      if (msg.phase === "closed") {
        toast("房主已离开，房间关闭", true);
        netOverlay.hidden = true;
        stopNet();
        goHome();
        return;
      }
      if (msg.phase === "waiting") setNetStatus("等待对手加入…");
      if (msg.phase === "ready") setNetStatus("对手已就位，准备掷骰");
      if (msg.phase === "paused") toast("对方掉线，等待重连（90 秒）", true);
      return;
    }
    case "dice":
      showServerDice(msg);
      return;
    case "state":
      if (S.started && S.mode === "online") {
        S.state = msg.state;
        S.locked = [null, null];
        S.preview = null;
        if (msg.clocks) {
          clockRestore(S.clocks, {
            banks: msg.clocks.banks,
            moveLeft: msg.clocks.moveLeft,
            inBank: msg.clocks.inBank,
          });
        }
        S.lastTs = performance.now();
        paint();
        return;
      }
      startOnlineGame(msg);
      return;
    case "round":
      applyRound(msg);
      return;
    case "submitted":
      setNetStatus(msg.seat === NET.seat ? "已提交，等待对方一起结算" : "对方已选定");
      if (msg.seat === NET.seat) paint();
      return;
    case "clock":
      if (S.clocks) {
        clockRestore(S.clocks, { banks: msg.banks, moveLeft: msg.moveLeft, inBank: msg.inBank });
        if (Array.isArray(msg.think)) S.think = msg.think.slice();
        paintClocks();
      }
      return;
    case "pause": {
      if (msg.op === "request") {
        S.prompt = "pause";
        document.getElementById("undoTitle").textContent = "对方请求暂停";
        undoDesc.textContent = "对方请求暂停，是否同意？";
        uiModal.open(undoOverlay, { id: "undoPrompt", closable: false });
      } else if (msg.op === "paused") {
        uiModal.closeById("undoPrompt", "paused");
        beginPause();
      } else if (msg.op === "declined") {
        toast("对方拒绝了暂停", true);
      } else if (msg.op === "resume-request") {
        if (msg.seat === NET.seat) {
          pauseDesc.textContent = "已请求继续，等待对方同意…";
        } else {
          pauseAnswer.hidden = false;
          pauseMainActions.hidden = true;
          pauseDesc.textContent = "对方请求继续对局，是否同意？";
        }
      } else if (msg.op === "resumed") {
        endPause();
        toast("对局继续");
      } else if (msg.op === "resume-declined") {
        pauseDesc.textContent = "对方拒绝了继续，对局保持暂停。";
        pauseMainActions.hidden = false;
      }
      return;
    }
    case "undo": {
      if (msg.op === "request") {
        S.prompt = "undo";
        document.getElementById("undoTitle").textContent = "对方请求悔棋";
        undoDesc.textContent = "对方请求悔棋，是否同意？";
        uiModal.open(undoOverlay, { id: "undoPrompt", closable: false });
      } else if (msg.op === "done") {
        toast("悔棋完成");
      } else if (msg.op === "declined") {
        toast("对方拒绝了悔棋", true);
      } else if (msg.op === "expired") {
        toast("悔棋请求已超时", true);
      }
      return;
    }
    case "rematch": {
      if (msg.op === "request") {
        S.prompt = "rematch";
        document.getElementById("undoTitle").textContent = "对方请求再来一局";
        undoDesc.textContent = "对方请求再来一局，是否同意？";
        uiModal.open(undoOverlay, { id: "undoPrompt", closable: false });
      } else if (msg.op === "accepted") {
        toast("对方同意再来一局");
      } else if (msg.op === "declined") {
        toast("对方拒绝了再来一局", true);
      }
      return;
    }
    case "result":
      endOnlineGame(msg);
      return;
    case "error":
      toast("服务器：" + msg.code + (msg.message ? " " + msg.message : ""), true);
      // 提交失败时把锁定解开，允许重选
      if (msg.code === "illegal-action" || msg.code === "already-submitted") {
        S.locked = [null, null];
        paint();
      }
      return;
    default:
      return;
  }
}

function showServerDice(msg) {
  diceOverlay.hidden = false;
  homeOverlay.hidden = true;
  if (Array.isArray(msg.pts)) {
    const iAmZero = NET.seat === 0;
    diceNameEls[0].textContent = iAmZero ? "你" : "对方";
    diceNameEls[1].textContent = iAmZero ? "对方" : "你";
    diceEls[0].textContent = String(msg.pts[0]);
    diceEls[1].textContent = String(msg.pts[1]);
    diceEls[msg.chooser].classList.add("win");
    diceEls[1 - msg.chooser].classList.remove("win");
  }
  if (msg.stage === "priority") {
    const mine = msg.chooser === NET.seat;
    diceSub.textContent = mine ? "点数大，你先选" : "对方正在选择…";
    renderChoices(mine
      ? [
        { label: "我要先手", primary: true, priority: "first", onClick: () => NET.client.send({ t: "choice", priority: "first" }) },
        { label: "我要选边", priority: "side", onClick: () => NET.client.send({ t: "choice", priority: "side", side: 0 }) },
      ]
      : []);
    return;
  }
  if (msg.stage === "side") {
    const mine = msg.picker === NET.seat;
    diceSub.textContent = mine ? "请选择你执哪一边" : "对方正在选择执边…";
    renderChoices(mine
      ? [
        { label: "执左（A-12）", primary: true, side: 0, onClick: () => NET.client.send({ t: "choice", side: 0 }) },
        { label: "执右（J-12）", side: 1, onClick: () => NET.client.send({ t: "choice", side: 1 }) },
      ]
      : []);
  }
}

function startOnlineGame(snap) {
  S.mode = "online";
  S.untimed = false;
  S.started = true;
  S.gameOver = false;
  S.paused = false;
  S.aiSeat = null;
  S.state = snap.state;
  S.boardCols = snap.state.cols; S.boardRows = snap.state.rows;
  buildBoard();
  S.clocks = createClock({ perMove: snap.clocks.perMove, bank: snap.clocks.bank });
  clockRestore(S.clocks, { banks: snap.clocks.banks, moveLeft: snap.clocks.moveLeft, inBank: snap.clocks.inBank });
  S.mySeat = snap.sides[NET.seat];
  S.think = Array.isArray(snap.clocks?.think) ? snap.clocks.think.slice() : null;
  S.locked = [null, null];
  S.inputSeat = S.mySeat;
  S.history = [{ state: S.state, clocks: clockSnapshot(S.clocks) }];
  S.preview = null;
  S.lastTs = performance.now();
  startClockLoop();
  uiModal.closeAll("onlineStart");
  diceOverlay.hidden = true;
  netOverlay.hidden = true;
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  boardWrap.hidden = false;
  paint();
  const mine = snap.sides?.[NET.seat];
  toast(mine === 0 ? "你执左，和对方同时行动" : mine === 1 ? "你执右，和对方同时行动" : "对局开始，双方同时行动");
}

function applyRound(msg) {
  if (!S.state) return;
  const prev = S.state.players.map((p) => ({ c: p.c, r: p.r }));
  cancelMotion();
  S.state = msg.state;
  S.locked = [null, null];
  S.preview = null;
  S.inputSeat = S.mySeat;
  S.history.push({ state: S.state, clocks: clockSnapshot(S.clocks), actions: msg.actions });
  S.lastTs = performance.now();
  if (msg.reason === "timeout") toast("超时，系统已代走");
  const exited = msg.events?.some((e) => e.type === "exit" && e.ok);
  if (S.state.winner !== null) S.gameOver = true;
  if (msg.events) settleRound(prev, msg.events, msg.actions, S.state);
  else paint();
  if (S.state.winner !== null) setTimeout(showResult, exited ? 640 : 420);
}

function endOnlineGame(msg) {
  S.state = { ...S.state, winner: msg.winner };
  S.gameOver = true;
  paint();
  setTimeout(showResult, 200);
}

/* ---------- 暂停 ---------- */

function beginPause() {
  S.paused = true;
  S.preview = null;
  boardWrap.hidden = true;
  pauseMainActions.hidden = false;
  pauseAnswer.hidden = true;
  pauseDesc.textContent = S.mode === "online" ? "双方已暂停，棋盘暂时封存。" : "计时已冻结，棋盘已暂时隐藏。";
  uiModal.open(pauseOverlay, { id: "pause", closable: false });
  paint();
}

function endPause() {
  uiModal.closeById("pause", "resume");
  pauseOverlay.hidden = true;
  S.paused = false;
  boardWrap.hidden = false;
  pauseAnswer.hidden = true;
  pauseMainActions.hidden = false;
  S.lastTs = performance.now();
  paint();
  ensureAILock();
}

function savePausedGame() {
  if (!S.state) return;
  const res = saveSlot({ ...buildSlot(), name: defaultSlotName() });
  if (!res.ok) { toast("存档位已满，请先删一个", true); return; }
  toast("已暂存，可从「对局记录」继续");
}

async function copyRoomLink() {
  const code = NET.room || roomCodeEl.textContent || "";
  if (!code || code === "------" || code.length !== 6) { toast("还没有可分享的房间码", true); return; }
  const link = `${location.origin}${location.pathname}?play=async&room=${code}`;
  try {
    if (!navigator.clipboard) throw new Error("no-clipboard");
    await navigator.clipboard.writeText(link);
    toast("邀请链接已复制，发给好友即可加入");
  } catch {
    await uiPrompt("自动复制失败，请手动复制这条链接", link, { title: "邀请链接" });
  }
}

let dropTimer = null;


let reconnectSeq = 0;

async function tryReconnect() {
  const net = S.net;
  if (!net || S.gameOver) return;
  const mySeq = ++reconnectSeq;

  openDrop("正在重连…");
  dropEnd.hidden = true;
  dropSave.hidden = true;

  const deadline = Date.now() + 90000;

  while (Date.now() < deadline && S.net === net && mySeq === reconnectSeq) {
    try {
      let tr = null;
      if (net.role === "host" && net.hostTransport?.waitForReconnect) {
        tr = await net.hostTransport.waitForReconnect(Math.min(15000, deadline - Date.now()));
      } else if (net.role === "guest") {
        tr = await reconnectPeerRoom(net.code, { timeoutMs: 8000 });
      }
      if (tr && mySeq === reconnectSeq) {
        net.session.reattach(tr);
        return;
      }
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  if (mySeq === reconnectSeq && S.net === net) {
    openDrop("重连失败");
    dropEnd.hidden = false;
    dropSave.hidden = false;
  }
}

function onResumed() {
  if (S.net?.role === "guest" && lastSnapshot) {
    applySnapshot(lastSnapshot);
  }
  lastSnapshot = null;
  closeDrop();
  S.lastTs = performance.now();
  S.turnStartedAt = performance.now();
  toast("已重连，对局继续");
}

let lastSnapshot = null;

function applySnapshot(snap) {
  try {
    S.firstSeat = snap.firstSeat;
    S.state = createState(snap.firstSeat);
    S.clocks = createClock({ perMove: S.settings.perMove, bank: S.settings.bank });
    clockRestore(S.clocks, snap.clocks);
    S.history = [{ state: S.state, clocks: clockSnapshot(S.clocks) }];
    for (const actions of snap.actions ?? []) {
      const res = resolveRound(S.state, actions);
      if (!res.ok) break;
      S.state = res.state;
      S.history.push({ state: S.state, clocks: clockSnapshot(S.clocks), actions });
    }
    S.undoLeft = snap.undoLeft ?? S.undoLeft;
    S.mySeat = S.net.session.mySeat;
    S.mode = "online";
    S.started = true;
    paint();
  } catch (e) {
    toast("恢复局面失败：" + e.message, true);
  }
}

function openDrop(title) {
  const h = dropOverlay.querySelector("h2");
  if (h && title) h.textContent = title;
  let left = 90;
  dropCount.textContent = String(left);
  clearInterval(dropTimer);
  dropTimer = setInterval(() => {
    left -= 1;
    dropCount.textContent = String(Math.max(0, left));
    if (left <= 0) clearInterval(dropTimer);
  }, 1000);
  uiModal.open(dropOverlay, { id: "drop", closable: false });
}

function closeDrop() {
  clearInterval(dropTimer);
  uiModal.closeById("drop", "closeDrop");
  dropOverlay.hidden = true;
}

function openSaveDialog() {
  closeDrop();
  saveName.value = defaultSlotName();
  uiModal.open(saveOverlay, { id: "saveSlot", closable: true });
}

function buildSlot() {
  const actions = S.history.slice(1).map((h) => h.actions).filter(Boolean);
  return {
    name: saveName.value.trim() || defaultSlotName(),
    roomCode: S.net?.code ?? "",
    plies: S.state.plies,
    stateHash: stateHashOf(S.state),
    config: { perMove: S.settings.perMove, bank: S.settings.bank },
    state: S.state,
    actions,
    clocks: { banks: S.clocks.banks.slice(), moveLeft: S.clocks.moveLeft },
  };
}

function stateHashOf(state) {
  let h = 0x811c9dc5;
  const mix = (n) => { h ^= n & 0xff; h = Math.imul(h, 0x01000193); };
  for (const p of state.players) { mix(p.c); mix(p.r); }
  for (const v of state.vWall) mix(v);
  for (const v of state.hWall) mix(v);
  for (const v of state.topWall) mix(v);
  mix(state.bank[0]); mix(state.bank[1]); mix(state.wallsPlaced);
  return (h >>> 0).toString(16).padStart(8, "0");
}

function confirmSave() {
  const res = saveSlot(buildSlot());
  uiModal.closeById("saveSlot", "saved");
  saveOverlay.hidden = true;
  if (!res.ok) {
    toast(`存档位已满（${MAX_SLOTS} 个），请先删除一个存档`, true);
    openLibrary("slots");
    return;
  }
  toast("已暂存续弈，可在「棋谱与存档」继续");
  goHome();
}

function exportSlot(slot) {
  const blob = new Blob([JSON.stringify(slot, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = slotFileName(slot);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast("已导出 JSON");
}

function openSlots() {
  openLibrary("slots");
}


/* ---------------------------------------------------------------- 启动 */

S.state = null;
S.clocks = createClock({ perMove: S.settings.perMove, bank: S.settings.bank });

// 调试：?demo=1 中盘；?demo=same 同格；?demo=win / ?demo=draw 看结算
const demo = new URLSearchParams(location.search).get("demo");
if (demo) {
  buildBoard();
  newGame();
  S.started = true;
  homeOverlay.hidden = true;
  document.body.classList.remove('inHome'); document.body.classList.add('inGame');
  const st = createState(0);
  st.hWall[0 * (ROWS - 1) + 9] = 1;
  st.hWall[3 * (ROWS - 1) + 6] = 1;
  st.vWall[4 * ROWS + 4] = 1;
  st.vWall[7 * ROWS + 8] = 1;
  st.topWall[9] = 1;
  st.players[0] = { c: 3, r: 5 };
  st.players[1] = { c: 6, r: 4 };
  st.plies = 24;
  st.wallsPlaced = 5;
  st.wallsUsed = [3, 2];
  S.state = st;

  if (demo === "win") {
    st.players[0] = { c: 0, r: 0 };
    st.players[1] = { c: 9, r: 4 };
    S.preview = { action: { type: "move", dir: "up" }, valid: true, label: "越线" };
    commit();
  } else if (demo === "draw") {
    st.players[0] = { c: 0, r: 0 };
    st.players[1] = { c: 8, r: 0 };
    S.preview = { action: { type: "move", dir: "up" }, valid: true, label: "越线" };
    commit();
  } else if (demo === "same") {
    st.players[0] = { c: 4, r: 6 };
    st.players[1] = { c: 4, r: 6 };
    paint();
  } else if (demo === "exit") {
    st.players[0] = { c: 4, r: 0 };
    st.players[1] = { c: 7, r: 5 };
    st.turn = 0;
    paint();
  } else if (demo === "ghost") {
    st.players[0] = { c: 4, r: 5 };
    st.players[1] = { c: 7, r: 8 };
    st.turn = 0;
    paint();
    S.preview = { action: { type: "move", dir: "up" }, valid: true, label: "移动" };
    paint();
  } else if (demo === "ghost1") {
    st.players[0] = { c: 4, r: 5 };
    st.players[1] = { c: 7, r: 8 };
    st.turn = 1;
    paint();
    S.preview = { action: { type: "move", dir: "up" }, valid: true, label: "移动" };
    paint();
  } else if (demo === "undo") {
    S.preview = { action: { type: "move", dir: "up" }, valid: true, label: "移动" };
    commit();
    undo();
  } else {
    S.preview = {
      action: { type: "wall", kind: "h", c: 5, r: 6 },
      valid: validateAction(st, { type: "wall", kind: "h", c: 5, r: 6 }).ok,
      label: "封墙 F-7-8",
    };
    paint();
  }
}

/* ---------------------------------------------------------------- 棋谱与存档 hooks（异步） */

function readLocalArray(key) {
  try { const a = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; }
}
function writeLocalArray(key, arr) {
  try { localStorage.setItem(key, JSON.stringify(arr)); } catch { toast("本地存储空间不足", true); }
}
function jsonState(st) {
  return {
    cols: st.cols, rows: st.rows,
    vWall: Array.from(st.vWall), hWall: Array.from(st.hWall), topWall: Array.from(st.topWall),
    players: st.players.map((p) => ({ c: p.c, r: p.r })), bank: st.bank.slice(),
    wallLimit: st.wallLimit.map((x) => (Number.isFinite(x) ? x : "unlimited")),
    wallsUsed: st.wallsUsed.slice(), plies: st.plies, wallsPlaced: st.wallsPlaced, winner: st.winner,
  };
}
function asyncStateFromJson(obj) {
  const st = createState(0, { cols: Number(obj.cols) || COLS, rows: Number(obj.rows) || ROWS });
  st.vWall = Uint8Array.from(obj.vWall || []);
  st.hWall = Uint8Array.from(obj.hWall || []);
  st.topWall = Uint8Array.from(obj.topWall || []);
  st.players = (obj.players || [{ c: 0, r: ROWS - 1 }, { c: COLS - 1, r: ROWS - 1 }]).map((p) => ({ c: p.c, r: p.r }));
  st.bank = Array.isArray(obj.bank) ? obj.bank.slice() : [0, 0];
  st.wallLimit = Array.isArray(obj.wallLimit) ? obj.wallLimit.map((x) => (x === "unlimited" || x === null ? Infinity : x)) : [Infinity, Infinity];
  st.wallsUsed = Array.isArray(obj.wallsUsed) ? obj.wallsUsed.slice() : [0, 0];
  st.plies = obj.plies || 0;
  st.wallsPlaced = obj.wallsPlaced || 0;
  st.winner = obj.winner ?? null;
  return st;
}

function resumeSlotAsync(slot) {
  if (!slot || !slot.state) { toast("存档数据不完整", true); return; }
  S.mode = "local";
  S.aiSeat = null;
  S.state = asyncStateFromJson(slot.state);
  const cfg = slot.config || {};
  S.clocks = createClock({ perMove: cfg.perMove ?? S.settings.perMove, bank: cfg.bank ?? S.settings.bank });
  if (slot.clocks?.banks) S.clocks.banks = slot.clocks.banks.slice();
  if (slot.clocks?.moveLeft != null) S.clocks.moveLeft = slot.clocks.moveLeft;
  S.history = [{ state: S.state, clocks: clockSnapshot(S.clocks) }];
  S.locked = [null, null];
  S.inputSeat = 0;
  S.undoLeft = [S.settings.undoLimit, S.settings.undoLimit];
  S.preview = null;
  S.gameOver = false;
  S.paused = false;
  S.started = true;
  uiModal.closeAll("resume");
  leaveHomeView();
  S.started = true;
  S.paused = false;
  buildBoard();
  paint();
  startClockLoop();
  ensureAILock();
  toast("已从存档继续");
}

function loadPositionAsync(p) {
  try {
    S.state = asyncStateFromJson(p.state);
  } catch { toast("局面数据无效", true); return; }
  S.mode = "local";
  S.aiSeat = null;
  S.clocks = createClock({ perMove: S.settings.perMove, bank: S.settings.bank });
  S.history = [{ state: S.state, clocks: clockSnapshot(S.clocks) }];
  S.locked = [null, null];
  S.inputSeat = 0;
  S.undoLeft = [S.settings.undoLimit, S.settings.undoLimit];
  S.preview = null;
  S.gameOver = false;
  S.paused = false;
  S.started = true;
  uiModal.closeAll("position");
  leaveHomeView();
  S.started = true;
  S.paused = false;
  buildBoard();
  paint();
  startClockLoop();
  ensureAILock();
  toast("已载入局面");
}

function downloadJson(name, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function importAsyncJson(file) {
  file.text().then((text) => {
    let obj;
    try { obj = JSON.parse(text); } catch { toast("不是合法 JSON", true); return; }
    if (obj && obj.kind === "position" && obj.state) {
      const arr = readLocalArray("danteng.gamelib.positions.v2");
      if (!obj.positionId) obj.positionId = "p" + Date.now().toString(36);
      arr.unshift(obj);
      writeLocalArray("danteng.gamelib.positions.v2", arr);
      toast("局面已导入");
      openLibrary("positions");
      return;
    }
    if (obj && Array.isArray(obj.state?.players)) {
      loadPositionAsync(obj);
      return;
    }
    toast("暂只支持导入异步局面 JSON（回合制棋谱请切到回合制导入）", true);
  });
}

const asyncLibraryHooks = {
  loadGames: () => readLocalArray("danteng.gamelib.games.v2"),
  loadSlots: () => loadSlots(),
  loadPositions: () => readLocalArray("danteng.gamelib.positions.v2"),
  onReplayGame: () => toast("已完对局列表为回合制棋谱；同时行动请从对局菜单进入本局复盘", true),
  onLoadPosition: (p) => loadPositionAsync(p),
  onLoadSlot: (slot) => resumeSlotAsync(slot),
  onExport: (rec) => downloadJson(`danteng-position-${Date.now()}.json`, rec),
  onExportSlot: (slot) => exportSlot(slot),
  onSaveCurrentGame: () => {
    if (S.state?.winner === null) { toast("请使用「保存当前局面」暂存局面，或对局结束后自动结算", true); return; }
    loadPositionAsync; // no-op
  },
  onSavePosition: async () => {
    if (!S.state) return;
    const name = await uiPrompt("给这个局面起个名字", `同时行动局面 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`);
    if (name === null) return;
    const arr = readLocalArray("danteng.gamelib.positions.v2");
    arr.unshift({
      schemaVersion: 2, kind: "position", positionId: "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      createdAt: new Date().toISOString(), name, mode: S.mode, state: jsonState(S.state),
    });
    writeLocalArray("danteng.gamelib.positions.v2", arr.slice(0, 200));
    toast("局面已保存");
  },
  onContributeGame: async () => { toast("请在回合制模式贡献对局棋谱到研究库", true); },
  onContributePosition: async (p) => {
    if (location.protocol === "file:") { toast("离线单文件不支持上传，请先导出", true); return; }
    if (!await uiConfirm("自愿贡献这个局面到服务器研究库？", { title: "贡献局面" })) return;
    try {
      const res = await fetch("/api/v1/positions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p) });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.error || res.status);
      toast(j.duplicate ? "该局已在研究库中" : "已贡献到研究库");
    } catch (e) { toast("上传失败：" + e.message, true); }
  },
  onDeletePosition: (id) => { writeLocalArray("danteng.gamelib.positions.v2", readLocalArray("danteng.gamelib.positions.v2").filter((x) => x.positionId !== id)); },
  onDeleteSlot: (id) => deleteSlot(id),
  onImport: () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", () => {
      const f = input.files && input.files[0];
      if (f) importAsyncJson(f);
    }, { once: true });
    input.click();
  },
};

function openLibrary(tab = "games") {
  uiOpenLibrary({ tab, hooks: asyncLibraryHooks });
}
window.__openLibrary = openLibrary;

/* ---------------------------------------------------------------- 基于历史快照的只读复盘 */

function ensureReplayBar() {
  const dock = document.getElementById("replayDock");
  let bar = document.getElementById("replayBar");
  if (bar) return bar;
  bar = uiDom("div", { class: "replayBar", id: "replayBar" });
  bar.hidden = true;
  bar.append(
    uiDom("span", { class: "rpBadge", text: "复盘" }),
    uiDom("div", { class: "rpGroup" },
      uiBtn("首步", "ghost sm rpStepBtn", () => { if (S.replay) { S.replay.idx = 0; renderReplay(); } }, { dataset: { rp: "first" } }),
      uiBtn("上一步", "ghost sm rpStepBtn", () => stepReplay(-1), { dataset: { rp: "prev" } }),
      uiBtn("播放", "ghost sm rpStepBtn", () => toggleReplayPlay(), { dataset: { rp: "play" }, id: "rpPlayBtn" }),
      uiBtn("下一步", "ghost sm rpStepBtn", () => stepReplay(1), { dataset: { rp: "next" } }),
      uiBtn("末步", "ghost sm rpStepBtn", () => { if (S.replay) { S.replay.idx = S.replay.states.length - 1; renderReplay(); } }, { dataset: { rp: "last" } }),
    ),
    uiDom("span", { class: "rpInfo", id: "replayInfo", text: "0 / 0" }),
    uiDom("div", { class: "rpGroup" },
      uiBtn("设置", "ghost sm", () => openSettings(false, true), { dataset: { rp: "settings" } }),
      uiBtn("规则", "ghost sm", () => openRules(true), { dataset: { rp: "rules" } }),
      uiBtn("棋谱库", "ghost sm", () => openLibrary("games"), { dataset: { rp: "library" } }),
      uiBtn("退出复盘", "primary sm", () => exitReplay(), { dataset: { rp: "close" } }),
    ),
  );
  dock.appendChild(bar);
  return bar;
}

function enterHistoryReplay(source = "gameMenu") {
  if (S.replay) return;
  if (S.mode === "online" && S.started && !S.gameOver) { toast("联机对局进行中暂不支持复盘", true); return; }
  const states = S.history.map((h) => asyncStateFromJson(jsonState(h.state)));
  if (!states.length) { toast("当前还没有可复盘的回合", true); return; }
  uiModal.closeAll("replay");
  uiToastClear();
  ensureReplayBar();
  S.replay = { states, idx: 0, source, timer: null, savedPaused: S.paused };
  S.replayMode = true;
  S.paused = true;
  S.preview = null;
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  boardWrap.hidden = false;
  document.body.classList.add("replaying");
  document.getElementById("replayDock").hidden = false;
  document.getElementById("replayBar").hidden = false;
  buildBoard();
  renderReplay();
}

function renderReplay() {
  if (!S.replay) return;
  document.getElementById("rpPlayBtn").textContent = S.replay.timer ? "暂停" : "播放";
  paint();
  const info = document.getElementById("replayInfo");
  if (info) info.textContent = `第 ${S.replay.idx} / ${S.replay.states.length - 1} 回合`;
  metaEl.textContent = `复盘 · 第 ${S.replay.idx} / ${S.replay.states.length - 1} 回合`;
  statusEl.textContent = `正在查看第 ${S.replay.idx} 回合后的局面`;
}

function stepReplay(delta) {
  if (!S.replay) return;
  S.replay.idx = Math.max(0, Math.min(S.replay.states.length - 1, S.replay.idx + delta));
  renderReplay();
}

function toggleReplayPlay() {
  if (!S.replay) return;
  if (S.replay.timer) {
    clearInterval(S.replay.timer);
    S.replay.timer = null;
    renderReplay();
    return;
  }
  if (S.replay.idx >= S.replay.states.length - 1) S.replay.idx = 0;
  renderReplay();
  S.replay.timer = setInterval(() => {
    if (!S.replay) return;
    if (S.replay.idx >= S.replay.states.length - 1) {
      clearInterval(S.replay.timer);
      S.replay.timer = null;
      renderReplay();
      return;
    }
    S.replay.idx++;
    renderReplay();
  }, 700);
}

function exitReplay() {
  const rp = S.replay;
  if (!rp) return;
  if (rp.timer) clearInterval(rp.timer);
  S.replay = null;
  S.replayMode = false;
  S.paused = rp.savedPaused;
  document.body.classList.remove("replaying");
  const bar = document.getElementById("replayBar");
  if (bar) bar.hidden = true;
  const dock = document.getElementById("replayDock");
  if (dock) dock.hidden = true;
  if (S.state && S.started) { buildBoard(); paint(); }
  else { clearBoardDom(); paint(); }
  if (rp.source === "result" && S.gameOver) showResult();
  else if (rp.source === "gameMenu" && S.started && !S.gameOver) openGameMenu();
  else if (rp.source === "library") openLibrary("games");
  else if (!S.paused && !S.gameOver) ensureAILock();
}

uiModal.init();
uiBindDialogs();

window.__gl = {
  openReplay: (rec) => {
    if (rec && Array.isArray(rec.states)) { enterHistoryReplay("library"); return; }
    if (S.history.length) enterHistoryReplay("gameMenu");
    else toast("当前没有可复盘的记录", true);
  },
  loadPosition: (p) => loadPositionAsync(p),
  openLibrary,
};
window.__danteng = S;
Object.defineProperty(S, 'clockLoopRunning', { get: () => clockTimer !== null, configurable: true });
window.__ui = { cellEls, slotEls, pieceEls, showResult };

document.getElementById("touchModes")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-touch]");
  if (!b) return;
  const mode = b.dataset.touch;
  boardWrap.dataset.touchMode = mode;
  document.querySelectorAll("#touchModes [data-touch]").forEach((btn) => {
    const on = btn.dataset.touch === mode;
    btn.classList.toggle("primary", on);
    btn.classList.toggle("ghost", !on);
    btn.setAttribute("aria-pressed", String(on));
  });
});
boardWrap.dataset.touchMode = "move";

if (typeof ResizeObserver !== "undefined") {
  const stageEl = document.getElementById("stage");
  if (stageEl) {
    let rafId = 0;
    new ResizeObserver(() => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => { rafId = 0; uiFitBoard(viewState); });
    }).observe(stageEl);
  }
}
window.addEventListener("resize", () => { if (boardBuilt) uiFitBoard(viewState); });
uiSetHomeLevel("root", { labels: homeLabels(), showSize: false });
uiFitBoard(viewState);

if (demo) {
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  homeOverlay.hidden = true;
  uiSetHomeLevel("root", { labels: homeLabels(), showSize: false });
  paint();
}
if (demo === "rules") openRules();
if (demo === "settings") openSettings();

const inviteCodeAsync = (() => {
  const raw = (new URLSearchParams(location.search).get("room") || "").toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 6);
  return raw.length === 6 ? raw : null;
})();
if (inviteCodeAsync && !demo) {
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.remove("inGame");
  openNet();
  netMain.hidden = true; netJoin.hidden = false; netRoom.hidden = true;
  roomInput.value = inviteCodeAsync;
  toast("已填入邀请房间码，点击「加入房间」即可");
}

const pendingStartAsync = (() => { try { return sessionStorage.getItem("danteng.autostart"); } catch { return null; } })();
if (pendingStartAsync && !demo) {
  try { sessionStorage.removeItem("danteng.autostart"); } catch { /* ignore */ }
  if (pendingStartAsync === "net") {
    leaveHomeView();
    openNet();
  } else {
    startGame(pendingStartAsync);
  }
}
