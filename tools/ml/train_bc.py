"""ML 试点：用历史 A1 28s 对局做 policy/value 行为克隆。

这不是最终模型，只验证两件事：
1. 小网络能否从 A1 动作中学到可用先验；
2. 按 gameId 划分后，policy top-k 与 value 是否比随机基线好。

运行：
  /tmp/dantengqi-ml-venv/bin/python tools/ml/train_bc.py --epochs 20
"""

from __future__ import annotations

import argparse
import json
import math
import random
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "_extract/ml/legacy-a1-bc.jsonl"
OUT = ROOT / "_extract/ml"
ROWS, COLS, CHANNELS = 12, 10, 10
N_ACTIONS = 232


class SmallNet(nn.Module):
    def __init__(self):
        super().__init__()
        self.trunk = nn.Sequential(
            nn.Conv2d(CHANNELS, 32, 3, padding=1), nn.BatchNorm2d(32), nn.ReLU(),
            nn.Conv2d(32, 64, 3, padding=1), nn.BatchNorm2d(64), nn.ReLU(),
            nn.Conv2d(64, 64, 3, padding=1), nn.BatchNorm2d(64), nn.ReLU(),
            nn.Conv2d(64, 64, 3, padding=1), nn.BatchNorm2d(64), nn.ReLU(),
        )
        flat = 64 * ROWS * COLS + 4
        self.policy = nn.Sequential(
            nn.Linear(flat, 512), nn.ReLU(), nn.Dropout(0.1), nn.Linear(512, N_ACTIONS),
        )
        self.value = nn.Sequential(
            nn.Linear(flat, 256), nn.ReLU(), nn.Linear(256, 1),
        )

    def forward(self, board, scalars):
        x = self.trunk(board)
        h = torch.cat([x.flatten(1), scalars], dim=1)
        return self.policy(h), torch.tanh(self.value(h)).squeeze(1)


