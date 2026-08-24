# GarnettWork V3 reviewed baseline recovery proof

Recovered from the exact archive reviewed by Connor Delaney:

- Archive: `connor-v3-rereview-package-002.tar.gz`
- Archive SHA256: `0a95fdf27313dec680a48ec6546f3c6a2102bffff730d83fa7cab627ddafc5f3`
- Reviewed commit recorded by package: `3fd8ec97c160a9efa942e77148accd5978191545`
- Reviewed base recorded by package: `bba638afd5dcc68c694012c13b22658ccb637f07`
- Recorded branch: `fix/truth-v3-connor-findings`
- Package file count: 26
- Package manifest verification: 26/26 PASS

## What this directory is

The repo-relative files under `scripts/`, `sql/`, `tests/`, and `workers/` are byte-for-byte copies of the reviewed `source/` snapshot contained in Connor's verified package. This is the safest recoverable representation of the reviewed state even though the original Git commit object is no longer reachable on the current VPS or connected GitHub.

## What this directory is not

This is not proof that every file in the original full repository at commit `3fd8ec9` is present. Connor's package intentionally contained a bounded 26-file review set, and the `source/` subtree contains the reviewed source files relevant to that review. Do not claim this is a full repository reconstruction.

## Safe restoration procedure

1. Start from a separately identified legitimate GarnettWork/Space-Agent repository baseline that contains the pre-remediation V3 files.
2. Create a new recovery branch. Do not overwrite production or an existing reviewed branch.
3. Copy only the repo-relative reviewed files from this directory into the matching paths.
4. Preserve all unrelated repository files unchanged.
5. Verify each copied file against `RECOVERED_SOURCE_MANIFEST.sha256` before committing.
6. Commit the recovered reviewed snapshot under a new SHA and tag/branch it clearly as recovered from Connor package 002.
7. Push the new recovery branch/tag to the canonical remote before any new remediation work.
8. Only then apply the newly agreed Connor/Fabel remediation diff.

Never represent the new recovery commit SHA as the lost original `3fd8ec9`. Record provenance explicitly: "recovered byte-for-byte reviewed source subset from Connor package 002".
