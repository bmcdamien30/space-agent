const fs = require("fs");
const path = require("path");

function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) throw new Error(".env not found");
  const lines = fs.readFileSync(envPath, "utf8").split("\n");
  for (const line of lines) {
    const clean = line.trim();
    if (!clean || clean.startsWith("#")) continue;
    const idx = clean.indexOf("=");
    if (idx === -1) continue;
    const key = clean.slice(0, idx).trim();
    const value = clean.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    process.env[key] = value;
  }
}

function moneyValue(obj) {
  if (!obj || obj.value == null) return null;
  const n = Number(obj.value);
  return Number.isFinite(n) ? n : null;
}

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const s = String(value);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function classifySwitch2Console(title, condition) {
  const t = `${title || ""} ${condition || ""}`.toLowerCase();

  const hasSwitch2 =
    /\bnintendo\s+switch\s+2\b/i.test(t) ||
    /\bswitch\s*2\b/i.test(t) ||
    /\bswitch2\b/i.test(t);

  if (!hasSwitch2) {
    return { status: "reject_candidate", reject_reason: "not Switch 2" };
  }

  const fatalRejects = [
    ["no console", "no console included"],
    ["tablet screen only", "tablet/screen only"],
    ["screen only", "screen only"],
    ["tablet only", "tablet only"],
    ["joys only", "incomplete console only"],
    ["joycons only", "incomplete console only"],
    ["joy cons only", "incomplete console only"],
    ["joy-cons only", "incomplete console only"],
    ["console & joycons only", "incomplete console only"],
    ["console and joycons only", "incomplete console only"],
    ["console w/joys only", "incomplete console only"],
    ["console with joys only", "incomplete console only"],
    ["console & joy cons only", "incomplete console only"],
    ["box + dock", "box/dock/accessory bundle"],
    ["box + joy", "box/accessory bundle"],
    ["dock + joy", "accessory bundle"],
    ["oled model", "misleading Switch 2 OLED claim"],
    ["pro controller", "accessory-heavy bundle"],
    ["donkey kong bananza", "game/accessory-heavy bundle"],
    ["pokemon pokopia", "game/accessory-heavy bundle"],
    ["for parts", "for parts"],
    ["parts only", "parts only"],
    ["parts/repair", "parts/repair"],
    ["parts repair", "parts/repair"],
    ["repair", "repair"],
    ["broken", "broken"],
    ["not working", "not working"],
    ["does not work", "not working"],
    ["no power", "no power"],
    ["untested", "untested"],
    ["damaged", "damaged"],
    ["as-is", "as-is"],
    ["as is", "as-is"],
    ["preorder", "preorder/presale"],
    ["pre-order", "preorder/presale"],
    ["presale", "preorder/presale"],
    ["pre sale", "preorder/presale"],
    ["empty box", "box only"],
    ["box only", "box only"],
  ];

  for (const [needle, reason] of fatalRejects) {
    if (t.includes(needle)) return { status: "reject_candidate", reject_reason: reason };
  }

  const consoleClearlyIncluded =
    /\bconsole\b/i.test(t) ||
    /\bsystem\b/i.test(t) ||
    /\bconsole bundle\b/i.test(t) ||
    /\bbundle\b/i.test(t);

  const accessoryOrGameTerms = [
    ["joy-con", "accessory only"],
    ["joy con", "accessory only"],
    ["joycon", "accessory only"],
    ["dock", "accessory only"],
    ["charger", "accessory only"],
    ["charging", "accessory only"],
    ["adapter", "accessory only"],
    ["case", "accessory only"],
    ["screen protector", "accessory only"],
    ["camera", "accessory only"],
    ["controller", "accessory only"],
    ["grip", "accessory only"],
    ["strap", "accessory only"],
    ["memory card", "accessory only"],
    ["micro sd", "accessory only"],
    ["microsd", "accessory only"],
    ["game card", "game only"],
    ["cartridge", "game only"],
    ["download code", "game only"],
    ["digital code", "game only"],
    ["game only", "game only"],
  ];

  for (const [needle, reason] of accessoryOrGameTerms) {
    if (t.includes(needle) && !consoleClearlyIncluded) {
      return { status: "reject_candidate", reject_reason: reason };
    }
  }

  if (t.includes("mario kart world") && !consoleClearlyIncluded) {
    return { status: "reject_candidate", reject_reason: "game only" };
  }

  if (!consoleClearlyIncluded) {
    return { status: "caution_candidate", reject_reason: "console/system not clearly stated" };
  }

  return { status: "clean_candidate", reject_reason: "" };
}

