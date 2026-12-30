/**
 * 神经推理（纯 JS，无新增依赖）：tools/ml/train_bc.py 的 SmallNet policy/value 前向。
 *
 * 模型结构（与 train_bc.py 严格一致）：
 *   输入：board 10 通道 × 12 行 × 10 列 + 4 个标量；
 *   主干：4 层 Conv2d(10→32→64→64→64, 3×3, padding=1) + BatchNorm2d + ReLU；
 *   拍平：64*12*10 + 4 = 7684；
 *   policy：Linear(7684→512) + ReLU + Dropout(0.1) + Linear(512→232)（推理时 Dropout 关闭）；
 *   value ：Linear(7684→256) + ReLU + Linear(256→1) + tanh。
 *   BatchNorm 使用 running stats：y = (x - mean) / sqrt(var + eps) * gamma + beta，eps=1e-5。
 *
 * 权重来自 tools/ml/export-weights.py 导出的 dantengqi-neural-v1 JSON：
 *   /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py
 *   /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py --fixture _extract/ml/neural-fixture.json
 *
 * 用法（Node）：
 *   import { readFileSync } from "node:fs";
 *   import { createNeuralAI, neuralActionScores, loadNeuralWeights } from "./src/ai-neural.js";
 *
 *   const weights = loadNeuralWeights(readFileSync("_extract/ml/bc-small.f32.json", "utf8"));
 *   const ai = createNeuralAI(weights);            // (state, rng) => action | null
 *   const action = ai(state);
 *
 *   // 搜索集成：直接拿 logits / value / 合法 mask / topK
 *   const { logits, value, legalMask, topK, probs } = neuralActionScores(state, weights, { topK: 8 });
 *
 * 浏览器：fetch 权重文本后 `loadNeuralWeights(text)`；大文件建议 `--format bin`，
 *   fetch manifest + .bin 后 `loadNeuralWeights(manifestText, { binary: await res.arrayBuffer() })`。
 *
 * 体积（当前 checkpoint 6,117,513 参数）：float32 JSON ≈ 31.1 MiB；
 *   float32 裸二进制 ≈ 23.3 MiB；int8 JSON ≈ 7.8 MiB（量化误差见导出脚本输出）。
 *
 * 限制：当前只支持 10×12 试点盘（生成/导出均为该规格）。其它尺寸会抛
 *   NeuralInferenceError(code="unsupported-board-size")，由调用方 fallback。
 */

import { COLS, ROWS } from "./board.js";
import { distanceOf, legalActions, validateAction } from "./rules.js";

export const N_ACTIONS = 232;
export const N_CHANNELS = 10;
export const N_ROWS = ROWS;
export const N_COLS = COLS;
export const N_HW = N_ROWS * N_COLS;
/** 1280、232 等常量集中在此，方便搜索层复用。 */
export const N_POSITIONS = N_HW;
export const N_FLAT = 64 * N_ROWS * N_COLS + 4; // 7684
export const WEIGHTS_FORMAT = "dantengqi-neural-v1";

const NN_ACT_MOVES = ["up", "down", "left", "right"];
const NN_ACT_V_BASE = 4;
const NN_ACT_V_COUNT = 9 * 12; // 108
const NN_ACT_H_BASE = NN_ACT_V_BASE + NN_ACT_V_COUNT; // 112
const NN_ACT_H_COUNT = 10 * 11; // 110
const NN_ACT_T_BASE = NN_ACT_H_BASE + NN_ACT_H_COUNT; // 222
const NN_ACT_T_COUNT = 10; // 222..231

/** 232 动作编码说明（与 tools/rl/actions.mjs 一致）。 */
export const ACTION_ENCODING = Object.freeze({
  move: [0, 3],
  vWall: [NN_ACT_V_BASE, NN_ACT_H_BASE - 1],
  hWall: [NN_ACT_H_BASE, NN_ACT_T_BASE - 1],
  topWall: [NN_ACT_T_BASE, NN_ACT_T_BASE + NN_ACT_T_COUNT - 1],
  note: "0-3 up/down/left/right; 4-111 vWall(c*12+r); 112-221 hWall(c*11+r); 222-231 topWall(c)",
});

const ACTION_SPACE = Object.freeze({ N_ACTIONS, MOVES: NN_ACT_MOVES, V_BASE: NN_ACT_V_BASE, V_COUNT: NN_ACT_V_COUNT, H_BASE: NN_ACT_H_BASE, H_COUNT: NN_ACT_H_COUNT, T_BASE: NN_ACT_T_BASE, T_COUNT: NN_ACT_T_COUNT });
export { ACTION_SPACE };

/** 推理/权重错误：code 便于调用方决定是否 fallback。 */
export class NeuralInferenceError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = "NeuralInferenceError";
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

const DEFAULT_TOP_K = 5;
const DEFAULT_BN_EPS = 1e-5;
const SUPPORTED_TRUNK = [32, 64, 64, 64];

