# P0 Patch 草案（独立）：`topWallKind` 默认 `"t"` → `"top"`

- 作者：game-analyst（棋谱分析）
- 日期：2026-12-02
- 状态：**草案，未落仓库源码、未提交**；与 `p0-threat-filter-patch-draft.md` **互相独立**，各自 A/B
- 关联：`docs/ai/wall-war-plan-v1.md` §1.2 根因 #1

## 0. 一句话

1 行默认值修正。`src/ai-master.js:784` 的 `topWallKind = "t"` 改成 `"top"`。原因是 `rules.js` 只接受 `"v" / "h" / "top"`，`"t"` 会让**所有顶墙候选变成非法动作**（`rules 拒绝`），生产配置下"收口分支"实际是死代码。

## 1. 改动（1 行）

```diff
--- a/src/ai-master.js
+++ b/src/ai-master.js
@@ -781,7 +781,7 @@ function createMasterAI({
-  topWallKind = "t",
+  topWallKind = "top",
   topWalls = false,
```

配套：无需其它改动。`hell-config.js` 未显式设置该字段 → 修复后 hell 自动获得合法顶墙候选（仍受 `topWalls` / `marginFor(...) <= 0` 门与 `diff` 及格线约束，那两个门是**另外两个独立 patch**）。

## 2. 证据（为什么是 bug 不是策略）

- `src/rules.js` 的 `applyAction` / `validateAction` 只认 `kind: "v" | "h" | "top"`；`"t"` / `"h"` 之外的 kind 抛 `unknown wall kind`（`wallPlaced` 同）。
- 实测（本局 ply-60 附近落后局面）：`_candidatesAI(..., {topWallKind:"t"})` 返回 `kind:"t"` 候选 → `applyAction` 拒绝；`{topWallKind:"top"}` 时该候选被 `netWalls` 门过滤（那是根因 ②，不属本 patch）。
- `test/ai.test.js:116` 用的是 `"top"`，与生产默认 `"t"` 不一致 → 测试覆盖不到生产配置。
- 影响面：修复后"封顶/收口"候选真正进入候选池（仅当 `marginFor <= 0`，即落后时；领先时仍被根因 ② 拦住）。

## 3. A/B（300ms balanced proxy，同对手/同开局/同种子）

| arm | topWallKind | W/D/L | score | 95% CI | 备注 |
|---|---|---|---|---|---|
| `topkind-t`（现状默认） | `"t"` | 2/5/1 | **0.563** | [0.375, 0.750] | 生产默认行为；avg margin −3.13 |
| `topkind-top`（修复后） | `"top"` | 0/7/1（复用 `prod` n=8） | 0.438 | [0.3125, 0.500] | 同配置仅改该字段；avg margin −8.00 |

**方向与直觉相反：现状默认 `"t"` 反而更高分（0.563 vs 0.438，n=8，CI 重叠）**。可能原因：`"t"` 使顶墙候选全部非法 → 等于"落后时也不封口"，与当前评估体系（`openPenalty` + 距离差）更一致；单独修复 topkind 会让落后的 AI 去封顶、却缺少配套的净收益/不自伤判据（根因 ②/③），反而变差。与 Lead 实测"顶墙+topkind 修正 1W3L"同向。

> 口径：两臂只差 `topWallKind` 一个字段，其余配置（hell 风格：`netWalls/routeWalls6/usePlan/smartExit`、300ms、maxPlies160、四格×2开局）一致。

## 4. 回归

- endgame-A（8×8，落后 AI，门控 margin≤0 放行）：`topkind-t` 与 `topkind-top` 都应选 `top A-0`（实测 `topkind-t` 仍能选到 A-0——该候选来自 `shortestPathWalls` 的 repair 路径，不依赖 topWallKind 分支）。
- endgame-B：与 `topWallKind` 无直接关系（B 的守和手是 `v`/`h` 墙），两臂都应 `G-0`（loss），**由 threat-filter patch 改判为 draw**。

## 5. 风险与建议

- 单独上这一行会让"落后时封顶"变得激进；配合根因 ② 未修时，顶墙仍只在 margin≤0 出现，风险可控。
- 建议顺序（Lead 已同意）：threat-filter（含 nearExit=3）→ 本 patch → `marginFor` 准入 → `openPenalty`；每个都单独 A/B，下降即回滚。
- **不要**在同一 patch 里同时改 `topWallKind` + `marginFor` + `openPenalty`（Lead 要求分开）。

## 6. 复现

```bash
node /tmp/p0_eval3.mjs topkind-t 2 160 300     # 现状默认（"t"）
node /tmp/p0_eval3.mjs topkind-top 2 160 300   # 修复后（"top"）
```
