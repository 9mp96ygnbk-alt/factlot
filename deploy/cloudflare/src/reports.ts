/**
 * Hosted reports: client-ready XLSX, PDF and ICS documents built from FactLot tool results by
 * @factlot/reports (no model involved). Two ways in, both metered against the plan's
 * reports_per_month:
 *
 *   MCP   report_create   listed in tools/list for every caller, answered here (never by the
 *                        inner handler)
 *   REST  POST /v1/reports  { kind, format, input?, arguments?, context?, inline? }
 *
 * The answer is { download_url, expires_at, bytes, sha256, filename, ... }. The file is kept in
 * KV under the SHA-256 of a random 256-bit token for 24 hours (KV's expiry, and an expiry time
 * checked on every read) and served by GET /v1/reports/d/<token> with no-store. Nothing else is
 * kept. With inline: true a file under 1 MiB also comes back as base64 (an embedded resource over
 * MCP).
 *
 * Quota: without a key, per IP address per calendar month (a month-salted hash, `ipm:`), with a
 * key per subscription per month. A used-up month is refused before any work. The request is
 * then checked (input errors are free), the report is charged, and only then is the file built:
 * a build that is killed (CPU or memory limit) stays charged, so it cannot be repeated for free.
 * A failure this code sees (a size limit, a fault in the engine, the store) gives the report
 * back, as the registry gives back unanswered lookups.
 */
import { withGuide } from "@factlot/tools";

import { GATING_PRICING_URL } from "./plans.ts";
import {
  MAX_REPORT_BYTES,
  ReportInputError,
  attachRegistry,
  prepareReport,
  reportUnits,
  registryUrn,
  renderReport,
  reportRequestJsonSchema,
  type PreparedReport,
  type ReportFile,
} from "@factlot/reports";

import { CONTACT, json } from "./billing.ts";
import { hashKey, randomToken } from "./keys.ts";
import {
  PLANS,
  PRICING_URL,
  REPORTS_PER_MONTH,
  REPORT_DOWNLOAD_HOURS,
  type Tier,
} from "./plans.ts";
import type { SheetLookupOutcome } from "./property-sheet.ts";
import type { Env, QuotaSpec, QuotaState } from "./types.ts";
import { countEvent } from "./usage.ts";

export const REPORT_TOOL_NAME = "report_create";

/** Reports are open only when the deployer sets REPORTS_ENABLED to "true" (a kill switch while the engine is reviewed). */
export function reportsEnabled(env: Pick<Env, "REPORTS_ENABLED">): boolean {
  return env.REPORTS_ENABLED === "true";
}

/** Seconds a stored report lives. */
export const REPORT_TTL_SECONDS = REPORT_DOWNLOAD_HOURS * 60 * 60;
/** Largest file returned inline (base64). */
export const INLINE_MAX_BYTES = 1024 * 1024;
export const DOWNLOAD_PATH = "/v1/reports/d/";
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const REPORT_QUOTA_HEADERS = [
  "x-factlot-reports-quota-limit",
  "x-factlot-reports-quota-remaining",
  "x-factlot-reports-quota-reset",
];

/** Most properties in one report_create batch (the Pro month's whole allowance). */
export const REPORT_BATCH_MAX_ITEMS = 50;

