(function () {
  const form = document.getElementById("gw-live-teaser-form");
  if (!form) return;

  const result = document.getElementById("gw-live-teaser-result");
  const fullPacket = document.getElementById("gw-full-packet-link");

  function esc(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function money(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return "Not available";
    return "$" + n.toFixed(2);
  }

  function list(items) {
    if (!Array.isArray(items) || items.length === 0) return "<li>None detected in teaser.</li>";
    return items.map((item) => "<li>" + esc(item) + "</li>").join("");
  }

  form.addEventListener("submit", async function (event) {
    event.preventDefault();

    const laneSelect = document.getElementById("gw-lane");
    const laneLabel = laneSelect.options[laneSelect.selectedIndex] ? laneSelect.options[laneSelect.selectedIndex].text : "";
    const typedTitle = document.getElementById("gw-title").value.trim();

    const payload = {
      title: typedTitle || laneLabel,
      listing_url: document.getElementById("gw-url").value.trim(),
      price: Number(document.getElementById("gw-price").value),
      platform: document.getElementById("gw-platform").value,
      condition: document.getElementById("gw-condition").value,
      lane_hint: laneSelect.value,
      target_margin_pct: Number(
        document.getElementById("gw-target-margin")?.value || 25
      )
    };

    result.style.display = "block";
    result.className = "gw-teaser-result";
    result.innerHTML = "<strong>Checking GarnettWork market memory...</strong><p>Reading lane, price, risk flags, and proof requirements.</p>";
    fullPacket.style.display = "none";

    try {
      const response = await fetch("/api/verify-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        throw new Error("API returned " + response.status);
      }

      const data = await response.json();
      const verdict = String(data.verdict || "REFUSE").toUpperCase();
      const cls = verdict === "PASS" ? "pass" : verdict === "FAIL" ? "fail" : "refuse";

      const verifiedSources = Array.isArray(data.source_provenance)
        && data.source_provenance.some(source => source && source.verified === true);

      const evidenceStatus =
        data.evidence_status ||
        (verifiedSources ? "VERIFIED" : "LIMITED / UNVERIFIED");

      const rangeLabel =
        verifiedSources ? "Fair Range" : "Indicative Range";

      const maxSafeLabel =
        verifiedSources ? "Max Safe Buy" : "Indicative Max Safe Buy";

      result.className = "gw-teaser-result " + cls;
      result.innerHTML = `
        <div class="gw-verdict-line">
          <span>Teaser Verdict</span>
          <strong>${esc(verdict)}</strong>
        </div>
        <div class="gw-result-grid">
          <div><span>Lane</span><strong>${esc(data.lane)}</strong></div>
          <div><span>Evidence Status</span><strong>${esc(evidenceStatus)}</strong></div>
          <div><span>Indicative Price Signal</span><strong>${esc(data.indicative_verdict || "REFUSE")}</strong></div>
          <div><span>${esc(rangeLabel)}</span><strong>${money(data.fair_range && data.fair_range.low)} – ${money(data.fair_range && data.fair_range.high)}</strong></div>
          <div><span>${esc(maxSafeLabel)}</span><strong>${money(data.max_safe_buy && data.max_safe_buy.amount)}</strong></div>
        </div>
        <div class="gw-result-grid">
          <div><span>Buy Price</span><strong>${money(payload.price)}</strong></div>
          <div><span>${Number(payload.price) > Number(data.max_safe_buy && data.max_safe_buy.amount) ? "Over Safe Buy" : "Under Safe Buy"}</span><strong>${Number.isFinite(Number(data.max_safe_buy && data.max_safe_buy.amount)) ? money(Math.abs(Number(data.max_safe_buy.amount) - Number(payload.price))) : "Not available"}</strong></div>
        </div>
        <div class="gw-proof-columns">
          <div>
            <h4>Proof to confirm before buying</h4>
            <ul>${list(data.missing_proof)}</ul>
          </div>
          <div>
            <h4>Risk flags</h4>
            <ul>${list(data.risk_flags)}</ul>
          </div>
        </div>
        <p class="gw-small-note">
          Teaser v0 does not inspect listing photos yet. It shows the proof GarnettWork wants confirmed in the listing or from the seller before money moves. Full packet separates confirmed proof from still-missing proof.
        </p>
      `;

      fullPacket.textContent = "View Full Truth Packet";
      fullPacket.href = "#truth-packet-preview";
      fullPacket.onclick = function (e) {
        e.preventDefault();

        const decisionRecordId = data.decision_record_id || null;
        const receiptId = data.decision_receipt_id || null;

        const why = verdict === "PASS"
          ? "The buy price is inside GarnettWork's safe-buy discipline for this lane."
          : verdict === "FAIL"
            ? "The buy price is above GarnettWork's max safe buy for this lane."
            : "GarnettWork needs more proof before recommending this buy.";

        result.innerHTML += `
          <div id="truth-packet-preview" class="gw-truth-packet">
            <h3>Beta Truth Packet Preview</h3>
            <p class="gw-small-note">Live comps/photo inspection are coming next. This beta packet uses lane, price, condition, risk flags, and proof requirements.</p>

            <div class="gw-result-grid">
              <div><span>Final Verdict</span><strong>${esc(verdict)}</strong></div>
              <div><span>Condition</span><strong>${esc(payload.condition || "Not provided")}</strong></div>
              <div><span>Platform</span><strong>${esc(payload.platform)}</strong></div>
              <div><span>Decision Record</span><strong>${decisionRecordId ? esc(decisionRecordId) : "Not persisted in staging"}</strong></div>
              <div><span>Truth Receipt</span><strong>${receiptId ? esc(receiptId) : "Not issued"}</strong></div>
            </div>

            <h4>Why this verdict</h4>
            <p>${esc(why)}</p>

            <h4>What would change this decision</h4>
            <ul>
              <li>Price at or below max safe buy: ${money(data.max_safe_buy && data.max_safe_buy.amount)}</li>
              <li>Seller confirms missing proof before money moves.</li>
              <li>Condition, accessories, and serial/model proof match the listing.</li>
            </ul>

            <h4>Price intelligence</h4>
            <ul>
              <li>Fair market range: ${money(data.fair_range && data.fair_range.low)} – ${money(data.fair_range && data.fair_range.high)}</li>
              <li>Max safe buy: ${money(data.max_safe_buy && data.max_safe_buy.amount)}</li>
              <li>Buy price entered: ${money(payload.price)}</li>
            </ul>

            <h4>Proof to confirm before buying</h4>
            <ul>${list(data.missing_proof)}</ul>

            <h4>Risk flags</h4>
            <ul>${list(data.risk_flags)}</ul>

            <h4>Seller/operator questions</h4>
            <ul>
              <li>Can you confirm serial/IMEI or model identifier?</li>
              <li>Does it power on and work normally?</li>
              <li>Any repairs, locks, bans, missing parts, or defects?</li>
              <li>What accessories are included?</li>
            </ul>

            <h4>Walk-away triggers</h4>
            <ul>
              <li>Seller refuses proof or serial confirmation.</li>
              <li>Condition does not match what was entered.</li>
              <li>Locked, banned, damaged, or missing core accessories.</li>
              <li>Price stays above max safe buy.</li>
            </ul>

            <h4>Outcome follow-up</h4>
            <p>After buy/sell outcome, record actual sale price, fees, time-to-sale, and whether GarnettWork was followed or overridden.</p>
          </div>
        `;

        fullPacket.style.display = "none";
      };

      fullPacket.style.display = "inline-flex";
    } catch (error) {
      result.className = "gw-teaser-result refuse";
      result.innerHTML = `
        <div class="gw-verdict-line">
          <span>Live teaser unavailable</span>
          <strong>REFUSE</strong>
        </div>
        <p>The live API did not answer from this page yet. Use the email teaser button and check the web proxy for /api/verify-listing.</p>
      `;
    }
  });
})();
