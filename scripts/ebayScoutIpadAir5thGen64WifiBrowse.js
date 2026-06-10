#!/usr/bin/env node
/**
 * Lane #13 — read-only eBay Browse scout for iPad Air 5th Gen 64GB Wi-Fi.
 *
 * Scope guardrails:
 * - Only reads from eBay Browse API.
 * - Only writes JSON/CSV artifacts under data/scout/.
 * - Does not touch PS5, Switch, buying/payment logic, or landing pages.
 */
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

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
  'ipad air 5th gen 64gb wifi',
  'apple ipad air 5 64gb wi-fi',
  'ipad air m1 64gb wifi 2022'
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

function lower(text) {
  return String(text || '').toLowerCase();
}

function joinText(parts) {
  return parts.filter(Boolean).join('\n');
}

function normalizeAspectMap(item) {
  const aspectMap = new Map();
  for (const aspect of item?.localizedAspects || []) {
    const name = String(aspect?.name || '').trim().toLowerCase();
    const value = String(aspect?.value || '').trim();
    if (!name || !value) continue;
    if (!aspectMap.has(name)) aspectMap.set(name, []);
    aspectMap.get(name).push(value);
  }
  return aspectMap;
}

function getAspectValues(aspectMap, ...names) {
  const values = [];
  for (const name of names) {
    for (const value of aspectMap.get(String(name).toLowerCase()) || []) {
      values.push(value);
    }
  }
  return values;
}

function parseStorageGb(text) {
  const source = lower(text);
  const tbMatch = source.match(/\b(1|2)\s*tb\b/);
  if (tbMatch) return Number(tbMatch[1]) * 1024;
  const gbMatch = source.match(/\b(64|128|256|512)\s*gb\b/);
  if (gbMatch) return Number(gbMatch[1]);
  return null;
}

function extractStorageEvidence(texts, aspectMap) {
  const values = [];
  for (const text of texts) {
    const parsed = parseStorageGb(text);
    if (parsed !== null) values.push(parsed);
  }
  for (const value of getAspectValues(
    aspectMap,
    'storage capacity',
    'capacity',
    'model number',
    'manufacturer color',
    'model'
  )) {
    const parsed = parseStorageGb(value);
    if (parsed !== null) values.push(parsed);
  }
  const unique = [...new Set(values)];
  return {
    confirmed128: unique.includes(128),
    conflicting: unique.some((value) => value !== 128),
    seen: unique
  };
}

function extractUnlockEvidence(texts, aspectMap) {
  const hay = lower(joinText(texts));
  const aspectText = lower(getAspectValues(
    aspectMap,
    'lock status',
    'network',
    'model',
    'carrier',
    'contract'
  ).join(' | '));
  const all = `${hay}\n${aspectText}`;
  const confirmedUnlocked = /\bfactory\s*unlocked\b|\bunlocked\b|\bno\s*carrier\s*lock\b/.test(all);
  const lockedPatterns = [
    /\bcarrier\s*locked\b/,
    /\blocked\s+to\b/,
    /\bverizon\b/,
    /\bat&t\b|\batt\b/,
    /\bt[- ]?mobile\b|\btmobile\b/,
    /\bsprint\b/,
    /\bboost\b/,
    /\bcricket\b/,
    /\bxfinity\b/,
    /\bstraight\s*talk\b/,
    /\bmetro\s*pcs\b|\bmetro\b/,
    /\btracfone\b/
  ];
  return {
    confirmedUnlocked,
    conflicting: lockedPatterns.some((pattern) => pattern.test(all))
  };
}

function classifyCondition(conditionText) {
  const text = lower(conditionText);
  if (!text) return { allowedForClean: false, reject: false, ambiguous: true };
  if (/(for\s*parts|not\s*working|broken|defect|damaged)/.test(text)) {
    return { allowedForClean: false, reject: true, ambiguous: false };
  }
  if (/(used|pre-?owned|open\s*box|new\s*other|very\s*good|good|acceptable)/.test(text)) {
    return { allowedForClean: true, reject: false, ambiguous: false };
  }
  return { allowedForClean: false, reject: false, ambiguous: true };
}

