import { test } from "node:test";
import assert from "node:assert/strict";
import { createState, validateAction } from "../src/rules.js";
import { createNeuralLevelAI, loadNeuralLevelWeights } from "../src/neural-level.js";
import { NEURAL_WEIGHTS } from "../src/neural-weights.js";

test("AI：浏览器权重可加载且能走子", () => {
  assert.equal(NEURAL_WEIGHTS.format, "dantengqi-neural-v1");
  assert.equal(NEURAL_WEIGHTS.dtype, "int8");
  const weights = loadNeuralLevelWeights();
  assert.equal(weights, loadNeuralLevelWeights());
  const ai = createNeuralLevelAI({ timeMs: 100 });
  const state = createState(0, {
    drawMode: "firstOnly",
    tolerance: 1,
    wallLimit: Infinity,
    cols: 10,
    rows: 12,
  });
  const action = ai(state, Math.random);
  assert.ok(action && typeof action === "object", "应返回一个动作");
  assert.ok(validateAction(state, action), "动作必须合法");
  ai.reset?.();
});
