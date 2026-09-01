#!/usr/bin/env node
const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");
const { randomUUID } = require("crypto");
const { resolveEbayGetItem } = require("../outcomes/ebayTradingGetItem.cjs");

const PORT = Number(process.env.GARNETT_VERIFY_API_PORT || 8791);

const BETA_PERSISTENCE_ENABLED =
  /^(1|true|yes)$/i.test(String(process.env.GARNETT_BETA_PERSISTENCE_ENABLED || ""));



function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1).trim().replace(/^['"]|['"]$/g, "");
    if (!process.env[k]) process.env[k] = v;
  }
}
loadEnvFile(".env");
loadEnvFile(".env.local");

function supabaseKey() {
  return process.env.SUPABASE_SERVICE_ROLE ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.SUPABASE_KEY ||
    "";
}

function ebayItemIdFrom(value) {
  const s = String(value || "");
  const m = s.match(/\/itm\/(\d{9,15})/) || s.match(/\b(\d{9,15})\b/);
  return m ? m[1] : null;
}


function canonicalizeEbayListingUrl(value) {
  const raw = String(value || "").trim();

  if (!raw) {
    return {
      ok: false,
      error: "LISTING_URL_MISSING",
      url: null,
      item_id: null
    };
  }

  let parsed;

  try {
    parsed = new URL(raw);
  } catch {
    return {
      ok: false,
      error: "LISTING_URL_INVALID",
      url: null,
      item_id: null
    };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      error: "LISTING_URL_REQUIRES_HTTPS",
      url: null,
      item_id: null
    };
  }

  const hostname =
    String(parsed.hostname || "")
      .toLowerCase()
      .replace(/\.$/, "");

  const recognizedEbayHost =
    hostname === "ebay.com" ||
    hostname.endsWith(".ebay.com");

  if (!recognizedEbayHost) {
    return {
      ok: false,
      error: "LISTING_HOST_NOT_ALLOWED",
      url: null,
      item_id: null
    };
  }

  /*
    Accept both common forms:

      /itm/206178271085
      /itm/some-title/206178271085

    Then collapse them to one canonical identity URL.
  */
  const match =
    parsed.pathname.match(
      /\/itm\/(?:[^/]+\/)?(\d{9,15})(?:\/|$)/i
    );

  if (!match) {
    return {
      ok: false,
      error: "EBAY_ITEM_ID_MISSING",
      url: null,
      item_id: null
    };
  }

  const itemId = match[1];

  return {
    ok: true,
    error: null,
    item_id: itemId,
    url: `https://www.ebay.com/itm/${itemId}`
  };
}

function resolveListingIdentity(input = {}) {
  const rawUrl = String(input.listing_url || "").trim();

  if (!rawUrl) {
    return {
      ok: true,
      error: null,
      url: "",
      item_id: null,
      supplied_item_id: null
    };
  }

  const canonical = canonicalizeEbayListingUrl(rawUrl);

  if (!canonical.ok) {
    return {
      ...canonical,
      supplied_item_id: null
    };
  }

  const suppliedItemId = ebayItemIdFrom(input.item_id);

  if (suppliedItemId && suppliedItemId !== canonical.item_id) {
    return {
      ok: false,
      error: "LISTING_ITEM_ID_MISMATCH",
      url: canonical.url,
      item_id: canonical.item_id,
      supplied_item_id: suppliedItemId
    };
  }

  return {
    ok: true,
    error: null,
    url: canonical.url,
    item_id: canonical.item_id,
    supplied_item_id: suppliedItemId || null
  };
}


