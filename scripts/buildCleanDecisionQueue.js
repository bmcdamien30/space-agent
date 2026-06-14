#!/usr/bin/env node

/*
GarnettWork Clean Decision Queue Builder v0.2

Purpose:
- Build a clean decision queue from latest PS5 Disc + Switch OLED scout files.
- Normalize different scout schemas:
  - Switch may use status: clean_candidate
  - PS5 may use scout_quality: clean_candidate
  - PS5 may use seller_username instead of seller
- No buying, bidding, seller messages, payments, or Supabase writes.
*/

const fs = require("fs");
const path = require("path");

const ROOT = "/root/space-agent";
const SCOUT_DIR = path.join(ROOT, "data", "scout");
const QUEUE_DIR = path.join(ROOT, "data", "queues");

fs.mkdirSync(QUEUE_DIR, { recursive: true });

function latestScout(prefix) {
  const files = fs.readdirSync(SCOUT_DIR)
    .filter(f => f.startsWith(prefix) && f.endsWith(".json"))
    .map(f => path.join(SCOUT_DIR, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);

  return files[0] || null;
}

function cleanNumber(v) {
  const n = Number(String(v ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function isPs5SlimTitle(title) {
  const t = String(title || "").toLowerCase();
  return /\bps5\s+slim\b/.test(t)
    || /\bplaystation\s+5\s+slim\b/.test(t)
    || /\bslim\s+disc\b/.test(t)
    || /\bdisc edition.*\bslim\b/.test(t)
    || /\bcfi-20\d{2}\b/.test(t)
    || /\bcfi-21\d{2}\b/.test(t);
}

function isRejectTitle(title) {
  const t = String(title || "").toLowerCase();

  const riskyTerms = [
    "parts",
    "repair",
    "broken",
    "for parts",
    "not working",
    "as-is",
    "as is",
    "no power",
    "banned",
    "empty box",
    "box only",
    "read description",
    "console only",
    "tablet only",
    "missing panel",
    "missing",
    "no controller",
    "no cables",
    "power cable only",
    "untested",
    "defective",
    "faulty",
      "refurbished",
      "renewed",
      "smoke odor",
      "no dock",
      "select a rank",
      "selectable set"
  ];

  return riskyTerms.some(term => t.includes(term)) || /\bread\b/.test(t) || /\blocked\b/.test(t);
}

function normalizeRow(r, sourceFile, fallbackLane = null) {
  const status = r.status || r.scout_quality || r.bucket || "";
  const total = cleanNumber(r.total_price ?? r.totalPrice ?? r.price ?? r.price_value);
  const price = cleanNumber(r.price ?? r.current_price ?? r.price_value ?? total);
  const shipping = cleanNumber(r.shipping ?? r.shipping_price ?? 0) ?? 0;

  return {
    lane: r.lane || fallbackLane || null,
    item_id: r.item_id || r.itemId || r.id || null,
    listing_url: r.listing_url || r.url || r.item_url || null,
    title: r.title || null,
    price,
    shipping,
    total_price: total,
    currency: r.currency || r.price_currency || "USD",
    condition: r.condition || r.conditionText || null,
    listing_type: r.listing_type || r.listingType || null,
    end_time: r.end_time || r.item_end_time || r.endTime || r.itemEndDate || r.auction_end_time || null,
    hours_to_end: Number.isFinite(Number(r.hours_to_end)) ? Number(r.hours_to_end) : null,
    seller: r.seller || r.seller_username || r.sellerName || null,
    status,
    flags: r.flags || [],
    source_file: path.basename(sourceFile),
    queued_at: new Date().toISOString()
  };
}

function loadCleanRows(prefix, fallbackLane = null) {
  const file = latestScout(prefix);
  if (!file) return { file: null, rows: [] };

  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const rawRows = Array.isArray(raw) ? raw :
    Array.isArray(raw.rows) ? raw.rows :
    Array.isArray(raw.items) ? raw.items :
    Array.isArray(raw.results) ? raw.results :
    [];

  const rows = rawRows
    .map(r => normalizeRow(r, file, fallbackLane))
    .filter(r => r.status === "clean_candidate")
    .filter(r => r.lane && r.item_id && r.listing_url && r.title && r.total_price)
      .filter(r => !(r.lane === "ps5_disc" && isPs5SlimTitle(r.title)))
    .filter(r => !isRejectTitle([r.title, r.condition, r.conditionText].join(" ")));

  return { file, rows };
}

function csvEscape(v) {
  const s = String(v ?? "");
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function writeCsv(file, rows) {
  const headers = [
    "lane",
    "item_id",
    "listing_url",
    "title",
    "price",
    "shipping",
    "total_price",
    "currency",
    "condition",
    "listing_type",
    "end_time",
    "hours_to_end",
    "seller",
    "status",
    "source_file",
    "queued_at"
  ];

  const lines = [
    headers.join(","),
    ...rows.map(r => headers.map(h => csvEscape(r[h])).join(","))
  ];

  fs.writeFileSync(file, lines.join("\n"), "utf8");
}

const sources = [
  loadCleanRows("ps5_disc_candidates_"),
  loadCleanRows("switch_oled_candidates_"),
  loadCleanRows("lane3-iphone15pro-128gb-unlocked-", "iphone_15_pro_128_unlocked"),
  loadCleanRows("lane4-iphone14pro-128gb-unlocked-", "iphone_14_pro_128_unlocked"),
  loadCleanRows("lane5-macbookairm1-8gb-256gb-", "macbook_air_m1_8_256"),
  loadCleanRows("lane6-macbookairm2-8gb-256gb-", "macbook_air_m2_8_256"),
  loadCleanRows("lane7-metaquest3-", "meta_quest_3"),
  loadCleanRows("lane8-metaquest3s-", "meta_quest_3s"),
  loadCleanRows("lane9-xboxseriesx-", "xbox_series_x"),
  loadCleanRows("lane10-steamdeck-lcd-512gb-", "steam_deck_lcd_512gb"),
  loadCleanRows("lane11-steamdeck-oled-512gb-", "steam_deck_oled_512gb"),
  loadCleanRows("lane12-steamdeck-oled-1tb-", "steam_deck_oled_1tb"),
  loadCleanRows("lane13-ipad-air-5th-64gb-wifi-", "ipad_air_5th_gen_64gb_wifi"),
  loadCleanRows("ps5_slim_disc_1tb_candidates_", "ps5_slim_disc_1tb"),
  loadCleanRows("lane15-switch2-console-", "nintendo_switch_2_console")
];

const rows = sources
  .flatMap(s => s.rows)
  .sort((a, b) => {
    if (a.lane !== b.lane) return a.lane.localeCompare(b.lane);
    return Number(a.total_price) - Number(b.total_price);
  });

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const jsonOut = path.join(QUEUE_DIR, `clean_decision_queue_${stamp}.json`);
const csvOut = path.join(QUEUE_DIR, `clean_decision_queue_${stamp}.csv`);

fs.writeFileSync(jsonOut, JSON.stringify(rows, null, 2), "utf8");
writeCsv(csvOut, rows);

const byLane = rows.reduce((acc, r) => {
  acc[r.lane] = (acc[r.lane] || 0) + 1;
  return acc;
}, {});

console.log("CLEAN DECISION QUEUE BUILT");
console.log("total_clean_candidates:", rows.length);
console.log("by_lane:", byLane);
console.log("sources:", sources.map(s => s.file));
console.log("json:", jsonOut);
console.log("csv:", csvOut);
console.log("first_10:", JSON.stringify(rows.slice(0, 10).map(r => ({
  lane: r.lane,
  total_price: r.total_price,
  title: r.title,
  listing_type: r.listing_type,
  end_time: r.end_time,
  hours_to_end: r.hours_to_end,
  seller: r.seller,
  url: r.listing_url
})), null, 2));