/** The MCP tool definition, listed for every caller (hosted only; not in the open catalog). */
export const REPORT_TOOL = {
  name: REPORT_TOOL_NAME,
  title: "Create a client-ready report (XLSX, PDF, ICS)",
  description: withGuide(
    "report_create",
    "Hosted FactLot tool (api.factlot.com only). Builds a client-ready document by code, with no model: tx_unequal_appraisal (calc_tx_unequal_appraisal: evidence packet PDF or adjustment-grid workbook with live formulas; send registry_tx_equity_candidates' sources as context.sources to print each cited source's as-of date, URL and rights, the rows of its subject and of the candidates used as comparables as context.candidates (value and improvement area must match the calculation) to print each property's account number, codes, land area and year built as sent, with value per SF computed by FactLot, and its selection_rule as context.selection_rule to print the candidate rule as applied), lease_abstract (doc_abstract_lease), cam_reconciliation (calc_cam_reconciliation or _batch), debt_sizing (calc_debt_sizing), asc842_schedule (calc_lease_remeasurement_asc842), compare_proposals (calc_compare_proposals), dcf_summary (calc_dcf_pro_forma), critical_dates (calc_critical_dates; also ics: a calendar with each notice window and deadline dated on its contractual day and a reminder 30 days before; dates before today are left out unless include_past is true), tx_protest_deadline (rules_tx_property_tax_protest_deadline on tax_year, notice_delivered_date?, as_of?, or the _batch rule when arguments has items: ics, one calendar with each notice's statutory filing deadline and conservative file-by date as all-day events, reminders 30 and 7 days before the file-by date, the rule's basis, status, warnings and notes in each description, and the rule's next_season dates when the requested year has passed; or pdf, a deadline sheet), expense_audit (audit_expense_statement: a PDF of a tenant's audit of a landlord's expense statement, each finding with its lease quote, page and calculation, the audit deadline and the checks that could not run; part of the paid plans, Pro and Team, when gating is on; a free, email-verified account's one free full document covers its report for 24 hours), expense_audit_portfolio (audit_expense_portfolio: a PDF or XLSX of a tenant's audit of up to 50 landlord expense statements at once: key figures, totals by landlord, the locations ranked by dollars at stake, dispute deadlines in date order, repeated issues and one short section per location; the XLSX has one row per location and one row per finding; part of the paid plans, Pro and Team, when gating is on, and the free account's one free full document does not cover it; it counts one report for each location audited in full, locations with invalid input are not counted and the answer's reports shows the month's use), estoppel_certificate (estoppel_prepare: a PDF tenant estoppel certificate, numbered statements each with its lease quote and page, the tenant's answer beside each when you send them as context.estoppel_answers and who has recorded reliance as context.estoppel_reliers, a signature block that says the tenant's signature, not FactLot, makes it an estoppel, and the document fingerprints; part of the paid plans, Pro and Team, when gating is on; a free, email-verified account's one free full document covers its report for 24 hours), rent_roll_certificate (rent_roll_certify: a PDF or XLSX rent roll certificate, each line with its grade, the roll and lease figures, quotes and pages, a differences section, the rollover schedule, WALT and the document fingerprints; send who has recorded reliance as context.rent_roll_reliers; the certifying party's certification, not FactLot, is what a lender or buyer relies on; part of the paid plans, Pro and Team, when gating is on; a free, email-verified account's one free full document covers its report for 24 hours), property_sheet (pdf or xlsx: one page for one parcel, arguments { urn } only, the parcel's FactLot ID from registry_search_address: FactLot runs registry_get on it as your own call, so it costs one lookup and is gated like any registry_get of yours (free: the current roll year only, with a line naming the earlier years a Pro or Team key adds), then lays out the address, IDs, owner of record when the registry holds an organisation (or why there is none), the linked registered entity as the registry's match with its confidence, values by roll year with each file's as-of date, building and land facts, for a Texas parcel the next general protest deadline under Tex. Tax Code §41.44(a)(1) labelled as the general rule, and every source with its licence or attribution; no context is accepted). Every kind but lease_abstract requires the tool's arguments: FactLot runs the tool on them and builds the document from that run only, so its numbers are FactLot's results; a result sent as input is not used (the answer's result_mismatch says whether it differs). lease_abstract takes doc_abstract_lease's arguments, or its result as input: built from a supplied result, every page says the abstract values are as supplied by the caller and FactLot did not recompute them. Caller text (title, prepared_for, citation locators, comparable ids, labels and reasons, tx_protest_deadline item ids) is printed as supplied by the caller; advice or valuation wording in it is refused (TextNotAllowed). One report per request (one report_create per MCP batch), except a Texas batch: tx_unequal_appraisal with properties (up to 50, each { ref?, arguments, context? }) builds one evidence packet per property in one request, from the comparables and adjustments you chose for each (FactLot selects none), and counts one report for each packet built and stored (a property with an input error is not built and not counted; an answer's reports_counted says how many); dry_run: true builds and counts nothing and says how many reports the batch will count (will_count). Returns download_url (works 24 hours), expires_at, bytes, sha256, filename and billed (true when this request counted against the month; every refusal has billed: false); inline: true also returns files under 1 MiB as base64. Counts against reports_per_month (free: 3 a month per IP address; Pro 50; Team 1,000); input errors are free.",
  ),
  inputSchema: (() => {
    const s = reportRequestJsonSchema() as {
      properties: Record<string, unknown>;
    };
    s.properties.properties = {
      type: "array",
      minItems: 1,
      maxItems: REPORT_BATCH_MAX_ITEMS,
      description: `Batch (kind tx_unequal_appraisal only): one evidence packet per property in one request, instead of arguments. Each item is { ref?, arguments, context? }: arguments are exactly calc_tx_unequal_appraisal's, with the comparables and adjustments you chose for that property (FactLot selects none); context replaces the top-level context for that property. At most ${REPORT_BATCH_MAX_ITEMS} properties. The answer lists each property in order (status created with its download_url, or input_error, or not_built) and counts one report for each packet built and stored; a property with an input error is not built and not counted. Send dry_run: true to be told, before anything is built, how many reports the batch will count (will_count) and whether it fits the month.`,
      items: { type: "object" },
    };
    s.properties.dry_run = {
      type: "boolean",
      default: false,
      description:
        "Batch only: build nothing and count nothing; answer how many reports the batch would count and whether it fits the month.",
    };
    s.properties.inline = {
      type: "boolean",
      default: false,
      description:
        "Also return the file as base64 (an embedded resource) when it is under 1 MiB.",
    };
    return s;
  })(),
  annotations: {
    title: "Create a report",
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  },
};

/** KV with the binary values and metadata Workers KV supports. */
interface BinaryKV {
  put(
    key: string,
    value: ArrayBuffer | string,
    options?: { expirationTtl?: number; metadata?: unknown },
  ): Promise<void>;
  getWithMetadata<M>(
    key: string,
    type: "arrayBuffer",
  ): Promise<{ value: ArrayBuffer | null; metadata: M | null }>;
}

interface StoredMeta {
  content_type: string;
  filename: string;
  expires_at: string;
  sha256: string;
}

/** Who is asking, for the quota. */
export interface ReportCaller {
  tier: Tier;
  /**
   * False when the plan rule (gating on, no Pro or Team key) withholds the expense audit: an
   * expense_audit report is then refused with PlanRequired, unbilled. Default true.
   */
  auditFull?: boolean;
  /**
   * The free account's one full document also covers that document's report: true when the
   * account's free document was used on this tool's answer (document id = hash of the whole
   * answer) in the last 24 hours. Only set for a free, email-verified account.
   */
  freeDocumentCovers?: (tool: string, documentId: string) => Promise<boolean>;
  /** The meter subject: `sub:<subscription>` with a key, `ipm:<hash>` without. */
  subject: () => Promise<string>;
  /** What the free allowance is counted per in the quota message (default "IP address"). */
  per?: string;
  /**
   * A second, shared meter the report is also charged to (a free key's network address, the same
   * `ipm:` subject keyless callers use), so keys cannot multiply the free month per address. A
   * report needs room in both; a refusal or a failed build gives both back.
   */
  also?: { subject: () => Promise<string>; per: string };
  /**
   * property_sheet: registry_get on the parcel as this caller (property-sheet.ts), gated and
   * metered like any of their registry calls. Without it a property_sheet is not offered.
   */
  sheet?: (urn: string) => Promise<SheetLookupOutcome>;
}

export interface ReportOptions {
  apiBase: string;
  now: () => number;
}

function quotaSpec(tier: Tier): QuotaSpec {
  return {
    kind: "month",
    limit: REPORTS_PER_MONTH[tier],
    n: 1,
    counter: "reports",
  };
}

export function reportQuotaHeaders(q: QuotaState): Record<string, string> {
  return {
    "x-factlot-reports-quota-limit": String(q.limit),
    "x-factlot-reports-quota-remaining": String(q.remaining),
    "x-factlot-reports-quota-reset": q.resets_at,
  };
}

