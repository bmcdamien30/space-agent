#!/usr/bin/env node
/**
 * Lane #9 — read-only eBay Browse scout for Xbox Series X.
 *
 * Scope:
 * - Reads eBay Browse API only
 * - Writes local JSON/CSV under data/scout/
 * - No Supabase writes
 * - No buying/payment actions
 */
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import fetch from 'node-fetch';

try { dotenv.config(); } catch {}

const EBAY_ENV = process.env.EBAY_ENV === 'sandbox' ? 'sandbox' : 'production';
const EBAY_MARKETPLACE = process.env.EBAY_MARKETPLACE || 'EBAY_US';

const TOKEN_URL = EBAY_ENV === 'sandbox'
  ? 'https://api.sandbox.ebay.com/identity/v1/oauth2/token'
  : 'https://api.ebay.com/identity/v1/oauth2/token';

const API_BASE = EBAY_ENV === 'sandbox'
  ? 'https://api.sandbox.ebay.com/buy/browse/v1'
  : 'https://api.ebay.com/buy/browse/v1';

const OUT_DIR = path.join(process.cwd(), 'data', 'scout');

const SEARCH_QUERIES = [
  'xbox series x console',
  'microsoft xbox series x 1tb',
  'xbox series x 1tb console'
];

const SEARCH_LIMIT = 50;
const MAX_ITEMS = 150;
const SCOPE = 'https://api.ebay.com/oauth/api_scope';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return [
    d.getFullYear(),
    pad(d.getMonth() + 1),
    pad(d.getDate())
  ].join('') + '_' + [
    pad(d.getHours()),
    pad(d.getMinutes()),
    pad(d.getSeconds())
  ].join('');
}

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function writeCsv(filePath, rows) {
  const headers = [
    'item_id',
    'legacy_item_id',
    'title',
    'condition',
    'price_value',
    'price_currency',
    'seller_username',
    'seller_feedback_score',
    'seller_feedback_percentage',
    'buying_options',
    'item_url',
    'bucket',
    'reasons'
  ];

  const lines = [headers.join(',')];

  for (const row of rows) {
    lines.push(headers.map((header) => csvEscape(row[header])).join(','));
  }

  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function legacyIdFromRestId(itemId) {
  const match = String(itemId || '').match(/v1\|(\d+)\|/i);
  return match ? match[1] : '';
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

function aspectText(item) {
  return (item.localizedAspects || [])
    .map(a => `${a.name || ''}:${a.value || ''}`)
    .join(' | ');
}

const REJECT_PATTERNS = [
  ['reject_xbox_series_s', /\bxbox\s+series\s+s\b|\bseries\s+s\b/i],
  ['reject_xbox_one_family', /\bxbox\s+one\b|\bxbox\s+one\s+x\b|\bxbox\s+one\s+s\b/i],
  ['reject_xbox_360_original', /\bxbox\s+360\b|\boriginal\s+xbox\b/i],

  ['reject_controller_only', /controller only|controllers only|wireless controller|elite controller|replacement controller|controller set|gamepad only/i],
  ['reject_game_only', /game only|disc only|digital code|download code|\bgame\b|\bdisc\b.*only/i],
  ['reject_box_only', /box only|empty box|retail box only|packaging only/i],
  ['reject_accessory_only', /stand only|skin only|case only|cover only|cooling fan|expansion card only|storage expansion only|headset only|charger only|cable only|power cord only|hdmi cable only|accessories only|accessory lot/i],

  ['reject_parts_repair', /for parts|parts only|parts\s*\/\s*repair|repair|not working|broken|defective|faulty|as[- ]?is|no power/i],
  ['reject_ban_issue', /console banned|account banned|banned console|network banned|xbox live banned/i],
  ['reject_hdmi_issue', /hdmi issue|bad hdmi|hdmi port|no display|display issue/i],
  ['reject_disc_drive_issue', /disc drive issue|bad disc drive|drive not working|won'?t read discs|does not read discs/i],
  ['reject_read_description', /\bread\b|read description|see description|see desc/i],
  ['reject_lot_bundle', /\blot\b|\bbundle\b|\b2x\b|\bset of \d+\b/i]
];

const CAUTION_PATTERNS = [
  ['caution_console_only', /console only/i],
  ['caution_no_controller', /no controller|controller not included|without controller/i],
  ['caution_no_cables', /no cables|cables not included|no power cord|no hdmi|without cables/i],
  ['caution_refurbished', /refurbished|renewed/i],
  ['caution_open_box', /open box/i],
  ['caution_cosmetic_wear', /scratch|scratches|scuff|scuffs|dent|dents|ding|dings|wear|worn/i],
  ['caution_photo_review', /check photos|see photos|see pictures|look at photos|photos show/i]
];

function classifyItem(item) {
  const combined = [
    item.title,
    item.shortDescription,
    item.subtitle,
    item.condition,
    aspectText(item)
  ].filter(Boolean).join('\n');

  const reasons = [];
  const cautions = [];

  const looksLikeXboxSeriesX =
    /\bxbox\s+series\s+x\b/i.test(combined) ||
    /\bmicrosoft\s+xbox\s+series\s+x\b/i.test(combined);

  if (!looksLikeXboxSeriesX) reasons.push('reject_not_xbox_series_x');

  for (const [code, rx] of REJECT_PATTERNS) {
    if (rx.test(combined)) reasons.push(code);
  }

  for (const [code, rx] of CAUTION_PATTERNS) {
    if (rx.test(combined)) cautions.push(code);
  }

  const condition = String(item.condition || '');
  if (/for parts|not working|broken/i.test(condition)) {
    reasons.push('reject_bad_condition');
  }

  const uniqueReasons = unique(reasons);
  const uniqueCautions = unique(cautions);

  let bucket = 'reject_candidate';
  if (looksLikeXboxSeriesX && uniqueReasons.length === 0) {
    bucket = uniqueCautions.length ? 'caution_candidate' : 'clean_candidate';
  }

  return {
    bucket,
    reasons: bucket === 'reject_candidate' ? uniqueReasons : uniqueCautions,
    diagnostics: {
      looksLikeXboxSeriesX
    }
  };
}


function listingTypeFromBuyingOptions(options) {
  const arr = Array.isArray(options)
    ? options
    : String(options || '').split(/[|,]/).map((x) => x.trim()).filter(Boolean);

  if (arr.includes('AUCTION')) return 'auction';
  if (arr.includes('FIXED_PRICE') || arr.includes('BEST_OFFER')) return 'fixed_price';
  return '';
}

function hoursToEndFromItemEndDate(endTime) {
  if (!endTime) return null;
  const hours = (new Date(endTime).getTime() - Date.now()) / 3600000;
  return Number.isFinite(hours) ? Number(hours.toFixed(2)) : null;
}



function xboxAccessoryRejectReason(title) {
  const t = String(title || '').toLowerCase();

  const hardRejects = [
    ['reject_dust_cover_accessory', /\bdust\s*cover\b|\bprotective\s*cover\b/],
    ['reject_storage_expansion_card', /\bstorage\s*expansion\s*card\b|\bexpansion\s*card\b|\bwd_black\b|\bwd black\b|\bseagate\b/],
    ['reject_skin_decal_accessory', /\bdecal\b|\bskin\s*set\b|\bconsole\s*skin\b/],
    ['reject_mini_fridge', /\bmini\s*fridge\b/],
    ['reject_racing_wheel_accessory', /\bracing\s*wheel\b|\bthrustmaster\b|\bferrari\s*458\b/],
    ['reject_controller_only_timing_guard', /\b(controller|gamepad)\b/],
    ['reject_remote_accessory', /\bremote\b/],
    ['reject_cable_only_accessory', /\bcable\s*only\b|\bcables\s*only\b/]
  ];

  const hasConsoleSignal = /\b(console|system|home console|gaming console|1tb console|1 tb console|rrt-00001|1889)\b/.test(t);

  for (const [reason, rx] of hardRejects) {
    if (!rx.test(t)) continue;

    if (reason === 'reject_controller_only_timing_guard' && hasConsoleSignal) {
      continue;
    }

    return reason;
  }

  return null;
}

function isXboxControllerOnlyTitle(title) {
  const t = String(title || '').toLowerCase();
  const hasController = /\b(controller|gamepad)\b/.test(t);
  const hasConsoleSignal = /\b(console|system|1tb|1 tb|ssd)\b/.test(t);
  return hasController && !hasConsoleSignal;
}

function rowFromItem(item, classification) {
  const endTime = item.itemEndDate || null;
  const hoursToEnd = hoursToEndFromItemEndDate(endTime);
  const listingType = listingTypeFromBuyingOptions(item.buyingOptions);
  const guardedClassification = {
    ...classification,
    reasons: Array.isArray(classification.reasons) ? [...classification.reasons] : []
  };

  if (isXboxControllerOnlyTitle(item.title || '')) {
    guardedClassification.bucket = 'reject_candidate';
    guardedClassification.reasons = Array.from(new Set([
      ...guardedClassification.reasons,
      'reject_controller_only_timing_guard'
    ]));
  }

  const accessoryRejectReason = xboxAccessoryRejectReason(item.title || '');
  if (accessoryRejectReason) {
    guardedClassification.bucket = 'reject_candidate';
    guardedClassification.reasons = Array.from(new Set([
      ...guardedClassification.reasons,
      accessoryRejectReason
    ]));
  }

  return {
    item_id: item.itemId || '',
    legacy_item_id: legacyIdFromRestId(item.itemId),
    title: item.title || '',
    condition: item.condition || '',
    price_value: item.price?.value || item.currentBidPrice?.value || '',
    price_currency: item.price?.currency || item.currentBidPrice?.currency || '',
    seller_username: item.seller?.username || '',
    seller_feedback_score: item.seller?.feedbackScore || '',
    seller_feedback_percentage: item.seller?.feedbackPercentage || '',
    buying_options: Array.isArray(item.buyingOptions) ? item.buyingOptions.join('|') : '',
    listing_type: listingType,
    end_time: endTime,
    hours_to_end: hoursToEnd,
    item_url: item.itemWebUrl || '',
    bucket: guardedClassification.bucket,
    reasons: guardedClassification.reasons.join('|'),
    diagnostics: guardedClassification.diagnostics || classification.diagnostics
  };
}

async function getAccessToken() {
  const clientId =
    process.env.EBAY_CLIENT_ID ||
    process.env.EBAY_APP_ID ||
    process.env.EBAY_APPID ||
    '';

  const clientSecret =
    process.env.EBAY_CLIENT_SECRET ||
    process.env.EBAY_CERT_ID ||
    process.env.EBAY_CERTID ||
    '';

  if (!clientId || !clientSecret) {
    throw new Error('missing_ebay_client_credentials');
  }

  const auth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const resp = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      scope: SCOPE
    }).toString()
  });

  const text = await resp.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }

  if (!resp.ok || !data.access_token) {
    throw new Error(`token_failed:${resp.status}:${text}`);
  }

  return data.access_token;
}

