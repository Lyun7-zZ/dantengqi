/**
 * 大师 AI：迭代加深 αβ + 结构评估 + 锁路计划层。
 * 移植自朋友的分支（ai2.js），仅补上模块 import 与 path 内部常量。
 */

import { allWallSlots, hIndex, vIndex } from "./board.js";
import { distanceOf, legalDirs, legalActions, applyAction, validateAction, cloneState, wallPlaced, stepTarget, autoMove, setWall } from "./rules.js";
import { shortestPathWalls, distanceToGoal, hasPath, distanceToExitColumns } from "./path.js";
import { randomAI } from "./ai-random.js";
import { M, resetMetrics, snapshot } from "./metrics.js";
import { enablePathCache, disablePathCache, cacheStats, wallHash } from "./path-cache.js";


// 评估竞速模式：legacy（默认）/ race（E1a 实验）。
let evalRaceMode = "legacy";
let evalWinOpenWeight = -20;
let evalExitWeight = 0;
export function setEvalWinOpenWeight(w) { evalWinOpenWeight = Number(w); }
export function getEvalWinOpenWeight() { return evalWinOpenWeight; }
export function setEvalExitWeight(w) { evalExitWeight = Number(w); }
export function getEvalExitWeight() { return evalExitWeight; }

export function setEvalRaceMode(mode) { evalRaceMode = mode; }
export function getEvalRaceMode() { return evalRaceMode; }

/**
 * 越线结果：返回 { action, winner } 或 null。
 * winner 可能是本方（赢）、"draw"（平）或对方。
 * 注意：能越线不等于能赢——规则 1.3 下可能是平局。
 */
function exitAction(state) {
  const p = state.players[state.turn];
  if (p.r !== 0) return null;
  const t = stepTarget(state, p.c, p.r, "up");
  if (!t || !t.exit) return null;
  const r = applyAction(state, { type: "move", dir: "up" });
  if (!r.ok) return null;
  return { action: { type: "move", dir: "up" }, winner: r.state.winner };
}

/**
 * 强 AI：迭代加深 αβ + 结构评估 + 锁路计划层。
 * 纯逻辑，不依赖 DOM，便于自对弈测试。
 */

const AI_WIN = 1e9;

function aiNow() {
  return typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
}

function marginFor(state, p) {
  return distanceOf(state, 1 - p) - distanceOf(state, p);
}

function countOpenExits(state) {
  let n = 0;
  for (let c = 0; c < state.cols; c++) if (state.topWall[c] === 0) n++;
  return n;
}

