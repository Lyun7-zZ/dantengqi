/**
 * 生产难度「AI」：把 ML 训练出的 policy 网络作为根节点候选先验。
 *
 * 与 tools/ml/neural-search-agent.mjs 的正式评测配置保持一致：
 *   - A1（hell）搜索参数，3s/步，routeWalls=6，pathCache=false
 *   - 网络 topK=8 追加根候选，不替换叶节点评估
 *   - 权重使用 src/neural-weights.js（int8 inline，浏览器/Worker 直接 import）
 *
 * 权重由 tools/ml/export-browser-weights.mjs 从 int8-inline 模型生成；
 * 换模型后重新训练/导出再跑该脚本即可，不需要手改本文件。
 */

import { loadNeuralWeights, neuralActionScores } from "./ai-neural.js";
import { createMasterAI } from "./ai-master.js";
import { createHellConfig } from "./hell-config.js";
import { NEURAL_WEIGHTS } from "./neural-weights.js";

let cachedWeights = null;

/** 懒加载：只有真正选「AI」时才解析 7.8MB 权重。 */
export function loadNeuralLevelWeights() {
  if (!cachedWeights) cachedWeights = loadNeuralWeights(NEURAL_WEIGHTS);
  return cachedWeights;
}

/**
 * @param {{timeMs?: number, topK?: number}} [options]
 * @returns {(state: object, rng: () => number) => object|null}
 */
export function createNeuralLevelAI({ timeMs = 3000, topK = 8 } = {}) {
  const weights = loadNeuralLevelWeights();
  const budgetMs = Math.max(200, Number(timeMs) || 3000);
  const base = createHellConfig({
    timeMs: budgetMs,
    routeWalls: 6,
    pathCache: false,
  });
  return createMasterAI({
    ...base,
    neural: (state, opts) => neuralActionScores(state, weights, opts),
    neuralTopK: Number.isFinite(topK) ? topK : 8,
    // 2026-12-03：出口集合差分 + 残局反封墙威胁过滤（ML 实验线最佳组合）。
    // 3s：200；28s：60（28s 下 60 的样本 4W0L，200 在 28s 未复现）。
    evalExitWeight: budgetMs >= 10000 ? 60 : 200,
    threatFilter: true,
    threatFilterNearExit: 3,
    drawScore: 0,
  });
}

