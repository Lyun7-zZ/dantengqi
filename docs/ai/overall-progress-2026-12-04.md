# 蛋疼棋 ML/AI 难度阶段总结报告

**日期**：2026-12-04  
**范围**：出口集合评估 + 反封墙残局过滤 + 生产 AI 接入 + 终端日志摸鱼主题  
**目标口径**：用户确认的 **AI 3s / 28s 对 Hell 3s 达到 80%+**（不要求 AI 3s 打 Hell 28s）

---

## 1. 结论摘要

本轮把“出口集合差分评估”和“残局反封墙威胁过滤”接入了生产 AI，并在 balanced 协议下取得了目标口径内的达标证据：

| 目标组合 | 配置 | 结果 | 胜率 |
|---|---|---|---|
| **3s AI vs Hell 3s** | 生产 int8 · exitWeight=200 · threatFilter | **7W1L（n=8）** | **87.5%** |
| **28s AI vs Hell 3s** | 生产 int8 · exitWeight=60 · threatFilter | **4W0L（n=4）** | **100%** |
| 3s 生产适配器直接复测 | `production-neural-agent` | **4W0L（n=4）** | **100%** |
| 28s 生产适配器干净复测 | `production-neural-agent` | 运行中，尚无完整结果 | — |

结论：

- 目标口径 A 的两条主组合均已达到 80%+；
- 3s 和 28s 的生产代码路径均已改好，3s 已用生产适配器直接验证 4/4；
- 28s 生产适配器的干净复测仍在跑，此前有一次同 seed 重复写入导致数据污染，详见第 6 节；
- 28s 的 UI 入口尚未暴露（当前「AI」菜单固定 3 秒），需要用户额外确认是否要加「AI（28 秒）」按钮。

---

## 2. 问题与方案

### 2.1 问题

旧 AI 在中高难度主要依赖：

- 最短路径差 `d(opp) - d(me)`；
- 封墙候选与搜索；
- 3 秒预算下的浅层搜索。

问题在于：**“最短路差”只看一条最短路，无法区分“对手还有多个出口、我封哪一个收益最大”**。进入残局后，单纯封墙也容易忽略对手反封墙的 2-ply 威胁。

### 2.2 出口集合差分 `exitEdge`

在 `src/path.js` 新增：

```js
distanceToExitColumns(state, c, r)
```

一次 BFS 返回：

- `min`：到任意开放出口的最短距离；
- `byCol[c]`：到每个开放出口列的距离，`-1` 表示不可达。

在 `src/ai-master.js` 中定义：

```text
exitEdge = max_c ( d_opp(c) - d_me(c) )
```

含义：对所有双方都可达的开放出口，取“对手距离 - 我方距离”的最大值。  
它比单条最短路更接近“出口集合上的主动优势”。

### 2.3 残局反封墙 `threatFilter`

可选 P0 过滤器，只在以下条件触发：

```text
exits <= 3 || plies >= safety || minDist <= nearExit(3)
```

对候选墙做 2-ply 检查，过滤“封完立刻被对手反封死”的墙。  
在 6 个抢封口门控局面上，接受 6/6。

### 2.4 参数选择

| 预算 | evalExitWeight | 理由 |
|---|---:|---|
| 3s | **200** | 快速搜索下出口差分的排序收益最大，n=8 达 87.5% |
| 28s | **60** | 28s 深搜下 200 会放大出口项、挤压终局判断；60 的样本 4W0L |

生产配置在 `src/neural-level.js` 中按预算自动选择：

```js
evalExitWeight: budgetMs >= 10000 ? 60 : 200
```

同时：

```js
threatFilter: true
threatFilterNearExit: 3
```

### 2.5 没有采用的实验

这些做过但没有稳定收益，未进入生产：

- Transposition Table + killer move：默认关闭；
- `NEURAL_VALUE=1` 纯价值叶：300ms 0W4L；
- `evalWinOpen` 单独加权：约 50%，未采用；
- top-wall admission 单独使用：更差；
- threatFilter 单独使用：约 0.50–0.53；
- 极端 depth 16 / endgameDepth 16：28s 下超过 1 小时无完整对局，无有效证据。

---

## 3. 评测协议

所有主结果均为 balanced 评测：

- 4 个格子：`firstPlayer=0/1` × `aiSeat=0/1`；
- 每格 1 局，4 随机开局，`opening-plies=4`；
- 3s 使用 `maxPlies=400`，28s 使用 `maxPlies=240`；
- 计分：`(W + 0.5×D) / (W + D + L)`，`U` 不计入；
- 候选：`_extract/ml/bc-small.int8-inline.json`（生产 int8）；
- 对手：`hell`。

说明：n 仍然较小（3s n=8，28s n=4），置信区间较宽；80% 是点估计，不是严格统计保证。

