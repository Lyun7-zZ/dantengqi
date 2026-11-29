import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { replayGame } from "../../src/game-library.js";

const rows = [];
let invalid = 0;
for (const f of readdirSync("_extract/v2/pilot/games").filter((x) => x.endsWith(".json"))) {
  const d = JSON.parse(readFileSync(`_extract/v2/pilot/games/${f}`, "utf8"));
  if (d.meta.levels.includes("hell")) continue;
  if (!replayGame(d.gl).ok) invalid++;
  rows.push({ gameId: d.meta.gameId, sizeKey: d.meta.sizeKey, unitId: d.meta.unitId,
    result: d.result, plies: d.diag.plies, ms: d.diag.elapsedMs, terminal: d.result !== "U" });
}
const out = { total: rows.length, invalid, terminal: rows.filter((r) => r.terminal).length, rows };
writeFileSync("_extract/v2r/audit18.json", JSON.stringify(out, null, 1));
console.log(JSON.stringify({ total: out.total, invalid, terminal: out.terminal }, null, 1));
