const fs = require("fs");
const path = require("path");

function loadEnv() {
  const envPath = path.join(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) throw new Error(".env not found at " + envPath);
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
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

function flagsFor(title, totalPrice) {
  const t = String(title || "").toLowerCase();
  const flags = [];

  if (!/(ps5|playstation 5)/i.test(t)) flags.push("wrong_product");
  if (!/(slim|cfi[- ]?20|cfi[- ]?2016|cfi[- ]?2018)/i.test(t)) flags.push("not_slim");
  if (!/(disc|disk|blu-ray|blu ray|drive)/i.test(t)) flags.push("disc_not_clear");
  if (!/(1\s*tb|1000\s*gb)/i.test(t)) flags.push("storage_not_1tb");

  if (/(digital edition|digital only|all digital)/i.test(t)) flags.push("digital_edition");
  if (/(825\s*gb|original|fat model|launch edition|cfi[- ]?10|cfi[- ]?11|cfi[- ]?12)/i.test(t)) flags.push("original_ps5_825gb");
  if (/(parts|repair|broken|as[- ]?is|untested|defective|does not work)/i.test(t)) flags.push("parts_repair");
  if (/(controller only|controllers only|accessory|accessories|faceplate|cover|plates|stand|vertical stand|disc drive only|drive only|box only|empty box)/i.test(t)) flags.push("accessory_only");
  if (/(bundle|lot|games? included|\+ game|\+ games|2x|3x|set of)/i.test(t)) flags.push("bundle_or_games");
  if (totalPrice != null && totalPrice > 650) flags.push("total_price_high");

  return flags;
}

function qualityFromFlags(flags) {
  const rejectFlags = new Set([
    "digital_edition",
    "original_ps5_825gb",
    "parts_repair",
    "bundle_or_games",
    "accessory_only",
    "wrong_product",
    "not_slim",
    "disc_not_clear",
    "storage_not_1tb"
  ]);

  if (flags.some(f => rejectFlags.has(f))) return "reject_candidate";
  if (flags.length) return "caution_candidate";
  return "clean_candidate";
}

async function getToken() {
  const id = process.env.EBAY_CLIENT_ID;
  const secret = process.env.EBAY_CLIENT_SECRET;
  if (!id || !secret) throw new Error("Missing EBAY_CLIENT_ID or EBAY_CLIENT_SECRET in .env");

  const basic = Buffer.from(`${id}:${secret}`).toString("base64");
  const body = "grant_type=client_credentials&scope=https://api.ebay.com/oauth/api_scope";

  const res = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`eBay token failed ${res.status}: ${text}`);
  return JSON.parse(text).access_token;
}

function ebayItemId(item) {
  const raw = item.itemId || "";
  const parts = String(raw).split("|");
  return parts.length >= 2 ? parts[1] : raw;
}

async function search(token, limit = 100) {
  const params = new URLSearchParams({
    q: "Sony PlayStation 5 Slim Disc 1TB console",
    limit: String(Math.min(limit, 200)),
    filter: "buyingOptions:{FIXED_PRICE},price:[300..600],priceCurrency:USD",
  });

  const url = `https://api.ebay.com/buy/browse/v1/item_summary/search?${params.toString()}`;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
    },
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`eBay search failed ${res.status}: ${text}`);
  return JSON.parse(text).itemSummaries || [];
}

async function main() {
  loadEnv();

  const limitArg = process.argv.includes("--limit")
    ? Number(process.argv[process.argv.indexOf("--limit") + 1])
    : 100;

  const outDir = "/root/space-agent/data/scout";
  fs.mkdirSync(outDir, { recursive: true });

  console.log("Getting eBay token...");
  const token = await getToken();
  console.log("TOKEN WORKING");

  console.log("Searching PS5 Slim Disc 1TB candidates...");
  const items = await search(token, limitArg);

  const seen = new Set();
  const candidates = items.map(item => {
    const itemId = ebayItemId(item);
    const price = moneyValue(item.price);
    const shipping = moneyValue(item.shippingOptions?.[0]?.shippingCost) ?? 0;
    const total = price == null ? null : Number((price + shipping).toFixed(2));
    const flags = flagsFor(item.title, total);

    return {
      lane: "ps5_slim_disc_1tb",
      item_id: itemId,
      listing_url: `https://www.ebay.com/itm/${itemId}`,
      title: item.title || "",
      price,
      shipping,
      total_price: total,
      condition: item.condition || null,
      listing_type: item.buyingOptions?.[0] || null,
      seller_username: item.seller?.username || null,
      seller_feedback_score: item.seller?.feedbackScore ?? null,
      seller_feedback_percentage: item.seller?.feedbackPercentage ?? null,
      flags,
      scout_quality: qualityFromFlags(flags),
      source: "ebay_browse_api",
      collected_at: new Date().toISOString(),
    };
  }).filter(c => {
    if (!c.item_id || seen.has(c.item_id)) return false;
    seen.add(c.item_id);
    return true;
  });

  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = `${outDir}/ps5_slim_disc_1tb_candidates_${ts}.json`;
  fs.writeFileSync(outPath, JSON.stringify(candidates, null, 2));

  const counts = candidates.reduce((acc, c) => {
    acc[c.scout_quality] = (acc[c.scout_quality] || 0) + 1;
    return acc;
  }, {});

  console.log("SCOUT COMPLETE");
  console.log("total:", candidates.length);
  console.log("counts:", counts);
  console.log("output:", outPath);
}

main().catch(err => {
  console.error("SCOUT FAILED:", err.message);
  process.exit(1);
});
