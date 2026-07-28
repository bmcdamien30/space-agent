# Outcome Recovery Canary Plan

## Objective

Advance historical Outcome Engine recovery without redesigning the production-proven core engine.

## Canary scope

Process only legacy rows classified as **exact recoverable**.

Start with a deterministic batch of 3–5 rows.

## Safety rules

- Default mode is read-only / dry-run.
- Require an intact or exactly recoverable identity chain.
- Never classify `SOLD_VERIFIED` without authoritative sold evidence.
- Reject duplicate final outcomes.
- Treat blank sale price as missing.
- Never silently replace an existing outcome.
- Refuse ambiguous or heuristic identity matches.
- Stop before production writes unless an explicit write flag and canary limit are both present.

## Required identity

Each candidate must have or exactly recover:

- `decision_id`
- `canonical_item_key` or authoritative marketplace `item_id`
- `lane`
- `source`
- `listing_url`

## Dry-run output

For every row, report:

- recovered identity
- authoritative evidence source
- current state
- proposed final state
- sale price, when verified
- confidence
- refusal reason, when not eligible

Summary counts must include:

- inspected
- exact recoverable
- refused
- proposed outcomes
- duplicate outcomes blocked
- external writes attempted

## Tests

Cover at least:

1. exact identity recovery
2. ambiguous identity refusal
3. missing authoritative evidence
4. duplicate final outcome rejection
5. blank sale price treated as missing
6. dry-run performs zero external writes

## Proof of Done

Record:

- commands run
- test output
- dry-run report path
- per-row result summary
- explicit confirmation of zero production writes

## Next gate

Only after the dry-run report is reviewed should a 1-row write canary be considered.
