# ML 评测工具（独立于 P0）

本目录下的 ML 评测闭环：用固定种子的随机开局 + 平衡四格赛制，衡量候选 AI 相对参照
AI 的棋力，并输出可复现的每局原始记录与带 bootstrap 置信区间的汇总。

**与 P0 的关系**：P0 计划已废弃。本工具只复用 `src/rules.js`、`src/ai-master.js` 等
现有规则/AI 实现，**不 import `tools/p0/lib.mjs`，不读取或记录旧 P0 开局前缀**，
`tools/ml/gen-selfplay.mjs`、`export-legacy.mjs` 也保持原样。

文件：

| 文件 | 职责 |
| --- | --- |
| `tools/ml/openings.mjs` | 固定种子随机开局生成/读取（CLI：生成开局 JSON 文件） |
| `tools/ml/eval-match.mjs` | 平衡四格对局、逐局 raw JSONL、汇总 + bootstrap CI、dry-run |
| `tools/ml/README-eval.md` | 本文档 |

产物默认写到 `_extract/ml/eval/`（已在 `.gitignore` 的 `_extract/` 下，不入库）。

---

## 1. 快速开始（代理预算 smoke）

```bash
# 1) 生成 4 个固定种子开局（4 手随机前缀）
node tools/ml/openings.mjs --count 4 --seed 9000 --plies 4 \
  --out _extract/ml/eval/openings-9000.json

# 2) 四格 × 1 局、每步 40ms 的快速冒烟
node tools/ml/eval-match.mjs \
  --budget proxy \
  --openings _extract/ml/eval/openings-9000.json \
  --candidate hell --opponent master \
  --hell-ms 40 --opp-ms 40 \
  --games-per-cell 1 --max-plies 240 \
  --label smoke --out _extract/ml/eval/smoke.jsonl
```

也可以不预先生成开局文件，直接内存生成：

```bash
node tools/ml/eval-match.mjs --openings 4 --opening-plies 4 --games-per-cell 1 --label smoke
# --openings 传纯数字等价于 --opening-count 4
```

正式预算先 dry-run 看规模/耗时上界（**不落盘、不对局**）：

```bash
node tools/ml/eval-match.mjs --budget formal --dry-run
```

---

## 2. 赛制设计

每次运行固定打满 **4 个格子**：

| 格 | `firstPlayer` | `aiSeat`（候选方座位） |
| --- | --- | --- |
| 1 | 0 | 0 |
| 2 | 0 | 1 |
| 3 | 1 | 0 |
| 4 | 1 | 1 |

- **均衡**：每格 `gamesPerCell` 局，总对局 = `4 × gamesPerCell`，先手与座位完全平衡，
  避免把先手优势或座位差异误判成候选强度。
- **配对开局**：每个开局带固定 seed，并分别物化成 `firstPlayer=0/1` 两套具体走法。
  同一先手下、候选方换座位的两格使用**完全相同**的开局（前 N 手一致），使两组对局
  可直接配对比较；同一轮（round）内四个格子共用同一个开局 id。
- **双方 AI 每局重建实例**（计划/历史/重复惩罚状态不跨局泄漏），时间预算分别配置。
- **规则固定**：`createState(firstPlayer, { drawMode: "firstOnly" })`，`applyAction` 推进；
  超过 `--max-plies` 仍未终局记 **U**（unfinished）。
- **开局生成**：从初始局面开始，在合法且通过 `validateAction` 的行动里均匀随机取；
  任何提前终局的候选前缀会被确定性重试丢弃，重复走法也会重新生成。默认 6 手。
  因为合法行动里墙远多于走子，随机开局会偏「墙多」——这是随机合法前缀的正常分布，
  如需更贴近实战的开局策略，后续可在 `openings.mjs` 里加权重/过滤器（见「风险」）。

---

## 3. 命令与参数

### 3.1 `eval-match.mjs`