/** The ReportQuotaExceeded error object (REST body and MCP tool error alike). */
export function reportQuotaError(
  q: QuotaState,
  tier: Tier,
  now: number,
  per = "IP address",
) {
  const n = (x: number) => x.toLocaleString("en-US");
  const lift =
    tier === "anonymous"
      ? `A Pro key (${n(REPORTS_PER_MONTH.pro)} a month) or Team key (${n(REPORTS_PER_MONTH.team)} a month) lifts the cap: ${PRICING_URL}.`
      : tier === "pro"
        ? `Team (${n(REPORTS_PER_MONTH.team)} a month) lifts the cap: ${PRICING_URL}.`
        : `Team is the largest plan; for more, email ${CONTACT}.`;
  const who =
    tier === "anonymous"
      ? `The free reports for this month are used up: ${n(q.limit)} a month per ${per}.`
      : `This subscription's ${n(q.limit)} reports for the month (${PLANS[tier].name}) are used up.`;
  return {
    error: "ReportQuotaExceeded",
    code: "ReportQuotaExceeded",
    message: `${who} They reset at ${q.resets_at}. ${lift} Every other tool keeps working.`,
    next:
      tier === "team"
        ? `wait until ${q.resets_at}, or email ${CONTACT}`
        : `wait until ${q.resets_at}, or upgrade: ${PRICING_URL}`,
    limit: q.limit,
    used: q.used,
    resets_at: q.resets_at,
    retry_after_seconds: Math.max(
      1,
      Math.ceil((Date.parse(q.resets_at) - now) / 1000),
    ),
    upgrade: PRICING_URL,
    issues: [] as unknown[],
  };
}

const hex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export type ReportOutcome =
  | {
      ok: true;
      body: Record<string, unknown>;
      quota: QuotaState;
      file: ReportFile;
      base64?: string;
      /** A property sheet's registry quota headers (the lookup it used). */
      headers?: Record<string, string>;
    }
  | {
      /** A batch (properties): one entry per property in body.items; no single file. */
      ok: true;
      batch: true;
      /** 200 when nothing was built (a dry run, or every property had an input error), 201 otherwise. */
      status: 200 | 201;
      body: Record<string, unknown>;
      quota?: QuotaState;
      headers?: Record<string, string>;
    }
  | {
      ok: false;
      status: number;
      body: Record<string, unknown>;
      quota?: QuotaState;
      headers?: Record<string, string>;
    };

const UNAVAILABLE: ReportOutcome = {
  ok: false,
  status: 503,
  body: {
    error: "ServiceUnavailable",
    code: "ServiceUnavailable",
    message:
      "the report quota or storage is briefly unavailable, so nothing was charged; retry in a few seconds.",
    retry_after_seconds: 5,
    next: "retry after 5 seconds",
  },
};

const FAILED: ReportOutcome = {
  ok: false,
  status: 500,
  body: {
    error: "ReportFailed",
    code: "ReportFailed",
    message:
      "FactLot could not build this report (a fault on our side, not in the request). Nothing was charged.",
    next: `retry once; if it fails again, email ${CONTACT}`,
    issues: [],
  },
};

class Unavailable extends Error {}

/** A meter or KV call; a failure becomes a 503 (nothing charged that was not given back). */
async function infra<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch {
    throw new Unavailable("infra");
  }
}

function inputError(err: ReportInputError): ReportOutcome {
  return {
    ok: false,
    status:
      err.code === "TooLarge" ? 413 : err.code === "TextNotAllowed" ? 422 : 400,
    body: {
      error: err.code,
      code: err.code,
      message: err.message,
      issues: err.issues,
      next:
        err.next ??
        (err.code === "ArgumentsRequired"
          ? "send the tool's arguments as arguments (the same arguments you called the tool with)"
          : err.code === "FormulaVersion"
            ? "call the tool again and send its result unchanged (or send its arguments)"
            : err.code === "NotAToolResult"
              ? "send the tool's result exactly as it was returned, or send the tool's arguments instead"
              : err.code === "TextNotAllowed"
                ? "remove the advice or valuation wording from the fields listed in issues and retry"
                : "fix the fields listed in issues and retry"),
    },
  };
}

/**
 * Build, store and charge one report. `request` is the parsed body (or MCP arguments). Never
 * throws for bad input; a failing meter or store throws (the router answers 503).
 */
export async function runReport(
  env: Env,
  caller: ReportCaller,
  request: unknown,
  o: ReportOptions,
): Promise<ReportOutcome> {
  const batch = isBatchRequest(request);
  const out = batch
    ? await runBatchInner(env, caller, request, o)
    : await runReportInner(env, caller, request, o);
  countEvent(env, "report", [out.ok ? "created" : "refused", caller.tier]);
  // A batch says how many it counted (body.reports_counted) and sets billed itself.
  if (batch && out.ok) return out;
  // Every answer says whether it counted against the month: only a stored build does.
  return { ...out, body: { ...out.body, billed: out.ok } } as ReportOutcome;
}

async function runReportInner(
  env: Env,
  caller: ReportCaller,
  request: unknown,
  o: ReportOptions,
): Promise<ReportOutcome> {
  try {
    return await buildAndStore(env, caller, request, o);
  } catch (err) {
    if (err instanceof Unavailable) {
      console.error(
        JSON.stringify({ msg: "reports: meter or store unavailable" }),
      );
      return UNAVAILABLE;
    }
    // A fault in the engine: the caller gets no internal detail, and the log only its name.
    console.error(
      JSON.stringify({
        msg: "reports: build failed",
        error: err instanceof Error ? err.name : typeof err,
      }),
    );
    return FAILED;
  }
}

/** Give one charged report back; a failure to do so is logged, never thrown. */
async function refundReport(
  env: Env,
  subject: string,
  quota: QuotaState,
  units = 1,
): Promise<boolean> {
  try {
    await env.METER.refund(subject, "month", units, quota.resets_at, "reports");
    return true;
  } catch {
    console.error(JSON.stringify({ msg: "reports: refund failed" }));
    return false;
  }
}

