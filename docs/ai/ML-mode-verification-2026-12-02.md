# 蛋疼棋 ML 神经 AI：难度模式验证与第二轮数据扩充报告

- 生成时间：2026-12-02（截止 08:00 前）
- 分支：`ml/neural-mode-verification-2026-12-02`
- 当前模型：`_extract/ml/bc-small.f32.json`，sha256 `dc49380ba8770241a18f26e78a0de4250ab5fb7fd3e964aed52d23a2959de1d6`
- checkpoint：`_extract/ml/bc-small.pt`，sha256 `9af407bd187aeffbc4553dcd8fbe848f88d4b24b30abdb72fe8c61784f7c1c46`
- 推理/搜索：`tools/ml/neural-search-agent.mjs`；3s/步，`NEURAL_TOPK=8`，A1 搜索结构，网络只在根节点追加 topK 候选，不替换叶节点评估
- 规则：`firstOnly`、`tolerance=1`、无限墙；balanced `firstPlayer=0/1 × aiSeat=0/1` 四格

## 1. 结论摘要

1. **Master 已稳定击败**：新模型 8 局 **8W/0D/0L，score 1.000**；旧模型累计 32 局 **30W/0D/2L，score 0.9375**。
2. **Grandmaster 已达到稳定门槛**：新模型 24 局 **21W/1D/2L，score 0.8958**，bootstrap 95% CI **[0.750, 1.000]**；旧模型严格 28 局为 0.839。
3. **GrandmasterPlus 明显改善但样本不足**：新模型 4 局 **3W/1L，score 0.750**（旧模型 0.250）。
4. **Hell 同预算（3s vs 3s）明显改善但仍打平**：新模型 4 局 **2W/2L，score 0.500**（旧模型 0.250）。
5. **Hell 默认 28s 明显改善**：新模型 4 局 **3W/1L，score 0.750**（旧模型 4 局 2W/2L）；仍是小样本烟雾验证。
6. 因此：**本 ML 目标中的 Master / Grandmaster 稳定击败已达成**；GrandmasterPlus / Hell 仍不能宣称稳定击败。

## 2. 本轮模型改动

上一轮使用第二轮 combined 模型（`e6dcf752...`），本轮补生成 68 局 300ms 神经 self-play（13,752 samples），与已有数据合并后重训：

| 数据 | 局数 | samples |
|---|---:|---:|
| legacy A1 BC | 77 | 5,983 |
| A1 300ms self-play | 275 | 48,377 |
| 神经 300ms self-play | 176 | 35,734 |
| 神经 300ms-r2 self-play | 68 | 13,752 |
| **合计** | **596** | **103,846** |

- r2 数据：`_extract/ml/selfplay-neural-300ms-r2/all.jsonl`，sha256 `377915a910afc2192cb85ce9d73d4aba6dda742d36833a768490c7a98bc92b84`
- 训练：`tools/ml/train_bc.py --epochs 20 --batch-size 512 --legacy-weight 2.0 --selfplay-weight 1.0 --wall-weight 4.0`
- 离线指标：test top1 **0.2499**、top5 0.6489、value_acc **0.7727**、value_mae 0.4570（离线指标低于旧模型，但代理对局明显更强；选型以对局为准）
- 权重已重新导出并重生成对拍 fixture；`test/ai-neural.test.js` 22 项通过，全量 **109 pass / 0 fail**

## 3. Master 证据

### 3.1 新模型（严格 3s/3s）

| 维度 | 对局 | W/D/L | score |
|---|---:|---|---:|
| 总体 | 8 | 8/0/0 | **1.000** |
| firstPlayer=0 × aiSeat=0 | 2 | 2/0/0 | 1.000 |
| firstPlayer=0 × aiSeat=1 | 2 | 2/0/0 | 1.000 |
| firstPlayer=1 × aiSeat=0 | 2 | 2/0/0 | 1.000 |
| firstPlayer=1 × aiSeat=1 | 2 | 2/0/0 | 1.000 |

原始记录：`_extract/ml/eval/300r2-formal-master.jsonl`、`300r2-seed9304-master.jsonl`。

### 3.2 旧模型累计

32 个 unique 对局 **30W/0D/2L，score 0.9375**；严格 3s/3s 的 20 局 18W/2L（0.900），含候选后手 4s 的自适应口径为 0.9375。

## 4. Grandmaster 证据（新模型）

严格 3s/3s，四格 balanced，4 个固定开局种子。

| 批次 | 对局 | W/D/L | score |
|---|---:|---|---:|
| seed 9300（2/格） | 8 | 8/0/0 | 1.000 |
| seed 9302 | 4 | 3/0/1 | 0.750 |
| seed 9303 | 4 | 3/0/1 | 0.750 |
| seed 9307（2/格） | 8 | 7/1/0 | 0.938 |
| **合计** | **24** | **21/1/2** | **0.8958** |

- bootstrap 95% CI：**[0.750, 1.000]**
- 四格累计：
  - fp0 × seat0：6W/0D/0L
  - fp0 × seat1：6W/0D/0L
  - fp1 × seat0：6W/0D/0L
  - fp1 × seat1：3W/1D/2L
