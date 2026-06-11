#!/usr/bin/env python3

import os, re, json, glob
from datetime import datetime, timezone
from collections import Counter

STATUS_PATH = "data/lanes/phase3_beta_activation_status.json"
SCOUT_DIR = "data/scout"
REPORT_DIR = "data/reports"

os.makedirs(REPORT_DIR, exist_ok=True)

status = json.load(open(STATUS_PATH))
lanes = status["by_lane"]

today_iso = datetime.now(timezone.utc).strftime("%Y-%m-%d")
today_compact = datetime.now(timezone.utc).strftime("%Y%m%d")

PATTERNS = {
    "ipad_air_5th_gen_64gb_wifi": [
        r"lane13-ipad-air-5th-64gb-wifi",
        r"ipad_air_5th",
    ],
    "iphone_14_pro_128_unlocked": [
        r"iphone14pro",
        r"iphone_14_pro",
        r"iphone-14-pro",
    ],
    "iphone_15_pro_128_unlocked": [
        r"iphone15pro",
        r"iphone_15_pro",
        r"iphone-15-pro",
        r"lane3-iphone15pro",
    ],
    "macbook_air_m1_8_256": [
        r"macbookairm1",
        r"macbook_air_m1",
        r"macbook-air-m1",
        r"lane5-macbookairm1",
    ],
    "macbook_air_m2_8_256": [
        r"macbookairm2",
        r"macbook_air_m2",
        r"macbook-air-m2",
        r"lane6-macbookairm2",
    ],
    "meta_quest_3": [
        r"lane7-metaquest3(?!s)",
        r"meta_quest_3(?!s)",
        r"metaquest3(?!s)",
    ],
    "meta_quest_3s": [
        r"lane8-metaquest3s",
        r"meta_quest_3s",
        r"metaquest3s",
    ],
    "ps5_disc": [
        r"^ps5_disc_candidates",
    ],
    "ps5_slim_disc_1tb": [
        r"ps5_slim_disc_1tb",
        r"ps5slimdisc",
        r"slim_disc_1tb",
    ],
    "steam_deck_lcd_512gb": [
        r"lane10-steamdeck-lcd-512gb",
        r"steamdeck-lcd-512",
        r"steam_deck_lcd_512",
    ],
    "steam_deck_oled_1tb": [
        r"lane12-steamdeck-oled-1tb",
        r"steamdeck-oled-1tb",
        r"steam_deck_oled_1tb",
    ],
    "steam_deck_oled_512gb": [
        r"lane11-steamdeck-oled-512gb",
        r"steamdeck-oled-512",
        r"steam_deck_oled_512",
    ],
    "switch_oled": [
        r"^switch_oled_candidates",
        r"switch-oled",
    ],
    "xbox_series_x": [
        r"lane9-xboxseriesx",
        r"xbox_series_x",
        r"xboxseriesx",
    ],
}

def is_today_file(name):
    return today_iso in name or today_compact in name

def lane_match(name, lane):
    n = name.lower()
    return any(re.search(p, n) for p in PATTERNS[lane])

files = glob.glob(f"{SCOUT_DIR}/*")
rows = []

print()
print("GARNETTWORK GREEN14 EXACT FRESHNESS")
print("SOURCE:", STATUS_PATH)
print("GREEN_LANES:", status["green_lanes"])
print("TOTAL_CLEAN:", status["total_clean_candidates"])
print("TODAY_UTC:", today_iso)
print("-" * 110)

for lane, clean in sorted(lanes.items()):
    matches = [f for f in files if lane_match(os.path.basename(f), lane)]
    fresh = [f for f in matches if is_today_file(os.path.basename(f))]
    latest = max(matches, key=os.path.getmtime) if matches else None

    state = "FRESH_TODAY" if fresh else "STALE_OR_MISSING"

    row = {
        "lane": lane,
        "clean_candidates": clean,
        "fresh_files_today": len(fresh),
        "fresh_json_today": len([f for f in fresh if f.endswith(".json")]),
        "fresh_csv_today": len([f for f in fresh if f.endswith(".csv")]),
        "fresh_files": [os.path.basename(f) for f in fresh],
        "latest_file": os.path.basename(latest) if latest else None,
        "state": state,
    }
    rows.append(row)

    print(f"{state:<18} {lane:<38} clean={clean:<4} fresh_files={len(fresh):<2} json={row['fresh_json_today']:<2} csv={row['fresh_csv_today']:<2}")
    for f in fresh[:4]:
        print(" " * 61 + os.path.basename(f))

counts = Counter(r["state"] for r in rows)

stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%SZ")
out = f"{REPORT_DIR}/green14_exact_freshness_{stamp}.json"

json.dump({
    "generated_at": datetime.now(timezone.utc).isoformat(),
    "green_lanes": status["green_lanes"],
    "total_clean_candidates": status["total_clean_candidates"],
    "state_counts": dict(counts),
    "rows": rows,
}, open(out, "w"), indent=2)

print("-" * 110)
print("STATE_COUNTS:", dict(counts))
print("REPORT:", out)
print()
