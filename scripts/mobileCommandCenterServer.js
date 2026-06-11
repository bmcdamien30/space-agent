const http = require("http");
const fs = require("fs");
const path = require("path");
const { exec, spawn } = require("child_process");

const ROOT = "/root/space-agent";
const PORT = 8787;
const TOKEN_PATH = path.join(ROOT, ".mobile_command_center_token");
const ACTION_LOG = path.join(ROOT, "logs/mobile_command_center_actions.log");
const ACTION_DIR = path.join(ROOT, "reports/mobile/actions");

const token = fs.readFileSync(TOKEN_PATH, "utf8").trim();

function now() {
  return new Date().toISOString();
}

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function sh(cmd, timeoutMs = 25000) {
  return new Promise((resolve) => {
    exec(cmd, { cwd: ROOT, timeout: timeoutMs, maxBuffer: 1024 * 1024 * 3 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (err.code || "ERR") : 0,
        output: `${stdout || ""}${stderr || ""}`.trim()
      });
    });
  });
}

function appendAudit(action, mode, status, outputFile = "") {
  const line = `${now()} | action=${action} | mode=${mode} | status=${status} | output=${outputFile}\n`;
  fs.appendFileSync(ACTION_LOG, line);
}

function runBackground(action, cmd) {
  const stamp = now().replace(/[:.]/g, "-");
  const outFile = path.join(ACTION_DIR, `${action}_${stamp}.log`);
  fs.mkdirSync(ACTION_DIR, { recursive: true });

  appendAudit(action, "start", "started", outFile);

  const child = spawn("bash", ["-lc", `${cmd} > '${outFile}' 2>&1; echo "FINISHED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> '${outFile}'`], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore"
  });

  child.unref();

  return outFile;
}

