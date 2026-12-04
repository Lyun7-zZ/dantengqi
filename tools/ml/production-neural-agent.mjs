/**
 * 生产「AI」难度评测适配器：直接调用 src/neural-level.js，
 * 保证 balanced 评测跑的是浏览器同款配置，而不是测试脚本里的参数副本。
 */
import { createNeuralLevelAI } from "../../src/neural-level.js";

export function createNeuralAgent({ timeMs = 3000 } = {}) {
  const ai = createNeuralLevelAI({ timeMs });
  const choose = (state, rng) => ai(state, rng);
  choose.reset = () => ai.reset?.();
  choose.production = true;
  return choose;
}

export default createNeuralAgent;
