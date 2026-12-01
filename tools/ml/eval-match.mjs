/**
 * ML 候选 AI 评测（独立于 P0）：平衡四格配对赛。
 *
 * 目标：
 * - 每个候选都要在「firstPlayer=0/1 × 候选方座位=0/1」四格上均衡受测，
 *   每格局数相同，避免先手优势/座位偏差污染结论；
 * - 开局用固定种子的随机合法前缀（tools/ml/openings.mjs 生成），同一先手下
 *   候选方换座位的两格共享完全相同的开局，形成配对比较；
 * - 双方 AI 与每步预算都可配置：先支持 createMasterAI 的 master/grandmaster/hell
 *   三档配置，同时保留 neural agent 工厂接口（见 README-eval.md）；
 * - 输出每局 raw JSONL + 汇总 JSON：总体 / 分先手 / 分座位 / 四格 W/D/L/U、
 *   score 与 bootstrap 95% CI；
 * - 提供 proxy（代理预算，快速迭代）与 formal（正式预算，ML gate 口径）两套预设，
 *   显式 --hell-ms / --opp-ms 可覆盖预设。
 *
 * 与 P0 的关系：只复用规则内核与现有 AI 实现，不 import tools/p0/lib.mjs，
 * 不读取/生成旧 P0 开局前缀。
 *
 * 用法（详见 tools/ml/README-eval.md）：
 *   node tools/ml/eval-match.mjs --budget proxy --games-per-cell 2 \
 *     --openings _extract/ml/eval/openings-9000.json --label smoke
 *   node tools/ml/eval-match.mjs --budget formal --dry-run
 */

import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

import { createState, applyAction, validateAction } from "../../src/rules.js";
import { makeRng, randomAI } from "../../src/ai-random.js";
import { createMasterAI } from "../../src/ai-master.js";
import { createHellConfig, configHash } from "../../src/hell-config.js";
import { createGrandmasterPlusConfig } from "../../src/plus-config.js";
import { createGrandmasterConfig } from "../../src/plus-config.js";
import {
  DEFAULT_OPENING_COUNT,
  DEFAULT_OPENING_PLIES,
  DEFAULT_OPENING_SEED,
  deriveSeed,
  generateOpeningsDoc,
  loadOpenings,
  mixSeed,
} from "./openings.mjs";

export const EVAL_VERSION = "ml-eval-v1";
export const GAME_VERSION = "ml-eval-game-v1";
/** 规则约束：必须使用 firstOnly 平局模式。 */
export const DRAW_MODE = "firstOnly";

/** 预算预设。显式 --hell-ms / --opp-ms 会覆盖这里的时间预算。 */
export const BUDGET_PRESETS = {
  proxy: {
    description: "代理预算：小样本 + 低时限，用于日常快速迭代",
    gamesPerCell: 2,
    maxPlies: 240,
    openingCount: DEFAULT_OPENING_COUNT,
    candidateMs: 150,
    opponentMs: 150,
    bootstrap: 1000,
  },
  formal: {
    description: "正式预算：ML gate 口径（候选约 3s vs 地狱 28s），耗时长",
    gamesPerCell: 1,
    maxPlies: 400,
    openingCount: 16,
    candidateMs: 3000,
    opponentMs: 28000,
    bootstrap: 2000,
  },
};

/**
 * 内置手写 AI 配置。与 src/ai.js 里 AI.master / AI.grandmaster / AI.hell 保持一致；
 * 本工具不修改 ai*.js，只按配置工厂重建「每局全新实例」，避免计划/历史跨局泄漏。
 */
export const AGENT_CONFIGS = {
  master: () => ({
    timeMs: 1200,
    maxDepth: 6,
    usePlan: true,
    netWalls: true,
    avoidRepeat: true,
    repeatPenalty: 160,
  }),
  grandmaster: () => createGrandmasterConfig(),
  hell: () => createHellConfig(),
  grandmasterPlus: () => createGrandmasterPlusConfig(),
  grandmasterplus: () => createGrandmasterPlusConfig(),
};

export const AGENT_NAMES = ["master", "grandmaster", "grandmasterplus", "hell", "random", "neural"];
export const DEFAULT_NEURAL_MODULE = new URL("../../src/ai-neural.js", import.meta.url).href;

