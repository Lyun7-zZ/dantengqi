/**
 * 对弈 AI：随机与贪心两档，用于自对弈平衡测试。
 * 后续人机对战的三档 AI 会在此文件继续扩展。
 */

import { applyAction, legalActions, legalDirs, distanceOf, stepTarget, validateAction } from "./rules.js";
import { shortestPathWalls } from "./path.js";
import { createMasterAI } from "./ai-master.js";
import { makeRng, randomAI } from "./ai-random.js";
import { rlAI } from "./ai-rl.js";
import { createHellConfig } from "./hell-config.js";
import { createGrandmasterPlusConfig } from "./plus-config.js";
export { makeRng, randomAI };

/** 可复现的伪随机数（mulberry32）。 */
/** 合法候选：全部走子 + 对手最短路上的墙 + 少量随机墙。 */
function candidateActions(state, rng, extraWalls = 6) {
  const actions = [];
  const mp = state.players[state.turn];
  for (const dir of legalDirs(state, mp.c, mp.r)) {
    actions.push({ type: "move", dir });
  }

  const op = state.players[1 - state.turn];
  const seen = new Set();
  for (const w of shortestPathWalls(state, op.c, op.r)) {
    const k = `${w.kind}:${w.c}:${w.r}`;
    if (seen.has(k)) continue;
    seen.add(k);
    actions.push({ type: "wall", kind: w.kind, c: w.c, r: w.r });
  }

  const legal = legalActions(state).filter((a) => a.type === "wall");
  for (let i = 0; i < extraWalls && legal.length > 0; i++) {
    const w = legal[Math.floor(rng() * legal.length)];
    const k = `${w.kind}:${w.c}:${w.r}`;
    if (seen.has(k)) continue;
    seen.add(k);
    actions.push(w);
  }
  return actions;
}

function staticScore(state, p) {
  return distanceOf(state, 1 - p) - distanceOf(state, p);
}

/**
 * 贪心 AI：
 *   1. 若能直接越线，且结果不是平局，立刻越线；
 *   2. 否则枚举「移动 + 对手最短路上的堵墙 + 少量随机墙」，
 *      以 d(对手) − d(自己) 打分，取最高；
 *   3. 同分时随机。
 */
export function greedyAI(state, rng) {
  return greedyCore(state, rng, 0);
}

/**
 * moveBias > 0 时，在「移动」与「收益相同的墙」之间优先移动。
 * 用来模拟“只在墙能多拖对手一步以上时才封墙”的熟练打法。
 */
function greedyCore(state, rng, moveBias) {
  const me = state.turn;
  const opp = 1 - me;
  const actions = candidateActions(state, rng);

  let best = null;
  let bestScore = -Infinity;
  for (const a of actions) {
    const res = applyAction(state, a);
    if (!res.ok) continue;

    let score;
    if (res.state.winner === me) score = 1e9;
    else if (res.state.winner === "draw") score = 1e8;
    else if (res.state.winner === opp) score = -1e9;
    else score = distanceOf(res.state, opp) - distanceOf(res.state, me);

    score += rng() * 0.01; // 同分随机
    if (a.type === "move") score += moveBias;
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }

  return best ?? randomAI(state, rng);
}

/** 简单：偶尔随手一步，其余按贪心走。 */
export function easyAI(state, rng) {
  return rng() < 0.25 ? randomAI(state, rng) : greedyAI(state, rng);
}

/** 对手一步内的最佳静态收益（用于困难档的一层预判）。 */
function bestReplyScore(state, rng) {
  const p = state.turn;
  let best = -Infinity;
  for (const a of candidateActions(state, rng, 3)) {
    const res = applyAction(state, a);
    if (!res.ok) continue;
    if (res.state.winner === p) return 1e9;
    if (res.state.winner === "draw") {
      best = Math.max(best, 5e8);
      continue;
    }
    const s = staticScore(res.state, p);
    if (s > best) best = s;
  }
  return best === -Infinity ? -1e9 : best;
}

/**
 * 困难：在贪心候选上多看对手一步，取“对手最佳应手之后仍然不亏”的一手。
 */
