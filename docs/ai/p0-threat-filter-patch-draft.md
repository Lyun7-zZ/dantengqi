# P0 Patch 草案：threatFilter（counterWall + 2-ply 墙威胁，默认关闭）

- 作者：game-analyst（棋谱分析）
- 日期：2026-12-02
- 状态：**草案，未落仓库源码、未提交**；验证在 `/tmp/p0patch/src/ai-master.js` 副本上完成
- 关联：`docs/ai/wall-war-plan-v1.md`、`docs/ai/p0-counterwall-experiment-v1.md`
- 依赖：无（纯 JS，无新依赖；默认 `false`，不启用时行为与现状完全一致）

## 0. 一句话

在 `rootSearch` 里加一个**可选层**：门控触发时，把「生产候选 ∪ counterWall」用 **2-ply 墙威胁**（我下 → 对手走子/杀手墙回应 → 解析竞速判决取最坏档）过滤，只留最优档再进现有 αβ；未触发或关闭时零影响。

## 1. 开关与参数（全部在 `createMasterAI` 配置里）

| 参数 | 默认 | 说明 |
|---|---|---|
| `threatFilter` | `false` | 总开关（默认关，灰度 A/B 用） |
| `threatFilterMaxExits` | `3` | 门控条件 1：出口数 ≤ 此值 |
| `threatFilterMinPlies` | `100` | 门控条件 2：plies ≥ 此值 |
| `threatFilterNearExit` | **`3`** | 门控条件 3（0=关）：任一方到出口距离 ≤ 此值。**Lead 2026-12-02 已批准默认 3**（原草案为 0；为覆盖 endgame-B 回归，见 §4） |
| `threatFilterK` | `8` | 杀手墙枚举上限（对手威胁 topK） |
| `counterWallMax` | `10` | counterWall 候选上限 |

门控语义：`exits ≤ threatFilterMaxExits || plies ≥ threatFilterMinPlies || (threatFilterNearExit > 0 && minDist ≤ threatFilterNearExit)`。

## 2. 改动清单（4 处，按行号锚点）

### 2.1 `src/ai-master.js` `createMasterAI` 配置解构（**784 行** `wallNetFilter = false,` 之后）

```diff
   wallNetFilter = false,
+  threatFilter = false,
+  threatFilterMinPlies = 100,
+  threatFilterMaxExits = 3,
+  threatFilterNearExit = 0,
+  threatFilterK = 8,
+  counterWallMax = 10,
   drawScore = 0,
```

### 2.2 透传到 `rootSearch`（**945 行** `wallNetFilter,` 之后）

```diff
       wallNetFilter,
+      threatFilter,
+      threatFilterMinPlies,
+      threatFilterMaxExits,
+      threatFilterNearExit,
+      threatFilterK,
+      counterWallMax,
       drawScore,
```

### 2.3 新增辅助函数（放在 `countOpenExits` 之后，约 **55 行**，导出 `_killerWallCandidates/_counterWallCandidates/_twoPlyOutcome` 便于单测）

