/**
 * ML 评测开局：随机但固定种子，独立于 P0。
 *
 * 设计要点：
 * - 开局 = 从初始局面开始、双方随机走 plies 手的合法前缀；
 * - 每个开局带一个固定 seed，并分别对 firstPlayer=0/1 物化成具体走法，
 *   这样同一先手下、候选方换座位的两格用完全相同的开局，便于配对比较；
 * - 生成阶段会丢弃任何提前终局的候选前缀（换一个派生 seed 重试），保证评测
 *   从非终局局面开始；重复走法也会重新生成，保证开局多样性；
 * - 只使用 src/rules.js + src/ai-random.js 的 makeRng，不读取历史 P0 对局，
 *   不 import tools/p0/lib.mjs，也不记录旧 P0 开局前缀。
 *
 * 用法：
 *   node tools/ml/openings.mjs --count 8 --seed 9000 --plies 6 \
 *     --out _extract/ml/eval/openings-9000.json
 *
 * 不传 --out 时把 JSON 打到 stdout（便于管道/检查）：
 *   node tools/ml/openings.mjs --count 4 --seed 9000 --plies 4
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createState, applyAction, legalActions, validateAction } from "../../src/rules.js";
import { makeRng } from "../../src/ai-random.js";

export const OPENINGS_VERSION = "ml-openings-v1";
export const DEFAULT_OPENING_SEED = 9000;
export const DEFAULT_OPENING_PLIES = 6;
export const DEFAULT_OPENING_COUNT = 8;
export const DEFAULT_MAX_ATTEMPTS = 64;

/**
 * 32-bit 混合：从多个整数派生稳定 seed。
 * 用 FNV-1a 逐字节混入，避免只依赖低位导致相邻编号开局高度相关。
 */
export function mixSeed(...parts) {
  let h = 0x811c9dc5;
  for (const part of parts) {
    const x = Number(part) >>> 0;
    for (let i = 0; i < 4; i++) {
      h ^= (x >>> (i * 8)) & 0xff;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return h >>> 0;
}

/** deriveSeed(base, ...parts) 的语义化包装。 */
export function deriveSeed(base, ...parts) {
  return mixSeed(base, ...parts);
}

/**
 * 在指定先手下物化一个随机开局前缀。
 *
 * @param {0|1} firstPlayer 先手方
 * @param {number} seed 开局 RNG 种子
 * @param {number} plies 期望手数
 * @returns {{moves: Array<object>, state: object, terminal: boolean}}
 *   moves 为实际走出的合法行动；若中途终局或无法继续，terminal/length 会体现。
 */
export function buildOpeningMoves(firstPlayer, seed, plies) {
  const rng = makeRng(seed);
  let state = createState(firstPlayer, { drawMode: "firstOnly" });
  const moves = [];
  for (let i = 0; i < plies; i++) {
    if (state.winner !== null) break;
    // legalActions 只是候选，墙还需要 validateAction 校验（不能封死双方通路）。
    const candidates = [];
    for (const action of legalActions(state)) {
      if (validateAction(state, action).ok) candidates.push(action);
    }
    if (candidates.length === 0) break;
    const action = candidates[Math.floor(rng() * candidates.length)];
    const res = applyAction(state, action);
    if (!res.ok) break;
    moves.push(action);
    state = res.state;
  }
  return { moves, state, terminal: state.winner !== null };
}

/**
 * 生成一批固定种子开局。
 *
 * 每个开局同时包含 firstPlayer=0/1 两套具体走法；两套都必须完整走满 plies 且
 * 不提前终局，否则换派生 seed 重试（确定性）。
 *
 * @returns {Array<{id: string, seed: number, plies: number,
 *   moves: {"0": Array<object>, "1": Array<object>}}>}
 */
export function generateOpenings({
  count = DEFAULT_OPENING_COUNT,
  seed = DEFAULT_OPENING_SEED,
  plies = DEFAULT_OPENING_PLIES,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
} = {}) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`count 必须是正整数，收到 ${count}`);
  if (!Number.isInteger(plies) || plies < 0) throw new Error(`plies 必须是非负整数，收到 ${plies}`);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error(`maxAttempts 必须是正整数，收到 ${maxAttempts}`);

  const out = [];
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    let chosen = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const openingSeed = deriveSeed(seed, i, attempt);
      const movesByFirst = {};
      let ok = true;
      for (const fp of [0, 1]) {
        const { moves, terminal } = buildOpeningMoves(fp, openingSeed, plies);
        if (terminal || moves.length !== plies) {
          ok = false;
          break;
        }
        movesByFirst[fp] = moves;
      }
      if (!ok) continue;
      const key = `${JSON.stringify(movesByFirst[0])}|${JSON.stringify(movesByFirst[1])}`;
      if (seen.has(key)) continue;
      seen.add(key);
      chosen = {
        id: `op-${seed}-${String(i).padStart(4, "0")}`,
        seed: openingSeed,
        plies,
        moves: { 0: movesByFirst[0], 1: movesByFirst[1] },
      };
      break;
    }
    if (!chosen) {
      throw new Error(
        `无法生成安全开局 #${i}（seed=${seed}, plies=${plies}, maxAttempts=${maxAttempts}）。` +
        `请减小 --plies 或换 --seed。`,
      );
    }
    out.push(chosen);
  }
  return out;
}