/** 与 tools/rl/actions.mjs 的 encode/decode 等价；本文件不 import tools/，保持 src 自包含。 */
export function decodeAction(index) {
  if (!Number.isInteger(index) || index < 0 || index >= N_ACTIONS) {
    throw new NeuralInferenceError("bad-action-index", `非法动作索引: ${index}`);
  }
  if (index < NN_ACT_V_BASE) return { type: "move", dir: NN_ACT_MOVES[index] };
  if (index < NN_ACT_H_BASE) {
    const k = index - NN_ACT_V_BASE;
    return { type: "wall", kind: "v", c: Math.floor(k / 12), r: k % 12 };
  }
  if (index < NN_ACT_T_BASE) {
    const k = index - NN_ACT_H_BASE;
    return { type: "wall", kind: "h", c: Math.floor(k / 11), r: k % 11 };
  }
  return { type: "wall", kind: "top", c: index - NN_ACT_T_BASE, r: 0 };
}

export function encodeAction(action) {
  if (!action || typeof action !== "object") {
    throw new NeuralInferenceError("bad-action", "动作必须是对象");
  }
  if (action.type === "move") {
    const i = NN_ACT_MOVES.indexOf(action.dir);
    if (i < 0) throw new NeuralInferenceError("bad-action", `非法方向: ${action.dir}`);
    return i;
  }
  if (action.kind === "v") return NN_ACT_V_BASE + action.c * 12 + action.r;
  if (action.kind === "h") return NN_ACT_H_BASE + action.c * 11 + action.r;
  if (action.kind === "top") return NN_ACT_T_BASE + action.c;
  throw new NeuralInferenceError("bad-action", `非法墙动作: ${JSON.stringify(action)}`);
}

// ---------------------------------------------------------------------------
// 权重加载
// ---------------------------------------------------------------------------

const IS_LITTLE_ENDIAN = (() => {
  const probe = new Uint16Array([1]);
  return new Uint8Array(probe.buffer)[0] === 1;
})();

function nodeBuffer() {
  return typeof globalThis !== "undefined" && globalThis.Buffer ? globalThis.Buffer : null;
}