async function buildAndStore(
  env: Env,
  caller: ReportCaller,
  request: unknown,
  o: ReportOptions,
): Promise<ReportOutcome> {
  if (typeof request !== "object" || request === null || Array.isArray(request))
    return inputError(
      new ReportInputError(
        "InputError",
        "send a JSON object: { kind, format, input, arguments?, context?, inline? }",
      ),
    );
  const { inline, ...rest } = request as Record<string, unknown>;
  if (inline !== undefined && typeof inline !== "boolean")
    return inputError(
      new ReportInputError("InputError", "inline must be true or false", [
        { path: "inline", message: "expected a boolean" },
      ]),
    );
  const subject = await caller.subject();
  const alsoSubject = caller.also ? await caller.also.subject() : undefined;
  const spec = quotaSpec(caller.tier);
  // Refuse at once when the month is used up, before any work.
  const before = await infra(
    env.METER.quota(subject, "month", spec.limit, "reports"),
  );
  if (before.remaining <= 0)
    return {
      ok: false,
      status: 429,
      body: reportQuotaError(before, caller.tier, o.now(), caller.per),
      quota: before,
    };
  if (alsoSubject !== undefined) {
    const shared = await infra(
      env.METER.quota(alsoSubject, "month", spec.limit, "reports"),
    );
    if (shared.remaining <= 0)
      return {
        ok: false,
        status: 429,
        body: reportQuotaError(shared, caller.tier, o.now(), caller.also!.per),
        quota: shared,
      };
  }
  let prepared: PreparedReport;
  try {
    prepared = prepareReport(rest, { now: o.now() });
  } catch (err) {
    // The quota is known here, so a refused request carries the quota headers too.
    if (err instanceof ReportInputError)
      return { ...inputError(err), quota: before } as ReportOutcome;
    throw err;
  }
  const planLimited =
    caller.auditFull === false &&
    !(
      prepared.checked.document_id !== undefined &&
      (await caller.freeDocumentCovers?.(
        prepared.checked.tool,
        prepared.checked.document_id,
      )) === true
    );
  if (prepared.kind === "expense_audit_portfolio" && planLimited)
    return {
      ok: false,
      status: 403,
      body: {
        error: "PlanRequired",
        code: "PlanRequired",
        message: `the portfolio audit report prints each location's findings, the ranking, the deadline schedule and the repeated issues, which is part of the paid plans: Pro and Team. The one free full document of an email-verified account covers a single audit, not a portfolio. Nothing was counted. The counts and totals are free from audit_expense_portfolio.`,
        next: `send a Pro or Team key as Authorization: Bearer <key> (${GATING_PRICING_URL}), or call audit_expense_portfolio for the free summary`,
        upgrade: GATING_PRICING_URL,
      },
      quota: before,
    };
  // A portfolio counts one unit for each location audited in full; every other report counts one.
  const units = reportUnits(prepared);
  if (units > 1) {
    const need = (q: QuotaState, per: string | undefined) => ({
      ok: false as const,
      status: 429,
      body: {
        ...reportQuotaError(q, caller.tier, o.now(), per),
        message: `This portfolio report counts ${units} reports (one for each location audited in full) and ${q.remaining} of this month's ${q.limit} remain. Nothing was counted. They reset at ${q.resets_at}. ${caller.tier === "team" ? `Team is the largest plan; for more, email ${CONTACT}.` : `Team (${REPORTS_PER_MONTH.team.toLocaleString("en-US")} a month) lifts the cap: ${PRICING_URL}.`} Send fewer locations in arguments.audits to fit, or wait for the reset.`,
        units_needed: units,
        remaining: q.remaining,
      },
      quota: q,
    });
    if (before.remaining < units) return need(before, caller.per);
    if (alsoSubject !== undefined) {
      const shared = await infra(
        env.METER.quota(alsoSubject, "month", spec.limit, "reports"),
      );
      if (shared.remaining < units) return need(shared, caller.also!.per);
    }
  }
  if (prepared.kind === "estoppel_certificate" && planLimited)
    return {
      ok: false,
      status: 403,
      body: {
        error: "PlanRequired",
        code: "PlanRequired",
        message: `the estoppel certificate prints every statement with its lease quote and page, which is part of the paid plans: Pro and Team. Nothing was counted. The count of statements, gaps and conflicts are free from estoppel_prepare.`,
        next: `send a Pro or Team key as Authorization: Bearer <key> (${GATING_PRICING_URL}), or call estoppel_prepare for the free summary`,
        upgrade: GATING_PRICING_URL,
      },
      quota: before,
    };
  if (prepared.kind === "rent_roll_certificate" && planLimited)
    return {
      ok: false,
      status: 403,
      body: {
        error: "PlanRequired",
        code: "PlanRequired",
        message: `the rent roll certificate prints every line with its grade, the roll and lease figures, quotes and pages, which is part of the paid plans: Pro and Team. Nothing was counted. The totals, key figures, grade counts and flags are free from rent_roll_certify.`,
        next: `send a Pro or Team key as Authorization: Bearer <key> (${GATING_PRICING_URL}), or call rent_roll_certify for the free summary`,
        upgrade: GATING_PRICING_URL,
      },
      quota: before,
    };
  if (prepared.kind === "expense_audit" && planLimited)
    return {
      ok: false,
      status: 403,
      body: {
        error: "PlanRequired",
        code: "PlanRequired",
        message: `the expense audit report prints every finding with its lease quote and calculation, which is part of the paid plans: Pro and Team. Nothing was counted. The count of findings, total difference, deadlines and checks that could not run are free from audit_expense_statement.`,
        next: `send a Pro or Team key as Authorization: Bearer <key> (${GATING_PRICING_URL}), or call audit_expense_statement for the free summary`,
        upgrade: GATING_PRICING_URL,
      },
      quota: before,
    };
  // Charge before building (a build the runtime kills is not free), and before a property
  // sheet's lookup, so a lookup is never spent on a report that cannot be had.
  const charge: QuotaSpec = { ...spec, n: units };
  let charged = await infra(env.METER.consume(subject, charge));
  if (charged.granted >= units && charged.quota && alsoSubject !== undefined) {
    const shared = await infra(env.METER.consume(alsoSubject, charge));
    if (shared.granted < units || !shared.quota) {
      if (shared.granted > 0 && shared.quota)
        await refundReport(env, alsoSubject, shared.quota, shared.granted);
      await refundReport(env, subject, charged.quota, units);
      return {
        ok: false,
        status: 429,
        body: reportQuotaError(
          shared.quota ?? before,
          caller.tier,
          o.now(),
          caller.also!.per,
        ),
        ...(shared.quota ? { quota: shared.quota } : {}),
      };
    }
    // Report the tighter of the two months.
    if (shared.quota.remaining < charged.quota.remaining)
      charged = { ...charged, quota: shared.quota };
  }
  if (charged.granted < units || !charged.quota) {
    // A part of a portfolio's units is never kept: give back what was granted.
    if (charged.granted > 0 && charged.quota)
      await refundReport(env, subject, charged.quota, charged.granted);
    return {
      ok: false,
      status: 429,
      body: reportQuotaError(
        charged.quota ?? before,
        caller.tier,
        o.now(),
        caller.per,
      ),
      ...(charged.quota ? { quota: charged.quota } : {}),
    };
  }
  const quota = charged.quota;
  const restored = {
    ...quota,
    used: quota.used - units,
    remaining: quota.remaining + units,
  };
  // Give a report back on every meter it was charged to.
  const refundAll = async () => {
    await refundReport(env, subject, quota, units);
    if (alsoSubject !== undefined)
      await refundReport(env, alsoSubject, quota, units);
  };
  // property_sheet: the caller's own registry_get of the parcel (one lookup, gated for their
  // plan), with the report already reserved. A lookup that fails or misses is passed on as the
  // lookup answered, and the report is given back.
  let registryHeaders: Record<string, string> = {};
  let refundLookup = async () => true;
  const urn = registryUrn(prepared);
  if (urn !== undefined) {
    if (!caller.sheet) {
      await refundAll();
      return { ...FAILED, quota: restored };
    }
    let got: SheetLookupOutcome;
    try {
      got = await caller.sheet(urn);
    } catch {
      await refundAll();
      throw new Unavailable("lookup");
    }
    registryHeaders = got.headers;
    if (!got.ok) {
      await refundAll();
      return {
        ok: false,
        status: got.status,
        body: got.body,
        quota: restored,
        headers: registryHeaders,
      };
    }
    refundLookup = got.refundLookup;
    try {
      prepared = attachRegistry(prepared, got.lookup);
    } catch {
      // Not this parcel's record: a fault on FactLot's side.
      await refundAll();
      return {
        ...lookupFault(await refundLookup()),
        quota: restored,
        headers: registryHeaders,
      };
    }
  }
  let file: ReportFile;
  try {
    file = await renderReport(prepared, { now: o.now() });
    if (file.bytes.byteLength > MAX_REPORT_BYTES)
      throw new ReportInputError("TooLarge", "the report is over 25 MiB");
  } catch (err) {
    await refundAll();
    const back = await refundLookup();
    if (err instanceof ReportInputError)
      return {
        ...inputError(err),
        quota: restored,
        headers: registryHeaders,
      } as ReportOutcome;
    if (!back)
      return {
        ...lookupFault(false),
        quota: restored,
        headers: registryHeaders,
      };
    throw err;
  }
  const token = randomToken();
  const sha256 = hex(
    await crypto.subtle.digest("SHA-256", file.bytes as unknown as ArrayBuffer),
  );
  const expiresAt = new Date(o.now() + REPORT_TTL_SECONDS * 1000).toISOString();
  const meta: StoredMeta = {
    content_type: file.content_type,
    filename: file.filename,
    expires_at: expiresAt,
    sha256,
  };
  try {
    const copy = file.bytes.slice().buffer as ArrayBuffer;
    await (env.KEYS as unknown as BinaryKV).put(
      `report:${await hashKey(token)}`,
      copy,
      { expirationTtl: REPORT_TTL_SECONDS, metadata: meta },
    );
  } catch {
    // Not stored: give the report (and a sheet's lookup) back.
    await refundAll();
    if (!(await refundLookup()))
      return {
        ...lookupFault(false),
        status: 503,
        quota: restored,
        headers: registryHeaders,
      };
    throw new Unavailable("store");
  }
  const body: Record<string, unknown> = {
    download_url: `${o.apiBase}${DOWNLOAD_PATH}${token}`,
    expires_at: expiresAt,
    bytes: file.bytes.byteLength,
    sha256,
    filename: file.filename,
    content_type: file.content_type,
    kind: file.kind,
    format: file.format,
    source: file.source,
    check: file.check,
    ...(file.result_mismatch !== undefined
      ? { result_mismatch: file.result_mismatch }
      : {}),
    generated_at: file.generated_at,
    reports: {
      used: quota.used,
      limit: quota.limit,
      remaining: quota.remaining,
      resets_at: quota.resets_at,
    },
  };
  let base64: string | undefined;
  if (inline === true) {
    if (file.bytes.byteLength < INLINE_MAX_BYTES) base64 = toBase64(file.bytes);
    else body.inline_omitted = "the file is 1 MiB or more; use download_url";
  }
  return {
    ok: true,
    body,
    quota,
    file,
    headers: registryHeaders,
    ...(base64 ? { base64 } : {}),
  };
}

