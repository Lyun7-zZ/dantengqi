/**
 * 用更深/更长的 A1 搜索给已有自对弈样本重新打动作标签（expert iteration）。
 *
 * 输入：selfplay JSONL（含 board/scalars/side/firstPlayer/action/legal/value）。
 * 输出：同格式 JSONL，但 action 换成 teacher 的搜索动作，并保留 originalAction。
 *
 * 用法：
 *   node tools/ml/gen-expert-labels.mjs --input _extract/ml/selfplay-neural-300ms-r2/all.jsonl \
 *     --out _extract/ml/labels-28s.jsonl --shards 8 --shard 0 --time-ms 28000 --stride 50
 */
import { createReadStream, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createMasterAI } from "../../src/ai-master.js";
import { createHellConfig } from "../../src/hell-config.js";
import { createState, validateAction, legalActions, distanceOf } from "../../src/rules.js";
import { encode } from "../rl/actions.mjs";

const ROWS = 12, COLS = 10, N = ROWS * COLS, CHANNELS = 10, N_ACTIONS = 232;
const arg = (name, def) => { const i = process.argv.indexOf("--" + name); return i >= 0 ? process.argv[i + 1] : def; };
const input = arg("input", "_extract/ml/selfplay-neural-300ms-r2/all.jsonl");
const out = arg("out", "_extract/ml/labels-expert.jsonl");
const shards = Number(arg("shards", 1));
const shard = Number(arg("shard", 0));
const limit = Number(arg("limit", 0));
const stride = Number(arg("stride", 1));
const timeMs = Number(arg("time-ms", 28000));
const routeWalls = Number(arg("route-walls", 6));
const seedBase = Number(arg("seed-base", 500000));

/** 从 selfplay 的 10×12 观测反推可搜索状态。 */
function stateFromRecord(rec) {
  const b = rec.board;
  const s = createState(rec.firstPlayer ?? 0, {
    drawMode: "firstOnly", tolerance: 1, wallLimit: Infinity, cols: COLS, rows: ROWS,
  });
  s.turn = rec.side;
  s.plies = rec.ply ?? 0;
  s.players = [{ c: 0, r: ROWS - 1 }, { c: 0, r: ROWS - 1 }];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const i = r * COLS + c;
    if (b[i]) s.players[0] = { c, r };
    if (b[N + i]) s.players[1] = { c, r };
  }
  for (let c = 0; c < COLS; c++) s.topWall[c] = b[2 * N + c] ? 1 : 0;
  for (let c = 0; c < COLS - 1; c++) for (let r = 0; r < ROWS; r++) {
    s.vWall[c * ROWS + r] = b[3 * N + r * COLS + c] ? 1 : 0;
  }
  for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS - 1; r++) {
    s.hWall[c * (ROWS - 1) + r] = b[4 * N + r * COLS + c] ? 1 : 0;
  }
  const own = b[8 * N] ? Math.round(b[8 * N] * 30) : 0;
  const opp = b[9 * N] ? Math.round(b[9 * N] * 30) : 0;
  s.wallsUsed = [own, opp];
  s.wallsPlaced = own + opp;
  s.winner = null;
  return s;
}

const teacher = createMasterAI(createHellConfig({ timeMs, routeWalls, pathCache: false }));
writeFileSync(out, "");
const stats = { scanned: 0, kept: 0, skipped: 0, errors: 0 };
const rl = createInterface({ input: createReadStream(input), crlfDelay: Infinity });
let seq = -1;
for await (const line of rl) {
  if (!line.trim()) continue;
  seq++;
  if (seq % stride !== 0) continue;
  if (Math.floor(seq / stride) % shards !== shard) continue;
  if (limit && stats.kept >= limit) break;
  stats.scanned++;
  let rec;
  try { rec = JSON.parse(line); } catch { stats.skipped++; continue; }
  const s = stateFromRecord(rec);
  // 轻量合法性/一致性检查
  const legal = legalActions(s);
  if (!legal.length || s.winner !== null) { stats.skipped++; continue; }
  let action = null;
  try {
    teacher.reset();
    action = teacher(s, Math.random);
  } catch (err) {
    stats.errors++;
    continue;
  }
  if (!action || !validateAction(s, action).ok) { stats.skipped++; continue; }
  const idx = encode(action);
  if (idx < 0 || idx >= N_ACTIONS) { stats.skipped++; continue; }
  const outRec = {
    ...rec,
    originalAction: rec.action,
    action: idx,
    teacher: `a1-${timeMs}ms`,
    teacherMs: timeMs,
    teacherSource: "expert-labels-v1",
  };
  appendFileSync(out, JSON.stringify(outRec) + "\n");
  stats.kept++;
  if (stats.kept % 20 === 0) console.log(`[expert] kept=${stats.kept} scanned=${stats.scanned} skipped=${stats.skipped} errors=${stats.errors}`);
}
const meta = {
  version: "ml-expert-labels-v1", input, out, shards, shard, stride, timeMs, routeWalls,
  limit, ...stats,
};
writeFileSync(out + ".meta.json", JSON.stringify(meta, null, 1));
console.log(JSON.stringify(meta, null, 1));