/* ---------------- agent 工厂 ---------------- */

/** 解析 agent 规格：master / grandmaster / hell / random / neural[:weightsPath]。 */
export function parseAgentSpec(spec) {
  const text = String(spec ?? "").trim();
  if (!text) throw new Error("agent 名称不能为空");
  const colon = text.indexOf(":");
  const name = (colon >= 0 ? text.slice(0, colon) : text).toLowerCase();
  const rest = colon >= 0 ? text.slice(colon + 1) : "";
  if (!AGENT_NAMES.includes(name)) {
    throw new Error(`未知 agent「${spec}」（可用：${AGENT_NAMES.join(" / ")}）`);
  }
  return { name, weightsPath: name === "neural" && rest ? rest : null };
}

/**
 * 预留 neural agent 工厂接口。
 *
 * 支持两种模块契约，均可通过 --neural-module 指向别的模块做临时实验：
 *   A) src/ai-neural.js 导出 createNeuralAgent(options)：
 *      options = { weightsPath, timeMs, role: "candidate"|"opponent", seed }，
 *      返回 (state, rng) => action（可选带 .reset()/.stats）。这是推荐契约。
 *   B) 若模块只导出 createNeuralAI(weights, options)（task-2 当前实现风格），
 *      则自动从 weightsPath/--weights 读取 JSON 权重后调用 createNeuralAI。
 */
async function createNeuralAgent({ weightsPath, timeMs, role, seed, modulePath }) {
  const href = modulePath ? pathToFileURL(resolve(modulePath)).href : DEFAULT_NEURAL_MODULE;
  let mod;
  try {
    mod = await import(href);
  } catch (err) {
    throw new Error(
      `neural agent 无法加载「${modulePath ?? "src/ai-neural.js"}」：${err?.message ?? err}。` +
      `该模块由 task-2 交付，接口见 tools/ml/README-eval.md。`,
    );
  }

  // 契约 A：createNeuralAgent(options) / default 工厂。
  const factory = mod.createNeuralAgent ?? (typeof mod.default === "function" ? mod.default : null);
  if (factory) {
    const agent = await factory({ weightsPath, timeMs, role, seed });
    if (typeof agent !== "function") {
      throw new Error("createNeuralAgent(options) 必须返回 (state, rng) => action 函数");
    }
    return agent;
  }

  // 契约 B：createNeuralAI(weights, options)，权重由本工具读入。
  if (typeof mod.createNeuralAI === "function") {
    if (!weightsPath) {
      throw new Error("neural agent 必须提供权重：用 --weights <weights.json> 或 neural:<weights.json>");
    }
    let weights;
    try {
      weights = JSON.parse(readFileSync(weightsPath, "utf8"));
    } catch (err) {
      throw new Error(
        `神经权重读取失败「${weightsPath}」：${err?.message ?? err}（先运行 tools/ml/export-weights.py 导出权重）`,
      );
    }
    const agent = mod.createNeuralAI(weights, {});
    if (typeof agent !== "function") {
      throw new Error("createNeuralAI(weights, options) 必须返回 (state, rng) => action 函数");
    }
    return agent;
  }

  throw new Error(
    "neural 模块必须导出 createNeuralAgent(options)、default 工厂或 createNeuralAI(weights, options)",
  );
}

/**
 * 创建一个「本局专用」agent 实例。
 * @param {string} spec master / grandmaster / hell / random / neural[:weights]
 */
export async function createAgent(spec, {
  timeMs,
  role = "candidate",
  seed = null,
  neuralModule = null,
  weightsPath = null,
} = {}) {
  const parsed = parseAgentSpec(spec);
  if (parsed.name === "random") {
    const agent = (state, rng) => randomAI(state, rng);
    agent.agentName = "random";
    agent.timeMs = null;
    return agent;
  }
  if (parsed.name === "neural") {
    return createNeuralAgent({
      weightsPath: parsed.weightsPath ?? weightsPath,
      timeMs,
      role,
      seed,
      modulePath: neuralModule,
    });
  }
  const config = { ...AGENT_CONFIGS[parsed.name]() };
  if (Number.isFinite(timeMs)) config.timeMs = timeMs;
  const agent = createMasterAI(config);
  agent.agentName = parsed.name;
  agent.agentConfig = config;
  agent.configHash = configHash(config);
  agent.timeMs = config.timeMs;
  return agent;
}