// --- batch: one evidence packet per property ------------------------------------------------------

const BATCH_NOTICE =
  "One evidence packet is built for each property from the comparables and adjustments given for it: FactLot selects no comparables and gives no opinion of value. Each packet counts as one report, and only a packet that was built and stored counts; a property with an input error is not built and is not counted.";

/** A report_create request with a `properties` list is a batch. */
export function isBatchRequest(request: unknown): boolean {
  return (
    typeof request === "object" &&
    request !== null &&
    !Array.isArray(request) &&
    "properties" in request
  );
}

interface BatchItemError {
  status: number;
  error: string;
  message: string;
  issues: unknown[];
  next?: string;
}

function batchEnvelope(request: unknown): {
  kind: "tx_unequal_appraisal";
  format: "pdf" | "xlsx";
  properties: unknown[];
  dryRun: boolean;
  context: unknown;
} {
  const r = request as Record<string, unknown>;
  const issues: { path: string; message: string }[] = [];
  const known = ["kind", "format", "properties", "dry_run", "context"];
  for (const k of Object.keys(r))
    if (!known.includes(k))
      issues.push({
        path: k,
        message: `not accepted with properties (known: ${known.join(", ")}); each property carries its own arguments`,
      });
  if (r.kind !== "tx_unequal_appraisal")
    issues.push({
      path: "kind",
      message: 'a batch is for kind "tx_unequal_appraisal"',
    });
  if (r.format !== "pdf" && r.format !== "xlsx")
    issues.push({ path: "format", message: 'one of "pdf", "xlsx"' });
  if (r.dry_run !== undefined && typeof r.dry_run !== "boolean")
    issues.push({ path: "dry_run", message: "expected a boolean" });
  if (
    r.context !== undefined &&
    (typeof r.context !== "object" ||
      r.context === null ||
      Array.isArray(r.context))
  )
    issues.push({ path: "context", message: "expected an object" });
  if (
    !Array.isArray(r.properties) ||
    r.properties.length < 1 ||
    r.properties.length > REPORT_BATCH_MAX_ITEMS
  )
    issues.push({
      path: "properties",
      message: `expected a list of 1 to ${REPORT_BATCH_MAX_ITEMS} properties, each { ref?, arguments, context? }`,
    });
  if (issues.length)
    throw new ReportInputError(
      "InputError",
      "invalid batch report request",
      issues,
      `send { kind: "tx_unequal_appraisal", format, properties: [{ ref?, arguments, context? }], dry_run? } with at most ${REPORT_BATCH_MAX_ITEMS} properties`,
    );
  return {
    kind: "tx_unequal_appraisal",
    format: r.format as "pdf" | "xlsx",
    properties: r.properties as unknown[],
    dryRun: r.dry_run === true,
    context: r.context,
  };
}

