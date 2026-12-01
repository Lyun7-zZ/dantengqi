/**
 * ML 试点数据生成：A1 风格自对弈，支持分片并行。
 *
 * 每个分片生成指定 gameIndex 集合；firstPlayer 交替 0/1，保证平衡。
 * 前 6 手随机开局不计入样本；之后双方都走 AI，记录每个局面的 policy/value 样本。
 *
 * 用法：
 *   node tools/ml/gen-selfplay.mjs --games 320 --shards 8 --shard 0 --time-ms 1000 \
 *     --out _extract/ml/selfplay-shard0.jsonl
 */

import { writeFileSync, appendFileSync, readFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { createMasterAI } from "../../src/ai-master.js";
import { createHellConfig } from "../../src/hell-config.js";
import { loadNeuralWeights, neuralActionScores } from "../../src/ai-neural.js";
import { createState, applyAction, validateAction, legalActions, distanceOf } from "../../src/rules.js";
import { encode } from "../rl/actions.mjs";
import { makeRng } from "../../src/ai-random.js";

const ROWS = 12, COLS = 10, CHANNELS = 10, N_ACTIONS = 232, PLY_CAP = 240;
const arg = (name, def) => {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : def;
};
const games = Number(arg("games", 64));
const shards = Number(arg("shards", 1));
const shard = Number(arg("shard", 0));
const timeMs = Number(arg("time-ms", 1000));
const openingPlies = Number(arg("opening-plies", 6));
const seedBase = Number(arg("seed-base", 100000));
const out = arg("out", `_extract/ml/selfplay-${timeMs}ms-shard${shard}.jsonl`);
const routeWalls = Number(arg("route-walls", 6));
const weightsPath = arg("weights", "_extract/ml/bc-small.f32.json");
const neuralTopK = Number(arg("neural-topk", 8));
mkdirSync("_extract/ml", { recursive: true });

function observation(state, side) {
  const board = new Float32Array(CHANNELS * ROWS * COLS);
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
    ? Math.max(0, state.wallLimit[side] - state.wallsUsed[side]) : 30;
  const oppLeft = Number.isFinite(state.wallLimit[1 - side])
    ? Math.max(0, state.wallLimit[1 - side] - state.wallsUsed[1 - side]) : 30;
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

function maskOf(state) {
  const mask = new Uint8Array(N_ACTIONS);
  for (const a of legalActions(state)) {
    if (!validateAction(state, a).ok) continue;
    try { mask[encode(a)] = 1; } catch { /* ignore */ }
  }
  return Array.from(mask);
}

const weights = loadNeuralWeights(readFileSync(weightsPath, "utf8"));
const ai = createMasterAI({
  ...createHellConfig({ timeMs, routeWalls }),
  neural: (state, opts) => neuralActionScores(state, weights, opts),
  neuralTopK,
});
writeFileSync(out, "");
let linesCount = 0;
const stats = { games: 0, skipped: 0, samples: 0, unfinished: 0, results: {} };
let seq = 0;
for (let g = shard; g < games; g += shards) {
  // 同一分片内交替先手；避免 8 个分片时每个分片固定同一先手。
  const firstPlayer = (Math.floor((g - shard) / shards) % 2);
  const seed = seedBase + g;
  const rng = makeRng(seed);
  ai.reset();
  let s = createState(firstPlayer, { drawMode: "firstOnly" });
  // 随机开局，不计入训练样本。
  for (let k = 0; k < openingPlies && s.winner === null; k++) {
    const legal = legalActions(s);
    if (!legal.length) break;
    const a = legal[Math.floor(rng() * legal.length)];
    const r = applyAction(s, a);
    if (!r.ok) break;
    s = r.state;
  }
  if (s.winner !== null) { stats.skipped++; continue; }
  const pending = [];
  let ok = true;
  while (s.winner === null && s.plies < PLY_CAP) {
    const side = s.turn;
    const a = ai(s, rng);
    if (!a || !validateAction(s, a).ok) { ok = false; break; }
    const obs = observation(s, side);
    const mask = maskOf(s);
    const idx = encode(a);
    if (mask[idx] !== 1) { ok = false; break; }
    pending.push({
      gameId: `selfplay-neural-${timeMs}ms-${g}`,
      ply: s.plies, side, firstPlayer: s.firstPlayer,
      board: obs.board, scalars: obs.scalars,
      action: idx, legal: mask,
      source: `selfplay-neural-${timeMs}ms`,
      seed,
    });
    const r = applyAction(s, a);
    if (!r.ok) { ok = false; break; }
    s = r.state;
  }
  if (!ok) { stats.skipped++; continue; }
  if (s.winner === null) { stats.unfinished++; continue; }
  const result = s.winner === "draw" ? "draw" : `p${s.winner}_win`;
  const chunk = [];
  for (const rec of pending) {
    rec.value = s.winner === "draw" ? 0 : s.winner === rec.side ? 1 : -1;
    rec.result = result;
    chunk.push(JSON.stringify(rec));
    stats.samples++;
  }
  if (chunk.length) {
    appendFileSync(out, chunk.join("\n") + "\n");
    linesCount += chunk.length;
  }
  stats.games++;
  stats.results[result] = (stats.results[result] || 0) + 1;
  console.log(`[game ${stats.games}] g=${g} firstPlayer=${firstPlayer} result=${result} plies=${s.plies} samples=${chunk.length} total=${stats.samples}`);
}

const meta = {
  version: "ml-selfplay-v1", games, shards, shard, timeMs, routeWalls,
  openingPlies, seedBase, out, weightsPath, neuralTopK,
  outputSha256: createHash("sha256").update(readFileSync(out)).digest("hex"),
  samplesWritten: linesCount,
  ...stats,
};
writeFileSync(out + ".meta.json", JSON.stringify(meta, null, 1));
console.log(JSON.stringify(meta, null, 1));
