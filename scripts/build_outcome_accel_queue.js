#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import fetch from 'node-fetch';

try { dotenv.config(); } catch {}

const ROOT = process.cwd();
const NOW = new Date();
const OUT_PATH = path.join(ROOT, 'data', 'outcome_accel_queue_latest.json');
const ALLOWED_LANES = [
  'ps5_disc',
  'switch_oled',
  'iphone_15_pro_128_unlocked',
  'iphone_14_pro_128_unlocked',
  'macbook_air_m1_8_256',
  'xbox_series_x'
];
const ALLOWED_BUCKETS = new Set(['clean_candidate', 'caution_candidate']);
const EBAY_ENV = process.env.EBAY_ENV === 'sandbox' ? 'sandbox' : 'production';
const EBAY_MARKETPLACE = process.env.EBAY_MARKETPLACE || 'EBAY_US';
const TOKEN_URL = EBAY_ENV === 'sandbox'
  ? 'https://api.sandbox.ebay.com/identity/v1/oauth2/token'
  : 'https://api.ebay.com/identity/v1/oauth2/token';
const BROWSE_BASE = EBAY_ENV === 'sandbox'
  ? 'https://api.sandbox.ebay.com/buy/browse/v1'
  : 'https://api.ebay.com/buy/browse/v1';
const SUPABASE_URL = process.env.SUPABASE_URL?.replace(/\/+$/, '') || '';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE || '';

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function latestFile(dir, matcher) {
  if (!fs.existsSync(dir)) return null;
  const hits = fs.readdirSync(dir)
    .filter((name) => matcher(name))
    .map((name) => {
      const full = path.join(dir, name);
      return { full, mtimeMs: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return hits[0]?.full || null;
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  if (!rows.length) return [];
  const headers = rows.shift();
  return rows
    .filter((cols) => cols.some((col) => String(col || '').trim() !== ''))
    .map((cols) => Object.fromEntries(headers.map((h, i) => [h, cols[i] ?? ''])));
}

function canonicalItemId(raw, listingUrl) {
  const text = String(raw || '').trim();
  const direct = text.match(/^(\d{9,20})$/);
  if (direct) return direct[1];
  const rest = text.match(/v1\|(\d{9,20})\|/i);
  if (rest) return rest[1];
  const fromUrl = String(listingUrl || '').match(/\/itm\/(\d{9,20})/i) || String(listingUrl || '').match(/(\d{9,20})/);
  return fromUrl?.[1] || '';
}

function canonicalListingUrl(raw, itemId) {
  const url = String(raw || '').trim();
  if (/^https?:\/\/www\.ebay\.com\/itm\//i.test(url)) return url;
  return itemId ? `https://www.ebay.com/itm/${itemId}` : url;
}

function parseSwitchFallbackBucket(row) {
  const risks = Array.isArray(row?.context_json?.risks) ? row.context_json.risks : [];
  return risks.length ? 'caution_candidate' : 'clean_candidate';
}

function buildLocalSources() {
  const cleanQueueFile = latestFile(path.join(ROOT, 'data', 'queues'), (name) => /^clean_decision_queue_.*\.json$/i.test(name));

  if (!cleanQueueFile) {
    return {
      files: {
        clean_decision_queue: null,
      },
      rows: [],
    };
  }

  const payload = JSON.parse(fs.readFileSync(cleanQueueFile, 'utf8'));
  const rawRows = Array.isArray(payload) ? payload : (payload.rows || payload.clean_rows || payload.items || []);

  const rows = rawRows.map((row, index) => {
    const listingUrl = row.listing_url || row.item_url || row.url || '';
    const itemId = canonicalItemId(row.item_id || row.legacy_item_id || '', listingUrl);

    return {
      lane: row.lane || '',
      bucket: row.bucket || row.status || row.scout_quality || 'clean_candidate',
      item_id: itemId,
      listing_url: listingUrl,
      title: row.title || '',
      listing_type: row.listing_type || 'unknown',
      end_time: row.end_time || row.item_end_time || row.endTime || null,
      hours_to_end: typeof row.hours_to_end === 'number' ? row.hours_to_end : Number(row.hours_to_end),
      source_file: path.relative(ROOT, cleanQueueFile),
      source_row_id: `shared_clean_queue_${index + 1}`,
      decision_id: row.decision_id || row.decisionId || null,
      trace_id: row.trace_id || row.traceId || null,
    };
  });

  return {
    files: {
      clean_decision_queue: path.relative(ROOT, cleanQueueFile),
    },
    rows,
  };
}

async function maybeGetAccessToken() {
  if (process.env.EBAY_OAUTH_TOKEN) return process.env.EBAY_OAUTH_TOKEN;
  const clientId = process.env.EBAY_CLIENT_ID;
  const clientSecret = process.env.EBAY_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    scope: 'https://api.ebay.com/oauth/api_scope',
  });
  const resp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`oauth_failed:${resp.status}:${text}`);
  const data = JSON.parse(text);
  return data.access_token || null;
}

async function browseGet(accessToken, url) {
  const resp = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-EBAY-C-MARKETPLACE-ID': EBAY_MARKETPLACE,
      Accept: 'application/json',
    },
  });
  const text = await resp.text();
  if (!resp.ok) {
    const err = new Error(`browse_failed:${resp.status}:${text}`);
    err.status = resp.status;
    err.body = text;
    throw err;
  }
  return JSON.parse(text);
}

