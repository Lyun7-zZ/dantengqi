# P0 实验报告：counterWall + 2-ply 墙威胁（before/after）

- 作者：game-analyst（棋谱分析）
- 日期：2026-12-02
- 状态：**实验脚本 `/tmp/p0_exp2.mjs`，未改生产源码、未提交**
- 对应 Lead 决策：P0 第 ③ 项（加 `counterWall` 与 2-ply 墙威胁）+ 第 ④ 项（两个残局回归）
- 关联文件：`docs/ai/wall-war-plan-v1.md`、`_extract/ml/wall-war/*.json`

## 1. 实验设置

- 搜索核心：生产 `_rootSearch`（未改）；opts 取 hell 风格：`netWalls:true, routeWalls:6, topWallKind:"top", smartExit:true`，`candOpts` 同步（**topWallKind 用 "top"**，即等价于 ① 修好默认值后的行为；但**不放开全部顶墙**，仍走 `netWalls` 过滤 —— 与 Lead 实测"放开全部顶墙 1W3L"的口径不同）。
- 三个 arm，共享同一个搜索核心，只差"候选 + 威胁过滤"：
  - `prod`：基线（仅生产候选）；
  - `counter`：生产候选 + counterWall 候选；
  - `threat`：counterWall + **2-ply 墙威胁过滤**后再搜索。
- **counterWall 定义**（不依赖历史，纯静态推导）：
  1. 先枚举"对手杀手墙"：对手下一步能让我方距离增加最多的墙（全局枚举，取 top K=8）；
  2. 对我方每个合法墙 w：测试 (a) 我下 w 后杀手墙变成非法 → `preempt`（分 3）；(b) 我下 w 后杀手收益下降 ≥1 → `weaken`（分 2+下降量）；
  3. 取前 10 个。
- **2-ply 墙威胁**：对候选池每个动作 a：模拟 a 后，对手回应集合 = 全部走子 + 预计算杀手墙；每个回应后的局面用**解析竞速判定**（`firstOnly`、`tolerance=1`，闭式公式）取最坏结果；只保留"最优标签"的动作再交给 αβ 搜索（无保留则回退原搜索）。
- 成本实测（12×10 空盘 / 12×12 残局）：`killerWalls` ≈ 2 ms、`counterCandidates` ≈ 5–20 ms、单动作 2-ply ≈ 0.1 ms、池 20 个动作的威胁过滤 ≈ 2–4 ms → **合计约 10–25 ms/步**（100 ms 预算可承受，3 s / 28 s 可忽略）。

## 2. 残局 before/after（每档 3 个随机种子）

### 残局 A（8×8，反向收口正例）—— 必须无退步

| arm | seed1 | seed2 | seed3 | 2-ply 判定 |
|---|---|---|---|---|
| prod | A-0 | A-0 | A-0 | win |
| counter | A-0 | A-0 | A-0 | win |
| threat | A-0 | A-0 | A-0 | win |

结论：**三档均保持唯一胜手 `top A-0`，无退步**。`counterWall` 对 A 生成的候选是 `A-0/E-0`（含自伤口 E-0，但搜索会否决，最终仍选 A-0）。

### 残局 B（12×12 真实局面，预判性抢手反例）—— 期望改判

- 当前局面（左方@B3 轮到）：**对手杀手墙只有 2 面：`h B-1-2`（+2）、`h B-2-3`（+2）**；其余墙对左方 0 收益。
- `counterWall` 生成 6 个候选：`B-1-2, B-2-3, v B-C-1, v B-C-3, h C-1-2, h C-2-3`（后 4 个正是已知的守和手）。

| arm | seed1 | seed2 | seed3 | 2-ply 判定 |
|---|---|---|---|---|
| prod | 走up | 走up | 走up | **loss** |
| counter | 走up | 走up | 走up | **loss** |
| threat | **B-C-1** | **B-C-1** | **B-C-1** | **draw** |

结论（两条，都很重要）：

