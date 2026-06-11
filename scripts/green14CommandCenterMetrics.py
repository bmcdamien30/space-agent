#!/usr/bin/env python3

import os, re, json, glob
from datetime import datetime, timezone, timedelta
from collections import defaultdict, Counter

STATUS_PATH = "data/lanes/phase3_beta_activation_status.json"
SCOUT_DIR = "data/scout"
REPORT_DIR = "data/reports"
QUEUE_DIR = "data/queues"

os.makedirs(REPORT_DIR, exist_ok=True)

status = json.load(open(STATUS_PATH))
lanes = status["by_lane"]

today_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d")
today_compact = datetime.now(timezone.utc).strftime("%Y%m%d")
now = datetime.now(timezone.utc)
plus_24 = now + timedelta(hours=24)
plus_72 = now + timedelta(hours=72)

PATTERNS = {
    "ipad_air_5th_gen_64gb_wifi": [r"lane13-ipad-air-5th-64gb-wifi", r"ipad_air_5th"],
    "iphone_14_pro_128_unlocked": [r"lane4-iphone14pro", r"iphone14pro", r"iphone_14_pro"],
    "iphone_15_pro_128_unlocked": [r"lane3-iphone15pro", r"iphone15pro", r"iphone_15_pro"],
    "macbook_air_m1_8_256": [r"lane5-macbookairm1", r"macbookairm1", r"macbook_air_m1"],
    "macbook_air_m2_8_256": [r"lane6-macbookairm2", r"macbookairm2", r"macbook_air_m2"],
    "meta_quest_3": [r"lane7-metaquest3(?!s)", r"metaquest3(?!s)", r"meta_quest_3(?!s)"],
    "meta_quest_3s": [r"lane8-metaquest3s", r"metaquest3s", r"meta_quest_3s"],
    "ps5_disc": [r"^ps5_disc_candidates"],
    "ps5_slim_disc_1tb": [r"ps5_slim_disc_1tb", r"ps5slimdisc", r"slim_disc_1tb"],
    "steam_deck_lcd_512gb": [r"lane10-steamdeck-lcd-512gb", r"steamdeck-lcd-512", r"steam_deck_lcd_512"],
    "steam_deck_oled_1tb": [r"lane12-steamdeck-oled-1tb", r"steamdeck-oled-1tb", r"steam_deck_oled_1tb"],
    "steam_deck_oled_512gb": [r"lane11-steamdeck-oled-512gb", r"steamdeck-oled-512", r"steam_deck_oled_512"],
    "switch_oled": [r"^switch_oled_candidates", r"switch-oled"],
    "xbox_series_x": [r"lane9-xboxseriesx", r"xboxseriesx", r"xbox_series_x"],
}

RISK_WORDS = [
    "parts", "repair", "for parts", "not working", "broken", "cracked",
    "icloud", "locked", "bad battery", "does not hold", "no power",
    "read description", "as is", "as-is", "defective"
]

def read_json(path):
    try:
        return json.load(open(path))
    except Exception:
        return None

def is_today_name(name):
    return today_iso in name or today_compact in name

def lane_match(name, lane):
    n = name.lower()
    return any(re.search(p, n) for p in PATTERNS[lane])

def extract_rows(obj):
    rows = []

    def visit(x):
        if not x:
            return
        if isinstance(x, list):
            if x and isinstance(x[0], dict):
                rows.extend(x)
            for v in x:
                visit(v)
            return
        if isinstance(x, dict):
            for v in x.values():
                visit(v)

    visit(obj)
    return rows

def title_of(row):
    for k in ["title", "item_title", "name", "listing_title"]:
        if isinstance(row, dict) and row.get(k):
            return str(row.get(k))
    return ""

def lane_of(row):
    if not isinstance(row, dict):
        return ""
    for k in ["lane", "lane_id", "laneKey", "lane_key", "category", "item_lane"]:
        if row.get(k):
            return str(row.get(k))
    return ""