async function getToken() {
  const clientId = process.env.EBAY_CLIENT_ID;
  const clientSecret = process.env.EBAY_CLIENT_SECRET;
  const env = process.env.EBAY_ENV || "production";

  if (!clientId || !clientSecret) {
    throw new Error("Missing EBAY_CLIENT_ID or EBAY_CLIENT_SECRET in .env");
  }

  const tokenUrl =
    env === "sandbox"
      ? "https://api.sandbox.ebay.com/identity/v1/oauth2/token"
      : "https://api.ebay.com/identity/v1/oauth2/token";

  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

  const res = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basicAuth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      scope: "https://api.ebay.com/oauth/api_scope",
    }),
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`OAuth failed HTTP ${res.status}: ${text}`);
  return JSON.parse(text).access_token;
}

async function searchEbay(token) {
  const url = new URL("https://api.ebay.com/buy/browse/v1/item_summary/search");
  url.searchParams.set("q", "Nintendo Switch 2 Console");
  url.searchParams.set("limit", "100");

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "X-EBAY-C-MARKETPLACE-ID": process.env.EBAY_MARKETPLACE_ID || "EBAY_US",
    },
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`Browse search failed HTTP ${res.status}: ${text}`);
  return JSON.parse(text).itemSummaries || [];
}

function normalize(item) {
  const price = moneyValue(item.price);
  const shipping =
    item.shippingOptions && item.shippingOptions[0]
      ? moneyValue(item.shippingOptions[0].shippingCost)
      : null;

  const total =
    price === null
      ? null
      : Number((price + (shipping || 0)).toFixed(2));

  const title = item.title || "";
  const condition = item.condition || "";
  const verdict = classifySwitch2Console(title, condition);

  return {
    lane: "nintendo_switch_2_console",
    item_id: item.itemId || "",
    listing_url: item.itemWebUrl || "",
    title,
    price,
    shipping,
    total_price: total,
    currency: item.price ? item.price.currency : "",
    condition,
    listing_type: Array.isArray(item.buyingOptions) ? item.buyingOptions.join("|") : "",
    seller: item.seller ? item.seller.username || "" : "",
    status: verdict.status,
    reject_reason: verdict.reject_reason,
    scanned_at: new Date().toISOString(),
  };
}

function writeOutputs(records) {
  const outDir = path.join(process.cwd(), "data", "scout");
  fs.mkdirSync(outDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const jsonPath = path.join(outDir, `lane15-switch2-console-${stamp}.json`);
  const csvPath = path.join(outDir, `lane15-switch2-console-${stamp}.csv`);

  fs.writeFileSync(jsonPath, JSON.stringify(records, null, 2));

  const headers = Object.keys(records[0] || {
    lane: "", item_id: "", listing_url: "", title: "", price: "", shipping: "",
    total_price: "", currency: "", condition: "", listing_type: "", seller: "",
    status: "", reject_reason: "", scanned_at: ""
  });

  const rows = [headers.join(",")].concat(
    records.map(r => headers.map(h => csvEscape(r[h])).join(","))
  );

  fs.writeFileSync(csvPath, rows.join("\n"));

  return { jsonPath, csvPath };
}

async function main() {
  loadEnv();
  const token = await getToken();
  const items = await searchEbay(token);
  const records = items.map(normalize);
  const files = writeOutputs(records);

  const counts = records.reduce((acc, r) => {
    acc[r.status] = (acc[r.status] || 0) + 1;
    return acc;
  }, {});

  console.log("SWITCH 2 CONSOLE SCOUT COMPLETE");
  console.log("total:", records.length);
  console.log("counts:", counts);
  console.log("json:", files.jsonPath);
  console.log("csv:", files.csvPath);
  console.log("sample:", records.slice(0, 3));
}

main().catch(err => {
  console.error("SCOUT FAILED");
  console.error(err.message);
  process.exit(1);
});
