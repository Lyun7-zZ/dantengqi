/**
 * src/ai-neural.js 单测：纯 JS 前向、权重加载、合法 mask/topK、错误与 fallback，
 * 以及（有 fixture 时）与 PyTorch 的 logits/value 对拍。
 *
 * 只依赖内置模块，不需要 ws 等 npm 依赖，建议单独跑：
 *   node --test test/ai-neural.test.js
 *
 * Python 对拍 fixture 由导出脚本生成（_extract/ml/ 已在 .gitignore，不入库）：
 *   /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py \
 *       --fixture _extract/ml/neural-fixture.json --fixture-cases 6
 * 没有 fixture 时对拍用例会跳过，其余用例照常运行。
 * 也支持 _extract/ml/neural-fixture*.json 多个（如 int8/bin 导出）自动发现。
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  N_ACTIONS,
  N_CHANNELS,
  N_COLS,
  N_FLAT,
  N_HW,
  N_ROWS,
  NeuralInferenceError,
  ACTION_ENCODING,
  buildObservation,
  createNeuralAI,
  decodeAction,
  encodeAction,
  legalActionMask,
  loadNeuralWeights,
  neuralActionScores,
  neuralForward,
} from "../src/ai-neural.js";
import { applyAction, createState, distanceOf, legalActions, validateAction } from "../src/rules.js";
import { decode as decodeRef, encode as encodeRef } from "../tools/rl/actions.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ML_DIR = join(ROOT, "_extract/ml");

// ---------------------------------------------------------------------------
// 工具：确定性合成权重（不依赖外部文件；覆盖 conv 边界、BN、fc、int8/bin 加载）
// ---------------------------------------------------------------------------

function makeLcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function toB64(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function f32B64(arr) {
  return toB64(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
}

function zeros(n) {
  return new Float32Array(n);
}

/** 与导出脚本一致的张量清单（形状+规范名）。 */
const TENSOR_SPECS = (() => {
  const specs = [];
  const trunk = [32, 64, 64, 64];
  for (let i = 0; i < trunk.length; i++) {
    const ic = i === 0 ? N_CHANNELS : trunk[i - 1];
    const oc = trunk[i];
    specs.push([`conv${i}.w`, [oc, ic, 3, 3]]);
    specs.push([`conv${i}.b`, [oc]]);
    specs.push([`bn${i}.gamma`, [oc]]);
    specs.push([`bn${i}.beta`, [oc]]);
    specs.push([`bn${i}.mean`, [oc]]);
    specs.push([`bn${i}.var`, [oc]]);
  }
  specs.push(["policy1.w", [512, N_FLAT]]);
  specs.push(["policy1.b", [512]]);
  specs.push(["policy2.w", [N_ACTIONS, 512]]);
  specs.push(["policy2.b", [N_ACTIONS]]);
  specs.push(["value1.w", [256, N_FLAT]]);
  specs.push(["value1.b", [256]]);
  specs.push(["value2.w", [1, 256]]);
  specs.push(["value2.b", [1]]);
  return specs;
})();

function makeSyntheticWeights(seed = 20261201) {
  const rand = makeLcg(seed);
  const tensors = {};
  for (const [name, shape] of TENSOR_SPECS) {
    const n = shape.reduce((a, b) => a * b, 1);
    const arr = zeros(n);
    // 只给少量张量填充确定性随机值，控制测试开销；其余保持 0。
    // 0 权重仍会完整走完 conv/fc 循环，用于覆盖形状/BN/边界路径。
    if (name === "conv0.w") {
      for (let i = 0; i < n; i++) arr[i] = (rand() - 0.5) * 0.2;
    } else if (name === "conv0.b") {
      for (let i = 0; i < n; i++) arr[i] = (rand() - 0.5) * 0.1;
    } else if (name.startsWith("bn")) {
      // BN 参数取非平凡值：gamma≈1、var≈0.3~1.2、beta/mean 非零 -> 覆盖 running stats 折叠。
      for (let i = 0; i < n; i++) {
        if (name.endsWith(".gamma")) arr[i] = 0.8 + rand() * 0.4;
        else if (name.endsWith(".var")) arr[i] = 0.3 + rand() * 0.9;
        else arr[i] = (rand() - 0.5) * 0.2;
      }
    } else if (name === "policy1.b") {
      for (let i = 0; i < n; i++) arr[i] = (rand() - 0.5) * 0.1;
    } else if (name === "policy2.b") {
      for (let i = 0; i < n; i++) arr[i] = (rand() - 0.5) * 2; // logits 直接来自这里
    } else if (name === "value1.b") {
      for (let i = 0; i < n; i++) arr[i] = (rand() - 0.5) * 0.5;
    } else if (name === "value2.w") {
      for (let i = 0; i < n; i++) arr[i] = (rand() - 0.5) * 0.1;
    } else if (name === "value2.b") {
      arr[0] = (rand() - 0.5) * 0.5;
    }
    tensors[name] = { shape, data: f32B64(arr) };
  }
  return {
    format: "dantengqi-neural-v1",
    arch: {
      kind: "SmallNet",
      rows: N_ROWS,
      cols: N_COLS,
      channels: N_CHANNELS,
      trunk: [32, 64, 64, 64],
      policyHidden: 512,
      valueHidden: 256,
      actions: N_ACTIONS,
      flat: N_FLAT,
      bnEps: 1e-5,
    },
    dtype: "float32",
    storage: "inline",
    tensors,
    params: TENSOR_SPECS.reduce((a, [, shape]) => a + shape.reduce((x, y) => x * y, 1), 0),
  };
}

