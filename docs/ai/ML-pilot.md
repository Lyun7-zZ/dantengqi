# ML Pilot：搜索蒸馏与 policy/value 先验

## 目标

不是直接做 AlphaZero，而是先验证一个小规模问题：

> 一个小的 policy/value 网络，能否从当前 A1 28s 的对局中学习到有用的先验，并在 3s 搜索里带来可测的提升？

如果这个试点不成立，就不应该投入大规模自博弈。

## 已完成的 M0

### 数据

`tools/ml/export-legacy.mjs` 从历史 P0 对局导出 A1 28s 的监督样本：

- 来源：`_extract/p0/q2` 的 A1q2 60 局 + A1 extra 20 局；
- 80 局，5,983 个“轮到 A1”的局面；
- 每行包含 10×12×10 观测、4 个标量、232 动作标签、合法掩码、终局 value；
- 按 gameId 分组划分 train/val/test，避免同一局跨集泄漏。

**重要限制**：这里只是把 P0 历史数据当离线语料，不是继续做 P0 评测；P0 计划已移除。

### 模型

`tools/ml/train_bc.py`：

- 4 层 3×3 卷积（32/64/64/64），policy head 232，value head 1；
- 行为克隆（交叉熵 + masked logits）+ value MSE；
- 小样本、单机、MPS/CPU 可跑。

### 第一次 pilot 结果

20 epochs：

- val top1 66.6%，top5 83.9%；
- test top1 42.7%，top5 66.9%，value accuracy 81.6%；
- 按动作类型：move top1 57.8%，wall top1 22.7%。

结论：管线跑通，但**墙的先验还很弱**，且 val/test 差距大（数据太少 + 按开局/对局分布不一致）。这不能证明 ML 有效，只能说明值得继续加数据、加标签质量。

## M1 下一步

1. **扩数据**
   - 补 firstPlayer=1；
   - 生成更多 A1 对局（优先用较低 teacher 预算做规模，再用 28s 抽样校验）；
   - 不要只用 80 局做结论。
2. **改标签**
   - 从“只模仿最终动作”升级为“搜索访问分布 + WDL”；
   - 对关键墙局面做重点采样，wall top1 是当前瓶颈。
3. **接搜索**
   - 第一步不替换 AI：网络只做候选排序和叶节点 value；
   - 在 3s αβ 上对比 A1 3s / A1 28s。
4. **Gate**
   - policy top5 wall recall 明显高于当前候选集；
   - 3s 神经引导版对 A1 28s 的配对分数 ≥ 0.50（第一版可以只要求不低于 A1 3s 且趋势为正）；
   - 达不到就停止，不进入 AlphaZero。

## 工具

```bash
node tools/ml/export-legacy.mjs
/tmp/dantengqi-ml-venv/bin/python tools/ml/train_bc.py --epochs 20
```

模型临时放在 `_extract/ml/`，不进仓库。

## M1 进展（基础设施 + 中途数据）

### 已完成的工程件

- `tools/ml/eval-match.mjs` + `openings.mjs`：固定种子随机开局，`firstPlayer 0/1 × 候选座位 0/1` 四格均衡赛，逐局 JSONL + 汇总 + bootstrap 95% CI，支持 `master/grandmaster/hell/random/neural`。详见 `tools/ml/README-eval.md`。
- `src/ai-neural.js`：纯 JS 前向（无新依赖），BatchNorm 折叠，float32/int8/bin 权重加载；`tools/ml/export-weights.py` 从 checkpoint 导出并对拍；`test/ai-neural.test.js` 22 项通过。
- `src/ai-master.js`：增加可选的神经网络钩子，网络只作为**根节点候选补充**（`extraCandidates`）和可选叶节点 value（`evalFn`），不替换现有搜索/评估；无网络时行为不变。
- `tools/ml/neural-search-agent.mjs`：eval harness 用的试点包装，把网络 policy topK 接入手写 αβ；`tools/ml/run_pilot_round.sh` 串起 merge → train → export → balanced eval。
- `tools/ml/gen-selfplay.mjs`：按局流式写 JSONL（避免整批末尾才落盘），4 分片并行，`firstPlayer` 在分片内交替。

### 中途数据与指标（非最终结论）

