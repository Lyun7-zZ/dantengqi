/**
 * M2：棋盘与本地同屏对局界面。
 * 只负责渲染与输入，规则全部来自 src/ 下的内核。
 */

import {
  createState, applyAction, validateAction,
  legalDirs, stepTarget, distanceOf, autoMove, normalizeState,
} from "./src/rules.js";
import { COL_NAMES, wallName, vIndex, hIndex } from "./src/board.js";
import {
  createClock, tickClock, resetTurn, displayTime,
  clockSnapshot, clockRestore,
} from "./src/clock.js";
import { GAME_CONFIG } from "./src/config.js";
import { AI } from "./src/ai.js";
import { WsClient, PROTOCOL_VERSION, RULES_VERSION } from "./src/net/ws-client.js";
import {
  loadSlots, saveSlot, deleteSlot, defaultSlotName, slotFileName, MAX_SLOTS,
} from "./src/storage.js";
import {
  createGameRecord, recordAction, finalizeGame, saveGame, loadGames, deleteGame,
  createPositionRecord, savePosition, loadPositions, deletePosition,
  replayGame, parseImport, stateToJson, fileName, defaultName,
} from "./src/game-library.js";
import { installUIExtensions, playSound } from "./src/ui-ext.js";
import { uiModal } from "./src/ui/modal.js";
import { uiReportAiResult, uiSwitchHomeView } from "./src/ui/account.js";
import { uiToast, uiToastClear } from "./src/ui/toast.js";
import { uiDom, uiBtn, uiClear, uiModeName, uiReasonLabel } from "./src/ui/dom.js";
import {
  uiConfirm, uiPrompt, uiOpenSettings, uiOpenRules, uiOpenLibrary,
  uiOpenGameMenu, uiCloseGameMenu, uiSetHomeLevel, uiHomeLevelState, uiFitBoard, uiBindDialogs,
} from "./src/ui/components.js";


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
const restartBtn = el("restart");
const overlay = el("overlay");
const homeOverlay = el("homeOverlay");
const homeTop = el("homeTop");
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
const startOpts = el("startOpts");
const optUntimed = el("optUntimed");
const optTimeoutAuto = el("optTimeoutAuto");
const optAutoRow = el("optAutoRow");
const undoOverlay = el("undoOverlay");
const undoDesc = el("undoDesc");
const undoYes = el("undoYes");
const undoNo = el("undoNo");
const panelIcon = el("panelIcon");
const panelTitle = el("panelTitle");
const panelDesc = el("panelDesc");
const againBtn = el("again");
const toastEl = el("toast");
const decoyEl = el("decoy");

const clockEls = [el("clock0"), el("clock1")];
const turnBarEl = el("turnBar");
const turnBarFill = el("turnBarFill");
const resultFull = el("resultFull");
const rfLeft = el("rfLeft");
const rfRight = el("rfRight");
const rfLeftHalf = el("rfLeftHalf");
const rfRightHalf = el("rfRightHalf");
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
  boardCols: 18,
  boardRows: 18,
  recorder: null,  // GL 当前对局记录
  replaying: null, // 复盘状态（不参与对局）
  paused: false,
  untimed: false,
  timeoutAutoMove: true,
  history: [],     // [{ state, clocks }]
  undoLeft: [3, 3],
  pendingUndo: null,
  undoOverlayOpen: false,
  toastTimer: null,
  lastTs: 0,
  net: null,        // { session, role, code }
  mySeat: null,
  turnStartedAt: 0,
  undoTimer: null,
};

const cellEls = new Map();   // "c,r"
const slotEls = new Map();   // "v:c:r" | "h:c:r" | "t:c"
const colLabelEls = new Map(); // 列标签（只用于越线提示）
const pieceEls = [];
let ghostEl = null;
let exitBadge = null;
let boardBuilt = false;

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
  const boardCols = viewState()?.cols ?? S.boardCols ?? 18;
  const boardRows = viewState()?.rows ?? S.boardRows ?? 18;
  boardWrap.style.setProperty("--cols", boardCols);
  boardWrap.style.setProperty("--rows", boardRows);
  cellsEl.innerHTML = "";
  wallsEl.innerHTML = "";
  colLabelsEl.innerHTML = "";
  rowLabelsEl.innerHTML = "";
  cellEls.clear();
  slotEls.clear();
  colLabelEls.clear();

  for (let r = 0; r < (viewState()?.rows ?? S.boardRows ?? 18); r++) {
    for (let c = 0; c < (viewState()?.cols ?? S.boardCols ?? 18); c++) {
      const d = document.createElement("div");
      d.className = "cell" + ((c + r) % 2 ? " odd" : "");
      d.style.left = `${c * (100 / (viewState()?.cols ?? S.boardCols ?? 18))}%`;
      d.style.top = `${r * (100 / (viewState()?.rows ?? S.boardRows ?? 18))}%`;
      d.dataset.c = c;
      d.dataset.r = r;
      d.addEventListener("click", () => onCellClick(c, r));
      cellsEl.appendChild(d);
      cellEls.set(cellKey(c, r), d);
    }
  }

  // 列标签：只显示坐标，站在第 1 行时可点击越线
  for (let c = 0; c < (viewState()?.cols ?? S.boardCols ?? 18); c++) {
    const d = document.createElement("div");
    d.className = "colSlot";
    d.dataset.c = c;
    d.textContent = COL_NAMES[c];
    d.addEventListener("click", () => onColLabelClick(c));
    colLabelsEl.appendChild(d);
    colLabelEls.set(c, d);
  }

  for (let r = 0; r < (viewState()?.rows ?? S.boardRows ?? 18); r++) {
    const d = document.createElement("div");
    d.className = "rowSlot";
    d.textContent = String(r + 1);
    rowLabelsEl.appendChild(d);
  }

  for (let c = 0; c < (viewState()?.cols ?? S.boardCols ?? 18) - 1; c++) {
    for (let r = 0; r < (viewState()?.rows ?? S.boardRows ?? 18); r++) {
      const d = document.createElement("div");
      d.className = "slot slot-v";
      d.dataset.kind = "v";
      d.dataset.c = c;
      d.dataset.r = r;
      d.style.left = `${(c + 1) * (100 / (viewState()?.cols ?? S.boardCols ?? 18))}%`;
      d.style.top = `${r * (100 / (viewState()?.rows ?? S.boardRows ?? 18))}%`;
      d.innerHTML = `<i class="bar"></i>`;
      d.addEventListener("click", () => onWallClick("v", c, r));
      wallsEl.appendChild(d);
      slotEls.set(slotKey("v", c, r), d);
    }
  }

  for (let c = 0; c < (viewState()?.cols ?? S.boardCols ?? 18); c++) {
    for (let r = 0; r < (viewState()?.rows ?? S.boardRows ?? 18) - 1; r++) {
      const d = document.createElement("div");
      d.className = "slot slot-h";
      d.dataset.kind = "h";
      d.dataset.c = c;
      d.dataset.r = r;
      d.style.left = `${c * (100 / (viewState()?.cols ?? S.boardCols ?? 18))}%`;
      d.style.top = `${(r + 1) * (100 / (viewState()?.rows ?? S.boardRows ?? 18))}%`;
      d.innerHTML = `<i class="bar"></i>`;
      d.addEventListener("click", () => onWallClick("h", c, r));
      wallsEl.appendChild(d);
      slotEls.set(slotKey("h", c, r), d);
    }
  }

  // 上端格线：与其他墙位一样压在格线上
  for (let c = 0; c < (viewState()?.cols ?? S.boardCols ?? 18); c++) {
    const d = document.createElement("div");
    d.className = "slot slot-top";
    d.dataset.kind = "top";
    d.dataset.c = c;
    d.dataset.r = 0;
    d.style.left = `${c * (100 / (viewState()?.cols ?? S.boardCols ?? 18))}%`;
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
    const me = S.state?.players?.[S.state.turn];
    if (!me) return;
    if (me.r !== 0 || S.state.topWall[me.c] === 1) return;
    if (S.preview && S.preview.action.type === "move" && S.preview.action.dir === "up") {
      commit();
      return;
    }
    setPreview({ type: "move", dir: "up" }, "越线");
  });
  piecesEl.appendChild(exitBadge);

  uiFitBoard(viewState);
}

/* ---------------------------------------------------------------- 渲染 */

function updateModeBadge() {
  const b = document.getElementById("modeBadge");
  if (!b) return;
  const names = { easy: "简单", normal: "普通", hard: "困难", master: "大师", grandmaster: "宗师", grandmasterPlus: "宗师+", hell: "地狱", neural: "AI", experiment: "实验" };
  b.textContent = S.mode === "online" ? "联机对战" : (S.mode === "local" ? "同屏双人" : ("人机 · " + (names[S.mode] || S.mode)));
}

function renderSetupPreviewBoard() {
  if (S.mode === "online" || S.started) return;
  S.preview = null;
  S.gameOver = false;
  S.state = createState(0, { cols: S.boardCols, rows: S.boardRows });
  S.clocks = null;
  buildBoard();
  paint();
}

