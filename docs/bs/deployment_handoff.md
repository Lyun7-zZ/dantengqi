# 宗师+ 多规格版本部署交接

## 版本

| 项 | 值 |
|---|---|
| main / 发布提交 | `release-gp-2026-12-01` 指向的提交（本文件提交） |
| 产品算法基线 | `34f47d4`（宗师+ 测试版、H1+C、3 秒） |
| 发布标签 | `release-gp-2026-12-01` |
| 回退标签 | `pre-gp-close-2026-12-01` → `e335aae` |
| 构建 | `dist/蛋疼棋.html`，约 3.18MB |

标签解引用后的完整 SHA 才是比较对象；不要用 7 位短码做 `test`。

## 本次产品变更

- 新建对局快捷预设：**8×8、12×12（默认）、18×18**；
- **移除 10×12 快捷入口**；仍可通过“自定义”选择列 10、行 12；
- 自定义列/行各 8–18，共 121 种；
- 旧 10×12 存档、复盘、联机房间、GL4 棋谱不改尺寸、不重标；
- 宗师+ 位于宗师与地狱之间，整次决策 3 秒，保持测试版标识；
- 其他难度与现行规则不变。

## 实际安装布局

| 项 | 值 |
|---|---|
| `APP_DIR` | `/opt/danteng` |
| 安装内容 | `${APP_DIR}/server`、`${APP_DIR}/src`、`${APP_DIR}/dist`、`${APP_DIR}/data/gamelib` |
| systemd | `/etc/systemd/system/danteng.service` |
| 环境文件 | `/etc/danteng.env`（600） |
| 服务账号 | `danteng` |
| 端口 | `6657` |
| 源码工作区 | 独立目录，例如 `/opt/danteng-src`；不是 `${APP_DIR}/src` |

## 升级步骤

```bash
set -euo pipefail
APP_DIR=/opt/danteng
ENV=/etc/danteng.env
TS=$(date +%Y%m%d-%H%M)
BACKUP=/opt/danteng/backup-$TS
install -d -m 700 "$BACKUP"

# 1. 一致性备份
tar -czf "$BACKUP/server.tgz" -C "$APP_DIR" server
tar -czf "$BACKUP/src.tgz" -C "$APP_DIR" src
tar -czf "$BACKUP/dist.tgz" -C "$APP_DIR" dist
tar -czf "$BACKUP/data.tgz" -C "$APP_DIR" data
cp -a "$ENV" "$BACKUP/danteng.env"
chmod 600 "$BACKUP/danteng.env"
for f in server src dist data; do test -s "$BACKUP/$f.tgz"; done
test -s "$BACKUP/danteng.env"

# 2. 独立源码目录更新
cd /opt/danteng-src
git fetch origin
test -z "$(git status --porcelain)"
git checkout main
git merge --ff-only origin/main
test "$(git rev-parse HEAD)" = "$(git rev-parse release-gp-2026-12-01)"

# 3. 安装
sudo APP_DIR=/opt/danteng SERVICE_NAME=danteng PORT=6657 \
  bash deploy/install.sh

# 4. 只做布尔检查，不输出值
sudo test -f "$ENV"
sudo grep -q '^GL_DATA_DIR=' "$ENV"
sudo grep -q '^GL_ADMIN_TOKEN=' "$ENV"
sudo systemctl is-active danteng
```

## 上线验证

1. `GET /health` 正常；
2. 新建快捷预设只有 8×8、12×12、18×18，默认 12×12；
3. 自定义 10×12 可正常开局、保存、复盘；
4. 8×8 与 18×18 房间可同时创建、行动与结算；
5. 非法尺寸 7/19、非整数、数组长度不符、越界动作被拒；
6. 旧 10×12 棋谱导入、复盘正常；
7. 宗师+ 入口存在，3 秒预算，测试版标识；
8. GL4 上传、重放、去重、删除与按尺寸导出正常；
9. 断网时本地保存与复盘不受影响。

## 回退

```bash
set -euo pipefail
cd /opt/danteng-src
git fetch origin
git checkout pre-gp-close-2026-12-01
test "$(git rev-parse HEAD)" = "$(git rev-parse pre-gp-close-2026-12-01)"
sudo APP_DIR=/opt/danteng SERVICE_NAME=danteng PORT=6657 \
  bash deploy/install.sh
sudo systemctl restart danteng
```

回退前单独备份新尺寸数据与环境文件，保留新数据；旧程序不重写新尺寸记录。

## 安全

- 管理令牌只从 `Authorization: Bearer` 读取，不进前端、Git、日志；
- 不输出 `/etc/danteng.env` 内容；
- 生产开启 HTTPS，限制后端直连；
- 不把用户棋谱或令牌提交 Git。

## 研究资产

GL-AI-V2R 529 条记录与协议缺陷证据保留在本地研究目录；研究分支 `gl-ai-v2`，不并入生产。