- 自对弈：A1 风格 300ms/步，4 分片，每分片目标 80 局；中途 100+ 局时约 13k 样本，`firstPlayer` 0/1 大致均衡。
- 用 legacy 80 局 + 中途自对弈 75 局（19,115 样本）做 10 epoch 试点：
  - test top1 33.5%，top5 70.7%；
  - 按类型：move top1 44.6% / top5 93.1%，wall top1 17.5% / top5 38.5%（wall sample weight 3）；
  - value accuracy 87.0%，value MAE 0.316。
- wall top1 仍是瓶颈；加 wall sample weight 能显著改善 wall top1，但 top5 仍低。
- 中途模型（10 epoch）在 proxy 100ms、4 开局 × 1 局/格的极小样本上：
  - 神经引导 vs master：3W / 0L / 1U；
  - hell vs master：2W / 1L / 1U；
  - **n 太小，不能作为结论**，只说明接口和评测闭环可用。
- 已知未完成：完整 320 局尚未跑完；正式训练/导出/对 Grandmaster 的评测尚未开始；神经网络叶节点 value 尚未启用。

### 下一步

1. 等 320 局完成，merge 后做 20 epoch 正式训练（wall weight 4）。
2. 导出权重，跑 300ms proxy 的神经引导 vs master，并跑同预算 hell 基线；样本至少 32 局再判断趋势。
3. 若只有 wall 先验无收益，先试 value 叶节点/更深搜索；仍无收益则按 gate 停止，不进入 AlphaZero。

## M1 第一轮结果（300ms 自对弈数据 + 根候选神经先验）

### 数据

- `tools/ml/gen-selfplay.mjs`：A1 风格 300ms/步、4 分片、每分片 80 attempts；最终 **275 局完成、48,377 样本**，`firstPlayer` 0/1 样本 24,436 / 23,941（基本均衡），另有 45 局因 240 ply 上限未完成。
- 合并后 `_extract/ml/selfplay-300ms/all.jsonl`；sha256 `bb846925…`；无非法样本。

### 正式训练（legacy 80 局 + self-play 275 局）

- 54,360 样本；train/val/test 按 gameId 划分；
- 20 epoch，wall sample weight 4，legacy weight 2；
- 最佳 val（第 16 epoch）：top1 32.3%、top5 72.2%、value acc 81.8%；
- test：top1 29.6%、top5 70.8%、value acc 79.2%、value MAE 0.420；
- test 分类型：move top1 36.5% / top5 89.5%，wall top1 18.9% / top5 41.7%。
- 结论：自对弈把墙 top5 从 legacy-only 的 ~39% 拉到 ~42%，但 wall top1 仍弱；模型仍偏 move。

### 平衡评测（firstPlayer 0/1 × 候选座位 0/1）

300ms/步 proxy，固定随机开局：

| 候选 | 对手 | 局数 | W/D/L/U | score |
| --- | --- | --- | --- | --- |
| hell（手写 A1） | master | 8 | 4/0/1/3 | 0.800 |
| neural（根候选先验） | master | 8 | 7/0/0/1 | 1.000 |
| hell | grandmaster | 8 | 4/0/3/1 | 0.571 |
| neural | grandmaster | 8 | 6/0/0/2 | 1.000 |
| neural | grandmaster | 8（换 4 开局确认） | 7/1/0/0 | 0.938 |

3s/步正式预算，4 局：

| 候选 | 对手 | W/D/L/U | score |
| --- | --- | --- | --- |
| neural | grandmaster | 2/1/1/0 | 0.625 |

### 解释与限制

- 300ms proxy 上神经先验对 GM 从 0.571 提到 0.94–1.00，**方向是正的**，但样本小（n=8），且 U 在早期 300ms 评测里偏多（已把 max-plies 从 240 调到 400）。
- 3s 正式预算只打了 4 局（2W1D1L），还不能说稳定打败 GM；需要更多局 + 更强先验/搜索。
- 神经推理在 JS 中约 21–35ms/根节点（load 高时更慢），根候选先验不会替换搜索；下一步应优先测试 value 叶节点、topK 大小、以及用当前神经 agent 自对弈生成下一轮数据。

