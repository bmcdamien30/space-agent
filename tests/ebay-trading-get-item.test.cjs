"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseGetItemResponse,
  classifyGetItem,
  resolveEbayGetItem
} = require("../scripts/outcomes/ebayTradingGetItem.cjs");

function responseXml({
  itemId = "366490507217",
  status = "Completed",
  quantitySold = "1",
  price = "329.99",
  currency = "USD",
  ack = "Success"
} = {}) {
  return `<?xml version="1.0" encoding="utf-8"?>
<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">
  <Ack>${ack}</Ack>
  <Item>
    <ItemID>${itemId}</ItemID>
    <Title>Test listing</Title>
    <SellingStatus>
      <CurrentPrice currencyID="${currency}">${price}</CurrentPrice>
      <QuantitySold>${quantitySold}</QuantitySold>
      <ListingStatus>${status}</ListingStatus>
    </SellingStatus>
    <ListingDetails>
      <EndTime>2026-06-23T04:50:45.000Z</EndTime>
    </ListingDetails>
  </Item>
</GetItemResponse>`;
}

test("completed listing with quantity sold becomes SOLD_VERIFIED", () => {
  const parsed = parseGetItemResponse(
    responseXml(),
    "366490507217"
  );
  const result = classifyGetItem(parsed);

  assert.equal(result.status, "SOLD_CONFIRMED");
  assert.equal(result.outcome_status, "SOLD_VERIFIED");
  assert.equal(result.authoritative_sold, true);
  assert.equal(result.sale_price, 329.99);
  assert.equal(result.authoritative_sale_price, 329.99);
});

test("invalid authoritative price or currency stays pending verification", () => {
  for (const options of [
    { price: "NaN" },
    { price: "Infinity" },
    { price: "" },
    { price: "329.99", currency: "usd" },
    { price: "329.99", currency: "US" }
  ]) {
    const result = classifyGetItem(parseGetItemResponse(responseXml(options), "366490507217"));
    assert.equal(result.status, "SOLD_PENDING_VERIFY");
    assert.equal(result.authoritative_sold, false);
    assert.equal(result.outcome_status, null);
  }
});

test("completed listing with zero sold becomes ENDED_NO_SALE", () => {
  const parsed = parseGetItemResponse(
    responseXml({ quantitySold: "0" }),
    "366490507217"
  );
  const result = classifyGetItem(parsed);

  assert.equal(result.status, "ENDED_NO_SALE_CONFIRMED");
  assert.equal(result.outcome_status, "ENDED_NO_SALE");
  assert.equal(result.authoritative_sold, false);
  assert.equal(result.sale_price, null);
});

test("active listing remains unresolved", () => {
  const parsed = parseGetItemResponse(
    responseXml({ status: "Active", quantitySold: "0" }),
    "366490507217"
  );
  const result = classifyGetItem(parsed);

  assert.equal(result.status, "ACTIVE_CONFIRMED");
  assert.equal(result.outcome_status, null);
  assert.equal(result.authoritative_terminal, false);
  assert.equal(result.authoritative_current_listing, true);
});

test("mismatched item identity cannot create an outcome", () => {
  const parsed = parseGetItemResponse(
    responseXml({ itemId: "999999999999" }),
    "366490507217"
  );
  const result = classifyGetItem(parsed);

  assert.equal(result.status, "IDENTITY_MISMATCH");
  assert.equal(result.outcome_status, null);
});

test("failed API acknowledgement cannot create an outcome", () => {
  const parsed = parseGetItemResponse(
    responseXml({ ack: "Failure" }),
    "366490507217"
  );
  const result = classifyGetItem(parsed);

  assert.equal(result.status, "TRADING_API_FAILURE");
  assert.equal(result.outcome_status, null);
});

test("missing Trading credentials fail closed before any resolver request", async () => {
  let fetchCalled = false;

  const result = await resolveEbayGetItem("366490507217", {
    token: "",
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error("should not run");
    }
  });

  assert.equal(fetchCalled, false);
  assert.equal(result.status, "TRADING_TOKEN_MISSING");
  assert.equal(result.authoritative_terminal, false);
  assert.equal(result.authoritative_current_listing, false);
  assert.equal(result.authoritative_sold, false);
  assert.equal(result.outcome_status, null);
});

test("resolver failures cannot create an authoritative outcome", async () => {
  const result = await resolveEbayGetItem("366490507217", {
    token: "test-token-not-a-secret",
    fetchImpl: async () => {
      throw new Error("simulated resolver outage");
    }
  });

  assert.equal(result.status, "TRADING_RESOLVER_ERROR");
  assert.equal(result.authoritative_terminal, false);
  assert.equal(result.authoritative_current_listing, false);
  assert.equal(result.authoritative_sold, false);
  assert.equal(result.outcome_status, null);
  assert.match(result.error, /simulated resolver outage/);
});