/* ---------------- 小工具 ---------------- */

function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fileURLToPath(import.meta.url) === resolve(entry);
  } catch {
    return false;
  }
}

function hashText(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function round4(x) {
  return Math.round(x * 10000) / 10000;
}

function sanitizeLabel(text) {
  return String(text).replace(/[\\/:*?"<>|\s]+/g, "-");
}

/* ---------------- 参数解析 ---------------- */

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) throw new Error(`无法识别的参数：${token}`);
    const eq = token.indexOf("=");
    if (eq >= 0) {
      args[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      args[name] = true;
    } else {
      args[name] = next;
      i++;
    }
  }
  return args;
}

function intArg(args, names, fallback, { min } = {}) {
  for (const name of names) {
    if (args[name] === undefined) continue;
    const raw = args[name];
    const n = Number(raw);
    if (!Number.isInteger(n)) throw new Error(`--${name} 需要整数，收到 ${raw}`);
    if (min !== undefined && n < min) throw new Error(`--${name} 不能小于 ${min}，收到 ${n}`);
    return n;
  }
  return fallback;
}

/**
 * 把原始 argv 解析成完整运行配置（不落盘、不对局）。
 * @returns {object} {help} 或完整 opts
 */
export function resolveRunOptions(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) return { help: true };

  const budgetName = String(args.budget ?? "proxy").toLowerCase();
  const preset = BUDGET_PRESETS[budgetName];
  if (!preset) {
    throw new Error(`未知 --budget「${args.budget}」（可用：${Object.keys(BUDGET_PRESETS).join(" / ")}）`);
  }

  const candidateSpec = String(args.candidate ?? "hell");
  const opponentSpec = String(args.opponent ?? "master");
  parseAgentSpec(candidateSpec);
  parseAgentSpec(opponentSpec);

  let gamesPerCell;
  if (args.games !== undefined && args["games-per-cell"] !== undefined) {
    throw new Error("--games 与 --games-per-cell 只能二选一");
  }
  if (args.games !== undefined) {
    const total = intArg(args, ["games"], undefined, { min: 4 });
    if (total % 4 !== 0) throw new Error(`--games 必须是 4 的倍数（四格均衡），收到 ${total}`);
    gamesPerCell = total / 4;
  } else {
    gamesPerCell = intArg(args, ["games-per-cell"], preset.gamesPerCell, { min: 1 });
  }

  const candidateMs = intArg(args, ["hell-ms", "candidate-ms"], preset.candidateMs, { min: 1 });
  const opponentMs = intArg(args, ["opp-ms", "opponent-ms"], preset.opponentMs, { min: 1 });
  const maxPlies = intArg(args, ["max-plies"], preset.maxPlies, { min: 1 });
  const bootstrap = intArg(args, ["bootstrap"], preset.bootstrap, { min: 0 });

  let openingFile = null;
  let openingCount = intArg(args, ["opening-count"], preset.openingCount, { min: 1 });
  let openingCountExplicit = args["opening-count"] !== undefined;
  if (args.openings !== undefined) {
    const raw = String(args.openings);
    if (/^\d+$/.test(raw)) {
      openingCount = intArg(args, ["openings"], openingCount, { min: 1 });
      openingCountExplicit = true;
    } else {
      openingFile = raw;
    }
  }
  const openingSeed = intArg(args, ["opening-seed"], DEFAULT_OPENING_SEED);
  const openingPlies = intArg(args, ["opening-plies"], DEFAULT_OPENING_PLIES, { min: 0 });

  const label = sanitizeLabel(args.label ?? `${candidateSpec}-vs-${opponentSpec}`);
  const out = String(args.out ?? `_extract/ml/eval/${label}-${budgetName}.jsonl`);
  const summaryPath = out.endsWith(".jsonl")
    ? `${out.slice(0, -".jsonl".length)}.summary.json`
    : `${out}.summary.json`;

  return {
    budget: budgetName,
    preset,
    candidateSpec,
    opponentSpec,
    candidateMs,
    opponentMs,
    gamesPerCell,
    totalGames: gamesPerCell * 4,
    maxPlies,
    bootstrap,
    openingFile,
    openingCount,
    openingCountExplicit,
    openingSeed,
    openingPlies,
    label,
    out,
    summaryPath,
    saveMoves: !args["no-moves"],
    weights: args.weights === undefined ? null : String(args.weights),
    neuralModule: args["neural-module"] === undefined ? null : String(args["neural-module"]),
    dryRun: Boolean(args["dry-run"]),
  };
}

