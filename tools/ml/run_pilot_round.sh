#!/usr/bin/env bash
# ML 试点一轮：合并 self-play -> 训练 -> 导出权重 -> 小样本平衡评测。
# 用法：
#   bash tools/ml/run_pilot_round.sh
# 可用环境变量：
#   ML_PY=/tmp/dantengqi-ml-venv/bin/python
#   SELFPLAY_DIR=_extract/ml/selfplay-300ms
#   EPOCHS=20
set -euo pipefail
cd "$(dirname "$0")/../.."

ML_PY="${ML_PY:-/tmp/dantengqi-ml-venv/bin/python}"
SELFPLAY_DIR="${SELFPLAY_DIR:-_extract/ml/selfplay-300ms}"
EPOCHS="${EPOCHS:-20}"
ALL="$SELFPLAY_DIR/all.jsonl"
OUT="_extract/ml/pilot-round"
mkdir -p "$OUT"

echo "== 1/4 merge self-play =="
node tools/ml/merge-dataset.mjs --dir "$SELFPLAY_DIR" --out "$ALL"

echo "== 2/4 train policy/value =="
"$ML_PY" tools/ml/train_bc.py \
  --data _extract/ml/legacy-a1-bc.jsonl "$ALL" \
  --epochs "$EPOCHS" --batch-size 512 \
  --legacy-weight 2.0 --selfplay-weight 1.0 --wall-weight 4.0

echo "== 3/4 export weights =="
"$ML_PY" tools/ml/export-weights.py \
  --checkpoint _extract/ml/bc-small.pt \
  --out _extract/ml/bc-small.f32.json \
  --fixture _extract/ml/neural-fixture.json

echo "== 4/5 baseline eval =="
node tools/ml/eval-match.mjs \
  --budget proxy --openings 4 --opening-plies 4 \
  --candidate hell --opponent master \
  --candidate-ms 300 --opponent-ms 300 \
  --games-per-cell 1 --label pilot-hell-vs-master \
  --out "$OUT/eval-hell-master.jsonl"

echo "== 5/5 neural eval =="
node tools/ml/eval-match.mjs \
  --budget proxy --openings 4 --opening-plies 4 \
  --candidate neural:_extract/ml/bc-small.f32.json \
  --neural-module tools/ml/neural-search-agent.mjs \
  --opponent master \
  --candidate-ms 300 --opponent-ms 300 \
  --games-per-cell 1 --label pilot-neural-vs-master \
  --out "$OUT/eval-neural-master.jsonl"
