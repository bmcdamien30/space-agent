const fs = require('fs');
const path = require('path');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvFile('.env');
loadEnvFile('.env.local');

const QUEUE_PATH =
  process.env.OUTCOME_ACCEL_QUEUE_PATH ||
  'data/outcome_accel_queue_xbox_manual_approved_latest.json';

const CHECK_ALL =
  process.env.OUTCOME_SENTINEL_CHECK_ALL === '1';

const EBAY_CLIENT_ID =
  process.env.EBAY_CLIENT_ID ||
  process.env.EBAY_APP_ID ||
  process.env.EBAY_CLIENT;

const EBAY_CLIENT_SECRET =
  process.env.EBAY_CLIENT_SECRET ||
  process.env.EBAY_CERT_ID ||
  process.env.EBAY_SECRET;

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SERVICE_KEY ||
  process.env.SUPABASE_KEY ||
  process.env.SUPABASE_ANON_KEY;

if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) {
  console.error('MISSING_EBAY_CREDS');
  process.exit(2);
}

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('MISSING_SUPABASE_ENV');
  process.exit(2);
}

if (!fs.existsSync(QUEUE_PATH)) {
  console.error('MISSING_QUEUE=' + QUEUE_PATH);
  process.exit(2);
}

function walkRows(x, out = []) {
  if (Array.isArray(x)) {
    for (const v of x) walkRows(v, out);
    return out;
  }

  if (x && typeof x === 'object') {
    const itemId = x.item_id || x.itemId || x.legacyItemId;

    if (itemId) out.push(x);

    for (const v of Object.values(x)) walkRows(v, out);
  }

  return out;
}

function getItemId(row) {
  return String(row.item_id || row.itemId || row.legacyItemId || '').trim();
}

function getEndTime(row) {
  return row.end_time || row.endTime || row.itemEndDate || row.listing_end_time || null;
}

function numberOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function getEbayToken() {
  const basic = Buffer.from(`${EBAY_CLIENT_ID}:${EBAY_CLIENT_SECRET}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    scope: 'https://api.ebay.com/oauth/api_scope'
  });

  const resp = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });

  const text = await resp.text();
  if (!resp.ok) throw new Error(`EBAY_TOKEN_FAILED:${resp.status}:${text.slice(0, 300)}`);
  return JSON.parse(text).access_token;
}

async function ebayDetail(token, itemId) {
  const resp = await fetch(`https://api.ebay.com/buy/browse/v1/item/get_item_by_legacy_id?legacy_item_id=${itemId}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json'
    }
  });

  const text = await resp.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }

  return { ok: resp.ok, status: resp.status, data };
}

async function sbase(pathname) {
  const resp = await fetch(`${SUPABASE_URL}${pathname}`, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      Accept: 'application/json'
    }
  });

  const text = await resp.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }

  return { ok: resp.ok, status: resp.status, data };
}

(async () => {
  const now = new Date();
  const queue = JSON.parse(fs.readFileSync(QUEUE_PATH, 'utf8'));

  const allRows = walkRows(queue);
  const deduped = new Map();

  for (const row of allRows) {
    const itemId = getItemId(row);
    if (!itemId) continue;
    if (!deduped.has(itemId)) deduped.set(itemId, row);
  }

  const rows = [...deduped.values()];
  const dueRows = CHECK_ALL
    ? rows
    : rows.filter(row => {
      const end = getEndTime(row);
      if (!end) return false;
      const t = new Date(end);
      return Number.isFinite(t.getTime()) && t <= now;
    });

  const token = await getEbayToken();
  const checks = [];

  for (const row of dueRows) {
    const itemId = getItemId(row);
    const detail = await ebayDetail(token, itemId);

    const tracking = await sbase(`/rest/v1/shadow_tracking?item_id=eq.${itemId}&select=id,trace_id,decision_id,item_id,listing_url,status,lane,created_at,last_checked,resolved_at`);
    const verifications = await sbase(`/rest/v1/outcome_verifications?item_id=eq.${itemId}&select=id,item_id,shadow_id,observed_status,observed_price,observed_end_time,fetched_at,verified`);

    const d = detail.data || {};
    const observedPrice =
      numberOrNull(d?.price?.value) ??
      numberOrNull(d?.currentBidPrice?.value);

    checks.push({
      item_id: itemId,
      lane: row.lane || null,
      queue_end_time: getEndTime(row),
      ebay_status: detail.status,
      ebay_ok: detail.ok,
      ebay_observation: detail.ok ? {
        title: d.title || null,
        itemWebUrl: d.itemWebUrl || null,
        itemEndDate: d.itemEndDate || null,
        buyingOptions: d.buyingOptions || null,
        observedPrice,
        price: d.price || null,
        currentBidPrice: d.currentBidPrice || null,
        bidCount: d.bidCount ?? null,
        uniqueBidderCount: d.uniqueBidderCount ?? null,
        condition: d.condition || null
      } : d,
      tracking_status: tracking.status,
      tracking_rows: Array.isArray(tracking.data) ? tracking.data.length : null,
      verification_status: verifications.status,
      verification_rows: Array.isArray(verifications.data) ? verifications.data.length : null,
      observation_class:
        !detail.ok
          ? 'EBAY_UNAVAILABLE'
          : d.itemEndDate
            ? 'ENDED_OBSERVATION'
            : 'ACTIVE_OBSERVATION',
      recommended_next_action:
        !Array.isArray(tracking.data) || tracking.data.length === 0
          ? 'SKIP_UNTRACKED'
          : !detail.ok
            ? 'NO_WRITE'
            : Array.isArray(verifications.data) && verifications.data.length > 0
              ? 'NO_WRITE_ALREADY_VERIFIED'
              : d.itemEndDate
                ? 'ENDED_OBSERVATION_PREVIEW'
                : 'ACTIVE_OBSERVATION_PREVIEW'
    });
  }

  const report = {
    generated_at: now.toISOString(),
    mode: 'read_only_sentinel_v0',
    queue_path: QUEUE_PATH,
    no_db_writes: true,
    no_outcome_insert: true,
    no_shadow_update: true,
    rows_found: rows.length,
    due_rows: dueRows.length,
    checks
  };

  fs.mkdirSync('reports/outcome_sentinel', { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const outPath = path.join('reports/outcome_sentinel', `sentinel_v0_${stamp}.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log('OUTCOME_SENTINEL_V0=1');
  console.log('MODE=read_only');
  console.log('QUEUE_PATH=' + QUEUE_PATH);
  console.log('ROWS_FOUND=' + rows.length);
  console.log('DUE_ROWS=' + dueRows.length);
  console.log('REPORT=' + outPath);
  console.log('NO_DB_WRITES=1');
  console.log('NO_OUTCOME_INSERT=1');
  console.log('NO_SHADOW_UPDATE=1');
  console.log(JSON.stringify(report, null, 2));
})();