const SYNTH_WEIGHTS = makeSyntheticWeights();
/** 模块级只解码/折叠一次，避免每个用例重复处理 32 MiB base64。 */
const SYNTH_MODEL = loadNeuralWeights(SYNTH_WEIGHTS);

function b64ToF32(data) {
  const bytes = Buffer.from(data, "base64");
  const copy = new Uint8Array(bytes); // 复制到 offset=0，避免 Buffer 池的字节偏移/对齐问题
  return new Float32Array(copy.buffer, 0, copy.byteLength / 4);
}

function synthTensor(name) {
  return b64ToF32(SYNTH_WEIGHTS.tensors[name].data);
}

// 把合成权重转成 int8 版本（per-tensor 对称 scale），用于测试 int8 加载路径。
function makeSyntheticInt8Weights(base) {
  const tensors = {};
  for (const [name, entry] of Object.entries(base.tensors)) {
    const bytes = Buffer.from(entry.data, "base64");
    const f32 = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    let amax = 0;
    for (let i = 0; i < f32.length; i++) amax = Math.max(amax, Math.abs(f32[i]));
    const scale = amax > 0 ? amax / 127 : 1;
    const q = new Int8Array(f32.length);
    for (let i = 0; i < f32.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(f32[i] / scale)));
    tensors[name] = { shape: entry.shape, scale, data: toB64(new Uint8Array(q.buffer)) };
  }
  return { ...base, dtype: "int8", tensors };
}

// 把合成权重转成 bin 格式（manifest offset/bytes + 裸 float32 小端），测试二进制加载。
function makeSyntheticBinWeights(base) {
  const parts = [];
  const tensors = {};
  let offset = 0;
  for (const [name, entry] of Object.entries(base.tensors)) {
    const bytes = Buffer.from(entry.data, "base64");
    while (offset % 4 !== 0) {
      parts.push(Buffer.alloc(1));
      offset++;
    }
    tensors[name] = { shape: entry.shape, offset, bytes: bytes.length };
    parts.push(bytes);
    offset += bytes.length;
  }
  return {
    manifest: { ...base, storage: "bin", tensors, dataFile: "synthetic.bin" },
    binary: Buffer.concat(parts),
  };
}

// ---------------------------------------------------------------------------
// 工具：真实 state / 观测
// ---------------------------------------------------------------------------

/** 以确定性动作序列推进若干手，拿到一个进行中的真实局面。 */
function makeState(steps = 12) {
  let state = createState(0, { drawMode: "firstOnly" });
  for (let k = 0; k < steps && state.winner === null; k++) {
    const legal = legalActions(state);
    if (!legal.length) break;
    const r = applyAction(state, legal[(k * 37 + 11) % legal.length]);
    if (!r.ok) throw new Error("测试局面构造失败: " + r.error);
    state = r.state;
  }
  return state;
}

function bruteMask(state) {
  const mask = new Uint8Array(N_ACTIONS);
  if (state.winner !== null) return mask;
  for (const a of legalActions(state)) {
    if (validateAction(state, a).ok) mask[encodeRef(a)] = 1;
  }
  return mask;
}

