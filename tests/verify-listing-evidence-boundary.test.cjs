"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveEbayGetItem
} = require("../scripts/outcomes/ebayTradingGetItem.cjs");

const {
  BETA_PERSISTENCE_ENABLED,
  canonicalizeEbayListingUrl,
  resolveListingIdentity,
  inspectEbayListingEvidence,
  enforceBetaTruthBoundary,
  createVerifyListingServer
} = require("../scripts/api/verifyListingApiV0.js");

const ITEM_ID = "206178271085";

function verifiedMarketResponse(verdict = "PASS") {
  return {
    verdict,
    source_provenance: [
      {
        source: "separate_verified_market_provider",
        evidence_domain: "market",
        verified: true
      }
    ]
  };
}

function activeEvidence(overrides = {}) {
  return {
    resolver_version: "ebay-trading-getitem-v2-structural",
    structure_valid: true,
    item_id: ITEM_ID,
    status: "ACTIVE_CONFIRMED",
    listing_status: "Active",
    quantity_sold: 0,
    current_price: 349.99,
    currency: "USD",
    authoritative_current_listing: true,
    authoritative_terminal: false,
    authoritative_sold: false,
    outcome_status: null,
    ...overrides
  };
}

async function withServer(options, run) {
  const server = createVerifyListingServer(options);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = server.address();

  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}