async function searchItems(token) {
  const seen = new Set();
  const items = [];
  const passes = [
    { name: 'auction', filter: 'buyingOptions:{AUCTION}' },
    { name: 'general', filter: null }
  ];

  for (const query of SEARCH_QUERIES) {
    for (const pass of passes) {
      let offset = 0;

      while (items.length < MAX_ITEMS) {
        const url = new URL(`${API_BASE}/item_summary/search`);
        url.searchParams.set('q', query);
        url.searchParams.set('limit', String(SEARCH_LIMIT));
        url.searchParams.set('offset', String(offset));
        url.searchParams.set('fieldgroups', 'EXTENDED');
        url.searchParams.set('sort', 'endingSoonest');
        if (pass.filter) url.searchParams.set('filter', pass.filter);

        const resp = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            'X-EBAY-C-MARKETPLACE-ID': EBAY_MARKETPLACE
          }
        });

        const text = await resp.text();
        let data = null;
        try { data = JSON.parse(text); } catch { data = { raw: text }; }

        if (!resp.ok) {
          throw new Error(`search_failed:${resp.status}:${text}`);
        }

        const pageItems = data.itemSummaries || [];

        for (const item of pageItems) {
          if (!item.itemId || seen.has(item.itemId)) continue;
          seen.add(item.itemId);
          items.push(item);
          if (items.length >= MAX_ITEMS) break;
        }

        if (pageItems.length < SEARCH_LIMIT) break;
        offset += SEARCH_LIMIT;
        await sleep(150);
      }

      if (items.length >= MAX_ITEMS) break;
    }

    if (items.length >= MAX_ITEMS) break;
  }

  return items;
}

