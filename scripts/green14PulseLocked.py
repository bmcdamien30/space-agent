#!/usr/bin/env python3

import os, json, glob
from datetime import datetime, timezone

STATUS_PATH = "data/lanes/phase3_beta_activation_status.json"
SCOUT_DIR = "data/scout"
SCRIPTS_DIR = "scripts"
REPORT_DIR = "data/reports"

os.makedirs(REPORT_DIR, exist_ok=True)

status = json.load(open(STATUS_PATH))
lanes = status["by_lane"]

today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
today_compact = datetime.now(timezone.utc).strftime("%Y%m%d")

# Strict filename hints to avoid ps5_disc / ps5_slim confusion
FILE_HINTS = {
    "iphone_14_pro_128_unlocked": ["iphone14pro", "iphone_14_pro", "lane", "14pro"],
    "iphone_15_pro_128_unlocked": ["iphone15pro", "iphone_15_pro", "lane3"],
    "macbook_air_m1_8_256": ["macbook_air_m1", "macbookairm1"],
    "macbook_air_m2_8_256": ["macbook_air_m2", "macbookairm2"],
    "meta_quest_3": ["meta_quest_3-", "meta_quest_3_", "metaquest3"],
    "meta_quest_3s": ["meta_quest_3s", "metaquest3s"],
    "ps5_disc": ["ps5_disc_candidates"],
    "ps5_slim_disc_1tb": ["ps5_slim_disc_1tb", "ps5slimdisc", "slim_disc"],
    "steam_deck_lcd_512gb": ["steamdeck-lcd-512", "steam_deck_lcd_512", "lane10-steamdeck-lcd"],
    "steam_deck_oled_1tb": ["steamdeck-oled-1tb", "steam_deck_oled_1tb"],
    "steam_deck_oled_512gb": ["steamdeck-oled-512", "steam_deck_oled_512"],
    "switch_oled": ["switch_oled_candidates", "switch-oled"],
    "xbox_series_x": ["xbox_series_x", "xboxseriesx"],
    "ipad_air_5th_gen_64gb_wifi": ["ipad-air-5th-64gb-wifi", "ipad_air_5th", "lane13-ipad-air"],
}

SCRIPT_HINTS = {
    "iphone_14_pro_128_unlocked": ["iphone14", "iphone_14"],
    "iphone_15_pro_128_unlocked": ["iphone15", "iphone_15"],
    "macbook_air_m1_8_256": ["macbookairm1", "macbook_air_m1"],
    "macbook_air_m2_8_256": ["macbookairm2", "macbook_air_m2"],
    "meta_quest_3": ["metaquest3.js", "meta_quest_3"],
    "meta_quest_3s": ["metaquest3s", "meta_quest_3s"],
    "ps5_disc": ["scoutps5disc", "ps5disc.js", "ps5_disc"],
    "ps5_slim_disc_1tb": ["ps5slim", "slimdisc"],
    "steam_deck_lcd_512gb": ["steamdecklcd512", "lcd512"],
    "steam_deck_oled_1tb": ["steamdeckoled1tb", "oled1tb"],
    "steam_deck_oled_512gb": ["steamdeckoled512", "oled512"],
    "switch_oled": ["switcholed", "switch_oled"],
    "xbox_series_x": ["xboxseriesx", "xbox_series_x"],
    "ipad_air_5th_gen_64gb_wifi": ["ipadair", "ipad_air"],
}

def lower_name(path):
    return os.path.basename(path).lower()

def compact(s):
    return "".join(c for c in s.lower() if c.isalnum())

def mtime_iso(path):
    return datetime.fromtimestamp(os.path.getmtime(path), timezone.utc).isoformat()

def file_matches_lane(path, lane):
    name = lower_name(path)
    c = compact(name)
    hints = FILE_HINTS.get(lane, [])
    return any(h.lower() in name or compact(h) in c for h in hints)

def script_score(path, lane):
    name = lower_name(path)
    c = compact(name)
    hints = SCRIPT_HINTS.get(lane, [])
    score = 0
    for h in hints:
        if h.lower() in name:
            score += 100
        if compact(h) in c:
            score += 80

    # penalty: do not let PS5 slim become PS5 base
    if lane == "ps5_disc" and "slim" in name:
        score -= 200

    # penalty: do not let 1TB and 512GB Steam Deck OLED collapse together
    if lane == "steam_deck_oled_512gb" and "1tb" in name:
        score -= 200
    if lane == "steam_deck_oled_1tb" and "512" in name:
        score -= 200

    return score

def best_script(lane):
    scripts = [
        p for p in glob.glob(f"{SCRIPTS_DIR}/**/*.js", recursive=True)
        if "scout" in lower_name(p) or "ebay" in lower_name(p)
    ]
    scored = [(script_score(p, lane), p) for p in scripts]
    scored = [(s, p) for s, p in scored if s > 0]
    scored.sort(reverse=True)
    return scored[0][1] if scored else None

scout_files = glob.glob(f"{SCOUT_DIR}/*")
rows = []

print()
print("GARNETTWORK GREEN14 LOCKED PULSE")
print("SOURCE:", STATUS_PATH)
print("GREEN_LANES:", status["green_lanes"])
print("TOTAL_CLEAN:", status["total_clean_candidates"])
print("TODAY_UTC:", today)
print("-" * 100)

for lane, clean in sorted(lanes.items()):
    matches = [f for f in scout_files if file_matches_lane(f, lane)]
    fresh = [
        f for f in matches
        if today in os.path.basename(f) or today_compact in os.path.basename(f)
    ]

    latest = max(matches, key=os.path.getmtime) if matches else None
    script = best_script(lane)

    state = (
        "FRESH_TODAY" if fresh else
        "STALE_HAS_HISTORY" if latest else
        "NO_SCOUT_FILES"
    )

    row = {
        "lane": lane,
        "clean_candidates": clean,
        "fresh_files_today": len(fresh),
        "fresh_files": [os.path.basename(f) for f in fresh],
        "latest_file": os.path.basename(latest) if latest else None,
        "latest_mtime": mtime_iso(latest) if latest else None,
        "scout_script_guess": script,
        "state": state,
    }
    rows.append(row)

    print(f"{state:<18} {lane:<38} clean={clean:<4} fresh={len(fresh):<2} script={script or 'NO_MATCH'}")
    for f in fresh[:4]:
        print(" " * 61 + os.path.basename(f))

stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%SZ")
out = f"{REPORT_DIR}/green14_locked_pulse_{stamp}.json"
json.dump({
    "generated_at": datetime.now(timezone.utc).isoformat(),
    "source": STATUS_PATH,
    "green_lanes": status["green_lanes"],
    "total_clean_candidates": status["total_clean_candidates"],
    "rows": rows,
}, open(out, "w"), indent=2)

print("-" * 100)
print("REPORT:", out)
print()