function nearlyEqual(actual, expected, atol, msg) {
  assert.ok(Math.abs(actual - expected) <= atol, `${msg}: |${actual} - ${expected}| > ${atol}`);
}

// ---------------------------------------------------------------------------
// 动作编码
// ---------------------------------------------------------------------------

test("232 动作编码与 tools/rl/actions.mjs 双射一致", () => {
  assert.deepEqual(ACTION_ENCODING.move, [0, 3]);
  assert.deepEqual(ACTION_ENCODING.vWall, [4, 111]);
  assert.deepEqual(ACTION_ENCODING.hWall, [112, 221]);
  assert.deepEqual(ACTION_ENCODING.topWall, [222, 231]);
  for (let i = 0; i < N_ACTIONS; i++) {
    assert.deepEqual(decodeAction(i), decodeRef(i), `decode ${i}`);
    assert.equal(encodeAction(decodeRef(i)), i, `encode ${i}`);
  }
  assert.throws(() => decodeAction(-1), (err) => err instanceof NeuralInferenceError && err.code === "bad-action-index");
  assert.throws(() => decodeAction(N_ACTIONS), (err) => err.code === "bad-action-index");
});

// ---------------------------------------------------------------------------
// 权重加载与前向
// ---------------------------------------------------------------------------

test("合成权重加载并前向：logits 232、value ∈ [-1,1]、有限数", () => {
  assert.equal(SYNTH_MODEL.params > 6_000_000, true);
  assert.equal(SYNTH_MODEL.arch.flat, N_FLAT);
  const { board, scalars } = buildObservation(makeState(), 0);
  const out = neuralForward(board, scalars, SYNTH_WEIGHTS); // 直接传 raw manifest 也支持
  const out2 = neuralForward(board, scalars, SYNTH_MODEL);
  assert.deepEqual(Array.from(out.logits), Array.from(out2.logits));
  assert.equal(out.logits.length, N_ACTIONS);
  assert.ok(Number.isFinite(out.value) && Math.abs(out.value) <= 1);
  for (let i = 0; i < N_ACTIONS; i++) assert.ok(Number.isFinite(out.logits[i]), `logits[${i}]`);
  assert.ok(SYNTH_MODEL.stats.forwards >= 1);
});

test("零 fc 权重时 logits 精确等于 policy2.bias（校验 flatten/Linear 布局）", () => {
  // 合成权重里 policy1.w / policy2.w 全 0，因此 logits = policy2.b。
  const expected = synthTensor("policy2.b");
  const { board, scalars } = buildObservation(makeState(6), 0);
  const out = neuralForward(board, scalars, SYNTH_MODEL);
  for (let i = 0; i < N_ACTIONS; i++) nearlyEqual(out.logits[i], expected[i], 1e-6, `logits[${i}]`);
});

test("value 头与 BN 折叠数值可解析验证", () => {
  // value1.w 全 0 -> hidden = relu(value1.b)；再与 value2 计算后 tanh。
  const vb = synthTensor("value1.b");
  const vw = synthTensor("value2.w");
  const v2b = synthTensor("value2.b");
  let raw = v2b[0];
  for (let j = 0; j < 256; j++) raw += vw[j] * Math.max(0, vb[j]);
  const expected = Math.tanh(raw);
  const { board, scalars } = buildObservation(makeState(9), 0);
  const out = neuralForward(board, scalars, SYNTH_MODEL);
  nearlyEqual(out.value, expected, 1e-9, "value");
});

test("int8 权重加载：反量化后与 float32 版本接近", () => {
  const f32out = (() => {
    const { board, scalars } = buildObservation(makeState(10), 1);
    return neuralForward(board, scalars, SYNTH_MODEL);
  })();
  const int8Weights = makeSyntheticInt8Weights(SYNTH_WEIGHTS);
  const model = loadNeuralWeights(int8Weights);
  assert.equal(model.dtype, "int8");
  const { board, scalars } = buildObservation(makeState(10), 1);
  const i8out = neuralForward(board, scalars, model);
  for (let i = 0; i < N_ACTIONS; i++) {
    // 合成权重数值小，per-tensor 量化误差应远小于 2e-2。
    nearlyEqual(i8out.logits[i], f32out.logits[i], 2e-2, `int8 logits[${i}]`);
  }
  nearlyEqual(i8out.value, f32out.value, 2e-2, "int8 value");
});

