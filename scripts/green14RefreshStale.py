#!/usr/bin/env python3

import os, json, glob, subprocess, time
from datetime import datetime, timezone

STATUS_PATH = "data/lanes/phase3_beta_activation_status.json"
SCOUT_DIR = "data/scout"
SCRIPTS_DIR = "scripts"
REPORT_DIR = "data/reports"

RUN = "--run" in os.sys.argv
TIMEOUT = 240

os.makedirs(REPORT_DIR, exist_ok=True)

status = json.load(open(STATUS_PATH))
lanes = status["by_lane"]

today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
today_compact = datetime.now(timezone.utc).strftime("%Y%m%d")

FILE_HINTS = {
    "iphone_14_pro_128_unlocked": ["iphone14pro", "iphone_14_pro", "lane14"],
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
    "iphone_14_pro_128_unlocked": ["iphone14pro", "iphone14", "iphone_14"],
    "iphone_15_pro_128_unlocked": ["iphone15pro", "iphone15", "iphone_15"],
    "macbook_air_m1_8_256": ["macbookairm1", "macbook_air_m1"],
    "macbook_air_m2_8_256": ["macbookairm2", "macbook_air_m2"],
    "meta_quest_3": ["metaquest3.js", "meta_quest_3"],
    "meta_quest_3s": ["metaquest3s", "meta_quest_3s"],
    "ps5_disc": ["ps5disc", "ps5_disc"],
    "ps5_slim_disc_1tb": ["ps5slim", "slimdisc"],
    "steam_deck_lcd_512gb": ["steamdecklcd512", "lcd512"],
    "steam_deck_oled_1tb": ["steamdeckoled1tb", "oled1tb"],
    "steam_deck_oled_512gb": ["steamdeckoled512", "oled512"],
    "switch_oled": ["switcholed.js", "switcholed", "switch_oled"],
    "xbox_series_x": ["xboxseriesx", "xbox_series_x"],
    "ipad_air_5th_gen_64gb_wifi": ["ipadair", "ipad_air"],
}

BAD_SCRIPT_WORDS = [
    "backup",
    "backus",
    ".bak",
    ".old",
    "disabled",
    "copy",
]

def base(path):
    return os.path.basename(path).lower()

def compact(s):
    return "".join(c for c in s.lower() if c.isalnum())

def is_active_js(path):
    name = base(path)
    if not name.endswith(".js"):
        return False
    return not any(bad in name for bad in BAD_SCRIPT_WORDS)

def file_matches_lane(path, lane):
    name = base(path)
    c = compact(name)
    return any(h.lower() in name or compact(h) in c for h in FILE_HINTS[lane])

def fresh_files(lane):
    files = glob.glob(f"{SCOUT_DIR}/*")
    matches = [f for f in files if file_matches_lane(f, lane)]
    fresh = [
        f for f in matches
        if today in os.path.basename(f) or today_compact in os.path.basename(f)
    ]
    return fresh

def score_script(path, lane):
    name = base(path)
    c = compact(name)
    score = 0

    for h in SCRIPT_HINTS[lane]:
        if h.lower() in name:
            score += 100
        if compact(h) in c:
            score += 80

    # Do not confuse base PS5 with PS5 Slim
    if lane == "ps5_disc" and "slim" in name:
        score -= 300

    # Do not confuse Quest 3 with Quest 3S
    if lane == "meta_quest_3" and "3s" in name:
        score -= 300
    if lane == "meta_quest_3s" and "3s" in name:
        score += 150

    # Do not confuse Steam OLED 512 and 1TB
    if lane == "steam_deck_oled_512gb" and "1tb" in name:
        score -= 300
    if lane == "steam_deck_oled_1tb" and "512" in name:
        score -= 300

    return score

def best_script(lane):
    scripts = [
        p for p in glob.glob(f"{SCRIPTS_DIR}/**/*", recursive=True)
        if os.path.isfile(p) and is_active_js(p) and ("scout" in base(p) or "ebay" in base(p))
    ]

    scored = [(score_script(p, lane), p) for p in scripts]
    scored = [(s, p) for s, p in scored if s > 0]
    scored.sort(reverse=True)

    return scored[0][1] if scored else None

def run_script(script):
    started = datetime.now(timezone.utc).isoformat()
    t0 = time.time()

    try:
        r = subprocess.run(
            ["node", script],
            cwd=".",
            text=True,
            capture_output=True,
            timeout=TIMEOUT,
        )

        return {
            "started_at": started,
            "seconds": round(time.time() - t0, 2),
            "exit": r.returncode,
            "stdout_tail": "\n".join((r.stdout or "").splitlines()[-20:]),
            "stderr_tail": "\n".join((r.stderr or "").splitlines()[-20:]),
        }

    except subprocess.TimeoutExpired as e:
        return {
            "started_at": started,
            "seconds": TIMEOUT,
            "exit": "TIMEOUT",
            "stdout_tail": "\n".join((e.stdout or "").splitlines()[-20:]) if e.stdout else "",
            "stderr_tail": "\n".join((e.stderr or "").splitlines()[-20:]) if e.stderr else "",
        }

rows = []

print()
print("GARNETTWORK GREEN14 STALE REFRESH")
print("MODE:", "RUN" if RUN else "DRY")
print("SOURCE:", STATUS_PATH)
print("GREEN_LANES:", status["green_lanes"])
print("TOTAL_CLEAN:", status["total_clean_candidates"])
print("-" * 110)

for lane, clean in sorted(lanes.items()):
    before = fresh_files(lane)
    script = best_script(lane)

    should_run = len(before) == 0 and script is not None

    result = None
    if RUN and should_run:
        print(f"RUNNING      {lane:<38} script={script}")
        result = run_script(script)

    after = fresh_files(lane)

    if len(before) > 0:
        state = "ALREADY_FRESH"
    elif not script:
        state = "NO_ACTIVE_SCRIPT"
    elif RUN and len(after) > 0:
        state = "FRESHENED"
    elif RUN and result and result["exit"] != 0:
        state = "SCOUT_ERROR"
    elif RUN:
        state = "RAN_BUT_STILL_DRY"
    else:
        state = "READY_TO_RUN"

    row = {
        "lane": lane,
        "clean_candidates": clean,
        "before_fresh_files": len(before),
        "after_fresh_files": len(after),
        "fresh_files": [os.path.basename(f) for f in after],
        "script": script,
        "state": state,
        "run_result": result,
    }

    rows.append(row)

    print(f"{state:<18} {lane:<38} clean={clean:<4} before={len(before):<2} after={len(after):<2} script={script or 'NO_MATCH'}")

stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%SZ")
out = f"{REPORT_DIR}/green14_refresh_stale_{stamp}.json"

json.dump({
    "generated_at": datetime.now(timezone.utc).isoformat(),
    "mode": "RUN" if RUN else "DRY",
    "green_lanes": status["green_lanes"],
    "total_clean_candidates": status["total_clean_candidates"],
    "rows": rows,
}, open(out, "w"), indent=2)

print("-" * 110)
print("REPORT:", out)
print()