/* ---- P0 / 封墙对抗层：counterWall 候选 + 2-ply 墙威胁（threatFilter，默认关闭） ---- */
function counterKeyOf(a) {
  return a.type === "move" ? "m:" + a.dir : "w:" + a.kind + ":" + a.c + ":" + a.r;
}
function legalWallList(state) {
  const out = [];
  for (let c = 0; c < state.cols - 1; c++) {
    for (let r = 0; r < state.rows; r++) if (!wallPlaced(state, "v", c, r)) out.push({ type: "wall", kind: "v", c, r });
  }
  for (let c = 0; c < state.cols; c++) {
    for (let r = 0; r < state.rows - 1; r++) if (!wallPlaced(state, "h", c, r)) out.push({ type: "wall", kind: "h", c, r });
  }
  for (let c = 0; c < state.cols; c++) if (!wallPlaced(state, "top", c, 0)) out.push({ type: "wall", kind: "top", c, r: 0 });
  return out;
}
/** 对手杀手墙：对方下一步能让我方距离增加最多的墙（top limit）。 */
function killerWallCandidates(state, limit = 8) {
  const victim = state.turn;
  const d0 = distanceOf(state, victim);
  const res = [];
  for (const w of legalWallList(state)) {
    const r = applyAction(state, w);
    if (!r.ok) continue;
    const gain = distanceOf(r.state, victim) - d0;
    if (gain > 0) res.push({ w, gain });
  }
  res.sort((a, b) => b.gain - a.gain);
  return res.slice(0, limit);
}
/** counterWall：我下 w 后使对手杀手墙非法(preempt)或收益下降(weaken)。 */
function counterWallCandidates(state, { killerLimit = 8, max = 10 } = {}) {
  const victim = state.turn;
  const killers = killerWallCandidates(state, killerLimit);
  const best = new Map();
  for (const k of killers) {
    for (const w of legalWallList(state)) {
      const r1 = applyAction(state, w);
      if (!r1.ok) continue;
      const r2 = applyAction(r1.state, k.w);
      let score = 0;
      if (!r2.ok) score = 3;
      else {
        const drop = k.gain - (distanceOf(r2.state, victim) - distanceOf(r1.state, victim));
        if (drop >= 1) score = 2 + drop;
      }
      if (score > 0) {
        const key = counterKeyOf(w);
        const cur = best.get(key);
        if (!cur || cur.score < score) best.set(key, { w, score });
      }
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, max).map((x) => x.w);
}
/** 解析竞速判定（仅 firstOnly + tolerance 语义；作 2-ply 叶评估用）。 */
function raceOutcome(state) {
  const s = state.turn, o = 1 - s, fp = state.firstPlayer, tol = state.tolerance;
  const ds = distanceOf(state, s), dow = distanceOf(state, o);
  if (ds <= dow) return ds === dow && s === fp ? "draw" : s;
  const remain = ds - dow;
  return remain <= tol && o === fp ? "draw" : o;
}
/** 2-ply 墙威胁：我下 action，对手回应=走子+杀手墙，取最坏结果（win/draw/loss）。 */
function twoPlyOutcome(state, action, killers, killerLimit = 8) {
  const side = state.turn, opp = 1 - side;
  const rank = { win: 2, draw: 1, loss: 0, illegal: -1 };
  const r = applyAction(state, action);
  if (!r.ok) return "illegal";
  const s1 = r.state;
  if (s1.winner !== null) return s1.winner === side ? "win" : s1.winner === "draw" ? "draw" : "loss";
  const replies = [];
  for (const d of legalDirs(s1, s1.players[opp].c, s1.players[opp].r)) {
    const x = applyAction(s1, { type: "move", dir: d });
    if (x.ok) replies.push(x.state);
  }
  for (const k of killers.slice(0, killerLimit)) {
    const x = applyAction(s1, k.w);
    if (x.ok) replies.push(x.state);
  }
  let worst = "win";
  for (const s2 of replies) {
    let v;
    if (s2.winner !== null) v = s2.winner === side ? "win" : s2.winner === "draw" ? "draw" : "loss";
    else {
      const w = raceOutcome(s2);
      v = w === "draw" ? "draw" : w === side ? "win" : "loss";
    }
    if (rank[v] < rank[worst]) worst = v;
  }
  return worst;
}


/** 到终点的最短路条数（截断），衡量备选路是否被砍光。 */
function pathCount(state, p, cap = 24) {
  const { vWall, hWall, topWall } = state;
  const pl = state.players[p];
  const size = state.cols * state.rows;
  const keyOf = (c, r) => r * state.cols + c;
  const dist = new Int16Array(size).fill(-1);
  const ways = new Int16Array(size);
  const q = new Int16Array(size * 2);
  let head = 0;
  let tail = 0;
  const sk = keyOf(pl.c, pl.r);
  dist[sk] = 0;
  ways[sk] = 1;
  q[tail++] = pl.c;
  q[tail++] = pl.r;
  while (head < tail) {
    const c = q[head++];
    const r = q[head++];
    const k = keyOf(c, r);
    const d = dist[k];
    const w = ways[k];
    const relax = (nc, nr) => {
      const nk = keyOf(nc, nr);
      if (dist[nk] < 0) {
        dist[nk] = d + 1;
        ways[nk] = w;
        q[tail++] = nc;
        q[tail++] = nr;
      } else if (dist[nk] === d + 1) {
        ways[nk] = Math.min(cap, ways[nk] + w);
      }
    };
    if (r > 0 && hWall[hIndex(c, r - 1, state.rows)] === 0) relax(c, r - 1);
    if (r < state.rows - 1 && hWall[hIndex(c, r, state.rows)] === 0) relax(c, r + 1);
    if (c > 0 && vWall[vIndex(c - 1, r, state.rows)] === 0) relax(c - 1, r);
    if (c < state.cols - 1 && vWall[vIndex(c, r, state.rows)] === 0) relax(c + 1, r);
  }
  let gd = Infinity;
  for (let c = 0; c < state.cols; c++) {
    if (topWall[c] !== 0) continue;
    const d = dist[keyOf(c, 0)];
    if (d >= 0 && d + 1 < gd) gd = d + 1;
  }
  if (!Number.isFinite(gd)) return 0;
  let count = 0;
  for (let c = 0; c < state.cols; c++) {
    if (topWall[c] !== 0) continue;
    const d = dist[keyOf(c, 0)];
    if (d + 1 === gd) count += ways[keyOf(c, 0)];
  }
  return Math.min(cap, count);
}

/** 结构评估：胜势奖励“更快到达”，并把“出口被关光”视为平局。 */
/** p 附近（列差 ≤3）仍开放的出口数量。 */
function nearExits(state, p) {
  const pc = state.players[p].c;
  let n = 0;
  for (let c = 0; c < state.cols; c++) {
    if (state.topWall[c] === 0 && Math.abs(c - pc) <= 3) n++;
  }
  return n;
}

/**
 * 局面评估（站在 state.turn 的角度）。
 *
 * v2 相比 v1：
 *   - 领先时用连续的速度项代替粗糙的分档，引导搜索找更快的赢法；
 *   - 所有区间都计入「最短路条数」与「近端出口」两个结构项，
 *     因为残局里“能封我几条路”比“我还差几步”更能决定胜负；
 *   - 显式惩罚对手站在终点线（下一步就能出）的局面。
 */
/** 静态竞速：双方沿最短路走子、不加墙时的 W/D/L（M=state.turn 视角）。 */
export function staticRaceResult(state) {
  const me = state.turn;
  const opp = 1 - me;
  const dM = distanceOf(state, me);
  const dO = distanceOf(state, opp);
  if (!Number.isFinite(dM) || !Number.isFinite(dO) || dM <= 0 || dO <= 0) return null;
  const m = dO - dM;
  let p, r;
  if (m >= 0) { p = me; r = m + 1; }
  else { p = opp; r = -m; }
  const firstOnly = state.drawMode === "firstOnly";
  const pIsFirst = state.firstPlayer === undefined ? true : state.firstPlayer === p;
  const draw = firstOnly ? (pIsFirst && r <= state.tolerance) : (r <= state.tolerance);
  if (draw) return "D";
  return p === me ? "W" : "L";
}

export function evalAI(state, opts = {}) {
  if (state.winner !== null) {
    if (state.winner === "draw") return Number(opts.drawScore ?? 0);
    return state.winner === state.turn ? AI_WIN : -AI_WIN;
  }
  const me = state.turn;
  const opp = 1 - me;
  const mp0 = state.players[me], op0 = state.players[opp];
  const meExits = distanceToExitColumns(state, mp0.c, mp0.r);
  const opExits = distanceToExitColumns(state, op0.c, op0.r);
  const dm = meExits.min;
  const dop = opExits.min;
  const exits = countOpenExits(state);
  if (!Number.isFinite(dm) || !Number.isFinite(dop)) {
    if (!Number.isFinite(dm) && !Number.isFinite(dop)) return 0;
    if (!Number.isFinite(dm)) return -AI_WIN / 2;
    return AI_WIN / 2;
  }
  if (exits === 0) return 0;

  const m = dop - dm;
  // 规则 1.3（drawMode=firstOnly）：先手领先 1 手只是平局，后手领先 1 手却是直接取胜
  const firstOnly = state.drawMode === "firstOnly";
  const meIsFirst = state.firstPlayer === undefined ? true : state.firstPlayer === me;

  const ways = pathCount(state, me, 20) - pathCount(state, opp, 20);
  const near = nearExits(state, me) - nearExits(state, opp);
  const doorstep = (dm === 1 ? 120 : 0) - (dop === 1 ? 120 : 0);
  const openPenalty = state.cols - exits;
  const winOpenWeight = Number(opts.winOpenWeight ?? evalWinOpenWeight);
  const exitWeight = Number(opts.exitWeight ?? evalExitWeight);
  let exitEdge = 0;
  if (exitWeight !== 0) {
    let bestEdge = -Infinity;
    for (let c = 0; c < state.cols; c++) {
      if (state.topWall[c] !== 0) continue;
      const da = meExits.byCol[c], db = opExits.byCol[c];
      if (da < 0 || db < 0) continue;
      const e = db - da;
      if (e > bestEdge) bestEdge = e;
    }
    exitEdge = Number.isFinite(bestEdge) ? bestEdge : 0;
  }

  const winning = m >= 2 || (firstOnly && !meIsFirst && m === 1);
  const drawish = m === 1 && !winning;

  let base;
  if (evalRaceMode === "race") {
    const rr = staticRaceResult(state);
    base = rr === "W" ? 6000 : rr === "D" ? -60 : rr === "L" ? -5400 : null;
  }
  if (base === undefined || (evalRaceMode === "race" && base === null)) {
    base = winning ? 6000 : drawish ? -60 : -5400;
  }
  if (winning) {
    // 赢面：优先缩短自己的步数，其次保住路线，不再堆墙
    return base - 18 * dm + winOpenWeight * openPenalty
      + exitWeight * exitEdge
      + Math.min(m, 6) * 25 + 6 * ways + 4 * near + doorstep;
  }
  if (drawish) {
    // 先手只领先 1 手：想赢就必须再拉开，否则只能保平
    return base + 20 * ways + 12 * near - 8 * openPenalty + exitWeight * exitEdge + doorstep;
  }
  // 落后（含均势）：出口越少越可能逼平，差距越大越糟
  return base + 14 * m + 26 * openPenalty + 5 * ways + 6 * near + exitWeight * exitEdge + doorstep;
}

/** 调试：返回 evalAI 的分项，不改变评估语义。 */
export function debugEvalBreakdown(state) {
  const me = state.turn;
  const opp = 1 - me;
  const dm = distanceOf(state, me);
  const dop = distanceOf(state, opp);
  const exits = countOpenExits(state);
  const m = dop - dm;
  const firstOnly = state.drawMode === "firstOnly";
  const meIsFirst = state.firstPlayer === undefined ? true : state.firstPlayer === me;
  const ways = pathCount(state, me, 20) - pathCount(state, opp, 20);
  const near = nearExits(state, me) - nearExits(state, opp);
  const doorstep = (dm === 1 ? 120 : 0) - (dop === 1 ? 120 : 0);
  const openPenalty = state.cols - exits;
  const winning = m >= 2 || (firstOnly && !meIsFirst && m === 1);
  const drawish = m === 1 && !winning;
  return {
    winner: state.winner, turn: me, dm, dop, m, exits, openPenalty,
    firstOnly, meIsFirst, winning, drawish, ways, near, doorstep,
    pathMe: pathCount(state, me, 20), pathOpp: pathCount(state, opp, 20),
    eval: evalAI(state),
  };
}

/** 走法生成：走子 + 对手最短路墙 + （根节点）全墙扫描的高收益墙 + 计划墙。 */
function candidatesAI(state, opts = {}) {
  const me = state.turn;
  const opp = 1 - me;
  const out = [];
  const seen = new Set();
  const add = (a) => {
    const k = a.type === "move" ? `m:${a.dir}` : `w:${a.kind}:${a.c}:${a.r}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(a);
  };
  const mp = state.players[me];
  const op = state.players[opp];
  for (const dir of legalDirs(state, mp.c, mp.r)) add({ type: "move", dir });

  // 只保留真正让对手更慢的墙；不制造“双方一起被拖慢”的无效墙。
  const netWalls = !!opts.netWalls;
  const topWallMinPlies = Number(opts.topWallMinPlies ?? 0);
  const dm0 = netWalls ? distanceToGoal(state, mp.c, mp.r) : 0;
  const dop0 = netWalls ? distanceToGoal(state, op.c, op.r) : 0;
  const wallGain = (w) => {
    const probe = cloneState(state);
    setWall(probe, w.kind, w.c, w.r);
    if (!hasPath(probe, mp.c, mp.r)) return null;
    const dm = distanceToGoal(probe, mp.c, mp.r);
    const dop = distanceToGoal(probe, op.c, op.r);
    if (!Number.isFinite(dm) || !Number.isFinite(dop)) return null;
    return { gainMe: dm - dm0, gainOpp: dop - dop0 };
  };
  const addWall = (w, top = false) => {
    const a = w.type === "wall" ? w : { type: "wall", kind: w.kind, c: w.c, r: w.r };
    if (top && state.plies < topWallMinPlies) return;
    if (wallPlaced(state, a.kind, a.c, a.r)) return;
    if (top && opts.topWallAdmission === "net") {
      // 净收益准入：不自伤最近出口（gainMe<=0）且净收益 >= 1
      if (!netWalls) return;
      const gNet = wallGain(a);
      if (!gNet) return;
      if (gNet.gainMe > 0) return;
      if (gNet.gainOpp - gNet.gainMe < 1) return;
      add(a);
      return;
    }
    if (netWalls) {
      const g = wallGain(a);
      if (!g) return;
      const diff = g.gainOpp - g.gainMe;
      if (top ? diff < 0 : diff <= 0) return;
    }
    add(a);
  };

  for (const w of shortestPathWalls(state, op.c, op.r)) addWall(w, w.kind === "t" || w.kind === "top");

  if (opts.scanAll) {
    const scored = [];
    for (const w of allWallSlots(state.cols, state.rows)) {
      if (wallPlaced(state, w.kind, w.c, w.r)) continue;
      if ((w.kind === "top" || w.kind === "t") && state.plies < topWallMinPlies) continue;
      const probe = cloneState(state);
      setWall(probe, w.kind, w.c, w.r);
      if (!hasPath(probe, mp.c, mp.r)) continue;
      const dm = netWalls ? distanceToGoal(probe, mp.c, mp.r) : 0;
      const dop = distanceToGoal(probe, op.c, op.r);
      if (!Number.isFinite(dop)) continue;
      const gainOpp = dop - dop0;
      const score = netWalls ? gainOpp - (dm - dm0) : gainOpp;
      if (netWalls) {
        const isTop = w.kind === "t" || w.kind === "top";
        if (opts.topWallAdmission === "net" && isTop) {
          if (dm - dm0 > 0) continue;
          if (score < 1) continue;
        } else if (isTop ? score < 0 : score <= 0) continue;
      } else if (gainOpp < 1) continue;
      scored.push([score, { type: "wall", kind: w.kind, c: w.c, r: w.r }]);
    }
    scored.sort((x, y) => y[0] - x[0]);
    for (let i = 0; i < Math.min(opts.scanAll, scored.length); i++) add(scored[i][1]);
  }
  if ((opts.topWalls || marginFor(state, me) <= 0 || opts.topWallAdmission === "net") && state.plies >= topWallMinPlies) {
    const topKind = opts.topWallKind === "top" ? "top" : "t";
    for (let c = 0; c < state.cols; c++) {
      if (state.topWall[c] !== 0) continue;
      const w = { type: "wall", kind: topKind, c, r: 0 };
      if (topKind === "top") addWall(w, true);
      else add(w);
    }
  }
  if (opts.planWall) addWall(opts.planWall);
  return out;
}

/** 排序用：刚走完一方的静态优势。 */
function orderScore(state) {
  return distanceOf(state, state.turn) - distanceOf(state, 1 - state.turn);
}

/**
 * 路由墙候选：在不增加即时距离的墙里，挑「砍掉对手最短路条数最多」的前 N 面。
 * 只在根节点调用，避免搜索内部的高昂开销。
 */
function routeCutCandidates(state, n) {
  const opp = 1 - state.turn;
  const base = pathCount(state, opp, 24);
  const out = [];
  for (const w of allWallSlots(state.cols, state.rows)) {
    if (wallPlaced(state, w.kind, w.c, w.r)) continue;
    const a = { type: "wall", kind: w.kind, c: w.c, r: w.r };
    if (!validateAction(state, a).ok) continue;
    const r = applyAction(state, a);
    if (!r.ok) continue;
    const cut = base - pathCount(r.state, opp, 24);
    if (cut > 0) out.push([cut, a]);
  }
  out.sort((x, y) => y[0] - x[0]);
  return out.slice(0, n).map((x) => x[1]);
}

function actionKeyOf(a) {
  return a.type === "move" ? "m:" + a.dir : "w:" + a.kind + ":" + a.c + ":" + a.r;
}

/** 置换表 key：墙布局 + 双方位置 + 轮次 + 深度。 */
function ttKeyOf(state, depth) {
  const { sig } = wallHash(state);
  const p0 = state.players[0], p1 = state.players[1];
  return sig + "|" + state.turn + "|" + p0.c + "," + p0.r + "," + p1.c + "," + p1.r + "|" + depth;
}

function searchAI(state, depth, alpha, beta, ctx) {
  ctx.nodes++;
  if ((ctx.nodes & 255) === 0 && aiNow() >= ctx.deadline) {
    ctx.abort = true;
    return 0;
  }
  if (state.winner !== null || depth === 0) return ctx.evalFn ? ctx.evalFn(state) : evalAI(state, { drawScore: ctx.drawScore, winOpenWeight: ctx.evalWinOpenWeight, exitWeight: ctx.evalExitWeight });

  const alpha0 = alpha, beta0 = beta;
  const ttKey = ctx.useTT ? ttKeyOf(state, depth) : null;
  if (ttKey) {
    const hit = ctx.tt.get(ttKey);
    if (hit) {
      if (hit.flag === 0) return hit.score;
      if (hit.flag === 1) alpha = Math.max(alpha, hit.score);
      else beta = Math.min(beta, hit.score);
      if (alpha >= beta) return hit.score;
    }
  }

  const cands = candidatesAI(state, ctx.candOpts ?? {});
  const scored = [];
  for (const a of cands) {
    const r = applyAction(state, a);
    if (!r.ok) continue;
    let s = orderScore(r.state);
    if (ctx.useKiller) {
      const ks = ctx.killers[depth] || [];
      if (ks.includes(actionKeyOf(a))) s += 1e7;
    }
    scored.push([s, a, r.state]);
  }
  scored.sort((x, y) => y[0] - x[0]);

  let best = -Infinity;
  let bestAction = null;
  for (const [, a, st] of scored) {
    const v = -searchAI(st, depth - 1, -beta, -alpha, ctx);
    if (ctx.abort) return 0;
    if (v > best) { best = v; bestAction = a; }
    if (best > alpha) alpha = best;
    if (alpha >= beta) {
      if (ctx.useKiller) {
        const ks = ctx.killers[depth] || (ctx.killers[depth] = []);
        const k = actionKeyOf(a);
        if (!ks.includes(k)) { ks.unshift(k); if (ks.length > 4) ks.pop(); }
      }
      break;
    }
  }
  const out = best === -Infinity ? evalAI(state) : best;
  if (ttKey) {
    let flag = 0;
    if (out <= alpha0) flag = 2;
    else if (out >= beta0) flag = 1;
    if (ctx.tt.has(ttKey) || ctx.tt.size < 300000) ctx.tt.set(ttKey, { score: out, flag, action: bestAction });
  }
  return out;
}

/** 迭代加深根搜索。 */
function rootSearch(state, rng, timeMs, maxDepth, opts = {}) {
  const ex = exitAction(state);
  if (ex && (opts.smartExit ? ex.winner === state.turn : true)) return ex.action;

  const me = state.turn;
  const tCand0 = aiNow();
  const cands = candidatesAI(state, { scanAll: 6, ...(opts.candOpts ?? {}) });
  let routeCutAdded = 0;
  if (opts.routeWalls > 0) {
    const seen = new Set(cands.map((a) => (a.type === "move" ? "m:" + a.dir : "w:" + a.kind + ":" + a.c + ":" + a.r)));
    for (const w of routeCutCandidates(state, opts.routeWalls)) {
      const k = "w:" + w.kind + ":" + w.c + ":" + w.r;
      if (seen.has(k)) continue;
      seen.add(k);
      cands.push(w);
      routeCutAdded++;
    }
  }
  // 神经 policy 先验：只补充候选，不改变搜索/评估本身。
  let neuralAdded = 0;
  if (Array.isArray(opts.extraCandidates) && opts.extraCandidates.length) {
    const seen2 = new Set(cands.map((a) => (a.type === "move" ? "m:" + a.dir : "w:" + a.kind + ":" + a.c + ":" + a.r)));
    for (const a of opts.extraCandidates) {
      if (!a || !validateAction(state, a).ok) continue;
      const k = a.type === "move" ? "m:" + a.dir : "w:" + a.kind + ":" + a.c + ":" + a.r;
      if (seen2.has(k)) continue;
      seen2.add(k);
      cands.push(a);
      neuralAdded++;
    }
  }
  // 可选：过滤“只封自己、不拖对手”的净负墙，避免残局自伤。
  let wallFiltered = 0;
  if (opts.wallNetFilter) {
    const me = state.turn;
    const dMe0 = distanceOf(state, me);
    const dOpp0 = distanceOf(state, 1 - me);
    const kept = [];
    for (const a of cands) {
      if (a.type !== "wall") { kept.push(a); continue; }
      const r = applyAction(state, a);
      if (!r.ok) continue;
      const dMe1 = distanceOf(r.state, me);
      const dOpp1 = distanceOf(r.state, 1 - me);
      if (Number.isFinite(dMe0) && Number.isFinite(dMe1) && Number.isFinite(dOpp0) && Number.isFinite(dOpp1)
        && dMe1 > dMe0 && dOpp1 <= dOpp0) {
        wallFiltered++;
        continue;
      }
      kept.push(a);
    }
    cands.length = 0;
    cands.push(...kept);
  }
  // P0 / 封墙对抗层（threatFilter，默认关闭）。
  // 门控：出口数 <= threatFilterMaxExits，或 plies >= threatFilterMinPlies，
  //       或任一方距离 <= threatFilterNearExit（0 = 关闭该条件）。
  let counterAdded = 0;
  let threatFiltered = 0;
  let threatFilterRuns = 0;
  if (opts.threatFilter) {
    const exitsNow = countOpenExits(state);
    const minDist = Math.min(distanceOf(state, 0), distanceOf(state, 1));
    const nearExit = Number(opts.threatFilterNearExit ?? 0);
    const gate = exitsNow <= Number(opts.threatFilterMaxExits ?? 3)
      || state.plies >= Number(opts.threatFilterMinPlies ?? 100)
      || (nearExit > 0 && minDist <= nearExit);
    if (gate) {
      threatFilterRuns++;
      const killerLimit = Number(opts.threatFilterK ?? 8);
      const killers = killerWallCandidates(state, killerLimit);
      const seen = new Set(cands.map(counterKeyOf));
      for (const w of counterWallCandidates(state, { killerLimit, max: Number(opts.counterWallMax ?? 10) })) {
        const k = counterKeyOf(w);
        if (seen.has(k) || !validateAction(state, w).ok) continue;
        seen.add(k);
        cands.push(w);
        counterAdded++;
      }
      if (cands.length) {
        const rank = { win: 2, draw: 1, loss: 0, illegal: -1 };
        const labels = new Map();
        let bestRank = -1;
        for (const a of cands) {
          const lab = twoPlyOutcome(state, a, killers, killerLimit);
          labels.set(counterKeyOf(a), rank[lab] ?? -1);
          if ((rank[lab] ?? -1) > bestRank) bestRank = rank[lab] ?? -1;
        }
        if (bestRank >= 0) {
          const kept = cands.filter((a) => labels.get(counterKeyOf(a)) === bestRank);
          if (kept.length && kept.length < cands.length) {
            threatFiltered = cands.length - kept.length;
            cands.length = 0;
            cands.push(...kept);
          }
        }
      }
    }
  }
  const tCand = aiNow() - tCand0;
  const tOrder0 = aiNow();
  const ordered = [];
  const startWallBias = Number(opts.startWallBias ?? 0);
  const startWallPlies = Number(opts.startWallPlies ?? 0);
  for (const a of cands) {
    const r = applyAction(state, a);
    if (!r.ok) continue;
    let s = orderScore(r.state);
    if (a.type === "move") s += 0.01;
    if (opts.neuralPrior && opts.neuralPrior.size) {
      const pk = a.type === "move" ? "m:" + a.dir : "w:" + a.kind + ":" + a.c + ":" + a.r;
      s += (opts.neuralPrior.get(pk) ?? 0) * Number(opts.neuralPriorWeight ?? 0);
    }
    if (startWallBias && state.plies < startWallPlies && a.type === "wall") {
      if (a.kind === "h" && a.r >= state.rows - 3) s += startWallBias;
      else if (a.kind === "h" && a.r >= state.rows - 6) s += startWallBias * 0.4;
      else if (a.kind === "top") s -= startWallBias;
      else if (a.kind === "h" && a.r <= 2) s -= startWallBias * 0.6;
    }
    ordered.push({ a, st: r.state, score: s });
  }
  if (!ordered.length) return autoMove(state);
  ordered.sort((x, y) => y.score - x.score);
  const tOrder = aiNow() - tOrder0;

  const ctx = {
    deadline: Math.min(aiNow() + Math.max(20, timeMs), (opts.globalDeadline ?? Infinity) - 50),
    nodes: 0,
    abort: false,
    candOpts: opts.candOpts ?? {},
    evalFn: typeof opts.evalFn === "function" ? opts.evalFn : null,
    evalWinOpenWeight: opts.evalWinOpenWeight,
    evalExitWeight: opts.evalExitWeight,
    useTT: !!opts.useTT,
    useKiller: !!opts.useKiller,
    tt: new Map(),
    killers: [],
  };
  const repeatSet = opts.repeatSet;
  const repeatPenalty = Number(opts.repeatPenalty ?? 0);
  const diag = opts.diag || null;
  if (diag) {
    diag.tCandidate = tCand;
    diag.tOrder = tOrder;
    diag.candidateCount = cands.length;
    diag.routeCutAdded = routeCutAdded;
    diag.neuralAdded = neuralAdded;
    diag.neuralPriorSize = opts.neuralPrior ? opts.neuralPrior.size : 0;
    diag.searchedCount = ordered.length;
    diag.threatFilterRuns = threatFilterRuns;
    diag.counterAdded = counterAdded;
    diag.threatFiltered = threatFiltered;
  }
  let best = ordered[0].a;
  let bestScore = -Infinity;

  for (let depth = 1; depth <= maxDepth; depth++) {
    let alpha = -Infinity;
    let localBest = null;
    let localScore = -Infinity;
    for (const item of ordered) {
      let v = -searchAI(item.st, depth - 1, -Infinity, -alpha, ctx);
      if (ctx.abort) break;
      // 两格来回：最近回到过的格子（墙数没变）降权。
      if (repeatSet && repeatPenalty > 0 && item.a.type === "move") {
        const np = item.st.players[me];
        const key = `${np.r * state.cols + np.c}:${item.st.wallsPlaced}`;
        if (repeatSet.has(key)) v -= repeatPenalty;
      }
      if (v > localScore) {
        localScore = v;
        localBest = item.a;
      }
      if (v > alpha) alpha = v;
    }
    if (ctx.abort) break;
    if (localBest) {
      best = localBest;
      bestScore = localScore;
      ordered.sort((x, y) => (x.a === best ? -1 : y.a === best ? 1 : y.score - x.score));
    }
    if (diag) {
      diag.depths = depth;
      diag.score = bestScore;
      diag.nodes = ctx.nodes;
      diag.stop = "depth";
    }
    if (bestScore >= AI_WIN * 0.9) {
      if (diag) diag.stop = "win";
      break;
    }
    if (aiNow() >= ctx.deadline) {
      if (diag) diag.stop = "timeout";
      break;
    }
  }
  if (diag && !diag.stop) diag.stop = "max-depth";
  return best;
}

/* ---------- 锁路计划层 ---------- */

/** 对手一步内的最佳“反切/前进”应手（用于计划模拟）。 */
function bestOpponentAction(state, opp) {
  let best = null;
  let bestScore = -Infinity;
  for (const a of candidatesAI(state, { topWalls: true })) {
    const r = applyAction(state, a);
    if (!r.ok) continue;
    if (r.state.winner === opp) return a;
    let s;
    if (r.state.winner === "draw") s = 5e8;
    else if (r.state.winner !== null) s = -1e9;
    else {
      s = marginFor(r.state, opp);
      if (s <= 0) s += 30 * (r.state.cols - countOpenExits(r.state));
    }
    if (s > bestScore) {
      bestScore = s;
      best = a;
    }
  }
  return best;
}

/** 自适应执行：优先封对手当前列，把对手往缺口赶。 */
function nextPlanWallFor(state, walls, me) {
  const op = state.players[1 - me];
  const remaining = walls.filter((w) => !wallPlaced(state, w.kind, w.c, w.r));
  if (!remaining.length) return null;
  remaining.sort((a, b) => Math.abs(a.c - op.c) - Math.abs(b.c - op.c));
  for (const w of remaining) {
    if (validateAction(state, w).ok) return w;
  }
  return null;
}

/** 模拟“我按计划封墙、对手每步走最优应手”的完整过程（大师旧行为）。 */
function simulatePlanLegacy(state, walls, me) {
  let s = state;
  let placed = 0;
  for (let i = 0; i < walls.length + 2; i++) {
    const w = nextPlanWallFor(s, walls, me);
    if (!w) break;
    placed++;
    const ra = applyAction(s, w);
    if (!ra.ok) return null;
    s = ra.state;
    if (s.winner !== null) break;
    const a = bestOpponentAction(s, 1 - me);
    if (!a) return null;
    const rb = applyAction(s, a);
    if (!rb.ok) return null;
    s = rb.state;
    if (s.winner !== null) break;
  }
  if (!placed) return null;
  if (s.winner === null && walls.some((w) => !wallPlaced(s, w.kind, w.c, w.r))) return null;
  return s;
}

/** BFS：从 (c0,r0) 出发、绕开 avoid 格，是否还能到终点。 */
function hasPathAvoiding(state, c0, r0, ac, ar) {
  const { vWall, hWall, topWall } = state;
  const keyOf = (c, r) => r * state.cols + c;
  const seen = new Uint8Array(state.cols * state.rows);
  const q = [];
  const startK = keyOf(c0, r0);
  seen[startK] = 1;
  q.push(c0, r0);
  for (let head = 0; head < q.length; head += 2) {
    const c = q[head];
    const r = q[head + 1];
    if (r === 0 && topWall[c] === 0) return true;
    const tryCell = (nc, nr) => {
      if (nc === ac && nr === ar) return;
      const k = keyOf(nc, nr);
      if (seen[k]) return;
      seen[k] = 1;
      q.push(nc, nr);
    };
    if (r > 0 && hWall[hIndex(c, r - 1, state.rows)] === 0) tryCell(c, r - 1);
    if (r < state.rows - 1 && hWall[hIndex(c, r, state.rows)] === 0) tryCell(c, r + 1);
    if (c > 0 && vWall[vIndex(c - 1, r, state.rows)] === 0) tryCell(c - 1, r);
    if (c < state.cols - 1 && vWall[vIndex(c, r, state.rows)] === 0) tryCell(c + 1, r);
  }
  return false;
}

/** 对手是否站在我“未来必经之路”上。 */
function opponentOnNecessaryPath(state, me) {
  const p = state.players[me];
  const op = state.players[1 - me];
  if (!hasPath(state, p.c, p.r)) return false;
  return !hasPathAvoiding(state, p.c, p.r, op.c, op.r);
}

/** 自己走一步：合法走子里离终点最近的。 */
function bestProgressMove(state, me) {
  const p = state.players[me];
  let best = null;
  let bestD = Infinity;
  for (const dir of legalDirs(state, p.c, p.r)) {
    const a = { type: "move", dir };
    const r = applyAction(state, a);
    if (!r.ok) continue;
    if (r.state.winner !== null) return a;
    const d = distanceOf(r.state, me);
    if (d < bestD) {
      bestD = d;
      best = a;
    }
  }
  return best;
}

/** 宗师计划一步：会走；软/硬必经路保护；自堵检查。 */
function planStepFor(state, walls, me, opts = {}) {
  const move = bestProgressMove(state, me);
  const w = nextPlanWallFor(state, walls, me);
  const guard = opts.necessaryPathGuard;
  if (w && guard && opponentOnNecessaryPath(state, me)) {
    if (guard === "hard" || (guard === "soft" && planWallNetBad(state, me, w))) {
      return move;
    }
  }
  if (!w) return move;
  const res = applyAction(state, w);
  if (!res.ok) return move;
  const dm0 = distanceOf(state, me);
  const dop0 = distanceOf(state, 1 - me);
  const dm = distanceOf(res.state, me);
  const dop = distanceOf(res.state, 1 - me);
  if (!Number.isFinite(dm) || !Number.isFinite(dop)) return move;
  const gainMe = dm - dm0;
  const gainOpp = dop - dop0;
  if (gainMe > 0 && gainOpp <= gainMe) return move;
  if (dm0 <= 3) return move;
  return w;
}

/** 宗师计划：放墙/自己走交替模拟。 */
function simulatePlanMoves(state, walls, me, opts = {}) {
  let s = state;
  let placed = 0;
  for (let i = 0; i < walls.length * 2 + 6; i++) {
    if (s.winner !== null) break;
    if (s.turn !== me) {
      const a = bestOpponentAction(s, 1 - me);
      if (!a) return null;
      const r = applyAction(s, a);
      if (!r.ok) return null;
      s = r.state;
      continue;
    }
    const step = planStepFor(s, walls, me, opts);
    if (!step) return null;
    const r = applyAction(s, step);
    if (!r.ok) return null;
    if (step.type === "wall") placed++;
    s = r.state;
  }
  if (!placed) return null;
  return s;
}

function simulatePlan(state, walls, me, opts = {}) {
  return opts.planMoves ? simulatePlanMoves(state, walls, me, opts) : simulatePlanLegacy(state, walls, me);
}

/** 生成并评估锁路计划：横排留一个缺口，缺口在离对手最远一侧。 */
function makePlanAI(state, opts = {}) {
  const me = state.turn;
  const opp = 1 - me;
  const my = state.players[me];
  const op = state.players[opp];
  const dm = distanceOf(state, me);
  const dop = distanceOf(state, opp);
  if (!Number.isFinite(dm) || !Number.isFinite(dop)) return null;
  if (countOpenExits(state) < 5) return null;    // 出口快关光时锁路=送平局，必须冲线
  if (dop - dm < 2 || dop - dm > 4) return null; // 只在领先脆弱时锁路；大幅领先直接冲线
  if (dop <= 1) return null;
  if (dm <= 3) return null;                      // 自己已很近，冲线更快
  if (my.r > state.rows - 2) return null;

  let best = null;
  const rows = [];
  if (opts.startPlan && my.r >= state.rows - 4) rows.push(state.rows - 2, state.rows - 3);
  rows.push(my.r, my.r - 1);
  const uniqRows = [...new Set(rows)];
  for (const row of uniqRows) {
    if (row < 1 || row > state.rows - 2) continue;
    if (op.r <= row) continue;
    for (const gap of [0, state.cols - 1, my.c]) {
      const walls = [];
      for (let c = 0; c < state.cols; c++) {
        if (c === gap) continue;
        if (wallPlaced(state, "h", c, row)) continue;
        walls.push({ type: "wall", kind: "h", c, r: row });
      }
      if (!walls.length) continue;
      const sims = [];
      const primary = simulatePlan(state, walls, me, opts);
      if (primary) sims.push(primary);
      // 宗师：如果“会走”的模拟没有计划，回退到大师的旧模拟，保证不丢锁路机会。
      if (opts.planFallback) {
        const legacy = simulatePlanLegacy(state, walls, me);
        if (legacy && legacy !== primary) sims.push(legacy);
      }
      if (!sims.length) continue;
      for (const sim of sims) {
        if (sim.winner === opp) continue;
        const sdm = distanceOf(sim, me);
        const sdo = distanceOf(sim, opp);
        if (!Number.isFinite(sdm) || !Number.isFinite(sdo)) continue;
        if (countOpenExits(sim) === 0) continue;
        const m = sim.winner === "draw" ? 0 : sdo - sdm;
        const netOk = !opts.planWallNet || (sdm - dm <= sdo - dop);
        if (m >= 2 && netOk && (!best || m > best.margin)) {
          best = { row, gap, walls, margin: m, dMe: dm, dOpp: dop, ply: state.plies };
        }
      }
    }
  }
  return best;
}

/** 计划墙是否“损己不划算”：自己变长，且对手没有变得比自己更惨。 */
function planWallNetBad(state, me, w) {
  const opp = 1 - me;
  const res = applyAction(state, w);
  if (!res.ok) return true;
  const dm0 = distanceOf(state, me);
  const dop0 = distanceOf(state, opp);
  const dm = distanceOf(res.state, me);
  const dop = distanceOf(res.state, opp);
  if (!Number.isFinite(dm) || !Number.isFinite(dop)) return true;
  const gainMe = dm - dm0;
  const gainOpp = dop - dop0;
  return gainMe > 0 && gainOpp <= gainMe;
}

/** 构建一个带计划层的 AI。 */
/** 调试：返回当前局面的生成候选（供审计工具使用）。 */
export function debugCandidates(state, opts = {}) {
  return candidatesAI(state, { scanAll: 6, ...opts });
}

/** 调试：某方到终点最短路条数（截断）。 */
export function debugPathCount(state, p, cap = 24) {
  return pathCount(state, p, cap);
}

function createMasterAI({
  timeMs = 1200,
  maxDepth = 6,
  usePlan = true,
  netWalls = false,
  avoidRepeat = false,
  repeatPenalty = 120,
  planMoves = false,
  planWallNet = false,
  planFallback = false,
  necessaryPathGuard = false,
  startWallBias = 0,
  startWallPlies = 0,
  topWallMinPlies = 0,
  topWallKind = "t",
  topWalls = false,
  scanAll = 6,
  startPlan = false,
  endgameDepth = 0,
  routeWalls = 0,
  smartExit = false,
  returnBuffer = 0,
  trace = false,
  pathCache = false,
  pathCacheAudit = false,
  evalRaceMode: raceModeOpt = "legacy",
  neural = null,
  neuralTopK = 8,
  neuralOrderWeight = 0,
  wallNetFilter = false,
  threatFilter = false,
  threatFilterMinPlies = 100,
  threatFilterMaxExits = 3,
  threatFilterNearExit = 0,
  threatFilterK = 8,
  counterWallMax = 10,
  topWallAdmission = "legacy",
  useTT = false,
  useKiller = false,
  evalWinOpenWeight = -20,
  evalExitWeight = 0,
  drawScore = 0,
  evalFn = null,
} = {}) {
  let plan = null;
  let plansUsed = 0;
  let history = [];
  const stats = { plans: 0, planWalls: 0, searches: 0, maxPlies: 0 };
  if (planMoves) stats.planMoves = 0;
  if (necessaryPathGuard) stats.necessaryMoves = 0;

  function choose(state, rng) {
    const me = state.turn;
    const opp = 1 - me;
    const mePos = state.players[me];
    const tStart = aiNow();
    const hardDeadline = tStart + Math.max(50, timeMs);
    const buffer = Math.max(0, Math.min(returnBuffer, Math.max(0, timeMs - 20)));
    const globalDeadline = hardDeadline - buffer;
    if (trace) { M.on = true; resetMetrics(); }
    if (pathCache) enablePathCache(200000, pathCacheAudit);
    const prevRaceMode = evalRaceMode;
    evalRaceMode = raceModeOpt;
    try {

    const exit = exitAction(state);
    const logBase = {
      ply: state.plies,
      turn: me,
      first: state.firstPlayer,
      dMe: distanceOf(state, me),
      dOpp: distanceOf(state, opp),
      exits: countOpenExits(state),
    };
    if (!smartExit) {
      // 旧行为：能越线就立刻越线（可能是平局）
      if (exit) {
        stats.lastLog = { ...logBase, source: "exit", action: exit.action };
        return exit.action;
      }
    }
    if (exit && exit.winner === me) {
      stats.lastLog = { ...logBase, source: "exit-win", action: exit.action };
      return exit.action;
    }
    // 越线只能平：先记下来，搜索若找不到更好的（或会输）就回来取平
    const safeDraw = smartExit && exit && exit.winner === "draw" ? exit.action : null;

    if (avoidRepeat) {
      history.push(`${mePos.r * state.cols + mePos.c}:${state.wallsPlaced}`);
      if (history.length > 12) history.shift();
    }
    const repeatSet = avoidRepeat ? new Set(history.slice(0, -1)) : undefined;

    if (plan) {
      const my = state.players[me];
      const op = state.players[opp];
      const stale =
        op.r <= plan.row ||
        my.r > plan.row + 1 ||
        distanceOf(state, me) > plan.dMe + 2 ||
        state.winner !== null;
      if (stale) {
        plan = null;
      } else if (planMoves) {
        // 宗师：计划生成时已算过，执行期只走一步，避免重复整段模拟。
        const step = planStepFor(state, plan.walls, me, { necessaryPathGuard });
        if (step) {
          if (step.type === "wall" && netWalls && planWallNetBad(state, me, step)) {
            plan = null;
          } else {
            if (step.type === "wall") stats.planWalls++;
            else stats.planMoves++;
            stats.lastLog = { ...logBase, source: "plan", action: step,
              tPlan: aiNow() - tStart, tSearch: 0, tTotal: aiNow() - tStart, depthLast: 0, abort: "plan" };
            return step;
          }
        }
        plan = null;
      } else {
        // 用当前局面重算计划价值；变差就放弃
        const sim = simulatePlan(state, plan.walls, me);
        if (sim && sim.winner !== opp) {
          const sm = distanceOf(sim, me);
          const so = distanceOf(sim, opp);
          const m = sim.winner === "draw" ? 0 : (Number.isFinite(sm) && Number.isFinite(so) ? so - sm : -1);
          if (m >= 2) {
            const w = nextPlanWallFor(state, plan.walls, me);
            if (w && !(netWalls && planWallNetBad(state, me, w))) {
              stats.planWalls++;
              return w;
            }
            plan = null;
          }
        }
        plan = null;
      }
    }

    const planReserve = timeMs >= 1000 ? 500 : 0;
    if (usePlan && plansUsed < 2 && aiNow() < globalDeadline - planReserve) {
      const p = makePlanAI(state, { planMoves, planWallNet, planFallback, necessaryPathGuard, startPlan });
      if (p) {
        plan = p;
        plansUsed++;
        stats.plans++;
        const step = planMoves
          ? planStepFor(state, p.walls, me, { necessaryPathGuard })
          : nextPlanWallFor(state, p.walls, me);
        if (step && !(step.type === "wall" && netWalls && planWallNetBad(state, me, step))) {
          if (step.type === "wall") stats.planWalls++;
          else stats.planMoves++;
          stats.lastLog = { ...logBase, source: "plan-new", action: step,
            tPlan: aiNow() - tStart, tSearch: 0, tTotal: aiNow() - tStart, depthLast: 0, abort: "plan" };
          return step;
        }
        plan = null;
      }
    }

    const searchReserve = timeMs >= 1000 ? 100 : 0;
    if (aiNow() >= globalDeadline - searchReserve) {
      const fallback = autoMove(state) ?? bestProgressMove(state, me) ?? legalActions(state)[0];
      stats.lastLog = { ...logBase, source: "deadline-fallback", action: fallback,
        tPlan: aiNow() - tStart, tSearch: 0, tTotal: aiNow() - tStart, depthLast: 0, abort: "deadline" };
      return fallback;
    }

    const tPlan = aiNow() - tStart;
    stats.searches++;
    const tSearch0 = aiNow();
    const dm = distanceOf(state, me);
    const dop = distanceOf(state, opp);
    const endgame = endgameDepth > 0 &&
      countOpenExits(state) <= 4 &&
      Number.isFinite(dm) && Number.isFinite(dop) &&
      Math.max(dm, dop) <= 5;
    const depth = endgame ? Math.max(maxDepth, endgameDepth) : maxDepth;
    const diag = {};
    let neuralCandidates = [];
    let neuralPrior = null;
    let neuralError = null;
    if (typeof neural === "function") {
      try {
        const ns = neural(state, { topK: neuralTopK });
        neuralCandidates = (ns?.topK ?? []).map((x) => x.action).filter(Boolean);
        neuralPrior = new Map();
        for (const x of ns?.topK ?? []) {
          const a = x.action;
          const k = a.type === "move" ? "m:" + a.dir : "w:" + a.kind + ":" + a.c + ":" + a.r;
          neuralPrior.set(k, x.prob ?? 0);
        }
      } catch (err) {
        neuralError = String(err?.message ?? err);
      }
    }
    const action = rootSearch(state, rng, timeMs, depth, {
      diag,
      extraCandidates: neuralCandidates,
      neuralPrior,
      neuralPriorWeight: neuralOrderWeight,
      wallNetFilter,
      threatFilter,
      threatFilterMinPlies,
      threatFilterMaxExits,
      threatFilterNearExit,
      threatFilterK,
      counterWallMax,
      drawScore,
      evalFn,
      useTT,
      useKiller,
      evalWinOpenWeight,
      evalExitWeight,
      candOpts: { netWalls, topWallMinPlies, topWallKind, topWalls, scanAll, topWallAdmission },
      startWallBias,
      startWallPlies,
      repeatSet,
      repeatPenalty: avoidRepeat ? repeatPenalty : 0,
      routeWalls,
      smartExit,
      globalDeadline,
    });
    // 能越线但只是平：若搜索结果更差，退回安全平局
    if (safeDraw && (diag.score ?? 0) < 0) {
      stats.lastLog = {
        ...logBase, source: "exit-draw-fallback", action: safeDraw, score: diag.score,
      };
      return safeDraw;
    }
    if (necessaryPathGuard && action.type === "wall" && opponentOnNecessaryPath(state, me)) {
      const should = necessaryPathGuard === "hard" || planWallNetBad(state, me, action);
      if (should) {
        const mv = bestProgressMove(state, me);
        if (mv) {
          stats.necessaryMoves++;
          stats.lastLog = { ...logBase, source: "guard", action: mv };
          return mv;
        }
      }
    }
    stats.lastLog = {
      ...logBase,
      source: "search",
      action,
      depth: diag.depths,
      score: diag.score,
      nodes: diag.nodes,
      stop: diag.stop,
      tCandidate: diag.tCandidate ?? 0,
      tOrder: diag.tOrder ?? 0,
      tSearch: aiNow() - tSearch0,
      tTotal: aiNow() - tStart,
      depthLast: diag.depths ?? 0,
      abort: diag.stop,
      candidateCount: diag.candidateCount ?? 0,
      routeCutAdded: diag.routeCutAdded ?? 0,
      neuralAdded: diag.neuralAdded ?? 0,
      neuralPriorSize: diag.neuralPriorSize ?? 0,
      neuralError,
      searchedCount: diag.searchedCount ?? 0,
      selectedSource: "search",
      tPlan,
      returnBuffer: buffer,
      trace: trace ? snapshot() : null,
      pathCache: pathCache ? cacheStats() : null,
    };
    return action;
    } finally {
      if (trace) M.on = false;
      if (pathCache) disablePathCache();
      evalRaceMode = prevRaceMode;
    }
  }

  choose.stats = stats;
  choose.planBudget = () => plansUsed;
  choose.reset = () => {
    plan = null;
    plansUsed = 0;
    history = [];
    stats.plans = 0;
    stats.planWalls = 0;
    stats.searches = 0;
    stats.maxPlies = 0;
    delete stats.lastLog;
    if (planMoves) stats.planMoves = 0;
    if (necessaryPathGuard) stats.necessaryMoves = 0;
  };
  choose.planInfo = () => plan;
  return choose;
}

/**
 * 档位：
 *   easy   偶尔随机
 *   normal 一步贪心
 *   hard   4 层 αβ + 结构评估（不锁路）
 *   master 6 层 αβ + 结构评估 + 锁路计划层
 */


// 调试/自测入口（不参与对局逻辑）

export { createMasterAI, candidatesAI as _candidatesAI, rootSearch as _rootSearch, planWallNetBad as _planWallNetBad, planStepFor as _planStepFor, opponentOnNecessaryPath as _opponentOnNecessaryPath, killerWallCandidates as _killerWallCandidates, counterWallCandidates as _counterWallCandidates, twoPlyOutcome as _twoPlyOutcome };
