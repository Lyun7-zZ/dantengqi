/** V2-0R：从 840 清单保留 630 非地狱槽位，冻结 3h/2400 上限。 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";

const OUT = "_extract/v2r";
mkdirSync(OUT, { recursive: true });
const old = JSON.parse(readFileSync("_extract/v2/schedule.json", "utf8"));
const schedule = old.filter((x) => !x.levels.includes("hell"));
if (schedule.length !== 630) throw new Error("schedule " + schedule.length);
const units = new Set(schedule.map((x) => `${x.sizeKey}|${x.unitId}`));
if (units.size !== 63) throw new Error("units " + units.size);
const sha = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");

const pilot12 = schedule.filter((x) =>
  x.standard && ["normal-master", "hard-grandmaster"].includes(x.unitId)
);
if (pilot12.length !== 12) throw new Error("pilot12 " + pilot12.length);

// 原 24 局试运行中的 18 个非地狱槽位
const oldPilot = JSON.parse(readFileSync("_extract/v2/pilot.json", "utf8"));
const pilot18 = oldPilot.filter((x) => !x.levels.includes("hell"));
if (pilot18.length !== 18) throw new Error("pilot18 " + pilot18.length);

const commit = (() => { try { return execSync("git rev-parse HEAD", { encoding: "utf8" }).trim(); } catch { return "unknown"; } })();
for (const it of schedule) {
  it.cap = 2400;
  it.wallMs = 3 * 3600 * 1000;
  it.protocol = "v2r";
}
writeFileSync(`${OUT}/manifest.json`, JSON.stringify({
  schema: "gl-ai-v2r", commit, levels: ["easy", "normal", "hard", "master", "grandmaster", "grandmasterPlus"],
  total: 630, pilot18: 18, pilot12: 12, units: 63,
  maxWallMs: 3 * 3600 * 1000, cap: 2400,
  scheduleHash: sha(schedule), pilot12Hash: sha(pilot12), createdAt: new Date().toISOString(),
}, null, 1));
writeFileSync(`${OUT}/schedule.json`, JSON.stringify(schedule, null, 1));
writeFileSync(`${OUT}/pilot12.json`, JSON.stringify(pilot12, null, 1));
writeFileSync(`${OUT}/pilot18.json`, JSON.stringify(pilot18, null, 1));
console.log(JSON.stringify({ total: 630, units: 63, pilot12: 12, pilot18: 18, hash: sha(schedule) }, null, 1));
