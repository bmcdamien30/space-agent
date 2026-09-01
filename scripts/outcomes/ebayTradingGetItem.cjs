"use strict";

const crypto = require("crypto");

const RESOLVER_VERSION = "ebay-trading-getitem-v2-structural";
const TRADING_ENDPOINT = "https://api.ebay.com/ws/api.dll";

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function decodeXml(value) {
  return String(value || "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&")
    .trim();
}

function extractTag(xml, tag) {
  const pattern = new RegExp(
    `<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${tag}\\s*>`,
    "i"
  );
  const match = String(xml || "").match(pattern);
  return match ? decodeXml(match[1].replace(/<[^>]+>/g, "")) : null;
}

function extractCurrentPrice(xml) {
  const pattern =
    /<(?:[\w.-]+:)?CurrentPrice\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?CurrentPrice\s*>/i;

  const match = String(xml || "").match(pattern);
  if (!match) {
    return { value: null, currency: null };
  }

  const rawValue = decodeXml(match[2]);
  const value = /^\d+(?:\.\d+)?$/.test(rawValue) ? Number(rawValue) : null;
  const currencyMatch = match[1].match(/\bcurrencyID=["']([^"']+)["']/i);
  const currency = currencyMatch ? currencyMatch[1].trim() : null;

  return {
    value: Number.isFinite(value) && value >= 0 ? value : null,
    currency: /^[A-Z]{3}$/.test(String(currency || "")) ? currency : null
  };
}

function extractErrors(xml) {
  const errors = [];
  const pattern =
    /<(?:[\w.-]+:)?Errors(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?Errors\s*>/gi;

  for (const match of String(xml || "").matchAll(pattern)) {
    errors.push({
      code: extractTag(match[1], "ErrorCode"),
      short_message: extractTag(match[1], "ShortMessage"),
      long_message: extractTag(match[1], "LongMessage")
    });
  }

  return errors;
}

function findTagEnd(xml, start) {
  let quote = null;

  for (let i = start + 1; i < xml.length; i += 1) {
    const ch = xml[i];

    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (ch === ">") return i;
  }

  return -1;
}

function localName(name) {
  return String(name || "").split(":").pop();
}

function xmlTokens(xml) {
  const source = String(xml || "");
  const out = [];

  let i = 0;

  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt < 0) break;

    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      if (end < 0) return { ok: false, tokens: [] };
      i = end + 3;
      continue;
    }

    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      if (end < 0) return { ok: false, tokens: [] };
      i = end + 3;
      continue;
    }

    if (source.startsWith("<?", lt)) {
      const end = source.indexOf("?>", lt + 2);
      if (end < 0) return { ok: false, tokens: [] };
      i = end + 2;
      continue;
    }

    if (source.startsWith("<!", lt)) {
      const end = findTagEnd(source, lt);
      if (end < 0) return { ok: false, tokens: [] };
      i = end + 1;
      continue;
    }

    const gt = findTagEnd(source, lt);
    if (gt < 0) return { ok: false, tokens: [] };

    const raw = source.slice(lt, gt + 1);

    const closeMatch =
      raw.match(/^<\s*\/\s*([A-Za-z_][\w.:-]*)\s*>$/);

    if (closeMatch) {
      out.push({
        type: "close",
        name: localName(closeMatch[1]),
        start: lt,
        end: gt + 1
      });

      i = gt + 1;
      continue;
    }

    const openMatch =
      raw.match(/^<\s*([A-Za-z_][\w.:-]*)([\s\S]*?)>$/);

    if (!openMatch) {
      i = gt + 1;
      continue;
    }

    const selfClosing = /\/\s*>$/.test(raw);

    out.push({
      type: selfClosing ? "self" : "open",
      name: localName(openMatch[1]),
      attrs: openMatch[2] || "",
      start: lt,
      end: gt + 1
    });

    i = gt + 1;
  }

  return { ok: true, tokens: out };
}

