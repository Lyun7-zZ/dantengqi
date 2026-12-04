# P0 Patch 草案（独立）：顶墙准入改造 —— 净收益 + 不自伤最近出口

- 作者：game-analyst（棋谱分析）
- 日期：2026-12-02
- 状态：**草案，未落仓库源码、未提交**；实现/验证在 `/tmp/p0patch/src/ai-master.js` 副本
- 关联：`docs/ai/wall-war-plan-v1.md` 根因 #2、`docs/ai/wall-war-gate-set-v1.md`、`docs/ai/p0-threat-filter-patch-draft.md`
- 开关：新增 `topWallAdmission: "legacy" | "net"`，**默认 `"legacy"`（零影响）**
- ⚠️ 仓库工作区**已有未提交的同主题改动**（`topWallAdmit` / `topWalls` / `scanAll` / `wallNetFilter`，非本会话产生）；本草案给出"净收益口径"修正 + 验收证据，建议 Lead 确认归属后收敛到同一实现。

## 0. 一句话

顶墙（封列）的准入从「只有落后时才枚举 + 净收益 ≥0 即可」改为「净收益 ≥1 且不自伤最近出口」，**两处都要改**（`addWall` 与 `scanAll` 顶墙分支）；默认关。单独改准入**不足以**救 gate-02/03，必须与 threatFilter 剪枝配合（证据见 §3）。

## 1. 现状的三个问题（根因 #2）

1. **准入太松**：`addWall` 顶墙只要求 `diff >= 0`（net 0 也放行）；`scanAll` 顶墙只要求 `score >= 0` → 放进大量"双方一起被拖慢"的陪跑墙，污染候选池。
2. **准入太窄/太晚**：全列顶墙只在 `marginFor(state, me) <= 0`（落后）时枚举；领先时完全不考虑封口——即使那一手能封死对手最近出口。
3. **不会判自伤**：`top` 墙封的是**双方共用**的列；若封掉 AI 自己最近出口，`gainMe > 0`，现有逻辑不拒绝（legacy 只看 diff）。

## 2. 改动（4 处，全部受 `topWallAdmission` 开关控制）

### 2.1 配置项（`src/ai-master.js:774` `topWallAdmit = false,` 之后）

```diff
   topWallAdmit = false,
+  topWallAdmission = "legacy",   // "legacy" | "net"
```

### 2.2 `addWall` 顶墙准入（`src/ai-master.js:260` 附近；工作区现有弱口径 `gainOpp < 1` 改为净收益口径）

```diff
-      if (top && opts.topWallAdmit) {
-        // 顶墙准入：必须真正拖慢对手，且不能同时拖慢自己最近出口。
-        if (g.gainOpp < 1 || g.gainMe > 0) return;
-      } else if (top ? diff < 0 : diff <= 0) return;
+      if (top && opts.topWallAdmission === "net") {
+        if (g.gainMe > 0) return;              // 不自伤最近出口
+        if (g.gainOpp - g.gainMe < 1) return;  // 净收益 >= 1（拒绝 net=0 陪跑墙）
+      } else if (top ? diff < 0 : diff <= 0) return;
```

### 2.3 顶墙全列分支的开启条件（`src/ai-master.js:291`）

```diff
-  if ((opts.topWalls || opts.topWallAdmit || marginFor(state, me) <= 0) && state.plies >= topWallMinPlies) {
+  if ((opts.topWalls || opts.topWallAdmission === "net" || marginFor(state, me) <= 0) && state.plies >= topWallMinPlies) {
```

### 2.4 **`scanAll` 顶墙分支（关键，仓库现有补丁漏了这里；`src/ai-master.js:284`）**

```diff
       if (netWalls) {
-        if (w.kind === "t" || w.kind === "top" ? score < 0 : score <= 0) continue;
+        const isTop = w.kind === "t" || w.kind === "top";
+        if (opts.topWallAdmission === "net" && isTop) {
+          if (dm - dm0 > 0) continue;   // 自伤最近出口
+          if (score < 1) continue;      // 净收益不足
+        } else if (isTop ? score < 0 : score <= 0) continue;
       } else if (gainOpp < 1) continue;
```

### 2.5 透传（`src/ai-master.js:952` candOpts 行）

```diff
-      candOpts: { netWalls, topWallMinPlies, topWallKind, topWalls, topWallAdmit, scanAll },
+      candOpts: { netWalls, topWallMinPlies, topWallKind, topWalls, topWallAdmit, topWallAdmission, scanAll },
```

## 3. 证据：门控验收集 v1（300ms & 3s，3 seeds，全部为 2-ply 标签）