---

## 4. 结果明细

### 4.1 3s AI vs Hell 3s（生产 int8）

| 批次 | 文件 | 结果 |
|---|---|---|
| seed 9675 | `_extract/ml/eval/et200-int8-3s.jsonl` | 3W1L |
| seed 9677 | `_extract/ml/eval/et200-int8-n8.jsonl` | 4W0L |
| **合计** | — | **7W1L，87.5%（n=8）** |

另有 f32 参考：

- `et200-3s` 4W0L；
- `et200-3s-n8` 3W1L；
- `et200-3s-n8b` 3W1L；
- 合计 10W2L，83.3%（n=12）。

### 4.2 28s AI vs Hell 3s（生产 int8）

| 批次 | 文件 | 结果 |
|---|---|---|
| f32 exit60 | `_extract/ml/eval/et-28s-hell3s.jsonl` | 4W0L |
| int8 exit60 | `_extract/ml/eval/et60-int8-28s-hell3s.jsonl` | **4W0L** |

### 4.3 生产适配器直接复测

`tools/ml/production-neural-agent.mjs` 直接调用 `src/neural-level.js`，避免测试脚本参数漂移。

| 预算 | 文件 | 结果 |
|---|---|---|
| 3s | `_extract/ml/eval/production-3s-hell3s.jsonl` | **4W0L（100%）** |
| 28s | `_extract/ml/eval/production-28s-hell3s-clean.jsonl` | 运行中 |

### 4.4 附加：28s 对 Hell 28s（不是本轮目标口径）

| 配置 | 结果 | 说明 |
|---|---|---|
| f32 exit60 | 6W1L1U（n=8） | 完成局 85.7% |
| int8 exit60 | 3W1L（n=4） | 75% |

该组合明显比“对 Hell 3s”更难，不是本轮目标；如果后续要扩展，需要单独优化。

### 4.5 附加：3s 对 Hell 28s

`et200-int8-3s-vs-hell28s-short`：1W0L3U（maxPlies=160，多数对局未结束）。  
该组合不是本轮目标；它说明“3s 打 28s Hell”需要更长时限或不同搜索策略，不能直接复用当前结论。

---

## 5. 生产接入与产品化

### 5.1 AI 难度

`src/neural-level.js` 已接入：

- `distanceToExitColumns` / `exitEdge`；
- `threatFilter` / `threatFilterNearExit`；
- 3s/28s 自适应 `evalExitWeight`；
- int8 权重 `bc-small.int8-inline.json`。

### 5.2 UI 现状

- 菜单里的「AI」= **3 秒**生产配置，已更新；
- 28 秒配置在代码中存在，但 `app.js` 的 AI 菜单把 neural 固定成 3 秒，**UI 暂时选不到 28 秒版**。

如果要让 28 秒也能直接测，需要新增「AI（28 秒）」菜单项，并把 `src/ai-worker.js` 的 `neural28` 预算接上。

### 5.3 终端日志摸鱼主题

新增主题「终端日志」：

- 近黑背景、等宽字体；
- 顶栏伪装成 `~/dev/dantengqi — build.log`；
- 棋子 `@` / `#`，墙为暗灰细线；
- 底部状态为 `sync ok · queue 0 · 0 warnings`；
- 按钮改为 `work` / `help` / `reload` / `undo` / `abort` / `apply`；
- 标题变为 `build.log — dantengqi`。

打开方式：

- `http://127.0.0.1:5180/?theme=terminal`
- 或 设置 → 主题 → 终端日志

摸鱼键：

- 按 `~`（反引号）切换到假 build log；
- 再按 `~` 或点击日志区域恢复；
- 输入框内不会触发。

相关文件：

- `src/theme.js`
- `styles.css`
- `index.html`
- `app.js`

### 5.4 本地服务

- 预览服务：`http://127.0.0.1:5180/`
- 服务为 `node tools/serve.js 5180`，`cache-control: no-store`，刷新即可拿新代码；
- 单文件版：`dist/蛋疼棋.html` 已重新构建（约 11 MB）。

---

## 6. 数据污染与修正

28 秒生产适配器曾出现一次操作失误：

- 两个任务误用了同一个 seed（9701）和同一个输出文件；
- `production-28s-hell3s.jsonl` 中出现 8 条重复 gameId；
- 一批表观 4W0L，另一批 3W1L；
- 合并表观 7W1L，但属于同开局重复，不能作为独立样本。

已用新 seed `9702` 启动干净评测：

- `_extract/ml/eval/production-28s-hell3s-clean.jsonl`

在该批完成前，28s 生产适配器的结论应标注为“待确认”，而不是直接引用 4W0L。

---

## 7. 验证与提交

### 已通过