function directChildren(xml, wantedName) {
  const source = String(xml || "");
  const scanned = xmlTokens(source);

  if (!scanned.ok) return [];

  const stack = [];
  const found = [];

  for (const token of scanned.tokens) {
    if (token.type === "self") {
      if (
        stack.length === 0 &&
        token.name === wantedName
      ) {
        found.push({
          name: token.name,
          attrs: token.attrs,
          inner: "",
          full: source.slice(token.start, token.end)
        });
      }

      continue;
    }

    if (token.type === "open") {
      stack.push({
        name: token.name,
        attrs: token.attrs,
        start: token.start,
        innerStart: token.end,
        directWanted:
          stack.length === 0 &&
          token.name === wantedName
      });

      continue;
    }

    if (token.type === "close") {
      const opened = stack.pop();

      /*
        The Trading response must be structurally coherent.
        Malformed XML is evidence failure, never sold authority.
      */
      if (!opened || opened.name !== token.name) {
        return [];
      }

      if (opened.directWanted) {
        found.push({
          name: opened.name,
          attrs: opened.attrs,
          inner: source.slice(opened.innerStart, token.start),
          full: source.slice(opened.start, token.end)
        });
      }
    }
  }

  if (stack.length !== 0) return [];

  return found;
}

function topLevelElements(xml) {
  const source = String(xml || "");
  const scanned = xmlTokens(source);

  if (!scanned.ok) {
    return { ok: false, elements: [] };
  }

  const stack = [];
  const elements = [];

  for (const token of scanned.tokens) {
    if (token.type === "self") {
      if (stack.length === 0) {
        elements.push({
          name: token.name,
          attrs: token.attrs,
          inner: "",
          full: source.slice(token.start, token.end)
        });
      }
      continue;
    }

    if (token.type === "open") {
      stack.push({
        name: token.name,
        attrs: token.attrs,
        start: token.start,
        innerStart: token.end
      });
      continue;
    }

    const opened = stack.pop();

    if (!opened || opened.name !== token.name) {
      return { ok: false, elements: [] };
    }

    if (stack.length === 0) {
      elements.push({
        name: opened.name,
        attrs: opened.attrs,
        inner: source.slice(opened.innerStart, token.start),
        full: source.slice(opened.start, token.end)
      });
    }
  }

  return {
    ok: stack.length === 0,
    elements: stack.length === 0 ? elements : []
  };
}

function directChild(xml, name) {
  return directChildren(xml, name)[0] || null;
}

function oneDirectChild(xml, name) {
  const children = directChildren(xml, name);

  return {
    child: children.length === 1 ? children[0] : null,
    count: children.length
  };
}

function singularChildError(prefix, count) {
  return `${prefix}_${count === 0 ? "MISSING" : "DUPLICATE"}`;
}

function directText(xml, name) {
  const block = directChild(xml, name);
  if (!block) return null;

  return decodeXml(
    String(block.inner || "").replace(/<[^>]+>/g, "")
  );
}

function directCurrentPrice(sellingStatusXml) {
  const block = directChild(sellingStatusXml, "CurrentPrice");

  if (!block) {
    return { value: null, currency: null };
  }

  const rawValue = decodeXml(block.inner);

  const value =
    /^\d+(?:\.\d+)?$/.test(rawValue)
      ? Number(rawValue)
      : null;

  const currencyMatch =
    String(block.attrs || "").match(
      /\bcurrencyID=["']([^"']+)["']/i
    );

  const currency =
    currencyMatch ? currencyMatch[1].trim() : null;

  return {
    value:
      Number.isFinite(value) && value >= 0
        ? value
        : null,

    currency:
      /^[A-Z]{3}$/.test(String(currency || ""))
        ? currency
        : null
  };
}

function directErrors(rootXml) {
  return directChildren(rootXml, "Errors").map(block => ({
    code: directText(block.inner, "ErrorCode"),
    short_message: directText(block.inner, "ShortMessage"),
    long_message: directText(block.inner, "LongMessage")
  }));
}

function invalidStructure(expectedItemId, ack, errors, reason) {
  return {
    ack: ack || null,
    item_id: null,
    expected_item_id: String(expectedItemId),
    title: null,
    listing_status: null,
    quantity_sold: null,
    current_price: null,
    currency: null,
    end_time: null,
    errors: errors || [],
    structure_valid: false,
    structure_error: reason
  };
}

