"""把 PyTorch checkpoint（tools/ml/train_bc.py 的 SmallNet）导出成 JS 推理可直接加载的权重。

产物默认放在 _extract/ml/（.gitignore 已忽略），不要提交：
  _extract/ml/bc-small.f32.json    float32 + base64（对拍基准，~31 MiB）
  _extract/ml/bc-small.f32.bin-manifest.json/.bin
                                   可选：--format bin，裸 float32 小端（~23 MiB）+ 小 manifest
  _extract/ml/bc-small.int8.json   可选：--quantize int8（~7.8 MiB，体积优先）

对拍 fixture（小文件，含随机输入与 PyTorch 参考输出）：
  _extract/ml/neural-fixture.json

用法：
  # 1) 导出 float32 JSON（默认，供 test/ai-neural.test.js 对拍）
  /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py

  # 2) （可选）同时生成对拍 fixture
  /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py \
      --fixture _extract/ml/neural-fixture.json --fixture-cases 6

  # 3) 体积优先：int8 量化（每个 tensor 对称 scale；对拍容差见脚本输出）
  /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py --quantize int8

  # 4) 浏览器/大文件更友好的裸二进制 + manifest
  /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py --format bin

  # 5) 指定 checkpoint / 输出路径
  /tmp/dantengqi-ml-venv/bin/python tools/ml/export-weights.py \
      --checkpoint _extract/ml/bc-small.pt --out _extract/ml/bc-small.f32.json

导出格式（dantengqi-neural-v1）说明：
  - 数值统一小端；conv 权重布局 [oc][ic][kh][kw]，Linear 权重布局 [out][in]，行主序；
  - BatchNorm 导出 gamma/beta/running_mean/running_var，推理时用 running stats（Dropout 关闭）；
  - storage=inline 时每个 tensor 是 base64 字节串；storage=bin 时是 .bin 的 offset/bytes；
  - dtype=int8 时每个 tensor 额外带一个 per-tensor 对称 scale，加载端反量化 q*scale。

注意：本脚本只读 checkpoint，不修改 tools/ml/train_bc.py；SmallNet 直接 import 以保证结构一致。
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import sys
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parents[2]
ML_DIR = ROOT / "_extract/ml"
DEFAULT_CKPT = ML_DIR / "bc-small.pt"

ROWS, COLS, CHANNELS = 12, 10, 10
N_ACTIONS = 232
TRUNK = (32, 64, 64, 64)
FLAT = TRUNK[-1] * ROWS * COLS + 4  # 7684
BN_EPS = 1e-5
DROP_RATE = 0.1
FORMAT = "dantengqi-neural-v1"
FIXTURE_FORMAT = "dantengqi-neural-fixture-v1"

# 规范名 -> (checkpoint state_dict key, shape)。导出端与 JS 端都以规范名为准。
PARAM_MAP = []
for i, base in enumerate(("trunk.0", "trunk.3", "trunk.6", "trunk.9")):
    bn = ("trunk.1", "trunk.4", "trunk.7", "trunk.10")[i]
    ic = CHANNELS if i == 0 else TRUNK[i - 1]
    oc = TRUNK[i]
    PARAM_MAP += [
        (f"conv{i}.w", f"{base}.weight", [oc, ic, 3, 3]),
        (f"conv{i}.b", f"{base}.bias", [oc]),
        (f"bn{i}.gamma", f"{bn}.weight", [oc]),
        (f"bn{i}.beta", f"{bn}.bias", [oc]),
        (f"bn{i}.mean", f"{bn}.running_mean", [oc]),
        (f"bn{i}.var", f"{bn}.running_var", [oc]),
    ]
PARAM_MAP += [
    ("policy1.w", "policy.0.weight", [512, FLAT]),
    ("policy1.b", "policy.0.bias", [512]),
    ("policy2.w", "policy.3.weight", [N_ACTIONS, 512]),
    ("policy2.b", "policy.3.bias", [N_ACTIONS]),
    ("value1.w", "value.0.weight", [256, FLAT]),
    ("value1.b", "value.0.bias", [256]),
    ("value2.w", "value.2.weight", [1, 256]),
    ("value2.b", "value.2.bias", [1]),
]
ORIG_TO_CANON = {orig: canon for canon, orig, _ in PARAM_MAP}
CANON_SHAPE = {canon: shape for canon, _, shape in PARAM_MAP}


def import_smallnet():
    """从 train_bc.py import SmallNet，避免架构定义在两处漂移。"""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        from train_bc import SmallNet  # noqa: PLC0415  (延迟 import，便于 --help)
    except Exception as exc:  # pragma: no cover - 环境问题
        raise SystemExit(
            "无法 import tools/ml/train_bc.py 的 SmallNet（需要 same venv 内 torch）: %r" % (exc,)
        ) from exc
    return SmallNet


def tensor_to_bytes(t: torch.Tensor) -> bytes:
    """float32/int8 tensor -> 小端裸字节（不依赖 numpy，分块避免超长 list）。"""
    flat = t.detach().cpu().contiguous().flatten()
    if flat.numel() == 0:
        return b""
    u8 = flat.view(torch.uint8)  # bit-preserving，一维连续张量可用
    chunk = 1 << 20
    parts = [bytes(u8[i:i + chunk].tolist()) for i in range(0, u8.numel(), chunk)]
    return b"".join(parts)


def quantize_int8(t: torch.Tensor) -> tuple[torch.Tensor, float]:
    """per-tensor 对称量化；返回 int8 tensor 与 scale（反量化 q*scale）。"""
    flat = t.detach().cpu().contiguous().flatten()
    if flat.numel() == 0:
        return flat.to(torch.int8), 1.0
    amax = float(flat.abs().max().item())
    scale = amax / 127.0 if amax > 0 else 1.0
    if not math.isfinite(scale) or scale <= 0:
        scale = 1.0
    q = torch.round(flat / scale).clamp(-127, 127).to(torch.int8)
    return q, scale


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def human_size(n: int) -> str:
    units = ("B", "KiB", "MiB", "GiB")
    v = float(n)
    for u in units:
        if v < 1024 or u == units[-1]:
            return f"{v:.2f} {u}" if u != "B" else f"{int(v)} B"
        v /= 1024
    return f"{n} B"


def load_checkpoint(path: Path):
    try:
        ckpt = torch.load(path, map_location="cpu", weights_only=False)
    except TypeError:  # 旧版 torch 没有 weights_only
        ckpt = torch.load(path, map_location="cpu")
    if isinstance(ckpt, dict) and "model" in ckpt:
        sd = ckpt["model"]
        meta = {k: ckpt[k] for k in ("epoch", "val", "args") if k in ckpt}
    else:
        sd = ckpt
        meta = {}
    if not isinstance(sd, dict):
        raise SystemExit(f"checkpoint 不是 state_dict: {path}")
    missing = [orig for _, orig, _ in PARAM_MAP if orig not in sd]
    if missing:
        raise SystemExit("checkpoint 缺参数: " + ", ".join(missing))
    for canon, orig, shape in PARAM_MAP:
        got = list(sd[orig].shape)
        if got != shape:
            raise SystemExit(f"参数形状不符 {canon} ({orig}): 期望 {shape}, 实际 {got}")
    return sd, meta


def build_arch() -> dict:
    return {
        "kind": "SmallNet",
        "rows": ROWS,
        "cols": COLS,
        "channels": CHANNELS,
        "trunk": list(TRUNK),
        "policyHidden": 512,
        "valueHidden": 256,
        "actions": N_ACTIONS,
        "flat": FLAT,
        "kernel": 3,
        "padding": 1,
        "bnEps": BN_EPS,
        "dropout": DROP_RATE,
        "dropoutInference": 0,
        "valueActivation": "tanh",
    }


def build_source(path: Path, meta: dict) -> dict:
    src = {
        "checkpoint": str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path),
        "checkpointSha256": sha256_file(path),
    }
    if "epoch" in meta:
        src["epoch"] = meta["epoch"]
    if "val" in meta:
        val = meta["val"]
        src["val"] = {k: val[k] for k in ("n", "top1", "top5", "value_acc", "value_mae") if k in val}
    if "args" in meta:
        args = meta["args"]
        src["trainArgs"] = {k: args[k] for k in ("epochs", "batch_size", "lr", "value_weight", "seed") if k in args}
    return src


def forward_torch(model, board: torch.Tensor, scalars: torch.Tensor):
    model.eval()
    with torch.no_grad():
        logits, value = model(board, scalars)
    return logits, value


def gen_inputs(n: int, seed: int):
    """固定随机输入：只用于数值对拍，不要求是真实棋局。"""
    g = torch.Generator().manual_seed(seed)
    board = torch.rand((n, CHANNELS, ROWS, COLS), generator=g)
    scalars = torch.rand((n, 4), generator=g)
    return board, scalars


def export_weights(sd, meta: dict, out: Path, fmt: str, quantize: str, ckpt_path: Path):
    """写权重文件，返回 (manifest, manifest_path, data_path, int8_info, params, raw_bytes, data_bytes)。"""
    out.parent.mkdir(parents=True, exist_ok=True)
    dtype = "float32" if quantize == "float32" else "int8"
    raw_total = 0
    manifest_tensors = {}
    int8_info = {}  # canon -> (q tensor, scale)
    blobs = []  # [(canon, bytes)] 供 bin 顺序写

    for canon, orig, _shape in PARAM_MAP:
        t = sd[orig].detach().cpu().contiguous()
        if quantize == "int8":
            q, scale = quantize_int8(t)
            data = tensor_to_bytes(q)
            int8_info[canon] = (q, scale)
            raw_total += len(data)
            blobs.append((canon, data))
            manifest_tensors[canon] = {"shape": list(t.shape), "bytes": len(data), "scale": scale}
        else:
            data = tensor_to_bytes(t.to(torch.float32))
            raw_total += len(data)
            blobs.append((canon, data))
            manifest_tensors[canon] = {"shape": list(t.shape), "bytes": len(data)}

    if fmt == "bin":
        if out.suffix == ".json":
            manifest_path, data_path = out, out.with_suffix(".bin")
        elif out.suffix == ".bin":
            manifest_path, data_path = out.with_suffix(".json"), out
        else:
            manifest_path, data_path = out, out.with_name(out.name + ".bin")
        offset = 0
        with data_path.open("wb") as f:
            for canon, data in blobs:
                pad = (-offset) % 4
                if pad:
                    f.write(b"\x00" * pad)
                    offset += pad
                f.write(data)
                manifest_tensors[canon]["offset"] = offset
                manifest_tensors[canon]["bytes"] = len(data)
                offset += len(data)
        data_bytes = data_path.stat().st_size
    elif fmt == "json":
        data_path = None
        manifest_path = out
        data_bytes = raw_total
        for canon, data in blobs:
            manifest_tensors[canon] = {
                "shape": manifest_tensors[canon]["shape"],
                "data": base64.b64encode(data).decode("ascii"),
            }
            if quantize == "int8":
                manifest_tensors[canon]["scale"] = int8_info[canon][1]
    else:  # pragma: no cover - argparse 已限制
        raise SystemExit(f"unknown format: {fmt}")

    params = sum(math.prod(shape) for shape in CANON_SHAPE.values())
    manifest = {
        "format": FORMAT,
        "arch": build_arch(),
        "dtype": dtype,
        "storage": "bin" if fmt == "bin" else "inline",
        "layout": "little-endian; conv w [oc][ic][kh][kw]; fc w [out][in]; row-major",
        "tensors": manifest_tensors,
        "source": build_source(ckpt_path, meta),
        "params": params,
        "rawBytes": raw_total,
    }
    if fmt == "bin":
        manifest["dataFile"] = data_path.name
    manifest_path.write_text(json.dumps(manifest, separators=(",", ":")), encoding="utf-8")
    return manifest, manifest_path, data_path, int8_info, params, raw_total, data_bytes


def dequant_state_dict(int8_info):
    """按导出语义构造反量化后的 state_dict（供 int8 对拍/误差评估）。"""
    deq = {}
    for canon, (q, scale) in int8_info.items():
        orig = next(o for c, o, _ in PARAM_MAP if c == canon)
        deq[orig] = (q.to(torch.float32) * scale).reshape(CANON_SHAPE[canon])
    return deq


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--checkpoint", default=str(DEFAULT_CKPT), help="PyTorch checkpoint（默认 _extract/ml/bc-small.pt）")
    ap.add_argument("--out", default=None, help="manifest/JSON 输出路径；默认 _extract/ml/bc-small.<f32|int8>.json（bin 格式为 .bin-manifest.json）")
    ap.add_argument("--format", choices=("json", "bin"), default="json", help="inline JSON（默认）或裸二进制+manifest")
    ap.add_argument("--quantize", choices=("float32", "int8"), default="float32", help="float32 先保证对拍；int8 体积优先")
    ap.add_argument("--fixture", default=None, help="同时生成对拍 fixture JSON，如 _extract/ml/neural-fixture.json")
    ap.add_argument("--fixture-cases", type=int, default=6, help="fixture 随机样例数（默认 6）")
    ap.add_argument("--fixture-seed", type=int, default=20261201, help="fixture 随机种子（默认 20261201）")
    args = ap.parse_args()

    ckpt_path = Path(args.checkpoint)
    if not ckpt_path.exists():
        raise SystemExit(f"checkpoint 不存在: {ckpt_path}（先跑 tools/ml/train_bc.py）")
    if args.out is None:
        tag = "f32" if args.quantize == "float32" else "int8"
        out = ML_DIR / (f"bc-small.{tag}.json" if args.format == "json" else f"bc-small.{tag}.bin-manifest.json")
    else:
        out = Path(args.out)
    if not out.is_absolute():
        out = (Path.cwd() / out).resolve()
    else:
        out = out.resolve()

    SmallNet = import_smallnet()
    sd, meta = load_checkpoint(ckpt_path)
    model = SmallNet()
    model.load_state_dict(sd)
    model.eval()

    need_cases = args.fixture is not None or args.quantize == "int8"
    board = scalars = None
    ref_logits = ref_value = None
    if need_cases:
        n = max(1, args.fixture_cases if args.fixture else 4)
        board, scalars = gen_inputs(n, args.fixture_seed)
        ref_logits, ref_value = forward_torch(model, board, scalars)

    manifest, manifest_path, data_path, int8_info, params, raw_total, _data_bytes = export_weights(
        sd, meta, out, args.format, args.quantize, ckpt_path
    )
    manifest_sha = sha256_file(manifest_path)

    print(f"checkpoint: {ckpt_path}")
    print(f"输出 manifest: {manifest_path}  ({human_size(manifest_path.stat().st_size)})")
    if data_path is not None:
        print(f"输出权重数据: {data_path}  ({human_size(data_path.stat().st_size)})")
    print(f"参数 {params:,}；{manifest['dtype']} 裸权重 {human_size(raw_total)}；storage={manifest['storage']}")
    print(f"manifest sha256: {manifest_sha}")

    quant_error = None
    if args.quantize == "int8":
        # 量化误差：fp32 参考 vs 反量化模型（同一批随机输入，与 fixture 无关）
        deq_sd = dequant_state_dict(int8_info)
        model_deq = SmallNet()
        model_deq.load_state_dict(deq_sd)
        q_logits, q_value = forward_torch(model_deq, board, scalars)
        dlogit = (q_logits - ref_logits).abs().max().item()
        dvalue = (q_value - ref_value).abs().max().item()
        quant_error = {"maxLogitAbsDiff": dlogit, "maxValueAbsDiff": dvalue}
        print(f"int8 量化误差（{board.shape[0]} 组随机输入）: max|Δlogit|={dlogit:.6g}  max|Δvalue|={dvalue:.6g}")

    if args.fixture:
        fixture_path = Path(args.fixture)
        if not fixture_path.is_absolute():
            fixture_path = (Path.cwd() / fixture_path).resolve()
        fixture_path.parent.mkdir(parents=True, exist_ok=True)
        # 参考输出应以「JS 实际加载的权重」为准：
        #   float32 -> 原始 checkpoint；int8 -> 反量化后的模型（q*scale），两边都是精确运算。
        if args.quantize == "int8":
            ref_sd = dequant_state_dict(int8_info)
            model_ref = SmallNet()
            model_ref.load_state_dict(ref_sd)
            ref_logits2, ref_value2 = forward_torch(model_ref, board, scalars)
        else:
            ref_logits2, ref_value2 = ref_logits, ref_value
        try:
            rel_weights = manifest_path.relative_to(ROOT).as_posix()
        except ValueError:
            rel_weights = str(manifest_path)
        cases = []
        for i in range(board.shape[0]):
            cases.append({
                "board": [float(x) for x in board[i].flatten().tolist()],
                "scalars": [float(x) for x in scalars[i].tolist()],
                "logits": [float(x) for x in ref_logits2[i].tolist()],
                "value": float(ref_value2[i]),
            })
        fixture = {
            "format": FIXTURE_FORMAT,
            "note": "随机输入 + PyTorch eval 参考输出；供 test/ai-neural.test.js 对拍 JS 前向。",
            "weightsPath": rel_weights,
            "weightsSha256": manifest_sha,
            "dtype": manifest["dtype"],
            "storage": manifest["storage"],
            "arch": manifest["arch"],
            "seed": args.fixture_seed,
            "cases": cases,
        }
        if data_path is not None:
            # bin 格式：fixture 记录数据文件与校验和，防止 manifest 与 .bin 不配套。
            fixture["dataFile"] = data_path.name
            fixture["dataFileSha256"] = sha256_file(data_path)
        if quant_error:
            fixture["quantError"] = quant_error
        fixture_path.write_text(json.dumps(fixture, separators=(",", ":")), encoding="utf-8")
        print(f"对拍 fixture: {fixture_path}  ({human_size(fixture_path.stat().st_size)}, {len(cases)} cases)")
        if data_path is not None:
            print(f"注意：storage=bin 时测试需要读取 {data_path.name}（fixture 只记录 manifest 路径）。")

    print()
    print("next:")
    if args.format == "json":
        print("  node --test test/ai-neural.test.js")
    else:
        print("  node --test test/ai-neural.test.js   # fixture 通过 manifest 的 dataFile 读取 .bin")


if __name__ == "__main__":
    main()