/* ---------------- 开局装载 ---------------- */

export function resolveOpenings(opts) {
  if (opts.openingFile) {
    const loaded = loadOpenings(opts.openingFile);
    return {
      openings: loaded.openings,
      source: "file",
      file: loaded.file,
      sha256: loaded.sha256,
      seed: loaded.seed,
      plies: loaded.plies,
      count: loaded.openings.length,
    };
  }
  const doc = generateOpeningsDoc({
    count: opts.openingCount,
    seed: opts.openingSeed,
    plies: opts.openingPlies,
  });
  return {
    openings: doc.openings,
    source: "generated",
    file: null,
    sha256: createHash("sha256").update(JSON.stringify(doc.openings)).digest("hex"),
    seed: doc.seed,
    plies: doc.plies,
    count: doc.openings.length,
  };
}

/* ---------------- 单局 ---------------- */

function agentInfo(spec, agent, timeMs) {
  return {
    spec: String(spec),
    name: parseAgentSpec(spec).name,
    timeMs,
    configHash: agent?.configHash ?? null,
    config: agent?.agentConfig ?? null,
  };
}

/** 跑一局，返回 raw 记录；AI 异常/非法行动会记 U + error，不中断整轮评测。 */
export async function playGame({
  opts,
  opening,
  openingsInfo,
  cell,
  round,
  index,
  gameSeed,
}) {
  const t0 = performance.now();
  const candidate = await createAgent(opts.candidateSpec, {
    timeMs: opts.candidateMs,
    role: "candidate",
    seed: gameSeed,
    neuralModule: opts.neuralModule,
    weightsPath: opts.weights,
  });
  const opponent = await createAgent(opts.opponentSpec, {
    timeMs: opts.opponentMs,
    role: "opponent",
    seed: gameSeed,
    neuralModule: opts.neuralModule,
    weightsPath: opts.weights,
  });

  const bySeat = [null, null];
  bySeat[cell.aiSeat] = candidate;
  bySeat[1 - cell.aiSeat] = opponent;

  const rng = makeRng(gameSeed);
  const moves = [];
  const errors = [];
  let state = createState(cell.firstPlayer, { drawMode: DRAW_MODE });

  // 开局：固定种子随机前缀已在 openings.mjs 里物化为具体行动，此处只 apply。
  const openingMoves = opening.moves[String(cell.firstPlayer)] ?? opening.moves[cell.firstPlayer] ?? [];
  let openingApplied = 0;
  for (const action of openingMoves) {
    const res = applyAction(state, action);
    if (!res.ok) {
      errors.push(`第 ${openingApplied + 1} 步开局行动非法：${JSON.stringify(action)}（${res.error}）`);
      break;
    }
    state = res.state;
    moves.push(action);
    openingApplied++;
  }
  const openingTerminal = state.winner !== null;
  if (!errors.length && openingTerminal) {
    errors.push("开局结束后局面已终局，本局记为 U");
  }

  if (!errors.length) {
    while (state.winner === null && state.plies < opts.maxPlies) {
      const side = state.turn;
      const agent = bySeat[side];
      let action;
      try {
        action = agent(state, rng);
      } catch (err) {
        errors.push(`AI 抛错（seat=${side}, ply=${state.plies}）：${err?.message ?? err}`);
        break;
      }
      if (!action) {
        errors.push(`AI 返回空行动（seat=${side}, ply=${state.plies}）`);
        break;
      }
      const check = validateAction(state, action);
      if (!check.ok) {
        errors.push(`AI 返回非法行动（seat=${side}, ply=${state.plies}）：${JSON.stringify(action)}（${check.error}）`);
        break;
      }
      const res = applyAction(state, action);
      if (!res.ok) {
        errors.push(`应用行动失败（seat=${side}, ply=${state.plies}）：${JSON.stringify(action)}（${res.error}）`);
        break;
      }
      state = res.state;
      moves.push(action);
    }
  }

  const winner = state.winner;
  const result = errors.length
    ? "U"
    : winner === null
      ? "U"
      : winner === "draw"
        ? "D"
        : winner === cell.aiSeat
          ? "W"
          : "L";

  const record = {
    version: GAME_VERSION,
    gameId: `${opts.label}-r${round}-fp${cell.firstPlayer}-ai${cell.aiSeat}-${opening.id}`,
    label: opts.label,
    budget: opts.budget,
    index,
    round,
    firstPlayer: cell.firstPlayer,
    aiSeat: cell.aiSeat,
    opponentSeat: 1 - cell.aiSeat,
    candidate: agentInfo(opts.candidateSpec, candidate, opts.candidateMs),
    opponent: agentInfo(opts.opponentSpec, opponent, opts.opponentMs),
    opening: {
      id: opening.id,
      seed: opening.seed ?? null,
      plies: openingApplied,
      source: openingsInfo.source,
    },
    seed: gameSeed,
    maxPlies: opts.maxPlies,
    drawMode: DRAW_MODE,
    winner,
    result,
    plies: state.plies,
    openingTerminal,
    error: errors.length ? errors.join("; ") : null,
    durationMs: Math.round(performance.now() - t0),
  };
  if (opts.saveMoves) record.moves = moves;
  return record;
}