### 补充消融（300ms proxy，8 局/项，固定开局）

| 候选 | 对手 | W/D/L/U | score | 备注 |
| --- | --- | --- | --- | --- |
| neural topK=8 | grandmaster | 7/1/0/0 | 0.938 | 4 开局；当前最好 |
| neural topK=16 | grandmaster | 6/0/2/0 | 0.750 | 候选更多反而更差 |
| neural topK=8 + 叶节点 value | grandmaster | 0/0/8/0 | 0.000 | value 接线可用但当前 value 网络太弱，已关闭 |

正式 3s/步 4 局基线：hell vs grandmaster 2W/2L（0.500），neural topK=8 2W/1D/1L（0.625）。**目前只是趋势为正，远未达到“稳定打败 GM”。**

### 进行中

- `tools/ml/gen-neural-selfplay.mjs`：用当前神经引导 agent 再生成一轮 300ms 自对弈（4 分片，目标 320 attempts），用于第二轮训练/专家迭代；产物 `_extract/ml/selfplay-neural-300ms/`。
- 下一轮训练后，先跑 300ms proxy 8–16 局，再跑 3s 8 局；只有正式预算下 score 明显 > 0.5 才继续扩规模。

## M1 第二轮：神经 self-play（expert iteration 1）

- 用当前神经引导 agent 自对弈：4 分片、每片约 40 局，最终 **176 局 / 35,734 样本**；`firstPlayer` 0/1 样本 18,472 / 17,262；无非法样本。
- 合并 legacy + A1 300ms 275 局 + 神经 300ms 176 局，共约 89k 样本；20 epoch（legacy 2x、selfplay 1x、wall weight 4）：
  - test top1 29.1% / top5 69.3%；wall top1 17.3% / top5 38.7%；value acc 78.9%。
  - 指标没有比第一轮显著提高，但代理评测保持。
- 300ms proxy vs grandmaster：
  - 第二轮 model topK=8：7W/1D/0L，score 0.938（与第一轮同分）；
  - walls-only topK=16：7W/1D/0L，0.938；
  - topK=16 混合：6W/0L/2L，0.750；
  - combined+legacy-only union ensemble：7W/0L/1L，0.875；
  - root 先验排序（weight 0.8）：6W/1D/1L，0.8125；
  - 叶节点 value：0W/8L，仍不可用。
- 3s 正式预算、4 局 vs grandmaster：第二轮 **3W/0D/1L，score 0.750**（第一轮同配置 0.625；n 太小）。
- legacy-only 模型（80 局 A1 28s，wall weight 4）300ms proxy vs GM：7W/0D/1L，0.875；未超过 combined。

**当前判断**：第二轮代理层稳定在 0.875–0.938，正式 3s 4 局 0.750；仍不足以宣称“稳定击败 GM”。下一步正在跑 8 局 3s 复核；如果 ≥0.70，再进入第三轮数据/搜索优化；如果回落，优先调数据混合与搜索时间。

### 3s 正式预算复核（第二轮模型，unique games）

- vs Grandmaster，20 个 unique 对局（多个固定开局 seed）：**17W / 0D / 3L，score 0.850**；firstPlayer 0/1 分别 8W2L / 9W1L；候选座位 0/1 分别 9W1L / 8W2L。
- vs Master，4 局：3W1L，0.750；更多 Master 局正在跑。
- 4s 候选 / 3s GM，4 局：2W2D，0.750（没有比 3s 更好，暂不优先）。
- 当前判断：3s 对 GM 已从第一轮 0.625 抬到 0.85，但 **3 场败局 + Master 样本少**，还不能称稳定；继续补 Master/更多开局，并针对候选座位 1 的败局做分析。

### 扩大正式预算样本（第二轮，3s/3s）

- vs Grandmaster：28 个 unique 对局（seed 9000–9005）**23W/1D/4L，score 0.839**；
  - firstPlayer 0: 12W2L；firstPlayer 1: 11W1D2L；
  - aiSeat 0: 13W1L（0.929）；aiSeat 1: 10W1D3L（0.750）。
- vs Master：12 个 unique 对局 **10W2L，score 0.833**；
  - firstPlayer 0: 4W2L；firstPlayer 1: 6W0L；
  - aiSeat 0: 6W0L；aiSeat 1: 4W2L。
