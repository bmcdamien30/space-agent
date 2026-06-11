#!/usr/bin/env python3

import json, glob, os, re
from collections import defaultdict, Counter

status = json.load(open("data/lanes/phase3_beta_activation_status.json"))
status_lanes = set(status["by_lane"].keys())

latest_queue = sorted(
    glob.glob("data/queues/clean_decision_queue_*.json"),
    key=os.path.getmtime
)[-1]

rows = json.load(open(latest_queue))

bad_patterns = [
    r"\bfor parts\b",
    r"\bparts only\b",
    r"\brepair\b",
    r"\bbroken\b",
    r"\bnot working\b",
    r"\bas[- ]is\b",
    r"\bno power\b",
    r"\bbanned\b",
    r"\bempty box\b",
    r"\bbox only\b",
    r"\bread description\b",
    r"\bconsole only\b",
    r"\btablet only\b",
    r"\bmissing panel\b",
    r"\bno controller\b",
    r"\bno cables\b",
    r"\buntested\b",
    r"\bdefective\b",
    r"\bfaulty\b",
    r"\bicloud locked\b",
    r"\bactivation locked\b",
    r"\bcarrier locked\b",
    r"\bnetwork locked\b",
    r"\bpasscode locked\b",
    r"\bmdm locked\b",
    r"\blocked to\b",
    r"\bblacklisted\b",
]

by_lane = Counter()
dupes = defaultdict(list)
missing_required = []
risk_hits = []

for r in rows:
    lane = r.get("lane")
    by_lane[lane] += 1

    key = r.get("item_id") or r.get("listing_url")
    if key:
        dupes[key].append(r)

    required = ["lane", "item_id", "listing_url", "title", "total_price"]
    missing = [k for k in required if not r.get(k)]
    if missing:
        missing_required.append((lane, missing, r.get("title")))

    text = " ".join(str(r.get(k) or "") for k in ["title", "condition"]).lower()
    hits = [p for p in bad_patterns if re.search(p, text)]
    if hits:
        risk_hits.append((lane, hits, r.get("title")))

dup_groups = {k: v for k, v in dupes.items() if len(v) > 1}
missing_lanes = status_lanes - set(by_lane.keys())

print("GREEN14 FINAL QUEUE AUDIT")
print("LATEST_QUEUE:", latest_queue)
print("ROWS:", len(rows))
print("LANES:", len(by_lane))
print("MISSING_LANES:", sorted(missing_lanes) or "NONE")
print("DUPLICATE_GROUPS:", len(dup_groups))
print("DUPLICATE_ROWS_EXTRA:", sum(len(v) - 1 for v in dup_groups.values()))
print("MISSING_REQUIRED_ROWS:", len(missing_required))
print("REFINED_RISK_HIT_ROWS:", len(risk_hits))

ok = (
    len(by_lane) == len(status_lanes)
    and not missing_lanes
    and len(dup_groups) == 0
    and len(missing_required) == 0
    and len(risk_hits) == 0
)

print("GREEN14_QUEUE_FINAL_AUDIT=", "PASS" if ok else "FAIL")

if not ok:
    raise SystemExit(1)