/* ---------------- 汇总 / bootstrap ---------------- */

/**
 * 对已完成对局做 bootstrap 重采样，返回 score 的 95% 百分位 CI。
 * @param {number[]} results 每局候选方得分（W=1 / D=0.5 / L=0），不含 U
 */
export function bootstrapScoreCi(results, resamples = 2000, seed = 0xB007) {
  const n = results.length;
  if (n === 0 || !Number.isFinite(resamples) || resamples <= 0) return [null, null];
  const rng = makeRng(seed >>> 0);
  const means = new Float64Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += results[Math.floor(rng() * n)];
    means[b] = sum / n;
  }
  const sorted = Array.from(means).sort((a, b) => a - b);
  const lo = sorted[Math.floor(0.025 * (resamples - 1))];
  const hi = sorted[Math.ceil(0.975 * (resamples - 1))];
  return [round4(lo), round4(hi)];
}

function statsFor(games, { bootstrap, seed }) {
  let w = 0;
  let d = 0;
  let l = 0;
  let u = 0;
  const completedScores = [];
  for (const game of games) {
    if (game.result === "W") {
      w++;
      completedScores.push(1);
    } else if (game.result === "D") {
      d++;
      completedScores.push(0.5);
    } else if (game.result === "L") {
      l++;
      completedScores.push(0);
    } else {
      u++;
    }
  }
  const completed = w + d + l;
  const score = completed ? (w + 0.5 * d) / completed : null;
  const ci95 = completed ? bootstrapScoreCi(completedScores, bootstrap, seed) : [null, null];
  const total = games.length || 1;
  return {
    games: games.length,
    completed,
    w,
    d,
    l,
    u,
    score: score === null ? null : round4(score),
    ci95,
    rates: {
      w: round4(w / total),
      d: round4(d / total),
      l: round4(l / total),
      u: round4(u / total),
    },
  };
}

function gameScore(game) {
  if (game.result === "W") return 1;
  if (game.result === "D") return 0.5;
  return 0;
}

