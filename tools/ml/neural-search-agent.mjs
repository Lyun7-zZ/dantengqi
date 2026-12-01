/**
 * ML 试点：把训练好的 policy/value 网络作为「根节点候选先验」接入手写 αβ。
 *
 * eval-match.mjs 的 neural agent 契约 A：
 *   createNeuralAgent({ weightsPath, timeMs, role, seed }) -> (state, rng) => action|null
 *
 * 这是试点包装，不是生产 ai.js 档位；模型固定 10×12。
 */

import { readFileSync } from "node:fs";
import { loadNeuralWeights, neuralActionScores } from "../../src/ai-neural.js";
import { createMasterAI } from "../../src/ai-master.js";
import { createHellConfig } from "../../src/hell-config.js";

let cachedPath = null;
let cachedWeights = null;
let cachedPath2 = null;
let cachedWeights2 = null;

function loadWeights(path) {
  if (!path) throw new Error("neural-search-agent 需要 weightsPath");
  if (cachedPath === path && cachedWeights) return cachedWeights;
  cachedWeights = loadNeuralWeights(readFileSync(path, "utf8"));
  cachedPath = path;
  return cachedWeights;
}

function loadWeights2(path) {
  if (!path) return null;
  if (cachedPath2 === path && cachedWeights2) return cachedWeights2;
  cachedWeights2 = loadNeuralWeights(readFileSync(path, "utf8"));
  cachedPath2 = path;
  return cachedWeights2;
}

export function createNeuralAgent({ weightsPath, timeMs = 3000, role = "candidate" } = {}) {
  const weights = loadWeights(weightsPath);
  const weights2 = loadWeights2(process.env.NEURAL_WEIGHTS2 || null);
  const topK = Number(process.env.NEURAL_TOPK ?? 8);
  const useValue = process.env.NEURAL_VALUE === "1";
  const orderWeight = Number(process.env.NEURAL_ORDER ?? 0);
  const wallsOnly = process.env.NEURAL_WALLS_ONLY === "1";
  const baseMs = Math.max(20, Number(timeMs) || 3000);
  const seat0Ms = Number(process.env.NEURAL_SEAT0_MS ?? baseMs);
  const seat1Ms = Number(process.env.NEURAL_SEAT1_MS ?? baseMs);
  const baseRoute = Number(process.env.NEURAL_ROUTE_WALLS ?? 6);
  const seat1Route = Number(process.env.NEURAL_SEAT1_ROUTE_WALLS ?? baseRoute);

  const makeAI = (ms, routeWalls) => {
    const base = createHellConfig({
      timeMs: Math.max(20, Number(ms) || baseMs),
      routeWalls: Number.isFinite(routeWalls) ? routeWalls : 6,
      pathCache: false,
    });
    const ai = createMasterAI({
      ...base,
      neural: (state, opts) => {
        let scores = neuralActionScores(state, weights, opts);
        if (weights2) {
          const other = neuralActionScores(state, weights2, opts);
          const merged = new Map();
          for (const x of [...(scores.topK ?? []), ...(other.topK ?? [])]) {
            const k = x.action?.type === "move" ? "m:" + x.action.dir
              : "w:" + x.action?.kind + ":" + x.action?.c + ":" + x.action?.r;
            const prev = merged.get(k);
            if (!prev || (x.prob ?? 0) > (prev.prob ?? 0)) merged.set(k, x);
          }
          scores = { ...scores, topK: [...merged.values()] };
        }
        if (!wallsOnly) return scores;
        const top = (scores.topK ?? []).filter((x) => x.action?.type === "wall");
        return { ...scores, topK: top };
      },
      neuralTopK: Number.isFinite(topK) && topK >= 0 ? topK : 8,
      neuralOrderWeight: Number.isFinite(orderWeight) ? orderWeight : 0,
      drawScore: Number(process.env.NEURAL_DRAW_SCORE ?? 0),
      evalFn: useValue
        ? (state) => {
            if (state?.winner != null) {
              if (state.winner === "draw") return 0;
              return state.winner === state.turn ? 1e9 : -1e9;
            }
            return neuralActionScores(state, weights, { topK: 0 }).value * 1e9;
          }
        : null,
    });
    return ai;
  };
  const ai0 = makeAI(seat0Ms, baseRoute);
  const ai1 = makeAI(seat1Ms, seat1Route);
  let mySeat = null;
  function choose(state, rng) {
    if (mySeat === null) mySeat = state?.turn === 1 ? 1 : 0;
    return (mySeat === 1 ? ai1 : ai0)(state, rng);
  }
  choose.reset = () => {
    mySeat = null;
    ai0.reset();
    ai1.reset();
  };
  choose.neuralInfo = { role, weightsPath, timeMs: baseMs, seat1Ms, baseRoute, seat1Route };
  return choose;
}

export default createNeuralAgent;
