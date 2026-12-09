/* global window, location, URLSearchParams, history */
// Interactive browser calculator engine for factlot.com/calculators/* and
// /texas/property-tax-protest-deadline/. Calls FactLot's keyless deterministic REST endpoints
// (/v1/calc/* and /v1/rules/*) so every browser result matches @factlot/calc bit-for-bit with
// versioned formula IDs, step-by-step audit trails, and warnings.
(function () {
  "use strict";
  var mount = document.querySelector("[data-fl-calc]");
  if (!mount) return;

  var slug = mount.getAttribute("data-fl-calc") || "";
  var endpoint = mount.getAttribute("data-fl-endpoint") || "";
  var rawExample = mount.getAttribute("data-fl-example") || "{}";
  var exampleInput = {};
  try {
    exampleInput = JSON.parse(rawExample);
  } catch {
    exampleInput = {};
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtMoney(n) {
    if (typeof n !== "number" || !isFinite(n)) return "—";
    var sign = n < 0 ? "-" : "";
    return (
      sign +
      "$" +
      Math.abs(n).toLocaleString("en-US", {
        minimumFractionDigits: Math.abs(n) < 1000 ? 2 : 0,
        maximumFractionDigits: Math.abs(n) < 1000 ? 2 : 0,
      })
    );
  }

  function fmtPct(n) {
    if (typeof n !== "number" || !isFinite(n)) return "—";
    return (n * 100).toFixed(2) + "%";
  }

  function numVal(id, fallback) {
    var el = mount.querySelector('[data-field="' + id + '"]');
    if (!el) return fallback;
    var v = parseFloat(el.value);
    return isFinite(v) ? v : fallback;
  }

  function strVal(id, fallback) {
    var el = mount.querySelector('[data-field="' + id + '"]');
    return el && el.value ? el.value.trim() : fallback;
  }

  var qs =
    typeof URLSearchParams === "function"
      ? new URLSearchParams(location.search)
      : null;

  var outputEl;
  var statusEl;
  var lastPayload = null;

  var sharedState = null;
  if (qs && qs.get("state")) {
    try {
      var parsed = JSON.parse(qs.get("state"));
      if (parsed && typeof parsed === "object") sharedState = parsed;
    } catch {
      sharedState = null;
    }
  }

  function renderResult(data) {
    if (!data || data.error) {
      var msg =
        (data && data.message) ||
        "Check inputs and try again (numeric values required).";
      outputEl.innerHTML =
        '<div class="fl-err"><strong>Input check:</strong> ' +
        esc(msg) +
        "</div>";
      return;
    }

    var v = data.value || {};
    var kpis = [];

    if (slug === "texas-unequal-appraisal") {
      kpis.push(["Median Adjusted Value", fmtMoney(v.median_adjusted_value)]);
      kpis.push(["Subject Value", fmtMoney(v.subject_value)]);
      kpis.push([
        "Subject vs. Median",
        (v.subject_minus_median > 0 ? "+" : "") +
          fmtMoney(v.subject_minus_median) +
          " (" +
          (v.subject_minus_median_pct > 0 ? "+" : "") +
          fmtPct(v.subject_minus_median_pct) +
          ")",
      ]);
      if (v.comparables_count) {
        kpis.push(["Comparables Analyzed", String(v.comparables_count)]);
      }
    } else if (slug === "net-effective-rent") {
      kpis.push([
        "Discounted NER",
        fmtMoney(v.discounted_net_effective_rent_psf) + " / SF / yr",
      ]);
      kpis.push([
        "Straight-Line NER",
        fmtMoney(v.net_effective_rent_psf) + " / SF / yr",
      ]);
      kpis.push(["Total Rent Due", fmtMoney(v.total_rent_due)]);
      kpis.push(["Landlord Concessions", fmtMoney(v.total_landlord_costs)]);
    } else if (slug === "direct-capitalization") {
      if (v.as_is_value != null)
        kpis.push(["Indicated As-Is Value", fmtMoney(v.as_is_value)]);
      if (v.stabilized_value != null)
        kpis.push(["Stabilized Value", fmtMoney(v.stabilized_value)]);
      if (v.implied_cap_rate != null)
        kpis.push(["Implied Cap Rate", fmtPct(v.implied_cap_rate)]);
      if (v.capitalized_income != null)
        kpis.push(["Capitalized NOI", fmtMoney(v.capitalized_income)]);
    } else if (slug === "debt-sizing") {
      kpis.push(["Maximum Loan Proceeds", fmtMoney(v.max_loan)]);
      kpis.push([
        "Binding Constraint",
        String(v.binding_constraint || "—").toUpperCase(),
      ]);
      if (v.loan_by_constraint) {
        if (v.loan_by_constraint.dscr != null)
          kpis.push(["DSCR Limit", fmtMoney(v.loan_by_constraint.dscr)]);
        if (v.loan_by_constraint.ltv != null)
          kpis.push(["LTV Limit", fmtMoney(v.loan_by_constraint.ltv)]);
        if (v.loan_by_constraint.debt_yield != null)
          kpis.push([
            "Debt Yield Limit",
            fmtMoney(v.loan_by_constraint.debt_yield),
          ]);
      }
    } else if (slug === "texas-protest-deadline") {
      kpis.push(["Statutory Filing Deadline", String(v.deadline || "—")]);
      kpis.push([
        "Governing Rule",
        v.governing_basis === "30_days_after_notice"
          ? "30 days after notice"
          : "Statutory May 15",
      ]);
      kpis.push([
        "Conservative File-By",
        String(v.conservative_file_by || v.deadline || "—"),
      ]);
    } else {
      var keys = Object.keys(v);
      for (var i = 0; i < keys.length && kpis.length < 4; i++) {
        var val = v[keys[i]];
        if (typeof val === "number") {
          kpis.push([
            keys[i].replace(/_/g, " "),
            Math.abs(val) < 1 &&
            val !== 0 &&
            /rate|irr|pct|cap|yield/i.test(keys[i])
              ? fmtPct(val)
              : val.toLocaleString("en-US", { maximumFractionDigits: 4 }),
          ]);
        } else if (typeof val === "string") {
          kpis.push([keys[i].replace(/_/g, " "), val]);
        }
      }
    }

    var kpiHtml = kpis.length
      ? '<div class="fl-kpis">' +
        kpis
          .map(function (k) {
            return (
              '<div class="fl-kpi"><span class="fl-kpi-label">' +
              esc(k[0]) +
              '</span><strong class="fl-kpi-val">' +
              esc(k[1]) +
              "</strong></div>"
            );
          })
          .join("") +
        "</div>"
      : "";

    var steps = Array.isArray(data.steps) ? data.steps : [];
    var stepsHtml = steps.length
      ? '<details class="fl-steps" open><summary>Deterministic audit trail (' +
        steps.length +
        " steps · <code>" +
        esc(
          data.formula ? data.formula.id + "@" + data.formula.version : slug,
        ) +
        "</code>)</summary>" +
        '<div class="tablewrap"><table><thead><tr><th>Step</th><th>Formula</th><th>Value</th></tr></thead><tbody>' +
        steps
          .slice(0, 18)
          .map(function (s) {
            var sv =
              typeof s.value === "number"
                ? s.value.toLocaleString("en-US", { maximumFractionDigits: 4 })
                : String(s.value == null ? "" : s.value);
            return (
              "<tr><td>" +
              esc(s.label || "") +
              "</td><td><code>" +
              esc(s.formula || "") +
              "</code></td><td><strong>" +
              esc(sv) +
              (s.unit ? " " + esc(s.unit) : "") +
              "</strong></td></tr>"
            );
          })
          .join("") +
        "</tbody></table></div></details>"
      : "";

    var warns = Array.isArray(data.warnings) ? data.warnings : [];
    var warnHtml = warns.length
      ? '<div class="fl-warns"><strong>Warnings:</strong><ul>' +
        warns
          .map(function (w) {
            return (
              "<li>" +
              esc(typeof w === "string" ? w : w.message || JSON.stringify(w)) +
              "</li>"
            );
          })
          .join("") +
        "</ul></div>"
      : "";

    var formulaLabel = data.formula
      ? data.formula.id + "@" + data.formula.version
      : slug;

    var shareBarHtml =
      '<div class="fl-share-bar">' +
      '<button type="button" class="fl-chip" data-fl-share data-track="calc_share">Copy Shareable Deal Link</button>' +
      '<button type="button" class="fl-chip" data-fl-print data-track="calc_print">Print / Save 1-Page PDF</button>' +
      '<span class="small" data-fl-share-msg></span>' +
      "</div>";

    var printFootHtml =
      '<div class="fl-print-foot">Verified deterministically on <strong>FactLot.com</strong> (' +
      esc(location.origin + location.pathname) +
      ") · Formula <code>" +
      esc(formulaLabel) +
      "</code> · Software for commercial real estate underwriting, not legal, appraisal, or tax advice.</div>";

    var ctaHtml =
      '<div class="fl-cta-bar">' +
      "<span>Run this deterministically over live Houston (HCAD) parcels in Claude, ChatGPT, or Cursor:</span> " +
      '<a href="/connect/" data-track="calc_cta_connect">Connect MCP Free</a> · ' +
      '<a href="/pricing/" data-track="calc_cta_pricing">Pro Plans</a>' +
      "</div>";

    outputEl.innerHTML =
      kpiHtml + warnHtml + shareBarHtml + stepsHtml + ctaHtml + printFootHtml;

    var shareBtn = outputEl.querySelector("[data-fl-share]");
    var shareMsg = outputEl.querySelector("[data-fl-share-msg]");
    if (shareBtn) {
      shareBtn.addEventListener("click", function () {
        var shareUrl = location.origin + location.pathname;
        if (lastPayload) {
          var serialized = JSON.stringify(lastPayload);
          if (serialized.length <= 1800) {
            var params = new URLSearchParams();
            params.set("state", serialized);
            shareUrl = location.origin + location.pathname + "?" + params.toString();
            try {
              history.replaceState(null, "", "?" + params.toString());
            } catch {
              /* ignore history errors */
            }
          }
        }
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard
            .writeText(shareUrl)
            .then(function () {
              if (shareMsg) shareMsg.textContent = "Copied shareable URL!";
            })
            .catch(function () {
              if (shareMsg) shareMsg.textContent = "URL updated in address bar.";
            });
        } else if (shareMsg) {
          shareMsg.textContent = "URL updated in address bar.";
        }
      });
    }

    var printBtn = outputEl.querySelector("[data-fl-print]");
    if (printBtn) {
      printBtn.addEventListener("click", function () {
        if (typeof window !== "undefined" && window.print) window.print();
      });
    }
  }

  function runCalc(payload) {
    if (!endpoint) return;
    lastPayload = payload;
    statusEl.textContent = "Computing verified result…";
    fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      credentials: "omit",
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        statusEl.textContent =
          data && !data.error
            ? "Verified via " +
              (data.formula
                ? data.formula.id + "@" + data.formula.version
                : "FactLot API")
            : "Check inputs";
        renderResult(data);
      })
      .catch(function () {
        statusEl.textContent = "Could not reach FactLot calculation API.";
      });
  }

  function buildTxUnequalUI() {
    var initVal = qs && qs.get("val") ? parseFloat(qs.get("val")) : 140647957;
    var initSf = qs && qs.get("sf") ? parseFloat(qs.get("sf")) : 1181743;
    var initLabel =
      (qs && qs.get("label")) || "1200 Smith St (Two Allen Center, Houston)";

    if (!isFinite(initVal) || initVal <= 0) initVal = 10000000;
    if (!isFinite(initSf) || initSf <= 0) initSf = 100000;

    var presets = {
      downtown: {
        label: "1200 Smith St (Downtown Houston Class-A)",
        val: 140647957,
        sf: 1181743,
        comps: [
          [
            "Comp 1 · Downtown Tower A",
            125000000,
            1150000,
            0,
            "Same CBD submarket",
          ],
          [
            "Comp 2 · Downtown Tower B",
            118500000,
            1120000,
            2,
            "Slightly older vintage",
          ],
          [
            "Comp 3 · Downtown Tower C",
            132000000,
            1210000,
            -2,
            "Superior lobby renovation",
          ],
          [
            "Comp 4 · Downtown Tower D",
            109000000,
            1080000,
            3,
            "Lower garage ratio",
          ],
          [
            "Comp 5 · Downtown Tower E",
            129500000,
            1190000,
            0,
            "Comparable Class-A CBD",
          ],
        ],
      },
      energy: {
        label: "Energy Corridor Class-A Campus (77079)",
        val: 42500000,
        sf: 310000,
        comps: [
          [
            "Comp 1 · Eldridge Office A",
            36200000,
            295000,
            2,
            "Slightly higher vacancy",
          ],
          [
            "Comp 2 · Katy Fwy Campus B",
            39400000,
            325000,
            0,
            "Same I-10 corridor",
          ],
          [
            "Comp 3 · Enclave Office C",
            34800000,
            288000,
            3,
            "Older 2008 build",
          ],
          [
            "Comp 4 · Dairy Ashford D",
            41000000,
            330000,
            -2,
            "Superior frontage",
          ],
          [
            "Comp 5 · Westlake Park E",
            37900000,
            305000,
            0,
            "Peer Energy Corridor Class-A",
          ],
        ],
      },
    };

    var defaultComps =
      qs && qs.get("val")
        ? [
            [
              "Comparable 1",
              Math.round(initVal * 0.89),
              Math.round(initSf * 0.97),
              0,
              "Same HCAD neighborhood",
            ],
            [
              "Comparable 2",
              Math.round(initVal * 0.92),
              Math.round(initSf * 1.02),
              2,
              "Condition adjustment",
            ],
            [
              "Comparable 3",
              Math.round(initVal * 0.86),
              Math.round(initSf * 0.95),
              3,
              "Age adjustment",
            ],
            [
              "Comparable 4",
              Math.round(initVal * 0.96),
              Math.round(initSf * 1.05),
              -2,
              "Location adjustment",
            ],
            [
              "Comparable 5",
              Math.round(initVal * 0.91),
              Math.round(initSf * 1.0),
              0,
              "Peer commercial asset",
            ],
          ]
        : presets.downtown.comps;

    mount.innerHTML =
      '<div class="fl-tool-head">' +
      "<h2>Interactive Texas §41.43 / §42.26 Unequal Appraisal Calculator</h2>" +
      '<div class="fl-presets">' +
      '<button type="button" class="fl-chip" data-preset="downtown">Load Downtown Houston Office</button>' +
      '<button type="button" class="fl-chip" data-preset="energy">Load Energy Corridor Office</button>' +
      "</div>" +
      "</div>" +
      '<div class="fl-grid">' +
      '<label>Subject Property Label<input type="text" data-field="subject_label" value="' +
      esc(initLabel) +
      '" /></label>' +
      '<label>Subject HCAD Appraised Value ($)<input type="number" data-field="subject_val" value="' +
      esc(initVal) +
      '" step="1000" /></label>' +
      '<label>Subject Improvement Area (SF)<input type="number" data-field="subject_sf" value="' +
      esc(initSf) +
      '" step="100" /></label>' +
      '<label>Normalize Comparables By<select data-field="normalize_by"><option value="improvement_area" selected>Value per SF ($/SF)</option><option value="none">Whole Value ($)</option></select></label>' +
      "</div>" +
      '<div class="fl-comp-wrap"><h3>Comparable Properties (Edit values, SF, or % adjustments)</h3>' +
      '<div class="tablewrap"><table class="fl-comp-table"><thead><tr><th>Comparable</th><th>Appraised Value ($)</th><th>Area (SF)</th><th>Adj (%)</th><th>Reason</th></tr></thead><tbody data-comps></tbody></table></div>' +
      "</div>" +
      '<div class="fl-actions">' +
      '<button type="button" class="button primary" data-run>Compute Median &amp; Audit Trail</button>' +
      '<button type="button" class="button" data-share>Copy Shareable Link</button>' +
      '<span class="fl-status" data-status></span>' +
      "</div>" +
      '<div class="fl-output" data-output></div>';

    var tbody = mount.querySelector("[data-comps]");
    outputEl = mount.querySelector("[data-output]");
    statusEl = mount.querySelector("[data-status]");

    function renderComps(rows) {
      tbody.innerHTML = rows
        .map(function (r, idx) {
          return (
            '<tr data-comp-row="' +
            idx +
            '">' +
            '<td><input type="text" data-c="label" value="' +
            esc(r[0]) +
            '" /></td>' +
            '<td><input type="number" data-c="val" value="' +
            esc(r[1]) +
            '" step="1000" /></td>' +
            '<td><input type="number" data-c="sf" value="' +
            esc(r[2]) +
            '" step="100" /></td>' +
            '<td><input type="number" data-c="adj" value="' +
            esc(r[3]) +
            '" step="0.5" /></td>' +
            '<td><input type="text" data-c="reason" value="' +
            esc(r[4]) +
            '" /></td>' +
            "</tr>"
          );
        })
        .join("");
    }
    renderComps(defaultComps);

    function collect() {
      var rows = tbody.querySelectorAll("tr");
      var comps = [];
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var val = parseFloat(r.querySelector('[data-c="val"]').value);
        var sf = parseFloat(r.querySelector('[data-c="sf"]').value);
        var adjPct = parseFloat(r.querySelector('[data-c="adj"]').value) || 0;
        var label =
          r.querySelector('[data-c="label"]').value.trim() || "Comp " + (i + 1);
        var reason =
          r.querySelector('[data-c="reason"]').value.trim() ||
          "Market adjustment";
        if (!isFinite(val) || val <= 0) continue;
        var comp = {
          id: "C" + (i + 1),
          label: label,
          county_fips: "201",
          value: val,
          value_basis: "appraised",
          adjustments:
            adjPct !== 0
              ? [
                  {
                    label: "market",
                    kind: "percent",
                    value: adjPct / 100,
                    reason: reason,
                  },
                ]
              : [],
        };
        if (isFinite(sf) && sf > 0) comp.improvement_area_sf = sf;
        comps.push(comp);
      }
      var subject = {
        id: "S",
        label: strVal("subject_label", "Subject Property"),
        county_fips: "201",
        value: numVal("subject_val", 1000000),
        value_basis: "appraised",
      };
      var subSf = numVal("subject_sf", 0);
      if (subSf > 0) subject.improvement_area_sf = subSf;
      return {
        tax_year: 2026,
        subject: subject,
        normalize_by: strVal("normalize_by", "improvement_area"),
        adjustment_combine: "sum",
        comparables: comps,
      };
    }

    mount.querySelectorAll("[data-preset]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var p = presets[btn.getAttribute("data-preset")];
        if (!p) return;
        mount.querySelector('[data-field="subject_label"]').value = p.label;
        mount.querySelector('[data-field="subject_val"]').value = p.val;
        mount.querySelector('[data-field="subject_sf"]').value = p.sf;
        renderComps(p.comps);
        runCalc(collect());
      });
    });

    mount.querySelector("[data-run]").addEventListener("click", function () {
      runCalc(collect());
    });

    mount.querySelector("[data-share]").addEventListener("click", function () {
      var u =
        location.origin +
        location.pathname +
        "?val=" +
        encodeURIComponent(numVal("subject_val", 0)) +
        "&sf=" +
        encodeURIComponent(numVal("subject_sf", 0)) +
        "&label=" +
        encodeURIComponent(strVal("subject_label", ""));
      if (history && history.replaceState) history.replaceState(null, "", u);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(u).catch(function () {});
      }
      statusEl.textContent = "Scenario link copied!";
    });

    runCalc(collect());
  }

  function buildNerUI() {
    var initArea = qs && qs.get("sf") ? parseFloat(qs.get("sf")) : 15000;
    var initRent = qs && qs.get("rent") ? parseFloat(qs.get("rent")) : 34;
    var initTerm = qs && qs.get("term") ? parseFloat(qs.get("term")) : 120;
    var initFree = qs && qs.get("free") ? parseFloat(qs.get("free")) : 10;
    var initTi = qs && qs.get("ti") ? parseFloat(qs.get("ti")) : 65;
    var initLc = qs && qs.get("lc") ? parseFloat(qs.get("lc")) : 204000;
    var initDisc = qs && qs.get("disc") ? parseFloat(qs.get("disc")) : 8;

    mount.innerHTML =
      '<div class="fl-tool-head">' +
      "<h2>Interactive Net Effective Rent (NER) Calculator</h2>" +
      '<div class="fl-presets">' +
      '<button type="button" class="fl-chip" data-preset="downtown">Downtown Houston Class-A ($34/SF, $65 TI, 10 mo free)</button>' +
      '<button type="button" class="fl-chip" data-preset="port">Port/Ship Channel Industrial ($9.50/SF NNN, 4 mo free)</button>' +
      "</div>" +
      "</div>" +
      '<div class="fl-grid">' +
      '<label>Leased Area (SF)<input type="number" data-field="area_sf" value="' +
      esc(initArea) +
      '" step="500" /></label>' +
      '<label>Starting Base Rent ($/SF/yr)<input type="number" data-field="rent" value="' +
      esc(initRent) +
      '" step="0.5" /></label>' +
      '<label>Lease Term (Months)<input type="number" data-field="term" value="' +
      esc(initTerm) +
      '" step="12" /></label>' +
      '<label>Free Rent (Abated Months)<input type="number" data-field="free" value="' +
      esc(initFree) +
      '" step="1" min="0" max="24" /></label>' +
      '<label>TI Allowance ($/SF)<input type="number" data-field="ti" value="' +
      esc(initTi) +
      '" step="5" /></label>' +
      '<label>Leasing Commissions (Total $)<input type="number" data-field="lc" value="' +
      esc(initLc) +
      '" step="5000" /></label>' +
      '<label>Discount Rate (% Annual)<input type="number" data-field="disc" value="' +
      esc(initDisc) +
      '" step="0.25" /></label>' +
      "</div>" +
      '<div class="fl-actions">' +
      '<button type="button" class="button primary" data-run>Compute NER &amp; Audit Trail</button>' +
      '<button type="button" class="button" data-share>Copy Shareable Link</button>' +
      '<span class="fl-status" data-status></span>' +
      "</div>" +
      '<div class="fl-output" data-output></div>';

    outputEl = mount.querySelector("[data-output]");
    statusEl = mount.querySelector("[data-status]");

    function collect() {
      var freeCount = Math.max(0, Math.min(36, Math.round(numVal("free", 0))));
      var abated = [];
      for (var i = 1; i <= freeCount; i++) abated.push(i);
      return {
        schedule: {
          commencement_date: "2026-01-01",
          term_months: Math.max(1, Math.round(numVal("term", 120))),
          area_sf: Math.max(1, numVal("area_sf", 10000)),
          starting_rent_psf_annual: Math.max(0.01, numVal("rent", 34)),
          abated_months: abated,
        },
        ti_allowance_psf: Math.max(0, numVal("ti", 0)),
        leasing_commissions: Math.max(0, numVal("lc", 0)),
        discount_rate_annual: Math.max(0, numVal("disc", 8)) / 100,
      };
    }

    var presets = {
      downtown: {
        area_sf: 15000,
        rent: 34,
        term: 120,
        free: 10,
        ti: 65,
        lc: 204000,
        disc: 8,
      },
      port: {
        area_sf: 100000,
        rent: 9.5,
        term: 84,
        free: 4,
        ti: 8,
        lc: 199500,
        disc: 7.5,
      },
    };

    mount.querySelectorAll("[data-preset]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var p = presets[btn.getAttribute("data-preset")];
        if (!p) return;
        Object.keys(p).forEach(function (k) {
          var el = mount.querySelector('[data-field="' + k + '"]');
          if (el) el.value = p[k];
        });
        runCalc(collect());
      });
    });

    mount.querySelector("[data-run]").addEventListener("click", function () {
      runCalc(collect());
    });

    mount.querySelector("[data-share]").addEventListener("click", function () {
      var u =
        location.origin +
        location.pathname +
        "?sf=" +
        encodeURIComponent(numVal("area_sf", 15000)) +
        "&rent=" +
        encodeURIComponent(numVal("rent", 34)) +
        "&term=" +
        encodeURIComponent(numVal("term", 120)) +
        "&free=" +
        encodeURIComponent(numVal("free", 10)) +
        "&ti=" +
        encodeURIComponent(numVal("ti", 65)) +
        "&lc=" +
        encodeURIComponent(numVal("lc", 0)) +
        "&disc=" +
        encodeURIComponent(numVal("disc", 8));
      if (history && history.replaceState) history.replaceState(null, "", u);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(u).catch(function () {});
      }
      statusEl.textContent = "Scenario link copied!";
    });

    runCalc(collect());
  }

  function buildDirectCapUI() {
    mount.innerHTML =
      '<div class="fl-tool-head">' +
      "<h2>Interactive Direct Capitalization (Cap Rate) Calculator</h2>" +
      '<div class="fl-presets">' +
      '<button type="button" class="fl-chip" data-preset="industrial">Houston Industrial NNN (6.25% cap)</button>' +
      '<button type="button" class="fl-chip" data-preset="office">Houston Suburban Office (8.25% cap)</button>' +
      "</div>" +
      "</div>" +
      '<div class="fl-grid">' +
      '<label>Net Operating Income (NOI $/yr)<input type="number" data-field="noi" value="1250000" step="25000" /></label>' +
      '<label>Market Cap Rate (%)<input type="number" data-field="cap" value="6.25" step="0.25" /></label>' +
      '<label>Annual Capital Reserves ($/yr)<input type="number" data-field="reserves" value="25000" step="5000" /></label>' +
      '<label>Lease-Up / CapEx Deduction ($)<input type="number" data-field="deduct" value="0" step="10000" /></label>' +
      "</div>" +
      '<div class="fl-actions">' +
      '<button type="button" class="button primary" data-run>Compute Valuation &amp; Audit Trail</button>' +
      '<span class="fl-status" data-status></span>' +
      "</div>" +
      '<div class="fl-output" data-output></div>';

    outputEl = mount.querySelector("[data-output]");
    statusEl = mount.querySelector("[data-status]");

    function collect() {
      return {
        noi: numVal("noi", 1250000),
        cap_rate: numVal("cap", 6.25) / 100,
        capital_reserve: numVal("reserves", 0),
        lease_up_deduction: numVal("deduct", 0),
      };
    }

    var presets = {
      industrial: { noi: 1250000, cap: 6.25, reserves: 25000, deduct: 0 },
      office: { noi: 1850000, cap: 8.25, reserves: 75000, deduct: 450000 },
    };

    mount.querySelectorAll("[data-preset]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var p = presets[btn.getAttribute("data-preset")];
        Object.keys(p).forEach(function (k) {
          mount.querySelector('[data-field="' + k + '"]').value = p[k];
        });
        runCalc(collect());
      });
    });

    mount.querySelector("[data-run]").addEventListener("click", function () {
      runCalc(collect());
    });
    runCalc(collect());
  }

  function buildDebtSizingUI() {
    mount.innerHTML =
      '<div class="fl-tool-head">' +
      "<h2>Interactive Commercial Debt Sizing Calculator (DSCR / LTV / Debt Yield)</h2>" +
      "</div>" +
      '<div class="fl-grid">' +
      '<label>Net Operating Income (NOI $/yr)<input type="number" data-field="noi" value="1000000" step="25000" /></label>' +
      '<label>Appraised / Purchase Value ($)<input type="number" data-field="value" value="15000000" step="250000" /></label>' +
      '<label>Interest Rate (% Annual)<input type="number" data-field="rate" value="6.25" step="0.125" /></label>' +
      '<label>Amortization (Years)<input type="number" data-field="amort" value="30" step="5" /></label>' +
      '<label>Minimum DSCR<input type="number" data-field="dscr" value="1.25" step="0.05" /></label>' +
      '<label>Maximum LTV (%)<input type="number" data-field="ltv" value="65" step="5" /></label>' +
      '<label>Minimum Debt Yield (%)<input type="number" data-field="dy" value="9.0" step="0.25" /></label>' +
      "</div>" +
      '<div class="fl-actions">' +
      '<button type="button" class="button primary" data-run>Compute Max Loan &amp; Binding Test</button>' +
      '<span class="fl-status" data-status></span>' +
      "</div>" +
      '<div class="fl-output" data-output></div>';

    outputEl = mount.querySelector("[data-output]");
    statusEl = mount.querySelector("[data-status]");

    function collect() {
      return {
        noi: numVal("noi", 1000000),
        value: numVal("value", 15000000),
        rate_annual: numVal("rate", 6.25) / 100,
        amortization_years: numVal("amort", 30),
        min_dscr: numVal("dscr", 1.25),
        max_ltv: numVal("ltv", 65) / 100,
        min_debt_yield: numVal("dy", 9.0) / 100,
      };
    }

    mount.querySelector("[data-run]").addEventListener("click", function () {
      runCalc(collect());
    });
    runCalc(collect());
  }

  function buildTxDeadlineUI() {
    mount.innerHTML =
      '<div class="fl-tool-head">' +
      "<h2>Interactive Texas Property Tax Protest Deadline Calculator (§41.44 &amp; §1.06)</h2>" +
      '<div class="fl-presets">' +
      '<button type="button" class="fl-chip" data-preset="early">2026 April Notice (May 15 governs)</button>' +
      '<button type="button" class="fl-chip" data-preset="late">2026 May 1 Notice (30-day rule + weekend roll)</button>' +
      '<button type="button" class="fl-chip" data-preset="next">2027 Statutory May 15 (Saturday roll)</button>' +
      "</div>" +
      "</div>" +
      '<div class="fl-grid">' +
      '<label>Tax Year<select data-field="tax_year"><option value="2026" selected>2026</option><option value="2027">2027</option></select></label>' +
      '<label>HCAD / CAD Notice Delivery Date (Optional)<input type="date" data-field="notice_date" value="2026-04-10" /></label>' +
      "</div>" +
      '<div class="fl-actions">' +
      '<button type="button" class="button primary" data-run>Compute Statutory Filing Deadline</button>' +
      '<span class="fl-status" data-status></span>' +
      "</div>" +
      '<div class="fl-output" data-output></div>';

    outputEl = mount.querySelector("[data-output]");
    statusEl = mount.querySelector("[data-status]");

    function collect() {
      var p = { tax_year: parseInt(strVal("tax_year", "2026"), 10) };
      var d = strVal("notice_date", "");
      if (d) p.notice_delivered_date = d;
      return p;
    }

    var presets = {
      early: { tax_year: "2026", notice_date: "2026-04-10" },
      late: { tax_year: "2026", notice_date: "2026-05-01" },
      next: { tax_year: "2027", notice_date: "" },
    };

    mount.querySelectorAll("[data-preset]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var p = presets[btn.getAttribute("data-preset")];
        mount.querySelector('[data-field="tax_year"]').value = p.tax_year;
        mount.querySelector('[data-field="notice_date"]').value = p.notice_date;
        runCalc(collect());
      });
    });

    mount.querySelector("[data-run]").addEventListener("click", function () {
      runCalc(collect());
    });
    runCalc(collect());
  }

  function buildJsonScenarioUI() {
    var initJson = sharedState || exampleInput;
    mount.innerHTML =
      '<div class="fl-tool-head">' +
      "<h2>Interactive Scenario Runner (Edit any input &amp; compute live)</h2>" +
      "</div>" +
      '<label class="fl-json-label">Scenario JSON Input<textarea class="fl-json" data-field="json" rows="10">' +
      esc(JSON.stringify(initJson, null, 2)) +
      "</textarea></label>" +
      '<div class="fl-actions">' +
      '<button type="button" class="button primary" data-run>Run Deterministic Calculation</button>' +
      '<span class="fl-status" data-status></span>' +
      "</div>" +
      '<div class="fl-output" data-output></div>';

    outputEl = mount.querySelector("[data-output]");
    statusEl = mount.querySelector("[data-status]");

    mount.querySelector("[data-run]").addEventListener("click", function () {
      var txt = strVal("json", "{}");
      try {
        runCalc(JSON.parse(txt));
      } catch (e) {
        renderResult({
          error: "JsonError",
          message: "Invalid JSON: " + e.message,
        });
      }
    });
    if (sharedState) runCalc(sharedState);
  }

  if (slug === "texas-unequal-appraisal") buildTxUnequalUI();
  else if (slug === "net-effective-rent") buildNerUI();
  else if (slug === "direct-capitalization") buildDirectCapUI();
  else if (slug === "debt-sizing") buildDebtSizingUI();
  else if (slug === "texas-protest-deadline") buildTxDeadlineUI();
  else buildJsonScenarioUI();
  if (
    sharedState &&
    (slug === "texas-unequal-appraisal" ||
      slug === "net-effective-rent" ||
      slug === "direct-capitalization" ||
      slug === "debt-sizing" ||
      slug === "texas-protest-deadline")
  ) {
    runCalc(sharedState);
  }
})();
