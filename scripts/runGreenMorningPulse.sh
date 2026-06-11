#!/usr/bin/env bash
set -euo pipefail
echo "=============================================="
echo "GARNETTWORK GREEN MORNING PULSE"
echo "=============================================="
date -u
echo "[1/5] Refreshing stale GREEN lanes"
python3 scripts/green14RefreshStale.py --run
echo "[2/5] Rebuilding clean decision queue"
node scripts/buildCleanDecisionQueue.js
echo "[3/5] Checking exact GREEN freshness"
python3 scripts/green14ExactFreshness.py
echo "[4/5] Building Command Center metrics"
python3 scripts/green14CommandCenterMetrics.py
echo "[5/5] Running final queue audit gate"
python3 scripts/green14QueueFinalAudit.py
echo "GREEN_MORNING_PULSE_FINAL=PASS"