function itemError(err: unknown): BatchItemError {
  if (err instanceof ReportInputError) {
    const o = inputError(err);
    return {
      status: o.ok ? 400 : o.status,
      error: err.code,
      message: err.message,
      issues: err.issues,
      ...(o.ok ? {} : { next: String(o.body.next) }),
    };
  }
  return {
    status: 500,
    error: "ReportFailed",
    message:
      "FactLot could not prepare this packet (a fault on our side, not in the request).",
    issues: [],
  };
}

async function runBatchInner(
  env: Env,
  caller: ReportCaller,
  request: unknown,
  o: ReportOptions,
): Promise<ReportOutcome> {
  try {
    return await buildBatch(env, caller, request, o);
  } catch (err) {
    if (err instanceof Unavailable) {
      console.error(
        JSON.stringify({ msg: "reports: meter or store unavailable (batch)" }),
      );
      return UNAVAILABLE;
    }
    console.error(
      JSON.stringify({
        msg: "reports: batch failed",
        error: err instanceof Error ? err.name : typeof err,
      }),
    );
    return FAILED;
  }
}

async function buildBatch(
  env: Env,
  caller: ReportCaller,
  request: unknown,
  o: ReportOptions,
): Promise<ReportOutcome> {
  let env_: ReturnType<typeof batchEnvelope>;
  try {
    env_ = batchEnvelope(request);
  } catch (err) {
    if (err instanceof ReportInputError) return inputError(err);
    throw err;
  }
  // Every property is checked on its own first (input errors are free and never counted).
  const items = env_.properties.map((p, index) => {
    const ref =
      typeof (p as { ref?: unknown } | null)?.ref === "string"
        ? (p as { ref: string }).ref
        : null;
    try {
      if (typeof p !== "object" || p === null || Array.isArray(p))
        throw new ReportInputError("InputError", "a property is an object", [
          { path: "", message: "expected object" },
        ]);
      const keys = Object.keys(p);
      const bad = keys.filter(
        (k) => !["ref", "arguments", "context"].includes(k),
      );
      const refBad =
        (p as { ref?: unknown }).ref !== undefined &&
        (typeof (p as { ref?: unknown }).ref !== "string" ||
          (p as { ref: string }).ref.length < 1 ||
          (p as { ref: string }).ref.length > 200);
      if (bad.length || refBad)
        throw new ReportInputError(
          "InputError",
          "invalid property",
          [
            ...bad.map((k) => ({
              path: k,
              message:
                "unknown field; known fields here: ref, arguments, context",
            })),
            ...(refBad
              ? [
                  {
                    path: "ref",
                    message: "expected a text of 1 to 200 characters",
                  },
                ]
              : []),
          ],
          "each property is { ref?, arguments, context? }",
        );
      const item = p as { arguments?: unknown; context?: unknown };
      const prepared = prepareReport(
        {
          kind: env_.kind,
          format: env_.format,
          arguments: item.arguments,
          ...(item.context !== undefined
            ? { context: item.context }
            : env_.context !== undefined
              ? { context: env_.context }
              : {}),
        },
        { now: o.now() },
      );
      return {
        index,
        ref,
        prepared,
        error: undefined as BatchItemError | undefined,
      };
    } catch (err) {
      return {
        index,
        ref,
        prepared: undefined as PreparedReport | undefined,
        error: itemError(err),
      };
    }
  });
  const toBuild = items.filter((i) => i.prepared !== undefined);
  const n = toBuild.reduce((sum, i) => sum + reportUnits(i.prepared!), 0);
  const subject = await caller.subject();
  const alsoSubject = caller.also ? await caller.also.subject() : undefined;
  const spec = quotaSpec(caller.tier);
  const before = await infra(
    env.METER.quota(subject, "month", spec.limit, "reports"),
  );
  const shared =
    alsoSubject !== undefined
      ? await infra(
          env.METER.quota(alsoSubject, "month", spec.limit, "reports"),
        )
      : undefined;
  const tighter =
    shared && shared.remaining < before.remaining ? shared : before;
  const itemsView = (built: Map<number, Record<string, unknown>>) =>
    items.map((i) => ({
      index: i.index,
      ref: i.ref,
      ...(built.get(i.index) ??
        (i.error
          ? { status: "input_error", error: i.error }
          : { status: "would_build" })),
    }));
  const reportsOf = (q: QuotaState, refunded = 0) => ({
    used: q.used - refunded,
    limit: q.limit,
    remaining: q.remaining + refunded,
    resets_at: q.resets_at,
  });

  // Dry run: say what the batch would count, build and count nothing.
  if (env_.dryRun)
    return {
      ok: true,
      batch: true,
      status: 200,
      body: {
        dry_run: true,
        billed: false,
        kind: env_.kind,
        format: env_.format,
        properties: items.length,
        will_count: n,
        input_errors: items.length - toBuild.length,
        fits_the_month: n <= tighter.remaining,
        remaining_after: Math.max(0, tighter.remaining - n),
        reports: reportsOf(tighter),
        max_properties: REPORT_BATCH_MAX_ITEMS,
        items: itemsView(new Map()),
        notice: `This batch would count ${n} of this month's ${tighter.limit} reports (${tighter.remaining} remain): one for each property that is built, none for the ${items.length - toBuild.length} with an input error. Nothing was built or counted. ${BATCH_NOTICE}`,
      },
      quota: tighter,
    };

  // Nothing to build: every property had an input error, nothing is counted.
  if (n === 0)
    return {
      ok: true,
      batch: true,
      status: 200,
      body: {
        billed: false,
        kind: env_.kind,
        format: env_.format,
        properties: items.length,
        reports_counted: 0,
        built: 0,
        input_errors: items.length,
        reports: reportsOf(tighter),
        items: itemsView(new Map()),
        notice: `No packet was built and nothing was counted: every property has an input error (items[i].error). ${BATCH_NOTICE}`,
      },
      quota: tighter,
    };

  // The month must have room for every packet before any is built; otherwise nothing is counted.
  if (tighter.remaining < n) {
    const holder = tighter === shared ? caller.also!.per : caller.per;
    return {
      ok: false,
      status: 429,
      body: {
        ...reportQuotaError(tighter, caller.tier, o.now(), holder),
        message: `This batch would count ${n} reports (one for each of its ${n} valid properties) and ${tighter.remaining} of this month's ${tighter.limit} remain. Nothing was built or counted. They reset at ${tighter.resets_at}.`,
        units_needed: n,
        remaining: tighter.remaining,
      },
      quota: tighter,
    };
  }

  // Charge every packet up front (a build the runtime kills is not free); each packet that is not
  // built and stored is given back below.
  const charge: QuotaSpec = { ...spec, n };
  const charged = await infra(env.METER.consume(subject, charge));
  if (charged.granted >= n && charged.quota && alsoSubject !== undefined) {
    const second = await infra(env.METER.consume(alsoSubject, charge));
    if (second.granted < n || !second.quota) {
      if (second.granted > 0 && second.quota)
        await refundReport(env, alsoSubject, second.quota, second.granted);
      await refundReport(env, subject, charged.quota, n);
      return {
        ok: false,
        status: 429,
        body: reportQuotaError(
          second.quota ?? before,
          caller.tier,
          o.now(),
          caller.also!.per,
        ),
        ...(second.quota ? { quota: second.quota } : {}),
      };
    }
  }
  if (charged.granted < n || !charged.quota) {
    if (charged.granted > 0 && charged.quota)
      await refundReport(env, subject, charged.quota, charged.granted);
    return {
      ok: false,
      status: 429,
      body: reportQuotaError(
        charged.quota ?? before,
        caller.tier,
        o.now(),
        caller.per,
      ),
      ...(charged.quota ? { quota: charged.quota } : {}),
    };
  }
  const quota = charged.quota;
  let refunded = 0;
  // Units the meter kept because giving them back failed: the answer says so, and says billed.
  let kept = 0;
  const giveBack = async (units: number): Promise<boolean> => {
    const back = await refundReport(env, subject, quota, units);
    if (alsoSubject !== undefined)
      await refundReport(env, alsoSubject, quota, units);
    if (back) refunded += units;
    else kept += units;
    return back;
  };

  const built = new Map<number, Record<string, unknown>>();
  let counted = 0;
  for (const i of toBuild) {
    const units = reportUnits(i.prepared!);
    try {
      const file = await renderReport(i.prepared!, { now: o.now() });
      if (file.bytes.byteLength > MAX_REPORT_BYTES)
        throw new ReportInputError("TooLarge", "the report is over 25 MiB");
      const token = randomToken();
      const sha256 = hex(
        await crypto.subtle.digest(
          "SHA-256",
          file.bytes as unknown as ArrayBuffer,
        ),
      );
      const expiresAt = new Date(
        o.now() + REPORT_TTL_SECONDS * 1000,
      ).toISOString();
      const meta: StoredMeta = {
        content_type: file.content_type,
        filename: file.filename,
        expires_at: expiresAt,
        sha256,
      };
      await (env.KEYS as unknown as BinaryKV).put(
        `report:${await hashKey(token)}`,
        file.bytes.slice().buffer as ArrayBuffer,
        { expirationTtl: REPORT_TTL_SECONDS, metadata: meta },
      );
      counted += units;
      built.set(i.index, {
        status: "created",
        download_url: `${o.apiBase}${DOWNLOAD_PATH}${token}`,
        expires_at: expiresAt,
        bytes: file.bytes.byteLength,
        sha256,
        filename: file.filename,
        content_type: file.content_type,
        source: file.source,
        check: file.check,
        ...(file.result_mismatch !== undefined
          ? { result_mismatch: file.result_mismatch }
          : {}),
        generated_at: file.generated_at,
      });
    } catch (err) {
      // Not built or not stored: this packet is given back and says why (and, when giving it back failed, that
      // the month still counts it).
      const back = await giveBack(units);
      built.set(i.index, {
        status: "not_built",
        counted: !back,
        ...(back
          ? {}
          : {
              note: `Giving this packet back to the month failed, so the month still counts its ${units} report${units === 1 ? "" : "s"}; email ${CONTACT} to have ${units === 1 ? "it" : "them"} given back.`,
            }),
        error:
          err instanceof ReportInputError
            ? itemError(err)
            : {
                status: 500,
                error: "ReportFailed",
                message: back
                  ? "FactLot could not build or store this packet (a fault on our side, not in the request). It was not counted."
                  : "FactLot could not build or store this packet (a fault on our side, not in the request).",
                issues: [],
                next: `retry this property alone; if it fails again, email ${CONTACT}`,
              },
      });
    }
  }
  return {
    ok: true,
    batch: true,
    status: counted > 0 ? 201 : 200,
    body: {
      billed: counted > 0 || kept > 0,
      ...(kept > 0 ? { units_kept_after_failed_refund: kept } : {}),
      kind: env_.kind,
      format: env_.format,
      properties: items.length,
      built: toBuild.filter((i) => built.get(i.index)?.status === "created")
        .length,
      reports_counted: counted,
      input_errors: items.length - toBuild.length,
      reports: reportsOf(quota, refunded),
      items: itemsView(built),
      notice: BATCH_NOTICE,
    },
    quota: {
      ...quota,
      used: quota.used - refunded,
      remaining: quota.remaining + refunded,
    },
  };
}

