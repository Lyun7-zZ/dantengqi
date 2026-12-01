/**
 * ML 试点数据：把历史 P0 对局（A1 28s 策略）导出成监督学习样本。
 * 注意：这里只是消费历史数据，不是继续做 P0 评测。
 *
 * 输出每行：
 *   { gameId, label, ply, side, firstPlayer, board[1200], scalars[4],
 *     action, legal[232], value, result, source }
 *
 * 用法：
 *   node tools/ml/export-legacy.mjs
 */

import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createState, applyAction, validateAction, legalActions, distanceOf } from "../../src/rules.js";
import { encode } from "../rl/actions.mjs";
import { makeOpenings, replayOpening } from "../p0/lib.mjs";

const ROWS = 12, COLS = 10, C = 10;
const SOURCES = [
  { path: "_extract/p0/q2/games_raw.jsonl", filter: (r) => r.label.startsWith("A1q2-"), source: "q2-a1", openingCount: 55, openingSeed: 9000 },
  { path: "_extract/p0/03_games_raw_A1.jsonl", filter: () => true, source: "a1-extra", openingCount: 10, openingSeed: 9000 },
];
const OUT = "_extract/ml/legacy-a1-bc.jsonl";
const META = "_extract/ml/legacy-a1-bc.meta.json";

function observation(state, side) {
  const board = new Float32Array(C * ROWS * COLS);
  const me = state.players[side];
  const opp = state.players[1 - side];
  board[0 * ROWS * COLS + me.r * COLS + me.c] = 1;
  board[1 * ROWS * COLS + opp.r * COLS + opp.c] = 1;
  for (let c = 0; c < COLS; c++) if (state.topWall[c]) board[2 * ROWS * COLS + c] = 1;
  for (let c = 0; c < COLS - 1; c++) {
    for (let r = 0; r < ROWS; r++) {
      if (state.vWall[c * ROWS + r]) board[3 * ROWS * COLS + r * COLS + c] = 1;
    }
  }
  for (let c = 0; c < COLS; c++) {
    for (let r = 0; r < ROWS - 1; r++) {
      if (state.hWall[c * (ROWS - 1) + r]) board[4 * ROWS * COLS + r * COLS + c] = 1;
    }
  }
  const dm = distanceOf(state, side);
  const dopp = distanceOf(state, 1 - side);
  for (let i = 0; i < ROWS * COLS; i++) {
    board[5 * ROWS * COLS + i] = Math.min(dm / 30, 1);
    board[6 * ROWS * COLS + i] = Math.min(dopp / 30, 1);
    board[7 * ROWS * COLS + i] = state.turn === side ? 1 : 0;
  }
  const ownLeft = Number.isFinite(state.wallLimit[side])
    ? Math.max(0, state.wallLimit[side] - state.wallsUsed[side])
    : 30;
  const oppLeft = Number.isFinite(state.wallLimit[1 - side])
    ? Math.max(0, state.wallLimit[1 - side] - state.wallsUsed[1 - side])
    : 30;
  for (let i = 0; i < ROWS * COLS; i++) {
    board[8 * ROWS * COLS + i] = Math.min(ownLeft / 30, 1);
    board[9 * ROWS * COLS + i] = Math.min(oppLeft / 30, 1);
  }
  return {
    board: Array.from(board),
    scalars: [
      (dopp - dm) / 30,
      side === 0 ? 1 : 0,
      Math.min(state.plies / 240, 1),
      state.firstPlayer === 1 ? 1 : 0,
    ],
  };
}

function legalMask(state) {
  const mask = new Uint8Array(232);
  for (const a of legalActions(state)) {
    if (!validateAction(state, a).ok) continue;
    try { mask[encode(a)] = 1; } catch { /* ignore */ }
  }
  return Array.from(mask);
}

function valueOf(result, side) {
  if (result === "hell_win") return side === 0 ? 1 : -1; // 兼容旧 seat 语义；由调用方覆盖
  if (result === "hell_loss") return side === 0 ? -1 : 1;
  if (result === "draw") return 0;
  return null;
}

mkdirSync("_extract/ml", { recursive: true });
const lines = [];
const stats = { sources: {}, games: 0, samples: 0, skipped: 0, byResult: {}, actions: {} };
const sourceHashes = {};
for (const src of SOURCES) {
  const text = readFileSync(src.path, "utf8");
  sourceHashes[src.path] = createHash("sha256").update(text).digest("hex");
  const srcStats = { games: 0, samples: 0, skipped: 0 };
  const openingMap = new Map(makeOpenings(src.openingCount, src.openingSeed).map((o) => [o.id, o]));
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (!src.filter(row)) continue;
    srcStats.games++;
    stats.games++;
    const seat = row.seat;
    const player = seat; // row.actions[i] 是该座位实际执行的一手
    // 该行的 result 是从 seat 视角：hell_win = seat 赢。
    const finalValue = row.result === "hell_win" ? 1 : row.result === "hell_loss" ? -1 : row.result === "draw" ? 0 : null;
    if (finalValue === null) { srcStats.skipped++; stats.skipped++; continue; }
    const opening = openingMap.get(row.openingId);
    if (!opening) { srcStats.skipped++; stats.skipped++; continue; }
    let s = replayOpening(opening.actions, 0);
    let ok = true;
    for (let i = 0; i < row.actions.length && s.winner === null; i++) {
      const a = row.actions[i];
      if (s.turn === seat) {
        const labelAction = a;
        const legal = validateAction(s, labelAction);
        if (legal.ok) {
          const obs = observation(s, seat);
          const idx = encode(labelAction);
          const legalVec = legalMask(s);
          if (legalVec[idx] !== 1) throw new Error(`mask 不含标签动作: ${src.path} ${row.matchId} ply=${s.plies}`);
          lines.push(JSON.stringify({
            gameId: `${src.source}:${row.matchId}`,
            label: row.label,
            ply: s.plies,
            side: seat,
            firstPlayer: s.firstPlayer,
            board: obs.board,
            scalars: obs.scalars,
            action: idx,
            legal: legalVec,
            value: finalValue,
            result: row.result,
            source: src.source,
          }));
          stats.samples++;
          srcStats.samples++;
          const k = labelAction.type === "move" ? "move" : labelAction.kind;
          stats.actions[k] = (stats.actions[k] || 0) + 1;
        } else {
          srcStats.skipped++;
          stats.skipped++;
        }
      }
      const r = applyAction(s, a);
      if (!r.ok) { ok = false; break; }
      s = r.state;
    }
    if (!ok) { srcStats.skipped++; stats.skipped++; }
    const rk = row.result;
    stats.byResult[rk] = (stats.byResult[rk] || 0) + 1;
  }
  stats.sources[src.source] = srcStats;
}
const body = lines.join("\n") + "\n";
writeFileSync(OUT, body, "utf8");
writeFileSync(META, JSON.stringify({
  version: "ml-legacy-a1-bc-v1",
  rows: ROWS, cols: COLS, channels: C, actions: 232,
  ...stats,
  output: OUT,
  outputSha256: createHash("sha256").update(body).digest("hex"),
  sourceHashes,
}, null, 1));
console.log(`导出 ${stats.samples} 个样本 / ${stats.games} 局；跳过 ${stats.skipped}`);
console.log(JSON.stringify(stats, null, 1));