def load_rows(paths):
    rows = []
    for path in paths:
        p = Path(path)
        if not p.is_absolute():
            p = ROOT / p
        if not p.exists():
            raise FileNotFoundError(p)
        with p.open(encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    rows.append(json.loads(line))
    return rows


def split_by_game(rows, seed=42):
    games = sorted({r["gameId"] for r in rows})
    rng = random.Random(seed)
    rng.shuffle(games)
    n = len(games)
    n_train = max(1, int(n * 0.7))
    n_val = max(1, int(n * 0.15))
    train_g = set(games[:n_train])
    val_g = set(games[n_train:n_train + n_val])
    test_g = set(games[n_train + n_val:])
    def pick(gs):
        return [r for r in rows if r["gameId"] in gs]
    return pick(train_g), pick(val_g), pick(test_g), {"train": sorted(train_g), "val": sorted(val_g), "test": sorted(test_g)}


def tensors(rows, device, legacy_weight=1.0, selfplay_weight=1.0, wall_weight=1.0, expert_weight=1.0):
    board = torch.tensor([r["board"] for r in rows], dtype=torch.float32, device=device).view(-1, CHANNELS, ROWS, COLS)
    scalars = torch.tensor([r["scalars"] for r in rows], dtype=torch.float32, device=device)
    action = torch.tensor([r["action"] for r in rows], dtype=torch.long, device=device)
    legal = torch.tensor([r["legal"] for r in rows], dtype=torch.bool, device=device)
    value = torch.tensor([r["value"] for r in rows], dtype=torch.float32, device=device)
    base_w = torch.tensor([
        expert_weight if str(r.get("source", "")).startswith("expert")
        else selfplay_weight if str(r.get("source", "")).startswith("selfplay")
        else legacy_weight
        for r in rows
    ], dtype=torch.float32, device=device)
    is_wall = action >= 4
    weight = base_w * torch.where(is_wall, torch.full_like(base_w, wall_weight), torch.ones_like(base_w))
    return board, scalars, action, legal, value, weight


@torch.no_grad()
def evaluate(model, rows, device):
    model.eval()
    board, scalars, action, legal, value, _weight = tensors(rows, device)
    logits, pred_v = model(board, scalars)
    masked = logits.masked_fill(~legal, -1e9)
    top1 = (masked.argmax(1) == action).float().mean().item()
    top5 = (masked.topk(5, dim=1).indices == action[:, None]).any(1).float().mean().item()
    v_acc = ((pred_v > 0) == (value > 0)).float().mean().item()
    v_mae = (pred_v - value).abs().mean().item()
    # 按标签类型拆分，便于看 move / wall 是否偏科
    by_type = {}
    for name, pred in (("move", 0), ("wall", 1)):
        idx = [i for i, r in enumerate(rows) if (r["action"] < 4) == (name == "move")]
        if idx:
            ii = torch.tensor(idx, device=device)
            by_type[name] = {
                "n": len(idx),
                "top1": (masked[ii].argmax(1) == action[ii]).float().mean().item(),
                "top5": (masked[ii].topk(5, dim=1).indices == action[ii, None]).any(1).float().mean().item(),
            }
    return {
        "n": len(rows),
        "top1": top1,
        "top5": top5,
        "value_acc": v_acc,
        "value_mae": v_mae,
        "by_type": by_type,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", nargs="*", default=[str(DATA)])
    ap.add_argument("--epochs", type=int, default=20)
    ap.add_argument("--batch-size", type=int, default=128)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--value-weight", type=float, default=0.5)
    ap.add_argument("--legacy-weight", type=float, default=1.0)
    ap.add_argument("--selfplay-weight", type=float, default=1.0)
    ap.add_argument("--wall-weight", type=float, default=1.0)
    ap.add_argument("--expert-weight", type=float, default=1.0)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--init", type=str, default=None)
    args = ap.parse_args()

    torch.manual_seed(args.seed)
    random.seed(args.seed)
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    rows = load_rows(args.data)
    train_rows, val_rows, test_rows, split = split_by_game(rows, args.seed)
    print(f"device={device} samples={len(rows)} train={len(train_rows)} val={len(val_rows)} test={len(test_rows)}", flush=True)

    model = SmallNet().to(device)
    if args.init:
        ckpt = torch.load(args.init, map_location=device)
        model.load_state_dict(ckpt["model"] if "model" in ckpt else ckpt)
        print(f"initialized from {args.init}", flush=True)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    train_board, train_scalars, train_action, train_legal, train_value, train_weight = tensors(
        train_rows, device, args.legacy_weight, args.selfplay_weight, args.wall_weight, args.expert_weight
    )
    n = len(train_rows)
    steps = math.ceil(n / args.batch_size)
    best = None
    history = []

    for epoch in range(1, args.epochs + 1):
        model.train()
        perm = torch.randperm(n, device=device)
        total_loss = total_pol = total_val = 0.0
        for i in range(steps):
            idx = perm[i * args.batch_size:(i + 1) * args.batch_size]
            logits, pred_v = model(train_board[idx], train_scalars[idx])
            masked = logits.masked_fill(~train_legal[idx], -1e9)
            w = train_weight[idx]
            pol_loss_vec = F.cross_entropy(masked, train_action[idx], reduction="none")
            val_loss_vec = F.mse_loss(pred_v, train_value[idx], reduction="none")
            pol_loss = (pol_loss_vec * w).sum() / w.sum()
            val_loss = (val_loss_vec * w).sum() / w.sum()
            loss = pol_loss + args.value_weight * val_loss
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            opt.step()
            total_loss += loss.item()
            total_pol += pol_loss.item()
            total_val += val_loss.item()
        val = evaluate(model, val_rows, device)
        rec = {
            "epoch": epoch,
            "train_loss": total_loss / steps,
            "train_policy": total_pol / steps,
            "train_value": total_val / steps,
            "val": val,
        }
        history.append(rec)
        score = val["top1"] + val["top5"]
        print(f"epoch {epoch:02d} train={rec['train_loss']:.4f} val_top1={val['top1']:.3f} val_top5={val['top5']:.3f} v_acc={val['value_acc']:.3f} v_mae={val['value_mae']:.3f}", flush=True)
        if best is None or score > best[0]:
            best = (score, epoch, val)
            torch.save({"model": model.state_dict(), "epoch": epoch, "val": val, "args": vars(args)}, OUT / "bc-small.pt")

    test = evaluate(model, test_rows, device)
    metrics = {
        "version": "ml-bc-pilot-v2",
        "data": [str(Path(p)) for p in args.data],
        "legacy_weight": args.legacy_weight,
        "selfplay_weight": args.selfplay_weight,
        "wall_weight": args.wall_weight,
        "expert_weight": args.expert_weight,
        "samples": len(rows),
        "split": {k: len(v) for k, v in split.items()},
        "split_games": split,
        "best": {"epoch": best[1], **best[2]},
        "test": test,
        "history": history,
    }
    (OUT / "bc_metrics.json").write_text(json.dumps(metrics, indent=1), encoding="utf-8")
    print("test", json.dumps(test, indent=1), flush=True)
    print(f"checkpoint: {OUT / 'bc-small.pt'}", flush=True)


if __name__ == "__main__":
    main()
