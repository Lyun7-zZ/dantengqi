import test from "node:test";
import assert from "node:assert/strict";
import { createState, validateAction } from "../src/rules.js";
import { AI } from "../src/ai.js";
import { rlActionIndex } from "../src/ai-rl.js";

test("第一阶段：三档预设下启发式 AI 能在 8×8 / 18×18 给出合法动作", () => {
  for (const [cols, rows] of [[8, 8], [18, 18]]) {
    for (const level of ["easy", "normal", "hard"]) {
      const state = createState(0, { cols, rows });
      const action = AI[level](state, Math.random);
      assert.ok(action, `${level} ${cols}×${rows} 无动作`);
      const result = validateAction(state, action);
      assert.equal(result.ok, true, `${level} ${cols}×${rows}: ${result.error}`);
    }
  }
});

test("第一阶段：RL 模型对非 10×12 棋盘显式拒绝而不是越界读墙", () => {
  const state = createState(0, { cols: 18, rows: 18 });
  assert.throws(() => rlActionIndex(state), /强化学习模型仅支持/);
});
