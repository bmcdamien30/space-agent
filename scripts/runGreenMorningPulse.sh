#!/usr/bin/env bash
set -euo pipefail
echo "=============================================="
echo "GARNETTWORK GREEN MORNING PULSE"
echo "=============================================="
date -u
echo "[1/4] Refreshing stale GREEN lanes"
python3 scripts/green14RefreshStale.py --run
echo "[2/4] Rebuilding clean decision queue"
node scripts/buildCleanDecisionQueue.js
echo "[3/4] Checking exact GREEN freshness"
python3 scripts/green14ExactFreshness.py
echo "[4/4] Building Command Center metrics"
python3 scripts/green14CommandCenterMetrics.py
echo "GREEN_MORNING_PULSE_WRAPPER=PASS"
