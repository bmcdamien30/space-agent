#!/usr/bin/env node
const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.GARNETT_PUBLIC_SITE_PORT || 8792);
// Staging is private by default. An operator must explicitly configure a
// host if they intend to expose this beta service through an approved path.
const HOST = String(process.env.GARNETT_PUBLIC_SITE_HOST || "127.0.0.1");
const ROOT = path.resolve(
  process.env.GARNETT_PUBLIC_SITE_ROOT || "/root/space-agent/site/garnettwork"
);
const API_TARGET = String(
  process.env.GARNETT_PUBLIC_API_TARGET || "http://127.0.0.1:8791"
);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": type,
    "X-GarnettWork": "public-site-v0"
  });
  res.end(body);
}

async function proxyApi(req, res) {
  const chunks = [];
  req.on("data", c => chunks.push(c));
  req.on("end", async () => {
    try {
      const body = Buffer.concat(chunks);
      const targetPath = req.url.startsWith("/api/teaser") ? "/api/teaser" : "/api/verify-listing";

      const upstream = await fetch(API_TARGET + targetPath, {
        method: req.method,
        headers: {
          "Content-Type": req.headers["content-type"] || "application/json"
        },
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body
      });

      const text = await upstream.text();
      res.writeHead(upstream.status, {
        "Content-Type": upstream.headers.get("content-type") || "application/json",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
      });
      res.end(text);
    } catch (err) {
      send(res, 502, JSON.stringify({
        error: "verify_api_unavailable",
        detail: String(err && err.message ? err.message : err)
      }, null, 2), "application/json; charset=utf-8");
    }
  });
}

function resolveFile(urlPath) {
  let p = decodeURIComponent(urlPath.split("?")[0]);

  if (p === "/" || p === "") p = "/index.html";
  if (p === "/garnettwork" || p === "/garnettwork/") p = "/index.html";
  if (p.startsWith("/garnettwork/")) p = p.replace("/garnettwork", "");
  if (p === "/teaser") p = "/teaser.html";
  if (p === "/beta") p = "/beta.html";

  const full = path.resolve(ROOT, "." + p);
  if (!full.startsWith(ROOT)) return null;

  return full;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    return send(res, 200, JSON.stringify({ ok: true }), "application/json; charset=utf-8");
  }

  if (req.url === "/health" || req.url === "/public-health") {
    return send(res, 200, JSON.stringify({
      ok: true,
      service: "garnettwork_public_site_v0",
      root: ROOT,
      api_target: API_TARGET,
      time: new Date().toISOString()
    }, null, 2), "application/json; charset=utf-8");
  }

  if (req.url.startsWith("/api/verify-listing") || req.url.startsWith("/api/teaser")) {
    return proxyApi(req, res);
  }

  const file = resolveFile(req.url);
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return send(res, 404, "GarnettWork file not found");
  }

  const ext = path.extname(file).toLowerCase();
  const type = TYPES[ext] || "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": type,
    "X-GarnettWork": "public-site-v0"
  });
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`GarnettWork public site v0 listening on http://${HOST}:${PORT}`);
});