async function main() {
  ensureDir(OUT_DIR);

  const token = await getAccessToken();
  const items = await searchItems(token);

  const rows = items.map((item) => {
    const classification = classifyItem(item);
    return rowFromItem(item, classification);
  });

  const counts = rows.reduce((acc, row) => {
    acc[row.bucket] = (acc[row.bucket] || 0) + 1;
    return acc;
  }, {});

  const reasonCounts = {};
  for (const row of rows) {
    for (const reason of String(row.reasons || '').split('|').filter(Boolean)) {
      reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
    }
  }

  const stamp = timestamp();
  const jsonPath = path.join(OUT_DIR, `lane9-xboxseriesx-${stamp}.json`);
  const csvPath = path.join(OUT_DIR, `lane9-xboxseriesx-${stamp}.csv`);

  fs.writeFileSync(jsonPath, JSON.stringify({
    lane: 9,
    lane_key: 'xbox_series_x',
    label: 'Xbox Series X',
    generated_at: new Date().toISOString(),
    query_family: SEARCH_QUERIES,
    found: rows.length,
    clean: counts.clean_candidate || 0,
    caution: counts.caution_candidate || 0,
    reject: counts.reject_candidate || 0,
    reason_counts: reasonCounts,
    rows
  }, null, 2), 'utf8');

  writeCsv(csvPath, rows);

  console.log(JSON.stringify({
    status: 'ok',
    auth_source: 'client_credentials',
    out_json: path.relative(process.cwd(), jsonPath),
    out_csv: path.relative(process.cwd(), csvPath),
    found: rows.length,
    clean: counts.clean_candidate || 0,
    caution: counts.caution_candidate || 0,
    reject: counts.reject_candidate || 0,
    reason_counts: reasonCounts
  }, null, 2));
}

main().catch((err) => {
  console.error(JSON.stringify({
    status: 'error',
    message: err.message
  }, null, 2));
  process.exit(1);
});