function parseGetItemResponse(xml, expectedItemId) {
  /*
    TRUST BOUNDARY:

    Only these direct structural paths are authoritative:

      GetItemResponse
        -> Item
          -> ItemID
          -> Title
          -> SellingStatus
             -> ListingStatus
             -> QuantitySold
             -> CurrentPrice
          -> ListingDetails
             -> EndTime

    Seller-controlled Description content is never searched for
    SellingStatus, QuantitySold, CurrentPrice, or ItemID.
  */

  const topLevel = topLevelElements(xml);

  if (!topLevel.ok) {
    return invalidStructure(
      expectedItemId,
      null,
      [],
      "GET_ITEM_RESPONSE_MALFORMED"
    );
  }

  if (topLevel.elements.length !== 1) {
    return invalidStructure(
      expectedItemId,
      null,
      [],
      topLevel.elements.length === 0
        ? "GET_ITEM_RESPONSE_MISSING"
        : "GET_ITEM_RESPONSE_DUPLICATE"
    );
  }

  const root = topLevel.elements[0];

  if (root.name !== "GetItemResponse") {
    return invalidStructure(
      expectedItemId,
      null,
      [],
      "GET_ITEM_RESPONSE_MISSING"
    );
  }

  const ackField = oneDirectChild(root.inner, "Ack");
  const errors = directErrors(root.inner);

  if (!ackField.child) {
    return invalidStructure(
      expectedItemId,
      null,
      errors,
      singularChildError("ACK", ackField.count)
    );
  }

  const ack = decodeXml(
    String(ackField.child.inner || "").replace(/<[^>]+>/g, "")
  );

  const itemField = oneDirectChild(root.inner, "Item");
  const item = itemField.child;

  if (!item) {
    return invalidStructure(
      expectedItemId,
      ack,
      errors,
      singularChildError("ITEM", itemField.count)
    );
  }

  const itemIdField = oneDirectChild(item.inner, "ItemID");

  if (!itemIdField.child) {
    return invalidStructure(
      expectedItemId,
      ack,
      errors,
      singularChildError("ITEM_ID", itemIdField.count)
    );
  }

  const sellingStatusField =
    oneDirectChild(item.inner, "SellingStatus");
  const sellingStatus = sellingStatusField.child;

  if (!sellingStatus) {
    return invalidStructure(
      expectedItemId,
      ack,
      errors,
      singularChildError(
        "SELLING_STATUS",
        sellingStatusField.count
      )
    );
  }

  const listingStatusField =
    oneDirectChild(sellingStatus.inner, "ListingStatus");

  if (!listingStatusField.child) {
    return invalidStructure(
      expectedItemId,
      ack,
      errors,
      singularChildError(
        "LISTING_STATUS",
        listingStatusField.count
      )
    );
  }

  const quantitySoldField =
    oneDirectChild(sellingStatus.inner, "QuantitySold");

  if (!quantitySoldField.child) {
    return invalidStructure(
      expectedItemId,
      ack,
      errors,
      singularChildError(
        "QUANTITY_SOLD",
        quantitySoldField.count
      )
    );
  }

  const currentPriceField =
    oneDirectChild(sellingStatus.inner, "CurrentPrice");

  if (!currentPriceField.child) {
    return invalidStructure(
      expectedItemId,
      ack,
      errors,
      singularChildError(
        "CURRENT_PRICE",
        currentPriceField.count
      )
    );
  }

  const listingDetails =
    directChild(item.inner, "ListingDetails");

  const quantityRaw =
    decodeXml(
      String(quantitySoldField.child.inner || "")
        .replace(/<[^>]+>/g, "")
    );

  const quantitySold =
    quantityRaw !== null &&
    /^\d+$/.test(quantityRaw)
      ? Number(quantityRaw)
      : null;

  const currentPrice = directCurrentPrice(
    sellingStatus.inner
  );

  return {
    ack,
    item_id: decodeXml(
      String(itemIdField.child.inner || "")
        .replace(/<[^>]+>/g, "")
    ),
    expected_item_id: String(expectedItemId),
    title: directText(item.inner, "Title"),

    listing_status: decodeXml(
      String(listingStatusField.child.inner || "")
        .replace(/<[^>]+>/g, "")
    ),

    quantity_sold: quantitySold,

    current_price: currentPrice.value,
    currency: currentPrice.currency,

    end_time: listingDetails
      ? directText(
          listingDetails.inner,
          "EndTime"
        )
      : null,

    errors,

    structure_valid: true,
    structure_error: null
  };
}

function extractTagBlock(xml, tag) {
  const pattern = new RegExp(
    `<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${tag}\\s*>`,
    "i"
  );
  const match = String(xml || "").match(pattern);
  return match ? match[1] : null;
}

