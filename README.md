# 蛋疼棋

支持快速 8×8、休闲 12×12、标准 18×18（默认）的两人棋：先越过终点线者胜。但**你到达时如果对手下一手也能到，就判平局**——
光跑没用，必须用墙把对手拖慢两步以上。这也是它“蛋疼”的地方。

| 主菜单 | 人机难度 | 对局 |
|---|---|---|
| ![主菜单](docs/screenshots/home.png) | ![人机难度](docs/screenshots/levels.png) | ![对局](docs/screenshots/preview.png) |

## 现在怎么玩

**在线版（推荐）**：打开部署好的网址 →「联机对战」→ 建房/加入，或直接打人机、同屏。

当前演示服：<http://39.105.89.152:6657/>（朋友间自建，非公共服）

```bash
# 服务器上一键部署（详见 deploy/README.md）
sudo bash deploy/install.sh
# 部署后浏览器打开 http://<服务器IP>:6657/
```

**离线版**：`node tools/build-single.mjs` 生成 `dist/蛋疼棋.html`，双击即可玩（同屏、人机），
不依赖服务器。构建产物同时就是服务器托管的页面，所以离线版和在线版是同一套代码。

## 玩法速览（回合制）

- 每回合二选一：**上下左右走一格**，或在格线上**封一面墙**；
- 墙对双方都阻挡，但不能把任何一方完全封死；
- 两枚棋子可以站在同一格；
- 走到第 1 行、并从上方无墙的列越出，即为到达；
- **到达判定（规则 1.3）**：先手到达时若后手也一步可到 → 平局；后手到达时即使先手一步可到 → 后手胜
  （先手要领先两手才算赢，后手领先一手即可）；
- 每步 30 秒，另有 300 秒时间库；本地/人机开局可选「超时代走」（默认）或「不限时」，
  关闭代走时超时直接判负；联机固定超时代走；
- 每方 3 次悔棋（需对方同意），任何模式都可以认输。

## 同时行动（异步玩法）

另一套规则：双方**同时**出招，看不到对方这一步的选择，再一起结算。

- 每回合每人做一件事；可把本回合存为行动点（至多 1 个），下次用两格移动时消耗；
- 结算顺序：先放墙 → 再走棋 → 最后看越线；
- 自己的墙不挡自己；撞上对方本回合新放的墙就停在墙前，已付的点数不退；
- 开局链接加 `?play=async` 直接进入该模式（也可在页面顶部切换）。

## 四种玩法

| 玩法 | 说明 |
|---|---|
| 同屏双人 | 一台设备轮流操作 |
| 人机对战 | 简单 / 普通 / 困难 / 大师 / 宗师 / AI / 地狱 / 实验（实验中），可选「超时代走 / 不限时」 |
| 联机 · 回合制 | 房间码，服务器权威判定 |
| 联机 · 同时行动 | 房间码，双方每回合同时提交，服务器结算 |

## 对局功能

- **暂停**：所有模式可用；联机需对方同意，暂停后**棋盘封存、双方都看不到**，时长不限，
  可在暂停页「暂存对局」，之后从「对局记录」**继续**；
- **悔棋**：每方 3 次，需对方同意，30 秒未回应自动过期；
- **认输 / 再来一局**：联机需对方确认；
- **断线重连**：90 秒内回来可恢复，超时判负；暂停中的房间不判负；
- **存档**：最多 3 个本地存档位，支持导出 JSON、从存档继续；
- **主题**：经典暗色 / 木质棋院 / 纸墨 / 霓虹，在「设置」中即时切换，本地保存；
  主题只影响显示，联机双方可各自使用不同主题。

## 联机怎么用

1. 主菜单 →「联机对战」→「创建房间」，拿到 6 位房间码；
2. 对方「联机对战」→「加入房间」，输入房间码；
3. 双方掷骰，**大点者在「先手 / 选边」中二选一**，另一项归对方，开局。

一个 Node 进程同时提供页面和 WebSocket（默认 `6657`），无需 Nginx 反代。
所有判定（发牌、合法性、计时、暂停、结算）都在服务端完成，客户端只负责渲染。

## 部署

```bash
git clone <仓库地址> dantengqi && cd dantengqi
node tools/build-single.mjs
sudo bash deploy/install.sh          # 自动识别 apt / dnf，装 Node 20 + systemd
```

详见 [deploy/README.md](deploy/README.md)（含端口放行、升级、卸载与排障）。

要求：Linux（Debian/Ubuntu/CentOS/Rocky 等）、root、能访问外网装依赖、安全组放行 `6657/tcp`。

## 开发

```bash
node tools/serve.js 5173          # 本地预览（dev，无需构建）
node server/index.js --port 6657  # 本地联机服务器
node tools/build-single.mjs       # 打包单文件到 dist/
```

测试：