function buildSummary({ opts, openingsInfo, games, elapsedMs }) {
  const byFirstPlayer = {
    0: games.filter((g) => g.firstPlayer === 0),
    1: games.filter((g) => g.firstPlayer === 1),
  };
  const byAiSeat = {
    0: games.filter((g) => g.aiSeat === 0),
    1: games.filter((g) => g.aiSeat === 1),
  };
  const cells = [];
  for (const firstPlayer of [0, 1]) {
    for (const aiSeat of [0, 1]) {
      const cellGames = games.filter((g) => g.firstPlayer === firstPlayer && g.aiSeat === aiSeat);
      cells.push({
        firstPlayer,
        aiSeat,
        opponentSeat: 1 - aiSeat,
        ...statsFor(cellGames, {
          bootstrap: opts.bootstrap,
          seed: mixSeed(openingSeedOf(opts, openingsInfo), hashText(`cell:${firstPlayer}:${aiSeat}`)),
        }),
      });
    }
  }

  const overall = statsFor(games, {
    bootstrap: opts.bootstrap,
    seed: mixSeed(openingSeedOf(opts, openingsInfo), hashText("overall")),
  });

  const summary = {
    version: EVAL_VERSION,
    label: opts.label,
    generatedAt: new Date().toISOString(),
    budget: opts.budget,
    budgetDescription: opts.preset.description,
    config: {
      candidate: { spec: opts.candidateSpec, timeMs: opts.candidateMs },
      opponent: { spec: opts.opponentSpec, timeMs: opts.opponentMs },
      gamesPerCell: opts.gamesPerCell,
      totalGames: opts.totalGames,
      maxPlies: opts.maxPlies,
      drawMode: DRAW_MODE,
      bootstrap: opts.bootstrap,
      saveMoves: opts.saveMoves,
      weights: opts.weights,
      neuralModule: opts.neuralModule,
      openings: {
        source: openingsInfo.source,
        file: openingsInfo.file,
        count: openingsInfo.count,
        seed: openingsInfo.seed,
        plies: openingsInfo.plies,
        sha256: openingsInfo.sha256,
      },
      node: process.version,
      platform: process.platform,
      arch: process.arch,
    },
    totals: {
      games: games.length,
      completed: overall.completed,
      unfinished: overall.u,
      errors: games.filter((g) => g.error).length,
      candidateWins: overall.w,
      draws: overall.d,
      candidateLosses: overall.l,
    },
    overall,
    byFirstPlayer: {
      0: statsFor(byFirstPlayer[0], {
        bootstrap: opts.bootstrap,
        seed: mixSeed(openingSeedOf(opts, openingsInfo), hashText("firstPlayer:0")),
      }),
      1: statsFor(byFirstPlayer[1], {
        bootstrap: opts.bootstrap,
        seed: mixSeed(openingSeedOf(opts, openingsInfo), hashText("firstPlayer:1")),
      }),
    },
    byAiSeat: {
      0: statsFor(byAiSeat[0], {
        bootstrap: opts.bootstrap,
        seed: mixSeed(openingSeedOf(opts, openingsInfo), hashText("aiSeat:0")),
      }),
      1: statsFor(byAiSeat[1], {
        bootstrap: opts.bootstrap,
        seed: mixSeed(openingSeedOf(opts, openingsInfo), hashText("aiSeat:1")),
      }),
    },
    cells,
    elapsedMs: Math.round(elapsedMs),
    files: {
      games: opts.out,
      summary: opts.summaryPath,
    },
  };
  // 便于后续按游戏重算：把每局候选得分也附在汇总里（不带手顺，体积小）。
  summary.gameScores = games.map((g) => ({
    gameId: g.gameId,
    firstPlayer: g.firstPlayer,
    aiSeat: g.aiSeat,
    openingId: g.opening.id,
    result: g.result,
    score: g.result === "U" ? null : gameScore(g),
    plies: g.plies,
    durationMs: g.durationMs,
    error: g.error,
  }));
  return summary;
}

function openingSeedOf(opts, openingsInfo) {
  return openingsInfo.seed ?? opts.openingSeed ?? 0;
}

/* ---------------- 运行与输出 ---------------- */

const CELLS = [
  { firstPlayer: 0, aiSeat: 0 },
  { firstPlayer: 0, aiSeat: 1 },
  { firstPlayer: 1, aiSeat: 0 },
  { firstPlayer: 1, aiSeat: 1 },
];

function formatGameLine(record, done, total) {
  const suffix = record.error ? `  错误：${record.error}` : "";
  return `[${done}/${total}] ${record.gameId} → ${record.result}` +
    `（${record.plies} ply, ${record.durationMs}ms）${suffix}`;
}

function formatStatsLine(name, s) {
  const score = s.score === null ? "n/a" : s.score.toFixed(4);
  const ci = s.ci95[0] === null ? "n/a" : `[${s.ci95[0].toFixed(4)}, ${s.ci95[1].toFixed(4)}]`;
  return `${name.padEnd(22)} n=${String(s.games).padStart(3)}  ` +
    `W=${s.w} D=${s.d} L=${s.l} U=${s.u}  score=${score}  95%CI ${ci}`;
}