/**
 * A property sheet that could not be built after its lookup was counted. The report is always
 * given back; the lookup is given back through the router when it can be, and the body says
 * plainly when it could not.
 */
function lookupFault(lookupGivenBack: boolean): {
  ok: false;
  status: number;
  body: Record<string, unknown>;
} {
  return {
    ok: false,
    status: 500,
    body: {
      error: "ReportFailed",
      code: "ReportFailed",
      message: lookupGivenBack
        ? "FactLot could not build this sheet (a fault on our side, not in the request). The report and the registry lookup were given back."
        : "FactLot could not build this sheet (a fault on our side, not in the request). The report was given back; the registry lookup it used could not be given back and stays counted.",
      next: `retry once; if it fails again, email ${CONTACT}`,
      issues: [],
    },
  };
}

/** POST /v1/reports. */
export async function reportsRest(
  request: Request,
  env: Env,
  caller: ReportCaller,
  o: ReportOptions & { maxBodyBytes: number },
): Promise<Response> {
  if (request.method !== "POST")
    return json(
      405,
      {
        error: "MethodNotAllowed",
        code: "MethodNotAllowed",
        message: "use POST for /v1/reports",
        next: "POST /v1/reports",
      },
      { allow: "POST" },
    );
  if (Number(request.headers.get("content-length") ?? "0") > o.maxBodyBytes)
    return json(413, {
      error: "PayloadTooLarge",
      code: "PayloadTooLarge",
      message: "request body over 1 MB",
    });
  const buf = new Uint8Array(await request.arrayBuffer());
  if (buf.byteLength > o.maxBodyBytes)
    return json(413, {
      error: "PayloadTooLarge",
      code: "PayloadTooLarge",
      message: "request body over 1 MB",
    });
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return json(400, {
      error: "InputError",
      code: "InputError",
      message: "the body is not JSON",
      issues: [],
      next: "send a JSON object: { kind, format, input, arguments?, context?, inline? }",
    });
  }
  const out = await runReport(env, caller, body, o);
  const headers = {
    ...(out.headers ?? {}),
    ...(out.quota ? reportQuotaHeaders(out.quota) : {}),
  };
  if (!out.ok) {
    if (out.status === 429 || out.status === 503)
      headers["retry-after"] = String(out.body.retry_after_seconds ?? 60);
    return json(out.status, out.body, headers);
  }
  if ("batch" in out) return json(out.status, out.body, headers);
  return json(
    201,
    out.base64 ? { ...out.body, content_base64: out.base64 } : out.body,
    headers,
  );
}

