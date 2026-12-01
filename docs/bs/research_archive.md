# 研究资产归档（2026-12-01）

## 分支与标签

| 对象 | 说明 |
|---|---|
| `gl-ai-10x12-freeze-2026-11-27` | 10×12 720 局冻结 |
| `bs-eval-560-2026-11-28` | 560 局四尺寸 |
| `bs-eval-close-fb-2026-11-28` | BS-CLOSE + FB 240 |
| `fb-r-2026-11-28` | FB-R 120 |
| `gl-ai-v2-pilot-2026-11-29` | V2 840 槽位 + 24 局试运行 |
| `gl-ai-v2r-528-2026-11-30` | V2R 529 条记录（历史尝试） |
| `gl-ai-v2r-report-2026-12-01` | V2R 成果与阻断报告 |

## 本地数据

- `_extract/glai/`：720 局；
- `_extract/eval/`：560 局；
- `_extract/fb/`、`_extract/fbr/`：FB 360 局；
- `_extract/v2/`、`_extract/v2r/`：V2/V2R 529 条及缺陷证据。

原始棋谱不入公开 Git；仓库目录不包含令牌或用户数据。

## 已知缺陷

- V2R 清单对 firstPlayer=1 复用先手 0 的开局前缀，214 条 p1 样本不能用于正式配对；
- 两条 blocked 样例：`v2-8x8-normal-master-u9-1-8x8-p1`、`v2-12x12-hard-grandmaster-u15-0-12x12-p1`；
- 后续修复：按 firstPlayer 分别生成并验证合法前缀，重新冻结、重跑。

## 恢复路径

1. `git checkout gl-ai-v2`；
2. 读取 `_extract/v2r/manifest.json`、`schedule.json`；
3. 按缺陷修复方案重建 630 清单；
4. 30 局试运行通过后重跑。

## 未完成

- 630 局终局库；
- BS-DIAG 144 次诊断；
- HARD/U-DIAG；
- W0–W5 WDL；
- FB 后续。

以上均暂停，等待用户重新授权。
