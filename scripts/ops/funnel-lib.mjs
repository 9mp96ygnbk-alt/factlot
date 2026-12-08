// Summarizes and formats first-party visitor, click, engagement, and conversion funnel telemetry
// from the production usage KV records (deploy/cloudflare/src/telemetry.ts & usage.ts).
import { parseRecords, shiftDay } from "./usage-lib.mjs";

export { parseRecords };

export function windowWithToday(today, days = 7) {
  const list = [];
  for (let i = days - 1; i >= 0; i--) list.push(shiftDay(today, -i));
  return { today, window: list };
}

function collectCounters(records, days) {
  const set = new Set(days);
  const counters = new Map();
  const haveDays = new Set();
  for (const r of records) {
    if (!set.has(r.day)) continue;
    haveDays.add(r.day);
    for (const [k, n] of Object.entries(r.counters)) {
      if (Number.isFinite(n)) counters.set(k, (counters.get(k) ?? 0) + n);
    }
  }
  return { counters, haveDays: [...haveDays].sort() };
}

function groupBy(counters, event, dimIdx, filter = () => true) {
  const out = new Map();
  for (const [k, n] of counters) {
    const parts = k.split("|");
    if (parts[0] !== event || !filter(parts)) continue;
    const key = parts[dimIdx + 1] ?? "";
    out.set(key, (out.get(key) ?? 0) + n);
  }
  return out;
}

function groupPair(counters, event, idxA, idxB, sep = " → ") {
  const out = new Map();
  for (const [k, n] of counters) {
    const parts = k.split("|");
    if (parts[0] !== event) continue;
    const key = `${parts[idxA + 1] ?? ""}${sep}${parts[idxB + 1] ?? ""}`;
    out.set(key, (out.get(key) ?? 0) + n);
  }
  return out;
}

function sumMap(m) {
  let total = 0;
  for (const v of m.values()) total += v;
  return total;
}

function pct(num, den) {
  if (!den || den <= 0) return "—";
  return `${((num / den) * 100).toFixed(1)}%`;
}