function paint() {
  updateModeBadge();
  if (!boardBuilt) {
    metaEl.textContent = "";
    statusEl.textContent = "";
    thinkingEl.hidden = true;
    const chip = document.getElementById("turnChip");
    if (chip) { chip.textContent = ""; chip.classList.remove("p1"); }
    return;
  }
  const st = viewState();

  for (const [, d] of cellEls) d.classList.remove("move-target", "preview", "p1", "exit-cell");
  for (const [, d] of slotEls) d.classList.remove("preview", "invalid", "p1");
  for (const [, d] of colLabelEls) d.classList.remove("can-exit", "exit-target", "p1");
  if (ghostEl) ghostEl.style.display = "none";
  if (exitBadge) {
    exitBadge.style.display = "none";
    exitBadge.classList.remove("p1");
  }
  if (!st) return;

  const cols = st.cols ?? S.boardCols ?? 18;
  const rows = st.rows ?? S.boardRows ?? 18;

  for (const [key, d] of slotEls) {
    d.classList.remove("replay-owner0", "replay-owner1");
    d.querySelector(".wallStep")?.remove();
    const parts = key.split(":");
    let placed = false;
    if (parts[0] === "v") placed = st.vWall[+parts[1] * rows + +parts[2]] === 1;
    else if (parts[0] === "h") placed = st.hWall[+parts[1] * (rows - 1) + +parts[2]] === 1;
    else placed = st.topWall[+parts[1]] === 1;
    d.classList.toggle("placed", placed);
  }

  for (let p = 0; p < 2; p++) {
    const { c, r } = st.players[p];
    pieceEls[p].style.left = `${c * (100 / cols)}%`;
    pieceEls[p].style.top = `${r * (100 / rows)}%`;
  }
  const [a, b] = st.players;
  const same = a.c === b.c && a.r === b.r;
  pieceEls[0].classList.toggle("shift-left", same);
  pieceEls[1].classList.toggle("shift-right", same);

  if (!S.gameOver && !S.replayMode && S.started) {
    const me = st.players[st.turn];
    const pclass = st.turn === 1 ? " p1" : "";
    for (const dir of legalDirs(st, me.c, me.r)) {
      const t = stepTarget(st, me.c, me.r, dir);
      if (!t || t.exit) continue;
      const cell = cellEls.get(cellKey(t.c, t.r));
      if (!cell) continue;
      cell.classList.add("move-target");
      if (pclass) cell.classList.add("p1");
    }
    if (me.r === 0 && st.topWall[me.c] === 0) {
      const label = colLabelEls.get(me.c);
      if (label) {
        label.classList.add("can-exit", "exit-target");
        if (st.turn === 1) label.classList.add("p1");
      }
      const own = cellEls.get(cellKey(me.c, me.r));
      if (own) {
        own.classList.add("exit-cell");
        if (st.turn === 1) own.classList.add("p1");
      }
    }
  }

  if (exitBadge && !S.gameOver && !S.replayMode && S.started) {
    const me = st.players[st.turn];
    if (me.r === 0 && st.topWall[me.c] === 0) {
      exitBadge.style.display = "flex";
      exitBadge.style.left = `${me.c * (100 / cols)}%`;
      exitBadge.classList.toggle("p1", st.turn === 1);
    }
  }

  if (S.preview && !S.replayMode) {
    const { action, valid } = S.preview;
    if (action.type === "wall") {
      const slot = slotEls.get(slotKey(action.kind, action.c, action.r));
      if (slot) slot.classList.add(valid ? "preview" : "invalid");
    } else if (action.type === "move") {
      const me = st.players[st.turn];
      const t = stepTarget(st, me.c, me.r, action.dir);
      if (t && t.exit) {
        const own = cellEls.get(cellKey(me.c, me.r));
        if (own) {
          own.classList.add("exit-cell");
          if (st.turn === 1) own.classList.add("p1");
        }
      } else if (t) {
        const cell = cellEls.get(cellKey(t.c, t.r));
        if (cell) {
          cell.classList.add("preview");
          if (st.turn === 1) cell.classList.add("p1");
        }
        ghostEl.style.display = "block";
        ghostEl.className = `piece ghost p${st.turn}`;
        ghostEl.style.left = `${t.c * (100 / cols)}%`;
        ghostEl.style.top = `${t.r * (100 / rows)}%`;
      }
    }
  }

  const chip = document.getElementById("turnChip");
  if (chip) {
    if (S.replayMode) {
      chip.textContent = "复盘模式";
      chip.classList.remove("p1");
    } else if (S.gameOver) {
      chip.textContent = "对局结束";
      chip.classList.remove("p1");
    } else {
      const t = st.turn;
      chip.classList.toggle("p1", t === 1);
      if (S.mode === "online") chip.textContent = t === S.mySeat ? "● 轮到你" : "● 对方回合";
      else if (S.aiSeat !== null) chip.textContent = t === S.aiSeat ? "● 电脑回合" : "● 你的回合";
      else chip.textContent = t === 0 ? "● 左方回合" : "● 右方回合";
    }
  }

  metaEl.textContent = S.replayMode
    ? `复盘 · 第 ${S.replay.idx} / ${S.replay.states.length - 1} 手`
    : `第 ${st.plies + 1} 手 · 墙 ${st.wallsPlaced}`;
  if (S.replayMode) {
    statusEl.textContent = replayCaption();
  } else {
    const name = S.mode === "online"
      ? (st.turn === S.mySeat ? "你" : "对方")
      : (S.aiSeat !== null ? (st.turn === S.aiSeat ? "电脑" : "你") : (st.turn === 0 ? "左方（青）" : "右方（橙）"));
    statusEl.textContent = !S.started
      ? "点击「菜单」或返回主菜单开始游戏"
      : S.aiThinking
        ? "电脑思考中…"
        : S.preview
          ? (S.preview.valid ? `确认${S.preview.label}？` : "这里会封死通路，换个位置")
          : `${name}：点击高亮格移动，或点击格线放墙`;
  }

  confirmBtn.disabled = !S.preview || !S.preview.valid || S.gameOver || S.replayMode || S.paused;
  if (!S.replayMode && !S.paused) confirmBtn.disabled = !S.preview || !S.preview.valid || S.gameOver;
  cancelBtn.disabled = !S.preview || S.replayMode || S.paused;
  undoBtn.textContent = `悔棋 ${S.undoLeft[st.turn]}`;
  undoBtn.disabled = S.gameOver || S.aiThinking || S.replayMode || S.paused
    || (S.mode === "online" && (st.turn !== S.mySeat || !NET.client))
    || S.undoLeft[st.turn] <= 0 || S.history.length < 2;

  resignBtn.hidden = !S.started || S.gameOver || S.replayMode;
  restartBtn.hidden = S.mode === "online";
  pauseBtn.hidden = !S.started || S.gameOver || S.paused || S.replayMode;
  paintClocks();
}

function paintClocks() {
  if (S.replayMode) {
    clockEls.forEach((box) => box.classList.remove("active", "warn", "inbank"));
    thinkingEl.hidden = true;
    return;
  }
  if (!S.clocks || !S.state) return;
  const c = S.clocks;
  const turn = S.state.turn;
  if (S.untimed && S.mode !== "online") {
    for (let p = 0; p < 2; p++) {
      const box = clockEls[p];
      clkEls[p].textContent = "∞";
      bankEls[p].textContent = "不限时";
      box.classList.toggle("active", p === turn && !S.gameOver);
      box.classList.toggle("p1", p === 1);
      const cw = document.getElementById(`clockWho${p}`);
      if (cw) cw.textContent = p === S.mySeat ? "你" : (S.aiSeat === p ? "电脑" : (p === 0 ? "左方" : "右方"));
      box.classList.remove("warn", "inbank");
    }
    return;
  }
  for (let p = 0; p < 2; p++) {
    const box = clockEls[p];
    // 大数字：轮到自己时是真实倒计时；否则显示该玩家上一步结束时的剩余
    const main = p === turn ? displayTime(c, turn) : (c.lastLeft?.[p] ?? c.perMove);
    if (p === turn) c.lastLeft[p] = displayTime(c, turn);
    const mainSec = Math.max(0, Math.ceil(main));
    clkEls[p].textContent = String(mainSec);
    bankEls[p].textContent = `库 ${Math.ceil(c.banks[p])}`;
    box.classList.toggle("active", p === turn && !S.gameOver);
    box.classList.toggle("p1", p === 1);
    const cw = document.getElementById(`clockWho${p}`);
    if (cw) cw.textContent = S.mode === "online" ? (p === S.mySeat ? "你" : "对方") : (S.aiSeat !== null ? (p === S.aiSeat ? "电脑" : "你") : (p === 0 ? "左方" : "右方"));
    box.classList.toggle("warn", p === turn && mainSec <= 5 && !S.gameOver);
    box.classList.toggle("inbank", p === turn && c.inBank && !S.gameOver);
    box.classList.toggle("bankMode", p === turn && c.inBank && !S.gameOver);
  }

  // 顶部计时长条：正常按本步时间收缩；进入时间库后按库剩余比例，并变红描边
  const inBank = !S.gameOver && c.inBank;
  const remain = displayTime(c, turn);
  const ratio = S.gameOver
    ? 1
    : inBank
      ? Math.min(1, Math.max(0, c.banks[turn] / Math.max(1, c.bank)))
      : Math.min(1, Math.max(0, remain / Math.max(1, c.perMove)));
  turnBarFill.style.width = `${(ratio * 100).toFixed(1)}%`;
  turnBarEl.classList.toggle("p1", turn === 1);
  turnBarEl.classList.toggle("bank", inBank);
  turnBarEl.classList.toggle("warn", !S.gameOver && !inBank && remain <= 5);

  // 对方正在行动 / 电脑正在思考
  let hint = "";
  if (S.started && !S.gameOver && S.state) {
    if (S.mode === "online") {
      if (S.state.turn !== S.mySeat) hint = "对方正在操作…";
    } else if (S.aiSeat !== null && S.state.turn === S.aiSeat) {
      const secs = S.aiThinking && S.aiThinkStart
        ? Math.floor((performance.now() - S.aiThinkStart) / 1000)
        : 0;
      hint = secs > 0 ? `电脑正在思考… ${secs}s` : "电脑正在思考…";
    }
  }
  thinkingEl.hidden = hint === "";
  if (hint) thinkingTextEl.textContent = hint;
}


/* ---------------------------------------------------------------- AI 线程 */

const WORKER_LEVELS = new Set(["hard", "master", "grandmaster", "grandmasterPlus", "hell", "neural"]);
let aiWorker = null; // null=未初始化，false=不可用
let aiSeq = 0;
const aiPending = new Map();

function ensureAIWorker() {
  if (aiWorker !== null) return aiWorker || null;
  try {
    const src = globalThis.__DANTENG_WORKER_SRC__;
    if (src) {
      const url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
      aiWorker = new Worker(url);
    } else {
      aiWorker = new Worker("src/ai-worker.js", { type: "module" });
    }
    aiWorker.onmessage = (e) => {
      const d = e.data || {};
      if (d.ok === false && d.error) console.warn("[AI Worker] 后台计算返回失败：", d.error);
      const resolve = aiPending.get(d.id);
      if (!resolve) return;
      aiPending.delete(d.id);
      resolve(d.ok ? d.action : null);
    };
    aiWorker.onerror = (e) => {
      console.error("[AI Worker] 后台线程异常，已切回本地计算：", e?.message || e, e?.lineno || "", e?.colno || "");
      aiWorker = false;
      for (const [, resolve] of aiPending) resolve(null);
      aiPending.clear();
      toast("AI 后台异常，已切回本地计算", true);
    };
  } catch {
    aiWorker = false;
  }
  return aiWorker || null;
}

/** 让 AI 在后台线程思考；没有 Worker 时退回同步计算。 */
function aiThink(level, state) {
  if (!WORKER_LEVELS.has(level)) return Promise.resolve(AI[level](state, Math.random));
  const w = ensureAIWorker();
  if (!w) return Promise.resolve(AI[level](state, Math.random));
  return new Promise((resolve) => {
    const id = ++aiSeq;
    aiPending.set(id, resolve);
    // 地狱档尽量用满每步时限，但至少给超时代走留出 2 秒
    const timeMs = level === "hell"
      ? Math.min(28000, Math.max(2000, (S.settings.perMove - 2) * 1000))
      : level === "neural"
        ? Math.min(3000, Math.max(800, (S.settings.perMove - 1) * 1000))
        : undefined;
    w.postMessage({ id, level, state, timeMs });
  });
}

function resetAIWorker() {
  if (aiWorker) aiWorker.postMessage({ type: "reset" });
}

/* ---------------------------------------------------------------- 交互 */

/** 进入暂停：封盘、遮罩、冻结计时。 */
function beginPause() {
  S.paused = true;
  S.aiThinking = false;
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
  S.turnStartedAt = performance.now();
  paint();
  if (!S.gameOver) maybeAI();
}

/** 暂停页「暂存对局」：写入本地存档。 */
function savePausedGame() {
  if (!S.state) return;
  const res = saveSlot({
    ...buildSlot(),
    name: defaultSlotName(),
  });
  if (!res.ok) {
    toast(`存档位已满（${MAX_SLOTS} 个），请先在「对局记录」里删一个`, true);
    return;
  }
  toast("已暂存，可从「对局记录」继续");
}

function setPreview(action, label) {
  const check = validateAction(S.state, action);
  S.preview = { action, valid: check.ok, label };
  if (!check.ok && check.error === "blocks-path") {
    toast("这面墙会封死通路（双方都必须留有到终点的路）", true);
  }
  paint();
}

function clearPreview() {
  S.preview = null;
  paint();
}

