import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildFunnelReport, formatFunnelReport } from "./funnel-lib.mjs";

describe("ops funnel report", () => {
  it("computes conversion funnel rates, traffic sources, clicks, and engagement", () => {
    const records = [
      {
        v: 1 as const,
        day: "2026-12-08",
        isolate: "iso1",
        updated: "2026-12-08T16:00:00Z",
        counters: {
          "web_view|/houston|google|desktop": 12,
          "web_view|/calc/tx-unequal|chatgpt|desktop": 8,
          "web_click|/houston|go_pricing|desktop": 5,
          "web_click|/pricing|checkout_pro_mo|desktop": 2,
          "web_engage|/calc/tx-unequal|tool_test|input": 6,
          "web_engage|/houston|scroll|pct_75": 9,
          "web_funnel|1_land|google|factlot": 10,
          "web_funnel|1_land|chatgpt|factlot": 10,
          "web_funnel|2_engaged|chatgpt|factlot": 8,
          "web_funnel|3_high_intent|chatgpt|factlot": 4,
          "web_funnel|4_convert_click|chatgpt|factlot": 2,
          "checkout_start|pro|month": 2,
          "checkout_complete|pro|webhook": 1,
        },
        callers: {},
      },
    ];
    const report = buildFunnelReport(records, "2026-12-08", 7);
    assert.equal(report.today_summary?.views.total, 20);
    assert.equal(report.today_summary?.funnel["1_land"], 20);
    assert.equal(report.today_summary?.funnel["4_convert_click"], 2);
    assert.equal(
      report.today_summary?.funnel.rates.land_to_convert_click,
      "10.0%",
    );
    assert.equal(report.today_summary?.funnel.rates.checkout_to_paid, "50.0%");

    const text = formatFunnelReport(report);
    assert.match(text, /CONVERSION FUNNEL/);
    assert.match(text, /checkout_pro_mo/);
    assert.match(text, /chatgpt/);
  });
});