function base64ToBytes(b64) {
  const B = nodeBuffer();
  if (B) {
    const buf = B.from(b64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  throw new NeuralInferenceError("bad-weights", "当前环境无法解码 base64（需要 Buffer 或 atob）");
}

function utf8Decode(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (err) {
    throw new NeuralInferenceError("bad-weights", "权重文本不是合法 UTF-8", err);
  }
}

function toBytesView(data) {
  if (data instanceof Uint8Array) return data;
  if (typeof ArrayBuffer !== "undefined" && data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  throw new NeuralInferenceError("bad-weights", "binary 需要 ArrayBuffer 或 Uint8Array");
}

function bytesToFloat32(bytes, name) {
  if (bytes.byteLength % 4 !== 0) {
    throw new NeuralInferenceError("bad-weights", `权重 ${name} float32 字节数不是 4 的倍数: ${bytes.byteLength}`);
  }
  const n = bytes.byteLength / 4;
  if (IS_LITTLE_ENDIAN) {
    if (bytes.byteOffset % 4 === 0) {
      return new Float32Array(bytes.buffer, bytes.byteOffset, n);
    }
    const aligned = bytes.slice(); // 复制到 offset=0 的缓冲区
    return new Float32Array(aligned.buffer, 0, n);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

function bytesToInt8(bytes, name) {
  if (bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.byteLength) {
    return new Int8Array(bytes.buffer);
  }
  return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function product(shape) {
  let n = 1;
  for (const d of shape) n *= d;
  return n;
}

function shapeKey(shape) {
  return Array.isArray(shape) ? shape.join("×") : String(shape);
}

function expectShape(name, entry, want) {
  const shape = entry.shape;
  if (!Array.isArray(shape) || shape.length !== want.length) {
    throw new NeuralInferenceError("bad-weights", `权重 ${name} 形状缺失/维度不符：期望 [${shapeKey(want)}]，实际 [${shapeKey(shape)}]`);
  }
  for (let i = 0; i < want.length; i++) {
    if (shape[i] !== want[i]) {
      throw new NeuralInferenceError("bad-weights", `权重 ${name} 形状不符：期望 [${shapeKey(want)}]，实际 [${shapeKey(shape)}]`);
    }
  }
  return product(want);
}

function normalizeManifest(source) {
  if (source === null || source === undefined) {
    throw new NeuralInferenceError(
      "missing-weights",
      "未提供神经权重；先运行 tools/ml/export-weights.py 导出 _extract/ml/bc-small.f32.json，再用 loadNeuralWeights 加载",
    );
  }
  if (typeof source === "string") {
    try {
      return JSON.parse(source);
    } catch (err) {
      throw new NeuralInferenceError("bad-weights", "权重 JSON 解析失败", err);
    }
  }
  if (typeof source === "object") {
    const isSerializedBytes = typeof ArrayBuffer !== "undefined"
      && ((typeof ArrayBuffer !== "undefined" && source instanceof ArrayBuffer) || ArrayBuffer.isView(source))
      && !source.tensors;
    if (isSerializedBytes) {
      const text = utf8Decode(new Uint8Array(source.buffer ?? source, source.byteOffset ?? 0, source.byteLength ?? source.length));
      try {
        return JSON.parse(text);
      } catch (err) {
        throw new NeuralInferenceError("bad-weights", "权重字节不是合法 JSON（bin 格式请调用 loadNeuralWeights(manifestJson, { binary })）", err);
      }
    }
    return source;
  }
  throw new NeuralInferenceError("bad-weights", `不支持的权重类型: ${typeof source}`);
}

function validateArch(manifest) {
  const arch = manifest.arch;
  if (!arch || typeof arch !== "object") {
    throw new NeuralInferenceError("bad-weights", "权重缺少 arch 元信息");
  }
  const rows = Number.isInteger(arch.rows) ? arch.rows : N_ROWS;
  const cols = Number.isInteger(arch.cols) ? arch.cols : N_COLS;
  const channels = Number.isInteger(arch.channels) ? arch.channels : N_CHANNELS;
  const actions = Number.isInteger(arch.actions) ? arch.actions : N_ACTIONS;
  const trunk = Array.isArray(arch.trunk) ? arch.trunk : SUPPORTED_TRUNK;
  const flat = Number.isInteger(arch.flat) ? arch.flat : N_FLAT;
  const policyHidden = Number.isInteger(arch.policyHidden) ? arch.policyHidden : 512;
  const valueHidden = Number.isInteger(arch.valueHidden) ? arch.valueHidden : 256;
  if (rows !== N_ROWS || cols !== N_COLS || channels !== N_CHANNELS) {
    throw new NeuralInferenceError(
      "unsupported-arch",
      `神经推理只支持 ${N_ROWS} 行 × ${N_COLS} 列 × ${N_CHANNELS} 通道试点盘，权重是 ${rows}×${cols}×${channels}；换规格需重新训练并重新导出`,
    );
  }
  if (actions !== N_ACTIONS) {
    throw new NeuralInferenceError("unsupported-arch", `动作数不匹配：期望 ${N_ACTIONS}，权重 ${actions}`);
  }
  if (trunk.length !== SUPPORTED_TRUNK.length || trunk.some((v, i) => v !== SUPPORTED_TRUNK[i])) {
    throw new NeuralInferenceError("unsupported-arch", `主干通道 ${JSON.stringify(trunk)} 与 SmallNet ${JSON.stringify(SUPPORTED_TRUNK)} 不一致`);
  }
  if (flat !== N_FLAT) {
    throw new NeuralInferenceError("unsupported-arch", `拍平维度不匹配：期望 ${N_FLAT}，权重 ${flat}`);
  }
  if (policyHidden !== 512 || valueHidden !== 256) {
    throw new NeuralInferenceError("unsupported-arch", `policy/value 隐层需为 512/256，权重为 ${policyHidden}/${valueHidden}`);
  }
  const bnEps = typeof arch.bnEps === "number" && Number.isFinite(arch.bnEps) && arch.bnEps > 0
    ? arch.bnEps : DEFAULT_BN_EPS;
  return { rows, cols, channels, actions, trunk: SUPPORTED_TRUNK.slice(), flat, policyHidden, valueHidden, bnEps };
}

function makeTensorReader(manifest, binary) {
  const dtype = manifest.dtype;
  if (dtype !== "float32" && dtype !== "int8") {
    throw new NeuralInferenceError(
      "unsupported-dtype",
      `不支持的权重 dtype=${dtype}；请用 tools/ml/export-weights.py 重新导出 float32（对拍）或 int8（体积优先）`,
    );
  }
  const storage = manifest.storage ?? "inline";
  if (storage !== "inline" && storage !== "bin") {
    throw new NeuralInferenceError("bad-weights", `不支持的 storage=${storage}`);
  }
  if (storage === "bin" && !binary) {
    const file = manifest.dataFile ? `，并读取 ${manifest.dataFile}` : "";
    throw new NeuralInferenceError("missing-binary", `权重是 bin 格式${file}；loadNeuralWeights(manifest, { binary }) 需要同时提供 ArrayBuffer/Uint8Array`);
  }
  let bin = null;
  if (storage === "bin") bin = toBytesView(binary);
  const tensors = manifest.tensors;
  if (!tensors || typeof tensors !== "object") {
    throw new NeuralInferenceError("bad-weights", "权重缺少 tensors");
  }

  return function read(name, expectedShape) {
    const entry = tensors[name];
    if (!entry || typeof entry !== "object") {
      throw new NeuralInferenceError("bad-weights", `缺少权重张量 ${name}`);
    }
    const n = expectShape(name, entry, expectedShape);
    const elemSize = dtype === "float32" ? 4 : 1;
    let raw;
    if (storage === "inline") {
      if (typeof entry.data !== "string") {
        throw new NeuralInferenceError("bad-weights", `权重 ${name} 缺少 base64 data`);
      }
      raw = base64ToBytes(entry.data);
      if (raw.byteLength !== n * elemSize) {
        throw new NeuralInferenceError(
          "bad-weights",
          `权重 ${name} 字节数不符：期望 ${n * elemSize}，实际 ${raw.byteLength}（dtype=${dtype}）`,
        );
      }
    } else {
      const offset = entry.offset;
      const bytes = entry.bytes ?? n * elemSize;
      if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(bytes) || bytes !== n * elemSize) {
        throw new NeuralInferenceError("bad-weights", `权重 ${name} 的 bin offset/bytes 非法`);
      }
      if (offset + bytes > bin.byteLength) {
        throw new NeuralInferenceError(
          "bad-weights",
          `权重 ${name} 超出 binary 长度（offset=${offset}, bytes=${bytes}, binary=${bin.byteLength}）；manifest 与 .bin 是否配套？`,
        );
      }
      raw = bin.subarray(offset, offset + bytes);
    }
    if (dtype === "float32") return bytesToFloat32(raw, name);
    const scale = entry.scale;
    if (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0) {
      throw new NeuralInferenceError("bad-weights", `int8 权重 ${name} 缺少合法 per-tensor scale`);
    }
    const q = bytesToInt8(raw, name);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = q[i] * scale;
    return out;
  };
}

/** BatchNorm（running stats）+ ReLU 折叠系数；与 PyTorch eval 模式等价。 */
function foldBatchNorm(name, gamma, beta, mean, varArr, eps) {
  const n = gamma.length;
  const scale = new Float32Array(n);
  const shift = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = varArr[i] + eps;
    if (!(v > 0)) {
      throw new NeuralInferenceError("bad-weights", `权重 ${name} 的 running_var+eps 非法（${varArr[i]} + ${eps}）`);
    }
    const s = gamma[i] / Math.sqrt(v);
    scale[i] = s;
    shift[i] = beta[i] - mean[i] * s;
  }
  return { scale, shift };
}

/**
 * 加载并准备好权重（解码 base64/bin、折叠 BatchNorm）。
 *
 * 注意：float32 JSON 有 31 MiB，解码/折叠约几十 ms。manifest 对象/JSON 文本会被缓存，
 * 同一份权重反复调用只解码一次；搜索集成建议显式 `loadNeuralWeights` 一次后复用。
 * manifest 视为不可变：改权重请重新导出、不要在旧对象上原地改数值。
 *
 * @param {object|string|ArrayBuffer|Uint8Array} source 导出的 manifest 对象/JSON 文本/JSON 字节
 * @param {{ binary?: ArrayBuffer|Uint8Array, cache?: boolean }} [options]
 *   storage="bin" 时提供 .bin 数据；cache=false 可禁用 prepared 缓存
 * @returns prepared model（可反复传给 neuralForward / neuralActionScores / createNeuralAI）
 */
export function prepareNeuralWeights(source, options = {}) {
  if (source && typeof source === "object" && source.__neuralModel) return source;
  const useCache = options.cache !== false && options.binary === undefined;
  if (useCache) {
    if (typeof source === "string") {
      if (source === lastTextSource) return lastTextModel;
    } else if (source && typeof source === "object" && PREPARED_CACHE) {
      const hit = PREPARED_CACHE.get(source);
      if (hit) return hit;
    }
  }
  const model = prepareUncached(source, options);
  if (useCache) {
    if (typeof source === "string") {
      lastTextSource = source;
      lastTextModel = model;
    } else if (source && typeof source === "object" && PREPARED_CACHE) {
      PREPARED_CACHE.set(source, model);
    }
  }
  return model;
}

const PREPARED_CACHE = typeof WeakMap === "function" ? new WeakMap() : null;
let lastTextSource = null;
let lastTextModel = null;

function prepareUncached(source, options) {
  const manifest = normalizeManifest(source);
  if (!manifest || typeof manifest !== "object") {
    throw new NeuralInferenceError("bad-weights", "权重 manifest 不是对象");
  }
  if (manifest.format !== WEIGHTS_FORMAT) {
    throw new NeuralInferenceError("bad-weights", `权重 format=${JSON.stringify(manifest.format)}，期望 ${WEIGHTS_FORMAT}`);
  }
  const arch = validateArch(manifest);
  const read = makeTensorReader(manifest, options.binary);
  const { trunk } = arch;
  const eps = arch.bnEps;

  const convs = [];
  for (let i = 0; i < trunk.length; i++) {
    const ic = i === 0 ? N_CHANNELS : trunk[i - 1];
    const oc = trunk[i];
    const w = read(`conv${i}.w`, [oc, ic, 3, 3]);
    const b = read(`conv${i}.b`, [oc]);
    const gamma = read(`bn${i}.gamma`, [oc]);
    const beta = read(`bn${i}.beta`, [oc]);
    const mean = read(`bn${i}.mean`, [oc]);
    const varArr = read(`bn${i}.var`, [oc]);
    const { scale, shift } = foldBatchNorm(`bn${i}`, gamma, beta, mean, varArr, eps);
    convs.push({ ic, oc, w, b, scale, shift });
  }

  const policy1 = { w: read("policy1.w", [512, N_FLAT]), b: read("policy1.b", [512]), inDim: N_FLAT, outDim: 512 };
  const policy2 = { w: read("policy2.w", [N_ACTIONS, 512]), b: read("policy2.b", [N_ACTIONS]), inDim: 512, outDim: N_ACTIONS };
  const value1 = { w: read("value1.w", [256, N_FLAT]), b: read("value1.b", [256]), inDim: N_FLAT, outDim: 256 };
  const value2 = { w: read("value2.w", [1, 256]), b: read("value2.b", [1]), inDim: 256, outDim: 1 };

  const maxConv = Math.max(...trunk) * N_HW;
  const model = {
    __neuralModel: true,
    manifest,
    arch,
    params: Number.isInteger(manifest.params) ? manifest.params : 0,
    dtype: manifest.dtype,
    storage: manifest.storage ?? "inline",
    convs,
    policy1,
    policy2,
    value1,
    value2,
    buffers: {
      convA: new Float32Array(maxConv),
      convB: new Float32Array(maxConv),
      flat: new Float32Array(N_FLAT),
      hiddenPolicy: new Float32Array(512),
      hiddenValue: new Float32Array(256),
      logits: new Float32Array(N_ACTIONS),
    },
    stats: { forwards: 0, totalMs: 0, lastMs: 0 },
  };
  return model;
}

/** prepareNeuralWeights 的别名（语义更直观；同样带 prepared 缓存）。 */
export const loadNeuralWeights = prepareNeuralWeights;

function looksLikeWeights(value) {
  return !!value && typeof value === "object"
    && (value.__neuralModel === true
      || value.format === WEIGHTS_FORMAT
      || (value.tensors && typeof value.tensors === "object"));
}

/** 兼容 createNeuralAI(weights, options) 与 createNeuralAI({ weights, ...options })。 */
function splitAiArgs(first, second) {
  if (looksLikeWeights(first)) return { weights: first, options: second ?? {} };
  if (first && typeof first === "object"
    && !(typeof ArrayBuffer !== "undefined" && first instanceof ArrayBuffer)
    && !ArrayBuffer.isView(first)) {
    const options = { ...first };
    const weights = options.weights ?? null;
    delete options.weights;
    return { weights, options };
  }
  return { weights: first ?? null, options: second ?? {} };
}

// ---------------------------------------------------------------------------
// 观测编码（与 tools/ml/gen-selfplay.mjs / export-legacy.mjs 完全一致）
// ---------------------------------------------------------------------------

function isGameOver(state) {
  return !!state && state.winner !== null && state.winner !== undefined;
}

function arrayLikeLength(value) {
  return value && typeof value.length === "number" ? value.length : -1;
}

function assertPilotState(state) {
  if (!state || typeof state !== "object") {
    throw new NeuralInferenceError("bad-state", "state 为空或不是对象");
  }
  const rows = Number.isInteger(state.rows) ? state.rows : N_ROWS;
  const cols = Number.isInteger(state.cols) ? state.cols : N_COLS;
  if (rows !== N_ROWS || cols !== N_COLS) {
    throw new NeuralInferenceError(
      "unsupported-board-size",
      `神经推理只支持 ${N_ROWS} 行 × ${N_COLS} 列试点盘，收到 ${rows} 行 × ${cols} 列；其他规格需重新训练并导出权重`,
    );
  }
  if (!Array.isArray(state.players) || state.players.length !== 2) {
    throw new NeuralInferenceError("bad-state", "state.players 需要两个玩家位置");
  }
  for (let i = 0; i < 2; i++) {
    const p = state.players[i];
    if (!p || !Number.isInteger(p.c) || !Number.isInteger(p.r) || p.c < 0 || p.c >= N_COLS || p.r < 0 || p.r >= N_ROWS) {
      throw new NeuralInferenceError("bad-state", `state.players[${i}] 坐标非法: ${JSON.stringify(p)}`);
    }
  }
  if (state.turn !== 0 && state.turn !== 1) {
    throw new NeuralInferenceError("bad-state", `state.turn 必须是 0/1，收到 ${JSON.stringify(state.turn)}`);
  }
  if (arrayLikeLength(state.topWall) !== N_COLS) {
    throw new NeuralInferenceError("bad-state", `state.topWall 长度应为 ${N_COLS}，实际 ${arrayLikeLength(state.topWall)}`);
  }
  if (arrayLikeLength(state.vWall) !== (N_COLS - 1) * N_ROWS) {
    throw new NeuralInferenceError("bad-state", `state.vWall 长度应为 ${(N_COLS - 1) * N_ROWS}，实际 ${arrayLikeLength(state.vWall)}`);
  }
  if (arrayLikeLength(state.hWall) !== N_COLS * (N_ROWS - 1)) {
    throw new NeuralInferenceError("bad-state", `state.hWall 长度应为 ${N_COLS * (N_ROWS - 1)}，实际 ${arrayLikeLength(state.hWall)}`);
  }
  return { rows, cols, side: state.turn };
}

/**
 * 把 state 编码成网络输入：10×12×10 board（通道优先、行主序）+ 4 scalars。
 * 通道顺序与 tools/ml/export-legacy.mjs 一致：
 *   0 我方位置 / 1 对方位置 / 2 顶部封口 / 3 竖墙 / 4 横墙 /
 *   5 我方到终点距离(截断 30) / 6 对方距离 / 7 是否到我方回合 /
 *   8 我方剩余墙 / 9 对方剩余墙。
 * @param {object} state 规则内核状态
 * @param {0|1} [side] 视角，默认 state.turn
 */
export function buildObservation(state, side = state?.turn) {
  const info = assertPilotState(state);
  if (side !== 0 && side !== 1) {
    throw new NeuralInferenceError("bad-state", `side 必须是 0/1，收到 ${JSON.stringify(side)}`);
  }
  const W = N_COLS;
  const H = N_ROWS;
  const HW = W * H;
  const board = new Float32Array(N_CHANNELS * HW);
  const me = state.players[side];
  const opp = state.players[1 - side];
  board[0 * HW + me.r * W + me.c] = 1;
  board[1 * HW + opp.r * W + opp.c] = 1;
  for (let c = 0; c < W; c++) if (state.topWall[c]) board[2 * HW + c] = 1;
  for (let c = 0; c < W - 1; c++) {
    for (let r = 0; r < H; r++) {
      if (state.vWall[c * H + r]) board[3 * HW + r * W + c] = 1;
    }
  }
  for (let c = 0; c < W; c++) {
    for (let r = 0; r < H - 1; r++) {
      if (state.hWall[c * (H - 1) + r]) board[4 * HW + r * W + c] = 1;
    }
  }
  const dm = distanceOf(state, side);
  const dopp = distanceOf(state, 1 - side);
  const fill = (ch, v) => {
    const base = ch * HW;
    for (let i = 0; i < HW; i++) board[base + i] = v;
  };
  fill(5, Math.min(dm / 30, 1));
  fill(6, Math.min(dopp / 30, 1));
  fill(7, state.turn === side ? 1 : 0);
  const limit = Array.isArray(state.wallLimit) ? state.wallLimit : [state.wallLimit, state.wallLimit];
  const leftOf = (p) => {
    const lim = Number.isFinite(limit[p]) ? limit[p] : 30;
    const used = state.wallsUsed?.[p] ?? 0;
    return Math.max(0, lim - used);
  };
  fill(8, Math.min(leftOf(side) / 30, 1));
  fill(9, Math.min(leftOf(1 - side) / 30, 1));

  const scalars = [
    (dopp - dm) / 30,
    side === 0 ? 1 : 0,
    Math.min((state.plies ?? 0) / 240, 1),
    state.firstPlayer === 1 ? 1 : 0,
  ];
  return { board, scalars, side };
}

/** 232 维合法动作掩码（Uint8Array；对局结束返回全 0）。 */
export function legalActionMask(state) {
  assertPilotState(state);
  const mask = new Uint8Array(N_ACTIONS);
  if (isGameOver(state)) return mask;
  for (const action of legalActions(state)) {
    if (!validateAction(state, action).ok) continue;
    try {
      mask[encodeAction(action)] = 1;
    } catch {
      /* 编码失败的动作直接跳过；正常规则下不会发生 */
    }
  }
  return mask;
}

// ---------------------------------------------------------------------------
// 前向
// ---------------------------------------------------------------------------

function convForward(input, ic, oc, w, bias, out) {
  const W = N_COLS;
  const H = N_ROWS;
  const HW = W * H;
  for (let o = 0; o < oc; o++) {
    const ob = o * HW;
    const bo = bias[o];
    for (let i = 0; i < HW; i++) out[ob + i] = bo;
    for (let c = 0; c < ic; c++) {
      const ib = c * HW;
      const wb = (o * ic + c) * 9;
      for (let kh = 0; kh < 3; kh++) {
        const r0 = kh === 0 ? 1 : 0;
        const r1 = kh === 2 ? H - 1 : H;
        const ir = kh - 1;
        for (let kw = 0; kw < 3; kw++) {
          const wv = w[wb + kh * 3 + kw];
          if (wv === 0) continue;
          const c0 = kw === 0 ? 1 : 0;
          const c1 = kw === 2 ? W - 1 : W;
          const icr = kw - 1;
          for (let r = r0; r < r1; r++) {
            const orow = ob + r * W;
            const irow = ib + (r + ir) * W + icr;
            for (let cc = c0; cc < c1; cc++) out[orow + cc] += input[irow + cc] * wv;
          }
        }
      }
    }
  }
}

function bnRelu(buf, oc, scale, shift) {
  const HW = N_HW;
  for (let ch = 0; ch < oc; ch++) {
    const s = scale[ch];
    const t = shift[ch];
    const base = ch * HW;
    for (let i = 0; i < HW; i++) {
      const v = buf[base + i] * s + t;
      buf[base + i] = v > 0 ? v : 0;
    }
  }
}

function linear(w, b, x, out, inDim, outDim) {
  for (let o = 0; o < outDim; o++) {
    const base = o * inDim;
    let sum = b[o];
    for (let j = 0; j < inDim; j++) sum += w[base + j] * x[j];
    out[o] = sum;
  }
}

function linearRelu(w, b, x, out, inDim, outDim) {
  for (let o = 0; o < outDim; o++) {
    const base = o * inDim;
    let sum = b[o];
    for (let j = 0; j < inDim; j++) sum += w[base + j] * x[j];
    out[o] = sum > 0 ? sum : 0;
  }
}

function nowMs() {
  if (typeof performance !== "undefined" && performance && typeof performance.now === "function") return performance.now();
  return Date.now();
}

function normalizeBoard(board) {
  const n = N_CHANNELS * N_HW;
  if (!board || typeof board.length !== "number" || board.length !== n) {
    throw new NeuralInferenceError("bad-input", `board 需要长度 ${n}（10×12×10），实际 ${board?.length}`);
  }
  if (board instanceof Float32Array) {
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(board[i])) throw new NeuralInferenceError("bad-input", `board[${i}] 非有限数: ${board[i]}`);
    }
    return board;
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Number(board[i]);
    if (!Number.isFinite(v)) throw new NeuralInferenceError("bad-input", `board[${i}] 非有限数: ${board[i]}`);
    out[i] = v;
  }
  return out;
}

function normalizeScalars(scalars) {
  const n = 4;
  if (!scalars || typeof scalars.length !== "number" || scalars.length !== n) {
    throw new NeuralInferenceError("bad-input", `scalars 需要长度 ${n}，实际 ${scalars?.length}`);
  }
  if (scalars instanceof Float32Array) {
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(scalars[i])) throw new NeuralInferenceError("bad-input", `scalars[${i}] 非有限数: ${scalars[i]}`);
    }
    return scalars;
  }
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = Number(scalars[i]);
    if (!Number.isFinite(v)) throw new NeuralInferenceError("bad-input", `scalars[${i}] 非有限数: ${scalars[i]}`);
    out[i] = v;
  }
  return out;
}