function scoreVariantCandidate(item) {
  const text = [
    item?.title,
    item?.shortDescription,
    item?.description,
    ...(Array.isArray(item?.localizedAspects) ? item.localizedAspects.flatMap((aspect) => [aspect?.name, aspect?.value]) : []),
  ].filter(Boolean).join(' \n ');
  let score = 0;
  if (/\biphone\s*15\s*pro\b/i.test(text) && !/\bpro\s*max\b/i.test(text)) score += 5;
  if (/\b128\s*gb\b/i.test(text)) score += 3;
  if (/\bunlocked\b/i.test(text)) score += 3;
  if (/\bpro\s*max\b|\b15\s*plus\b|\biphone\s*15\b(?!\s*pro\b)/i.test(text)) score -= 5;
  return score;
}

function listingTypeFromBuyingOptions(options) {
  const arr = Array.isArray(options) ? options : [];
  if (arr.includes('AUCTION')) return 'auction';
  if (arr.includes('FIXED_PRICE') || arr.includes('BEST_OFFER')) return 'fixed_price';
  return 'unknown';
}

function priorityScore(row) {
  let score = 0;
  if (row.listing_type === 'auction') score += 100;
  if (row.listing_type === 'fixed_price') score += 60;
  if (row.bucket === 'clean_candidate') score += 15;
  if (row.bucket === 'caution_candidate') score += 5;
  if (typeof row.hours_to_end === 'number') {
    if (row.hours_to_end < 0) score -= 200;
    else if (row.hours_to_end <= 24) score += 50;
    else if (row.hours_to_end <= 48) score += 35;
    else if (row.hours_to_end <= 72) score += 20;
    else score -= 10;
  } else {
    score -= 40;
  }
  return score;
}

function priorityReasons(row) {
  const out = [];
  if (row.listing_type === 'auction') out.push('auction');
  if (row.listing_type === 'fixed_price') out.push('fixed_price');
  if (typeof row.hours_to_end === 'number') {
    if (row.hours_to_end < 0) out.push('already_ended');
    else if (row.hours_to_end <= 24) out.push('ends_within_24h');
    else if (row.hours_to_end <= 48) out.push('ends_within_48h');
    else if (row.hours_to_end <= 72) out.push('ends_within_72h');
    else out.push('ends_over_72h');
  } else {
    out.push('missing_end_time');
  }
  out.push(row.bucket);
  return out;
}

function isHotRow(row) {
  if (!row.is_active) return false;
  if (row.listing_type === 'auction') return typeof row.hours_to_end === 'number' && row.hours_to_end >= 0 && row.hours_to_end <= 72;
  if (row.listing_type === 'fixed_price') return typeof row.hours_to_end === 'number' && row.hours_to_end >= 24 && row.hours_to_end <= 72;
  return false;
}

async function fetchSupabaseJson(pathname) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;
  const resp = await fetch(`${SUPABASE_URL}${pathname}`, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      Accept: 'application/json',
      Prefer: 'count=exact',
    },
  });
  const text = await resp.text();
  const data = text ? JSON.parse(text) : [];
  return { ok: resp.ok, data, headers: resp.headers };
}