const REJECT_PATTERNS = [
  { code: 'reject_pro_max', pattern: /\bpro\s*max\b/i },
  { code: 'reject_base_15', pattern: /\biphone\s*15\b(?!\s*pro\b)/i },
  { code: 'reject_15_plus', pattern: /\b15\s*plus\b|\biphone\s*15\s*\+\b/i },
  { code: 'reject_cracked', pattern: /\bcrack(?:ed)?\b|\bshattered\b/i },
  { code: 'reject_broken', pattern: /\bbroken\b|\bnot\s*working\b|\bfor\s*parts\b|\bparts\s*only\b|\brepair\b/i },
  { code: 'reject_icloud_locked', pattern: /\bicloud\s*lock(?:ed)?\b|\bactivation\s*lock\b|\bfind\s*my\s*iphone\b/i },
  { code: 'reject_mdm', pattern: /\bmdm\b|\bmobile\s*device\s*management\b/i },
  { code: 'reject_financed', pattern: /\bfinanced\b|\bfinance\b/ },
  { code: 'reject_bad_esn', pattern: /\bbad\s*esn\b|\bblacklisted\b/ },
  { code: 'reject_screen_replacement', pattern: /\bscreen\s*replacement\b|\breplaced\s*screen\b|\boem\s*screen\b|\baftermarket\s*screen\b/i },
  { code: 'reject_box_only', pattern: /\bbox\s*only\b|\bempty\s*box\b/i },
  { code: 'reject_lot_bundle', pattern: /\blot\b|\bbundle\b|\b2x\b|\bset\s+of\s+\d+\b/i },
  { code: 'reject_read_description', pattern: /\bread\b|read\s*description|see\s*description/i },
  { code: 'reject_poor_condition', pattern: /\bpoor\b|fair\s*condition|\bacceptable\b/i },
  { code: 'reject_crack_typo', pattern: /\bcrak\b|screen\s*crak/i },
  { code: 'reject_pro_plus_invalid', pattern: /\bpro\s*plus\b/i }
];

const CAUTION_PATTERNS = [
  { code: 'caution_refurbished', pattern: /refurbished|renewed/i },
  { code: 'caution_battery_health', pattern: /battery\s*health|\b\d{2}%\s*battery|battery\b/i },
  { code: 'caution_multi_variant', pattern: /all\s*colors|choose\s*color|select\s*color|multi.?variation/i }
];

function classifyItem(item) {
  const aspectMap = normalizeAspectMap(item);
  const aspectText = getAspectValues(
    aspectMap,
    'brand',
    'model',
    'series',
    'storage capacity',
    'internet connectivity',
    'network',
    'type',
    'mpn'
  ).join(' | ');

  const title = String(item.title || '');
  const condition = String(item.condition || '');
  const hay = lower(joinText([
    title,
    item.subtitle,
    item.shortDescription,
    item.description,
    condition,
    aspectText
  ]));

  const reasons = [];

  const rejectRules = [
    ['reject_broken', /\b(for\s*parts|not\s*working|broken|cracked|crack|shattered|damaged|repair|defective)\b/],
    ['reject_locked_or_mdm', /\b(icloud\s*locked|activation\s*lock|mdm|remote\s*management|locked)\b/],
    ['reject_accessory_only', /\b(box\s*only|empty\s*box|case\b|cover\b|keyboard|charger|cable|pencil|stylus|accessory\s*only|screen\s*protector)\b/],
    ['reject_lot_bundle', /\b(lot|bundle|2x|3x|set\s+of\s+\d+)\b/],
    ['reject_engraving', /\b(engraving|engraved|personalized|personalised)\b/],
    ['reject_wrong_family', /\b(ipad\s*pro|ipad\s*mini|ipad\s*10th|ipad\s*9th|ipad\s*8th|ipad\s*7th|ipad\s*6th|ipad\s*air\s*4|4th\s*gen)\b/],
    ['reject_cellular', /\b(cellular|celullar|celluar|celluler|5g|lte|verizon|at&t|att|t[- ]?mobile|sprint|unlocked)\b/]
  ];

  for (const [code, pattern] of rejectRules) {
    if (pattern.test(hay)) reasons.push(code);
  }

  const isIpad = /\bipad\b/.test(hay);
  const isAir = /\bair\b/.test(hay);
  const is5th = /\b5th\b|\b5th\s*gen(?:eration)?\b|\b2022\b|\bm1\b|\ba2588\b/.test(hay);
  const storage = parseStorageGb(hay);
  const wifi = /\bwi[- ]?fi\b|\bwifi\b|\ba2588\b/.test(hay);
  const conditionClass = classifyCondition(condition);

  if (!isIpad || !isAir || !is5th) reasons.push('reject_model_mismatch');
  if (storage !== null && storage !== 64) reasons.push('reject_storage_mismatch');
  if (conditionClass.reject) reasons.push('reject_condition');

  if (/\brefurbished\b/.test(hay)) reasons.push('reject_refurbished');
  if (/\b64\s*gb\b/.test(hay) && /\b(128|256|512)\s*gb\b/.test(hay)) reasons.push('reject_storage_multivariant');

  const rejectReasons = [...new Set(reasons.filter((r) => r.startsWith('reject_')))];
  if (rejectReasons.length > 0) {
    return { bucket: 'reject_candidate', reasons: rejectReasons };
  }

  const cautionReasons = [];
  if (storage === null) cautionReasons.push('caution_storage_ambiguous');
  if (!wifi) cautionReasons.push('caution_wifi_ambiguous');
  if (conditionClass.ambiguous) cautionReasons.push('caution_condition_ambiguous');

  if (isIpad && isAir && is5th && storage === 64 && wifi && conditionClass.allowedForClean) {
    return { bucket: 'clean_candidate', reasons: [] };
  }

  return { bucket: 'caution_candidate', reasons: [...new Set(cautionReasons)] };
}