async function inspectEbayListingEvidence(
  itemId,
  { resolveListing = resolveEbayGetItem } = {}
) {
  const evidence = await resolveListing(itemId);

  const structureValid =
    evidence?.structure_valid === true;

  const identityMatched =
    structureValid &&
    String(evidence?.item_id || "") === String(itemId);

  const authoritativeCurrentListing =
    evidence?.authoritative_current_listing === true;

  /*
    For a CURRENT BUY decision, only an authoritative ACTIVE
    listing satisfies listing-evidence sufficiency.

    Completed/Ended evidence may be authoritative historical
    evidence, but it must not make an unavailable listing
    eligible for a current PASS/FAIL purchase verdict.
  */
  const verifiedForCurrentPurchase =
    identityMatched &&
    authoritativeCurrentListing &&
    evidence?.status === "ACTIVE_CONFIRMED";

  return {
    source: "ebay_trading_getitem",
    evidence_domain: "listing",

    resolver_version:
      evidence?.resolver_version || null,

    item_id: itemId,

    structure_valid: structureValid,
    identity_matched: identityMatched,
    authoritative_current_listing:
      authoritativeCurrentListing,

    verified_for_current_purchase:
      verifiedForCurrentPurchase,

    current_purchase_eligible:
      verifiedForCurrentPurchase,

    status:
      evidence?.status || "UNKNOWN",

    listing_status:
      evidence?.listing_status || null,

    quantity_sold:
      Number.isInteger(evidence?.quantity_sold)
        ? evidence.quantity_sold
        : null,

    current_price:
      Number.isFinite(evidence?.current_price)
        ? evidence.current_price
        : null,

    currency:
      evidence?.currency || null,

    end_time:
      evidence?.end_time || null,

    authoritative_terminal:
      evidence?.authoritative_terminal === true,

    authoritative_sold:
      evidence?.authoritative_sold === true,

    outcome_status:
      evidence?.outcome_status || null,

    http_status:
      evidence?.http_status ?? null,

    response_sha256:
      evidence?.response_sha256 || null,

    error:
      evidence?.error || null
  };
}


async function sbase(pathname, options = {}) {
  const key = supabaseKey();
  if (!process.env.SUPABASE_URL || !key) {
    return { ok: false, status: 0, data: "MISSING_SUPABASE_ENV" };
  }

  const resp = await fetch(`${process.env.SUPABASE_URL}${pathname}`, {
    ...options,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(options.headers || {})
    }
  });

  const text = await resp.text();
  let data = text;
  try { data = JSON.parse(text); } catch {}
  return { ok: resp.ok, status: resp.status, data };
}

// Authoritative transactional decision writer function via isolated PG-RPC
async function persistDecisionReceipt(input, response) {
  const listingUrl = String(input.listing_url || response.normalized_item?.listing_url || "").trim();
  const itemId = ebayItemIdFrom(input.item_id) || ebayItemIdFrom(listingUrl);
  const lane = response.lane || detectLane(input);
  const traceId = input.trace_id || randomUUID();
  const title = input.title || response.normalized_item?.title || null;
  const buyPrice = Number(input.buy_price ?? input.price ?? input.asking_price);
  const marketPrice = Number(response.fair_range?.high ?? response.fair_range?.low ?? response.max_safe_buy?.amount);

  // GATEWAY HARD RULE: Never call the database unless both identity parameters are fully qualified
  if (!listingUrl || !itemId || !lane || lane === "unknown" || lane === null || itemId === null) {
    return {
      decision_receipt_id: null,
      outcome_tracking_id: null,
      persistence_error: "REFUSE_UNRESOLVED_IDENTITY",
      persistence_detail: "Cannot create an authoritative decision row without canonical lane and item_id metrics."
    };
  }

  // Packaging payload precisely for PG RPC
  const payload = {
    p_decision_id: randomUUID(),
    p_lane: lane,
    p_item_id: itemId,
    p_listing_url: listingUrl,
    p_title: title,
    p_buy_price: Number.isFinite(buyPrice) ? buyPrice : null,
    p_market_price: Number.isFinite(marketPrice) ? marketPrice : null,
    p_verdict: response.verdict,
    p_confidence: response.confidence,
    p_trace_id: traceId,
    p_reason: Array.isArray(response.risk_flags) ? response.risk_flags.join("; ") : null,
    p_raw_response_json: response,
    p_context_json: {
      api: "verifyListingApiV0",
      intake_mode: response.normalized_item?.intake_mode || null
    }
  };

  const rpcCall = await sbase("/rest/v1/rpc/persist_intake_decision_with_tracking", {
    method: "POST",
    body: JSON.stringify(payload)
  });

  if (!rpcCall.ok) {
    return {
      decision_receipt_id: null,
      outcome_tracking_id: null,
      persistence_error: `transaction_rpc_failed_${rpcCall.status}`,
      persistence_detail: rpcCall.data
    };
  }

  return {
    decision_record_id: rpcCall.data.decision_id || null,
    decision_receipt_id: null,
    outcome_tracking_id: rpcCall.data.shadow_tracking_id || null,
    persistence_error: null
  };
}