test("bin 存储加载：manifest + 裸 float32 结果与 inline 完全一致", () => {
  const { manifest, binary } = makeSyntheticBinWeights(SYNTH_WEIGHTS);
  const binModel = loadNeuralWeights(manifest, { binary });
  assert.equal(binModel.storage, "bin");
  const { board, scalars } = buildObservation(makeState(4), 0);
  const a = neuralForward(board, scalars, SYNTH_MODEL);
  const b = neuralForward(board, scalars, binModel);
  for (let i = 0; i < N_ACTIONS; i++) assert.equal(b.logits[i], a.logits[i], `bin logits[${i}]`);
  assert.equal(b.value, a.value);
});

test("权重加载错误码清晰：format/缺张量/dtype/bin 数据缺失", () => {
  assert.throws(() => loadNeuralWeights(null), (err) => err instanceof NeuralInferenceError && err.code === "missing-weights");
  assert.throws(() => loadNeuralWeights({ format: "other", tensors: {} }), (err) => err.code === "bad-weights");

  const missing = { ...SYNTH_WEIGHTS, tensors: { ...SYNTH_WEIGHTS.tensors } };
  delete missing.tensors["conv2.w"];
  assert.throws(() => loadNeuralWeights(missing), (err) => err.code === "bad-weights" && /conv2\.w/.test(err.message));

  const badDtype = { ...SYNTH_WEIGHTS, dtype: "float16" };
  assert.throws(() => loadNeuralWeights(badDtype), (err) => err.code === "unsupported-dtype");

  const { manifest } = makeSyntheticBinWeights(SYNTH_WEIGHTS);
  assert.throws(() => loadNeuralWeights(manifest), (err) => err.code === "missing-binary");
  assert.throws(() => loadNeuralWeights(manifest, { binary: new Uint8Array(8) }), (err) => err.code === "bad-weights");

  const badShape = { ...SYNTH_WEIGHTS, tensors: { ...SYNTH_WEIGHTS.tensors } };
  badShape.tensors["policy2.w"] = { shape: [N_ACTIONS, 512], data: f32B64(zeros(10)) };
  assert.throws(() => loadNeuralWeights(badShape), (err) => err.code === "bad-weights");
});

test("board/scalars 输入校验", () => {
  assert.throws(() => neuralForward(new Float32Array(10), [0, 0, 0, 0], SYNTH_WEIGHTS),
    (err) => err.code === "bad-input");
  assert.throws(() => neuralForward(new Float32Array(N_CHANNELS * N_HW), [0, 0, 0], SYNTH_WEIGHTS),
    (err) => err.code === "bad-input");
  const withNan = new Float32Array(N_CHANNELS * N_HW);
  withNan[7] = Number.NaN;
  assert.throws(() => neuralForward(withNan, [0, 0, 0, 0], SYNTH_WEIGHTS),
    (err) => err.code === "bad-input");
});

// ---------------------------------------------------------------------------
// 观测编码
// ---------------------------------------------------------------------------

test("buildObservation 与 gen-selfplay 的 10 通道编码一致", () => {
  const state = makeState(15);
  state.topWall[3] = 1;
  state.topWall[7] = 1;
  state.vWall[0 * N_ROWS + 5] = 1; // c=0,r=5
  state.vWall[3 * N_ROWS + 11] = 1; // c=3,r=11
  state.hWall[2 * (N_ROWS - 1) + 4] = 1; // c=2,r=4
  state.wallLimit = [30, 30];
  state.wallsUsed = [2, 5];
  state.plies = 33;
  state.firstPlayer = 1;
  state.turn = 1;

  const side = 1;
  const { board, scalars } = buildObservation(state, side);
  assert.equal(board.length, N_CHANNELS * N_HW);
  assert.deepEqual(Array.from(scalars), [
    (distanceOf(state, 1 - side) - distanceOf(state, side)) / 30,
    0,
    Math.min(33 / 240, 1),
    1,
  ]);

  const expected = new Float32Array(N_CHANNELS * N_HW);
  const HW = N_HW;
  const me = state.players[side];
  const opp = state.players[1 - side];
  expected[0 * HW + me.r * N_COLS + me.c] = 1;
  expected[1 * HW + opp.r * N_COLS + opp.c] = 1;
  for (let c = 0; c < N_COLS; c++) if (state.topWall[c]) expected[2 * HW + c] = 1;
  for (let c = 0; c < N_COLS - 1; c++) {
    for (let r = 0; r < N_ROWS; r++) {
      if (state.vWall[c * N_ROWS + r]) expected[3 * HW + r * N_COLS + c] = 1;
    }
  }
  for (let c = 0; c < N_COLS; c++) {
    for (let r = 0; r < N_ROWS - 1; r++) {
      if (state.hWall[c * (N_ROWS - 1) + r]) expected[4 * HW + r * N_COLS + c] = 1;
    }
  }
  const dm = distanceOf(state, side);
  const dopp = distanceOf(state, 1 - side);
  for (let i = 0; i < HW; i++) {
    expected[5 * HW + i] = Math.min(dm / 30, 1);
    expected[6 * HW + i] = Math.min(dopp / 30, 1);
    expected[7 * HW + i] = state.turn === side ? 1 : 0;
    expected[8 * HW + i] = Math.min(Math.max(0, 30 - 5) / 30, 1);
    expected[9 * HW + i] = Math.min(Math.max(0, 30 - 2) / 30, 1);
  }
  for (let i = 0; i < expected.length; i++) assert.equal(board[i], expected[i], `board[${i}]`);
});