```bash
node tools/ml/eval-match.mjs [选项]
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--budget <proxy\|formal>` | `proxy` | 预算预设，见第 4 节 |
| `--candidate <agent>` | `hell` | 候选方（被评测方），见第 5 节 |
| `--opponent <agent>` | `master` | 参照方，取值同候选方 |
| `--games-per-cell <n>` | 按预算 | 每格局数，总对局 = 4n |
| `--games <n>` | — | 总对局数，必须是 4 的倍数；与 `--games-per-cell` 二选一 |
| `--openings <file\|count>` | — | 开局文件；纯数字等价于 `--opening-count` |
| `--opening-count <n>` | 按预算 | 内存生成开局数量 |
| `--opening-seed <n>` | `9000` | 开局种子 |
| `--opening-plies <n>` | `6` | 每个开局随机手数（0 表示无开局） |
| `--hell-ms <n>` | 按预算 | **候选方**每步时限（历史命名；`--candidate-ms` 同义） |
| `--opp-ms <n>` | 按预算 | **参照方**每步时限（`--opponent-ms` 同义） |
| `--max-plies <n>` | 按预算 | 单局手数上限，超过记 U |
| `--bootstrap <n>` | 按预算 | bootstrap 重采样次数；`0` 关闭 CI（CI 记 null） |
| `--label <name>` | `<candidate>-vs-<opponent>` | 实验标签，进入 `gameId` 与默认输出路径 |
| `--out <file.jsonl>` | `_extract/ml/eval/<label>-<budget>.jsonl` | 每局 raw JSONL；汇总写到同名 `.summary.json` |
| `--no-moves` | 关 | 不把完整手顺写进 JSONL（默认写入，便于复盘/复现） |
| `--weights <file>` | — | neural agent 权重路径 |
| `--neural-module <file>` | `src/ai-neural.js` | neural agent 模块（临时实验可指向别处） |
| `--dry-run` | 关 | 只解析配置/开局并打印 JSON（含耗时上界），不落盘、不对局 |
| `--help` | — | 帮助 |

> 注意：`--hell-ms` 是「候选方预算」的历史命名。ML gate 如果候选是 3s 的神经引导版、
> 参照是 28s 的地狱，就用 `--hell-ms 3000 --opp-ms 28000`。

### 3.2 `openings.mjs`

```bash
node tools/ml/openings.mjs [--count 8] [--seed 9000] [--plies 6] [--out file.json]
# 不传 --out 时把 JSON 打到 stdout
```

输出格式：

```json
{
  "version": "ml-openings-v1",
  "seed": 9000,
  "plies": 6,
  "count": 8,
  "openings": [
    {
      "id": "op-9000-0000",
      "seed": 305744572,
      "plies": 6,
      "moves": {
        "0": [{"type": "wall", "kind": "h", "c": 6, "r": 9}, ...],
        "1": [{"type": "wall", "kind": "v", "c": 0, "r": 3}, ...]
      }
    }
  ]
}
```

`moves["0"] / moves["1"]` 是同一个开局种子分别在先手 0/1 下物化出的合法前缀。
`eval-match.mjs --openings` 同时兼容：

- `{ "openings": [...] }`
- 裸数组 `[...]`
- JSONL（每行一个开局对象）
- 旧的单一前缀格式 `{ "moves": [...] }`（先手 0/1 共用，不推荐）

---

## 4. 预算预设

| 预设 | 每格局数 | 候选预算 | 参照预算 | 手数上限 | 开局 | bootstrap |
| --- | --- | --- | --- | --- | --- | --- |
| `proxy`（代理预算） | 2 | 150ms | 150ms | 240 | 8 | 1000 |
| `formal`（正式预算） | 1 | 3000ms | 28000ms | 400 | 16 | 2000 |

- **proxy**：日常快速迭代，几分钟以内；先看趋势，不下结论。
- **formal**：对齐 ML pilot gate 的口径（约 3s 候选 vs 28s 地狱/A1），单轮可能数小时，
  务必先 `--dry-run` 估算并确认机器空闲。显式 `--hell-ms` / `--opp-ms` 永远覆盖预设。
- 参照方如果是 `master`（`maxDepth=6` 封顶），实际可能用不满 28s；要「真·地狱 28s」请
  显式 `--opponent hell --opp-ms 28000`。

---

## 5. Agent 配置

内置（均通过 `createMasterAI(config)` 每局新建实例）：

| 名称 | 来源配置 |
| --- | --- |
| `master` | 与 `src/ai.js` 的 `AI.master` 一致：1200ms、maxDepth 6、锁路、防重复 |
| `grandmaster` | `src/plus-config.js` 的 `createGrandmasterConfig()`：3000ms、maxDepth 7、计划走动/回退、必经路保护 |
| `grandmasterPlus` / `grandmasterplus` | `src/plus-config.js` 的 `createGrandmasterPlusConfig()`：3000ms + 100ms 返回缓冲、A1 routeWalls=6、legacy evalRaceMode |
| `hell` | `src/hell-config.js` 的 `createHellConfig()`：28000ms、maxDepth 12、routeWalls=6、smartExit |
| `random` | 纯随机合法行动（仅作 sanity check / 基线对照） |
| `neural[:weightsPath]` | 预留接口，见下 |