```js
/* ---- P0 / 封墙对抗层：counterWall 候选 + 2-ply 墙威胁（threatFilter，默认关闭） ---- */
function counterKeyOf(a) {
  return a.type === "move" ? "m:" + a.dir : "w:" + a.kind + ":" + a.c + ":" + a.r;
}
function legalWallList(state) {
  const out = [];
  for (let c = 0; c < state.cols - 1; c++) {
    for (let r = 0; r < state.rows; r++) if (!wallPlaced(state, "v", c, r)) out.push({ type: "wall", kind: "v", c, r });
  }
  for (let c = 0; c < state.cols; c++) {
    for (let r = 0; r < state.rows - 1; r++) if (!wallPlaced(state, "h", c, r)) out.push({ type: "wall", kind: "h", c, r });
  }
  for (let c = 0; c < state.cols; c++) if (!wallPlaced(state, "top", c, 0)) out.push({ type: "wall", kind: "top", c, r: 0 });
  return out;
}
/** 对手杀手墙：对方下一步能让我方距离增加最多的墙（top limit）。 */
function killerWallCandidates(state, limit = 8) {
  const victim = state.turn;
  const d0 = distanceOf(state, victim);
  const res = [];
  for (const w of legalWallList(state)) {
    const r = applyAction(state, w);
    if (!r.ok) continue;
    const gain = distanceOf(r.state, victim) - d0;
    if (gain > 0) res.push({ w, gain });
  }
  res.sort((a, b) => b.gain - a.gain);
  return res.slice(0, limit);
}
/** counterWall：我下 w 后使对手杀手墙非法(preempt)或收益下降(weaken)。 */
function counterWallCandidates(state, { killerLimit = 8, max = 10 } = {}) {
  const victim = state.turn;
  const killers = killerWallCandidates(state, killerLimit);
  const best = new Map();
  for (const k of killers) {
    for (const w of legalWallList(state)) {
      const r1 = applyAction(state, w);
      if (!r1.ok) continue;
      const r2 = applyAction(r1.state, k.w);
      let score = 0;
      if (!r2.ok) score = 3;
      else {
        const drop = k.gain - (distanceOf(r2.state, victim) - distanceOf(r1.state, victim));
        if (drop >= 1) score = 2 + drop;
      }
      if (score > 0) {
        const key = counterKeyOf(w);
        const cur = best.get(key);
        if (!cur || cur.score < score) best.set(key, { w, score });
      }
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, max).map((x) => x.w);
}
/** 解析竞速判定（仅 firstOnly + tolerance 语义；作 2-ply 叶评估用）。 */
function raceOutcome(state) {
  const s = state.turn, o = 1 - s, fp = state.firstPlayer, tol = state.tolerance;
  const ds = distanceOf(state, s), dow = distanceOf(state, o);
  if (ds <= dow) return ds === dow && s === fp ? "draw" : s;
  const remain = ds - dow;
  return remain <= tol && o === fp ? "draw" : o;
}
/** 2-ply 墙威胁：我下 action，对手回应=走子+杀手墙，取最坏结果（win/draw/loss）。 */
function twoPlyOutcome(state, action, killers, killerLimit = 8) {
  const side = state.turn, opp = 1 - side;
  const rank = { win: 2, draw: 1, loss: 0, illegal: -1 };
  const r = applyAction(state, action);
  if (!r.ok) return "illegal";
  const s1 = r.state;
  if (s1.winner !== null) return s1.winner === side ? "win" : s1.winner === "draw" ? "draw" : "loss";
  const replies = [];
  for (const d of legalDirs(s1, s1.players[opp].c, s1.players[opp].r)) {
    const x = applyAction(s1, { type: "move", dir: d });
    if (x.ok) replies.push(x.state);
  }
  for (const k of killers.slice(0, killerLimit)) {
    const x = applyAction(s1, k.w);
    if (x.ok) replies.push(x.state);
  }
  let worst = "win";
  for (const s2 of replies) {
    let v;
    if (s2.winner !== null) v = s2.winner === side ? "win" : s2.winner === "draw" ? "draw" : "loss";
    else {
      const w = raceOutcome(s2);
      v = w === "draw" ? "draw" : w === side ? "win" : "loss";
    }
    if (rank[v] < rank[worst]) worst = v;
  }
  return worst;
}
```

### 2.4 `rootSearch` 内注入层（`wallNetFilter` 段之后、**410 行** `const tCand = aiNow() - tCand0;` 之前）

```js
  // P0 / 封墙对抗层（threatFilter，默认关闭）。
  // 门控：出口数 <= threatFilterMaxExits，或 plies >= threatFilterMinPlies，
  //       或任一方距离 <= threatFilterNearExit（0 = 关闭该条件）。
  let counterAdded = 0;
  let threatFiltered = 0;
  let threatFilterRuns = 0;
  if (opts.threatFilter) {
    const exitsNow = countOpenExits(state);
    const minDist = Math.min(distanceOf(state, 0), distanceOf(state, 1));
    const nearExit = Number(opts.threatFilterNearExit ?? 0);
    const gate = exitsNow <= Number(opts.threatFilterMaxExits ?? 3)
      || state.plies >= Number(opts.threatFilterMinPlies ?? 100)
      || (nearExit > 0 && minDist <= nearExit);
    if (gate) {
      threatFilterRuns++;
      const killerLimit = Number(opts.threatFilterK ?? 8);
      const killers = killerWallCandidates(state, killerLimit);
      const seen = new Set(cands.map(counterKeyOf));
      for (const w of counterWallCandidates(state, { killerLimit, max: Number(opts.counterWallMax ?? 10) })) {
        const k = counterKeyOf(w);
        if (seen.has(k) || !validateAction(state, w).ok) continue;
        seen.add(k);
        cands.push(w);
        counterAdded++;
      }
      if (cands.length) {
        const rank = { win: 2, draw: 1, loss: 0, illegal: -1 };
        const labels = new Map();
        let bestRank = -1;
        for (const a of cands) {
          const lab = twoPlyOutcome(state, a, killers, killerLimit);
          labels.set(counterKeyOf(a), rank[lab] ?? -1);
          if ((rank[lab] ?? -1) > bestRank) bestRank = rank[lab] ?? -1;
        }
        if (bestRank >= 0) {
          const kept = cands.filter((a) => labels.get(counterKeyOf(a)) === bestRank);
          if (kept.length && kept.length < cands.length) {
            threatFiltered = cands.length - kept.length;
            cands.length = 0;
            cands.push(...kept);
          }
        }
      }
    }
  }
  const tCand = aiNow() - tCand0;
```