- 非胜局高度集中在 **aiSeat=1**（GM 4/5、Master 2/2），说明“候选后手”仍是稳定性的主要瓶颈；不是 opening 单点问题。
- 当前证据：3s 对 Master/GM 都明显 >0.5，但都有后手败局，尚不能称为“稳定击败”；继续用 1s 神经 self-play 数据做第三轮，并补 Master 样本。

### 正式预算样本汇总（截至第二轮模型）

- Grandmaster，3s/3s：32 个 unique 对局 **26W/2D/4L（score 0.844）**；其中候选座位 0 较稳，座位 1 是主要失分点。
- Master，3s/3s：24 个 unique 对局 **22W/2L（score 0.917）**。
- 自适应测试：只给 **候选座位 1** 4s（seat 0 仍 3s）：
  - vs Master：4W/0D/0L（但 n=4）；
  - vs Grandmaster：3W/1D/0L（n=4，暂未明显优于统一 3s）。
- 结论：Master 已接近可宣称“稳定”，GM 仍是 0.84 左右；不能标记目标完成。第三轮 1s 神经 self-play 数据正在生成，用于改善后手（aiSeat=1）和中后盘。

### 第三轮数据试验（1s 神经 self-play）

- 用当前第二轮模型作教师，1s/步自对弈；约 77 局完成（4 分片，因整体耗时较大提前停止），合并 **15,101 样本 / 77 局**，无非法样本。
- 与 legacy + 300ms A1 + 300ms 神经数据合并，20 epoch（legacy 2x、wall 4）：
  - test top1 25.5%、top5 65.3%、wall top1 16.2%、value acc 79.9%；
  - 300ms proxy vs GM：6W1D1L，score 0.8125，低于第二轮模型的 0.9375。
- 暂不替换第二轮模型；第三轮数据保留作后续更大规模/不同权重的实验。已恢复 `bc-small.pt` / `bc-small.f32.json` 为第二轮模型（sha256 `e6dcf752...`）。

### 自适应时间与 draw 偏置（第二轮模型）

- 候选座位 1 用 4s、座位 0 用 3s，vs Grandmaster 24 局：18W/5D/1L，score 0.854；vs Master 12 局：12W/0D/0L，score 1.000。
- 与固定 3s 相比，GM 没有显著提升（0.844 → 0.854），Master 仍很强；说明“后手多给时间”不是 GM 的主要瓶颈。
- 尝试 `drawScore=-100`（把终局平局视为负分）：300ms proxy 8 局 7W0D1L（0.875），低于默认 0（0.9375），未采用；默认仍为 0。
- 候选座位 0 用 4s、座位 1 用 3s 的正式对局正在跑，用来验证“先手更容易保平”的假设。

### 第二轮模型超参消融（300ms proxy vs GM，8 局）

- wall weight 8：7W0D1L，score 0.875（低于默认 wall=4 的 0.9375）
- legacy weight 4：6W0D2L，score 0.750
- 结论：默认 `legacy 2x / selfplay 1x / wall 4` 仍最好；每次消融后已恢复第二轮 checkpoint/weights（`e6dcf752...`）。
- 自适应 4s 扩大样本：候选座位 0 的 16 局 14W2L（0.875），候选座位 1 的 24 局 18W5D1L（0.854）；两个座位分别加时都没把 GM 稳定推到 0.9+。

### Round 4 汇总：正式数据与置信区间

- strict 3s vs GM：28 个 unique 对局 23W1D4L，score 0.839，bootstrap 95% CI [0.696, 0.964]。
- 全部 GM（strict 3s + 座位自适应 4s）：68 个 unique 对局 55W6D7L，score 0.853，95% CI [0.772, 0.926]。
- Master（strict + 后手自适应）：32 个 unique 对局 30W2L，score 0.938，95% CI [0.844, 1.000]。
- 统计上已“稳定 > 0.5”，但仍有 7 个 GM 败局，且 value 网络尚未可靠接入（叶节点 value 会明显变差），因此不标目标完成。
- 正在生成第二轮 300ms 神经 self-play 数据（计划 240 局），用于下一轮数据扩充/重训。