export function summarizeFunnel(records, days) {
  const { counters, haveDays } = collectCounters(records, days);
  if (haveDays.length === 0) return undefined;

  const viewsByPage = groupBy(counters, "web_view", 0);
  const viewsByRef = groupBy(counters, "web_view", 1);
  const viewsByDev = groupBy(counters, "web_view", 2);

  const clicksByTarget = groupBy(counters, "web_click", 1);
  const clicksByPageTarget = groupPair(counters, "web_click", 0, 1);

  const engageByKind = groupBy(counters, "web_engage", 1);
  const scrollByMark = groupBy(
    counters,
    "web_engage",
    2,
    (p) => p[2] === "scroll",
  );
  const dwellByBucket = groupBy(
    counters,
    "web_engage",
    2,
    (p) => p[2] === "dwell",
  );
  const toolTestsByPage = groupBy(
    counters,
    "web_engage",
    0,
    (p) => p[2] === "tool_test",
  );
  const copyByPage = groupBy(
    counters,
    "web_engage",
    0,
    (p) => p[2] === "copy_cmd",
  );
  const outboundByHost = groupBy(
    counters,
    "web_engage",
    2,
    (p) => p[2] === "outbound",
  );

  const funnelSteps = groupBy(counters, "web_funnel", 0);
  const landBySource = groupBy(
    counters,
    "web_funnel",
    1,
    (p) => p[1] === "1_land",
  );
  const intentBySource = groupBy(
    counters,
    "web_funnel",
    1,
    (p) => p[1] === "3_high_intent",
  );
  const convertBySource = groupBy(
    counters,
    "web_funnel",
    1,
    (p) => p[1] === "4_convert_click",
  );

  const checkoutStart = sumMap(groupBy(counters, "checkout_start", 0));
  const checkoutComplete = sumMap(groupBy(counters, "checkout_complete", 0));
  const utmCampaigns = groupPair(counters, "web_utm", 0, 1, " / ");

  const land = funnelSteps.get("1_land") ?? 0;
  const engaged = funnelSteps.get("2_engaged") ?? 0;
  const highIntent = funnelSteps.get("3_high_intent") ?? 0;
  const convertClick = funnelSteps.get("4_convert_click") ?? 0;

  return {
    days: haveDays,
    views: {
      total: sumMap(viewsByPage),
      by_page: Object.fromEntries(viewsByPage),
      by_ref: Object.fromEntries(viewsByRef),
      by_device: Object.fromEntries(viewsByDev),
    },
    funnel: {
      "1_land": land,
      "2_engaged": engaged,
      "3_high_intent": highIntent,
      "4_convert_click": convertClick,
      "5_checkout_start": checkoutStart,
      "6_checkout_complete": checkoutComplete,
      rates: {
        land_to_engaged: pct(engaged, land),
        land_to_intent: pct(highIntent, land),
        land_to_convert_click: pct(convertClick, land),
        intent_to_convert_click: pct(convertClick, highIntent),
        checkout_to_paid: pct(checkoutComplete, checkoutStart),
      },
      by_source: {
        land: Object.fromEntries(landBySource),
        high_intent: Object.fromEntries(intentBySource),
        convert_click: Object.fromEntries(convertBySource),
      },
    },
    clicks: {
      total: sumMap(clicksByTarget),
      by_target: Object.fromEntries(clicksByTarget),
      by_page_target: Object.fromEntries(clicksByPageTarget),
    },
    engagement: {
      by_kind: Object.fromEntries(engageByKind),
      scroll: Object.fromEntries(scrollByMark),
      dwell: Object.fromEntries(dwellByBucket),
      tool_tests_by_page: Object.fromEntries(toolTestsByPage),
      copy_by_page: Object.fromEntries(copyByPage),
      outbound: Object.fromEntries(outboundByHost),
    },
    utm: Object.fromEntries(utmCampaigns),
  };
}

export function buildFunnelReport(records, today, days = 7) {
  const w = windowWithToday(today, days);
  return {
    today,
    window: { from: w.window[0], to: today, days: w.window },
    today_summary: summarizeFunnel(records, [today]),
    window_summary: summarizeFunnel(records, w.window),
  };
}

const NO = "—";

function topSection(title, todayObj, winObj, limit = 15) {
  const keys = new Set([
    ...Object.keys(todayObj ?? {}),
    ...Object.keys(winObj ?? {}),
  ]);
  const sorted = [...keys].sort(
    (a, b) =>
      (winObj?.[b] ?? todayObj?.[b] ?? 0) -
        (winObj?.[a] ?? todayObj?.[a] ?? 0) || a.localeCompare(b),
  );
  const rows = [[title, "", ""]];
  if (sorted.length === 0) {
    rows.push(["  (none yet)", todayObj ? "0" : NO, winObj ? "0" : NO]);
    return rows;
  }
  for (const k of sorted.slice(0, limit)) {
    rows.push([
      `  ${k}`,
      todayObj ? String(todayObj[k] ?? 0) : NO,
      winObj ? String(winObj[k] ?? 0) : NO,
    ]);
  }
  if (sorted.length > limit) {
    rows.push([`  (+${sorted.length - limit} more)`, "", ""]);
  }
  return rows;
}

