# GarnettWork 50 GREEN Sprint — Day 1 Proof Report

Date: 2026-06-11
Sprint state: Day 1 of 50 GREEN Sprint
Starting GREEN lanes: 14
Target GREEN lanes: 50

## Executive Result

Day 1 successfully converted GarnettWork from a 14-lane system on paper into a 14-lane active sensor network.

Before the intervention, only PS5 Disc and Switch OLED were producing fresh daily files.

After the intervention:

- 14/14 GREEN lanes produced fresh activity today
- 14/14 GREEN lanes are represented in the rebuilt clean decision queue
- Clean queue rebuilt successfully
- PS5 Disc / PS5 Slim overlap was fixed
- Duplicate groups were eliminated
- Refined risk audit passed

## Final Queue Audit

Latest queue:

data/queues/clean_decision_queue_2026-06-11T15-58-07-987Z.json

Audit result:

GREEN14_QUEUE_AUDIT=PASS

Final audit metrics:

- ROWS: 725
- LANES: 14
- MISSING_LANES: NONE
- DUPLICATE_GROUPS: 0
- DUPLICATE_ROWS_EXTRA: 0
- MISSING_REQUIRED_ROWS: 0
- REFINED_RISK_HIT_ROWS: 0

## Final By-Lane Clean Queue Counts

- ipad_air_5th_gen_64gb_wifi: 9
- iphone_14_pro_128_unlocked: 9
- iphone_15_pro_128_unlocked: 8
- macbook_air_m1_8_256: 46
- macbook_air_m2_8_256: 42
- meta_quest_3: 34
- meta_quest_3s: 82
- ps5_disc: 50
- ps5_slim_disc_1tb: 78
- steam_deck_lcd_512gb: 77
- steam_deck_oled_1tb: 96
- steam_deck_oled_512gb: 92
- switch_oled: 48
- xbox_series_x: 54

## Fixes Made

1. Created locked GREEN14 pulse proof.
2. Confirmed 14 canonical GREEN lanes from phase3_beta_activation_status.json.
3. Refreshed stale GREEN lanes.
4. Confirmed all 14 lanes active today.
5. Patched buildCleanDecisionQueue.js to ingest:
   - ipad_air_5th_gen_64gb_wifi
   - ps5_slim_disc_1tb
6. Rebuilt clean queue from 14 sources.
7. Added PS5 Slim exclusion to ps5_disc queue ingestion.
8. Eliminated PS5 Disc / PS5 Slim duplicate overlap.

## Key Insight

The issue was not fake GREEN lanes.

The issue was that the existing GREEN lanes were not all being refreshed and represented in the clean decision queue.

That is now corrected for Day 1.

## Remaining Known Issue

Command Center lane metrics still shows ending_24_72h=0.

Next we need to inspect whether queue rows include auction end-time fields. If not, outcome acceleration needs end-time wiring before seeding 24–72 hour tracking.

## Next Order of Business

1. Wire per-lane Command Center metrics into the visible dashboard.
2. Investigate why ending_24_72h is still 0.
3. Determine whether queue rows include auction end-time fields.
4. Seed outcome tracking from clean watchable listings ending in 24–72 hours.
5. Start 5-lane tournament for new GREEN candidates.

## Hard Rule Maintained

Fast is good. Sloppy is forbidden.

Proof promotes GREEN.