```bash
node --test                       # 全部单测（内核 + 服务端）
node tools/ui-check.mjs           # 回合制界面冒烟（需先启动 5173 预览服务）
node tools/shell-check.mjs         # 双模式弹窗栈/返回路径/复盘只读/视口门禁
node tools/uiux-check.mjs          # 三视口零横向溢出门禁
node tools/pause-check.mjs         # 暂停封盘 / 暂存 / 退出 / 从存档继续（需先启动 5173 预览）
node tools/net-ui-check.mjs       # 回合制联机端到端（自动起服务端 + 两个浏览器）
node tools/async-ui-check.mjs     # 同时行动联机端到端
node tools/pause-check.mjs        # 暂停 / 暂存 / 继续
cd server && node --test          # 服务端单测
node tools/ladder-check.mjs       # AI 难度阶梯
```

地狱难度的配对评测（P0 口径：固定 6 手开局、双座位、28s/3s、结果与未完成分离）：

```bash
node tools/p0/run.mjs --count 10 --start-id 0 --end-id 9 \
  --hell-ms 28000 --gm-ms 3000 --route-walls 3 --label A0
node tools/p0/summarize.mjs _extract/p0/runs/<runId>/03_games_raw_A0.jsonl
```

评测数据写入 `_extract/`（已 gitignore），不进入仓库。

## 测试与数据

| 项 | 结果 |
|---|---|
| 单测（内核 + 服务端） | 85 项 |
| 界面自检（打包产物） | 71 项 |
| 回合制联机端到端 | 21 项 |
| 同时行动联机端到端 | 9 项 |
| 暂停 / 存档专项 | 10 项 |

## AI 强度

| 档位 | 策略 | 预算 |
|---|---|---|
| 简单 | 25% 随机 + 贪心 | 即时 |
| 普通 | 贪心 + 平局规则感知 | 即时 |
| 困难 | 四层迭代加深 + 结构评估 | 350ms |
| 大师 | 六层迭代加深 + 结构评估 + 锁路计划 + 无效墙过滤 + 防来回 | 1200ms |
| 宗师 | 大师计划 + 计划走动/回退 + 必经路保护 + 更深收官 | 3000ms |
| AI | 宗师搜索结构 + ML policy 网络 topK 根候选（int8 权重） | 3000ms |
| 地狱 | 宗师 + 砍路墙（routeWalls=6）+ 智能出口；整次决策限时 | 最多 28s |
| 实验（实验中） | 强化学习 CNN 策略，棋力很弱，仅供体验 | 即时 |

困难及以上在 Web Worker 中计算，思考期间界面不卡、计时正常走。
生产地狱为 A1（`routeWalls=6`）；A0（`routeWalls=3`）保留为 `createHellA0Config()` 回退基线，
需要时可单独切回，不影响其他档位。
「实验（实验中）」是训练得到的强化学习策略，不是搜索 AI，强度明显低于其他档位。
`tools/ladder-check.mjs` 让每档对「简单」跑若干局，要求胜率随档位单调上升（不含实验档）。

## 目录结构

```
index.html / styles.css          界面与样式
loader.js                        按 ?play=async 选择回合制 / 同时行动
app.js                           回合制客户端（AI、暂停、联机）
app-async.js                     同时行动客户端
src/
  rules.js / rules-async.js      两套规则内核（纯逻辑）
  path.js / path-async.js        BFS 最短路、可封墙位
  board.js                       棋盘常量与墙位编码
  clock.js                       计时与时间库
  config.js                      对局参数
  ai.js / ai-async.js            AI 注册表
  ai-master.js                   迭代加深 + 结构评估 + 计划层
  ai-worker.js                   Web Worker 入口
  storage.js                     本地存档
  theme.js                       主题包 token 与应用
  net/ws-client.js               WebSocket 客户端
server/                          联机服务端（Node + ws）
  index.js   rooms.js   game.js   async-game.js   protocol.js   static.js
deploy/                          install.sh 与部署说明
test/                            内核单测
tools/                           预览、打包、各类自检与平衡测试
dist/                            打包产物（服务器托管的页面）
docs/                            规则、需求、设计文档与截图
```

## 文档

| 文件 | 说明 |
|---|---|
| [规则说明书 v1.3](docs/蛋疼棋_规则说明书_v1.3.docx) | 规则唯一事实来源 |
| [联机服务器设计 v1.0](docs/蛋疼棋_联机服务器设计_v1.0.md) | 协议、房间状态机、部署 |
| [需求总表 v1.1](docs/蛋疼棋_需求总表_v1.1.docx) | 规划版 |
| [平衡测试报告 v1.0](docs/蛋疼棋_平衡测试报告_v1.0.docx) | 历史数据 |
| `docs/archive/` | 早期版本 |
| `docs/素材/` | 原始需求、玩法 PDF、2022 Demo |

## 已知限制

- 联机需要自建服务器，没有公共服；
- 房间只存内存，重启会丢进行中的对局（暂停房间保留 12 小时）；
- 存档存在浏览器 localStorage，换浏览器/清缓存会丢；
- 手机可用但未针对触屏优化（封墙依赖悬停预览）；
- 默认明文 WebSocket，适合朋友间使用；有域名时可加 Caddy/Nginx 上 HTTPS。