function classifyGetItem(parsed) {
  if (parsed?.structure_valid !== true) {
    return {
      status: "TRADING_STRUCTURE_INVALID",
      authoritative_terminal: false,
      authoritative_current_listing: false,
      authoritative_sold: false,
      outcome_status: null,
      sale_price: null
    };
  }

  if (!["Success", "Warning"].includes(parsed.ack)) {
    return {
      status: "TRADING_API_FAILURE",
      authoritative_terminal: false,
      authoritative_current_listing: false,
      authoritative_sold: false,
      outcome_status: null
    };
  }

  if (String(parsed.item_id) !== String(parsed.expected_item_id)) {
    return {
      status: "IDENTITY_MISMATCH",
      authoritative_terminal: false,
      authoritative_current_listing: false,
      authoritative_sold: false,
      outcome_status: null
    };
  }

  if (parsed.listing_status === "Active") {
    return {
      status: "ACTIVE_CONFIRMED",
      authoritative_terminal: false,
      authoritative_current_listing: true,
      authoritative_sold: false,
      outcome_status: null
    };
  }

  if (
    parsed.listing_status === "Completed" ||
    parsed.listing_status === "Ended"
  ) {
    if (!Number.isInteger(parsed.quantity_sold) || parsed.quantity_sold < 0) {
      return {
        status: "ENDED_PENDING_VERIFY",
        authoritative_terminal: false,
        authoritative_current_listing: false,
        authoritative_sold: false,
        outcome_status: null
      };
    }

    if (parsed.quantity_sold > 0) {
      if (
        !Number.isFinite(parsed.current_price) ||
        parsed.current_price < 0 ||
        !/^[A-Z]{3}$/.test(String(parsed.currency || ""))
      ) {
        return {
          status: "SOLD_PENDING_VERIFY",
          authoritative_terminal: false,
          authoritative_current_listing: false,
          authoritative_sold: false,
          outcome_status: null
        };
      }
      return {
        status: "SOLD_CONFIRMED",
        authoritative_terminal: true,
        authoritative_current_listing: false,
        authoritative_sold: true,
        outcome_status: "SOLD_VERIFIED",
        // This field is the price parsed from the directly fetched Trading
        // response. Callers must bind their RPC price to it exactly.
        sale_price: parsed.current_price,
        authoritative_sale_price: parsed.current_price
      };
    }

    return {
      status: "ENDED_NO_SALE_CONFIRMED",
      authoritative_terminal: true,
      authoritative_current_listing: false,
      authoritative_sold: false,
      outcome_status: "ENDED_NO_SALE",
      sale_price: null
    };
  }

  return {
    status: "UNKNOWN_LISTING_STATUS",
    authoritative_terminal: false,
    authoritative_current_listing: false,
    authoritative_sold: false,
    outcome_status: null
  };
}

async function resolveEbayGetItem(
  itemId,
  {
    token = process.env.EBAY_TRADING_AUTH_TOKEN,
    fetchImpl = globalThis.fetch,
    timeoutMs = 30000
  } = {}
) {
  if (!token) {
    return {
      status: "TRADING_TOKEN_MISSING",
      authoritative_terminal: false,
      authoritative_current_listing: false,
      authoritative_sold: false,
      outcome_status: null,
      resolver_version: RESOLVER_VERSION
    };
  }

  const payload = `<?xml version="1.0" encoding="utf-8"?>
<GetItemRequest xmlns="urn:ebay:apis:eBLBaseComponents">
  <RequesterCredentials>
    <eBayAuthToken>${escapeXml(token)}</eBayAuthToken>
  </RequesterCredentials>
  <ItemID>${escapeXml(itemId)}</ItemID>
</GetItemRequest>`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(TRADING_ENDPOINT, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "text/xml",
        "X-EBAY-API-CALL-NAME": "GetItem",
        "X-EBAY-API-SITEID": "0",
        "X-EBAY-API-COMPATIBILITY-LEVEL": "1455",
        "User-Agent": "GarnettWork-OutcomeEngine-V3/1.0"
      },
      body: payload
    });

    const responseBody = await response.text();
    const parsed = parseGetItemResponse(responseBody, itemId);
    const classification = classifyGetItem(parsed);

    return {
      ...classification,
      ...parsed,
      http_status: response.status,
      response_sha256: sha256(responseBody),
      resolver_version: RESOLVER_VERSION
    };
  } catch (error) {
    return {
      status: "TRADING_RESOLVER_ERROR",
      authoritative_terminal: false,
      authoritative_current_listing: false,
      authoritative_sold: false,
      outcome_status: null,
      error: error.message,
      resolver_version: RESOLVER_VERSION
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  RESOLVER_VERSION,
  parseGetItemResponse,
  classifyGetItem,
  resolveEbayGetItem
};