export function printSummary(summary, log = console.log) {
  log(`\n== ML 评测汇总：${summary.label}（${summary.budget}）==`);
  log(`候选：${summary.config.candidate.spec} @ ${summary.config.candidate.timeMs}ms/步  ` +
    `对手：${summary.config.opponent.spec} @ ${summary.config.opponent.timeMs}ms/步`);
  log(`开局：${summary.config.openings.source} × ${summary.config.openings.count}` +
    `（seed=${summary.config.openings.seed ?? "n/a"}, plies=${summary.config.openings.plies ?? "n/a"}）  ` +
    `每格 ${summary.config.gamesPerCell} 局，共 ${summary.totals.games} 局`);
  log(formatStatsLine("总体", summary.overall));
  log(formatStatsLine("分先手 firstPlayer=0", summary.byFirstPlayer[0]));
  log(formatStatsLine("分先手 firstPlayer=1", summary.byFirstPlayer[1]));
  log(formatStatsLine("分座位 aiSeat=0", summary.byAiSeat[0]));
  log(formatStatsLine("分座位 aiSeat=1", summary.byAiSeat[1]));
  log("四格：");
  for (const cell of summary.cells) {
    log(formatStatsLine(`fp${cell.firstPlayer} × aiSeat${cell.aiSeat}`, cell));
  }
  log(`score 口径：完成局内 (W + 0.5·D) / (W+D+L)，U 不计入；CI 为 bootstrap 重采样 ${summary.config.bootstrap} 次。`);
  if (summary.totals.unfinished > 0) {
    log(`警告：${summary.totals.unfinished} 局未完成（U），可能是 AI 崩错/非法行动或超过 --max-plies。`);
  }
  if (summary.totals.errors > 0) {
    log(`警告：${summary.totals.errors} 局记录到错误，详见 JSONL 的 error 字段。`);
  }
  log(`每局 raw JSONL：${summary.files.games}`);
  log(`汇总 JSON：${summary.files.summary}`);
}

/**
 * 执行整轮评测：生成/加载开局 → 四格循环对局 → 逐局 append JSONL → 写汇总。
 */
export async function runEval(opts, { log = console.log } = {}) {
  const openingsInfo = resolveOpenings(opts);
  if (opts.openingFile && opts.openingCountExplicit) {
    log("提示：已指定 --openings 文件，--opening-count 被忽略。");
  }
  const total = opts.totalGames;
  const reuseNote = opts.gamesPerCell > openingsInfo.count
    ? `（每格 ${opts.gamesPerCell} 局 > 开局数 ${openingsInfo.count}，开局会循环复用）`
    : "";
  log(`ML 评测开始：label=${opts.label} budget=${opts.budget} candidate=${opts.candidateSpec}@${opts.candidateMs}ms ` +
    `opponent=${opts.opponentSpec}@${opts.opponentMs}ms`);
  log(`共 ${total} 局（四格 × ${opts.gamesPerCell}），开局 ${openingsInfo.count} 个（${openingsInfo.source}）${reuseNote}，` +
    `手数上限 ${opts.maxPlies}，规则 drawMode=${DRAW_MODE}`);

  mkdirSync(dirname(resolve(opts.out)), { recursive: true });
  writeFileSync(opts.out, "");

  const startedAt = performance.now();
  const games = [];
  for (let round = 0; round < opts.gamesPerCell; round++) {
    const opening = openingsInfo.openings[round % openingsInfo.openings.length];
    for (const cell of CELLS) {
      const gameSeed = deriveSeed(opening.seed ?? openingSeedOf(opts, openingsInfo), cell.firstPlayer, cell.aiSeat, round);
      const index = games.length;
      const record = await playGame({
        opts,
        opening,
        openingsInfo,
        cell,
        round,
        index,
        gameSeed,
      });
      games.push(record);
      appendFileSync(opts.out, JSON.stringify(record) + "\n");
      log(formatGameLine(record, index + 1, total));
    }
  }
  const elapsedMs = performance.now() - startedAt;
  const summary = buildSummary({ opts, openingsInfo, games, elapsedMs });
  writeFileSync(opts.summaryPath, JSON.stringify(summary, null, 2) + "\n");
  return { summary, games, openingsInfo };
}

