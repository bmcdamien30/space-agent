# GarnettWork Backtest Checkpoint

Generated: 20260612T195408Z

## Purpose

Answer the first sharp advisor question:

> Of the historical decisions and verified outcomes, what can we honestly prove before operator beta?

## Reports

- Raw verdict/outcome report: `reports/backtests/verdict_outcome_backtest_2026-06-12T19-38-58-275Z.json`
- Beta-strong slice report: `reports/backtests/beta_slice_backtest_2026-06-12T19-42-31-184Z.json`
- Full deduped backtest report: `reports/backtests/full_deduped_backtest_2026-06-12T19-49-44-631Z.json`

## Key Findings

### Raw historical decision table

- Total decisions loaded: 13,446
- Outcomes loaded: 164
- Linked outcomes: 143
- Unlinked outcomes: 21

Raw verdict distribution:

- PASS: 225
- FAIL: 60
- REFUSE: 13,161

Interpretation:

The raw table is heavily REFUSE-weighted because it includes old LOW-confidence and reject-heavy historical rows. It should not be used as public operator proof.

### Beta-strong decision slice

Beta-strong means PASS/FAIL decisions with non-LOW confidence.

- Beta-strong decisions: 283
- PASS: 224
- FAIL: 59
- Confidence: MED

Known/recovered category signal:

- ps5_disc: 40
- switch_oled: 14
- ps5_disc_guess: 46
- switch_oled_guess: 103
- unknown: 80

Interpretation:

The beta-strong slice is materially cleaner than the raw table. Many older unknown-lane rows can be partially recovered from public row context, but category attribution remains imperfect.

### Deduped outcome proof

Deduped by item:

- Rows: 37
- PASS: 36
- FAIL: 1
- Sold: 36
- Ended unsold: 1
- Average sale price: 311.76

Recovered lane on deduped item outcomes:

- unknown: 34
- switch_oled_guess: 1
- ps5_disc_guess: 2

Interpretation:

The decision-to-outcome chain exists, but older outcome rows have weak lane attribution. This report is useful internal validation, not homepage proof.

## Honest Conclusion

GarnettWork has enough historical proof to show that the provenance chain exists:

Decision → Outcome → Backtest

But it does not yet have clean enough lane-attributed public proof.

The public proof table must start with the new decision-linked lane system and real operator beta.

## Next Phase

The next proof artifact should be operator-facing:

- 3 strongest lanes
- 6–8 operators
- real item checks
- PASS bad-rate
- FAIL save amount
- REFUSE override rate
- operator disagreement notes
- time-to-decision
- verified outcomes
- worst miss

## Public Use

Do not publish these historical numbers as marketing proof yet.

Safe public claim:

> GarnettWork is now moving from internal historical validation to controlled operator beta, where every verdict will be tracked against real outcomes.