async function postJson(baseUrl, body) {
  const response = await fetch(`${baseUrl}/api/verify-listing`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  assert.equal(response.status, 200);
  return response.json();
}

test("beta persistence remains disabled", () => {
  assert.equal(BETA_PERSISTENCE_ENABLED, false);
});

test("canonical eBay listing URL owns identity and rejects host or protocol lookalikes", () => {
  const canonical = canonicalizeEbayListingUrl(
    `https://www.ebay.com/itm/Nintendo-Switch-OLED/${ITEM_ID}?hash=itemabc#details`
  );

  assert.deepEqual(canonical, {
    ok: true,
    error: null,
    item_id: ITEM_ID,
    url: `https://www.ebay.com/itm/${ITEM_ID}`
  });

  for (const [url, error] of [
    [`http://www.ebay.com/itm/${ITEM_ID}`, "LISTING_URL_REQUIRES_HTTPS"],
    [`https://www.ebay.com.evil.test/itm/${ITEM_ID}`, "LISTING_HOST_NOT_ALLOWED"],
    [`https://www.ebay.com@evil.test/itm/${ITEM_ID}`, "LISTING_HOST_NOT_ALLOWED"],
    ["https://www.ebay.com/itm/not-an-item", "EBAY_ITEM_ID_MISSING"]
  ]) {
    const result = canonicalizeEbayListingUrl(url);
    assert.equal(result.ok, false, url);
    assert.equal(result.error, error, url);
  }

  const identity = resolveListingIdentity({
    listing_url: `https://www.ebay.com/itm/${ITEM_ID}`,
    item_id: "999999999999"
  });

  assert.equal(identity.ok, false);
  assert.equal(identity.error, "LISTING_ITEM_ID_MISMATCH");
  assert.equal(identity.item_id, ITEM_ID);
  assert.equal(identity.supplied_item_id, "999999999999");
});

test("only explicit authoritative active listing evidence verifies a current purchase", async () => {
  const current = await inspectEbayListingEvidence(ITEM_ID, {
    resolveListing: async () => activeEvidence()
  });

  assert.equal(current.identity_matched, true);
  assert.equal(current.authoritative_current_listing, true);
  assert.equal(current.verified_for_current_purchase, true);
  assert.equal(current.current_purchase_eligible, true);

  const statusOnly = await inspectEbayListingEvidence(ITEM_ID, {
    resolveListing: async () => activeEvidence({
      authoritative_current_listing: false
    })
  });

  assert.equal(statusOnly.status, "ACTIVE_CONFIRMED");
  assert.equal(statusOnly.verified_for_current_purchase, false);

  const mismatched = await inspectEbayListingEvidence(ITEM_ID, {
    resolveListing: async () => activeEvidence({
      item_id: "999999999999"
    })
  });

  assert.equal(mismatched.identity_matched, false);
  assert.equal(mismatched.verified_for_current_purchase, false);
});

test("listing evidence cannot satisfy verified market evidence", () => {
  const listingOnly = enforceBetaTruthBoundary({
    verdict: "PASS",
    source_provenance: [
      {
        source: "ebay_trading_getitem",
        evidence_domain: "listing",
        verified: true
      }
    ]
  }, {
    listingEvidenceVerified: true
  });

  assert.equal(listingOnly.verdict, "REFUSE");
  assert.equal(listingOnly.authoritative_verdict, false);
  assert.equal(listingOnly.truth_boundary_reason, "NO_VERIFIED_MARKET_EVIDENCE");

  const marketOnly = enforceBetaTruthBoundary(
    verifiedMarketResponse("FAIL"),
    { listingEvidenceVerified: false }
  );

  assert.equal(marketOnly.verdict, "REFUSE");
  assert.equal(marketOnly.indicative_verdict, "FAIL");
  assert.equal(marketOnly.truth_boundary_reason, "NO_VERIFIED_LISTING_EVIDENCE");
});

test("credential-less API resolution fails closed and persistence remains disabled", async () => {
  await withServer({
    persistenceEnabled: false,
    resolveListing: itemId => resolveEbayGetItem(itemId, { token: "" })
  }, async baseUrl => {
    const result = await postJson(baseUrl, {
      listing_url: `https://www.ebay.com/itm/${ITEM_ID}`,
      title: "Nintendo Switch OLED",
      price: 200
    });

    assert.equal(result.verdict, "REFUSE");
    assert.equal(result.authoritative_verdict, false);
    assert.equal(result.listing_evidence.status, "TRADING_TOKEN_MISSING");
    assert.equal(result.listing_evidence.verified_for_current_purchase, false);
    assert.equal(result.source_provenance[0].evidence_domain, "market");
    assert.equal(result.source_provenance[0].verified, false);
    assert.equal(result.truth_boundary_reason, "NO_VERIFIED_MARKET_EVIDENCE");
    assert.equal(result.persistence_skipped, "BETA_PERSISTENCE_DISABLED");
    assert.equal(result.decision_record_id, null);
    assert.equal(result.decision_receipt_id, null);
    assert.equal(result.outcome_tracking_id, null);
  });
});

test("completed or unavailable listings cannot become current authoritative PASS", async () => {
  const ended = await inspectEbayListingEvidence(ITEM_ID, {
    resolveListing: async () => activeEvidence({
      status: "SOLD_CONFIRMED",
      listing_status: "Completed",
      quantity_sold: 1,
      authoritative_current_listing: false,
      authoritative_terminal: true,
      authoritative_sold: true,
      outcome_status: "SOLD_VERIFIED"
    })
  });

  assert.equal(ended.authoritative_terminal, true);
  assert.equal(ended.authoritative_sold, true);
  assert.equal(ended.verified_for_current_purchase, false);
  assert.equal(ended.current_purchase_eligible, false);

  const bounded = enforceBetaTruthBoundary(
    verifiedMarketResponse("PASS"),
    { listingEvidenceVerified: ended.verified_for_current_purchase }
  );

  assert.equal(bounded.verdict, "REFUSE");
  assert.equal(bounded.authoritative_verdict, false);
  assert.equal(bounded.truth_boundary_reason, "NO_VERIFIED_LISTING_EVIDENCE");

  await withServer({
    persistenceEnabled: false,
    resolveListing: async () => activeEvidence({
      status: "SOLD_CONFIRMED",
      listing_status: "Completed",
      quantity_sold: 1,
      authoritative_current_listing: false,
      authoritative_terminal: true,
      authoritative_sold: true,
      outcome_status: "SOLD_VERIFIED"
    })
  }, async baseUrl => {
    const result = await postJson(baseUrl, {
      listing_url: `https://www.ebay.com/itm/${ITEM_ID}`,
      title: "Nintendo Switch OLED",
      price: 200
    });

    assert.equal(result.verdict, "REFUSE");
    assert.equal(result.authoritative_verdict, false);
    assert.equal(result.listing_evidence.current_purchase_eligible, false);
    assert.equal(result.persistence_skipped, "BETA_PERSISTENCE_DISABLED");
  });
});