### 2.5 diag 计数（**453 行** `diag.searchedCount = ordered.length;` 之后）

```diff
     diag.searchedCount = ordered.length;
+    diag.threatFilterRuns = threatFilterRuns;
+    diag.counterAdded = counterAdded;
+    diag.threatFiltered = threatFiltered;
```

### 2.6 便于单测的导出（文件底部 **1038 行** export 行追加）

```diff
-export { createMasterAI, candidatesAI as _candidatesAI, rootSearch as _rootSearch, ... };
+export { createMasterAI, candidatesAI as _candidatesAI, rootSearch as _rootSearch, ...,
+  killerWallCandidates as _killerWallCandidates,
+  counterWallCandidates as _counterWallCandidates,
+  twoPlyOutcome as _twoPlyOutcome };
```

## 3. 回归与验证（/tmp/p0patch 副本）

### 3.1 残局回归（`/tmp/p0patch_test.mjs`，300ms / 3s）

| 局面 | 门控 | 选择 | 2-ply 判定 | diag |
|---|---|---|---|---|
| endgame-A（8×8，exits=2） | Lead 门控（exits≤3 → 触发） | `top A-0` | **win** | runs=1 filtered=5 added=1 |
| endgame-A @3s | 同上 | `top A-0` | **win** | 同上 |
| endgame-B（12×12，exits=11、plies=43） | Lead 门控 → **不触发** | `G-0` | **loss** ← 回归不通过 | runs=0 |
| endgame-B | **+`threatFilterNearExit=3`** → 触发 | `v B-C-1` | **draw** ✓ | runs=1 filtered=13 |
| endgame-B @3s | +nearExit=3 | `v B-C-1` | **draw** ✓ | runs=1 |

### 3.2 300ms balanced A/B（`/tmp/p0_eval3.mjs`，n=8/arm，四格 × 2 开局，对手=生产 hell 配置 300ms）

| arm（候选） | W/D/L | score | bootstrap 95% CI | 平均终局 margin |
|---|---|---|---|---|
| `prod`（生产 hell 300ms，基线） | 0/7/1 | 0.438 | [0.3125, 0.500] | −8.00 |
| `threat-gate`（Lead 门控：exits≤3 ‖ plies≥100） | 0/7/1 | 0.438 | [0.3125, 0.500] | **−3.25** |
| `threat-near`（+`threatFilterNearExit=3`） | **2/5/1** | **0.563** | [0.375, 0.750] | −6.88 |

- 三臂同对手、同开局、同种子；**8 局里 7 局触顶 `maxPlies=160`**（触顶=按 0.5 计），所以 score 主要由"触顶和棋"决定，能力差异只能从被提前决出的局看。
- `threat-near` 相对基线多赢 2 局（把 `fp0 seat0 g1`（基线 D，margin 8）打成 **W@ply93**、把 `fp0 seat1 g1`（基线 D，margin −6）打成 **W@ply158**）；`fp1 seat0 g0` 三臂皆 L（同一种子/开局的结构性败局）。
- 判定：**n=8 的 CI 很宽（0.375–0.75），只能看方向**——`threat-near` 方向为正（+0.125），`threat-gate` 分数持平但 margin 明显改善（−8.00 → −3.25）。

**n=16 复核（同一协议，四格 × 4 开局；`/tmp/p0_ab_{prod,threat-near}.json`）**：

