/**
 * AI 专用 Worker：把搜索放到后台线程，主线程的计时与动画不再被阻塞。
 * 开发时以 module worker 加载；单文件版由 build-single 内联成 Blob。
 */

import { createMasterAI } from "./ai-master.js";
import { createHellConfig } from "./hell-config.js";
import { createGrandmasterPlusConfig } from "./plus-config.js";
import { createNeuralLevelAI } from "./neural-level.js";

const CONFIG = {
  hard: { timeMs: 350, maxDepth: 4, usePlan: false },
  master: {
    timeMs: 1200, maxDepth: 6, usePlan: true,
    netWalls: true, avoidRepeat: true, repeatPenalty: 160,
  },
  grandmaster: {
    timeMs: 3000, maxDepth: 7, usePlan: true,
    netWalls: true, avoidRepeat: true, repeatPenalty: 160,
    planMoves: true, planFallback: true,
    necessaryPathGuard: "soft", endgameDepth: 9,
  },
  grandmasterPlus: createGrandmasterPlusConfig({ pathCache: true }),
  hell: createHellConfig(),
  // AI：3 秒 A1 搜索 + ML policy 根候选；真正的大模型在 createNeuralLevelAI 里懒加载
  neural: { timeMs: 3000 },

};

let ai = null;
let level = null;
let lastBudget = null;

self.onmessage = (e) => {
  const d = e.data;
  if (!d) return;
  if (d.type === "reset") {
    ai = null;
    level = null;
    lastBudget = null;
    return;
  }
  const cfg = CONFIG[d.level];
  if (!cfg) {
    self.postMessage({ id: d.id, ok: false, error: "no-level" });
    return;
  }
  // 页面上可以按“每步时限”动态收缩预算，避免 AI 思考超过本步时间
  const budget = d.timeMs ? { ...cfg, timeMs: d.timeMs } : cfg;
  if (d.level === "neural") {
    if (!ai || level !== d.level || budget.timeMs !== lastBudget) {
      ai = createNeuralLevelAI({ timeMs: budget.timeMs });
      level = d.level;
      lastBudget = budget.timeMs;
    }
  } else if (!ai || level !== d.level || budget.timeMs !== lastBudget) {
    ai = createMasterAI(budget);
    level = d.level;
    lastBudget = budget.timeMs;
  }
  try {
    const action = ai(d.state, Math.random);
    self.postMessage({ id: d.id, ok: true, action });
  } catch (err) {
    self.postMessage({ id: d.id, ok: false, error: String(err) });
  }
};