async function getAccessToken(fetchImpl) {
  if (process.env.EBAY_OAUTH_TOKEN) {
    return {
      accessToken: process.env.EBAY_OAUTH_TOKEN,
      source: 'env_token'
    };
  }

  const clientId = process.env.EBAY_CLIENT_ID;
  const clientSecret = process.env.EBAY_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('Missing EBAY_CLIENT_ID/EBAY_CLIENT_SECRET and no EBAY_OAUTH_TOKEN fallback is set.');
  }

  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    scope: SCOPE
  });
  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`OAuth token request failed (${response.status}): ${text}`);
  }
  const data = JSON.parse(text);
  if (!data?.access_token) {
    throw new Error('OAuth token request succeeded but access_token was missing.');
  }
  return {
    accessToken: data.access_token,
    source: 'client_credentials'
  };
}

async function browseGet(fetchImpl, accessToken, url) {
  const response = await fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-EBAY-C-MARKETPLACE-ID': EBAY_MARKETPLACE,
      Accept: 'application/json'
    }
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`Browse API failed (${response.status}) for ${url}: ${text}`);
    error.status = response.status;
    error.url = url;
    error.body = text;
    throw error;
  }
  return JSON.parse(text);
}

async function searchItems(fetchImpl, accessToken) {
  const items = [];
  const seenLegacyIds = new Set();

  for (const query of SEARCH_QUERIES) {
    let offset = 0;
    while (items.length < MAX_ITEMS) {
      const url = new URL(`${API_BASE}/item_summary/search`);
      url.searchParams.set('q', query);
      url.searchParams.set('limit', String(SEARCH_LIMIT));
      url.searchParams.set('offset', String(offset));
      url.searchParams.set('fieldgroups', 'EXTENDED');

      const data = await browseGet(fetchImpl, accessToken, url.toString());
      const pageItems = Array.isArray(data?.itemSummaries) ? data.itemSummaries : [];
      if (!pageItems.length) break;

      for (const item of pageItems) {
        const legacyId = item.legacyItemId || legacyIdFromRestId(item.itemId);
        if (!legacyId || seenLegacyIds.has(legacyId)) continue;
        seenLegacyIds.add(legacyId);
        items.push(item);
        if (items.length >= MAX_ITEMS) break;
      }

      offset += pageItems.length;
      if (pageItems.length < SEARCH_LIMIT) break;
      await sleep(150);
    }

    if (items.length >= MAX_ITEMS) break;
  }

  return items;
}

async function fetchItemDetails(fetchImpl, accessToken, searchItemsList) {
  const detailedItems = [];
  for (const summary of searchItemsList) {
    const legacyItemId = summary.legacyItemId || legacyIdFromRestId(summary.itemId);
    if (!legacyItemId) continue;

    const url = new URL(`${API_BASE}/item/get_item_by_legacy_id`);
    url.searchParams.set('legacy_item_id', legacyItemId);
    url.searchParams.set('fieldgroups', 'PRODUCT');

    let detail;
    try {
      detail = await browseGet(fetchImpl, accessToken, url.toString());
    } catch (error) {
      const groupIdMatch = String(error.body || '').match(/item_group_id=([0-9]+)/i);
      if (groupIdMatch) {
        const groupUrl = new URL(`${API_BASE}/item/get_items_by_item_group`);
        groupUrl.searchParams.set('item_group_id', groupIdMatch[1]);
        try {
          const groupData = await browseGet(fetchImpl, accessToken, groupUrl.toString());
          const variants = Array.isArray(groupData?.items) ? groupData.items : [];
          if (variants.length > 0) {
            detail = variants
              .map((candidate) => ({
                candidate,
                score: scoreVariantCandidate(candidate)
              }))
              .sort((a, b) => b.score - a.score)[0]?.candidate;
          }
        } catch {
          detail = null;
        }
      }

      if (!detail) {
        detailedItems.push({
          ...summary,
          legacyItemId,
          title: summary.title,
          itemWebUrl: summary.itemWebUrl,
          condition: summary.condition,
          localizedAspects: [],
          _detailError: 'detail_fetch_failed'
        });
        continue;
      }
    }

    detailedItems.push({
      ...summary,
      ...detail,
      legacyItemId,
      title: detail.title || summary.title || '',
      itemWebUrl: detail.itemWebUrl || summary.itemWebUrl || '',
      condition: detail.condition || summary.condition || '',
      seller: detail.seller || summary.seller || {},
      price: detail.price || summary.price || {},
      buyingOptions: detail.buyingOptions || summary.buyingOptions || [],
      localizedAspects: detail.localizedAspects || [],
      shortDescription: detail.shortDescription || summary.shortDescription || '',
      subtitle: detail.subtitle || summary.subtitle || ''
    });
    await sleep(75);
  }
  return detailedItems;
}