function forwardPrepared(model, boardInput, scalarsInput) {
  const board = normalizeBoard(boardInput);
  const scalars = normalizeScalars(scalarsInput);
  const t0 = nowMs();
  const buffers = model.buffers;
  const convs = model.convs;
  let input = board;
  for (let i = 0; i < convs.length; i++) {
    const conv = convs[i];
    const out = i % 2 === 0 ? buffers.convA : buffers.convB;
    convForward(input, conv.ic, conv.oc, conv.w, conv.b, out);
    bnRelu(out, conv.oc, conv.scale, conv.shift);
    input = out;
  }
  const flat = buffers.flat;
  flat.set(input.subarray(0, N_FLAT - 4));
  flat[N_FLAT - 4] = scalars[0];
  flat[N_FLAT - 3] = scalars[1];
  flat[N_FLAT - 2] = scalars[2];
  flat[N_FLAT - 1] = scalars[3];

  const hp = buffers.hiddenPolicy;
  linearRelu(model.policy1.w, model.policy1.b, flat, hp, model.policy1.inDim, model.policy1.outDim);
  const rawLogits = buffers.logits;
  linear(model.policy2.w, model.policy2.b, hp, rawLogits, model.policy2.inDim, model.policy2.outDim);

  const hv = buffers.hiddenValue;
  linearRelu(model.value1.w, model.value1.b, flat, hv, model.value1.inDim, model.value1.outDim);
  let raw = model.value2.b[0];
  for (let j = 0; j < model.value2.inDim; j++) raw += model.value2.w[j] * hv[j];
  const value = Math.tanh(raw);

  for (let i = 0; i < N_ACTIONS; i++) {
    if (!Number.isFinite(rawLogits[i])) {
      throw new NeuralInferenceError("numerical-error", `前向出现非有限 logits[${i}]，权重可能损坏或输入异常`);
    }
  }
  if (!Number.isFinite(value)) {
    throw new NeuralInferenceError("numerical-error", "前向出现非有限 value，权重可能损坏或输入异常");
  }
  const elapsed = nowMs() - t0;
  model.stats.forwards++;
  model.stats.lastMs = elapsed;
  model.stats.totalMs += elapsed;
  return { logits: rawLogits.slice(), value, ms: elapsed };
}