export function formatFunnelReport(report) {
  const t = report.today_summary;
  const w = report.window_summary;
  const rows = [];
  const add = (...r) => rows.push(...r);
  const val = (pick) => [t ? String(pick(t)) : NO, w ? String(pick(w)) : NO];

  add(["CONVERSION FUNNEL (sessions)", "", ""]);
  add(["  1. Landed on site", ...val((s) => s.funnel["1_land"])]);
  add([
    "  2. Engaged (50%+ scroll / 30s+ / tool / copy)",
    ...val(
      (s) => `${s.funnel["2_engaged"]} (${s.funnel.rates.land_to_engaged})`,
    ),
  ]);
  add([
    "  3. High intent (Pricing / Connect / MCP / Account)",
    ...val(
      (s) => `${s.funnel["3_high_intent"]} (${s.funnel.rates.land_to_intent})`,
    ),
  ]);
  add([
    "  4. Clicked Convert (Checkout / Free Key CTA)",
    ...val(
      (s) =>
        `${s.funnel["4_convert_click"]} (${s.funnel.rates.land_to_convert_click})`,
    ),
  ]);
  add([
    "  5. Stripe Checkout opened (server verified)",
    ...val((s) => s.funnel["5_checkout_start"]),
  ]);
  add([
    "  6. Paid customer (Stripe completed)",
    ...val(
      (s) =>
        `${s.funnel["6_checkout_complete"]} (${s.funnel.rates.checkout_to_paid})`,
    ),
  ]);

  add(["", "", ""]);
  add(["TOTAL HUMAN PAGE VIEWS", ...val((s) => s.views.total)]);
  add(
    ...topSection(
      "Traffic sources (views)",
      t?.views.by_ref,
      w?.views.by_ref,
      15,
    ),
  );
  add(
    ...topSection(
      "Acquisition channels reaching High Intent",
      t?.funnel.by_source.high_intent,
      w?.funnel.by_source.high_intent,
      10,
    ),
  );
  add(
    ...topSection(
      "Acquisition channels clicking Convert/Checkout",
      t?.funnel.by_source.convert_click,
      w?.funnel.by_source.convert_click,
      10,
    ),
  );
  add(
    ...topSection("Top pages visited", t?.views.by_page, w?.views.by_page, 20),
  );
  add(...topSection("Device split", t?.views.by_device, w?.views.by_device, 5));
  add(["", "", ""]);
  add(["TOTAL CLICKS TRACKED", ...val((s) => s.clicks.total)]);
  add(
    ...topSection(
      "Top clicked buttons / CTAs / destinations",
      t?.clicks.by_target,
      w?.clicks.by_target,
      20,
    ),
  );
  add(
    ...topSection(
      "Top Page → Click journeys",
      t?.clicks.by_page_target,
      w?.clicks.by_page_target,
      20,
    ),
  );
  add(
    ...topSection(
      "Scroll depth milestones",
      t?.engagement.scroll,
      w?.engagement.scroll,
      6,
    ),
  );
  add(
    ...topSection(
      "Dwell time on page",
      t?.engagement.dwell,
      w?.engagement.dwell,
      6,
    ),
  );
  add(
    ...topSection(
      "Interactive calculator / tool tests (by page)",
      t?.engagement.tool_tests_by_page,
      w?.engagement.tool_tests_by_page,
      12,
    ),
  );
  add(
    ...topSection(
      "Code / MCP command copies (by page)",
      t?.engagement.copy_by_page,
      w?.engagement.copy_by_page,
      10,
    ),
  );
  add(
    ...topSection(
      "Outbound link clicks (by domain)",
      t?.engagement.outbound,
      w?.engagement.outbound,
      10,
    ),
  );
  add(...topSection("UTM campaigns (source / campaign)", t?.utm, w?.utm, 10));

  const width = Math.max(...rows.map((r) => r[0].length), 46) + 2;
  const head = `${"".padEnd(width)}${`today ${report.today}`.padStart(20)}${`${report.window.days.length}d to ${report.today}`.padStart(22)}`;
  const body = rows.map(
    ([label, a, b]) =>
      `${label.padEnd(width)}${a.padStart(20)}${b.padStart(22)}`,
  );

  return [
    "FactLot Visitor, Click & Conversion Funnel Report (UTC)",
    "",
    head,
    "-".repeat(head.length),
    ...body,
    "",
    "Note: First-party telemetry excludes bots/crawlers, is immune to ad-blockers, and flushes every ~30s.",
  ].join("\n");
}
