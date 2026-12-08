import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  normalizeTelemetryPath,
  telemetryRoute,
  validClarityId,
} from "./telemetry.ts";
import type { Env } from "./types.ts";
import { resetUsageForTests } from "./usage.ts";

function fakeEnv(over: Partial<Env> = {}) {
  const kv = new Map<string, string>();
  const ae: { indexes?: string[]; blobs?: string[]; doubles?: number[] }[] = [];
  const env = {
    USAGE_COUNTERS_ENABLED: "true",
    KEYS: {
      get: async (k: string) => kv.get(k) ?? null,
      put: async (k: string, v: string) => {
        kv.set(k, v);
      },
      delete: async (k: string) => {
        kv.delete(k);
      },
    },
    USAGE: {
      writeDataPoint: (pt: {
        indexes?: string[];
        blobs?: string[];
        doubles?: number[];
      }) => ae.push(pt),
    },
    ...over,
  } as unknown as Env;
  return { env, kv, ae };
}

const HUMAN_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

describe("telemetry route (/v1/telemetry)", () => {
  it("normalizes long Houston submarket and calculator paths within 32 chars", () => {
    assert.equal(
      normalizeTelemetryPath(
        "/calculators/texas-unequal-appraisal/",
        "factlot",
      ),
      "/calc/tx-unequal",
    );
    assert.equal(
      normalizeTelemetryPath("/houston/north-houston-logistics/", "factlot"),
      "/houston/north-logistics",
    );
    assert.equal(
      normalizeTelemetryPath("/houston/energy-corridor/", "factlot"),
      "/houston/energy-corr",
    );
    assert.equal(normalizeTelemetryPath("/", "factlease"), "fl/");
    assert.equal(
      normalizeTelemetryPath("/westchase/", "factlease"),
      "fl/westchase",
    );
  });

  it("validates Microsoft Clarity project IDs safely", () => {
    assert.equal(validClarityId("q7x9k2m4p1"), "q7x9k2m4p1");
    assert.equal(validClarityId("  abc12345  "), "abc12345");
    assert.equal(validClarityId(""), null);
    assert.equal(validClarityId("<script>alert(1)</script>"), null);
  });

  it("records view, click, engage, funnel, and UTM events and returns clarity ID", async () => {
    resetUsageForTests({
      now: () => Date.UTC(2026, 11, 8, 22, 0, 0),
      sleep: async () => {},
    });
    const { env, ae } = fakeEnv({ CLARITY_PROJECT_ID: "factlot123" });

    const viewRes = await telemetryRoute(
      new Request("https://factlot.com/v1/telemetry", {
        method: "POST",
        headers: {
          "user-agent": HUMAN_UA,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          t: "view",
          site: "factlot",
          p: "/houston/energy-corridor/",
          ref: "chatgpt",
          dev: "desktop",
          utm_s: "linkedin",
          utm_c: "houston-launch",
        }),
      }),
      env,
      { "access-control-allow-origin": "*" },
    );
    assert.equal(viewRes.status, 200);
    const body = (await viewRes.json()) as { ok: boolean; clarity: string };
    assert.deepEqual(body, { ok: true, clarity: "factlot123" });

    const clickRes = await telemetryRoute(
      new Request("https://factlot.com/v1/telemetry", {
        method: "POST",
        headers: { "user-agent": HUMAN_UA, "content-type": "text/plain" },
        body: JSON.stringify({
          t: "click",
          site: "factlot",
          p: "/pricing/",
          dev: "desktop",
          target: "checkout_pro_mo",
        }),
      }),
      env,
      {},
    );
    assert.equal(clickRes.status, 204);

    const funnelRes = await telemetryRoute(
      new Request("https://factlot.com/v1/telemetry", {
        method: "POST",
        headers: { "user-agent": HUMAN_UA, "content-type": "text/plain" },
        body: JSON.stringify({
          t: "funnel",
          site: "factlot",
          p: "/pricing/",
          ref: "chatgpt",
          step: "4_convert_click",
        }),
      }),
      env,
      {},
    );
    assert.equal(funnelRes.status, 204);

    assert.ok(
      ae.some(
        (p) =>
          p.blobs?.[0] === "web_view" &&
          p.blobs?.[1] === "/houston/energy-corr" &&
          p.blobs?.[2] === "chatgpt",
      ),
    );
    assert.ok(
      ae.some(
        (p) =>
          p.blobs?.[0] === "web_utm" &&
          p.blobs?.[1] === "linkedin" &&
          p.blobs?.[2] === "houston-launch",
      ),
    );
    assert.ok(
      ae.some(
        (p) =>
          p.blobs?.[0] === "web_click" &&
          p.blobs?.[1] === "/pricing" &&
          p.blobs?.[2] === "checkout_pro_mo",
      ),
    );
    assert.ok(
      ae.some(
        (p) =>
          p.blobs?.[0] === "web_funnel" &&
          p.blobs?.[1] === "4_convert_click" &&
          p.blobs?.[2] === "chatgpt",
      ),
    );
  });

  it("ignores bots and crawlers cleanly with 204 and zero recorded points", async () => {
    resetUsageForTests();
    const { env, ae } = fakeEnv();
    const res = await telemetryRoute(
      new Request("https://factlot.com/v1/telemetry", {
        method: "POST",
        headers: {
          "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)",
        },
        body: JSON.stringify({ t: "view", p: "/" }),
      }),
      env,
      {},
    );
    assert.equal(res.status, 204);
    assert.equal(ae.length, 0);
  });
});