/**
 * 低层前向：board（1200 或 10×12×10 拍平）+ 4 scalars -> { logits(232), value }。
 * logits 未做 mask/softmax；value 已经过 tanh（当前视角）。
 */
export function neuralForward(board, scalars, weights, options = {}) {
  const model = prepareNeuralWeights(weights, options);
  return forwardPrepared(model, board, scalars);
}

function normalizeTopK(topK) {
  if (topK === undefined || topK === null) return DEFAULT_TOP_K;
  if (!Number.isInteger(topK) || topK < 0) {
    throw new NeuralInferenceError("bad-argument", `topK 必须是 >= 0 的整数，收到 ${JSON.stringify(topK)}`);
  }
  return Math.min(topK, N_ACTIONS);
}

/**
 * 对 state 做一次完整推理，返回搜索可用的分数。
 *
 * @param {object} state 规则内核状态（10×12 试点盘）
 * @param {object|string|ArrayBuffer|Uint8Array} weights 权重 manifest / JSON / prepared model
 * @param {{ topK?: number, binary?: ArrayBuffer|Uint8Array }} [options]
 * @returns {{
 *   side: 0|1, logits: Float32Array, value: number,
 *   legalMask: Uint8Array, legalIndices: number[], probs: Float32Array,
 *   topK: Array<{index:number, logit:number, prob:number, action:object}>,
 *   bestIndex: number|null, bestAction: object|null, ms: number
 * }}
 */
