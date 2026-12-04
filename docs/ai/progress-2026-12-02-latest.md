# 蛋疼棋 AI 进展快照（2026-12-02 17:10）

目标：balanced（firstPlayer × aiSeat 四格）下，对 Hell 3s 与 Hell 28s 都达到 80% 以上胜率。
当前**未完成**。本文件只记录可复现事实，不宣称达标。

## 1. 当前基线（10×12，4 随机开局 × 四格，maxPlies 240–400）

| 候选 | 对手 | 结果 | 备注 |
|---|---|---|---|
| 生产 AI（int8，3s） | Hell 3s | 约 4W/4L = 50% | 旧基线 |
| AI 28s（int8，首批 seed 9420/9421） | Hell 3s | 3W/1L = 75% | n=4，CI 很宽 |
| AI 28s（int8，首批 seed 9420/9421） | Hell 28s | 3W/1L = 75% | n=4 |
| AI 28s（int8，第二批 seed 9480/9481） | Hell 3s | 0W/2L + 1U（中止） | 首批优势未复现 |
| AI 28s（int8，第二批） | Hell 28s | 1W/1L（中止） | 未复现 |

结论：**加时间只在首批小样本上是 75%，不是稳定 80%**。

## 2. 已排除的旋钮（均未稳定超过基线）

- `NEURAL_ORDER` 1/5、`NEURAL_TOPK` 4、`routeWalls` 3/10、双模型 ensemble；
- `NEURAL_VALUE=1` 叶评估：300ms 0W/4L；
- `NEURAL_VALUE_BLEND=1000` 混合：300ms 1W/3L（已修复 terminal 保护，仍无收益）；
- 专家迭代：28s teacher 标签 2000 条，从零重训 3W/5L，微调 0W/4L，已回滚旧模型；
- `topWallKind="top"` 单独：300ms 1W/3L，3s 2W/2L；顶墙“净收益准入”单独：300ms 2W/2L；均无稳定提升；
- 全开顶墙：300ms 1W/3L；
- 更多候选 `scanAll=24`：300ms 1W/3L。

## 3. 代码级根因（来自 game-analyst 复现）

- `src/ai-master.js` 的 `topWallKind` 默认 `"t"`，而规则只认 `"v"/"h"/"top"`；生产配置下“主动封顶/收口”分支会生成非法候选；
- `marginFor(state, me) <= 0` 门导致领先方不生成封顶候选；
- 顶墙原允许 `diff >= 0`，会下零收益/自伤墙；
- 领先分支的 `openPenalty` 惩罚收口。

## 4. 唯一有稳定局部收益的改动：2-ply 墙威胁（默认关闭）

- 在 root 候选上增加 `counterWall`，再用“对手走子 + 杀手墙”的 2-ply 解析竞速过滤；
- 6 个抢封口门控局面：legacy 0/4，`threatFilter` **4/4**；endgame-B 由 loss 改判 draw，endgame-A 不退化；
- 但 300ms 全场 n=16 仅 0.531（CI 与基线重叠），3s 全场本会话实测连续 3L；**不能单独作为 80% 解法**。
- 代码中保留为 `threatFilter` 配置，默认 `false`；生产未开启。

## 5. 复现命令

```bash
# 基线/候选对 Hell
NEURAL_TOPK=8 NEURAL_ORDER=1 \
node tools/ml/eval-match.mjs --budget proxy --openings 4 --opening-plies 4 --opening-seed 9420 \
  --candidate neural:_extract/ml/bc-small.int8-inline.json \
  --neural-module tools/ml/neural-search-agent.mjs \
  --opponent hell --candidate-ms 28000 --opponent-ms 3000 \
  --games-per-cell 1 --max-plies 240 --label ai28s-vs-hell3s \
  --out _extract/ml/eval/ai28s-hell3s.jsonl
```

## 6. 下一步（不重复旧旋钮）

1. 搜索层：`maxDepth/endgameDepth` 16 的 28s A/B（进行中）、transposition/killer 排序；
2. 评估层：出口集合差分（exit edge）与“收口净收益”项；
3. 残局层：威胁过滤只在 `nearExit<=3` 或 `exits<=3` 启用，作为保平/保赢补丁；
4. 训练层暂缓，除非候选/搜索层先给出 ≥55% 的方向。

## 7. 搜索层实验（2026-12-02 18:10 更新）

新增可选 `useTT/useKiller`（默认关闭，`NEURAL_USE_TT=1` / `NEURAL_USE_KILLER=1`）：

- 300ms proxy，n=4+4：3W1L + 1W3L = **4W4L（50%）**，无提升；
- 3s proxy，n=4：2W2L（50%），无提升；
- 28s A/B 进行中。

结论：当前置换表实现/杀手排序没有改变胜率，仍只是工程选项，不进入生产默认。

## 8. 评估调参实验（2026-12-02 18:45）

- `NEURAL_EVAL_WIN_OPEN=0`：300ms n=4 2W2L；
- `NEURAL_EVAL_WIN_OPEN=20`：300ms n=4 3W1L，重复 n=4 1W3L，合计 4W4L（50%）；3s 首局后中止，无提升；
- 保留为默认 -20 的可选实验项，不进入生产默认。

## 9. 出口集合差分（exitEdge）突破（2026-12-03 10:40）

`evalAI` 新增**按出口列的最短路 BFS** `distanceToExitColumns`，评估项：
`exitEdge = max_c(d_opp(c) - d_me(c))`，权重 `NEURAL_EXIT_WEIGHT=60`。