/* ---------------- dry-run / CLI ---------------- */

export function describeRun(opts) {
  const openingsInfo = resolveOpenings(opts);
  const perMoveMs = Math.max(opts.candidateMs, opts.opponentMs);
  const upperBoundMs = opts.totalGames * opts.maxPlies * perMoveMs;
  return {
    resolved: {
      budget: opts.budget,
      label: opts.label,
      candidate: { spec: opts.candidateSpec, timeMs: opts.candidateMs },
      opponent: { spec: opts.opponentSpec, timeMs: opts.opponentMs },
      gamesPerCell: opts.gamesPerCell,
      totalGames: opts.totalGames,
      maxPlies: opts.maxPlies,
      bootstrap: opts.bootstrap,
      drawMode: DRAW_MODE,
      saveMoves: opts.saveMoves,
      weights: opts.weights,
      neuralModule: opts.neuralModule,
      out: opts.out,
      summary: opts.summaryPath,
      openings: {
        source: openingsInfo.source,
        file: openingsInfo.file,
        count: openingsInfo.count,
        seed: openingsInfo.seed,
        plies: openingsInfo.plies,
        sha256: openingsInfo.sha256,
      },
    },
    estimate: {
      // 粗上界：每步都吃满较大预算。实际通常明显更短。
      upperBoundMs,
      upperBoundMinutes: round4(upperBoundMs / 60000),
    },
  };
}

function printUsage() {
  console.log(`ML 候选 AI 评测（独立于 P0）

用法：
  node tools/ml/eval-match.mjs [选项]

核心选项：
  --budget <proxy|formal>   预算预设（默认 proxy）
  --candidate <agent>       候选方（默认 hell）：master / grandmaster / grandmasterPlus / hell / random / neural[:weights]
  --opponent <agent>        参照方（默认 master），取值同上
  --games-per-cell <n>      每格局数，总对局 = 4n（默认按预算）
  --games <n>               总对局数，必须是 4 的倍数（与 --games-per-cell 二选一）
  --openings <file|count>   开局文件；传纯数字等价于 --opening-count
  --opening-count <n>       内存生成开局数量（默认按预算）
  --opening-seed <n>        开局种子（默认 ${DEFAULT_OPENING_SEED}）
  --opening-plies <n>       开局随机手数（默认 ${DEFAULT_OPENING_PLIES}）
  --hell-ms <n>             候选方每步预算 ms（--candidate-ms 同义，默认按预算）
  --opp-ms <n>              参照方每步预算 ms（--opponent-ms 同义，默认按预算）
  --max-plies <n>           单局手数上限，超过记 U（默认按预算）
  --bootstrap <n>           bootstrap 重采样次数（默认按预算；0 关闭 CI）
  --label <name>            实验标签（进入 gameId 与默认输出路径）
  --out <file.jsonl>        每局 raw JSONL 输出（汇总写到同名 .summary.json）
  --no-moves                不把完整手顺写进 JSONL（默认写入）
  --weights <file>          neural agent 权重路径
  --neural-module <file>    neural agent 模块（默认 src/ai-neural.js）
  --dry-run                 只解析配置/开局并打印，不落盘、不对局
  --help                    显示本帮助

示例：
  node tools/ml/eval-match.mjs --budget proxy --games-per-cell 2 --label smoke
  node tools/ml/eval-match.mjs --openings _extract/ml/eval/openings-9000.json \\
    --candidate hell --opponent grandmaster --hell-ms 300 --opp-ms 300 \\
    --games-per-cell 4 --label hell-vs-gm-300ms
  node tools/ml/eval-match.mjs --budget formal --dry-run`);
}

async function main() {
  const opts = resolveRunOptions(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }
  if (opts.dryRun) {
    const described = describeRun(opts);
    console.log(JSON.stringify(described, null, 2));
    return;
  }
  const { summary } = await runEval(opts);
  printSummary(summary);
}

if (isMain()) {
  main().catch((err) => {
    console.error(`评测失败：${err?.message ?? err}`);
    if (process.env.DEBUG) console.error(err?.stack ?? "");
    process.exitCode = 1;
  });
}
