const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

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

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function latestFile(dir, prefix, suffix = ".json") {
  if (!fs.existsSync(dir)) return null;
  return fs.readdirSync(dir)
    .filter(f => f.startsWith(prefix) && f.endsWith(suffix))
    .map(f => path.join(dir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
}

function countBy(rows, key) {
  const out = {};
  for (const r of rows) {
    const v = r[key] || "unknown";
    out[v] = (out[v] || 0) + 1;
  }
  return out;
}

async function sbase(pathname, SUPABASE_URL, SUPABASE_KEY) {
  const url = `${SUPABASE_URL}${pathname}`;
  const resp = await fetch(url, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      Accept: "application/json"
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

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_KEY =
    process.env.SUPABASE_SERVICE_ROLE ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.SUPABASE_KEY;

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error("MISSING_SUPABASE_ENV");
    process.exit(2);
  }

  const queuePath =
    process.env.OUTCOME_ACCEL_QUEUE_PATH ||
    latestFile("data/outcome_queues", "strong_decision_linked_outcome_queue_");

  if (!queuePath || !fs.existsSync(queuePath)) {
    console.error("MISSING_STRONG_DECISION_LINKED_QUEUE");
    process.exit(2);
  }

  const runEnv = {
    ...process.env,
    OUTCOME_ACCEL_QUEUE_PATH: queuePath,
    OUTCOME_SENTINEL_CHECK_ALL: "1"
  };

  const sentinel = spawnSync(
    process.execPath,
    ["scripts/outcomeSentinelV0.js"],
    { env: runEnv, encoding: "utf8" }
  );

  if (sentinel.status !== 0) {
    console.error("SENTINEL_FAILED");
    console.error(sentinel.stdout || "");
    console.error(sentinel.stderr || "");
    process.exit(sentinel.status || 2);
  }

  const match = (sentinel.stdout || "").match(/^REPORT=(.+)$/m);
  if (!match) {
    console.error("SENTINEL_REPORT_NOT_FOUND");
    console.error(sentinel.stdout || "");
    process.exit(2);
  }

  const sentinelReportPath = match[1].trim();
  const sentinelReport = JSON.parse(fs.readFileSync(sentinelReportPath, "utf8"));
  const checks = sentinelReport.checks || [];

  fs.mkdirSync("reports/outcome_verifications", { recursive: true });

  const ended = checks
    .filter(c => c.recommended_next_action === "ENDED_OBSERVATION_PREVIEW")
    .map(c => ({
      item_id: c.item_id,
      lane: c.lane,
      source: "ebay_browse",
      observed_status: "ended",
      observed_price: c.ebay_observation?.observedPrice ?? null,
      observed_end_time: c.ebay_observation?.itemEndDate ?? null,
      title: c.ebay_observation?.title ?? null,
      itemWebUrl: c.ebay_observation?.itemWebUrl ?? null,
      buyingOptions: c.ebay_observation?.buyingOptions ?? [],
      condition: c.ebay_observation?.condition ?? null,
      tracking_rows: c.tracking_rows,
      verification_rows: c.verification_rows,
      preview_only: true,
      no_db_write: true
    }));

  const previewPath = `reports/outcome_verifications/ended_observation_insert_preview_${stamp()}.json`;

  const preview = {
    generated_at: new Date().toISOString(),
    source_report: sentinelReportPath,
    mode: "ended_observation_insert_preview_only",
    no_db_writes: true,
    no_outcome_insert: true,
    no_shadow_update: true,
    rows_previewed: ended.length,
    rows: ended
  };

  fs.writeFileSync(previewPath, JSON.stringify(preview, null, 2));

  const validated = [];
  const blocked = [];

  for (const r of ended) {
    const itemId = String(r.item_id || "").trim();

    const tracking = await sbase(
      `/rest/v1/shadow_tracking?item_id=eq.${encodeURIComponent(itemId)}&select=id,trace_id,decision_id,item_id,listing_url,status,lane,created_at`,
      SUPABASE_URL,
      SUPABASE_KEY
    );

    const verifications = await sbase(
      `/rest/v1/outcome_verifications?item_id=eq.${encodeURIComponent(itemId)}&select=id,item_id,shadow_id,observed_status,observed_price,observed_end_time,verified`,
      SUPABASE_URL,
      SUPABASE_KEY
    );

    const trackingRows = Array.isArray(tracking.data) ? tracking.data : [];
    const verificationRows = Array.isArray(verifications.data) ? verifications.data : [];
    const t = trackingRows[0] || null;

    const reasons = [];

    if (!tracking.ok) reasons.push(`TRACKING_FETCH_${tracking.status}`);
    if (!verifications.ok) reasons.push(`VERIFICATION_FETCH_${verifications.status}`);
    if (trackingRows.length !== 1) reasons.push(`TRACKING_ROWS_${trackingRows.length}`);
    if (!t?.decision_id) reasons.push("MISSING_DECISION_ID");
    if (verificationRows.length !== 0) reasons.push(`EXISTING_VERIFICATION_ROWS_${verificationRows.length}`);
    if (r.observed_status !== "ended") reasons.push("NOT_ENDED");
    if (r.observed_price === null || r.observed_price === undefined) reasons.push("MISSING_OBSERVED_PRICE");
    if (!r.observed_end_time) reasons.push("MISSING_OBSERVED_END_TIME");

    const payload = {
      shadow_id: t?.id || null,
      item_id: itemId,
      lane: r.lane,
      source: "ebay_browse",
      observed_status: "ended",
      observed_price: r.observed_price,
      observed_end_time: r.observed_end_time,
      verified: false,
      detail: {
        workflow_status: "ended_pending_verify",
        title: r.title,
        itemWebUrl: r.itemWebUrl,
        buyingOptions: r.buyingOptions,
        condition: r.condition,
        source_preview: previewPath,
        source_sentinel_report: sentinelReportPath,
        no_outcome_insert: true,
        note: "decision_linked_ended_observation_only"
      }
    };

    const record = {
      item_id: itemId,
      lane: r.lane,
      title: r.title,
      tracking_rows: trackingRows.length,
      verification_rows: verificationRows.length,
      decision_id: t?.decision_id || null,
      shadow_id: t?.id || null,
      observed_price: r.observed_price,
      observed_end_time: r.observed_end_time,
      reasons,
      payload
    };

    if (reasons.length === 0) validated.push(record);
    else blocked.push(record);
  }

  const validatedPath = `reports/outcome_verifications/ended_observation_insert_validated_${stamp()}.json`;

  const validation = {
    generated_at: new Date().toISOString(),
    mode: "outcome_verification_preview_pipeline_read_only",
    queue_path: queuePath,
    sentinel_report: sentinelReportPath,
    preview_report: previewPath,
    no_db_writes: true,
    no_outcome_insert: true,
    no_shadow_update: true,
    rows_checked_by_sentinel: checks.length,
    observation_class_counts: countBy(checks, "observation_class"),
    recommended_action_counts: countBy(checks, "recommended_next_action"),
    rows_previewed: ended.length,
    rows_validated: validated.length,
    rows_blocked: blocked.length,
    apply_ready: validated.length > 0 && blocked.length === 0,
    validated,
    blocked
  };

  fs.writeFileSync(validatedPath, JSON.stringify(validation, null, 2));

  console.log("OUTCOME_VERIFICATION_PREVIEW_PIPELINE=1");
  console.log("MODE=read_only");
  console.log("QUEUE_PATH=" + queuePath);
  console.log("SENTINEL_REPORT=" + sentinelReportPath);
  console.log("PREVIEW_REPORT=" + previewPath);
  console.log("VALIDATION_REPORT=" + validatedPath);
  console.log("ROWS_CHECKED_BY_SENTINEL=" + checks.length);
  console.log("OBSERVATION_CLASSES=" + JSON.stringify(validation.observation_class_counts));
  console.log("RECOMMENDED_ACTIONS=" + JSON.stringify(validation.recommended_action_counts));
  console.log("ROWS_PREVIEWED=" + ended.length);
  console.log("ROWS_VALIDATED=" + validated.length);
  console.log("ROWS_BLOCKED=" + blocked.length);
  console.log("APPLY_READY=" + (validation.apply_ready ? "1" : "0"));
  console.log("NO_DB_WRITES=1");
  console.log("NO_OUTCOME_INSERT=1");
  console.log("NO_SHADOW_UPDATE=1");

  if (blocked.length) {
    console.log("BLOCKED=" + JSON.stringify(blocked.map(x => ({
      item_id: x.item_id,
      reasons: x.reasons
    }))));
  }
}

main().catch(err => {
  console.error("PIPELINE_FAILED");
  console.error(err && err.stack ? err.stack : err);
  process.exit(2);
});