function latestQueueFile() {
  const dir = "data/queues";
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir)
    .filter(f => /^clean_decision_queue_.*\.json$/.test(f))
    .map(f => path.join(dir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return files[0] || null;
}

function loadQueueRows() {
  const file = latestQueueFile();
  if (!file) return { file: null, rows: [] };

  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  let rows = [];

  if (Array.isArray(raw)) rows = raw;
  else if (Array.isArray(raw.rows)) rows = raw.rows;
  else if (Array.isArray(raw.items)) rows = raw.items;
  else if (Array.isArray(raw.queue)) rows = raw.queue;
  else if (Array.isArray(raw.clean_rows)) rows = raw.clean_rows;

  return { file, rows };
}

function detectLane(input) {
  const knownLanes = new Set([
    "samsung_galaxy_s24_ultra_256_unlocked",
    "samsung_galaxy_s23_ultra_256_unlocked",
    "iphone_15_pro_128_unlocked",
    "iphone_14_pro_128_unlocked",
    "ps5_slim_disc_1tb",
    "ps5_disc",
    "nintendo_switch_2_console",
    "switch_oled",
    "xbox_series_x",
    "steam_deck_oled_1tb",
    "steam_deck_oled_512gb",
    "steam_deck_lcd_512gb",
    "ipad_air_5th_gen_64gb_wifi",
    "macbook_air_m1_8_256",
    "macbook_air_m2_8_256",
    "meta_quest_3",
    "meta_quest_3s"
  ]);

  const exactLane = String(input.lane_hint || input.lane || "").trim();
  if (knownLanes.has(exactLane)) return exactLane;

  const text = `${input.lane || ""} ${input.lane_hint || ""} ${input.title || ""} ${input.listing_url || ""}`.toLowerCase();

  const rules = [
    ["samsung_galaxy_s24_ultra_256_unlocked", /s24\s*ultra|galaxy\s*s24/i],
    ["samsung_galaxy_s23_ultra_256_unlocked", /s23\s*ultra|galaxy\s*s23/i],
    ["iphone_15_pro_128_unlocked", /iphone\s*15\s*pro/i],
    ["iphone_14_pro_128_unlocked", /iphone\s*14\s*pro/i],
    ["ps5_slim_disc_1tb", /ps5\s*slim|playstation\s*5\s*slim/i],
    ["ps5_disc", /ps5|playstation\s*5/i],
    ["nintendo_switch_2_console", /switch\s*2/i],
    ["switch_oled", /switch\s*oled/i],
    ["xbox_series_x", /xbox\s*series\s*x/i],
    ["steam_deck_oled_1tb", /steam\s*deck.*1tb|1tb.*steam\s*deck/i],
    ["steam_deck_oled_512gb", /steam\s*deck.*oled|oled.*steam\s*deck/i],
    ["steam_deck_lcd_512gb", /steam\s*deck/i],
    ["ipad_air_5th_gen_64gb_wifi", /ipad\s*air|5th\s*gen.*ipad/i],
    ["macbook_air_m2_8_256", /macbook\s*air.*m2|m2.*macbook\s*air/i],
    ["macbook_air_m1_8_256", /macbook\s*air.*m1|m1.*macbook\s*air/i],
    ["meta_quest_3s", /quest\s*3s/i],
    ["meta_quest_3", /quest\s*3/i]
  ];

  for (const [lane, re] of rules) {
    if (re.test(text)) return lane;
  }

  return input.lane_hint || input.lane || "unknown";
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return Number(sorted[idx].toFixed(2));
}

function laneStats(rows, lane) {
  const prices = rows
    .filter(r => r.lane === lane)
    .map(r => Number(r.total_price ?? r.price ?? r.buy_price))
    .filter(n => Number.isFinite(n) && n > 0);

  const low = percentile(prices, 0.25);
  const high = percentile(prices, 0.75);
  const median = percentile(prices, 0.50);

  return {
    count: prices.length,
    low,
    high,
    median,
    maxSafeBuy: low ? Number((low * 0.82).toFixed(2)) : null
  };
}

// Fixed riskFlags parser: excludes any search-query or URL parameter parsing for lane determination
function riskFlags(input, lane) {
  const title = String(input.title || "").toLowerCase();
  const flags = [];

  const hardRisk = [
    "for parts", "parts only", "icloud locked", "activation locked",
    "bad imei", "blacklisted", "cracked", "broken", "no power",
    "not working", "repair", "damaged", "banned"
  ];

  for (const phrase of hardRisk) {
    if (title.includes(phrase)) flags.push(`title risk: ${phrase}`);
  }

  const platform = String(input.platform || "").toLowerCase();
  if (!input.price && !input.buy_price && !input.asking_price) flags.push("missing buy/asking price");
  if (lane === "unknown") flags.push("unknown lane");

  return flags;
}

function missingProofForLane(lane) {
  if (/iphone|samsung/.test(lane)) {
    return ["IMEI/serial proof", "unlocked/carrier status", "battery health", "screen/back glass condition"];
  }
  if (/ps5|xbox|switch|steam_deck/.test(lane)) {
    return ["powered-on photo", "serial proof", "controller/accessory confirmation", "account/ban risk confirmation"];
  }
  if (/macbook|ipad/.test(lane)) {
    return ["serial proof", "activation lock status", "battery cycle/health", "screen condition"];
  }
  return ["clear photos", "seller proof", "condition confirmation"];
}

function buildResponse(input) {
  const { file, rows } = loadQueueRows();
  const lane = detectLane(input);
  const stats = laneStats(rows, lane);
  const buyPrice = Number(input.buy_price ?? input.price ?? input.asking_price);
  const risks = riskFlags(input, lane);
  const missingProof = missingProofForLane(lane);

  let verdict = "REFUSE";
  let confidence = 0.35;

  if (lane !== "unknown" && stats.count >= 5) {
    confidence = 0.68;
    if (Number.isFinite(buyPrice) && stats.maxSafeBuy !== null) {
      verdict = buyPrice <= stats.maxSafeBuy ? "PASS" : "FAIL";
      confidence = risks.length ? 0.62 : 0.78;
    } else {
      verdict = "REFUSE";
      confidence = 0.55;
    }
  }

  if (risks.some(r => /icloud|activation|bad imei|blacklisted|for parts|not working|no power|banned/.test(r))) {
    verdict = "REFUSE";
    confidence = Math.max(confidence, 0.72);
  }

  return {
    verdict,
    confidence,
    lane,
    normalized_item: {
      title: input.title || null,
      platform: input.platform || null,
      listing_url: input.listing_url || null,
      condition: input.condition || null,
      intake_mode: input.listing_url ? "listing_link" : "counter_intake"
    },
    fair_range: {
      low: stats.low,
      high: stats.high,
      currency: "USD"
    },
    max_safe_buy: {
      amount: stats.maxSafeBuy,
      currency: "USD"
    },
    risk_flags: risks,
    missing_proof: missingProof,
    seller_questions: missingProof.map(x => `Can you provide ${x}?`),
    walkaway_triggers: [
      "seller refuses required proof",
      "price above max safe buy",
      "photos or title conflict with item lane"
    ],
    market_signals: {
      latest_queue_file: file,
      lane_row_count: stats.count,
      ebay_clean_queue: stats.count ? "available" : "missing",
      cross_platform_alpha: "not_connected_v0",
      operator_memory: "pending"
    },
    source_provenance: [
      {
        source: "garnettwork_clean_queue",
        evidence_domain: "market",
        platform: "ebay",
        signal_type: "active_clean_queue_baseline",
        verified: false,
        observed_at: file ? fs.statSync(file).mtime.toISOString() : new Date().toISOString(),
        detail: {
          queue_file: file,
          lane_row_count: stats.count,
          note: "v0 API uses clean queue baseline; not sold-proof by itself"
        }
      }
    ],
    human_approval_required: true,
    decision_receipt_id: null,
    outcome_tracking_id: null,
    event_trail: [
      "listing_received",
      "lane_detected",
      "clean_queue_loaded",
      "risk_flags_checked",
      "max_safe_buy_calculated",
      "verdict_created"
    ]
  };
}



function applyTargetMarginPricing(response, input = {}) {
  const rawMargin = Number(
    input.target_margin_pct ?? input.targetMarginPct
  );

  if (!Number.isFinite(rawMargin)) {
    return response;
  }

  const marginPct = Math.max(1, Math.min(100, rawMargin));
  const fairLow = Number(response?.fair_range?.low);
  const askingPrice = Number(
    input.buy_price ?? input.price ?? input.asking_price
  );

  if (!Number.isFinite(fairLow) || fairLow <= 0) {
    return {
      ...response,
      target_margin_pct: marginPct
    };
  }

  const safeOffer =
    Math.round(
      Math.max(0, fairLow * (1 - marginPct / 100)) * 100
    ) / 100;

  let priceSignal = String(response.verdict || "REFUSE").toUpperCase();

  if (Number.isFinite(askingPrice)) {
    priceSignal = askingPrice <= safeOffer ? "PASS" : "FAIL";
  }

  return {
    ...response,

    /*
      This verdict is still pre-truth-boundary.
      enforceBetaTruthBoundary() will convert it to REFUSE
      when evidence is insufficient, while preserving this
      value as indicative_verdict.
    */
    verdict: priceSignal,

    max_safe_buy: {
      ...(response.max_safe_buy || {}),
      amount: safeOffer,
      currency: response.max_safe_buy?.currency || "USD"
    },

    target_margin_pct: marginPct,
    pricing_basis: "FAIR_RANGE_LOW_TARGET_MARGIN"
  };
}


function enforceBetaTruthBoundary(response, options = {}) {
  const provenance = Array.isArray(response.source_provenance)
    ? response.source_provenance
    : [];

  const hasVerifiedMarketEvidence =
    provenance.some(source =>
      source &&
      source.evidence_domain === "market" &&
      source.verified === true
    );

  const hasVerifiedListingEvidence =
    options.listingEvidenceVerified === true;

  const indicativeVerdict =
    String(response.verdict || "REFUSE").toUpperCase();

  /*
    PASS / FAIL / REFUSE remains the GarnettWork doctrine.

    But PASS or FAIL may not become authoritative merely from the
    active-clean-queue asking-price baseline.

    Until both market evidence and listing-specific evidence are
    verified, expose the calculated result only as an indicative
    signal and make the authoritative verdict REFUSE.
  */
  if (!hasVerifiedMarketEvidence || !hasVerifiedListingEvidence) {
    return {
      ...response,

      indicative_verdict: indicativeVerdict,
      verdict: "REFUSE",

      authoritative_verdict: false,
      evidence_status: "LIMITED_UNVERIFIED",
      truth_boundary_reason: !hasVerifiedMarketEvidence
        ? "NO_VERIFIED_MARKET_EVIDENCE"
        : "NO_VERIFIED_LISTING_EVIDENCE",

      human_approval_required: true
    };
  }

  return {
    ...response,
    indicative_verdict: indicativeVerdict,
    authoritative_verdict: true,
    evidence_status: "VERIFIED",
    truth_boundary_reason: null
  };
}


function readBody(req) {
  return new Promise(resolve => {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", () => {
      if (!body) return resolve({});
      try { return resolve(JSON.parse(body)); }
      catch { return resolve({ raw: body }); }
    });
  });
}