export function neuralActionScores(state, weights, options = {}) {
  const model = prepareNeuralWeights(weights, { binary: options.binary });
  return scoresPrepared(model, state, options);
}

function scoresPrepared(model, state, options = {}) {
  const topK = normalizeTopK(options.topK);
  const info = assertPilotState(state);
  if (isGameOver(state)) {
    throw new NeuralInferenceError("game-over", "对局已结束，无法神经推理");
  }
  const side = info.side;
  const { board, scalars } = buildObservation(state, side);
  const { logits, value, ms } = forwardPrepared(model, board, scalars);
  const legalMask = legalActionMask(state);
  const legalIndices = [];
  for (let i = 0; i < N_ACTIONS; i++) if (legalMask[i]) legalIndices.push(i);

  const probs = new Float32Array(N_ACTIONS);
  let bestIndex = null;
  if (legalIndices.length > 0) {
    let max = -Infinity;
    for (const i of legalIndices) if (logits[i] > max) max = logits[i];
    let sum = 0;
    for (const i of legalIndices) {
      const e = Math.exp(logits[i] - max);
      probs[i] = e;
      sum += e;
    }
    if (!(sum > 0)) throw new NeuralInferenceError("numerical-error", "合法动作 softmax 归一化失败");
    for (const i of legalIndices) probs[i] /= sum;
    let bestLogit = -Infinity;
    for (const i of legalIndices) {
      if (logits[i] > bestLogit) {
        bestLogit = logits[i];
        bestIndex = i;
      }
    }
  }

  const sorted = legalIndices.slice().sort((a, b) => (logits[b] - logits[a]) || (a - b));
  const top = sorted.slice(0, topK).map((index) => ({
    index,
    logit: logits[index],
    prob: probs[index],
    action: decodeAction(index),
  }));

  return {
    side,
    logits,
    value,
    legalMask,
    legalIndices,
    probs,
    topK: top,
    bestIndex,
    bestAction: bestIndex === null ? null : decodeAction(bestIndex),
    ms,
  };
}