| arm（候选） | W/D/L | score | 95% CI | 平均 margin | 触顶局 |
|---|---|---|---|---|---|
| `prod`（基线） | 2/12/2 | 0.500 | [0.375, 0.625] | +2.75 | 11/16 |
| `threat-near` | 1/15/**0** | 0.531 | [0.500, 0.594] | −1.00 | 16/16 |

- n=8 的 +0.125 在 n=16 **收敛到 +0.031（CI 重叠）→ 300ms 全场分上未证明提升**。
- 但 `threat-near` 16 局 **0 负**（基线 2 负），且全部 16 局触顶 → 更像"把局面拖平"而非"变强"。
- 结论：**该层的价值在定向收口局面（endgame-B loss→draw，300ms 与 3s 均复现；endgame-A 无退步）**，全场 300ms 分数不足以证明它；建议按"默认关 + 开关"落地，用 Lead 侧 28s/3s 协议与墙战专项集验收，不要用 300ms 全场分宣称提升。

### 3.3 3s 门控版数据（endgame-only）

从 endgame-B 局面起，左方=patched（off / near3），右方=生产 hell 3s，打到终局：

| 左方配置 | 结果 | 步数 |
|---|---|---|
| `off`（不启用） | **右方胜（左方 loss）** | ply 51（本段 8 手） |
| `near3`（`threatFilterNearExit=3`） | **draw** ✓ | ply 49（本段 6 手） |

单局面 3s 决策（`/tmp/p0_pos3s.mjs`）：

| 局面 | exits | plies | off | near3 |
|---|---|---|---|---|
| endgame-A（8×8） | 2 | 10 | `A-0`（win） | `A-0`（win），runs=1 |
| endgame-B（12×12） | 11 | 43 | `G-0`（**loss**） | `B-C-1`（**draw**），runs=1 filtered=13 |
| position1（12×12） | 12 | 15 | `E-0`（loss） | 门控不触发，同 `E-0` |
| position2（12×12） | 11 | 43 | 同 B | 同 B（draw） |

## 4. 门控第三条（已批准）：覆盖 endgame-B

> **结论：Lead 已同意加第三条门控 `threatFilterNearExit=3`，并保留 A/B 回归。** 下方为当时的论证记录。

- endgame-B 是**真实保存局面**（12×12、plies=43、双方 d=3、出口 11 个）——按「仅 exits≤3 || plies≥100」**不会触发** threatFilter，B 的选择仍是 `G-0`（loss），**与"B 期望 draw"的验收要求冲突**。
- 原因：B 属于"**某方 3 步内可越线**"的抢封口窗口，而不是"出口少"的收口局面。
- 采纳：门控加第三条 `threatFilterNearExit = 3`（任一方 distanceToGoal ≤ 3 即触发）。这样 A（exits=2）、B（minDist=3）都覆盖，且仍只在这类"临近终局"局面启用，中盘不启用。
- 若坚持只有两条门控，则需要把 endgame-B 从回归集移除或接受 loss——请 Lead 定夺。

> 门控验收集（6 个 B 类抢封口局面，Lead 批准）见 `docs/ai/wall-war-gate-set-v1.md`：`threatFilter` 单独即 6/6 通过；组合 patch（topkind + 顶墙准入 net + threatFilter）也 6/6。

## 5. 与另外三个修法的关系（分开 A/B，不混本 patch）

> 口径说明：§3.2 的 A/B 里，三臂都显式传 `topWallKind:"top"`（即**已含 topkind 修正**），因此测到的是「threat 层」的净效果；`topWallKind` 自身的效果见独立 patch `docs/ai/p0-topkind-patch-draft.md`。

| 修法 | 改动量 | 建议顺序 | 说明 |
|---|---|---|---|
| `topWallKind` 默认 `"t"`→`"top"` | 1 行（`ai-master.js:769`） | 第 2 步 | 单独 A/B；与 threatFilter 不混 |
| `marginFor<=0` 门 | 顶墙候选准入改造 | 第 3 步 | 与 ② 净收益 + 不自伤最近出口判据一起做 |
| `openPenalty` 领先分支 | `evalAI` 改动 | 第 4 步 | 单独 A/B，下降即回滚 |

## 6. 复现命令

```bash
# 残局回归 + diag
node /tmp/p0patch_test.mjs
# 300ms A/B（三臂，可并行）
node /tmp/p0_eval3.mjs prod 2 160 300
node /tmp/p0_eval3.mjs threat-gate 2 160 300
node /tmp/p0_eval3.mjs threat-near 2 160 300
```

## 7. 风险与未做

- 未改仓库源码、未提交；patch 只在 `/tmp/p0patch/src/ai-master.js` 验证。
- 解析竞速叶评估**只对 `drawMode:"firstOnly"` + tolerance 语义成立**；其它 drawMode 下该层应关闭（或换评估）。
- 开销：killerWall 枚举 ~2ms + counterWall ~5–20ms + 2-ply ~2–4ms ≈ **10–25ms/步**；300ms 预算约 5–8%，3s/28s 可忽略。
- 300ms 代理 n=8 只能看方向；正式结论请 Lead 侧 28s/3s 跑。
