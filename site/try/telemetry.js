/* global window, location, URL, URLSearchParams, Blob */
// First-party visitor & conversion funnel telemetry for factlot.com (and factlease.com).
// Sends small aggregate events (page views, CTA clicks, scroll depth, calculator interaction,
// and anonymous tab-scoped funnel milestones) to /v1/telemetry with no cookies and no PII.
// When the operator sets CLARITY_PROJECT_ID on the Worker, also loads Microsoft Clarity for
// click heatmaps and session replays.
(function () {
  "use strict";
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    (typeof navigator !== "undefined" && navigator.webdriver)
  ) {
    return;
  }

  var host = (location.hostname || "").toLowerCase();
  var site = host.indexOf("factlease") !== -1 ? "factlease" : "factlot";
  var endpoint =
    site === "factlease"
      ? "https://api.factlot.com/v1/telemetry"
      : "/v1/telemetry";
  var path = location.pathname || "/";
  var dev = window.innerWidth && window.innerWidth < 768 ? "mobile" : "desktop";
  var startedAt = Date.now();
  var sentDwell = false;
  var sentToolTest = false;
  var sentScroll = {};

  function safeStoreGet(k) {
    try {
      return window.sessionStorage.getItem(k);
    } catch {
      return null;
    }
  }

  function safeStoreSet(k, v) {
    try {
      window.sessionStorage.setItem(k, v);
    } catch {
      // sessionStorage unavailable (private mode or sandbox)
    }
  }

  function classifyRef(rawRef, utmSource) {
    var src = (utmSource || "").toLowerCase().trim();
    if (src) {
      if (src.indexOf("chatgpt") !== -1 || src === "openai") return "chatgpt";
      if (src.indexOf("claude") !== -1 || src === "anthropic") return "claude";
      if (src.indexOf("perplexity") !== -1) return "perplexity";
      if (src.indexOf("gemini") !== -1) return "gemini";
      if (src.indexOf("copilot") !== -1) return "copilot";
      if (src.indexOf("google") !== -1) return "google";
      if (src.indexOf("bing") !== -1) return "bing";
      if (src.indexOf("linkedin") !== -1) return "linkedin";
      if (src.indexOf("github") !== -1) return "github";
      if (src.indexOf("npm") !== -1) return "npm";
      if (src === "x" || src.indexOf("twitter") !== -1) return "x_twitter";
      if (src.indexOf("reddit") !== -1) return "reddit";
      if (src.indexOf("factlease") !== -1) return "factlease";
    }
    if (!rawRef) return "direct";
    var refHost;
    try {
      refHost = new URL(rawRef).hostname.toLowerCase();
    } catch {
      return "other";
    }
    if (!refHost) return "direct";
    if (
      refHost.indexOf("chatgpt.com") !== -1 ||
      refHost.indexOf("openai.com") !== -1
    )
      return "chatgpt";
    if (refHost.indexOf("claude.ai") !== -1) return "claude";
    if (refHost.indexOf("perplexity.ai") !== -1) return "perplexity";
    if (refHost.indexOf("gemini.google") !== -1) return "gemini";
    if (refHost.indexOf("copilot.microsoft") !== -1) return "copilot";
    if (refHost.indexOf("google.") !== -1) return "google";
    if (refHost.indexOf("bing.com") !== -1) return "bing";
    if (refHost.indexOf("duckduckgo.com") !== -1) return "duckduckgo";
    if (refHost.indexOf("yahoo.com") !== -1) return "yahoo";
    if (refHost.indexOf("linkedin.com") !== -1 || refHost === "lnkd.in")
      return "linkedin";
    if (refHost.indexOf("github.com") !== -1) return "github";
    if (refHost.indexOf("npmjs.com") !== -1) return "npm";
    if (
      refHost === "t.co" ||
      refHost === "x.com" ||
      refHost.indexOf("twitter.com") !== -1
    )
      return "x_twitter";
    if (refHost.indexOf("reddit.com") !== -1) return "reddit";
    if (refHost.indexOf("factlease.com") !== -1) return "factlease";
    if (refHost.indexOf("factlot.com") !== -1) return "factlot";
    return "other";
  }

  function slug(str, max) {
    return String(str || "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, max || 28);
  }

  var params =
    typeof URLSearchParams === "function"
      ? new URLSearchParams(location.search)
      : null;
  var utmSource = params ? params.get("utm_source") || "" : "";
  var utmCampaign = params ? params.get("utm_campaign") || "" : "";
  var pageRef = classifyRef(document.referrer, utmSource);
  var sessionRef = safeStoreGet("fl_src");
  if (
    !sessionRef ||
    (pageRef !== "direct" && pageRef !== "factlot" && pageRef !== site)
  ) {
    sessionRef =
      pageRef === "factlot" && site === "factlot" ? "direct" : pageRef;
    safeStoreSet("fl_src", sessionRef);
  }

  function sendBeaconJson(payload) {
    var body = JSON.stringify(payload);
    try {
      if (typeof navigator.sendBeacon === "function") {
        var blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
        if (navigator.sendBeacon(endpoint, blob)) return;
      }
    } catch {
      // fall back to fetch
    }
    if (typeof fetch === "function") {
      fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "text/plain;charset=UTF-8" },
        body: body,
        credentials: "omit",
        keepalive: true,
      }).catch(function () {});
    }
  }

  function funnel(step) {
    var key = "fl_f_" + step;
    if (safeStoreGet(key)) return;
    safeStoreSet(key, "1");
    sendBeaconJson({
      t: "funnel",
      site: site,
      p: path,
      ref: sessionRef,
      step: step,
    });
  }

  function loadClarity(projectId) {
    if (!projectId || window.__flClarityLoaded) return;
    if (!/^[a-z0-9]{6,20}$/i.test(projectId)) return;
    window.__flClarityLoaded = true;
    window.clarity =
      window.clarity ||
      function () {
        (window.clarity.q = window.clarity.q || []).push(arguments);
      };
    var s = document.createElement("script");
    s.async = true;
    s.src = "https://www.clarity.ms/tag/" + encodeURIComponent(projectId);
    var first = document.getElementsByTagName("script")[0];
    if (first && first.parentNode) first.parentNode.insertBefore(s, first);
    else if (document.head) document.head.appendChild(s);
  }

  // 1. Initial page view + Clarity config check (one round-trip).
  var viewPayload = {
    t: "view",
    site: site,
    p: path,
    ref: pageRef,
    dev: dev,
  };
  if (utmSource) {
    viewPayload.utm_s = utmSource;
    if (utmCampaign) viewPayload.utm_c = utmCampaign;
  }

  if (typeof fetch === "function") {
    fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(viewPayload),
      credentials: "omit",
      keepalive: true,
    })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (data && typeof data.clarity === "string" && data.clarity) {
          loadClarity(data.clarity);
        }
      })
      .catch(function () {});
  } else {
    sendBeaconJson(viewPayload);
  }

  // Session funnel milestones on arrival.
  funnel("1_land");
  if (/^\/(pricing|connect|mcp-server|account|billing)(\/|$)/.test(path)) {
    funnel("3_high_intent");
  }

  // 2. Click tracking (CTAs, nav, checkout, free-key, submarkets, calculators, outbound links).
  function describeClick(el) {
    var explicit = el.getAttribute("data-track");
    if (explicit) return slug(explicit, 32);

    if (el.hasAttribute("data-free-key")) return "cta_free_key";

    var tag = (el.tagName || "").toLowerCase();
    if (tag === "a") {
      var rawHref = el.getAttribute("href") || "";
      if (rawHref.indexOf("/billing/checkout") !== -1) {
        if (rawHref.indexOf("plan=team") !== -1) return "checkout_team";
        if (rawHref.indexOf("interval=year") !== -1) return "checkout_pro_yr";
        return "checkout_pro_mo";
      }
      if (
        rawHref.indexOf("#free-key") !== -1 ||
        rawHref.indexOf("/account/free-key") !== -1
      ) {
        return "cta_free_key";
      }
      if (/^mailto:/i.test(rawHref)) return "cta_email";
      try {
        var u = new URL(rawHref, location.origin);
        if (u.hostname.toLowerCase() !== host) {
          var outHost = u.hostname.toLowerCase().replace(/^www\./, "");
          return "out_" + slug(outHost, 26);
        }
        var dest = u.pathname.replace(/^\/|\/$/g, "") || "home";
        dest = dest
          .replace(/^calculators\//, "calc_")
          .replace(/^houston\//, "hou_");
        return "go_" + slug(dest, 28);
      } catch {
        return "go_link";
      }
    }

    var label = (el.getAttribute("aria-label") || el.textContent || "").trim();
    return "btn_" + slug(label || tag, 26);
  }

  document.addEventListener(
    "click",
    function (ev) {
      var targetEl =
        ev.target && ev.target.closest
          ? ev.target.closest(
              'a, button, summary, [role="button"], [data-track]',
            )
          : null;
      if (!targetEl) return;

      var targetName = describeClick(targetEl);
      sendBeaconJson({
        t: "click",
        site: site,
        p: path,
        dev: dev,
        target: targetName,
      });

      if (
        targetName === "checkout_pro_mo" ||
        targetName === "checkout_pro_yr" ||
        targetName === "checkout_team" ||
        targetName === "cta_free_key"
      ) {
        funnel("3_high_intent");
        funnel("4_convert_click");
      } else if (
        targetName === "go_pricing" ||
        targetName === "go_connect" ||
        targetName === "go_mcp-server" ||
        targetName === "go_account"
      ) {
        funnel("3_high_intent");
      } else if (targetName.indexOf("out_") === 0) {
        sendBeaconJson({
          t: "engage",
          site: site,
          p: path,
          kind: "outbound",
          detail: targetName.slice(4),
        });
      }
    },
    { passive: true },
  );

  // 3. Copy tracking (visitors copying MCP URLs, npx commands, or API snippets).
  document.addEventListener(
    "copy",
    function () {
      sendBeaconJson({
        t: "engage",
        site: site,
        p: path,
        kind: "copy_cmd",
        detail: "clipboard",
      });
      funnel("2_engaged");
    },
    { passive: true },
  );

  // 4. Interactive testing tracking (calculators, inputs, forms, expandable panels).
  function markToolTest(kind) {
    if (sentToolTest) return;
    sentToolTest = true;
    sendBeaconJson({
      t: "engage",
      site: site,
      p: path,
      kind: "tool_test",
      detail: kind,
    });
    funnel("2_engaged");
  }

  document.addEventListener(
    "change",
    function (ev) {
      var tag =
        ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : "";
      if (tag === "input" || tag === "select" || tag === "textarea") {
        if (ev.target.id === "nav-toggle") return;
        markToolTest("input");
      }
    },
    { passive: true },
  );

  document.addEventListener(
    "submit",
    function () {
      markToolTest("submit");
    },
    { passive: true },
  );

  // 5. Scroll depth milestones (25%, 50%, 75%, 90%).
  var scrollRaf = false;
  function checkScroll() {
    scrollRaf = false;
    var doc = document.documentElement;
    var maxScroll = (doc.scrollHeight || 0) - window.innerHeight;
    if (maxScroll <= 100) return;
    var pct = Math.round(
      ((window.scrollY || doc.scrollTop || 0) / maxScroll) * 100,
    );
    var marks = [25, 50, 75, 90];
    for (var i = 0; i < marks.length; i++) {
      var m = marks[i];
      if (pct >= m && !sentScroll[m]) {
        sentScroll[m] = true;
        sendBeaconJson({
          t: "engage",
          site: site,
          p: path,
          kind: "scroll",
          detail: "pct_" + m,
        });
        if (m >= 50) funnel("2_engaged");
      }
    }
  }

  window.addEventListener(
    "scroll",
    function () {
      if (!scrollRaf) {
        scrollRaf = true;
        window.requestAnimationFrame(checkScroll);
      }
    },
    { passive: true },
  );

  // 6. Engaged dwell time when leaving the page.
  function flushDwell() {
    if (sentDwell) return;
    sentDwell = true;
    var sec = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
    var bucket =
      sec < 10
        ? "under_10s"
        : sec < 30
          ? "10_30s"
          : sec < 120
            ? "30_120s"
            : "over_2m";
    sendBeaconJson({
      t: "engage",
      site: site,
      p: path,
      kind: "dwell",
      detail: bucket,
    });
    if (sec >= 30) funnel("2_engaged");
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") flushDwell();
  });
  window.addEventListener("pagehide", flushDwell);
})();