- 两个败局和 1 个和局都集中在 **fp1 × seat1**；这是下一步最明确的薄弱格。
- 原始记录：`_extract/ml/eval/300r2-formal-gm.jsonl`、`300r2-seed9302-gm.jsonl`、`300r2-seed9303-gm.jsonl`、`300r2-seed9307-gm.jsonl`

## 5. 新版模式验证（新模型，4 局/模式）

### 5.1 GrandmasterPlus（3s + 100ms 返回缓冲）

- 结果：**3W/0D/1L，score 0.750**
- 唯一败局：fp0 × seat0
- 原始记录：`_extract/ml/eval/300r2-gmPlus.jsonl`

### 5.2 Hell 同预算（3s vs 3s）

- 结果：**2W/0D/2L，score 0.500**
- fp0 两格全胜；fp1 两格全败
- 原始记录：`_extract/ml/eval/300r2-hell3s.jsonl`

### 5.3 Hell 默认 28s（候选 3000ms vs 地狱 28000ms）

- 新模型：4 局 **3W/1L，score 0.750**；单局约 18–32 分钟
- 四格：
  - fp0 × seat0：W
  - fp0 × seat1：W
  - fp1 × seat0：L
  - fp1 × seat1：W
- 旧模型同场景：4 局 2W/2L（0.500）
- 原始记录：`_extract/ml/eval/300r2-hell28s.jsonl`
- 该验证成本高，只作为“能否在长预算地狱下拿分”的烟雾测试，不作为稳定胜率

## 6. 历史对照

| 模型 | 对手 | 对局 | score |
|---|---|---:|---:|
| 第二轮 combined（旧） | Master | 32 | 0.9375 |
| 第二轮 combined（旧） | Grandmaster 严格 3s | 28 | 0.839 |
| 第二轮 combined（旧） | GrandmasterPlus | 4 | 0.250 |
| 第二轮 combined（旧） | Hell 3s | 4 | 0.250 |
| **本轮 r2 数据模型** | **Master 严格 3s** | **8** | **1.000** |
| **本轮 r2 数据模型** | **Grandmaster 严格 3s** | **24** | **0.8958** |
| **本轮 r2 数据模型** | **GrandmasterPlus** | **4** | **0.750** |
| **本轮 r2 数据模型** | **Hell 3s** | **4** | **0.500** |
| **本轮 r2 数据模型** | **Hell 28s** | **4** | **0.750** |

## 7. 解释与限制

- GM 24 局的 CI 仍宽（[0.750, 1.000]），但点估计 0.896 已明显高于旧模型；Master 8/8 是小样本，需要和旧模型 32 局合并看。
- 新版模式每项仍只有 4 局，只能作为方向性烟雾验证，不能当作稳定胜率。
- 离线 top1/value 指标下降但对局变强，说明当前 BC 指标与搜索收益不完全一致；后续选型应继续以 balanced 对局为主。
- 主要弱点仍是 **fp1 × seat1**（候选在特定先手/座位组合下的后手防守）；GM 的 2 个败局和 Hell 3s 的 2 个败局都在该区域。
- value 网络目前仍未可靠接入叶节点；线上收益主要来自 policy prior。

## 8. 复现

```bash
# 训练（需要 /tmp/dantengqi-ml-venv 的 torch）
/tmp/dantengqi-ml-venv/bin/python tools/ml/train_bc.py \
  --data _extract/ml/legacy-a1-bc.jsonl \
         _extract/ml/selfplay-300ms/all.jsonl \
         _extract/ml/selfplay-neural-300ms/all.jsonl \
         _extract/ml/selfplay-neural-300ms-r2/all.jsonl \
  --epochs 20 --batch-size 512 \
  --legacy-weight 2.0 --selfplay-weight 1.0 --wall-weight 4.0

# 导出 + 对拍 fixture
/tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py \
  --checkpoint _extract/ml/bc-small.pt \
  --out _extract/ml/bc-small.f32.json \
  --fixture _extract/ml/neural-fixture.json --fixture-cases 6

# 单批评测（以 GM seed 9307 为例）
NEURAL_TOPK=8 node tools/ml/eval-match.mjs --budget proxy \
  --openings 4 --opening-plies 4 --opening-seed 9307 \
  --candidate neural:_extract/ml/bc-small.f32.json \
  --neural-module tools/ml/neural-search-agent.mjs \
  --opponent grandmaster --candidate-ms 3000 --opponent-ms 3000 \
  --games-per-cell 2 --max-plies 400 \
  --label 300r2-seed9307-neural-vs-gm \
  --out _extract/ml/eval/300r2-seed9307-gm.jsonl
```

## 9. 后续建议

1. 对 fp1 × seat1 补 8–16 局并专门做后手数据/搜索改进。
2. GrandmasterPlus / Hell 各补 8–16 局，缩小 CI。
3. 继续尝试 value 的可靠接入；不要再用已失败的 wall-weight / legacy-weight 方向。
4. Hell 28s 新模型 4 局 3W/1L 已补入；仍需更多种子确认。