test("非 10×12 或残缺 state 给出清晰错误", () => {
  const big = createState(0);
  big.cols = 12;
  big.rows = 12;
  assert.throws(() => buildObservation(big, 0), (err) => err.code === "unsupported-board-size");

  const broken = makeState(2);
  broken.players = null;
  assert.throws(() => buildObservation(broken, 0), (err) => err.code === "bad-state");

  const badTurn = makeState(2);
  badTurn.turn = 3;
  assert.throws(() => buildObservation(badTurn, 0), (err) => err.code === "bad-state");
});

// ---------------------------------------------------------------------------
// mask / topK
// ---------------------------------------------------------------------------

test("legalActionMask 与 legalActions+validateAction 暴力枚举一致", () => {
  for (const steps of [0, 5, 20]) {
    const state = makeState(steps);
    if (state.winner !== null) continue;
    const got = legalActionMask(state);
    const want = bruteMask(state);
    assert.deepEqual(Array.from(got), Array.from(want), `steps=${steps}`);
    assert.ok(want.reduce((a, b) => a + b, 0) > 0);
  }
  const over = createState(0);
  over.winner = "draw";
  assert.ok(Array.from(legalActionMask(over)).every((v) => v === 0));
});

test("neuralActionScores：mask/topK/probs/bestAction 语义正确", () => {
  const state = makeState(12);
  assert.equal(state.winner, null);
  const scores = neuralActionScores(state, SYNTH_MODEL, { topK: 8 });

  assert.equal(scores.side, state.turn);
  assert.equal(scores.logits.length, N_ACTIONS);
  assert.ok(Number.isFinite(scores.value) && Math.abs(scores.value) <= 1);
  assert.deepEqual(Array.from(scores.legalMask), Array.from(bruteMask(state)));

  const legal = scores.legalIndices;
  assert.ok(legal.length > 0);
  assert.equal(
    legal.length,
    legal.filter((i) => scores.legalMask[i] === 1).length,
  );
  assert.equal(scores.topK.length, Math.min(8, legal.length));
  for (let k = 1; k < scores.topK.length; k++) {
    assert.ok(scores.topK[k - 1].logit >= scores.topK[k].logit, "topK 需按 logit 降序");
  }
  for (const item of scores.topK) {
    assert.equal(scores.legalMask[item.index], 1, "topK 必须合法");
    assert.equal(item.logit, scores.logits[item.index]);
    assert.deepEqual(item.action, decodeAction(item.index));
    nearlyEqual(item.prob, scores.probs[item.index], 1e-9, "topK prob 与 probs 一致");
  }
  const probSum = legal.reduce((acc, i) => acc + scores.probs[i], 0);
  nearlyEqual(probSum, 1, 1e-5, "合法动作概率和");
  for (let i = 0; i < N_ACTIONS; i++) {
    if (!scores.legalMask[i]) assert.equal(scores.probs[i], 0, `非法动作 ${i} 概率应为 0`);
  }
  assert.ok(scores.bestIndex !== null);
  assert.equal(scores.legalMask[scores.bestIndex], 1);
  const argmax = legal.reduce((best, i) => (scores.logits[i] > scores.logits[best] ? i : best), legal[0]);
  assert.equal(scores.bestIndex, argmax);
  assert.deepEqual(scores.bestAction, decodeAction(argmax));
  assert.deepEqual(scores.bestAction, scores.topK[0].action);
});