async function fetchSupabaseState() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return {
      counts: {
        candidates_total: null,
        decisions_total: null,
        outcomes_total: null,
        active_tracked_total: null,
      },
      trackedItemIds: new Set(),
      trackedUrls: new Set(),
      resolvedItemIds: new Set(),
      resolvedUrls: new Set(),
      blockers: ['missing_supabase_env'],
    };
  }

  const blockers = [];
  const [candidatesRes, decisionsRes, outcomesRes, activeRes, allTrackingRes] = await Promise.all([
    fetchSupabaseJson('/rest/v1/candidate_intake?select=id'),
    fetchSupabaseJson('/rest/v1/decisions?select=id,item_id,listing_url'),
    fetchSupabaseJson('/rest/v1/outcomes?select=decision_id'),
    fetchSupabaseJson('/rest/v1/shadow_tracking?status=eq.watching&select=id,item_id,listing_url'),
    fetchSupabaseJson('/rest/v1/shadow_tracking?select=item_id,listing_url,status'),
  ]);
  const decisions = decisionsRes?.ok ? decisionsRes.data : [];
  const outcomes = outcomesRes?.ok ? outcomesRes.data : [];
  const active = activeRes?.ok ? activeRes.data : [];
  const tracking = allTrackingRes?.ok ? allTrackingRes.data : [];

  if (!candidatesRes?.ok) blockers.push('candidate_intake_fetch_failed');
  if (!decisionsRes?.ok) blockers.push('decisions_fetch_failed');
  if (!outcomesRes?.ok) blockers.push('outcomes_fetch_failed');
  if (!activeRes?.ok) blockers.push('active_shadow_tracking_fetch_failed');
  if (!allTrackingRes?.ok) blockers.push('all_shadow_tracking_fetch_failed');

  const decisionById = new Map(decisions.map((row) => [row.id, row]));
  const resolvedItemIds = new Set();
  const resolvedUrls = new Set();
  for (const outcome of outcomes) {
    const decision = decisionById.get(outcome.decision_id);
    if (!decision) continue;
    const itemId = canonicalItemId(decision.item_id, decision.listing_url);
    const url = canonicalListingUrl(decision.listing_url, itemId);
    if (itemId) resolvedItemIds.add(itemId);
    if (url) resolvedUrls.add(url);
  }

  const trackedItemIds = new Set();
  const trackedUrls = new Set();
  for (const row of tracking) {
    const itemId = canonicalItemId(row.item_id, row.listing_url);
    const url = canonicalListingUrl(row.listing_url, itemId);
    if (itemId) trackedItemIds.add(itemId);
    if (url) trackedUrls.add(url);
  }

  return {
    counts: {
      candidates_total: Array.isArray(candidatesRes?.data) ? candidatesRes.data.length : null,
      decisions_total: Array.isArray(decisions) ? decisions.length : null,
      outcomes_total: Array.isArray(outcomes) ? outcomes.length : null,
      active_tracked_total: Array.isArray(active) ? active.length : null,
    },
    trackedItemIds,
    trackedUrls,
    resolvedItemIds,
    resolvedUrls,
    blockers,
  };
}

async function enrichRows(rows) {
  const accessToken = await maybeGetAccessToken().catch(() => null);
  if (!accessToken) {
    return rows.map((row) => ({
      ...row,
      listing_type: 'unknown',
      end_time: null,
      hours_to_end: null,
      is_active: true,
      enrichment_status: 'missing_ebay_auth',
    }));
  }

  const out = [];
  for (const row of rows) {
    if (row.listing_type && row.listing_type !== 'unknown' && row.end_time && Number.isFinite(row.hours_to_end)) {
      out.push({
        ...row,
        is_active: row.hours_to_end > 0,
        enrichment_status: 'pre_enriched',
        enriched_buying_options: [],
      });
      continue;
    }
    const legacyItemId = canonicalItemId(row.item_id, row.listing_url);
    let detail = null;
    try {
      detail = await browseGet(accessToken, `${BROWSE_BASE}/item/get_item_by_legacy_id?legacy_item_id=${legacyItemId}`);
    } catch (error) {
      const groupIdMatch = String(error.body || '').match(/item_group_id=([0-9]+)/i);
      if (groupIdMatch) {
        try {
          const groupData = await browseGet(accessToken, `${BROWSE_BASE}/item/get_items_by_item_group?item_group_id=${groupIdMatch[1]}`);
          const variants = Array.isArray(groupData?.items) ? groupData.items : [];
          if (variants.length > 0) {
            detail = variants
              .map((candidate) => ({ candidate, score: scoreVariantCandidate(candidate) }))
              .sort((a, b) => b.score - a.score)[0]?.candidate || null;
          }
        } catch {}
      }
      if (!detail) {
        out.push({
          ...row,
          listing_type: 'unknown',
          end_time: null,
          hours_to_end: null,
          is_active: true,
          enrichment_status: `detail_error:${error.status || 'unknown'}`,
        });
        await sleep(80);
        continue;
      }
    }

    const endTime = detail.itemEndDate || null;
    const hoursToEnd = endTime ? (new Date(endTime).getTime() - NOW.getTime()) / 3600000 : null;
    out.push({
      ...row,
      listing_type: listingTypeFromBuyingOptions(detail.buyingOptions),
      end_time: endTime,
      hours_to_end: Number.isFinite(hoursToEnd) ? Number(hoursToEnd.toFixed(2)) : null,
      is_active: Number.isFinite(hoursToEnd) ? hoursToEnd > 0 : true,
      enrichment_status: 'ok',
      enriched_buying_options: Array.isArray(detail.buyingOptions) ? detail.buyingOptions : [],
    });
    await sleep(80);
  }
  return out;
}

