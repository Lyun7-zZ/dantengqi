#!/usr/bin/env node
/**
 * 把 int8-inline 权重整理成浏览器可直接 import 的模块：
 *   _extract/ml/bc-small.int8-inline.json → src/neural-weights.js
 *
 * 该文件体积约 7.8 MiB，是为了让单文件版/Worker 不依赖 fetch。
 * 重新训练后执行：
 *   /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py \
 *     --checkpoint _extract/ml/bc-small.pt \
 *     --out _extract/ml/bc-small.int8-inline.json --quantize int8 --format json
 *   node tools/ml/export-browser-weights.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(new URL("../..", import.meta.url).pathname);
const src = resolve(root, "_extract/ml/bc-small.int8-inline.json");
const out = resolve(root, "src/neural-weights.js");

const model = JSON.parse(readFileSync(src, "utf8"));
if (model.format !== "dantengqi-neural-v1" || model.dtype !== "int8") {
  throw new Error(`unexpected model format: ${model.format}/${model.dtype}`);
}

const header = [
  "// 由 tools/ml/export-browser-weights.mjs 生成，请勿手改。",
  "// 来源：_extract/ml/bc-small.int8-inline.json（int8 inline 权重）。",
  `// fork: ${model.arch?.kind ?? "SmallNet"}, params: ${model.params ?? "?"}, sourceSha256: ${model.source?.checkpointSha256 ?? "?"}`,
  "",
].join("\n");

writeFileSync(out, `${header}export const NEURAL_WEIGHTS = ${JSON.stringify(model)};\n`, "utf8");
console.log(`wrote ${out} (${(JSON.stringify(model).length / 1024 / 1024).toFixed(2)} MiB)`);
