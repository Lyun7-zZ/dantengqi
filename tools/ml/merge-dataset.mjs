/**
 * 合并自对弈分片并输出统计/哈希。
 *
 * 用法：
 *   node tools/ml/merge-dataset.mjs --dir _extract/ml/selfplay-500ms --out _extract/ml/selfplay-500ms/all.jsonl
 */

import { createReadStream, createWriteStream, mkdirSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";

const arg = (name, def) => {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : def;
};
const dir = arg("dir", "_extract/ml/selfplay-500ms");
const out = arg("out", join(dir, "all.jsonl"));
mkdirSync(dirname(out), { recursive: true });
const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl") && f !== "all.jsonl").sort();
if (!files.length) throw new Error(`no .jsonl in ${dir}`);

const hash = createHash("sha256");
const ws = createWriteStream(out);
const stats = { files: files.length, samples: 0, games: 0, firstPlayer: { 0: 0, 1: 0 }, actions: {}, values: { "-1": 0, "0": 0, "1": 0 }, results: {} };
const gameIds = new Set();
let bad = 0;
for (const f of files) {
  const rl = createInterface({ input: createReadStream(join(dir, f)), crlfDelay: Infinity });
  let fileSamples = 0;
  for await (const line of rl) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { bad++; continue; }
    if (!Array.isArray(r.board) || r.board.length !== 1200 || !Array.isArray(r.legal) || r.legal.length !== 232) { bad++; continue; }
    if (!Number.isInteger(r.action) || r.action < 0 || r.action >= 232) { bad++; continue; }
    const s = JSON.stringify(r) + "\n";
    ws.write(s);
    hash.update(s);
    stats.samples++;
    fileSamples++;
    if (!gameIds.has(r.gameId)) { gameIds.add(r.gameId); stats.games++; }
    stats.firstPlayer[r.firstPlayer] = (stats.firstPlayer[r.firstPlayer] || 0) + 1;
    const k = r.action < 4 ? "move" : r.action < 112 ? "v" : r.action < 222 ? "h" : "top";
    stats.actions[k] = (stats.actions[k] || 0) + 1;
    stats.values[String(r.value)] = (stats.values[String(r.value)] || 0) + 1;
    stats.results[r.result] = (stats.results[r.result] || 0) + 1;
    if (stats.samples % 5000 === 0) process.stdout.write(`\r${stats.samples} samples / ${stats.games} games`);
  }
  process.stdout.write(`\r${f}: ${fileSamples} samples\n`);
}
ws.end();
await new Promise((resolve) => ws.on("finish", resolve));
stats.bad = bad;
stats.output = out;
stats.sha256 = hash.digest("hex");
console.log(JSON.stringify(stats, null, 1));