| 局面 | legacy（`topWallKind:"top"`） | 仓库现有 `topWallAdmit`（弱口径，仅 addWall） | **net（本草案）** | **net+threat** |
|---|---|---|---|---|
| gate-01（期望 win） | draw/draw/draw | draw/draw/draw | **win/win/win** ✓ | **win/win/win** ✓ |
| gate-02（期望 win） | loss/loss/loss | loss/loss/loss | loss/loss/loss | **win/win/win** ✓ |
| gate-03（期望 win） | draw/draw/draw | draw/draw/draw | draw/draw/draw | **win/win/win** ✓ |
| gate-04（期望 win） | win/draw/win | draw/draw/draw | draw/win/draw | **win/win/win** ✓ |
| endgame-A（期望 win，不许退步） | win/win/win | win/win/win | win/win/win ✓ | win/win/win ✓ |
| endgame-B（期望 draw） | loss/loss/loss | loss/loss/loss | loss/loss/loss | **draw/draw/draw** ✓ |

**两个关键诊断**：

1. **弱口径不够（gate-01）**：工作区 `topWallAdmit` 只在 `addWall` 判 `gainOpp>=1 && gainMe<=0`，`scanAll` 顶墙分支仍是 `score>=0` 弱门 → D-0..E-0…（gainOpp=0、净收益 0 的陪跑墙）照样进池，搜索仍选到 draw 手；改成**净收益 `gainOpp-gainMe>=1` + `scanAll` 同步**后，候选池从 11 缩到 6，gate-01 改判 win。
2. **准入 alone 不够（gate-02）**：gate-02 的最优 `I-0`（gainMe=0、gainOpp=+5、净收益 +5）**已在候选池里**，但 αβ+启发评估仍选到 2-ply 判负的手 → 需要 threatFilter 按 2-ply 标签**剪枝**（net+threat 后 gate-02/03 才改判）。结论：**顶墙准入与 threatFilter 是互补的两半，不能互相替代。**

## 4. A/B（300ms balanced proxy，n=8/arm，同对手=生产 hell@300ms，同开局/种子）

| arm | 改动 | W/D/L | score | 95% CI | 平均 margin |
|---|---|---|---|---|---|
| `prod`（基线） | `topWallKind:"top"`，legacy | 0/7/1 | 0.438 | [0.3125, 0.500] | −8.00 |
| `net-top` | + net 准入（isolated） | 0/8/**0** | **0.500** | [0.500, 0.500] | **−2.25** |
| `net-threat` | + net 准入 + threatFilter(nearExit=3) | 0/8/**0** | **0.500** | [0.500, 0.500] | −2.75 |

> 口径：三臂都 `topWallKind:"top"`，只差 `topWallAdmission` / `threatFilter`；n=8 只能看方向，显著性看门控集（§3）与 Lead 侧 28s/3s。
>
> 判读：`net` 准入把基线的 1 负消掉、margin 从 −8.00 改善到 −2.25（8 局全部触顶和棋，无胜局）→ **方向微正、不显著**；与门控集证据一致——它的作用主要是"别把可和/可赢的局面走输"，不是提高胜率。

## 5. 与 topkind、threatFilter 的关系（Lead 要求分开）

| patch | 单独效果（300ms n=8 / 门控集） | 建议 |
|---|---|---|
| `topWallKind "t"→"top"` | 0.438 vs 现状默认 0.563 → **方向为负**；门控集无变化 | **不单独落**，作为组合 patch 的一部分 |
| `topWallAdmission "net"` | gate-01 修复；gate-02/03 不修复 | 与 threatFilter 组合，默认关 |
| `threatFilter`（含 nearExit=3） | gate-01..04 + B 全修复；300ms 全场不显著 | 先落地，默认关 |
| **组合**（topkind + net + threat） | 门控集 6/6 通过（§3 右列） | **推荐作为落生产的唯一候选**，再由 Lead 跑 28s/3s |

## 6. 风险与未做

- `net` 口径依赖 `wallGain` 的 `gainMe/gainOpp`（BFS 距离差）；对"顶墙导致自己绕路但对手多绕 2 步以上"的局面会拒绝（net 仍 ≥1 时会放行，见 §2.2）。
- 顶墙封列对双方同时生效，`gainMe<=0` 只保证"不增加自己到最近出口的距离"，不保证"不减少自己最短路条数"（后者是 pathCount 维度，本草案未纳入）。
- 未改仓库源码、未提交；仓库工作区已有的 `topWallAdmit` 等改动非本会话产生。
- A/B 为 300ms 代理，不能替代 28s/3s。

## 7. 复现

```bash
# 门控集对照（legacy / 仓库弱口径 / net / threat / net+threat）
node /tmp/net_check.mjs
# 全场 A/B
node /tmp/p0_eval3.mjs net-top 2 160 300
node /tmp/p0_eval3.mjs net-threat 2 160 300
```