function sortPriority(a, b) {
  if (b.priority_score !== a.priority_score) return b.priority_score - a.priority_score;
  const aTime = a.end_time ? new Date(a.end_time).getTime() : Number.MAX_SAFE_INTEGER;
  const bTime = b.end_time ? new Date(b.end_time).getTime() : Number.MAX_SAFE_INTEGER;
  return aTime - bTime;
}

async function main() {
  const local = buildLocalSources();
  const byLane = Object.fromEntries(ALLOWED_LANES.map((lane) => [lane, { scanned: 0, trackable: 0, hot_queue: 0, backlog: 0 }]));
  const summary = {
    rows_scanned: 0,
    rows_candidate_quality: 0,
    rows_trackable: 0,
    rows_already_tracked: 0,
    rows_already_resolved: 0,
    rows_missing_end_time: 0,
    rows_hot_queue: 0,
    rows_backlog: 0,
  };

  const normalized = [];
  const dedupe = new Set();
  for (const row of local.rows) {
    if (!ALLOWED_LANES.includes(row.lane)) continue;
    byLane[row.lane].scanned++;
    summary.rows_scanned++;
    if (!ALLOWED_BUCKETS.has(row.bucket)) continue;
    summary.rows_candidate_quality++;
    const itemId = canonicalItemId(row.item_id, row.listing_url);
    const listingUrl = canonicalListingUrl(row.listing_url, itemId);
    if (!itemId || !/^https?:\/\//i.test(listingUrl)) continue;
    const dedupeKey = `${itemId}|${listingUrl}`;
    if (dedupe.has(dedupeKey)) continue;
    dedupe.add(dedupeKey);
    normalized.push({
      ...row,
      item_id: itemId,
      listing_url: listingUrl,
    });
    byLane[row.lane].trackable++;
    summary.rows_trackable++;
  }

  const supa = await fetchSupabaseState();
  const enriched = await enrichRows(normalized);
  const hotQueue = [];
  const backlog = [];

  for (const row of enriched) {
    const alreadyTracked = supa.trackedItemIds.has(row.item_id) || supa.trackedUrls.has(row.listing_url);
    const alreadyResolved = supa.resolvedItemIds.has(row.item_id) || supa.resolvedUrls.has(row.listing_url);
    if (alreadyTracked) summary.rows_already_tracked++;
    if (alreadyResolved) summary.rows_already_resolved++;
    if (!row.end_time) summary.rows_missing_end_time++;
    if (alreadyTracked || alreadyResolved) continue;

    const shaped = {
      lane: row.lane,
      bucket: row.bucket,
      item_id: row.item_id,
      listing_url: row.listing_url,
      title: row.title,
      listing_type: row.listing_type,
      end_time: row.end_time,
      hours_to_end: row.hours_to_end,
      priority_score: 0,
      priority_reasons: [],
      source_file: row.source_file,
      source_row_id: row.source_row_id,
      decision_id: row.decision_id || null,
      trace_id: row.trace_id || null,
      already_tracked: false,
      already_resolved: false,
      enrichment_status: row.enrichment_status,
    };
    shaped.priority_score = priorityScore(shaped);
    shaped.priority_reasons = priorityReasons(shaped);

    if (isHotRow({ ...shaped, is_active: row.is_active })) {
      hotQueue.push(shaped);
      byLane[shaped.lane].hot_queue++;
      summary.rows_hot_queue++;
    } else {
      backlog.push(shaped);
      byLane[shaped.lane].backlog++;
      summary.rows_backlog++;
    }
  }

  hotQueue.sort(sortPriority);
  backlog.sort(sortPriority);

  const payload = {
    generated_at: NOW.toISOString(),
    source_counts: supa.counts,
    filters: {
      lanes_allowed: ALLOWED_LANES,
      buckets_allowed: [...ALLOWED_BUCKETS],
      end_window_hours: {
        auction_min: 0,
        auction_max: 72,
        fixed_min: 24,
        fixed_max: 72,
      },
      dedupe_keys: ['item_id', 'listing_url'],
    },
    source_files: local.files,
    blockers: [...supa.blockers],
    summary,
    by_lane: byLane,
    hot_queue: hotQueue,
    backlog,
  };

  ensureDir(OUT_PATH);
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2), 'utf8');
  console.log(JSON.stringify({
    out_path: path.relative(ROOT, OUT_PATH),
    hot_queue: hotQueue.length,
    backlog: backlog.length,
    blockers: payload.blockers,
  }, null, 2));
}

main().catch((error) => {
  console.error(`BUILD_OUTCOME_ACCEL_FAILED: ${error.message}`);
  process.exit(1);
});
