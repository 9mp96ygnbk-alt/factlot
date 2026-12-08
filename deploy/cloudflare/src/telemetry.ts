/**
 * First-party visitor & conversion funnel telemetry (/v1/telemetry).
 *
 * Accepts tiny JSON beacons from factlot.com (same-origin) and factlease.com (CORS), strips any
 * automated crawler traffic, normalizes every dimension to a bounded slug (<=32 chars, no PII, no
 * IP addresses, no emails or query strings), and records counts into the existing usage counters
 * (KV + Workers Analytics Engine). On initial page views, also returns the optional Microsoft
 * Clarity project ID (CLARITY_PROJECT_ID) when configured.
 */
import type { Env } from "./types.ts";
import { countEvent } from "./usage.ts";

const MAX_BODY_BYTES = 2048;

const BOT_UA =
  /bot|crawl|spider|slurp|headless|lighthouse|pingdom|uptime|pagespeed|curl\/|wget\/|python-requests|go-http-client|chatgpt-user|claudebot|perplexitybot|oai-searchbot|gptbot|bytespider|semrush|ahrefs|mj12bot/i;

const CLARITY_ID_RE = /^[a-z0-9]{6,20}$/i;

const ALLOWED_REFS = new Set([
  "direct",
  "google",
  "bing",
  "duckduckgo",
  "yahoo",
  "chatgpt",
  "claude",
  "perplexity",
  "gemini",
  "copilot",
  "linkedin",
  "github",
  "npm",
  "x_twitter",
  "reddit",
  "factlease",
  "factlot",
  "other",
]);

const ALLOWED_FUNNEL_STEPS = new Set([
  "1_land",
  "2_engaged",
  "3_high_intent",
  "4_convert_click",
]);

const ALLOWED_ENGAGE_KINDS = new Set([
  "scroll",
  "dwell",
  "tool_test",
  "copy_cmd",
  "outbound",
]);

export function validClarityId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return CLARITY_ID_RE.test(trimmed) ? trimmed : null;
}

/** Compact, human-readable slug bounded to 32 chars so usage.ts dim() never collapses it to "other". */
export function telemetrySlug(raw: unknown, fallback = "other"): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_./-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return cleaned || fallback;
}

/** Normalize a site path into a readable <=32 char route group, preserving Houston submarkets & calculators. */
export function normalizeTelemetryPath(
  rawPath: unknown,
  site: "factlot" | "factlease",
): string {
  const rootPath = site === "factlease" ? "fl/" : "/";
  if (typeof rawPath !== "string" || !rawPath.startsWith("/")) {
    return rootPath;
  }
  let p = (rawPath.split(/[?#]/)[0] ?? "/").toLowerCase().trim();
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);

  // Shorten long prefixes so every calculator & Houston submarket stays under 32 chars.
  p = p
    .replace(/^\/calculators\//, "/calc/")
    .replace(/^\/texas-unequal-appraisal$/, "/tx-unequal")
    .replace("/texas-unequal-appraisal", "/tx-unequal")
    .replace("/yield-maintenance-defeasance", "/defeasance")
    .replace("/lease-proposal-comparison", "/proposal-cmp")
    .replace("/direct-capitalization", "/direct-cap")
    .replace("/north-houston-logistics", "/north-logistics")
    .replace("/texas-medical-center", "/tx-med-center")
    .replace("/port-ship-channel", "/port-ship")
    .replace("/katy-west-houston", "/katy-west")
    .replace("/galleria-uptown", "/galleria")
    .replace("/energy-corridor", "/energy-corr");

  const full = site === "factlease" ? `fl${p || "/"}` : p || "/";
  if (full.length <= 32) return telemetrySlug(full, rootPath);
  return telemetrySlug(full.slice(0, 32), rootPath);
}

interface TelemetryPayload {
  t?: unknown;
  site?: unknown;
  p?: unknown;
  ref?: unknown;
  dev?: unknown;
  target?: unknown;
  kind?: unknown;
  detail?: unknown;
  step?: unknown;
  utm_s?: unknown;
  utm_c?: unknown;
}

export async function telemetryRoute(
  request: Request,
  env: Env,
  cors: Record<string, string>,
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }

  const clarity = validClarityId(env.CLARITY_PROJECT_ID);

  if (request.method === "GET") {
    return new Response(JSON.stringify({ ok: true, clarity }), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=300",
        ...cors,
      },
    });
  }

  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: { allow: "GET, POST, OPTIONS", ...cors },
    });
  }

  const ua = request.headers.get("user-agent") ?? "";
  if (!ua || BOT_UA.test(ua)) {
    return new Response(null, { status: 204, headers: cors });
  }

  let bodyText: string;
  try {
    const buf = await request.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_BODY_BYTES) {
      return new Response(null, { status: 204, headers: cors });
    }
    bodyText = new TextDecoder().decode(buf);
  } catch {
    return new Response(null, { status: 204, headers: cors });
  }

  let payload: TelemetryPayload;
  try {
    const parsed = JSON.parse(bodyText);
    if (!parsed || typeof parsed !== "object") {
      return new Response(null, { status: 204, headers: cors });
    }
    payload = parsed as TelemetryPayload;
  } catch {
    return new Response(null, { status: 204, headers: cors });
  }

  const site: "factlot" | "factlease" =
    payload.site === "factlease" ? "factlease" : "factlot";
  const page = normalizeTelemetryPath(payload.p, site);
  const dev = payload.dev === "mobile" ? "mobile" : "desktop";
  const rawRef =
    typeof payload.ref === "string" ? payload.ref.toLowerCase() : "direct";
  const ref = ALLOWED_REFS.has(rawRef) ? rawRef : "other";

  if (payload.t === "view") {
    countEvent(env, "web_view", [page, ref, dev]);
    if (typeof payload.utm_s === "string" && payload.utm_s.trim()) {
      countEvent(env, "web_utm", [
        telemetrySlug(payload.utm_s, "other"),
        telemetrySlug(payload.utm_c, "none"),
      ]);
    }
    return new Response(JSON.stringify({ ok: true, clarity }), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        ...cors,
      },
    });
  }

  if (payload.t === "click") {
    const target = telemetrySlug(payload.target, "link");
    countEvent(env, "web_click", [page, target, dev]);
    return new Response(null, { status: 204, headers: cors });
  }

  if (payload.t === "engage") {
    const rawKind =
      typeof payload.kind === "string" ? payload.kind.toLowerCase() : "";
    if (ALLOWED_ENGAGE_KINDS.has(rawKind)) {
      const detail = telemetrySlug(payload.detail, "ok");
      countEvent(env, "web_engage", [page, rawKind, detail]);
    }
    return new Response(null, { status: 204, headers: cors });
  }

  if (payload.t === "funnel") {
    const rawStep =
      typeof payload.step === "string" ? payload.step.toLowerCase() : "";
    if (ALLOWED_FUNNEL_STEPS.has(rawStep)) {
      countEvent(env, "web_funnel", [rawStep, ref, site]);
    }
    return new Response(null, { status: 204, headers: cors });
  }

  return new Response(null, { status: 204, headers: cors });
}
