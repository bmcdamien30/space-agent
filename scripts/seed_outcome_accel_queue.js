#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import dotenv from 'dotenv';
import fetch from 'node-fetch';

try { dotenv.config(); } catch {}

const ROOT = process.cwd();
const QUEUE_PATH = process.env.OUTCOME_ACCEL_QUEUE_PATH || path.join(ROOT, 'data', 'outcome_accel_queue_latest.json');
const OUT_PATH = path.join(ROOT, 'data', 'outcome_accel_seed_report_latest.json');
const SUPABASE_URL = process.env.SUPABASE_URL?.replace(/\/+$/, '') || '';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE || '';
const APPLY = process.argv.includes('--apply');
const ALLOW_OBSERVATION_ONLY = process.env.OUTCOME_SEED_ALLOW_OBSERVATION_ONLY === '1';
const REQUIRE_DECISION_ID = !ALLOW_OBSERVATION_ONLY;
const GLOBAL_MAX = Number((process.argv.find((arg) => arg.startsWith('--global-max=')) || '').split('=')[1] || 25);
const PER_LANE_MAX = Number((process.argv.find((arg) => arg.startsWith('--per-lane-max=')) || '').split('=')[1] || 10);

function canonicalItemId(raw, listingUrl) {
  const text = String(raw || '').trim();
  const direct = text.match(/^(\d{9,20})$/);
  if (direct) return direct[1];
  const rest = text.match(/v1\|(\d{9,20})\|/i);
  if (rest) return rest[1];
  const fromUrl = String(listingUrl || '').match(/\/itm\/(\d{9,20})/i) || String(listingUrl || '').match(/(\d{9,20})/);
  return fromUrl?.[1] || '';
}

