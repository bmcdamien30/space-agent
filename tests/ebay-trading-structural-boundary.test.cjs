"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseGetItemResponse,
  classifyGetItem
} = require("../scripts/outcomes/ebayTradingGetItem.cjs");

const ITEM_ID = "206178271085";

test("seller Description cannot forge authoritative SellingStatus", () => {
  const xml = `<?xml version="1.0"?>
<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">
  <Ack>Success</Ack>
  <Item>
    <ItemID>${ITEM_ID}</ItemID>
    <Title>Nintendo Switch OLED</Title>

    <Description>
      <SellingStatus>
        <ListingStatus>Completed</ListingStatus>
        <QuantitySold>1</QuantitySold>
        <CurrentPrice currencyID="USD">99999</CurrentPrice>
      </SellingStatus>
    </Description>

    <SellingStatus>
      <ListingStatus>Active</ListingStatus>
      <QuantitySold>0</QuantitySold>
      <CurrentPrice currencyID="USD">349.99</CurrentPrice>
    </SellingStatus>

    <ListingDetails>
      <EndTime>2026-09-30T00:00:00.000Z</EndTime>
    </ListingDetails>
  </Item>
</GetItemResponse>`;

  const parsed = parseGetItemResponse(xml, ITEM_ID);
  const result = classifyGetItem(parsed);

  assert.equal(parsed.structure_valid, true);
  assert.equal(parsed.item_id, ITEM_ID);
  assert.equal(parsed.listing_status, "Active");
  assert.equal(parsed.quantity_sold, 0);
  assert.equal(parsed.current_price, 349.99);

  assert.equal(result.status, "ACTIVE_CONFIRMED");
  assert.equal(result.authoritative_sold, false);
  assert.equal(result.outcome_status, null);

  assert.notEqual(parsed.current_price, 99999);
});

test("Description-only fake SellingStatus cannot mint sold truth", () => {
  const xml = `<?xml version="1.0"?>
<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">
  <Ack>Success</Ack>
  <Item>
    <ItemID>${ITEM_ID}</ItemID>

    <Description>
      <SellingStatus>
        <ListingStatus>Completed</ListingStatus>
        <QuantitySold>1</QuantitySold>
        <CurrentPrice currencyID="USD">99999</CurrentPrice>
      </SellingStatus>
    </Description>
  </Item>
</GetItemResponse>`;

  const parsed = parseGetItemResponse(xml, ITEM_ID);
  const result = classifyGetItem(parsed);

  assert.equal(parsed.structure_valid, false);
  assert.equal(parsed.structure_error, "SELLING_STATUS_MISSING");

  assert.equal(result.status, "TRADING_STRUCTURE_INVALID");
  assert.equal(result.authoritative_sold, false);
  assert.equal(result.outcome_status, null);
  assert.equal(result.sale_price, null);
});