/** 生成可直接写盘/传阅的开局文档。 */
export function generateOpeningsDoc({
  count = DEFAULT_OPENING_COUNT,
  seed = DEFAULT_OPENING_SEED,
  plies = DEFAULT_OPENING_PLIES,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
} = {}) {
  const openings = generateOpenings({ count, seed, plies, maxAttempts });
  return {
    version: OPENINGS_VERSION,
    seed,
    plies,
    count: openings.length,
    openings,
  };
}

/** 写开局文件（自动建目录）。返回写入路径。 */
export function writeOpeningsFile(path, doc) {
  const abs = resolve(path);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, JSON.stringify(doc, null, 2) + "\n");
  return path;
}

function normalizeOpening(raw, index) {
  if (!raw || typeof raw !== "object") throw new Error(`开局 #${index} 不是对象`);
  const id = typeof raw.id === "string" && raw.id ? raw.id : `op-${index}`;
  let moves = raw.moves ?? raw.movesByFirstPlayer;
  if (Array.isArray(moves)) {
    // 兼容旧/手写格式：同一前缀用于先手 0 和 1。
    moves = { 0: moves, 1: moves };
  }
  if (!moves || typeof moves !== "object") throw new Error(`开局 ${id} 缺少 moves`);
  const m0 = moves["0"] ?? moves[0];
  const m1 = moves["1"] ?? moves[1];
  if (!Array.isArray(m0) || !Array.isArray(m1)) {
    throw new Error(`开局 ${id} 需要 moves["0"] 与 moves["1"] 两个行动数组`);
  }
  return {
    id,
    seed: Number.isInteger(raw.seed) ? raw.seed : null,
    plies: Number.isInteger(raw.plies) ? raw.plies : m0.length,
    moves: { 0: m0, 1: m1 },
  };
}

/**
 * 读取开局文件：支持
 *   - {version, openings:[...]}
 *   - [{...}, {...}]
 *   - JSONL（每行一个开局对象）
 */
export function loadOpenings(path) {
  const text = readFileSync(path, "utf8");
  const sha256 = createHash("sha256").update(text).digest("hex");
  const trimmed = text.trim();
  if (!trimmed) throw new Error(`开局文件为空：${path}`);

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split("\n").filter((line) => line.trim());
    parsed = { openings: lines.map((line, i) => {
      try {
        return JSON.parse(line);
      } catch (err) {
        throw new Error(`开局 JSONL 第 ${i + 1} 行解析失败：${err.message}`);
      }
    }) };
  }

  const rawList = Array.isArray(parsed) ? parsed : parsed?.openings;
  if (!Array.isArray(rawList) || rawList.length === 0) {
    throw new Error(`开局文件里没有 openings 列表：${path}`);
  }
  const openings = rawList.map((raw, i) => normalizeOpening(raw, i));
  return {
    openings,
    source: "file",
    file: path,
    sha256,
    seed: Number.isInteger(parsed?.seed) ? parsed.seed : null,
    plies: Number.isInteger(parsed?.plies) ? parsed.plies : null,
  };
}

/* ---------------- CLI ---------------- */

function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fileURLToPath(import.meta.url) === resolve(entry);
  } catch {
    return false;
  }
}

function cliArg(name, fallback) {
  const flag = `--${name}`;
  const i = process.argv.indexOf(flag);
  if (i < 0) return fallback;
  const next = process.argv[i + 1];
  if (next === undefined || next.startsWith("--")) throw new Error(`${flag} 需要一个值`);
  return next;
}

function cliInt(name, fallback) {
  const raw = cliArg(name, undefined);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`--${name} 需要整数，收到 ${raw}`);
  return n;
}

function printHelp() {
  console.log(`ML 评测开局生成器（独立于 P0）

用法：
  node tools/ml/openings.mjs [选项]

选项：
  --count <n>    开局数量（默认 ${DEFAULT_OPENING_COUNT}）
  --seed <n>     开局种子（默认 ${DEFAULT_OPENING_SEED}）
  --plies <n>    每个开局的随机手数（默认 ${DEFAULT_OPENING_PLIES}）
  --out <file>   输出 JSON 路径；省略则打印到 stdout
  --help         显示本帮助

输出格式：{version, seed, plies, count, openings:[{id, seed, plies, moves:{"0":[...],"1":[...]}}]}`);
}

function main() {
  if (process.argv.includes("--help")) {
    printHelp();
    return;
  }
  const count = cliInt("count", DEFAULT_OPENING_COUNT);
  const seed = cliInt("seed", DEFAULT_OPENING_SEED);
  const plies = cliInt("plies", DEFAULT_OPENING_PLIES);
  const out = cliArg("out", undefined);
  const doc = generateOpeningsDoc({ count, seed, plies });
  if (!out) {
    process.stdout.write(JSON.stringify(doc, null, 2) + "\n");
    return;
  }
  writeOpeningsFile(out, doc);
  console.log(`已写入 ${doc.count} 个开局：${out}（seed=${seed}, plies=${plies}）`);
}

if (isMain()) {
  try {
    main();
  } catch (err) {
    console.error(`生成开局失败：${err?.message ?? err}`);
    process.exitCode = 1;
  }
}