async function sbase(pathname, opts = {}) {
  const resp = await fetch(`${SUPABASE_URL}${pathname}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      ...(opts.headers || {}),
    },
  });
  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: resp.ok, status: resp.status, data, text };
}

async function fetchLiveSets() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return {
      activeIds: new Set(),
      resolvedIds: new Set(),
      blocker: 'missing_supabase_env',
    };
  }

  const [trackingRes, outcomesRes, decisionsRes] = await Promise.all([
    sbase('/rest/v1/shadow_tracking?select=item_id,listing_url,status'),
    sbase('/rest/v1/outcomes?select=decision_id'),
    sbase('/rest/v1/decisions?select=id,item_id,listing_url'),
  ]);
  if (!trackingRes.ok || !outcomesRes.ok || !decisionsRes.ok) {
    return {
      activeIds: new Set(),
      resolvedIds: new Set(),
      blocker: 'supabase_fetch_failed',
    };
  }

  const activeIds = new Set();
  for (const row of trackingRes.data || []) {
    const status = String(row.status || '');
    if (!['watching', 'sold', 'ended', 'skipped_untrackable'].includes(status)) continue;
    const itemId = canonicalItemId(row.item_id, row.listing_url);
    if (itemId) activeIds.add(itemId);
  }

  const decisionById = new Map((decisionsRes.data || []).map((row) => [row.id, row]));
  const resolvedIds = new Set();
  for (const row of outcomesRes.data || []) {
    const decision = decisionById.get(row.decision_id);
    const itemId = decision ? canonicalItemId(decision.item_id, decision.listing_url) : '';
    if (itemId) resolvedIds.add(itemId);
  }

  return { activeIds, resolvedIds, blocker: null };
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

async function insertRows(rows) {
  const body = rows
    .map((row) => {
      const itemId = canonicalItemId(row.item_id, row.listing_url);
      const listingUrl = String(row.listing_url || '').trim();
      const lane = String(row.lane || '').trim();

      if (!itemId) return null;
      if (itemId === '123456789012') return null;
      if (!/^https?:\/\/www\.ebay\.com\/itm\//i.test(listingUrl)) return null;
      if (!lane) return null;

      return {
        decision_id: row.decision_id || null,
        trace_id: row.trace_id || randomUUID(),
        listing_url: listingUrl,
        item_id: itemId,
        lane,
        status: 'watching',
      };
    })
    .filter(Boolean);

  if (!body.length) return 0;

  const res = await sbase('/rest/v1/shadow_tracking', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`shadow_tracking_insert_failed:${res.status}:${res.text}`);
  return Array.isArray(res.data) ? res.data.length : 0;
}

async function main() {
  if (!fs.existsSync(QUEUE_PATH)) {
    throw new Error(`queue_file_missing:${QUEUE_PATH}`);
  }
  const queue = JSON.parse(fs.readFileSync(QUEUE_PATH, 'utf8'));
  const hotQueue = Array.isArray(queue.hot_queue) ? queue.hot_queue : [];
  const live = await fetchLiveSets();
  const perLaneUsed = new Map();
  const selectedRows = [];
  let skippedDupTracking = 0;
  let skippedExistingOutcome = 0;
  let skippedNoDecisionId = 0;
  let invalidRows = 0;

  for (const row of hotQueue) {
    if (selectedRows.length >= GLOBAL_MAX) break;
    const laneUsed = perLaneUsed.get(row.lane) || 0;
    if (laneUsed >= PER_LANE_MAX) continue;
    const itemId = canonicalItemId(row.item_id, row.listing_url);
    if (!itemId || !/^https?:\/\//i.test(String(row.listing_url || ''))) {
      invalidRows++;
      continue;
    }
    if (live.activeIds.has(itemId)) {
      skippedDupTracking++;
      continue;
    }
    if (live.resolvedIds.has(itemId)) {
      skippedExistingOutcome++;
      continue;
    }
    const decisionId = row.decision_id || row.decisionId || null;
    const traceId = row.trace_id || row.traceId || null;
    if (REQUIRE_DECISION_ID && !decisionId) {
      skippedNoDecisionId++;
      row.insert_status = 'OUTCOME_INELIGIBLE_NO_DECISION_ID';
      continue;
    }
    selectedRows.push({
      lane: row.lane,
      decision_id: decisionId,
      trace_id: traceId,
      item_id: itemId,
      listing_url: row.listing_url,
      priority_score: row.priority_score,
      listing_type: row.listing_type,
      end_time: row.end_time,
      hours_to_end: row.hours_to_end,
      insert_status: 'selected',
    });
    perLaneUsed.set(row.lane, laneUsed + 1);
  }

  let inserted = 0;
  let applyBlocker = live.blocker;
  if (APPLY && !applyBlocker) {
    inserted = await insertRows(selectedRows);
  }

  const byLane = {};
  for (const row of selectedRows) {
    if (!byLane[row.lane]) byLane[row.lane] = { selected: 0, inserted: 0 };
    byLane[row.lane].selected++;
  }
  if (inserted > 0) {
    for (const lane of Object.keys(byLane)) {
      byLane[lane].inserted = byLane[lane].selected;
    }
  }

  const payload = {
    generated_at: new Date().toISOString(),
    mode: APPLY ? 'apply' : 'dry_run',
    input_queue_file: path.relative(ROOT, QUEUE_PATH),
    limits: {
      global_max: GLOBAL_MAX,
      per_lane_max: PER_LANE_MAX,
    },
    summary: {
      hot_queue_rows: hotQueue.length,
      rows_selected: selectedRows.length,
      rows_skipped_duplicate_tracking: skippedDupTracking,
      rows_skipped_existing_outcome: skippedExistingOutcome,
      rows_skipped_no_decision_id: skippedNoDecisionId,
      rows_invalid: invalidRows,
      rows_inserted: inserted,
    },
    by_lane: byLane,
    guardrails: {
      require_decision_id: REQUIRE_DECISION_ID,
      allow_observation_only: ALLOW_OBSERVATION_ONLY,
      rule: 'No decision_id, no outcome-eligible tracking seed',
    },
    blocker: applyBlocker,
    selected_rows: selectedRows,
  };

  ensureDir(OUT_PATH);
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2), 'utf8');
  console.log(JSON.stringify({
    out_path: path.relative(ROOT, OUT_PATH),
    mode: payload.mode,
    rows_selected: selectedRows.length,
    rows_inserted: inserted,
    blocker: applyBlocker,
  }, null, 2));
}

main().catch((error) => {
  console.error(`SEED_OUTCOME_ACCEL_FAILED: ${error.message}`);
  process.exit(1);
});