function onCellClick(c, r) {
  if (S.replayMode || S.gameOver || !S.started || S.aiThinking) return;
  if (S.mode === "online" && S.state.turn !== S.mySeat) return;
  const st = S.state;
  const me = st.players[st.turn];

  // 站在第 1 行且出口未封：点自己的格子 = 越线（大热区）
  if (c === me.c && r === me.r) {
    if (me.r === 0 && st.topWall[me.c] === 0) {
      if (S.preview && S.preview.action.type === "move" && S.preview.action.dir === "up") {
        commit();
        return;
      }
      setPreview({ type: "move", dir: "up" }, "越线");
    }
    return;
  }

  if (S.preview && S.preview.action.type === "move") {
    const t = stepTarget(st, me.c, me.r, S.preview.action.dir);
    if (t && !t.exit && t.c === c && t.r === r && S.preview.valid) {
      commit();
      return;
    }
  }

  if (Math.abs(c - me.c) + Math.abs(r - me.r) !== 1) {
    if (c !== me.c || r !== me.r) toast("一次只能走一格");
    return;
  }

  let dir = null;
  if (c === me.c && r === me.r - 1) dir = "up";
  else if (c === me.c && r === me.r + 1) dir = "down";
  else if (c === me.c - 1 && r === me.r) dir = "left";
  else if (c === me.c + 1 && r === me.r) dir = "right";
  if (!dir) return;

  const t = stepTarget(st, me.c, me.r, dir);
  if (!t) {
    toast("这个方向有墙或已到边界", true);
    return;
  }
  setPreview({ type: "move", dir }, t.exit ? "越线" : "移动");
}

function onWallClick(kind, c, r) {
  if (S.replayMode || S.gameOver || !S.started || S.aiThinking) return;
  if (S.mode === "online" && S.state.turn !== S.mySeat) return;
  const st = S.state;

  if (S.preview && S.preview.action.type === "wall") {
    const a = S.preview.action;
    if (a.kind === kind && a.c === c && a.r === r && S.preview.valid) {
      commit();
      return;
    }
  }

  const placed = kind === "v"
    ? st.vWall[c * (S.state?.rows ?? S.boardRows ?? 18) + r] === 1
    : st.hWall[c * ((S.state?.rows ?? S.boardRows ?? 18) - 1) + r] === 1;
  if (placed) return;

  setPreview({ type: "wall", kind, c, r }, `封墙 ${wallName(kind, c, r)}`);
}

function onTopSlotClick(c) {
  if (S.replayMode || S.gameOver || !S.started || S.aiThinking) return;
  if (S.mode === "online" && S.state.turn !== S.mySeat) return;
  const st = S.state;
  const me = st.players[st.turn];

  if (me.c === c && me.r === 0 && st.topWall[c] === 0) {
    if (S.preview && S.preview.action.type === "move" && S.preview.action.dir === "up") {
      commit();
      return;
    }
    setPreview({ type: "move", dir: "up" }, "越线");
    return;
  }

  if (st.topWall[c] === 1) return;
  if (S.preview && S.preview.action.type === "wall"
      && S.preview.action.kind === "top" && S.preview.action.c === c) {
    if (S.preview.valid) commit();
    return;
  }
  setPreview({ type: "wall", kind: "top", c, r: 0 }, `封顶 ${COL_NAMES[c]}-0`);
}

/** 列标签：只在可以越线时可点，作为更大的越线热区。 */
function onColLabelClick(c) {
  if (S.replayMode || S.gameOver || !S.started || S.aiThinking) return;
  if (S.mode === "online" && S.state.turn !== S.mySeat) return;
  const st = S.state;
  const me = st.players[st.turn];
  if (me.c !== c || me.r !== 0 || st.topWall[c] === 1) return;
  if (S.preview && S.preview.action.type === "move" && S.preview.action.dir === "up") {
    commit();
    return;
  }
  setPreview({ type: "move", dir: "up" }, "越线");
}

function commit() {
  if (!S.preview || !S.preview.valid) return;
  const label = S.preview.label;
  const pendingAction = S.preview.action;

  if (S.mode === "online") {
    if (!NET.client || !NET.client.isOpen) {
      toast("与服务器断开，正在重连…", true);
      return;
    }
    if (S.state.turn !== S.mySeat) {
      toast("还没轮到你", true);
      return;
    }
    // 交给服务器校验；本地等 event 回来再落子
    NET.client.send({ t: "action", ply: S.state.plies, action: pendingAction });
    S.preview = null;
    statusEl.textContent = "等待服务器确认…";
    paint();
    return;
  }

  const res = applyAction(S.state, S.preview.action);
  if (!res.ok) {
    toast("非法操作：" + res.error, true);
    return;
  }
  S.preview = null;
  advance(res.state, label, pendingAction);
}

/** 应用一步后的收尾：重置本方计时、记录历史、处理终局。 */
function advance(nextState, label = "行动", action = null) {
  const by = S.state.turn;
  S.state = nextState;
  resetTurn(S.clocks);
  S.turnStartedAt = performance.now();
  S.history.push({ state: nextState, clocks: clockSnapshot(S.clocks), by, label, action });
  if (S.recorder && action) recordAction(S.recorder, action, by);
  if (action) playSound(action.type === "wall" ? "wall" : "move");
  if (nextState.winner !== null) {
    playSound(nextState.winner === "draw" ? "draw" : "win");
    S.gameOver = true;
    S.aiThinking = false;
    if (S.recorder) {
      finalizeGame(S.recorder, nextState, "normal_terminal");
      saveGame(S.recorder);
    }
    paint();
    setTimeout(showResult, 320);
    return;
  }
  paint();
  maybeAI();
}

function actionLabel(action, before) {
  if (action.type === "move") {
    const p = before.players[before.turn];
    const t = stepTarget(before, p.c, p.r, action.dir);
    return t && t.exit ? "越线" : "移动";
  }
  return action.kind === "top"
    ? `封顶 ${COL_NAMES[action.c]}-0`
    : `封墙 ${wallName(action.kind, action.c, action.r)}`;
}

/** 人机模式：轮到电脑时自动走一步。 */
function maybeAI() {
  if (S.aiSeat === null || S.gameOver || S.paused || !S.started) return;
  if (S.state.turn !== S.aiSeat || S.aiThinking) return;

  S.aiThinking = true;
  S.aiThinkStart = performance.now();
  paint();
  const plies = S.state.plies;

  setTimeout(async () => {
    if (S.gameOver || !S.started || S.state.turn !== S.aiSeat || S.state.plies !== plies) {
      S.aiThinking = false;
      paint();
      return;
    }
    const before = S.state;
    const viaWorker = WORKER_LEVELS.has(S.mode) && !!ensureAIWorker();
    const thinkStart = performance.now();
    const action = await aiThink(S.mode, before);
    // 等待期间局面可能已变（悔棋 / 重开 / 认输）
    if (S.gameOver || !S.started || S.state !== before || S.state.plies !== plies) {
      S.aiThinking = false;
      paint();
      return;
    }
    // 没有 Worker 时是同步计算，需要手动补扣它思考期间的时间
    if (!viaWorker) {
      const spent = (performance.now() - thinkStart) / 1000;
      if (spent > 0) {
        tickClock(S.clocks, S.aiSeat, spent);
        S.clocks.lastLeft[S.aiSeat] = displayTime(S.clocks, S.aiSeat);
      }
    }
    const res = action ? applyAction(before, action) : { ok: false };
    S.aiThinking = false;
    S.aiThinkStart = 0;
    if (!res.ok) {
      paint();
      return;
    }
    advance(res.state, actionLabel(res.action ?? action, before), res.action ?? action);
  }, S.mode === "master" || S.mode === "grandmaster" || S.mode === "grandmasterPlus" || S.mode === "hell" ? 280 : GAME_CONFIG.aiDelay);
}

/** 超时：按开局选项决定由系统代走，或直接判负。 */
function onTimeout() {
  if (S.gameOver || !S.state || S.untimed) return;
  S.preview = null;
  if (S.timeoutAutoMove) {
    const mv = autoMove(S.state);
    if (!mv) return;
    const res = applyAction(S.state, mv);
    if (!res.ok) return;
    toast("超时，系统代走");
    advance(res.state, "超时代走", mv);
    return;
  }
  S.endReason = "timeout";
  if (S.mode === "online" && S.net) {
    // 超时方是本地玩家；先通知对手，再在本地结算为败。
    S.net.session.resign();
    endOnlineGame(1 - S.mySeat);
    return;
  }
  endLocalGame(1 - S.state.turn, "timeout");
  toast("超时判负", true);
}