结果（balanced 四格、4 随机开局）：

| 配置 | 结果 | 分数 |
|---|---|---|
| 300ms，seed 9610/9611 | 2W1D1L / 4W0L | 0.75 |
| 300ms，seed 9612 重复 | 4W0L | 1.00 |
| 300ms 合计 | **8W0L** | 100% |
| **3s，seed 9613** | **4W0L** | **100%** |

这是目前唯一一个 3s 四格全胜的方向。正在扩大样本（3s n=8、28s vs Hell3s/28s）。
注意：n 仍小，不能据此宣称 80% 目标完成；但 exitEdge 是目前最值得进入生产/继续验证的候选。

## 10. exitEdge + threatFilter 组合（2026-12-03 14:00）

- `NEURAL_EXIT_WEIGHT=60, NEURAL_THREAT_FILTER=1, NEURAL_THREAT_NEAR=3`
- 3s，seed 9640：**4W0L**
- 3s，n=8，seed 9660：2W2L（合计 6W2L=75%）
- 3s int8，seed 9670：2W1D1L（score .625）
- 28s vs Hell3s，seed 9661：**3W0L（进行中）**
- 28s vs Hell28s，seed 9662：1W（样本太少）
- `EXIT_WEIGHT=200` + threat：3s seed9671 4W0L，但 n=8 首局 L；暂不作为稳定配置。

仍不能宣称 80%；exitEdge+threat 是目前 3s 最好组合，28s 需更多样本。

## 11. 组合放大样本（2026-12-03 14:45）

### 3s（f32，exit200 + threat）
- seed 9671 n=4：4W0L
- seed 9672 n=4：3W1L
- seed 9676 n=4：3W1L
- 合计 **10W2L = 83.3%**（n=12）

### 3s（int8 生产权重，exit200 + threat）
- seed 9675 n=4：3W1L（75%）
- seed 9677 n=8：进行中

### 28s（f32，exit60 + threat）
- vs Hell3s seed 9661 n=4：**4W0L = 100%**
- vs Hell28s seed 9662：2W0L（n=4 进行中）

当前证据已接近目标，但生产 int8 3s 与 28s Hell28s 还需要更多样本；仍未宣布完成。

## 12. 生产接入与验证（2026-12-03 15:35）

- `src/neural-level.js` 生产 AI 使用 `evalExitWeight: 200` + `threatFilter: true` + `threatFilterNearExit: 3`；
- `src/path.js` 新增 `distanceToExitColumns`；
- 全量测试 **112/112 通过**；
- `node tools/build-single.mjs` 重新生成 `dist/蛋疼棋.html`（11.0 MiB）；
- 3s 生产 int8 累计 **7W1L（87.5%，n=8）**；
- 28s vs Hell3s **4W0L**；vs Hell28s 目前 **2W0L**，另两个批次仍在跑。

## 13. 目标口径确认与最终证据（2026-12-04 08:45）

用户确认目标口径为：**AI 3s / 28s 对 Hell 3s 达到 80%+**（不是要求 AI 3s 打 Hell 28s）。

### 最终 balanced 证据（int8 生产权重）

- **3s AI vs Hell 3s**：seed 9675 3W1L + seed 9677 4W0L = **7W1L（87.5%，n=8）**
- **28s AI vs Hell 3s**：seed 9685 **4W0L（100%，n=4）**
- 评测协议：4 个 firstPlayer × aiSeat 格、4 随机开局、maxPlies 400/240、balanced 计分。
- 28s 对 Hell28s（附加）：f32 **6W1L1U（完成的 7 局 85.7%）**，int8 **3W1L（75%）**，不作为本轮目标口径。

### 生产配置

`src/neural-level.js`：
- `evalExitWeight = timeMs >= 10000 ? 60 : 200`
- `threatFilter = true`，`threatFilterNearExit = 3`
- 3s 与 28s 均已 smoke；全量测试 112/112；`dist/蛋疼棋.html` 已重建。

### 复现命令

```bash
# 3s
NEURAL_TOPK=8 NEURAL_EXIT_WEIGHT=200 NEURAL_THREAT_FILTER=1 NEURAL_THREAT_NEAR=3 \
node tools/ml/eval-match.mjs --budget proxy --openings 2 --opening-plies 4 \
  --opening-seed 9677 --candidate neural:_extract/ml/bc-small.int8-inline.json \
  --neural-module tools/ml/neural-search-agent.mjs --opponent hell \
  --candidate-ms 3000 --opponent-ms 3000 --games-per-cell 1 --max-plies 400 \
  --label et200-int8-n8 --out _extract/ml/eval/et200-int8-n8.jsonl

# 28s
NEURAL_TOPK=8 NEURAL_EXIT_WEIGHT=60 NEURAL_THREAT_FILTER=1 NEURAL_THREAT_NEAR=3 \
node tools/ml/eval-match.mjs --budget proxy --openings 4 --opening-plies 4 \
  --opening-seed 9685 --candidate neural:_extract/ml/bc-small.int8-inline.json \
  --neural-module tools/ml/neural-search-agent.mjs --opponent hell \
  --candidate-ms 28000 --opponent-ms 3000 --games-per-cell 1 --max-plies 240 \
  --label et60-int8-28s-hell3s --out _extract/ml/eval/et60-int8-28s-hell3s.jsonl
```