/**
 * Requests that already build a report. The router makes one ReportOptions object per HTTP
 * request and passes it to every report_create call of an MCP batch, so it names the request:
 * the first call claims it (synchronously, before any await) and the others are refused, which
 * keeps one request from building a batch's worth of documents at once.
 */
const claimed = new WeakSet<ReportOptions>();

export const ONE_REPORT_PER_REQUEST = {
  error: "OneReportPerRequest",
  code: "OneReportPerRequest",
  message:
    "one report per request: this MCP batch already has a report_create call, so this one was not run and nothing was charged.",
  next: "send each report_create in its own request",
  issues: [] as unknown[],
};

/** The answer to one report_create MCP call (a JSON-RPC message). */
export async function answerReportCall(
  env: Env,
  caller: ReportCaller,
  message: { id: string | number; params?: { arguments?: unknown } },
  o: ReportOptions,
): Promise<unknown> {
  if (claimed.has(o))
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify(ONE_REPORT_PER_REQUEST, null, 2),
          },
        ],
      },
    };
  claimed.add(o);
  const out = await runReport(env, caller, message.params?.arguments ?? {}, o);
  if (!out.ok)
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: {
        isError: true,
        content: [{ type: "text", text: JSON.stringify(out.body, null, 2) }],
      },
    };
  const content: unknown[] = [
    { type: "text", text: JSON.stringify(out.body, null, 2) },
  ];
  if ("batch" in out)
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: { content, structuredContent: out.body },
    };
  if (out.base64)
    content.push({
      type: "resource",
      resource: {
        uri: String(out.body.download_url),
        mimeType: out.file.content_type,
        blob: out.base64,
      },
    });
  return {
    jsonrpc: "2.0",
    id: message.id,
    result: { content, structuredContent: out.body },
  };
}

/** A tools/call of report_create that expects an answer. */
export function isReportCall(item: unknown): item is {
  id: string | number;
  params: { name: string; arguments?: unknown };
} {
  if (typeof item !== "object" || item === null) return false;
  const { id, method, params } = item as {
    id?: unknown;
    method?: unknown;
    params?: { name?: unknown } | null;
  };
  return (
    method === "tools/call" &&
    (typeof id === "string" || typeof id === "number") &&
    params?.name === REPORT_TOOL_NAME
  );
}

function notFound(): Response {
  return json(404, {
    error: "NotFound",
    code: "NotFound",
    message: `no report at this link: it is unknown or older than ${REPORT_DOWNLOAD_HOURS} hours (links expire)`,
    next: "create the report again (POST /v1/reports or report_create)",
  });
}

/** Content-Disposition with an ASCII fallback and the RFC 5987 form. */
function disposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/**
 * GET /v1/reports/d/<token>: the stored file. The caller's limits (per token and per address)
 * are applied by the router before this runs; `now` checks the expiry KV may not have applied yet.
 */
export async function reportDownload(
  request: Request,
  env: Env,
  token: string,
  now: number,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return json(
      405,
      {
        error: "MethodNotAllowed",
        code: "MethodNotAllowed",
        message: "GET this URL",
        next: "GET",
      },
      { allow: "GET, HEAD" },
    );
  if (!TOKEN_RE.test(token)) return notFound();
  const kv = env.KEYS as unknown as BinaryKV;
  const { value, metadata } = await kv.getWithMetadata<StoredMeta>(
    `report:${await hashKey(token)}`,
    "arrayBuffer",
  );
  if (!value || !metadata || Date.parse(metadata.expires_at) <= now)
    return notFound();
  return new Response(request.method === "HEAD" ? null : value, {
    headers: {
      "content-type": metadata.content_type,
      "content-disposition": disposition(metadata.filename),
      "content-length": String(value.byteLength),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-factlot-report-sha256": metadata.sha256,
      expires: new Date(Date.parse(metadata.expires_at)).toUTCString(),
    },
  });
}

/** The token's limiter key: named by a hash of the token, never the token. */
export async function downloadLimitKey(token: string): Promise<string> {
  return `reportdl:${(await hashKey(token)).slice(0, 32)}`;
}