test("neuralActionScores：topK=0 / 超过合法数 / 非法参数", () => {
  const state = makeState(8);
  assert.equal(neuralActionScores(state, SYNTH_MODEL, { topK: 0 }).topK.length, 0);
  const legalCount = neuralActionScores(state, SYNTH_MODEL, { topK: 0 }).legalIndices.length;
  assert.equal(neuralActionScores(state, SYNTH_MODEL, { topK: 999 }).topK.length, legalCount);
  assert.throws(() => neuralActionScores(state, SYNTH_MODEL, { topK: -1 }), (err) => err.code === "bad-argument");
  assert.throws(() => neuralActionScores(state, SYNTH_MODEL, { topK: 2.5 }), (err) => err.code === "bad-argument");
});

test("对局结束/非 10×12 盘：scores 抛对应错误码", () => {
  const over = createState(0);
  over.winner = 1;
  assert.throws(() => neuralActionScores(over, SYNTH_MODEL), (err) => err.code === "game-over");

  const big = createState(0);
  big.cols = 12;
  big.rows = 12;
  assert.throws(() => neuralActionScores(big, SYNTH_MODEL), (err) => err.code === "unsupported-board-size");
});

// ---------------------------------------------------------------------------
// createNeuralAI
// ---------------------------------------------------------------------------

test("createNeuralAI：返回合法动作，对局结束返回 null", () => {
  const ai = createNeuralAI(SYNTH_MODEL, { topK: 8 });
  const state = makeState(10);
  const action = ai(state, Math.random);
  assert.ok(action);
  assert.equal(validateAction(state, action).ok, true, "AI 动作必须合法");
  assert.equal(ai.stats.calls, 1);
  assert.equal(ai.stats.forwards, 1);
  assert.ok(ai.stats.lastMs >= 0);

  assert.equal(ai(null), null);
  const over = createState(0);
  over.winner = 0;
  assert.equal(ai(over), null);

  const ai2 = createNeuralAI({ weights: SYNTH_MODEL }); // options 内放 weights 也支持
  const action2 = ai2(makeState(3));
  assert.equal(validateAction(makeState(3), action2).ok, true);
});

test("createNeuralAI：scores()/actionIndex() 与 neuralActionScores 一致", () => {
  const ai = createNeuralAI(SYNTH_MODEL, { topK: 5 });
  const state = makeState(7);
  const a = ai.scores(state);
  const b = neuralActionScores(state, SYNTH_MODEL, { topK: 5 });
  assert.equal(a.bestIndex, b.bestIndex);
  assert.equal(a.value, b.value);
  assert.deepEqual(a.topK.map((t) => t.index), b.topK.map((t) => t.index));
  assert.equal(ai.actionIndex(state), b.bestIndex);
});

test("createNeuralAI：权重加载失败时 fallback 生效并可观测 loadError", () => {
  const fallbackAction = { type: "move", dir: "up" };
  const ai = createNeuralAI(null, { fallback: () => fallbackAction });
  assert.ok(ai.loadError instanceof NeuralInferenceError);
  assert.equal(ai.loadError.code, "missing-weights");
  assert.equal(ai.model, null);
  const state = makeState(2);
  assert.deepEqual(ai(state), fallbackAction);
  assert.equal(ai.stats.fallbacks, 1);
  assert.throws(() => ai.scores(state), (err) => err.code === "missing-weights");

  // 没有 fallback 时选择 fail-fast：构造阶段就抛清晰的 missing-weights。
  assert.throws(() => createNeuralAI(null), (err) => err.code === "missing-weights");
});

test("createNeuralAI：单步推理异常有 fallback 时降级，onError 可观测", () => {
  const observed = [];
  const fallbackAction = { type: "move", dir: "down" };
  const ai = createNeuralAI(SYNTH_MODEL, {
    fallback: (state) => fallbackAction,
    onError: (err) => observed.push(err.code),
  });
  const big = createState(0);
  big.cols = 12;
  big.rows = 12;
  assert.deepEqual(ai(big), fallbackAction);
  assert.deepEqual(observed, ["unsupported-board-size"]);
  assert.equal(ai.stats.errors, 1);
  assert.equal(ai.stats.fallbacks, 1);

  const strict = createNeuralAI(SYNTH_MODEL);
  assert.throws(() => strict(big), (err) => err.code === "unsupported-board-size");
});