function undo() {
  if (S.gameOver || !S.started || S.aiThinking || S.replayMode) return;
  if (S.aiSeat !== null && S.state.turn === S.aiSeat) {
    toast("等电脑走完再悔棋");
    return;
  }
  if (S.undoOverlayOpen) return;

  if (S.mode === "online") {
    if (!NET.client) { toast("与服务器断开", true); return; }
    NET.client.send({ t: "undo", op: "request" });
    toast("已请求悔棋，等待对方同意");
    return;
  }

  try {
    const p = S.state.turn;
    if (S.undoLeft[p] <= 0) { toast("本局悔棋次数已用完", true); return; }
    if (S.history.length < 2) { toast("还没有可以悔的棋"); return; }
    const last = S.history[S.history.length - 1];
    const who = last.by === 0 ? "左方" : "右方";
    S.pendingUndo = { last, requester: p };
    S.undoOverlayOpen = true;
    const ut = document.getElementById("undoTitle");
    if (ut) ut.textContent = "请求悔棋";
    undoDesc.textContent = `撤销${who}的「${last.label}」？（本方可悔 ${S.undoLeft[p]} 次）`;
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
  if (S.aiSeat === null) {
    S.history.pop();
  } else {
    const humanSeat = 1 - S.aiSeat;
    let idx = -1;
    for (let i = S.history.length - 2; i >= 0; i--) {
      if (S.history[i].state.turn === humanSeat) { idx = i; break; }
    }
    if (idx >= 0) S.history = S.history.slice(0, idx + 1);
    else S.history.pop();
  }

  const target = S.history[S.history.length - 1];
  S.state = target.state;
  if (S.recorder) {
    S.recorder.actions = [];
    for (const h of S.history.slice(1)) if (h.action) recordAction(S.recorder, h.action, h.by);
    S.recorder.result = null;
    S.recorder.plies = S.recorder.actions.length;
  }
  clockRestore(S.clocks, target.clocks);
  AI[S.mode]?.reset?.();
  resetAIWorker();
  S.undoLeft[requester] -= 1;
  S.preview = null;
  S.lastTs = performance.now();
  paint();
  toast(`已撤销${last.by === 0 ? "左方" : "右方"}的「${last.label}」`);
}

/* ---------------------------------------------------------------- 结算 */

function reportAiClearIfNeeded(st) {
  if (!st || st.winner === null || st.winner === "draw" || S.replayMode) return;
  if (S.aiSeat === null || st.winner !== 1 - S.aiSeat) return; // 仅统计人类战胜 AI
  const gid = S.recorder?.gameId || `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  if (S.lastReportedGid === gid) return;
  S.lastReportedGid = gid;
  uiReportAiResult({
    gameId: gid,
    difficulty: S.mode,
    winner: st.winner,
    humanSeat: 1 - S.aiSeat,
    plies: st.plies,
  });
}

function showResult() {
  const st = S.state;
  if (!st) return;
  reportAiClearIfNeeded(st);
  uiToastClear();
  document.getElementById("lbResultBadge")?.remove();
  uiModal.closeAll("result");
  overlay.classList.remove("resultScreen");
  overlay.hidden = true;
  resultFull.hidden = true;

  const resultBar = uiDom("div", { class: "resultActionRow", id: "glResultBar" },
    uiBtn("保存棋谱", "ghost sm", () => {
      if (!S.recorder) return;
      finalizeRecorderForSave("normal_terminal");
      saveGame(S.recorder);
      toast("棋谱已保存到棋谱库");
    }),
    uiBtn("下载棋谱", "ghost sm", () => { if (S.recorder) glDownload(fileName(S.recorder), S.recorder); }),
    uiBtn("贡献棋谱", "ghost sm", () => contributeCurrentGame()),
  );

  const localSplit = S.mode === "local" && st.winner !== "draw";
  if (st.winner === "draw") {
    panelIcon.textContent = "🤝";
    panelTitle.textContent = "平局";
    panelDesc.textContent = `双方同时接近终点，按规则判和。共 ${st.plies} 手，封墙 ${st.wallsPlaced} 面。`;
  } else {
    panelIcon.textContent = "🏆";
    if (S.mode === "online") panelTitle.textContent = st.winner === S.mySeat ? "你赢了" : "你输了";
    else if (S.aiSeat !== null) panelTitle.textContent = st.winner === 1 - S.aiSeat ? "你赢了" : "你输了";
    else panelTitle.textContent = st.winner === 0 ? "左方获胜" : "右方获胜";
    const loser = 1 - st.winner;
    if (S.endReason === "timeout") panelDesc.textContent = `超时判负。共 ${st.plies} 手，封墙 ${st.wallsPlaced} 面。`;
    else if (S.endReason === "resign") panelDesc.textContent = `认输结束。共 ${st.plies} 手，封墙 ${st.wallsPlaced} 面。`;
    else panelDesc.textContent = `对手距终点还剩 ${distanceOf(st, loser)} 步。共 ${st.plies} 手，封墙 ${st.wallsPlaced} 面。`;
  }
  if (localSplit) {
    const leftWon = st.winner === 0;
    const loser = 1 - st.winner;
    rfLeft.textContent = leftWon ? "你赢了" : "你输了";
    rfRight.textContent = leftWon ? "你输了" : "你赢了";
    rfLeftHalf.classList.toggle("win", leftWon);
    rfLeftHalf.classList.toggle("lose", !leftWon);
    rfRightHalf.classList.toggle("win", !leftWon);
    rfRightHalf.classList.toggle("lose", leftWon);
    document.getElementById("rfLeftSide").textContent = "○ 左方";
    document.getElementById("rfRightSide").textContent = "◆ 右方";
    const reason = S.endReason === "timeout" ? "超时判负" : S.endReason === "resign" ? "认输结束" : "越线获胜";
    const loserDist = st.winner !== "draw" && loser !== undefined ? distanceOf(st, loser) : 0;
    document.getElementById("rfLeftSub").textContent = leftWon ? (S.endReason ? reason : `${st.plies} 手获胜`) : (S.endReason ? reason : `距终点还差 ${loserDist} 步`);
    document.getElementById("rfRightSub").textContent = !leftWon ? (S.endReason ? reason : `${st.plies} 手获胜`) : (S.endReason ? reason : `距终点还差 ${loserDist} 步`);
    document.getElementById("rfStatLine").textContent = `共 ${st.plies} 手 · 封墙 ${st.wallsPlaced} 面 · ${reason}`;
    const rfExtra = document.getElementById("rfExtraActions");
    uiClear(rfExtra);
    rfExtra.append(
      uiDom("div", { class: "resultActionRow" },
        uiBtn("复盘本局", "primary sm", () => { if (S.recorder) enterReplay(S.recorder, "result"); }, { id: "rfReplay" }),
        uiBtn("棋谱库", "ghost sm", () => openLibrary("games"), { id: "rfLibrary" }),
      ),
      resultBar,
    );
    resultFull.hidden = false;
    uiModal.open(resultFull, { id: "resultFull", closable: false });
  } else {
    overlay.classList.add("resultScreen");
    const extra = document.getElementById("resultExtraActions");
    uiClear(extra);
    extra.append(
      uiDom("div", { class: "resultActionRow" },
        uiBtn("复盘本局", "primary sm", () => { if (S.recorder) enterReplay(S.recorder, "result"); }, { id: "resultReplay" }),
        uiBtn("棋谱库", "ghost sm", () => openLibrary("games"), { id: "resultLibrary" }),
      ),
      resultBar,
    );
    overlay.hidden = false;
    uiModal.open(overlay, { id: "resultModal", closable: false });
  }
}

async function contributeCurrentGame() {
  if (!S.recorder) { toast("当前没有可贡献的棋谱", true); return; }
  if (S.state?.winner === null) { toast("请先结束本局，再贡献棋谱", true); return; }
  if (!await uiConfirm("自愿贡献本局棋谱到服务器研究库？不含姓名/邮箱。", { title: "贡献棋谱" })) return;
  finalizeRecorderForSave("normal_terminal");
  await glUpload(S.recorder);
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

function applyStartOptions() {
  if (S.mode === "online") return;
  const mv = document.getElementById("startMoveTime");
  const bk = document.getElementById("startBankTime");
  const ud = document.getElementById("startUndoCount");
  S.settings = {
    perMove: mv ? clamp(mv.value, 5, 120) : S.settings.perMove,
    bank: bk ? clamp(bk.value, 0, 900) : S.settings.bank,
    undoLimit: ud ? clamp(ud.value, 0, 10) : S.settings.undoLimit,
    untimed: !!optUntimed.checked,
    timeoutAutoMove: !!optTimeoutAuto.checked,
    sound: S.settings.sound !== false,
  };
  S.untimed = S.settings.untimed;
  S.timeoutAutoMove = S.settings.timeoutAutoMove;
  persistSettings();
  const labels = document.querySelectorAll("#startOpts label");
  labels.forEach((l) => l.classList.add("disabled"));
  document.querySelectorAll("#startOpts input").forEach((i) => { i.disabled = true; });
  document.getElementById("bsSize")?.classList.add("isLocked");
  document.querySelectorAll("#presetCards .presetCard").forEach((b) => { b.disabled = true; });
}

/** 重新开始 / 再来一局：不再掷骰，固定“先手执左”，人机时电脑执右。 */
function resetSeatsForNewGame() {
  S.firstSeat = 0;
  if (S.mode !== "local" && S.mode !== "online") S.aiSeat = 1;
}

function newGame(announce = false) {
  for (const k of Object.keys(AI)) AI[k]?.reset?.();
  resetAIWorker();
  S.state = createState(S.firstSeat, { cols: S.boardCols, rows: S.boardRows });
  S.clocks = createClock({ perMove: S.settings.perMove, bank: S.settings.bank });
  S.history = [{ state: S.state, clocks: clockSnapshot(S.clocks) }];
  buildBoard();
  S.recorder = createGameRecord({
    mode: S.mode,
    seat: S.mySeat ?? 0,
    firstPlayer: S.firstSeat,
    state: S.state,
    config: { mode: S.mode, aiSeat: S.aiSeat, perMove: S.settings.perMove, bank: S.settings.bank },
    source: S.aiSeat !== null ? "human-vs-ai" : "human-vs-human",
  });
  S.undoLeft = [S.settings.undoLimit, S.settings.undoLimit];
  S.preview = null;
  S.gameOver = false;
  S.aiThinking = false;
  S.paused = false;
  S.endReason = null;
  S.lastReportedGid = null;
  S.pendingUndo = null;
  S.undoOverlayOpen = false;
  S.lastTs = performance.now();
  uiModal.closeAll("newGame");
  document.getElementById("lbResultBadge")?.remove();
  overlay.hidden = true;
  undoOverlay.hidden = true;
  resultFull.hidden = true;
  boardWrap.hidden = false;
  disarmResign();
  startClockLoop();
  paint();
  if (announce) toast("已重新开始");
}

/** 不限时与超时代走的联动。 */
function syncStartOptionUI() {
  if (S.mode === "online") return;
  const untimed = !!optUntimed.checked;
  optTimeoutAuto.disabled = untimed;
  optAutoRow.classList.toggle("disabled", untimed);
  for (const id of ["startMoveTime", "startBankTime"]) {
    const inp = document.getElementById(id);
    if (inp) { inp.disabled = untimed; inp.closest("label")?.classList.toggle("disabled", untimed); }
  }
}

/** 从主菜单开局。 */
function startGame(mode) {
  if (window.__dantengHandoff?.("turn", mode)) return;
  if ((mode === "neural" || mode === "experiment") && (S.boardCols !== 10 || S.boardRows !== 12)) {
    toast("该 AI 档位需要旧的 10×12 棋盘，当前三档预设未开放", true);
    return;
  }
  uiModal.closeAll("start");
  uiToastClear();
  resultFull.hidden = true;
  overlay.hidden = true;
  overlay.classList.remove("resultScreen");
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  boardWrap.hidden = false;
  S.homeReturnAvailable = false;
  const homeBackBtn = document.getElementById("homeBackBtn");
  if (homeBackBtn) homeBackBtn.hidden = true;
  settingsOverlay.hidden = true;
  rulesOverlay.hidden = true;
  undoOverlay.hidden = true;
  S.pendingMode = mode;
  S.mode = mode;
  S.started = false;
  S.gameOver = false;
  S.aiPerson = mode === "local" ? null : 1;

  S.untimed = mode === "online" ? false : !!S.settings.untimed;
  S.timeoutAutoMove = S.settings.timeoutAutoMove !== false;
  optUntimed.checked = S.untimed;
  optTimeoutAuto.checked = S.timeoutAutoMove;
  document.querySelectorAll("#startOpts input").forEach((i) => { i.disabled = false; });
  document.querySelectorAll("#startOpts label").forEach((l) => l.classList.remove("disabled"));
  document.getElementById("bsSize")?.classList.remove("isLocked");
  document.querySelectorAll("#presetCards .presetCard").forEach((b) => { b.disabled = false; });
  const mv = document.getElementById("startMoveTime");
  const bk = document.getElementById("startBankTime");
  const ud = document.getElementById("startUndoCount");
  if (mv) mv.value = S.settings.perMove;
  if (bk) bk.value = S.settings.bank;
  if (ud) ud.value = S.settings.undoLimit;
  startOpts.hidden = mode === "online";
  syncStartOptionUI();
  if (!NO_DICE && mode !== "online") renderSetupPreviewBoard();

  const cancelBtnDice = document.getElementById("diceCancel");
  if (cancelBtnDice) cancelBtnDice.hidden = mode === "online";
  diceNameEls[0].textContent = personNames()[0];
  diceNameEls[1].textContent = personNames()[1];
  diceEls.forEach((d) => { d.textContent = "?"; d.classList.add("placeholder"); d.classList.remove("win", "rolling"); });

  if (NO_DICE) {
    finishDice(0, 0, 0);
    return;
  }

  uiModal.open(diceOverlay, { id: "dice", closable: false });
  diceSub.textContent = "点数大者二选一：先手或选边，另一项归对方";
  diceDesc.textContent = "选择开局选项，然后开始掷骰";
  renderChoices([{ label: "开始掷骰", primary: true, onClick: beginDice }]);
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

function beginDice() {
  if (diceOverlay.hidden) return;
  applyStartOptions();
  diceEls.forEach((d) => d.classList.remove("placeholder"));
  renderChoices([]);
  rollDice();
}

function rollDice() {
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
    const a = 1 + Math.floor(Math.random() * 6);
    const b = 1 + Math.floor(Math.random() * 6);
    diceEls[0].textContent = String(a);
    diceEls[1].textContent = String(b);
    for (const d of diceEls) d.classList.remove("rolling");

    if (a === b) {
      diceDesc.textContent = `都是 ${a} 点，重掷`;
      setTimeout(rollDice, 650);
      return;
    }

    S.diceChooser = a > b ? 0 : 1;
    S.diceLoser = 1 - S.diceChooser;
    diceEls[S.diceChooser].classList.add("win");
    showPriority();
  }, GAME_CONFIG.diceDelay);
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
    diceDesc.textContent += "（电脑选择中…）";
    setTimeout(() => choosePriority(Math.random() < 0.6 ? "first" : "side"), 700);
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
    { label: `执左（A-${S.boardRows}）`, side: 0, primary: true, onClick: () => chooseSide(0) },
    { label: `执右（${COL_NAMES[S.boardCols - 1] || S.boardCols}-${S.boardRows}）`, side: 1, onClick: () => chooseSide(1) },
  ]);

  if (S.aiPerson === S.diceSideActor) {
    diceDesc.textContent += "（电脑选择中…）";
    setTimeout(() => chooseSide(Math.random() < 0.5 ? 0 : 1), 700);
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
  if (S.mode !== "online") applyStartOptions();
  const seatOfPerson = [0, 0];
  seatOfPerson[sidePicker] = side;
  seatOfPerson[1 - sidePicker] = 1 - side;

  S.aiSeat = S.aiPerson === null ? null : seatOfPerson[S.aiPerson];
  S.firstSeat = seatOfPerson[firstPerson];

  uiModal.closeAll("start");
  diceOverlay.hidden = true;
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  boardWrap.hidden = false;
  uiSetHomeLevel("root", { labels: homeLabels(), showSize: true });

  newGame();
  S.started = true;
  S.lastTs = performance.now();
  S.turnStartedAt = performance.now();
  paint();

  const firstSeat = S.firstSeat;
  const firstWho = S.aiSeat === null
    ? (firstSeat === 0 ? "左方" : "右方")
    : (firstSeat === S.aiSeat ? "电脑" : "你");
  toast(`${firstWho}先手`);
  maybeAI();
}

/* ---------------------------------------------------------------- 游戏内菜单 / 主菜单 / 设置规则 */

function homeLabels() {
  return { root: "用墙拖慢对手，率先越过终点线", start: "选择一种对战方式", ai: "选择电脑难度" };
}

function finalizeRecorderForSave(fallbackReason = "normal_terminal") {
  if (!S.recorder || !S.state || S.state.winner === null || S.recorder.result) return;
  finalizeGame(S.recorder, S.state, S.endReason || fallbackReason);
}

function setMenuPauseState(pausedByMenu) {
  if (S.mode !== "online") S.paused = pausedByMenu;
}

function closeGameMenuState() {
  setMenuPauseState(false);
  S.menuPaused = false;
  S.lastTs = performance.now();
  S.turnStartedAt = performance.now();
  paint();
  if (!S.paused && !S.gameOver) maybeAI();
}

async function handleGameMenuAction(action) {
  if (action === "resume") { closeGameMenu(); return; }
  if (action === "settings") { openSettings(true); return; }
  if (action === "rules") { openRules(true); return; }
  if (action === "save") {
    if (S.recorder) {
      finalizeRecorderForSave("normal_terminal");
      saveGame(S.recorder);
      toast("棋谱已保存到棋谱库");
    }
    return;
  }
  if (action === "replay") {
    if (!S.recorder) { toast("当前没有可复盘的棋谱", true); return; }
    enterReplay(S.recorder, "gameMenu");
    return;
  }
  if (action === "library") { openLibrary("games"); return; }
  if (action === "restart") {
    if (S.mode === "online") { toast("联机对局请通过「返回主菜单」重新加入", true); return; }
    closeGameMenu();
    restartBtn.click();
    return;
  }
  if (action === "home") {
    if (S.mode === "online" && S.started && !S.gameOver) {
      if (!await uiConfirm("返回主菜单将结束本局（认输），确定？", { title: "返回主菜单", okText: "认输并返回", danger: true })) return;
      NET.client?.send({ t: "resign" });
      uiModal.closeAll("home");
      setTimeout(() => { stopNet(); goHome(); }, 300);
      return;
    }
    openHomeFromGame();
  }
}

function openGameMenu() {
  if (!uiModal.isOpen("gameMenu")) {
    S.menuPaused = S.mode !== "online";
    setMenuPauseState(true);
    S.preview = null;
  }
  const st = viewState();
  const info = `${uiModeName(S.mode)} · 第 ${(st?.plies ?? 0) + 1} 手 · 墙 ${st?.wallsPlaced ?? 0}`;
  uiOpenGameMenu({ info, onAction: handleGameMenuAction });
  paintClocks();
}

function hideGameMenu() {
  uiCloseGameMenu("hide");
  const ov = document.getElementById("gameMenuOverlay");
  if (ov) ov.hidden = true;
}

function closeGameMenu() {
  uiCloseGameMenu("resume");
  hideGameMenu();
  closeGameMenuState();
}

function showHomeBase() {
  uiModal.closeAll("home");
  hideGameMenu();
  homeOverlay.hidden = false;
  document.body.classList.add("inHome");
  document.body.classList.remove("inGame");
  uiSwitchHomeView("game");
  uiSetHomeLevel("root", { labels: homeLabels(), showSize: true });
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
  closeDrop();
  stopClockLoop();
  S.homeReturnAvailable = false;
  clearTimeout(S.handshakeTimer);
  stopNet();
  S.started = false;
  S.gameOver = false;
  S.preview = null;
  S.paused = false;
  boardWrap.hidden = false;
  overlay.hidden = true;
  resultFull.hidden = true;
  overlay.classList.remove("resultScreen");
  clearBoardDom();
  showHomeBase();
}

function openRules() {
  uiOpenRules();
}

function closeRules() {
  uiModal.closeById("rules", "close");
}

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
        if (next.untimed) S.clocks.moveLeft = Math.max(S.clocks.moveLeft, 1);
        S.undoLeft = S.undoLeft.map((u) => Math.max(0, Math.min(next.undoLimit, u + undoDiff)));
        S.untimed = next.untimed;
        S.timeoutAutoMove = next.timeoutAutoMove;
        optUntimed.checked = next.untimed;
        optTimeoutAuto.checked = next.timeoutAutoMove;
        toast("设置已保存，并已应用到本局");
      } else if (S.mode === "online") {
        toast("已保存为本地默认配置（联机计时由服务器统一）");
      } else {
        toast("已保存为默认开局配置，开局直接生效");
      }
      paint();
    },
  });
}

function closeSettings() {
  uiModal.closeById("settings", "close");
}

function stepHomeBack() {
  const lv = uiHomeLevelState();
  if (lv === "ai") { uiSetHomeLevel("start", { labels: homeLabels(), showSize: true }); return true; }
  if (lv === "start") { uiSetHomeLevel("root", { labels: homeLabels(), showSize: true }); return true; }
  return false;
}

optUntimed.addEventListener("change", syncStartOptionUI);
confirmBtn.addEventListener("click", commit);
cancelBtn.addEventListener("click", clearPreview);
undoBtn.addEventListener("click", undo);
undoYes.addEventListener("click", () => {
  if (S.mode === "online" && S.prompt) {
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
  if (S.mode === "online" && S.prompt) {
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

el("menuStart").addEventListener("click", () => uiSetHomeLevel("start", { labels: homeLabels(), showSize: true }));
el("menuStartBack").addEventListener("click", () => uiSetHomeLevel("root", { labels: homeLabels(), showSize: true }));
el("menuLocal").addEventListener("click", () => startGame("local"));
el("menuAI").addEventListener("click", () => uiSetHomeLevel("ai", { labels: homeLabels(), showSize: false }));
el("aiBack").addEventListener("click", () => uiSetHomeLevel("start", { labels: homeLabels(), showSize: true }));
homeAI.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-level]");
  if (btn) startGame(btn.dataset.level);
});
el("menuNet").addEventListener("click", () => {
  if (window.__dantengHandoff?.("turn", "net")) return;
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  openNet();
});
el("netBack").addEventListener("click", () => { uiModal.closeById("net"); netOverlay.hidden = true; });
el("netCloseX")?.addEventListener("click", () => {
  if (!netRoom.hidden) stopNet();
  uiModal.closeById("net", "close");
  netOverlay.hidden = true;
});
el("netCreate").addEventListener("click", createRoom);
el("netJoinBtn").addEventListener("click", () => { netMain.hidden = true; netJoin.hidden = false; roomInput.focus(); });
el("joinGo").addEventListener("click", joinRoom);
el("roomInput").addEventListener("keydown", (e) => { if (e.key === "Enter") joinRoom(); });
el("joinBack").addEventListener("click", () => { netJoin.hidden = true; netMain.hidden = false; });
el("cancelRoom").addEventListener("click", () => { stopNet(); uiModal.closeById("net"); netOverlay.hidden = true; goHome(); });
el("copyRoom").addEventListener("click", copyRoomLink);
el("menuRules").addEventListener("click", () => openRules(false));
el("menuSlots").addEventListener("click", () => openLibrary("games"));
el("slotsClose")?.addEventListener("click", () => { uiModal.closeById("slots"); slotsOverlay.hidden = true; });
el("slotsLibrary")?.addEventListener("click", () => { uiModal.closeById("slots"); slotsOverlay.hidden = true; openLibrary("games"); });
el("saveCancel").addEventListener("click", () => { uiModal.closeById("saveSlot"); saveOverlay.hidden = true; });
el("saveConfirm").addEventListener("click", confirmSave);
el("dropSave").addEventListener("click", openSaveDialog);
el("dropEnd").addEventListener("click", () => { closeDrop(); endOnlineGame({ winner: S.mySeat }); });
el("menuSettings").addEventListener("click", () => openSettings(false));
rulesBtn.addEventListener("click", () => openRules(S.started && !S.gameOver));
el("homeBtn").addEventListener("click", () => {
  if (S.replayMode) return;
  if (S.started) openGameMenu();
  else goHome();
});
document.getElementById("homeBackBtn")?.addEventListener("click", returnToGameFromHome);
toHomeBtn.addEventListener("click", () => { uiModal.closeAll("home"); goHome(); });

restartBtn.addEventListener("click", async () => {
  if (S.state && S.state.plies > 0 && S.started && !S.gameOver) {
    if (!await uiConfirm("当前对局还没结束，确定重新开始？", { title: "重新开始" })) return;
  }
  startGame(S.mode);
});

function requestPauseToggle() {
  if (!S.started || S.gameOver || S.paused) return;
  if (S.mode === "online") {
    NET.client?.send({ t: "pause", op: "request" });
    toast("已请求暂停，等待对方同意");
    return;
  }
  beginPause();
}
pauseBtn.addEventListener("click", requestPauseToggle);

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
  const loser = S.aiSeat !== null ? 1 - S.aiSeat : S.state.turn;
  endLocalGame(1 - loser, "resign");
});

el("rfAgain").addEventListener("click", () => { uiModal.closeById("resultFull"); resultFull.hidden = true; againBtn.click(); });
el("rfHome").addEventListener("click", () => { uiModal.closeAll("home"); resultFull.hidden = true; goHome(); });
el("diceCancel")?.addEventListener("click", () => { uiModal.closeById("dice"); diceOverlay.hidden = true; goHome(); });
document.getElementById("topLibBtn")?.addEventListener("click", () => openLibrary("games"));

againBtn.addEventListener("click", () => {
  uiModal.closeById("resultModal", "again");
  if (S.mode === "online") {
    if (NET.client) NET.client.send({ t: "rematch", op: "request" });
    toast("已请求再来一局，等待对方同意");
    return;
  }
  startGame(S.mode);
});
boardEl.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  clearPreview();
});
function toggleDecoy() {
  if (decoyEl) decoyEl.hidden = !decoyEl.hidden;
}
if (decoyEl) decoyEl.addEventListener("click", () => { decoyEl.hidden = true; });

window.addEventListener("keydown", (e) => {
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target?.isContentEditable;
  if (e.code === "Backquote" && !typing) {
    e.preventDefault();
    toggleDecoy();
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
    else if (e.key === "ArrowLeft" && S.replay) { e.preventDefault(); stepReplay(-1); }
    else if (e.key === "ArrowRight" && S.replay) { e.preventDefault(); stepReplay(1); }
    else if (e.key === " " || e.code === "Space") { e.preventDefault(); toggleReplayPlay(); }
    else if (e.key === "Home") { e.preventDefault(); if (S.replay) { S.replay.idx = 0; renderReplay(); } }
    else if (e.key === "End") { e.preventDefault(); if (S.replay) { S.replay.idx = S.replay.states.length - 1; renderReplay(); } }
    return;
  }
  if (uiModal.anyOpen()) return;
  if (e.key === "Escape" && !typing) { clearPreview(); return; }
  if (e.key === "Enter" && !typing && S.preview && S.preview.valid && !S.paused) commit();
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
    if (!S.state || !S.clocks || !S.started || S.gameOver || S.paused || overlaysOpen() || document.hidden) return;
    if (S.untimed) return;
    if (S.mode === "online") return; // 联机由服务器时钟同步
    if (dt <= 0) return;
    const r = tickClock(S.clocks, S.state.turn, Math.min(dt, 0.5));
    paintClocks();
    if (r.timedOut) onTimeout();
  }, 100);
}
function stopClockLoop() {
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
}


/* ---------------------------------------------------------------- 联机（服务器） */

// 用 sessionStorage：同一浏览器的多个标签页各自保存令牌，互不覆盖
const RECONNECT_KEY = "danteng.reconnect.v2";

const NET = {
  client: null,
  room: null,
  seat: null,     // 连接座位 0/1
  token: null,
  side: null,     // 棋盘边 0=左 1=右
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

function setNetStatus(text) {
  netStatusEl.textContent = text;
}

/** 建立连接并完成握手；带 token 时尝试恢复房间。 */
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
      if (!NET.room) return;
      if (NET.reconnecting) return;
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
  uiModal.open(netOverlay, {
    id: "net",
    closable: true,
    onClose: () => {
      // 从主菜单打开联机面板且尚未开局时，关闭/返回/Esc 自动回到主菜单，避免停留在空游戏背景
      if (!S.started && !document.getElementById("homeOverlay")?.hidden) return;
      if (!S.started) goHome();
    },
  });
}

function stopNet() {
  if (NET.client) {
    try { NET.client.close(); } catch { /* ignore */ }
  }
  NET.client = null;
  NET.room = null;
  NET.seat = null;
  NET.token = null;
  NET.side = null;
  NET.reconnecting = false;
  clearReconnect();
  S.net = null;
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
    c.send({ t: "create", cols: S.boardCols, rows: S.boardRows });
  } catch (e) {
    setNetStatus("连不上服务器：" + e.message);
    toast("连不上服务器", true);
  }
}

async function joinRoom() {
  const code = String(roomInput.value || "").trim().toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 6);
  if (code.length !== 6) {
    toast("房间码是 6 位", true);
    return;
  }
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

/** 服务器消息分发。 */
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
      if (msg.phase === "resumed") toast("对方已重连");
      return;
    }
    case "dice":
      showServerDice(msg);
      return;
    case "state":
      startOnlineGame(msg, { silent: true });
      return;
    case "event":
      applyServerEvent(msg);
      return;
    case "clock":
      if (S.clocks) {
        clockRestore(S.clocks, {
          banks: msg.banks, moveLeft: msg.moveLeft, inBank: msg.inBank,
        });
        paintClocks();
      }
      return;
    case "undo": {
      if (msg.op === "request") {
        S.prompt = "undo";
        document.getElementById("undoTitle").textContent = "对方请求悔棋";
        undoDesc.textContent = "对方请求悔棋，是否同意？";
        uiModal.open(undoOverlay, { id: "undoPrompt", closable: false });
      } else if (msg.op === "done") {
        uiModal.closeById("undoPrompt", "done");
        toast("悔棋完成");
      } else if (msg.op === "declined") {
        uiModal.closeById("undoPrompt", "declined");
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
        uiModal.closeById("undoPrompt", "accepted");
        toast("对方同意再来一局");
      } else if (msg.op === "declined") {
        uiModal.closeById("undoPrompt", "declined");
        toast("对方拒绝了再来一局", true);
      }
      return;
    }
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
        uiModal.closeById("undoPrompt", "declined");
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
    case "result":
      endOnlineGame(msg);
      return;
    case "error":
      toast("服务器：" + msg.code + (msg.message ? " " + msg.message : ""), true);
      return;
    default:
      return;
  }
}

function showServerDice(msg) {
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  uiModal.open(diceOverlay, { id: "dice", closable: false });
  const cd = document.getElementById("diceCancel");
  if (cd) cd.hidden = true;
  startOpts.hidden = true;

  if (Array.isArray(msg.pts)) {
    const iAmZero = NET.seat === 0;
    diceNameEls[0].textContent = iAmZero ? "你" : "对方";
    diceNameEls[1].textContent = iAmZero ? "对方" : "你";
    diceEls[0].textContent = String(msg.pts[0]);
    diceEls[1].textContent = String(msg.pts[1]);
    diceEls.forEach((d) => d.classList.remove("win"));
    diceEls[msg.chooser].classList.add("win");
    const minePts = iAmZero ? msg.pts[0] : msg.pts[1];
    const oppPts = iAmZero ? msg.pts[1] : msg.pts[0];
    S.diceChooser = msg.chooser;
    if (msg.stage === "priority") {
      diceDesc.textContent = msg.chooser === NET.seat
        ? `你 ${minePts} 点，对方 ${oppPts} 点 —— 你先选`
        : `你 ${minePts} 点，对方 ${oppPts} 点 —— 对方先选`;
    }
  }

  if (msg.stage === "priority") {
    diceSub.textContent = "点数大者二选一：先手或选边，另一项归对方";
    const mine = msg.chooser === NET.seat;
    renderChoices(mine
      ? [
        { label: "我要先手", primary: true, priority: "first", onClick: () => NET.client.send({ t: "choice", priority: "first" }) },
        { label: "我要选边", priority: "side", onClick: () => renderServerSideChoice(true) },
      ]
      : []);
    if (!mine) diceSub.textContent = "对方正在选择先手或选边…";
    return;
  }
  if (msg.stage === "side") {
    const mine = msg.picker === NET.seat;
    diceSub.textContent = mine ? "请选择你执哪一边" : "对方正在选择执边…";
    renderChoices(mine ? sideChoiceItems((sd) => NET.client.send({ t: "choice", side: sd })) : []);
  }
}

function sideChoiceItems(send) {
  const sideRows = S.state?.rows ?? S.boardRows ?? 18;
  const rightName = COL_NAMES[(S.state?.cols ?? S.boardCols ?? 18) - 1] ?? "R";
  return [
    { label: `执左（A-${sideRows}）`, primary: true, side: 0, onClick: () => send(0) },
    { label: `执右（${rightName}-${sideRows}）`, side: 1, onClick: () => send(1) },
  ];
}

function renderServerSideChoice(priorityMode) {
  renderChoices(sideChoiceItems((side) => {
    NET.client.send(priorityMode ? { t: "choice", priority: "side", side } : { t: "choice", side });
  }));
}

function startOnlineGame(snap, opts = {}) {
  S.mode = "online";
  S.untimed = false;
  S.started = true;
  S.gameOver = false;
  S.aiThinking = false;
  S.aiSeat = null;
  S.state = snap.state;
  S.boardCols = snap.state.cols; S.boardRows = snap.state.rows;
  buildBoard();
  S.clocks = createClock({ perMove: snap.clocks.perMove, bank: snap.clocks.bank });
  clockRestore(S.clocks, {
    banks: snap.clocks.banks, moveLeft: snap.clocks.moveLeft, inBank: snap.clocks.inBank,
  });
  NET.side = snap.sides[NET.seat];
  S.mySeat = NET.side;
  S.recorder = createGameRecord({ mode: "online", seat: S.mySeat, firstPlayer: snap.firstSeat, state: S.state,
    config: { mode: "online", cols: S.state.cols, rows: S.state.rows }, source: "online" });
  S.history = [{ state: S.state, clocks: clockSnapshot(S.clocks) }];
  S.undoLeft = [S.settings.undoLimit, S.settings.undoLimit];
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
  resultFull.hidden = true;
  paint();
  if (!opts.silent) toast(NET.seat === snap.firstSeat ? "你先手" : "对方先手");
}

function applyServerEvent(msg) {
  if (!S.state) return;
  if (msg.ply !== S.state.plies + 1) {
    toast("与服务器手数不一致，请刷新", true);
    return;
  }
  const res = applyAction(S.state, msg.action);
  if (!res.ok) {
    toast("局面不同步：" + res.error, true);
    return;
  }
  S.state = res.state;
  S.history.push({
    state: S.state, clocks: clockSnapshot(S.clocks), by: msg.by, label: msg.reason === "timeout" ? "超时代走" : "行动", action: msg.action,
  });
  if (S.recorder && msg.action) recordAction(S.recorder, msg.action, msg.by);
  if (res.state.winner !== null && S.recorder && !S.recorder.result) {
    finalizeGame(S.recorder, res.state, msg.reason === "timeout" ? "timeout" : "normal_terminal");
    saveGame(S.recorder);
    S.gameOver = true;
    setTimeout(showResult, 200);
  }
  if (msg.reason === "timeout") toast("对方（或你）超时，系统已代走");
  paint();
}

/** 本地 / 人机：直接判胜负。 */
function endLocalGame(winnerSeat, reason = "resign") {
  S.state.winner = winnerSeat;
  S.gameOver = true;
  S.aiThinking = false;
  if (S.recorder && !S.recorder.result) {
    finalizeGame(S.recorder, S.state, S.endReason || reason);
    saveGame(S.recorder);
  }
  paint();
  setTimeout(showResult, 320);
}

function endOnlineGame(msg) {
  S.state = { ...S.state, winner: msg.winner };
  S.gameOver = true;
  if (S.recorder && !S.recorder.result) {
    finalizeRecorderForSave(S.endReason || "normal_terminal");
    saveGame(S.recorder);
  }
  paint();
  setTimeout(showResult, 200);
}

async function copyRoomLink() {
  const code = NET.room || roomCodeEl.textContent || "";
  if (!code || code === "------" || code.length !== 6) { toast("还没有可分享的房间码", true); return; }
  const link = `${location.origin}${location.pathname}?play=turn&room=${code}`;
  try {
    if (!navigator.clipboard) throw new Error("no-clipboard");
    await navigator.clipboard.writeText(link);
    toast("邀请链接已复制，发给好友即可加入");
  } catch {
    const manual = await uiPrompt("自动复制失败，请手动复制这条链接", link, { title: "邀请链接" });
    if (manual) toast("链接已为你选中展示");
  }
}

let dropTimer = null;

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
  const actions = S.history.slice(1).map((h) => h.action).filter(Boolean);
  return {
    name: saveName.value.trim() || defaultSlotName(),
    roomCode: NET.room ?? "",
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
  mix(state.turn); mix(state.wallsPlaced);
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

function renderSlots() {
  const slots = loadSlots();
  slotList.innerHTML = "";
  if (slots.length === 0) {
    slotList.innerHTML = `<p class="sub">还没有存档。联机时对手掉线可以选择「封存对局」。</p>`;
    return;
  }
  for (const slot of slots) {
    const row = document.createElement("div");
    row.className = "slotRow";
    row.innerHTML = `<div class="slotMeta"><b></b><span></span></div>`;
    row.querySelector("b").textContent = slot.name;
    row.querySelector("span").textContent =
      `${slot.plies} 手 · ${new Date(slot.savedAt).toLocaleString("zh-CN")} · ${slot.roomCode || "本地"}`;

    const actions = document.createElement("div");
    actions.className = "slotActions";

    const resume = document.createElement("button");
    resume.className = "btn primary";
    resume.textContent = "继续";
    resume.addEventListener("click", () => resumeSlot(slot));
    actions.appendChild(resume);

    const exp = document.createElement("button");
    exp.className = "btn ghost";
    exp.textContent = "导出";
    exp.addEventListener("click", () => exportSlot(slot));
    actions.appendChild(exp);

    const del = document.createElement("button");
    del.className = "btn ghost";
    del.textContent = "删除";
    del.addEventListener("click", async () => {
      if (!await uiConfirm(`删除存档「${slot.name}」？`)) return;
      deleteSlot(slot.id);
      renderSlots();
    });
    actions.appendChild(del);

    row.appendChild(actions);
    slotList.appendChild(row);
  }
}

function resumeSlot(slot) {
  if (!slot || !slot.state) { toast("这个存档没有可用局面", true); return; }
  stopNet();
  S.mode = "local";
  S.aiSeat = null;
  S.started = true;
  S.gameOver = false;
  S.paused = false;
  S.state = normalizeState(jsonToStateExternal(slot.state));
  S.boardCols = S.state.cols;
  S.boardRows = S.state.rows;
  const cfg = slot.config || {};
  S.clocks = createClock({
    perMove: cfg.perMove != null ? cfg.perMove : S.settings.perMove,
    bank: cfg.bank != null ? cfg.bank : S.settings.bank,
  });
  if (slot.clocks) {
    clockRestore(S.clocks, {
      banks: slot.clocks.banks || S.clocks.banks,
      moveLeft: slot.clocks.moveLeft != null ? slot.clocks.moveLeft : S.clocks.perMove,
      inBank: slot.clocks.inBank || false,
    });
  }
  S.history = [{ state: S.state, clocks: clockSnapshot(S.clocks) }];
  S.recorder = createGameRecord({
    mode: "local", seat: 0, firstPlayer: S.state.firstPlayer ?? 0, state: S.state,
    config: { mode: "local", perMove: S.clocks.perMove, bank: S.clocks.bank }, source: "slot",
  });
  S.undoLeft = [S.settings.undoLimit, S.settings.undoLimit];
  S.preview = null;
  S.lastTs = performance.now();
  startClockLoop();
  uiModal.closeAll("resume");
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  boardWrap.hidden = false;
  buildBoard();
  paint();
  toast("已从存档继续");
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
  st.hWall[0 * ((S.state?.rows ?? S.boardRows ?? 18) - 1) + 9] = 1;
  st.hWall[3 * ((S.state?.rows ?? S.boardRows ?? 18) - 1) + 6] = 1;
  st.vWall[4 * (S.state?.rows ?? S.boardRows ?? 18) + 4] = 1;
  st.vWall[7 * (S.state?.rows ?? S.boardRows ?? 18) + 8] = 1;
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

/* ---------------------------------------------------------------- GL 棋谱库 */

function glDownload(name, obj) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function glRemoteDelete(kind, id) {
  try {
    const map = JSON.parse(localStorage.getItem("danteng.gamelib.deleteTokens") || "{}");
    const token = map[id];
    if (!token) return false;
    const res = await fetch(`/api/v1/${kind}/${id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deleteToken: token }),
    });
    if (res.ok) { delete map[id]; localStorage.setItem("danteng.gamelib.deleteTokens", JSON.stringify(map)); }
    return res.ok;
  } catch { return false; }
}
async function glUpload(rec) {
  if (location.protocol === "file:") {
    toast("离线单文件不支持上传；请用在线站点，或先导出棋谱", true);
    return;
  }
  const kind = rec.kind === "position" ? "positions" : "games";
  try {
    const res = await fetch(`/api/v1/${kind}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(rec),
    });
    const j = await res.json();
    if (!res.ok || !j.ok) { toast("上传失败：" + (j.error || res.status), true); return; }
    if (j.deleteToken) {
      const map = JSON.parse(localStorage.getItem("danteng.gamelib.deleteTokens") || "{}");
      map[j.id] = j.deleteToken;
      localStorage.setItem("danteng.gamelib.deleteTokens", JSON.stringify(map));
    }
    toast(j.duplicate ? "该棋谱已在研究库中" : "已贡献到研究棋谱库");
  } catch {
    toast("上传失败：服务不可用，已保留本地棋谱", true);
  }
}

function readDelTokens() {
  try { return JSON.parse(localStorage.getItem("danteng.gamelib.deleteTokens") || "{}") || {}; } catch { return {}; }
}

async function removeFromCloud(kind, id) {
  const map = readDelTokens();
  if (!map[id]) return;
  if (await uiConfirm("是否同时删除服务器研究库中的副本？", { title: "同步删除云端副本", okText: "一并删除" })) {
    await glRemoteDelete(kind, id);
  }
}

const turnLibraryHooks = {
  loadGames: () => loadGames(),
  loadSlots: () => loadSlots(),
  loadPositions: () => loadPositions(),
  onReplayGame: (g) => { enterReplay(g, "library"); },
  onLoadPosition: (p) => loadPosition(p),
  onLoadSlot: (slot) => resumeSlot(slot),
  onExport: (rec, kind) => glDownload(fileName(kind === "position" ? { ...rec, kind: "position" } : rec), rec),
  onExportSlot: (slot) => exportSlot(slot),
  onSaveCurrentGame: () => {
    if (!S.recorder) { toast("当前还没有对局", true); return; }
    finalizeRecorderForSave("normal_terminal");
    saveGame(S.recorder);
    toast("当前对局已保存");
  },
  onSavePosition: async () => {
    if (!viewState()) { toast("还没有棋盘", true); return; }
    const st = viewState();
    const name = await uiPrompt("给这个局面起个名字", `局面 ${defaultName()}`);
    if (name === null) return;
    const pos = createPositionRecord({ state: st, name, mode: S.mode, config: { mode: S.mode, aiSeat: S.aiSeat } });
    savePosition(pos);
    toast("局面已保存到「收藏局面」");
  },
  onContributeGame: async (g) => {
    if (!await uiConfirm("自愿贡献这条棋谱到服务器研究库？不含姓名/邮箱。", { title: "贡献棋谱" })) return;
    await glUpload(g);
  },
  onContributePosition: async (p) => {
    if (!await uiConfirm("自愿贡献这个局面到服务器研究库？不含姓名/邮箱。", { title: "贡献局面" })) return;
    await glUpload(p);
  },
  onDeleteGame: async (g, refresh) => {
    if (!await uiConfirm("删除这条棋谱记录？", { title: "删除棋谱", okText: "删除", danger: true })) return;
    deleteGame(g.gameId);
    await removeFromCloud("games", g.gameId);
    refresh();
  },
  onDeletePosition: (id, after = () => {}) => {
    deletePosition(id);
    removeFromCloud("positions", id).then(after);
  },
  onDeleteSlot: (id) => deleteSlot(id),
  onImport: () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      if (f.size > 2 * 1024 * 1024) { toast("文件过大（请小于 2MB）", true); return; }
      const text = await f.text();
      const r = parseImport(text);
      if (!r.ok) { toast("导入失败：" + r.error, true); return; }
      if (r.kind === "game") { saveGame(r.record); toast("棋谱已导入"); openLibrary("games"); }
      else { savePosition(r.record); toast("局面已导入"); openLibrary("positions"); }
    }, { once: true });
    input.click();
  },
};

function openLibrary(tab = "games") {
  uiOpenLibrary({ tab, hooks: turnLibraryHooks });
}
window.__openLibrary = openLibrary;

function loadPosition(p) {
  let s;
  try { s = jsonToStateExternal(p.state); } catch { toast("局面文件格式不正确", true); return; }
  S.boardCols = s.cols; S.boardRows = s.rows;
  S.state = s;
  S.mode = "local";
  S.aiSeat = null;
  S.started = true;
  S.gameOver = false;
  S.paused = false;
  S.preview = null;
  S.undoLeft = [S.settings.undoLimit, S.settings.undoLimit];
  S.clocks = createClock({ perMove: S.settings.perMove, bank: S.settings.bank });
  S.history = [{ state: S.state, clocks: clockSnapshot(S.clocks) }];
  S.recorder = createGameRecord({ mode: "local", seat: 0, firstPlayer: s.firstPlayer ?? 0, state: s,
    config: { mode: "local", loadedPosition: p.positionId }, source: "position" });
  startClockLoop();
  uiModal.closeAll("position");
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  boardWrap.hidden = false;
  buildBoard();
  paint();
  toast("已载入局面，可继续对弈");
}

/* ---------------------------------------------------------------- 棋盘内复盘（只读视图投影，不改写 S.state） */

function ensureReplayBar() {
  const dock = document.getElementById("replayDock");
  let bar = document.getElementById("replayBar");
  if (bar) return bar;
  bar = uiDom("div", { class: "replayBar", id: "replayBar" });
  bar.hidden = true;

  bar.append(
    uiDom("span", { class: "rpBadge", text: "复盘" }),
    uiDom("div", { class: "rpGroup" },
      uiBtn("首步", "ghost sm rpStepBtn", () => { if (S.replay) { S.replay.idx = 0; renderReplay(); } }, { dataset: { rp: "first" }, title: "第一步" }),
      uiBtn("上一步", "ghost sm rpStepBtn", () => stepReplay(-1), { dataset: { rp: "prev" }, title: "上一步" }),
      uiBtn("播放", "ghost sm rpStepBtn", () => toggleReplayPlay(), { dataset: { rp: "play" }, title: "自动播放 / 暂停", id: "rpPlayBtn" }),
      uiBtn("下一步", "ghost sm rpStepBtn", () => stepReplay(1), { dataset: { rp: "next" }, title: "下一步" }),
      uiBtn("末步", "ghost sm rpStepBtn", () => { if (S.replay) { S.replay.idx = S.replay.states.length - 1; renderReplay(); } }, { dataset: { rp: "last" }, title: "最后一步" }),
    ),
    uiDom("span", { class: "rpInfo", id: "replayInfo", text: "0 / 0" }),
    uiDom("div", { class: "rpGroup" },
      uiBtn("轨迹：近5手", "ghost sm", () => {
        if (!S.replay) return;
        S.replay.traceAll = !S.replay.traceAll;
        renderReplay();
      }, { dataset: { rp: "trace" } }),
      uiBtn("设置", "ghost sm", () => openSettings(false, true), { dataset: { rp: "settings" } }),
      uiBtn("规则", "ghost sm", () => openRules(true), { dataset: { rp: "rules" } }),
      uiBtn("棋谱库", "ghost sm", () => openLibrary("games"), { dataset: { rp: "library" } }),
      uiBtn("退出复盘", "primary sm", () => exitReplay(), { dataset: { rp: "close" } }),
    ),
  );
  dock.appendChild(bar);
  return bar;
}

function replayStepKey(a) {
  return a.kind === "top" ? `top:${a.c}` : `${a.kind}:${a.c}:${a.r}`;
}

function replayStepKeyDom(a) {
  return a.kind === "top" ? `t:${a.c}` : `${a.kind}:${a.c}:${a.r}`;
}

function replayArrow(svg, x1, y1, x2, y2, lane, by, step, whoMark) {
  const NS = "http://www.w3.org/2000/svg";
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const px = -dy / len, py = dx / len;
  const off = lane * 0.11;
  const ax = x1 + px * off, ay = y1 + py * off;
  const bx = x2 + px * off, byy = y2 + py * off;
  const shorten = 0.14;
  const sx = ax + (bx - ax) / len * shorten;
  const sy = ay + (byy - ay) / len * shorten;
  const ex = bx - (bx - ax) / len * shorten;
  const ey = byy - (byy - ay) / len * shorten;
  const line = document.createElementNS(NS, "line");
  line.setAttribute("x1", sx); line.setAttribute("y1", sy);
  line.setAttribute("x2", ex); line.setAttribute("y2", ey);
  line.setAttribute("class", `rpArrow p${by}`);
  line.setAttribute("stroke-width", "0.04");
  line.setAttribute("stroke-linecap", "round");
  line.setAttribute("marker-end", `url(#rpArrow${by})`);
  svg.appendChild(line);

  const lx = (sx + ex) / 2 + px * 0.12;
  const ly = (sy + ey) / 2 + py * 0.12;
  const label = String(step);
  const w = 0.13 + label.length * 0.09;
  const rect = document.createElementNS(NS, "rect");
  rect.setAttribute("x", lx - w / 2); rect.setAttribute("y", ly - 0.12);
  rect.setAttribute("width", w); rect.setAttribute("height", 0.24);
  rect.setAttribute("rx", 0.05); rect.setAttribute("class", "rpStepBg");
  svg.appendChild(rect);
  const text = document.createElementNS(NS, "text");
  text.setAttribute("x", lx); text.setAttribute("y", ly + 0.07);
  text.setAttribute("text-anchor", "middle");
  text.setAttribute("class", `rpStep p${by}`);
  text.textContent = label;
  svg.appendChild(text);
}

function replayCaption() {
  if (!S.replay) return "";
  const idx = S.replay.idx;
  if (idx === 0) return `初始局面 · 共 ${S.replay.states.length - 1} 手`;
  const step = S.replay.rec.actions[idx - 1];
  if (!step || !step.action) return `第 ${idx} 手`;
  const who = step.by === 0 ? "左方" : "右方";
  const a = step.action;
  const act = a.type === "wall"
    ? `放置墙 ${wallName(a.kind, a.c, a.r)}`
    : `移动 ${a.dir || ""}`;
  return `第 ${step.ply} 手 · ${who} · ${act}`;
}

function renderReplay() {
  if (!S.replay) return;
  const { states, rec, idx } = S.replay;
  boardEl.querySelector("#replayLayer")?.remove();
  paint();

  const info = document.getElementById("replayInfo");
  if (info) info.textContent = `第 ${idx} / ${states.length - 1} 手`;
  const traceBtn = document.querySelector('[data-rp="trace"]');
  if (traceBtn) traceBtn.textContent = S.replay.traceAll ? "轨迹：全部" : "轨迹：近5手";
  const pb = document.getElementById("rpPlayBtn");
  if (pb) pb.textContent = S.replay.timer ? "暂停" : "播放";

  const st = viewState();
  const cols = st.cols ?? S.boardCols;
  const rows = st.rows ?? S.boardRows;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.id = "replayLayer";
  svg.setAttribute("viewBox", `0 0 ${cols} ${rows}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
  for (const who of [0, 1]) {
    const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
    marker.setAttribute("id", `rpArrow${who}`);
    marker.setAttribute("viewBox", "0 0 10 10");
    marker.setAttribute("refX", "8"); marker.setAttribute("refY", "5");
    marker.setAttribute("markerWidth", "4"); marker.setAttribute("markerHeight", "4");
    marker.setAttribute("orient", "auto");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M0,0 L10,5 L0,10 z");
    path.setAttribute("fill", `var(--p${who})`);
    marker.appendChild(path); defs.appendChild(marker);
  }
  svg.appendChild(defs);

  const walls = new Map();
  const laneCounts = new Map();
  const startIdx = S.replay.traceAll ? 0 : Math.max(0, idx - 5);
  for (let i = 0; i < idx; i++) {
    const step = rec.actions[i];
    if (!step || !step.action) continue;
    const a = step.action;
    if (a.type === "wall") walls.set(replayStepKeyDom(a), { by: step.by, step: step.ply });
    if (i >= startIdx && a.type === "move" && states[i] && states[i + 1]) {
      const from = states[i].players[step.by];
      const to = states[i + 1].players[step.by];
      if (!from || !to) continue;
      const tx = to.c, ty = (a.dir === "up" && from.r === 0 && to.r === 0) ? 0.06 : to.r;
      const key = [Math.min(from.c, tx), Math.min(from.r, ty), Math.max(from.c, tx), Math.max(from.r, ty)].join(":");
      const n = laneCounts.get(key) || 0;
      laneCounts.set(key, n + 1);
      const lane = ((n % 5) - 2);
      replayArrow(svg, from.c + 0.5, from.r + 0.5, tx + 0.5, ty + 0.5, lane, step.by, step.ply);
    }
  }
  boardEl.appendChild(svg);

  for (const [key, inf] of walls) {
    const el = slotEls.get(key);
    if (!el) continue;
    el.classList.add(`replay-owner${inf.by}`);
    const badge = document.createElement("i");
    badge.className = "wallStep";
    badge.textContent = String(inf.step);
    el.appendChild(badge);
  }
}

function stepReplay(delta) {
  if (!S.replay) return;
  const last = S.replay.states.length - 1;
  S.replay.idx = Math.max(0, Math.min(last, S.replay.idx + delta));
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
  }, 650);
}

function enterReplay(rec, source = "result") {
  // 单例：已存在复盘容器时切换内容而不是叠加或静默忽略
  if (S.replay?.timer) clearInterval(S.replay.timer);
  if (S.mode === "online" && S.started && !S.gameOver) {
    toast("联机对局进行中暂不支持复盘，请结束对局后再看", true);
    return;
  }
  if (S.aiThinking) { toast("电脑正在思考，请稍候再进入复盘", true); return; }
  if (!rec) { toast("没有可复盘的棋谱", true); return; }
  const rp = replayGame(rec);
  if (!rp.ok) { toast("复盘失败：" + rp.error, true); return; }

  uiModal.closeAll("replay");
  uiToastClear();
  ensureReplayBar();
  S.replay = {
    rec, states: rp.states, idx: 0, source, traceAll: false, timer: null,
    savedPaused: S.paused,
  };
  S.replayMode = true;
  S.paused = true;
  S.preview = null;
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
  boardWrap.hidden = false;
  document.body.classList.add("replaying");
  document.getElementById("replayDock").hidden = false;
  const bar = document.getElementById("replayBar");
  bar.hidden = false;

  buildBoard();
  renderReplay();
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
  document.getElementById("replayLayer")?.remove();

  // 恢复真实会话棋盘（若当前有未销毁的对局），否则清理棋盘 DOM 并刷新徽章文字
  const hasLiveBoard = !!(S.state && S.started);
  if (hasLiveBoard) {
    buildBoard();
    paint();
  } else {
    clearBoardDom();
    paint();
  }

  // 按来源恢复承接页，保证底下始终有合法的页面或弹窗（不再落到空棋盘死状态）
  if (rp.source === "result" && S.gameOver && S.state) {
    showResult();
  } else if (rp.source === "gameMenu" && hasLiveBoard && !S.gameOver) {
    openGameMenu();
  } else if (rp.source === "library") {
    if (S.gameOver && S.state && S.started) {
      // 已结束的对局：结算页垫底，再浮出棋谱库；关闭棋谱库自然回到结算页
      showResult();
      openLibrary("games");
    } else if (hasLiveBoard) {
      // 对局中途从库复盘：底下就是当前对局棋盘
      openLibrary("games");
    } else {
      // 从主菜单进库复盘：先回干净主菜单垫底，再浮出棋谱库；关库自然回到主菜单
      goHome();
      openLibrary("games");
    }
  } else if (!hasLiveBoard) {
    goHome();
  }

  // 对局未结束且未暂停时恢复计时与电脑回合（避免从库复盘退出后电脑不走）
  if (S.started && !S.gameOver && !S.paused && !S.replayMode) {
    startClockLoop();
    maybeAI();
  }
}

function openReplay(rec, source) {
  enterReplay(rec, source || (S.gameOver ? "result" : "gameMenu"));
}

function jsonToStateExternal(obj) {
  const s = JSON.parse(JSON.stringify(obj));
  s.vWall = Uint8Array.from(s.vWall);
  s.hWall = Uint8Array.from(s.hWall);
  s.topWall = Uint8Array.from(s.topWall);
  if (Array.isArray(s.wallLimit)) s.wallLimit = s.wallLimit.map((x) => (x === "unlimited" || x === null ? Infinity : x));
  normalizeState(s);
  return s;
}

uiModal.init();
uiBindDialogs();
installUIExtensions();

window.__gl = { openReplay, loadPosition, openLibrary };
window.__danteng = S;
Object.defineProperty(S, 'clockLoopRunning', { get: () => clockTimer !== null, configurable: true });
window.__ui = { cellEls, slotEls, pieceEls, showResult };

/* ---------------------------------------------------------------- 棋盘尺寸三档 */

const BOARD_PRESETS = Object.freeze({
  "8x8": Object.freeze({ cols: 8, rows: 8, label: "快速 · 8×8" }),
  "12x12": Object.freeze({ cols: 12, rows: 12, label: "休闲 · 12×12" }),
  "18x18": Object.freeze({ cols: 18, rows: 18, label: "标准 · 18×18" }),
});

function initSizePicker() {
  const preset = document.getElementById("bsPreset");
  const sizeBox = document.getElementById("bsSize");
  const cards = document.querySelectorAll("#presetCards .presetCard");
  const netBtns = document.querySelectorAll(".netSizeBtn[data-net-preset]");
  if (!preset) return;
  const apply = () => {
    const opt = BOARD_PRESETS[preset.value];
    if (!opt) return;
    S.boardCols = opt.cols;
    S.boardRows = opt.rows;
    cards.forEach((c) => {
      const on = c.dataset.preset === preset.value;
      c.classList.toggle("active", on);
      c.setAttribute("aria-pressed", String(on));
    });
    netBtns.forEach((b) => {
      const on = b.dataset.netPreset === preset.value;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    document.querySelectorAll('[data-level="neural"], [data-level="experiment"]').forEach((btn) => {
      btn.hidden = true;
      btn.setAttribute("aria-hidden", "true");
    });
    if (!diceOverlay.hidden && !S.started) renderSetupPreviewBoard();
    else if (boardBuilt) uiFitBoard(viewState);
  };
  const selectPreset = (value) => {
    if (sizeBox?.classList.contains("isLocked")) return;
    if (!BOARD_PRESETS[value]) return;
    preset.value = value;
    try { localStorage.setItem("danteng.boardPreset.v1", value); } catch { /* ignore */ }
    apply();
  };
  preset.addEventListener("change", () => {
    if (sizeBox?.classList.contains("isLocked")) return;
    try { localStorage.setItem("danteng.boardPreset.v1", preset.value); } catch { /* ignore */ }
    apply();
  });
  cards.forEach((card) => {
    card.addEventListener("click", () => {
      if (card.disabled) return;
      selectPreset(card.dataset.preset);
    });
  });
  netBtns.forEach((btn) => {
    btn.addEventListener("click", () => selectPreset(btn.dataset.netPreset));
  });
  try {
    const saved = localStorage.getItem("danteng.boardPreset.v1");
    if (saved && BOARD_PRESETS[saved]) preset.value = saved;
  } catch { /* ignore */ }
  apply();
}
initSizePicker();

// 触屏走子 / 放墙切换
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

// 棋盘尺寸自适应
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
window.addEventListener("resize", () => uiFitBoard(viewState));
uiFitBoard(viewState);

if (demo === "rules") openRules();
if (demo === "settings") openSettings();
if (demo === "home") goHome();

const inviteCodeTurn = (() => {
  const raw = (new URLSearchParams(location.search).get("room") || "").toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 6);
  return raw.length === 6 ? raw : null;
})();
if (inviteCodeTurn && !demo) {
  homeOverlay.hidden = true;
  document.body.classList.remove("inHome");
  document.body.classList.remove("inGame");
  openNet();
  netMain.hidden = true; netJoin.hidden = false; netRoom.hidden = true;
  roomInput.value = inviteCodeTurn;
  toast("已填入邀请房间码，点击「加入房间」即可");
}

const pendingStart = (() => { try { return sessionStorage.getItem("danteng.autostart"); } catch { return null; } })();
if (pendingStart && !demo) {
  try { sessionStorage.removeItem("danteng.autostart"); } catch { /* ignore */ }
  if (pendingStart === "net") {
    homeOverlay.hidden = true;
    document.body.classList.remove("inHome");
  document.body.classList.add("inGame");
    openNet();
  } else {
    startGame(pendingStart);
  }
}
