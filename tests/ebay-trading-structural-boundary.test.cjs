"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  parseGetItemResponse,
  classifyGetItem
} = require("../scripts/outcomes/ebayTradingGetItem.cjs");

const ITEM_ID = "206178271085";

function authoritativeStatus({
  listingStatus = "Active",
  quantitySold = "0",
  price = "349.99"
} = {}) {
  return `
    <SellingStatus>
      <ListingStatus>${listingStatus}</ListingStatus>
      <QuantitySold>${quantitySold}</QuantitySold>
      <CurrentPrice currencyID="USD">${price}</CurrentPrice>
    </SellingStatus>`;
}

function responseWithItemContent(itemContent) {
  return `<?xml version="1.0"?>
<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">
  <Ack>Success</Ack>
  <Item>${itemContent}</Item>
</GetItemResponse>`;
}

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

test("malformed or duplicate structural XML fails closed", () => {
  const validItem = `
    <ItemID>${ITEM_ID}</ItemID>
    ${authoritativeStatus()}`;

  const cases = [
    {
      name: "mismatched closing tag",
      xml: responseWithItemContent(validItem)
        .replace("</SellingStatus>", "</NotSellingStatus>"),
      error: "GET_ITEM_RESPONSE_MALFORMED"
    },
    {
      name: "duplicate document root",
      xml: `${responseWithItemContent(validItem)}${responseWithItemContent(validItem)}`,
      error: "GET_ITEM_RESPONSE_DUPLICATE"
    },
    {
      name: "duplicate item identity",
      xml: responseWithItemContent(`
        <ItemID>${ITEM_ID}</ItemID>
        <ItemID>999999999999</ItemID>
        ${authoritativeStatus()}`),
      error: "ITEM_ID_DUPLICATE"
    },
    {
      name: "duplicate SellingStatus",
      xml: responseWithItemContent(`
        <ItemID>${ITEM_ID}</ItemID>
        ${authoritativeStatus()}
        ${authoritativeStatus({
          listingStatus: "Completed",
          quantitySold: "1",
          price: "99999"
        })}`),
      error: "SELLING_STATUS_DUPLICATE"
    },
    {
      name: "duplicate listing status",
      xml: responseWithItemContent(`
        <ItemID>${ITEM_ID}</ItemID>
        <SellingStatus>
          <ListingStatus>Active</ListingStatus>
          <ListingStatus>Completed</ListingStatus>
          <QuantitySold>0</QuantitySold>
          <CurrentPrice currencyID="USD">349.99</CurrentPrice>
        </SellingStatus>`),
      error: "LISTING_STATUS_DUPLICATE"
    }
  ];

  for (const fixture of cases) {
    const parsed = parseGetItemResponse(fixture.xml, ITEM_ID);
    const result = classifyGetItem(parsed);

    assert.equal(parsed.structure_valid, false, fixture.name);
    assert.equal(parsed.structure_error, fixture.error, fixture.name);
    assert.equal(result.status, "TRADING_STRUCTURE_INVALID", fixture.name);
    assert.equal(result.authoritative_current_listing, false, fixture.name);
    assert.equal(result.authoritative_sold, false, fixture.name);
    assert.equal(result.outcome_status, null, fixture.name);
  }
});