def get_end_time(row):
    if not isinstance(row, dict):
        return None
    for k in ["end_time", "ends_at", "endTime", "auction_end_time", "itemEndDate", "item_end_date", "observed_end_time"]:
        raw = row.get(k)
        if not raw:
            continue
        try:
            d = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
            if not d.tzinfo:
                d = d.replace(tzinfo=timezone.utc)
            return d
        except Exception:
            pass
    return None

def latest_queue_file():
    files = glob.glob(f"{QUEUE_DIR}/clean_decision_queue_*.json")
    if not files:
        return None
    return max(files, key=os.path.getmtime)

def latest_file(files):
    if not files:
        return None
    return max(files, key=os.path.getmtime)

queue_path = latest_queue_file()
queue_rows = extract_rows(read_json(queue_path)) if queue_path else []

queue_by_lane = defaultdict(list)
for r in queue_rows:
    l = lane_of(r)
    if l:
        queue_by_lane[l].append(r)

metrics = []
state_counts = Counter()

print()
print("GARNETTWORK COMMAND CENTER LANE METRICS")
print("SOURCE:", STATUS_PATH)
print("GREEN_LANES:", status["green_lanes"])
print("TOTAL_CLEAN:", status["total_clean_candidates"])
print("QUEUE:", queue_path or "NONE")
print("TODAY_UTC:", today_iso)
print("-" * 150)

for lane, clean_count in sorted(lanes.items()):
    all_files = glob.glob(f"{SCOUT_DIR}/*")
    lane_files = [f for f in all_files if lane_match(os.path.basename(f), lane)]
    fresh_files = [f for f in lane_files if is_today_name(os.path.basename(f))]
    fresh_json = [f for f in fresh_files if f.endswith(".json")]
    latest_json = latest_file(fresh_json) or latest_file([f for f in lane_files if f.endswith(".json")])

    obj = read_json(latest_json) if latest_json else None
    rows = extract_rows(obj) if obj else []

    risk_hits = 0
    for r in rows:
        t = title_of(r).lower()
        if any(w in t for w in RISK_WORDS):
            risk_hits += 1

    qrows = queue_by_lane.get(lane, [])
    ending_24_72h = 0
    for r in qrows:
        end = get_end_time(r)
        if end and plus_24 <= end <= plus_72:
            ending_24_72h += 1

    last_scanned = None
    if latest_json:
        last_scanned = datetime.fromtimestamp(os.path.getmtime(latest_json), timezone.utc).isoformat()

    state = "ACTIVE_TODAY" if fresh_json else "STALE"
    state_counts[state] += 1

    row = {
        "lane": lane,
        "state": state,
        "clean_candidate_count": clean_count,
        "fresh_files_today": len(fresh_files),
        "fresh_json_today": len(fresh_json),
        "new_today_rows_from_latest_json": len(rows),
        "last_scanned": last_scanned,
        "latest_json": os.path.basename(latest_json) if latest_json else None,
        "watchable_ending_24_72h_from_queue": ending_24_72h,
        "tracked_listings": None,
        "outcomes": None,
        "risk_hits_heuristic_latest_json": risk_hits,
        "note": "tracked_listings/outcomes require DB read wiring; this report is file-only and read-only"
    }

    metrics.append(row)

    print(
        f"{state:<14} {lane:<38} "
        f"clean={clean_count:<4} "
        f"fresh_json={len(fresh_json):<2} "
        f"new_rows={len(rows):<4} "
        f"ending_24_72h={ending_24_72h:<3} "
        f"risk_hits={risk_hits:<3} "
        f"latest={row['latest_json'] or 'NONE'}"
    )

stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%SZ")
out = f"{REPORT_DIR}/green14_command_center_metrics_{stamp}.json"

json.dump({
    "generated_at": datetime.now(timezone.utc).isoformat(),
    "source": STATUS_PATH,
    "green_lanes": status["green_lanes"],
    "total_clean_candidates": status["total_clean_candidates"],
    "queue": queue_path,
    "state_counts": dict(state_counts),
    "metrics": metrics,
}, open(out, "w"), indent=2)

print("-" * 150)
print("STATE_COUNTS:", dict(state_counts))
print("REPORT:", out)
print()