1. **只加候选不改变选择**：`counter` 档依旧选 `走up` → 输。这与 Lead 的"放开全部顶墙 1W3L"观察**同向**：生产 αβ 的排序/评估看不见"对手的墙威胁"，候选再多也会被 orderScore/评估选回老路。
2. **2-ply 墙威胁过滤是转折点**：`threat` 档稳定改判为 `B-C-1`（→ draw），并且与我的 2-ply 标签独立验证一致（4 个守和手均为 draw，其余 252 手 loss）。

## 3. 12×10 balanced eval before/after（小样本，同一对手）

- 设置：候选 = 各 arm；对手 = 生产 `createMasterAI(hell 配置)`；`createState(firstPlayer,{drawMode:"firstOnly"})`（12 行 × 10 列，与 ML 目标规格一致）；四格 balanced × 1 开局/格（n=4/arm）。
- 两批（**全部触顶和棋**，按 `maxPlies` 截断；指标改为终局 `margin = dOpp − dMe`，>0 = 候选更接近出口）：

| 批次 | 设置 | prod | threat | 说明 |
|---|---|---|---|---|
| 批 1 | 100/150 ms，maxPlies 160 | 4D，margin **+5.00** | 4D，margin **−11.75** | threat 未加收口门控（全场启用过滤） |
| 批 2 | 60/100 ms，maxPlies 200 | 4D，margin **−9.25** | 3D 1L，margin **+8.25**（score 0.375） | threat 加门控：仅 `exits ≤ 3` 或 `plies ≥ 100` 时启用 |

- 解读：**n=4、100% 触顶/和棋、margin 波动 ±40 → 统计上不可区分**，这两批不能当结论。能读出的只有一条方向性信号：**2-ply 解析竞速评估只适合收口阶段**，中盘全场启用会带偏（批 1 的 −11.75）；门控后（批 2）回到噪声范围内。
- 正式判定请用 `tools/ml/eval-match.mjs` 300 ms proxy（n≥32、balanced 四格）加开关 A/B；不要用本小样本。

## 4. 对 P0 生产化落地的建议（最小改动、可 A/B 回滚）

1. **不要一次全改**。按 Lead 的收敛范围：先只加"threat filter 层"，其余（topkind/NetFilter/openPenalty）各自独立 A/B。
2. 生产化位置：`src/ai-master.js` `rootSearch` 内部、`extraCandidates` 合并之后，插入可选的 `threatFilter`（仅当 `countOpenExits(state) <= 3` 或 `state.plies >= 60` 时启用——实测 2-ply 解析竞速只适合低出口/收口阶段；中盘用它反而噪声大）。
3. 过滤逻辑：`candidates = counterCandidates(state) ∪ 生产候选`；对池内每个动作算 2-ply 标签；只保留最优标签档；空则回退。
4. 保留开关 + 统计字段（`diag.threatFiltered`、`counterAdded`），便于 eval 对照。
5. `wallNetFilter` 已有实现（`rootSearch` 里）可直接复用"不自伤最近出口"的一半语义；"净收益"判据建议按 Plan v1 §3 P0 的公式（`(dOpp'−dMe') ≥ (dOpp−dMe)+1` 且 `dMe'` 不变长）单独实现，不要顺手删 `marginFor` 门。

## 5. 局限与风险

- 2-ply 解析竞速假定"2 手后双方只走子"，只对 |X| ≤ 3 的收口阶段有效；中盘需要把威胁搜索内建进 αβ（P1），不是本实验范围。
- n=4/arm、60–150 ms/步、对手为 hell 配置 → 只能证明"机制有效"，不能证明"对 Hell 3s/28s ≥80%"；代理赛几乎全部触顶和棋，margin 噪声 ±40 → 不可用于显著性判断。
- `counterCandidates` 全枚举墙（约 5–20 ms/步），真机 300 ms 以下预算需要注意；生产化时可按"路线邻域"裁剪。
- 残局 A 的 `counterWall` 生成包含 `E-0`（自伤口），说明"preempt 判据"不区分敌我方向，生产化需叠加"不自伤最近出口"判据（P0 ② 已覆盖）。

## 6. 复现

```bash
node /tmp/p0_exp2.mjs endgames                                  # 残局 before/after
node /tmp/p0_exp2.mjs eval 100 150 1 160 prod,threat            # 12×10 A/B
node /tmp/cost.mjs                                              # 单步开销
```