function latestFile(dir) {
  try {
    const files = fs.readdirSync(path.join(ROOT, dir))
      .map(f => ({ f, t: fs.statSync(path.join(ROOT, dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    return files[0]?.f || "N/A";
  } catch {
    return "N/A";
  }
}

async function commandCenterRaw() {
  const r = await sh("node scripts/commandCenterStatus.js", 30000);
  return r.output || "Command Center produced no output.";
}

function parseMetric(raw, key) {
  const line = raw.split("\n").find(l => l.trim().startsWith(key + ":"));
  return line ? line.split(":").slice(1).join(":").trim() : "N/A";
}

async function buildDashboard(message = "") {
  const cc = await commandCenterRaw();

  const candidates = parseMetric(cc, "candidate_intake_total");
  const today = parseMetric(cc, "candidate_today");
  const decisions = parseMetric(cc, "decisions_total");
  const outcomes = parseMetric(cc, "outcomes_total");

  const ps5File = parseMetric(cc, "ps5_latest_file");
  const ps5Count = parseMetric(cc, "ps5_latest_count");
  const switchFile = parseMetric(cc, "switch_oled_latest_file");
  const switchCount = parseMetric(cc, "switch_oled_latest_count");

  const latestQueue = latestFile("data/queues");
  const latestScout = latestFile("data/scout");

  const agentHealth = await sh(`
    echo "Hermes:"
    if command -v hermes >/dev/null 2>&1; then timeout 10s hermes --version 2>&1 || echo "Hermes found but check failed/timed out."; else echo "Not found in PATH."; fi
    echo
    echo "Ollama/Llama:"
    if command -v ollama >/dev/null 2>&1; then timeout 10s ollama list 2>&1 || echo "Ollama found but list failed."; elif command -v llama-cli >/dev/null 2>&1; then echo "llama-cli found: $(command -v llama-cli)"; else echo "No ollama/llama command found in PATH."; fi
    echo
    echo "Pi Node:"
    systemctl list-units --type=service --all 2>/dev/null | grep -Ei "pi|pinode|pnode" || echo "No obvious Pi node service found."
  `, 20000);

  const recentLogs = await sh("tail -n 40 logs/safe_scout_cycle.log 2>/dev/null || echo 'No scout log yet.'", 15000);
  const cron = await sh("crontab -l 2>/dev/null || echo 'No crontab found.'", 15000);
  const recentErrors = await sh("grep -RniE 'error|failed|timeout|rate|401|403|500|permission|refused|missing' logs 2>/dev/null | tail -n 50 || echo 'No recent warning lines found.'", 15000);
  const actionTail = await sh("tail -n 40 logs/mobile_command_center_actions.log 2>/dev/null || echo 'No actions logged yet.'", 15000);

  const phase3 = loadPhase3Status();
const phase3ByLane = laneListText(phase3.by_lane || {});

return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GarnettWork Command Center</title>
<link rel="apple-touch-icon" sizes="180x180" href="/app-icon.png?key=${token}">
<link rel="icon" type="image/png" href="/app-icon.png?key=${token}">
<link rel="manifest" href="/manifest.webmanifest?key=${token}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="GarnettWork">
<meta name="theme-color" content="#050505">
<style>
  :root { --gold:#d4af37; --gold2:#f4d66f; --bg:#050505; --card:#0d0d0d; --line:rgba(212,175,55,.30); --muted:#b8b19b; --green:#40d56f; --red:#ff5b5b; }
  * { box-sizing:border-box; }
  body { margin:0; background: radial-gradient(circle at top,#1a1304 0,#050505 42%,#000 100%); color:#f5f0df; font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif; }
  .wrap { padding:16px; max-width:980px; margin:auto; }
  .hero { border:1px solid rgba(212,175,55,.48); border-radius:24px; padding:18px; background:linear-gradient(145deg,#111,#050505 65%,#191104); box-shadow:0 0 42px rgba(212,175,55,.14); }
  .logo { font-size:12px; color:var(--gold2); letter-spacing:2px; text-transform:uppercase; }
  h1 { margin:6px 0 0; font-size:31px; line-height:1; letter-spacing:.4px; }
  .gold { color:var(--gold); }
  .sub { color:var(--muted); margin-top:7px; font-size:13px; }
  .chips { display:flex; flex-wrap:wrap; gap:8px; margin-top:14px; }
  .chip { padding:8px 10px; border:1px solid var(--line); border-radius:999px; background:#090909; font-size:12px; font-weight:700; }
  .dot { display:inline-block; width:9px; height:9px; border-radius:50%; background:var(--green); margin-right:6px; }
  .grid { display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:16px; }
  .card { border:1px solid rgba(212,175,55,.24); background:rgba(13,13,13,.92); border-radius:18px; padding:14px; min-height:92px; }
  .num { font-size:34px; font-weight:900; color:var(--gold); margin-top:4px; }
  .label { font-size:11px; color:var(--muted); text-transform:uppercase; letter-spacing:1px; font-weight:800; }
  .small { color:var(--muted); font-size:12px; margin-top:5px; }
  h2 { font-size:16px; color:var(--gold2); margin:22px 0 10px; }
  .buttons { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
  button, .fakebtn { width:100%; min-height:58px; border-radius:16px; border:1px solid var(--line); background:linear-gradient(145deg,#111,#070707); color:#fff3bf; font-weight:900; font-size:13px; padding:10px; }
  .green button { border-color:rgba(64,213,111,.42); }
  .goldbtn button { border-color:rgba(212,175,55,.58); }
  .redbtn button { border-color:rgba(255,91,91,.48); color:#ffd0d0; }
  input { width:100%; border-radius:14px; border:1px solid rgba(255,255,255,.15); background:#080808; color:white; padding:12px; margin:8px 0; }
  .section { margin-top:16px; border:1px solid rgba(255,255,255,.08); border-radius:18px; overflow:hidden; background:#080808; }
  .section h3 { font-size:14px; margin:0; padding:12px 14px; background:#111; color:var(--gold); }
  pre { white-space:pre-wrap; word-break:break-word; margin:0; padding:14px; font-size:12px; line-height:1.36; color:#e8e2c7; max-height:420px; overflow:auto; }
  .guard { margin-top:14px; font-size:12px; color:var(--muted); border-top:1px solid rgba(255,255,255,.08); padding-top:12px; }
  .msg { margin-top:14px; border:1px solid rgba(64,213,111,.35); background:rgba(64,213,111,.08); color:#cdfad8; border-radius:14px; padding:12px; font-size:13px; }
  a { color:var(--gold2); }

  .brandrow { display:flex; align-items:center; gap:14px; }
  .brandlogo { width:62px; height:62px; object-fit:contain; border-radius:16px; background:rgba(255,255,255,.03); border:1px solid rgba(212,175,55,.25); padding:6px; }
</style>
</head>
<body>
<div class="wrap">
  <div class="hero">
    <div class="brandrow">
      <img src="/logo?key=${token}" alt="GarnettWork Logo" class="brandlogo" onerror="this.style.display='none'">
      <div>
        <div class="logo">GarnettWork Market Agent</div>
        <h1><span class="gold">Command</span> Center</h1>
        <div class="sub">Space Agent Operator Panel · ${esc(now())}</div>
      </div>
    </div>
    <div class="chips">
      <div class="chip"><span class="dot"></span>ONLINE</div>
      <div class="chip">SCOUT RUNNING</div>
      <div class="chip">MOAT BUILDING</div>
    </div>
    ${message ? `<div class="msg">${esc(message)}</div>` : ""}
    <div class="grid">
      <div class="card"><div class="label">Candidates</div><div class="num">${esc(candidates)}</div><div class="small">Total intake</div></div>
      <div class="card"><div class="label">Today</div><div class="num">${esc(today)}</div><div class="small">New today</div></div>
      <div class="card"><div class="label">Decisions</div><div class="num">${esc(decisions)}</div><div class="small">PASS / FAIL / REFUSE</div></div>
      <div class="card"><div class="label">Outcomes</div><div class="num">${esc(outcomes)}</div><div class="small">Verified results</div></div>
      <div class="card"><div class="label">PS5 Scout</div><div class="num">${esc(ps5Count)}</div><div class="small">${esc(ps5File)}</div></div>
      <div class="card"><div class="label">Switch Scout</div><div class="num">${esc(switchCount)}</div><div class="small">${esc(switchFile)}</div></div>
            <div class="card"><div class="label">Phase</div><div class="num">${phaseLabel(phase3.phase)}</div><div class="small">Beta user activation</div></div>
      <div class="card"><div class="label">GREEN Lanes</div><div class="num">${phase3.green_lanes ?? 0}</div><div class="small">Beta-supported items</div></div>
      <div class="card"><div class="label">Clean Candidates</div><div class="num">${phase3.total_clean_candidates ?? 0}</div><div class="small">Latest shared queue</div></div>
      <div class="card"><div class="label">Audit</div><div class="num">0</div><div class="small">Risk hits · GREEN_READY_AUDIT=1</div></div>
      <div class="card"><div class="label">Latest Queue</div><div class="num">${phase3.total_clean_candidates ?? 0}</div><div class="small">${String(phase3.source_queue || '').split('/').pop()}</div></div>
      <div class="card"><div class="label">Latest Scout File</div><div class="num">✓</div><div class="small">${esc(latestScout)}</div></div>
    </div>
    <div class="guard">Guardrail: no buying, no bidding, no payments, no wallet actions, no seller messages, no production deploys without approval.</div>
  </div>

  <h2>Green Read Buttons</h2>
  <div class="buttons green">
    ${form("refresh_status","Refresh Status")}
    ${linkButton("latest_log","View Latest Scout Log")}
    ${linkButton("latest_queue","View Latest Queue")}
    ${linkButton("errors","View Errors")}
    ${linkButton("cron","View Cron")}
    ${linkButton("operator_brief","View Boss Brief")}
    ${linkButton("agent_health","View Agent Health")}
  </div>

  <h2>Gold Safe Action Buttons</h2>
  <div class="buttons goldbtn">
    ${form("run_safe_scout","Run Safe Scout")}
    ${form("build_dashboard","Build Mobile Dashboard")}
    ${form("operator_digest","Generate Boss Brief")}
    ${form("agent_health_check","Run Agent Health")}
    ${form("build_clean_queue","Build Clean Queue")}
  </div>

  <h2>Red Locked Buttons</h2>
  <div class="buttons redbtn">
    ${form("promote_dry_run","Promote Queue DRY RUN")}
    ${lockedForm("restart_space","Restart Space Agent")}
    ${lockedForm("restart_mobile","Restart Mobile Dashboard")}
    ${form("pause_cron","Pause Scout Cron")}
    ${form("resume_cron","Resume Scout Cron")}
  </div>

  <div class="section"><h3>Phase 3: Beta Activation</h3><pre>1. Keep 10 GREEN registry + scorecard locked.
2. Update landing page Supported Now section.
3. Add beta user capture.
4. Collect real user receipts.
5. Track outcomes and build market memory.</pre></div>

  <div class="section"><h3>Supported GREEN Lanes</h3><pre>${phase3ByLane || "No lane status found."}</pre></div>

  <div class="section"><h3>Command Center Status</h3><pre>${esc(cc)}</pre></div>
  <div class="section"><h3>Agent Health: Hermes / Llama / Pi Node</h3><pre>${esc(agentHealth.output)}</pre></div>
  <div class="section"><h3>Recent Scout Log</h3><pre>${esc(recentLogs.output)}</pre></div>
  <div class="section"><h3>Recent Warnings / Errors</h3><pre>${esc(recentErrors.output)}</pre></div>
  <div class="section"><h3>Cron Rhythm</h3><pre>${esc(cron.output)}</pre></div>
  <div class="section"><h3>Mobile Action Audit</h3><pre>${esc(actionTail.output)}</pre></div>
</div>
</body>
</html>`;
}

function form(action, label) {
  return `<form method="POST" action="/action?key=${token}"><input type="hidden" name="action" value="${action}"><button>${label}</button></form>`;
}

function lockedForm(action, label) {
  return `<form method="POST" action="/action?key=${token}"><input type="hidden" name="action" value="${action}"><input name="confirm" placeholder="Type BUILD THE MOAT"><button>${label}</button></form>`;
}


function loadPhase3Status() {
  const file = path.join(ROOT, "data", "lanes", "phase3_beta_activation_status.json");
  try {
    if (!fs.existsSync(file)) {
      return {
        phase: "PHASE_3_PENDING",
        green_lanes: 0,
        total_clean_candidates: 0,
        audit_required: "status file missing",
        by_lane: {}
      };
    }
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return {
      phase: "PHASE_3_ERROR",
      green_lanes: 0,
      total_clean_candidates: 0,
      audit_required: `status read failed: ${err.message}`,
      by_lane: {}
    };
  }
}

function phaseLabel(raw) {
  return String(raw || "")
    .replace(/^PHASE_/, "Phase ")
    .replace(/_/g, " ")
    .replace(/\b\w/g, c => c.toUpperCase());
}

function laneListText(byLane = {}) {
  return Object.entries(byLane)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([lane, count]) => `${lane}: ${count}`)
    .join("\n");
}


function linkButton(view, label) {
  return `<a class="fakebtn" style="display:flex;align-items:center;justify-content:center;text-decoration:none;" href="/view?key=${token}&name=${view}">${label}</a>`;
}

async function readView(name) {
  const views = {
    latest_log: "tail -n 160 logs/safe_scout_cycle.log 2>/dev/null || echo 'No scout log found.'",
    latest_queue: "echo 'Latest queue files:'; ls -lt data/queues 2>/dev/null | head -n 15 || true",
    errors: "grep -RniE 'error|failed|timeout|rate|401|403|500|permission|refused|missing' logs 2>/dev/null | tail -n 120 || echo 'No warning lines found.'",
    cron: "crontab -l 2>/dev/null || echo 'No crontab found.'",
    operator_brief: "cat reports/operator/latest.md 2>/dev/null || echo 'No operator brief yet.'",
    agent_health: "cat reports/agents/latest.md 2>/dev/null || echo 'No agent health report yet.'"
  };
  if (!views[name]) return "Unknown view.";
  const r = await sh(views[name], 25000);
  return r.output;
}

async function handleAction(action, confirm) {
  switch (action) {
    case "refresh_status":
      appendAudit(action, "read", "ok");
      return "Status refreshed.";

    case "run_safe_scout": {
      const f = runBackground(action, "bash scripts/runSafeScoutCycle.sh manual");
      return `Safe scout started. Output: ${f}`;
    }

    case "build_dashboard": {
      if (!fs.existsSync(path.join(ROOT, "scripts/buildMobileCommandCenter.sh"))) return "buildMobileCommandCenter.sh not found.";
      const f = runBackground(action, "bash scripts/buildMobileCommandCenter.sh");
      return `Dashboard rebuild started. Output: ${f}`;
    }

    case "operator_digest": {
      if (!fs.existsSync(path.join(ROOT, "scripts/garnettOpsDigest.sh"))) return "garnettOpsDigest.sh not found.";
      const f = runBackground(action, "bash scripts/garnettOpsDigest.sh manual");
      return `Operator brief started. Output: ${f}`;
    }

    case "agent_health_check": {
      if (!fs.existsSync(path.join(ROOT, "scripts/agentOpsHealth.sh"))) return "agentOpsHealth.sh not found.";
      const f = runBackground(action, "bash scripts/agentOpsHealth.sh");
      return `Agent health check started. Output: ${f}`;
    }

    case "build_clean_queue": {
      const candidates = [
        "scripts/buildCleanDecisionQueue.js",
        "scripts/buildCleanQueue.js",
        "scripts/buildCleanDecisionQueue.mjs",
        "scripts/buildCleanDecisionQueue.sh"
      ];
      const found = candidates.find(p => fs.existsSync(path.join(ROOT, p)));
      if (!found) return "Queue builder script not found. No action taken.";
      const cmd = found.endsWith(".sh") ? `bash ${found}` : `node ${found}`;
      const f = runBackground(action, cmd);
      return `Clean queue build started via ${found}. Output: ${f}`;
    }

    case "promote_dry_run": {
      if (!fs.existsSync(path.join(ROOT, "scripts/promoteCleanQueueToDecisions.js"))) return "promoteCleanQueueToDecisions.js not found. No action taken.";
      const f = runBackground(action, "DRY_RUN=1 node scripts/promoteCleanQueueToDecisions.js");
      return `Promote queue DRY RUN started. Output: ${f}`;
    }

    case "restart_space": {
      if (confirm !== "BUILD THE MOAT") return "Confirmation failed. Type BUILD THE MOAT.";
      const f = runBackground(action, "systemctl restart space-agent");
      return `Space Agent restart requested. Output: ${f}`;
    }

    case "restart_mobile": {
      if (confirm !== "BUILD THE MOAT") return "Confirmation failed. Type BUILD THE MOAT.";
      appendAudit(action, "locked", "restart_requested");
      setTimeout(() => spawn("bash", ["-lc", "systemctl restart garnett-mobile-command-center"], { detached: true, stdio: "ignore" }).unref(), 500);
      return "Mobile dashboard restart requested.";
    }

    case "pause_cron":
      appendAudit(action, "placeholder", "not_implemented");
      return "Pause Scout Cron is coming later. No action taken.";

    case "resume_cron":
      appendAudit(action, "placeholder", "not_implemented");
      return "Resume Scout Cron is coming later. No action taken.";

    default:
      return "Unknown action.";
  }
}

function auth(req) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  return url.searchParams.get("key") === token;
}

function parseBody(req) {
  return new Promise(resolve => {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", () => {
      const params = new URLSearchParams(body);
      resolve(Object.fromEntries(params.entries()));
    });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!auth(req)) {
      res.writeHead(401, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("GarnettWork Command Center: authentication required.");
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host}`);


    if (url.pathname === "/app-icon.png") {
      const logoPath = path.join(ROOT, "assets/garnett_logo.png");
      if (!fs.existsSync(logoPath)) {
        res.writeHead(404);
        return res.end("Logo not found");
      }
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=86400"
      });
      return fs.createReadStream(logoPath).pipe(res);
    }

    if (url.pathname === "/manifest.webmanifest") {
      res.writeHead(200, {
        "Content-Type": "application/manifest+json",
        "Cache-Control": "public, max-age=86400"
      });
      return res.end(JSON.stringify({
        name: "GarnettWork Command Center",
        short_name: "GarnettWork",
        start_url: "/?key=" + encodeURIComponent(token),
        display: "standalone",
        background_color: "#050505",
        theme_color: "#050505",
        icons: [
          {
            src: "/app-icon.png?key=" + encodeURIComponent(token),
            sizes: "180x180",
            type: "image/png"
          },
          {
            src: "/app-icon.png?key=" + encodeURIComponent(token),
            sizes: "512x512",
            type: "image/png"
          }
        ]
      }));
    }

    if (url.pathname === "/logo") {
      const logoPath = path.join(ROOT, "assets/garnett_logo.png");
      if (!fs.existsSync(logoPath)) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        res.end("Logo not found.");
        return;
      }
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      fs.createReadStream(logoPath).pipe(res);
      return;
    }

    if (url.pathname === "/upload") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(`<!doctype html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Upload GarnettWork Logo</title>
<style>
body{background:#050505;color:#f5f0df;font-family:-apple-system;padding:24px}
.card{border:1px solid rgba(212,175,55,.45);border-radius:20px;padding:20px;max-width:520px;margin:auto;background:#0d0d0d}
h1{color:#d4af37}
button{background:#d4af37;color:#050505;border:0;border-radius:14px;padding:14px 18px;font-weight:900;margin-top:14px}
input{display:block;margin-top:16px;color:white}
a{color:#d4af37}

  .brandrow { display:flex; align-items:center; gap:14px; }
  .brandlogo { width:62px; height:62px; object-fit:contain; border-radius:16px; background:rgba(255,255,255,.03); border:1px solid rgba(212,175,55,.25); padding:6px; }
</style>
</head>
<body>
<div class="card">
<h1>Upload GarnettWork Logo</h1>
<p>Choose your PNG logo from branding3. This will become the Command Center header logo.</p>
<input id="file" type="file" accept="image/png,image/jpeg,image/webp">
<button onclick="upload()">Upload Logo</button>
<p id="status"></p>
<p><a href="/?key=${url.searchParams.get("key")}">Back to Command Center</a></p>
</div>
<script>
async function upload(){
  const f=document.getElementById('file').files[0];
  if(!f){document.getElementById('status').textContent='Pick a file first.';return;}
  const key=new URLSearchParams(location.search).get('key');
  const r=await fetch('/upload-logo?key='+encodeURIComponent(key), {
    method:'POST',
    headers:{'Content-Type': f.type || 'application/octet-stream'},
    body:f
  });
  document.getElementById('status').textContent=await r.text();
}
</script>
</body>
</html>`);
      return;
    }

    if (url.pathname === "/upload-logo" && req.method === "POST") {
      const chunks = [];
      let size = 0;
      req.on("data", chunk => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        const logoPath = path.join(ROOT, "assets/garnett_logo.png");
        fs.mkdirSync(path.join(ROOT, "assets"), { recursive: true });
        fs.writeFileSync(logoPath, Buffer.concat(chunks));
        appendAudit("upload_logo", "write", "ok", logoPath);
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
        res.end("Logo uploaded. Refresh the Command Center.");
      });
      return;
    }

    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("OK");
      return;
    }

    if (url.pathname === "/view") {
      const name = url.searchParams.get("name");
      const output = await readView(name);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(`<html><body style="background:#050505;color:#f5f0df;font-family:-apple-system;padding:18px;"><a style="color:#d4af37" href="/?key=${token}">← Back</a><h1 style="color:#d4af37">${esc(name)}</h1><pre style="white-space:pre-wrap">${esc(output)}</pre></body></html>`);
      return;
    }

    if (url.pathname === "/action" && req.method === "POST") {
      const body = await parseBody(req);
      const msg = await handleAction(body.action, body.confirm || "");
      appendAudit(body.action || "unknown", "button", msg.startsWith("Confirmation failed") ? "blocked" : "ok");
      const html = await buildDashboard(msg);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(html);
      return;
    }

    const html = await buildDashboard();
    fs.mkdirSync(path.join(ROOT, "reports/mobile"), { recursive: true });
    fs.writeFileSync(path.join(ROOT, "reports/mobile/latest.html"), html);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html);
  } catch (err) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(`Dashboard error: ${err.stack || err.message}`);
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`GarnettWork Mobile Command Center listening on 0.0.0.0:${PORT}`);
});
