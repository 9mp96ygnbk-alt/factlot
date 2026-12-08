// Scoped Harris County (HCAD) & Texas Commercial Parcel Lookup widget for /houston/ and
// /texas/harris/. Queries FactLot's keyless public-record registry endpoints directly in the
// browser and links straight into the interactive Texas §42.26 Unequal Appraisal calculator.
(function () {
  "use strict";
  var mount = document.querySelector("[data-fl-hcad-lookup]");
  if (!mount) return;

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtMoney(n) {
    if (typeof n !== "number" || !isFinite(n)) return "—";
    return "$" + Math.round(n).toLocaleString("en-US");
  }

  mount.innerHTML =
    '<div class="fl-tool-head">' +
    "<h2>Live Harris County (HCAD) Commercial Parcel Lookup</h2>" +
    '<p class="small">Search 87,717 cited Harris County commercial parcels by Houston street address — instant public-record facts, no login required.</p>' +
    '<div class="fl-presets">' +
    '<button type="button" class="fl-chip" data-addr="1200 Smith St">1200 Smith St (Two Allen Center)</button>' +
    '<button type="button" class="fl-chip" data-addr="1000 Main St">1000 Main St (Downtown CBD)</button>' +
    '<button type="button" class="fl-chip" data-addr="2800 Post Oak Blvd">2800 Post Oak Blvd (Galleria)</button>' +
    "</div>" +
    "</div>" +
    '<div class="fl-lookup-row">' +
    '<input type="text" data-addr-input placeholder="Enter a Houston commercial street address (e.g. 1200 Smith St)" value="1200 Smith St" aria-label="Houston commercial street address" />' +
    '<button type="button" class="button primary" data-search>Search HCAD</button>' +
    "</div>" +
    '<div class="fl-status" data-status></div>' +
    '<div class="fl-results" data-results></div>' +
    '<div class="fl-detail" data-detail></div>';

  var inputEl = mount.querySelector("[data-addr-input]");
  var statusEl = mount.querySelector("[data-status]");
  var resultsEl = mount.querySelector("[data-results]");
  var detailEl = mount.querySelector("[data-detail]");

  function factVal(facts, predicate) {
    for (var i = 0; i < facts.length; i++) {
      if (facts[i].predicate === predicate) return facts[i];
    }
    return null;
  }

  function loadParcel(urn, sfFallback) {
    detailEl.innerHTML = '<p class="small">Loading cited HCAD record…</p>';
    fetch("/v1/registry/get", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ urn: urn }),
      credentials: "omit",
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        if (!data || data.error) {
          detailEl.innerHTML =
            '<div class="fl-err">' +
            esc((data && data.message) || "Parcel could not be loaded.") +
            "</div>";
          return;
        }
        var facts = Array.isArray(data.facts) ? data.facts : [];
        var appraised = factVal(facts, "parcel.appraised_value");
        var market = factVal(facts, "parcel.market_value");
        var owner = factVal(facts, "ownership.owner_of_record");
        var apn = factVal(facts, "parcel.apn");
        var area =
          factVal(facts, "building.gross_area_sf") ||
          factVal(facts, "parcel.improvement_area_sf");
        var yr = factVal(facts, "building.year_built");
        var nbhd = factVal(facts, "parcel.neighborhood_code");

        var valNum = appraised
          ? Number(appraised.value)
          : market
            ? Number(market.value)
            : 0;
        var sfNum = area ? Number(area.value) : Number(sfFallback || 0);
        var psf =
          valNum > 0 && sfNum > 0
            ? "$" + (valNum / sfNum).toFixed(2) + "/SF"
            : "—";
        var src =
          (appraised &&
            appraised.provenance &&
            appraised.provenance.sources &&
            appraised.provenance.sources[0]) ||
          (facts[0] &&
            facts[0].provenance &&
            facts[0].provenance.sources &&
            facts[0].provenance.sources[0]);

        var calcUrl =
          "/calculators/texas-unequal-appraisal/?val=" +
          encodeURIComponent(valNum || 0) +
          "&sf=" +
          encodeURIComponent(sfNum || 0) +
          "&label=" +
          encodeURIComponent(data.label || urn);

        detailEl.innerHTML =
          '<div class="fl-card">' +
          '<div class="fl-card-head"><h3>' +
          esc(data.label || urn) +
          "</h3><code>" +
          esc(data.urn) +
          "</code></div>" +
          '<div class="fl-kpis">' +
          '<div class="fl-kpi"><span class="fl-kpi-label">HCAD Appraised Value</span><strong class="fl-kpi-val">' +
          esc(valNum ? fmtMoney(valNum) : "—") +
          "</strong></div>" +
          '<div class="fl-kpi"><span class="fl-kpi-label">Improvement Area</span><strong class="fl-kpi-val">' +
          esc(sfNum ? sfNum.toLocaleString("en-US") + " SF" : "—") +
          "</strong></div>" +
          '<div class="fl-kpi"><span class="fl-kpi-label">Assessed $/SF</span><strong class="fl-kpi-val">' +
          esc(psf) +
          "</strong></div>" +
          '<div class="fl-kpi"><span class="fl-kpi-label">HCAD Account #</span><strong class="fl-kpi-val">' +
          esc(apn ? String(apn.value) : "—") +
          "</strong></div>" +
          "</div>" +
          '<dl class="fl-meta">' +
          (owner
            ? "<div><dt>Owner of Record</dt><dd>" +
              esc(owner.value) +
              "</dd></div>"
            : "") +
          (yr
            ? "<div><dt>Year Built</dt><dd>" + esc(yr.value) + "</dd></div>"
            : "") +
          (nbhd
            ? "<div><dt>HCAD Neighborhood Code</dt><dd><code>" +
              esc(nbhd.value) +
              "</code></dd></div>"
            : "") +
          (src
            ? "<div><dt>Primary Source Citation</dt><dd>" +
              esc(src.section || src.title || "HCAD Roll") +
              (appraised && appraised.as_of
                ? " (as of " + esc(appraised.as_of) + ")"
                : "") +
              "</dd></div>"
            : "") +
          "</dl>" +
          '<div class="fl-cta-bar">' +
          '<a class="button primary" href="' +
          esc(calcUrl) +
          '" data-track="hcad_to_unequal_calc">Check §42.26 Unequal Appraisal →</a> ' +
          '<a class="button" href="/pricing/" data-track="hcad_to_pro_history">Unlock 5-Year Roll History (Pro)</a>' +
          "</div>" +
          "</div>";
      })
      .catch(function () {
        detailEl.innerHTML =
          '<div class="fl-err">Could not fetch parcel details right now.</div>';
      });
  }

  function runSearch(q) {
    var query = String(q || "").trim();
    if (query.length < 3) {
      statusEl.textContent =
        "Enter at least 3 characters of a Houston street address.";
      return;
    }
    statusEl.textContent =
      "Searching 87,717 Harris County (HCAD) commercial parcels…";
    resultsEl.innerHTML = "";
    detailEl.innerHTML = "";

    fetch("/v1/registry/search_address", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: query,
        state: "TX",
        county_fips: "48201",
        limit: 6,
      }),
      credentials: "omit",
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (data) {
        var rows = data && Array.isArray(data.results) ? data.results : [];
        if (!rows.length) {
          statusEl.textContent =
            'No commercial Harris County parcel matched "' +
            query +
            '". Try a street number and name (e.g. 1200 Smith St).';
          return;
        }
        statusEl.textContent =
          "Found " +
          rows.length +
          " Harris County commercial match" +
          (rows.length === 1 ? "" : "es") +
          " — click any parcel for cited HCAD facts:";
        resultsEl.innerHTML =
          '<ul class="fl-match-list">' +
          rows
            .map(function (r) {
              var sf = r.improvement_area_sf
                ? Number(r.improvement_area_sf).toLocaleString("en-US") + " SF"
                : "Land / unstated SF";
              return (
                '<li><button type="button" class="fl-match" data-urn="' +
                esc(r.urn) +
                '" data-sf="' +
                esc(r.improvement_area_sf || 0) +
                '"><strong>' +
                esc(r.label) +
                "</strong><span>HCAD " +
                esc(r.account || "") +
                " · " +
                esc(r.property_category || "Commercial") +
                " · " +
                esc(sf) +
                "</span></button></li>"
              );
            })
            .join("") +
          "</ul>";

        resultsEl.querySelectorAll("[data-urn]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            loadParcel(
              btn.getAttribute("data-urn"),
              btn.getAttribute("data-sf"),
            );
          });
        });

        // Automatically open the top hit for instant value.
        loadParcel(rows[0].urn, rows[0].improvement_area_sf);
      })
      .catch(function () {
        statusEl.textContent =
          "Search temporarily unavailable. Try again shortly.";
      });
  }

  mount.querySelector("[data-search]").addEventListener("click", function () {
    runSearch(inputEl.value);
  });
  inputEl.addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      runSearch(inputEl.value);
    }
  });
  mount.querySelectorAll("[data-addr]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var a = btn.getAttribute("data-addr");
      inputEl.value = a;
      runSearch(a);
    });
  });
})();