function scoreVariantCandidate(item) {
  const aspectMap = normalizeAspectMap(item);
  const text = joinText([
    item.title,
    item.subtitle,
    item.shortDescription,
    item.condition,
    getAspectValues(aspectMap, 'storage capacity', 'capacity', 'lock status', 'carrier', 'network').join(' | ')
  ]);
  let score = 0;
  if (/\biphone\s*15\s*pro\b/i.test(text) && !/\bpro\s*max\b/i.test(text)) score += 5;
  if (/\b128\s*gb\b/i.test(text)) score += 3;
  if (/\bunlocked\b/i.test(text)) score += 3;
  if (/\bpro\s*max\b|\b15\s*plus\b|\biphone\s*15\b(?!\s*pro\b)/i.test(text)) score -= 5;
  return score;
}

function normalizeRow(item) {
  const classification = classifyItem(item);
  const reasonList = item._detailError
    ? [...classification.reasons, item._detailError]
    : classification.reasons;
  return {
    item_id: item.itemId || '',
    legacy_item_id: item.legacyItemId || legacyIdFromRestId(item.itemId),
    title: item.title || '',
    condition: item.condition || '',
    price_value: item.price?.value || '',
    price_currency: item.price?.currency || '',
    seller_username: item.seller?.username || '',
    seller_feedback_score: item.seller?.feedbackScore || '',
    seller_feedback_percentage: item.seller?.feedbackPercentage || '',
    buying_options: Array.isArray(item.buyingOptions) ? item.buyingOptions.join('|') : '',
    item_url: item.itemWebUrl || '',
    bucket: classification.bucket,
    reasons: reasonList.join('|')
  };
}

function summarizeReasons(rows) {
  const counts = {};
  for (const row of rows) {
    for (const reason of String(row.reasons || '').split('|').filter(Boolean)) {
      counts[reason] = (counts[reason] || 0) + 1;
    }
  }
  return counts;
}

async function main() {
  ensureDir(OUT_DIR);
  const fetchImpl = globalThis.fetch
    ? globalThis.fetch.bind(globalThis)
    : (await import('node-fetch')).default;
  const auth = await getAccessToken(fetchImpl);
  const summaries = await searchItems(fetchImpl, auth.accessToken);
  const details = await fetchItemDetails(fetchImpl, auth.accessToken, summaries);
  const rows = details.map(normalizeRow);

  const counts = {
    found: rows.length,
    clean: rows.filter((row) => row.bucket === 'clean_candidate').length,
    caution: rows.filter((row) => row.bucket === 'caution_candidate').length,
    reject: rows.filter((row) => row.bucket === 'reject_candidate').length
  };
  const reasonCounts = summarizeReasons(rows);
  const stamp = timestamp();
  const jsonPath = path.join(OUT_DIR, `lane13-ipad-air-5th-64gb-wifi-${stamp}.json`);
  const csvPath = path.join(OUT_DIR, `lane13-ipad-air-5th-64gb-wifi-${stamp}.csv`);

  fs.writeFileSync(jsonPath, JSON.stringify({
    lane: 'ipad_air_5th_gen_64gb_wifi',
    lane_number: 13,
    query_family: SEARCH_QUERIES,
    generated_at: new Date().toISOString(),
    marketplace: EBAY_MARKETPLACE,
    ebay_env: EBAY_ENV,
    auth_source: auth.source,
    counts,
    reason_counts: reasonCounts,
    rows
  }, null, 2), 'utf8');
  writeCsv(csvPath, rows);

  console.log(JSON.stringify({
    status: 'ok',
    auth_source: auth.source,
    out_json: path.relative(process.cwd(), jsonPath),
    out_csv: path.relative(process.cwd(), csvPath),
    found: counts.found,
    clean: counts.clean,
    caution: counts.caution,
    reject: counts.reject,
    reason_counts: reasonCounts
  }, null, 2));
}

main().catch((error) => {
  console.error(`RUN_FAILED: ${error.message}`);
  process.exitCode = 1;
});