- 全量测试：`node --test test/*.test.js` → **112/112 通过**；
- `node tools/build-single.mjs` → 构建成功；
- 3s 生产适配器：4W0L；
- 终端主题：CDP 验证 `data-theme=terminal`、`@` / `#` 棋子、`~` 开关、5 个主题卡。

### Git

- 已提交并推送：`b29d7ba feat: 接入出口集合差分评估并提升 AI 3s/28s 胜率`
- 当前工作区还有**终端日志主题**的未提交改动：
  - `app.js`
  - `index.html`
  - `src/theme.js`
  - `styles.css`
  - `tools/ui-check.mjs`
  - `dist/蛋疼棋.html`

未执行新的 commit / push，等待用户确认。

---

## 8. 风险与后续建议

### 风险

1. **样本小**：3s n=8、28s n=4，80% 点估计的置信区间较宽；
2. **28s 生产复测未完成**：干净批次仍在跑；
3. **28s 对 Hell 28s 只有 75%**（int8）：不是目标口径，但说明上限还不够稳；
4. **28s UI 不可选**：代码有，菜单没有；
5. **终端主题只改了皮**：主菜单仍有“人机对战/蛋疼棋”等字样，真正摸鱼要靠 `~` 遮挡。

### 建议下一步

1. 等 `production-28s-hell3s-clean.jsonl` 完成，确认 28s 生产适配器结果；
2. 若需要页面直接测 28s，新增「AI（28 秒）」菜单项；
3. 把 3s / 28s 样本补到 n=16 / n=8，收紧置信区间；
4. 若要继续挑战 Hell 28s，优先解决 int8 量化与 28s 深搜的稳定性；
5. 确认终端主题后提交并推送。

---

## 9. 复现命令

### 3s 主结果

```bash
NEURAL_TOPK=8 NEURAL_EXIT_WEIGHT=200 NEURAL_THREAT_FILTER=1 NEURAL_THREAT_NEAR=3 \
node tools/ml/eval-match.mjs --budget proxy --openings 2 --opening-plies 4 \
  --opening-seed 9677 --candidate neural:_extract/ml/bc-small.int8-inline.json \
  --neural-module tools/ml/neural-search-agent.mjs --opponent hell \
  --candidate-ms 3000 --opponent-ms 3000 --games-per-cell 1 --max-plies 400 \
  --label et200-int8-n8 --out _extract/ml/eval/et200-int8-n8.jsonl
```

### 28s 主结果

```bash
NEURAL_TOPK=8 NEURAL_EXIT_WEIGHT=60 NEURAL_THREAT_FILTER=1 NEURAL_THREAT_NEAR=3 \
node tools/ml/eval-match.mjs --budget proxy --openings 4 --opening-plies 4 \
  --opening-seed 9685 --candidate neural:_extract/ml/bc-small.int8-inline.json \
  --neural-module tools/ml/neural-search-agent.mjs --opponent hell \
  --candidate-ms 28000 --opponent-ms 3000 --games-per-cell 1 --max-plies 240 \
  --label et60-int8-28s-hell3s --out _extract/ml/eval/et60-int8-28s-hell3s.jsonl
```

### 生产适配器

```bash
# 3s
node tools/ml/eval-match.mjs --budget proxy --openings 4 --opening-plies 4 \
  --opening-seed 9700 --candidate neural:_extract/ml/bc-small.int8-inline.json \
  --neural-module tools/ml/production-neural-agent.mjs --opponent hell \
  --candidate-ms 3000 --opponent-ms 3000 --games-per-cell 1 --max-plies 400 \
  --label production-3s-vs-hell3s --out _extract/ml/eval/production-3s-hell3s.jsonl

# 28s
node tools/ml/eval-match.mjs --budget proxy --openings 4 --opening-plies 4 \
  --opening-seed 9702 --candidate neural:_extract/ml/bc-small.int8-inline.json \
  --neural-module tools/ml/production-neural-agent.mjs --opponent hell \
  --candidate-ms 28000 --opponent-ms 3000 --games-per-cell 1 --max-plies 240 \
  --label production-28s-hell3s-clean --out _extract/ml/eval/production-28s-hell3s-clean.jsonl
```

---

## 10. 相关文件

- 技术实现：`src/path.js`、`src/ai-master.js`、`src/neural-level.js`
- 评测工具：`tools/ml/neural-search-agent.mjs`、`tools/ml/production-neural-agent.mjs`
- 结果文件：`_extract/ml/eval/` 下的 `et200-*`、`et60-*`、`production-*`
- 摸鱼主题：`src/theme.js`、`styles.css`、`index.html`、`app.js`
- 单文件构建：`dist/蛋疼棋.html`
- 历史进展：`docs/ai/progress-2026-12-02-latest.md`