export function hardAI(state, rng) {
  const me = state.turn;
  const actions = candidateActions(state, rng);
  let best = null;
  let bestScore = -Infinity;

  for (const a of actions) {
    const res = applyAction(state, a);
    if (!res.ok) continue;
    if (res.state.winner === me) return a;

    let score;
    if (res.state.winner === "draw") score = 1e8;
    else score = -bestReplyScore(res.state, rng);

    score += rng() * 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return best ?? greedyAI(state, rng);
}

/** 直接越线（若可），否则返回 null。 */
export function takeWin(state) {
  const p = state.players[state.turn];
  if (p.r !== 0) return null;
  const t = stepTarget(state, p.c, p.r, "up");
  if (!t || !t.exit) return null;
  return { type: "move", dir: "up" };
}


/* ---------------------------------------------------------------- 强 AI */

/**
 * 局面评估（站在 p 的角度，越大越好）。
 *
 * 关键点：必须知道“平局规则”——领先 1 手等于和棋，领先 2 手才算赢。
 * 旧版 AI 只比距离差，所以经常一头撞进平局。
 */
export function evaluate(state, p) {
  const opp = 1 - p;
  const dm = distanceOf(state, p);
  const dopp = distanceOf(state, opp);
  if (!Number.isFinite(dm)) return -1e6;
  if (!Number.isFinite(dopp)) return 1e6;

  const margin = dopp - dm; // 我领先几手
  let score = margin * 100;

  // 平局容差：margin 1 → 到达即和棋；margin 0 → 我先到不了
  if (margin === 1) score -= 130;
  else if (margin === 0) score -= 220;

  // 先手权：轮到谁走，值半手
  score += state.turn === p ? 20 : -20;

  // 近端出口控制
  score += 6 * (nearExits(state, p) - nearExits(state, opp));

  // 残局：离终点越近，出口价值越高
  if (dm <= 4) score += 10 * (nearExits(state, p) - nearExits(state, opp));

  return score;
}

/** 从 p 的当前位置出发、上端仍开放的列数（越多越安全）。 */
function openExits(state, p) {
  let n = 0;
  for (let c = 0; c < state.cols; c++) if (state.topWall[c] === 0) n++;
  return n;
}

/** 走子与封墙的候选集：全部走子 + 对手最短路上的封堵 + 出口封堵 + 少量随机墙。 */
function searchCandidates(state, rng, wallLimit = 20) {
  const me = state.turn;
  const out = [];
  const mp = state.players[me];
  for (const dir of legalDirs(state, mp.c, mp.r)) out.push({ type: "move", dir });

  const op = state.players[1 - me];
  const seen = new Set();
  const push = (w) => {
    const k = `${w.kind}:${w.c}:${w.r}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ type: "wall", kind: w.kind, c: w.c, r: w.r });
  };

  // 1) 堵对手最短路
  for (const w of shortestPathWalls(state, op.c, op.r)) {
    push(w);
    if (out.length >= 4 + wallLimit) break;
  }

  // 2) 对手接近终点时，封他头顶的出口
  if (op.r <= 3) {
    for (let d = -2; d <= 2; d++) {
      const c = op.c + d;
      if (c >= 0 && c < state.cols && state.topWall[c] === 0) push({ kind: "top", c, r: 0 });
    }
  }

  // 3) 少量随机墙，避免候选过窄
  const legal = legalActions(state).filter((a) => a.type === "wall");
  for (let i = 0; i < 5 && legal.length; i++) {
    push(legal[Math.floor(rng() * legal.length)]);
  }
  return out;
}

/** p 附近（列差 ≤3）仍开放的出口数量。 */
function nearExits(state, p) {
  const pc = state.players[p].c;
  let n = 0;
  for (let c = 0; c < state.cols; c++) {
    if (state.topWall[c] === 0 && Math.abs(c - pc) <= 3) n++;
  }
  return n;
}

/** negamax + alpha-beta + 时间预算。 */
function negamax(state, depth, alpha, beta, persp, rng, budget) {
  if (budget.aborted) return 0;
  if ((++budget.nodes & 127) === 0 && Date.now() > budget.deadline) {
    budget.aborted = true;
    return 0;
  }

  if (state.winner !== null) {
    if (state.winner === "draw") return 0;
    return state.winner === persp ? 1e6 - (12 - depth) : -1e6 + (12 - depth);
  }
  if (depth <= 0) return evaluate(state, persp);

  const acts = searchCandidates(state, rng);

  // 先按静态评估排序，提高剪枝效率
  const scored = [];
  for (const a of acts) {
    const res = applyAction(state, a);
    if (!res.ok) continue;
    scored.push({ a, s: evaluate(res.state, persp) });
  }
  scored.sort((x, y) => y.s - x.s);

  let best = -Infinity;
  for (const { a } of scored) {
    const res = applyAction(state, a);
    if (!res.ok) continue;
    const v = -negamax(res.state, depth - 1, -beta, -alpha, 1 - persp, rng, budget);
    if (v > best) best = v;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
    if (budget.aborted) break;
  }
  return best === -Infinity ? evaluate(state, persp) : best;
}

/**
 * 搜索型 AI：迭代加深，在时间预算内尽量搜到更深。
 * 默认 260ms/步，浏览器里体感不到卡顿。
 */
export function makeSearchAI({ timeMs = 260, maxDepth = 7 } = {}) {
  return function searchAI(state, rng) {
    const budget = { deadline: Date.now() + timeMs, nodes: 0, aborted: false };
    let best = null;

    for (let depth = 2; depth <= maxDepth; depth++) {
      const res = searchRoot(state, depth, rng, budget);
      if (budget.aborted || !res.best) break;
      best = res.best;
      if (res.score > 5e5) break; // 找到必胜，不用再深
    }
    return best ?? randomAI(state, rng);
  };
}

function searchRoot(state, depth, rng, budget) {
  const me = state.turn;
  const acts = searchCandidates(state, rng);

  const scored = [];
  for (const a of acts) {
    const res = applyAction(state, a);
    if (!res.ok) continue;
    scored.push({ a, s: evaluate(res.state, me) });
  }
  scored.sort((x, y) => y.s - x.s);

  let best = null;
  let bestScore = -Infinity;
  let alpha = -Infinity;

  for (const { a } of scored) {
    const res = applyAction(state, a);
    if (!res.ok) continue;
    const v = -negamax(res.state, depth - 1, -Infinity, -alpha, 1 - me, rng, budget);
    const score = v + rng() * 0.4;
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
    if (bestScore > alpha) alpha = bestScore;
    if (budget.aborted) break;
  }
  return { best, score: bestScore };
}

/** 普通：贪心 + 平局规则感知（比旧的“看一步”更强）。 */
export function tacticalAI(state, rng) {
  const me = state.turn;
  const acts = searchCandidates(state, rng, 12);

  let best = null;
  let bestScore = -Infinity;
  for (const a of acts) {
    const res = applyAction(state, a);
    if (!res.ok) continue;
    if (res.state.winner === me) return a;

    let score;
    if (res.state.winner === "draw") score = 0;
    else if (res.state.winner === 1 - me) score = -1e6;
    else score = evaluate(res.state, me);

    score += rng() * 0.5;
    if (score > bestScore) {
      bestScore = score;
      best = a;
    }
  }
  return best ?? randomAI(state, rng);
}

export const AI = {
  random: randomAI,
  greedy: greedyAI,
  "greedy-move": (state, rng) => greedyCore(state, rng, 0.6),
  easy: easyAI,
  normal: tacticalAI,
  hard: createMasterAI({ timeMs: 350, maxDepth: 4, usePlan: false }),
  master: createMasterAI({
    timeMs: 1200,
    maxDepth: 6,
    usePlan: true,
    netWalls: true,
    avoidRepeat: true,
    repeatPenalty: 160,
  }),
  // 宗师：以大师计划为底，加入计划走动/回退、必经路保护、
  // 更深收官和更高预算；大师本体参数保持不变。
  grandmaster: createMasterAI({
    timeMs: 3000,
    maxDepth: 7,
    usePlan: true,
    netWalls: true,
    avoidRepeat: true,
    repeatPenalty: 160,
    planMoves: true,
    planFallback: true,
    necessaryPathGuard: "soft",
    endgameDepth: 9,
  }),
  // 宗师+（测试版）：H1+C legacy 冻结配置（routeWalls=6、缓存开启、3s + 100ms）
  grandmasterPlus: createMasterAI(createGrandmasterPlusConfig({ pathCache: true })),
  // AI：正常走 Worker；这里是无 Worker 时的兜底（纯 A1，不加载大模型）
  neural: createMasterAI(createHellConfig({ timeMs: 3000, routeWalls: 6, pathCache: false })),
  // 地狱：长预算版宗师，尽量用满每步时限（同步/Worker 计算，界面不卡）
  // 实验：直接运行强化学习策略（RL2.1 训练结果，仅作实验展示，棋力很弱）
  experiment: rlAI,
  hell: createMasterAI(createHellConfig()),

};