test("createNeuralAI：reset 清零统计", () => {
  const ai = createNeuralAI(SYNTH_MODEL);
  ai(makeState(4));
  assert.ok(ai.stats.calls > 0);
  ai.reset();
  assert.deepEqual(ai.stats, { calls: 0, fallbacks: 0, errors: 0, lastMs: 0, totalMs: 0, forwards: 0 });
});

// ---------------------------------------------------------------------------
// Python 对拍（fixture 存在时才跑；_extract/ml 不入库）
// ---------------------------------------------------------------------------

function discoverFixtures() {
  if (!existsSync(ML_DIR)) return [];
  return readdirSync(ML_DIR)
    .filter((name) => /^neural-fixture.*\.json$/.test(name))
    .sort()
    .map((name) => join(ML_DIR, name));
}

function loadParityFixture(fixturePath) {
  const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
  assert.equal(fixture.format, "dantengqi-neural-fixture-v1", "fixture format");
  assert.ok(Array.isArray(fixture.cases) && fixture.cases.length > 0, "fixture 需要 cases");
  const weightsPath = resolve(ROOT, fixture.weightsPath);
  assert.ok(existsSync(weightsPath), `fixture 指向的权重不存在: ${fixture.weightsPath}（重新运行导出脚本并加 --fixture）`);

  const manifestBytes = readFileSync(weightsPath);
  if (fixture.weightsSha256) {
    const got = createHash("sha256").update(manifestBytes).digest("hex");
    assert.equal(got, fixture.weightsSha256, "权重与 fixture 不配套：请重新生成 fixture（--fixture）");
  }
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  let binary;
  if (manifest.storage === "bin") {
    assert.ok(manifest.dataFile, "bin manifest 缺 dataFile");
    const dataPath = join(dirname(weightsPath), manifest.dataFile);
    assert.ok(existsSync(dataPath), `bin 权重数据不存在: ${manifest.dataFile}`);
    binary = readFileSync(dataPath);
    if (fixture.dataFileSha256) {
      const got = createHash("sha256").update(binary).digest("hex");
      assert.equal(got, fixture.dataFileSha256, "bin 数据与 fixture 不配套：请重新生成 fixture（--fixture）");
    }
  }
  const weights = loadNeuralWeights(manifest, { binary });
  return { fixture, weights };
}

const FIXTURES = discoverFixtures();

if (FIXTURES.length === 0) {
  test("Python 对拍", {
    skip: "未发现 _extract/ml/neural-fixture*.json；先运行:\n"
      + "  /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py --fixture _extract/ml/neural-fixture.json",
  }, () => {});
} else {
  for (const fixturePath of FIXTURES) {
    const label = fixturePath.slice(ML_DIR.length + 1);
    test(`Python 对拍：${label} 的 logits/value`, () => {
      const { fixture, weights } = loadParityFixture(fixturePath);
      // fixture 参考输出由 PyTorch float32 eval 计算；JS 与 Python 累加顺序不同，
      // 实测最大偏差 <1e-5，这里给 2e-3 的宽松容差防平台差异。
      const ATOL = 2e-3;
      const RTOL = 2e-3;
      for (const [ci, c] of fixture.cases.entries()) {
        assert.equal(c.board.length, N_CHANNELS * N_HW, `case ${ci} board 长度`);
        assert.equal(c.scalars.length, 4, `case ${ci} scalars 长度`);
        const out = neuralForward(c.board, c.scalars, weights);
        for (let i = 0; i < N_ACTIONS; i++) {
          const expected = c.logits[i];
          const diff = Math.abs(out.logits[i] - expected);
          assert.ok(
            diff <= ATOL + RTOL * Math.abs(expected),
            `case ${ci} logits[${i}]: js=${out.logits[i]} py=${expected} diff=${diff}`,
          );
        }
        const vdiff = Math.abs(out.value - c.value);
        assert.ok(vdiff <= ATOL, `case ${ci} value: js=${out.value} py=${c.value} diff=${vdiff}`);
      }
    });
  }
}