function send(res, status, obj) {
  const text = JSON.stringify(obj, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
  });
  res.end(text);
}

function createVerifyListingServer(
  {
    resolveListing = resolveEbayGetItem,
    persistenceEnabled = BETA_PERSISTENCE_ENABLED
  } = {}
) {
  return http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "OPTIONS") return send(res, 200, { ok: true });

  if (url.pathname === "/health") {
    return send(res, 200, {
      ok: true,
      service: "garnettwork_verify_listing_api_v0",
      time: new Date().toISOString()
    });
  }

  if (url.pathname === "/api/verify-listing" || url.pathname === "/api/teaser") {
    const body = req.method === "POST" ? await readBody(req) : {};
    const input = {
      ...Object.fromEntries(url.searchParams.entries()),
      ...body
    };

    /*
      STRICT LISTING IDENTITY BOUNDARY

      A submitted link may only enter the eBay evidence resolver after:
        - valid URL parsing
        - HTTPS
        - recognized ebay.com host
        - canonical /itm/<item_id> identity

      Caller-supplied item_id may never override the URL identity.
    */
    const listingIdentity = resolveListingIdentity(input);

    if (!listingIdentity.ok) {
      if (listingIdentity.error !== "LISTING_ITEM_ID_MISMATCH") {
        return send(res, 200, {
          verdict: "REFUSE",
          authoritative_verdict: false,
          confidence: 0.0,
          error: listingIdentity.error,
          evidence_status: "LIMITED_UNVERIFIED",
          truth_boundary_reason: "INVALID_LISTING_IDENTITY",
          listing_evidence: "not_resolved",
          decision_record_id: null,
          decision_receipt_id: null,
          outcome_tracking_id: null,
          persistence_skipped: "INVALID_LISTING_IDENTITY"
        });
      }

      return send(res, 200, {
        verdict: "REFUSE",
        authoritative_verdict: false,
        confidence: 0.0,
        error: "LISTING_ITEM_ID_MISMATCH",
        evidence_status: "LIMITED_UNVERIFIED",
        truth_boundary_reason: "LISTING_ITEM_ID_MISMATCH",
        input_query: {
          listing_url: listingIdentity.url,
          url_item_id: listingIdentity.item_id,
          supplied_item_id: listingIdentity.supplied_item_id
        },
        listing_evidence: "identity_mismatch",
        decision_record_id: null,
        decision_receipt_id: null,
        outcome_tracking_id: null,
        persistence_skipped: "LISTING_ITEM_ID_MISMATCH"
      });
    }

    const listingUrl = listingIdentity.url;
    const itemId = listingIdentity.item_id;
    // Evaluate lane solely on pure title or manual, un-inferred lane markers
    const lane = detectLane({
      ...input,
      listing_url: listingUrl // Overwrite with sanitized parametreless URL to block query skewing
    });


    /*
      MANUAL / NO-LINK BETA PATH

      Useful market guidance may be returned, but there is no
      listing-backed identity/evidence and therefore no persistence.
    */
    if (!listingUrl) {
      const manualResponse = enforceBetaTruthBoundary(
        applyTargetMarginPricing(
          buildResponse({ ...input, listing_url: "" }),
          input
        ),
        { listingEvidenceVerified: false }
      );

      return send(res, 200, {
        ...manualResponse,
        normalized_item: {
          ...(manualResponse.normalized_item || {}),
          intake_mode: "manual_no_link"
        },
        listing_evidence: "not_provided",
        decision_record_id: null,
        decision_receipt_id: null,
        outcome_tracking_id: null,
        persistence_skipped: "MANUAL_NO_LINK"
      });
    }

    // GATEWAY POLICY ENFORCEMENT: Never write database rows for un-resolved identity structures
    if (!listingUrl || !itemId || !lane || lane === "unknown") {
      return send(res, 200, {
        verdict: "REFUSE",
        confidence: 0.0,
        lane: "unknown",
        error: "UNRESOLVED_IDENTITY",
        trace_id: input.trace_id || randomUUID(),
        input_query: {
          listing_url: listingUrl || null,
          item_id: itemId || null,
          lane_detected: lane || null
        }
      });
    }

    const rawResponse = applyTargetMarginPricing(
      buildResponse({ ...input, listing_url: listingUrl }),
      input
    );

    /*
      Listing evidence and market evidence are deliberately
      independent.

      Trading evidence may verify this exact listing, but it
      cannot upgrade the clean-queue asking-price baseline into
      verified market evidence.
    */
    const listingEvidence =
      await inspectEbayListingEvidence(
        itemId,
        { resolveListing }
      );

    const boundedResponse =
      enforceBetaTruthBoundary(
        rawResponse,
        {
          listingEvidenceVerified:
            listingEvidence.verified_for_current_purchase === true
        }
      );

    const response = {
      ...boundedResponse,

      listing_evidence: listingEvidence,

      event_trail: [
        ...(boundedResponse.event_trail || []),
        "ebay_trading_listing_evidence_checked"
      ]
    };

    /*
      Staging/beta persistence defaults OFF.
      Turning this on later requires an explicit operator action.
    */
    if (!persistenceEnabled) {
      return send(res, 200, {
        ...response,
        decision_record_id: null,
        decision_receipt_id: null,
        outcome_tracking_id: null,
        persistence_skipped: "BETA_PERSISTENCE_DISABLED"
      });
    }

    const persisted = await persistDecisionReceipt(
      {
        ...input,
        item_id: itemId,
        listing_url: listingUrl
      },
      response
    );

    return send(res, 200, { ...response, ...persisted });
  }

  return send(res, 404, { error: "not_found" });
  });
}

if (require.main === module) {
  const server = createVerifyListingServer();

  server.listen(PORT, "127.0.0.1", () => {
    console.log(`GarnettWork verify-listing API v0 listening on http://127.0.0.1:${PORT}`);
  });
}

module.exports = {
  BETA_PERSISTENCE_ENABLED,
  canonicalizeEbayListingUrl,
  resolveListingIdentity,
  inspectEbayListingEvidence,
  enforceBetaTruthBoundary,
  createVerifyListingServer
};
