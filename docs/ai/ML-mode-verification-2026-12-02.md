# 蛋疼棋 ML 神经 AI：新版难度模式验证报告

- 生成时间：2026-12-02（截止 08:00 前）
- 分支：`ml/neural-mode-verification-2026-12-02`
- 模型：`_extract/ml/bc-small.f32.json`，sha256 `e6dcf752fae5758a135cc78b6a17075b18fe10252760037091a334b7476c022c`（第二轮 combined 模型）
- 推理/搜索：`tools/ml/neural-search-agent.mjs`；3s/步，`NEURAL_TOPK=8`，A1 搜索结构，网络只在根节点追加 topK 候选，不替换叶节点评估
- 规则：`firstOnly`、`tolerance=1`、无限墙；balanced `firstPlayer=0/1 × aiSeat=0/1` 四格

## 1. 结论摘要

1. **Master 门槛已通过**：32 个 unique 对局 **30W/0D/2L，score 0.9375**；两个先手格都是 16 局制。
2. **GrandmasterPlus 未通过**：4 局 1W/3L，score 0.25（小样本验证，不宣称整体胜率）。
3. **Hell 同预算（3s vs 3s）未通过**：4 局 1W/3L，score 0.25。
4. **Hell 默认 28s（候选 3s vs 地狱 28s）打平**：4 局 2W/2L，score 0.50；样本很小，只能说明“并非不可战胜”，不能说明稳定。
5. 因此：**Master 可视为稳定击败；当前新增的 GrandmasterPlus / Hell 还不能宣称稳定击败**，需要在后续轮次继续提升。

## 2. Master 门槛证据

数据：`_extract/ml/eval/*formal*neural*master*.jsonl` + `seat1-4s*neural*master*.jsonl` 去重。

| 维度 | 对局 | W/D/L | score |
|---|---:|---|---:|
| 总体 | 32 | 30/0/2 | **0.9375** |
| firstPlayer=0 | 16 | 14/0/2 | 0.875 |
| firstPlayer=1 | 16 | 16/0/0 | 1.000 |
| aiSeat=0 | 16 | 16/0/0 | 1.000 |
| aiSeat=1 | 16 | 14/0/2 | 0.875 |

> 注意：这 32 局包含“候选后手 4s”的自适应预算对局；如果只看严格 3s/3s 的 20 局，是 18W/2L，score 0.900。两种口径都高于 0.5。

## 3. 新版模式验证

候选固定为上述神经模型，3s/步；开局为固定种子生成的 4 个开局，每个四格各 1 局（共 4 局）。

### 3.1 GrandmasterPlus（3s + 100ms 返回缓冲）

- 命令：`node tools/ml/eval-match.mjs --budget proxy --openings 4 --opening-plies 4 --opening-seed 9100 --candidate neural:_extract/ml/bc-small.f32.json --neural-module tools/ml/neural-search-agent.mjs --opponent grandmasterPlus --candidate-ms 3000 --opponent-ms 3000 --games-per-cell 1 --max-plies 400`
- 结果：**1W / 0D / 3L，score 0.250**
- 四格：
  - fp0 × seat0：L
  - fp0 × seat1：L
  - fp1 × seat0：L
  - fp1 × seat1：W
- 原始记录：`_extract/ml/eval/neural-gmPlus.jsonl`

### 3.2 Hell 同预算（3s vs 3s）

- 命令：`... --opponent hell --candidate-ms 3000 --opponent-ms 3000 ... --opening-seed 9101`
- 结果：**1W / 0D / 3L，score 0.250**
- 四格：
  - fp0 × seat0：W
  - fp0 × seat1：L
  - fp1 × seat0：L
  - fp1 × seat1：L
- 原始记录：`_extract/ml/eval/neural-hell3s.jsonl`

### 3.3 Hell 默认 28s（候选 3000ms vs 地狱 28000ms）

- 命令：`... --opponent hell --candidate-ms 3000 --opponent-ms 28000 --max-plies 240 ... --opening-seed 9102`
- 结果：**2W / 0D / 2L，score 0.500**
- 四格：
  - fp0 × seat0：W（155 手）
  - fp0 × seat1：L（215 手）
  - fp1 × seat0：L（169 手）
  - fp1 × seat1：W（163 手）
- 单局长耗时：约 18–32 分钟（地狱每步 28s）
- 原始记录：`_extract/ml/eval/neural-hell28s.jsonl`

## 4. 解释与限制

- 新版模式验证每项只有 **4 局**，bootstrap CI 很宽，不能当作稳定胜率；本报告把它们定位为“烟雾验证”。
- GrandmasterPlus 和 Hell 3s 的搜索结构与候选同源（A1），但 GrandmasterPlus 多了 100ms 返回缓冲/legacy race eval；当前神经 prior 仍不足以超过它们。
- Hell 28s 的 2W/2L 说明候选在长预算地狱面前并非没有机会，但也没有优势；后续应优先处理候选后手防守和长中盘。
- 评测使用固定开局种子；不同种子可能改变小样本结果。
- 模型 value 网络目前没有可靠接入（叶节点 value 会变差），线上收益主要来自 policy prior。

## 5. 复现

```bash
# Master 门槛（已有数据）
ls _extract/ml/eval/*formal*neural*master*.jsonl

# GrandmasterPlus
node tools/ml/eval-match.mjs --budget proxy --openings 4 --opening-plies 4 \
  --opening-seed 9100 \
  --candidate neural:_extract/ml/bc-small.f32.json \
  --neural-module tools/ml/neural-search-agent.mjs \
  --opponent grandmasterPlus --candidate-ms 3000 --opponent-ms 3000 \
  --games-per-cell 1 --max-plies 400 --label neural-vs-grandmasterPlus-3s \
  --out _extract/ml/eval/neural-gmPlus.jsonl

# Hell 同预算
node tools/ml/eval-match.mjs --budget proxy --openings 4 --opening-plies 4 \
  --opening-seed 9101 \
  --candidate neural:_extract/ml/bc-small.f32.json \
  --neural-module tools/ml/neural-search-agent.mjs \
  --opponent hell --candidate-ms 3000 --opponent-ms 3000 \
  --games-per-cell 1 --max-plies 400 --label neural-vs-hell-3s \
  --out _extract/ml/eval/neural-hell3s.jsonl

# Hell 28s
node tools/ml/eval-match.mjs --budget proxy --openings 4 --opening-plies 4 \
  --opening-seed 9102 \
  --candidate neural:_extract/ml/bc-small.f32.json \
  --neural-module tools/ml/neural-search-agent.mjs \
  --opponent hell --candidate-ms 3000 --opponent-ms 28000 \
  --games-per-cell 1 --max-plies 240 --label neural-vs-hell-28s \
  --out _extract/ml/eval/neural-hell28s.jsonl
```

## 6. 后续建议

1. 对 GrandmasterPlus / Hell 各补 8–16 局，缩小 CI。
2. 针对 aiSeat=1（候选后手）单独做数据/搜索改进；当前 Master 的 2 个败局也来自后手。
3. 继续尝试更强的 policy 网络或 value 的可靠接入；不要再用“更大 wall weight/legacy weight”这类已失败的参数。