// ---------------------------------------------------------------------------
// 对外 AI 工厂
// ---------------------------------------------------------------------------

/**
 * 创建神经 AI：默认每步 greedy 取合法动作中 logit 最大者。
 *
 *   const ai = createNeuralAI(weights);            // (state, rng) => action | null
 *   const ai = createNeuralAI(weights, { topK: 8, fallback: state => ... });
 *   const ai = createNeuralAI({ weights });        // 也可以把 weights 放进 options
 *
 * 行为：
 *   - 对局结束 / state 为空 -> 返回 null；
 *   - 权重非法且有 fallback -> 构造不抛错，每次调用走 fallback（loadError 可查）；
 *   - 单步推理异常且有 fallback -> 吞掉异常走 fallback（onError 可观测）；
 *   - 没有 fallback 时异常原样抛出（NeuralInferenceError，code 可判）。
 *
 * @param {object|string|ArrayBuffer|Uint8Array} weights
 * @param {{ topK?: number, binary?: ArrayBuffer|Uint8Array,
 *           fallback?: ((state:object, rng?:Function)=>object|null)|null,
 *           onError?: ((error:Error, state:object)=>void)|null }} [options]
 */
export function createNeuralAI(weights, options = {}) {
  const { weights: w, options: opts } = splitAiArgs(weights, options);
  const fallback = typeof opts.fallback === "function" ? opts.fallback : null;
  const onError = typeof opts.onError === "function" ? opts.onError : null;
  const topK = normalizeTopK(opts.topK);

  let model = null;
  let loadError = null;
  try {
    model = prepareNeuralWeights(w, { binary: opts.binary });
  } catch (err) {
    if (!fallback) throw err;
    loadError = err;
  }

  const stats = { calls: 0, fallbacks: 0, errors: 0, lastMs: 0, totalMs: 0, forwards: 0 };

  function ai(state, rng) {
    stats.calls++;
    if (!state || isGameOver(state)) return null;
    const t0 = nowMs();
    let scores = null;
    if (model) {
      try {
        scores = scoresPrepared(model, state, { topK });
      } catch (err) {
        stats.errors++;
        if (onError) {
          try {
            onError(err, state);
          } catch {
            /* onError 本身出错不影响主流程 */
          }
        }
        if (!fallback) throw err;
      }
    }
    const elapsed = nowMs() - t0;
    stats.lastMs = elapsed;
    stats.totalMs += elapsed;
    if (scores && scores.bestAction) {
      stats.forwards++;
      return scores.bestAction;
    }
    if (!fallback) return null;
    stats.fallbacks++;
    return fallback(state, rng);
  }

  ai.scores = (state, scoreOptions = {}) => {
    if (!model) {
      throw loadError ?? new NeuralInferenceError("missing-weights", "神经 AI 没有可用权重");
    }
    return scoresPrepared(model, state, { topK, ...scoreOptions });
  };
  ai.actionIndex = (state) => {
    const scores = ai.scores(state);
    return scores.bestIndex;
  };
  ai.reset = () => {
    stats.calls = 0;
    stats.fallbacks = 0;
    stats.errors = 0;
    stats.lastMs = 0;
    stats.totalMs = 0;
    stats.forwards = 0;
  };
  ai.weights = w;
  ai.model = model;
  ai.loadError = loadError;
  ai.stats = stats;
  return ai;
}
