const fs = require("fs");
const path = require("path");

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!process.env[key]) process.env[key] = val;
  }
}

function latestFile(dir, prefix) {
  if (!fs.existsSync(dir)) return null;
  return fs.readdirSync(dir)
    .filter(f => f.startsWith(prefix) && f.endsWith(".json"))
    .map(f => path.join(dir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function sbase(pathname, options = {}) {
  const url = `${process.env.SUPABASE_URL}${pathname}`;
  const resp = await fetch(url, {
    ...options,
    headers: {
      apikey: process.env.SUPABASE_KEY_RESOLVED,
      Authorization: `Bearer ${process.env.SUPABASE_KEY_RESOLVED}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(options.headers || {})
    }
  });

  const text = await resp.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }

  return { ok: resp.ok, status: resp.status, data };
}

async function main() {
  loadEnvFile(".env");
  loadEnvFile(".env.local");

  process.env.SUPABASE_KEY_RESOLVED =
    process.env.SUPABASE_SERVICE_ROLE ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.SUPABASE_KEY;

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY_RESOLVED) {
    console.error("MISSING_SUPABASE_ENV");
    process.exit(2);
  }

  const apply = process.env.APPLY_OUTCOME_VERIFICATIONS === "1";
  const validationPath =
    process.env.OUTCOME_VERIFICATION_VALIDATION_REPORT ||
    latestFile("reports/outcome_verifications", "ended_observation_insert_validated_");

  if (!validationPath || !fs.existsSync(validationPath)) {
    console.error("MISSING_VALIDATION_REPORT");
    process.exit(2);
  }

  const validation = JSON.parse(fs.readFileSync(validationPath, "utf8"));
  const validated = validation.validated || [];
  const blocked = validation.blocked || [];

  if (blocked.length > 0) {
    console.error("BLOCKED_ROWS_PRESENT");
    console.error(JSON.stringify(blocked.map(x => ({ item_id: x.item_id, reasons: x.reasons })), null, 2));
    process.exit(2);
  }

  const rows = validated.map(v => v.payload).filter(Boolean);

  const out = {
    generated_at: new Date().toISOString(),
    mode: apply ? "apply_outcome_verifications" : "dry_run_apply_outcome_verifications",
    validation_report: validationPath,
    apply,
    no_outcome_insert: true,
    no_shadow_update: true,
    rows_input: validated.length,
    rows_to_insert: rows.length,
    rows_inserted: 0,
    rows_failed: 0,
    inserted: [],
    failed: [],
    dry_run_payloads: apply ? [] : rows
  };

  if (!apply) {
    const outPath = `reports/outcome_verifications/apply_outcome_verifications_dry_run_${stamp()}.json`;
    fs.writeFileSync(outPath, JSON.stringify(out, null, 2));

    console.log("APPLY_OUTCOME_VERIFICATIONS=0");
    console.log("MODE=dry_run");
    console.log("VALIDATION_REPORT=" + validationPath);
    console.log("ROWS_TO_INSERT=" + rows.length);
    console.log("ROWS_INSERTED=0");
    console.log("NO_DB_WRITES=1");
    console.log("NO_OUTCOME_INSERT=1");
    console.log("NO_SHADOW_UPDATE=1");
    console.log("DRY_RUN_REPORT=" + outPath);
    return;
  }

  if (process.env.CONFIRM_NO_OUTCOME_INSERT !== "1") {
    console.error("MISSING_CONFIRM_NO_OUTCOME_INSERT=1");
    process.exit(2);
  }

  for (const payload of rows) {
    const check = await sbase(
      `/rest/v1/outcome_verifications?item_id=eq.${encodeURIComponent(payload.item_id)}&select=id,item_id`
    );

    if (!check.ok) {
      out.rows_failed++;
      out.failed.push({ item_id: payload.item_id, reason: `CHECK_FAILED_${check.status}`, data: check.data });
      continue;
    }

    if (Array.isArray(check.data) && check.data.length > 0) {
      out.rows_failed++;
      out.failed.push({ item_id: payload.item_id, reason: "ALREADY_VERIFIED" });
      continue;
    }

    const insert = await sbase("/rest/v1/outcome_verifications", {
      method: "POST",
      body: JSON.stringify(payload)
    });

    if (!insert.ok) {
      out.rows_failed++;
      out.failed.push({ item_id: payload.item_id, reason: `INSERT_FAILED_${insert.status}`, data: insert.data });
    } else {
      out.rows_inserted++;
      out.inserted.push({ item_id: payload.item_id, data: insert.data });
    }
  }

  const outPath = `reports/outcome_verifications/apply_outcome_verifications_apply_${stamp()}.json`;
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));

  console.log("APPLY_OUTCOME_VERIFICATIONS=1");
  console.log("MODE=apply");
  console.log("VALIDATION_REPORT=" + validationPath);
  console.log("ROWS_TO_INSERT=" + rows.length);
  console.log("ROWS_INSERTED=" + out.rows_inserted);
  console.log("ROWS_FAILED=" + out.rows_failed);
  console.log("NO_OUTCOME_INSERT=1");
  console.log("NO_SHADOW_UPDATE=1");
  console.log("APPLY_REPORT=" + outPath);

  if (out.rows_failed > 0) process.exit(1);
}

main().catch(err => {
  console.error("APPLY_OUTCOME_VERIFICATIONS_FAILED");
  console.error(err && err.stack ? err.stack : err);
  process.exit(2);
});
