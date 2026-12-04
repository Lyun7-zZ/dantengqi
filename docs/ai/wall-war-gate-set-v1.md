# 墙战门控验收集 v1（B 类抢封口局面，6 个）

- 作者：game-analyst（棋谱分析）
- 日期：2026-12-02
- 状态：验收用；Lead 2026-12-02 批准（优先于 300ms 全场分）
- 文件：`_extract/ml/wall-war/gate-01..04.json` + `endgame-A-8x8.json` + `endgame-B-12x12.json`
- 判定口径：2-ply 墙威胁 + 解析竞速（`drawMode:"firstOnly"`, tolerance=1）；`win`/`draw` 是"两侧都按解析竞速处理"的保守档，不是完全解。

## 1. 为什么建这个集

300ms 全场分对"威胁层"不敏感（n=16 时 11–16/16 局触顶和棋，score 差 +0.031 不显著）。本集是**定向局面**：每局都满足"某方 ≤3 步可越线（抢封口窗口）"、且**当前生产 AI 会走成 draw/loss，而存在墙类最优手**。它比 300ms 全场分更能区分「威胁层有没有用」。

## 2. 集成员（6 个）

| id | 棋盘 | 出口数 | 双方距离 | plies | 期望最优手（win / draw） | prod 300ms（3 seeds） | threat-near 300ms | prod 3s | threat-near 3s |
|---|---|---|---|---|---|---|---|---|---|
| `gate-01` | 8×8 | 7 | 2/2 | 79 | A-1-2 / A-0 | draw/draw/draw | **win/win/win** | draw/draw/draw | **win/win/win** |
| `gate-02` | 12×10 | 8 | 2/4 | 64 | I-0 | loss/loss/loss | **win/win/win** | loss/loss/loss | **win/win/win** |
| `gate-03` | 12×10 | 8 | 2/2 | 59 | H-1-2 | draw/draw/draw | **win/win/win** | draw/draw/draw | **win/win/win** |
| `gate-04` | 12×12 | 9 | 2/3 | 21 | J-1-2 | draw/win/draw | **win/win/win** | win/win/win | **win/win/win** |
| `endgame-A-8x8` | 8×8 | 2 | 2 / 6 | 10 | `top A-0`（win，唯一胜手） | win | **win** | win | **win** |
| `endgame-B-12x12` | 12×12 | 11 | 3 / 3 | 43 | `v B-C-1` 等 4 手（draw） | loss | **draw** | loss | **draw** |

> `threat-near` = threatFilter 开 + `threatFilterNearExit=3`（其余默认：`topWallKind:"top"`、hell 风格物理参数、300ms/3s）。

## 3. 验收规则（落生产前必须全过）

1. **gate-01..04**：`threat-near` 在 300ms 与 3s、3 个种子下都达到 `win`（当前 prod 是 draw/draw/loss）；且不得出现非法手。
2. **endgame-B**：`threat-near` 达到 `draw`（当前 prod loss）。
3. **endgame-A**：`threat-near` 仍为 `win`（不许退步）。
4. **组合 patch**（threat + topkind + marginFor 准入）：以上 1–3 全过，才允许进 28s/3s 协议 A/B。
5. 新增墙战手不入集：本集只收「最优手是墙」且「2-ply 标签可比」的局面。

## 3.1 组合 patch 验收结果（2026-12-02）

| 配置 | gate-01..04 | endgame-A | endgame-B |
|---|---|---|---|
| legacy（`topWallKind:"top"`） | 0/4（draw,loss,draw,draw-win） | win | loss |
| 仓库工作区 `topWallAdmit`（弱口径，仅 addWall） | 0/4 | win | loss |
| `topWallAdmission:"net"`（净收益口径，addWall+scanAll） | 1/4（gate-01 ✓） | win | loss |
| `threatFilter`（nearExit=3） | **4/4** ✓ | win | **draw** ✓ |
| **组合：topkind + net + threatFilter** | **4/4** ✓ | win | **draw** ✓ |

→ 验收规则 §3 的 1–3 条只有「threatFilter 或 组合 patch」能全过；顶墙准入单独不够（gate-02/03 需要 2-ply 剪枝）。

## 4. 复现

```bash
# 生成/验证（/tmp，不写仓库源码）
node /tmp/gate_set.mjs      # 采样候选
node /tmp/gate_verify.mjs   # 标签 + prod/threat 对照
node /tmp/gate_export.mjs   # 导出 gate-0X.json + 300ms/3s 基线
```
JSON 自带 `expect.bestActions` 与 `baseline`（prod/threat 各 300ms/3s 的 3 seeds 结果），可被 eval 脚本直接消费。

## 5. 局限

- 局面来自「随机合法墙 + 随机站位」采样后按标签筛选（非真实对局），只有 endgame-A/B 来自真实棋谱/保存局面；但都经 `validateAction`/`hasPath` 校验为合法状态。
- 标签是 2-ply 保守档（对手会走"走子+杀手墙"里的最坏回应），不是完整 αβ；`win` 表示"2-ply 下两手内可锁定胜势"，`draw` 是竞速和棋。
- 3s 结果与 300ms 结果在本集高度一致（威胁层只影响 1–2 手决策），说明集对预算不敏感，适合做门控。