每步预算由 `--hell-ms` / `--opp-ms` 覆盖对应 config 的 `timeMs`。完整 config 会写进
每局 JSONL 的 `candidate.config` / `opponent.config`，并用 `configHash` 做快照。

### 预留的 neural agent 工厂接口

`task-2` 的 `src/ai-neural.js` 交付后即可直接接入，本工具无需改动。适配器支持两种模块契约
（用 `--neural-module` 可临时指向别的模块做 A/B 实验）：

**契约 A（推荐）**：模块导出 `createNeuralAgent(options)`，返回同步策略函数：

```js
// src/ai-neural.js
export async function createNeuralAgent({ weightsPath, timeMs, role, seed }) {
  // role: "candidate" | "opponent"
  // 返回同步策略函数 (state, rng) => action
  // action: {type:"move", dir:"up"|"down"|"left"|"right"}
  //       | {type:"wall", kind:"v"|"h"|"top", c, r}
  const agent = (state, rng) => { /* ... */ };
  agent.reset = () => {};      // 可选
  agent.stats = {};            // 可选
  return agent;
}
```

**契约 B（兼容 task-2 当前的 `createNeuralAI` 风格）**：模块导出
`createNeuralAI(weights, options)` 时，本工具会从 `--weights` / `neural:<path>` 读取 JSON
权重再调用它：

```js
export function createNeuralAI(weights, options) {
  return (state, rng) => action; // 同步
}
```

用法（等 `tools/ml/export-weights.py` 产出权重后）：

```bash
# 契约 A
node tools/ml/eval-match.mjs --candidate neural:_extract/ml/weights.json \
  --opponent hell --hell-ms 3000 --opp-ms 28000 \
  --openings _extract/ml/eval/openings-9000.json --games-per-cell 2 --label neural-vs-hell

# 契约 B（模块只导出 createNeuralAI 时）
node tools/ml/eval-match.mjs --candidate neural --weights _extract/ml/weights.json \
  --opponent hell --hell-ms 3000 --opp-ms 28000 --games-per-cell 2 --label neural-vs-hell
```

- `neural`（不带路径）会配合 `--weights` 使用；`neural:<weightsPath>` 直接内联权重路径；
- `--neural-module other.js` 可临时替换模块，便于 A/B 两个 neural 模块；
- 工厂可以是 async；返回的策略函数必须是**同步**的（对局循环同步调用）；
- 模块被惰性 import：只有实际用到 `neural` 时才会加载；缺模块/缺权重都会给出明确错误，
  不影响内置 AI 的评测。
- 适配器已用本地 fake 模块验证过契约 A/B 的调用链；真实权重对局尚未跑（等 task-2 交付
  权重后做一次 neural vs random/hell 的 smoke 即可）。

---

## 6. 输出格式

### 6.1 每局 raw JSONL（一行一局）

默认 `<out>.jsonl`，逐局 append（中途崩溃也保留已完成部分）。主要字段：

| 字段 | 说明 |
| --- | --- |
| `version` | `ml-eval-game-v1` |
| `gameId` | `<label>-r<round>-fp<firstPlayer>-ai<aiSeat>-<openingId>`，全局唯一 |
| `firstPlayer` | 先手方 0/1 |
| `aiSeat` / `opponentSeat` | 候选方/参照方座位 |
| `candidate` / `opponent` | `{spec, name, timeMs, configHash, config}` |
| `opening` | `{id, seed, plies, source}` |
| `seed` | 本局 RNG 种子（由开局 seed + 格 + round 派生，可复现） |
| `winner` | `0` / `1` / `"draw"` / `null`（未终局） |
| `result` | 候选方视角 `W` / `D` / `L` / `U` |
| `plies` | 总手数（含开局前缀） |
| `error` | AI 抛错/非法行动/开局异常时的说明，正常为 `null` |
| `durationMs` | 本局耗时 |
| `moves` | 完整手顺（`--no-moves` 时不写） |

### 6.2 汇总 JSON

默认 `<out>.summary.json`，结构：

```jsonc
{
  "version": "ml-eval-v1",
  "label": "smoke",
  "budget": "proxy",
  "config": {
    "candidate": { "spec": "hell", "timeMs": 40 },
    "opponent": { "spec": "master", "timeMs": 40 },
    "gamesPerCell": 1, "totalGames": 4, "maxPlies": 240,
    "drawMode": "firstOnly", "bootstrap": 500,
    "openings": { "source": "file", "count": 4, "seed": 9000, "plies": 4, "sha256": "..." }
  },
  "totals": { "games": 4, "completed": 4, "unfinished": 0, "errors": 0 },
  "overall":  { "games": 4, "completed": 4, "w": 2, "d": 0, "l": 2, "u": 0,
                "score": 0.5, "ci95": [0.0, 1.0], "rates": {"w":0.5,"d":0,"l":0.5,"u":0} },
  "byFirstPlayer": { "0": { ...同上... }, "1": { ... } },
  "byAiSeat":      { "0": { ... }, "1": { ... } },
  "cells": [
    { "firstPlayer": 0, "aiSeat": 0, "opponentSeat": 1, ...同上... },
    { "firstPlayer": 0, "aiSeat": 1, ... },
    { "firstPlayer": 1, "aiSeat": 0, ... },
    { "firstPlayer": 1, "aiSeat": 1, ... }
  ],
  "gameScores": [ { "gameId": "...", "result": "W", "score": 1, ... } ],
  "files": { "games": "...", "summary": "..." }
}
```

### 6.3 指标口径

- **W / D / L / U**：候选方视角胜/平/负/未完成；`rates` 以该组**全部对局**为分母。
- **score** = `(W + 0.5·D) / (W + D + L)`，**U 不计入**；无完成局时为 `null`。
  想保守处理 U 可在后续版本加 `scoreWithU`，当前以「U 单独报告 + 不污染 score」为准。
- **ci95**：对已完成对局的得分序列做 `--bootstrap` 次有放回重采样，取 2.5%/97.5%
  百分位；种子由开局 seed + 分组名派生，**同一数据重算结果稳定**。样本少时区间会很宽，
  这是如实反映不确定性，不要用 4~8 局的 CI 下强结论。

---

## 7. 可复现性说明

- 开局、每局 RNG 种子、对局调度、bootstrap 种子全部由固定整数派生，**随机源可复现**；
- 但 `master/grandmaster/hell` 是**时间预算型搜索**：同一 seed 在机器负载不同时可能走到
  不同深度、产生不同结果。固定 seed 保证「输入/调度可复现」，不保证「逐手结果完全可复现」；
- 正式实验建议：同一配置至少跑 2~3 轮（换 `--label`/`--out` 保留各轮 JSONL），
  在固定机器、空闲时段执行；proxy 结果只用于方向判断；
- `--dry-run` 打印的 `estimate.upperBoundMs` 是「每步都吃满较大预算 × 手数上限」的粗上界，
  实际通常明显更短。

---

## 8. 未完成 / 风险

1. **neural agent 尚未接入**：`src/ai-neural.js` 由 task-2 交付；本工具只留了惰性 import
   接口，已用手写内置 AI 验证对局/汇总链路，缺失时错误信息明确。
2. **formal 预算成本高**：默认 4 局 × 400 手上限，参照 28s/步时单轮可能数小时；
   尚无并行/分片（未按格或按局拆进程）。需要时可在外部按 `--label` 拆多次运行后合并。
3. **无断点续跑**：中途中断时 JSONL 保留已完成局，但不会生成 summary；重跑会覆盖同名文件。
4. **开局分布偏墙**：均匀随机合法行动导致开局前缀墙多、走子少；若后续发现开局
   对结论影响大，可在 `openings.mjs` 增加「走子权重 / 去重更严格 / 指定开局库」。
5. **U 的定义**：只有 `winner === null` 或 AI 异常时记 U；规则本身没有自动和棋，
   `--max-plies` 是唯一未完成来源（正常对局通常会越线终局）。
6. **参数兼容**：`--hell-ms` 沿用 ML pilot 的历史命名（= 候选方预算），已提供
   `--candidate-ms` 同义参数；接入新脚本时建议用新名字，避免「候选不是 hell」时歧义。
7. **只支持 10×12 默认棋盘**：工具直接用默认 `createState`，不暴露多规格棋盘参数；
   ML 试点当前也只针对 10×12。
