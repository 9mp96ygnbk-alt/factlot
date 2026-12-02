/**
 * Hosted plans. The calculators, IDs, fact, rules and document-checking (doc_*) tools are free on the
 * hosted API (rate limited per address) and open source to run locally. While GATING_ENABLED is on,
 * the expense audit, estoppel and rent roll tools give a free caller a summary only, apart from one
 * whole document for an email-verified free account (free-document.ts); see PAID_ONLY. Registry lookups are metered: a daily
 * allowance per address without a key, a monthly allowance per subscription with one. Caps are
 * hard: nothing is billed beyond the monthly price.
 */
export type PlanId = "pro" | "team";
export type Tier = "anonymous" | PlanId;

export interface Plan {
  id: PlanId;
  name: string;
  /** USD cents per month. */
  monthlyCents: number;
  /** Stripe price lookup key; the worker finds or creates the price under this key. */
  lookupKey: string;
  /** Per key. */
  requestsPerMinute: number;
  /** Registry lookups per calendar month (UTC), shared by every key of the subscription. */
  registryLookupsPerMonth: number;
  /** Live API keys one subscription may hold at once. */
  maxKeys: number;
  summary: string;
}

export const ANONYMOUS_REQUESTS_PER_MINUTE = 60;
/** Registry lookups per UTC day for one client address (IPv6: per /64) without a key. */
export const ANONYMOUS_REGISTRY_LOOKUPS_PER_DAY = 25;
/**
 * Most registry service calls one MCP request may make, estimated before it runs: a
 * registry_lookup_batch item counts 2, a registry_tx_equity_candidates_batch subject 1, any other
 * registry call 1. A batch call that would pass it is refused whole, unmetered (one JSON-RPC request
 * may hold 20 calls, so 20 lookup batches of 50 would otherwise make 2,000).
 */
export const MAX_REGISTRY_CALLS_PER_MCP_REQUEST = 500;
/** Registry lookups per UTC day that all the free keys used from one address share (4x the free day). */
export const FREE_KEY_ADDRESS_LOOKUPS_PER_DAY =
  4 * ANONYMOUS_REGISTRY_LOOKUPS_PER_DAY;
export const PRICING_URL = "https://factlot.com/pricing/";
/** Where plan rules (history, batch) are listed; used in the notes the gating adds. */
export const GATING_PRICING_URL = PRICING_URL;

/** Paid gating (Worker variable GATING_ENABLED = "true"; off when unset). */
export function gatingEnabled(env: { GATING_ENABLED?: string }): boolean {
  return env.GATING_ENABLED === "true";
}

/** Pro billed yearly: the same plan and limits as monthly Pro, a different Stripe price. */
export const PRO_YEARLY = {
  plan: "pro" as PlanId,
  interval: "year" as const,
  /** USD cents per year. */
  cents: 49000,
  lookupKey: "factlot_pro_yearly_v1",
};
export type BillingInterval = "month" | "year";

export const PLANS: Record<PlanId, Plan> = {
  pro: {
    id: "pro",
    name: "FactLot Pro",
    monthlyCents: 4900,
    lookupKey: "factlot_pro_monthly_v1",
    requestsPerMinute: 600,
    registryLookupsPerMonth: 5_000,
    maxKeys: 1,
    summary:
      "1 API key, 600 requests a minute, 5,000 registry lookups a month, email support.",
  },
  team: {
    id: "team",
    name: "FactLot Team",
    monthlyCents: 59900,
    lookupKey: "factlot_team_monthly_v1",
    requestsPerMinute: 3000,
    registryLookupsPerMonth: 100_000,
    maxKeys: 5,
    summary:
      "Up to 5 API keys, 3,000 requests a minute, 100,000 registry lookups a month, priority support, and a vote on which regions open next.",
  },
};

/** Registry tools that are not metered: the discovery call every agent makes first. */
export const UNMETERED_REGISTRY_TOOLS = new Set(["registry_coverage"]);

/** Whether a call of the tool `name` counts as one registry lookup (`known`: the catalog's names). */
export function isMeteredRegistryTool(
  name: unknown,
  known?: ReadonlySet<string>,
): boolean {
  return (
    typeof name === "string" &&
    name.startsWith("registry_") &&
    !UNMETERED_REGISTRY_TOOLS.has(name) &&
    (known === undefined || known.has(name))
  );
}

/**
 * Registry answers that find nothing (an empty result list, no owned parcels, urn null, a batch
 * item or subject not in the registry) inside loaded coverage are not counted as lookups, up to
 * this many an hour (UTC) per allowance, keyed like the lookup quotas: keyless calls per IP
 * address; the free keys used from one address together, a separate allowance of the same size; a
 * free sign-in connection on its own meter; with a paid key, per subscription. Past it, such
 * answers count as lookups until the hour ends, so free probing stays bounded; the per-minute
 * request limit applies throughout.
 */
export const EMPTY_ANSWERS_PER_HOUR: Record<Tier, number> = {
  anonymous: 60,
  pro: 600,
  team: 3_000,
};

/** The one-line counting rule (account and onboarding pages, quota errors, news, prompts). */
export const LOOKUP_RULE =
  "A lookup is one registry call that finds something. Calls that find nothing (up to an hourly limit), registry_coverage, coverage misses and input errors are not counted.";

/** How registry lookups are counted, one sentence each (in /v1/plans). */
export const QUOTA_RULES = {
  counted:
    "A lookup is one call to a registry_* tool that finds something: a record, a resolved ID, owners or search results. Not counted: a call that finds nothing (an empty list, urn null or a NotFound inside loaded coverage; up to an hourly limit), registry_coverage, input errors, misses outside loaded coverage (county, state, entity registry or ID system not loaded) and calls the registry could not answer.",
  empty: `A registry_get or registry_tx_equity_candidates NotFound inside loaded coverage is an answer that finds nothing too. Answers that find nothing are not counted, and say counted: false, up to ${EMPTY_ANSWERS_PER_HOUR.anonymous} an hour per IP address without a key, a further ${EMPTY_ANSWERS_PER_HOUR.anonymous} an hour shared by the free keys used from that address, ${EMPTY_ANSWERS_PER_HOUR.pro.toLocaleString("en-US")} an hour on Pro and ${EMPTY_ANSWERS_PER_HOUR.team.toLocaleString("en-US")} an hour on Team; a free sign-in connection has its own ${EMPTY_ANSWERS_PER_HOUR.anonymous} an hour, shared by the connections started from one address. Past that, until the hour ends (UTC), each one counts as a lookup and carries counted: true with a note saying why.`,
  batch:
    "A registry batch tool needs one lookup per subject or item left in the allowance to run (a batch larger than what remains is refused whole). registry_tx_equity_candidates_batch counts one lookup per answered subject, and subjects with an error are given back (a subject not in the registry inside loaded coverage as an answer that finds nothing). registry_lookup_batch counts each item as the single call that identifies its parcel would count (registry_resolve_parcel for an account or a URN, registry_search_address for an address): an item that finds nothing inside loaded coverage, a URN not in the registry included, is an answer that finds nothing; an item with an error and a miss outside loaded coverage are given back. Within the hourly limit an item or subject that finds nothing is not counted and says counted: false; past it, it counts and says counted: true. One MCP request may make at most 500 registry service calls (a registry_lookup_batch item counts 2, a registry_tx_equity_candidates_batch subject 1); a batch call past that is refused whole and counts nothing.",
  free: `Without a key, ${ANONYMOUS_REGISTRY_LOOKUPS_PER_DAY} lookups a day per IP address (stored only as a hash; IPv6 per /64), counted per UTC day and reset at 00:00 UTC.`,
  paid: "With a key, lookups count per subscription per calendar month (UTC), shared by all of its keys; requests a minute count per key.",
  at_cap:
    "At a cap, registry calls answer 429 RegistryQuotaExceeded until the reset, other tools keep working, and nothing extra is billed.",
};

export function isPlanId(value: unknown): value is PlanId {
  return value === "pro" || value === "team";
}

/** The plan a Stripe price lookup key belongs to, if any. */
export function planForLookupKey(lookupKey: unknown): PlanId | undefined {
  if (lookupKey === PRO_YEARLY.lookupKey) return PRO_YEARLY.plan;
  return Object.values(PLANS).find((p) => p.lookupKey === lookupKey)?.id;
}

/** "$49 a month" */
export function priceText(plan: Plan): string {
  return `$${(plan.monthlyCents / 100).toLocaleString("en-US")} a month`;
}

/**
 * What a subscription costs and how it renews: "$49 a month, renews monthly until cancelled", or
 * for Pro billed yearly "$490 a year, renews yearly until cancelled" (yearly is Pro only; any
 * other plan is monthly).
 */
export function renewalText(
  plan: Plan,
  interval: BillingInterval = "month",
): string {
  return interval === "year" && plan.id === PRO_YEARLY.plan
    ? `$${(PRO_YEARLY.cents / 100).toLocaleString("en-US")} a year, renews yearly until cancelled`
    : `${priceText(plan)}, renews monthly until cancelled`;
}

/** Public plan list for agents and the site (no Stripe IDs). */
export function publicPlans(
  checkoutBase: string,
  gating = false,
  freeKey = false,
) {
  const plans = {
    free: {
      price: "$0",
      requests_per_minute: ANONYMOUS_REQUESTS_PER_MINUTE,
      registry_lookups_per_day: ANONYMOUS_REGISTRY_LOOKUPS_PER_DAY,
      auth: "none",
      note: gating
        ? `Every calculator, ID, fact and rules tool, and every document tool except six, at ${ANONYMOUS_REQUESTS_PER_MINUTE} requests a minute per IP address, and ${ANONYMOUS_REGISTRY_LOOKUPS_PER_DAY} registry lookups a day per IP address. Without a Pro or Team key, audit_expense_statement, audit_expense_portfolio, estoppel_prepare and rent_roll_certify return a summary (a free key verified by email gets one whole document in total across audit_expense_statement, estoppel_prepare and rent_roll_certify), and doc_extract_lease and report_narrative are not included.`
        : `Every calculator, ID, fact, rules and document tool at ${ANONYMOUS_REQUESTS_PER_MINUTE} requests a minute per IP address, and ${ANONYMOUS_REGISTRY_LOOKUPS_PER_DAY} registry lookups a day per IP address.`,
      ...(freeKey
        ? {
            free_key: {
              how: `${checkoutBase}/account#free-key, or POST /v1/keys/free {"email":"you@example.com","accept_terms":true}`,
              note: `${FREE_KEY_NOTE} A free key is a free caller: it has no access to paid tools${gating ? ", the earlier roll years in value history, an owner's parcels beyond the first three, a parcel's recorded sales and documents beyond the newest sale or deed, registry batch tools or dated registry_get, registry_recorded_facts or registry_tx_equity_candidates with tax_year" : ""}.`,
              auth: "bearer",
            },
          }
        : {}),
    },
    ...Object.fromEntries(
      Object.values(PLANS).map((p) => [
        p.id,
        {
          price: `$${p.monthlyCents / 100} per month`,
          requests_per_minute: p.requestsPerMinute,
          registry_lookups_per_month: p.registryLookupsPerMonth,
          keys: p.maxKeys,
          auth: "bearer",
          note: p.summary,
          checkout: `${checkoutBase}/billing/checkout?plan=${p.id}`,
        },
      ]),
    ),
  };
  if (!gating) return plans;
  const pro = (plans as Record<string, Record<string, unknown>>).pro!;
  const team = (plans as Record<string, Record<string, unknown>>).team!;
  return {
    ...plans,
    free: {
      ...plans.free,
      note: `${plans.free.note} Registry value history is limited to the current roll year, an owner's portfolio (registry_owned_by) to its first three parcels, a parcel's recorded sales, deeds, mortgages and satisfactions (registry_get) to the newest sale or deed with counts of the rest, and registry batch tools need Pro or Team, as do registry_recorded_facts, registry_get with as_of and registry_tx_equity_candidates with tax_year.`,
    },
    team: {
      ...team,
      note: `${String(team.note)} Includes full registry value history, every parcel of an owner's portfolio, every recorded sale and document of a parcel, dated registry_get, named roll years for equity candidates and registry batch tools.`,
    },
    pro: {
      ...pro,
      note: `${String(pro.note)} Includes full registry value history, every parcel of an owner's portfolio, every recorded sale and document of a parcel, dated registry_get, named roll years for equity candidates and registry batch tools.`,
      price_yearly: `$${PRO_YEARLY.cents / 100} per year`,
      checkout_yearly: `${checkoutBase}/billing/checkout?plan=pro&interval=year`,
    },
  };
}

/** The two hosted tools that call a model. */
export const MODEL_TOOLS = ["doc_extract_lease", "report_narrative"];

/** One thing on the hosted API that needs a Pro or Team key. */
export interface PaidOnlyFeature {
  id: string;
  /** What it is, naming its tools and arguments. */
  what: string;
  /** What a free caller (no key, a free key or a free connection) gets instead. */
  free: string;
  /** The tools it concerns, and the argument when only calls with it are paid. */
  tools: string[];
  arg?: string;
}

/**
 * Everything on the hosted API that needs a Pro or Team key, stated once: the registry rules
 * gating.ts applies while GATING_ENABLED is on, the model-backed tools and the account tools. Watch
 * lists (WATCH_LISTS_ENABLED, off) are not listed while they are off. /v1/plans serves it in
 * its gating block, the site's pricing, home and MCP pages are built from it (scripts/site/gen-plans.ts
 * writes site/_data/plans.json), and site.test.ts fails when README.md, llms.txt or the docs that
 * describe the plans leave a tool or argument out.
 */
export const PAID_ONLY: readonly PaidOnlyFeature[] = [
  {
    id: "history",
    what: "value history before the current roll year and superseded facts (registry_get, and the subject of registry_tx_equity_candidates)",
    free: "the current roll year and the current facts, and the answer says what was left out",
    tools: ["registry_get", "registry_tx_equity_candidates"],
  },
  {
    id: "dated_get",
    what: "registry_get with as_of (a record on an earlier date)",
    free: "the current record, without as_of",
    tools: ["registry_get"],
    arg: "as_of",
  },
  {
    id: "candidates_tax_year",
    what: "registry_tx_equity_candidates with tax_year (a roll year you name)",
    free: "the newest roll year with values, without tax_year",
    tools: ["registry_tx_equity_candidates"],
    arg: "tax_year",
  },
  {
    id: "recorded",
    what: "a parcel's recorded sales, deeds and mortgages beyond the newest sale or deed (registry_get), and registry_recorded_facts",
    free: "the newest sale or deed, with the count and years of the rest",
    tools: ["registry_get", "registry_recorded_facts"],
  },
  {
    id: "portfolio",
    what: "an owner's parcels beyond the first three (registry_owned_by, and registry_get on an entity)",
    free: "the first three parcels, and the number left out",
    tools: ["registry_owned_by", "registry_get"],
  },
  {
    id: "batch",
    what: "the registry batch tools registry_lookup_batch and registry_tx_equity_candidates_batch",
    free: "one parcel per call with the single-parcel tools",
    tools: ["registry_lookup_batch", "registry_tx_equity_candidates_batch"],
  },
  {
    id: "documents",
    what: "the whole answer of the expense audit, estoppel and rent roll tools audit_expense_statement, audit_expense_portfolio, estoppel_prepare and rent_roll_certify (each finding, statement or line with its quotes, the items to send and the full report)",
    free: "a summary (counts, totals and flags; for the audit also the deadlines and the checks not run), and one whole document in total for an email-verified free key across audit_expense_statement, estoppel_prepare and rent_roll_certify",
    tools: [
      "audit_expense_statement",
      "audit_expense_portfolio",
      "estoppel_prepare",
      "rent_roll_certify",
    ],
  },
  {
    id: "model_tools",
    what: `the model-backed tools ${MODEL_TOOLS.join(" and ")}`,
    free: "not included",
    tools: MODEL_TOOLS,
  },
  {
    id: "account_tools",
    what: "the account tools account_status and account_usage",
    free: "not included",
    tools: ["account_status", "account_usage"],
  },
];

const COUNT_WORDS = [
  "no",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
];

/** PAID_ONLY in one sentence, without what Free gets instead (the site and the documents state this). */
export function paidOnlyText(): string {
  const items = PAID_ONLY.map((f) => f.what);
  const n = COUNT_WORDS[items.length] ?? String(items.length);
  return `${n.charAt(0).toUpperCase()}${n.slice(1)} things on the hosted API need a Pro or Team key: ${items.slice(0, -1).join("; ")}; and ${items[items.length - 1]}.`;
}

/** The gating block of /v1/plans (present only when GATING_ENABLED is on). */
export const GATING_INFO = {
  enabled: true,
  free_history: "current roll year only",
  free_portfolio: "first 3 parcels of an owner (registry_owned_by)",
  free_sales:
    "newest recorded sale or deed of a parcel, with counts and years of the rest (registry_get)",
  batch: "Pro and Team",
  dated_get: "Pro and Team",
  candidates_tax_year: "Pro and Team",
  recorded_facts: "Pro and Team (registry_recorded_facts)",
  pricing: GATING_PRICING_URL,
  paid_only: PAID_ONLY,
};

// --- Model-backed tools ---------------------------------------------------------------------------

/**
 * Monthly allowances of the two hosted tools that call a model (doc_extract_lease,
 * report_narrative). Counted per subscription per calendar month (UTC), like registry lookups,
 * in their own counters. The free tier has none: these tools spend model tokens.
 */
export interface ModelAllowance {
  /** Pages with text read by doc_extract_lease. */
  ingest_pages_per_month: number;
  /** report_narrative calls. */
  narratives_per_month: number;
}

export const MODEL_ALLOWANCES: Record<Tier, ModelAllowance> = {
  anonymous: { ingest_pages_per_month: 0, narratives_per_month: 0 },
  pro: { ingest_pages_per_month: 100, narratives_per_month: 50 },
  team: { ingest_pages_per_month: 2_000, narratives_per_month: 1_000 },
};

/** How the model-backed tools are counted, one sentence each (in /v1/plans). */
export const MODEL_QUOTA_RULES = {
  tools:
    "doc_extract_lease (a model reads a lease, FactLot verifies every value against the page text) and report_narrative (a model drafts prose from a result, FactLot verifies every figure) are hosted only, for Pro and Team keys.",
  ingest_pages:
    "Each page with text that doc_extract_lease reads counts once, charged when the model is called; scanned pages, input errors and calls the model could not answer are not counted.",
  narratives:
    "Each report_narrative call that returns a narrative counts once; input errors and calls the model could not answer are not counted.",
  at_cap:
    "At a cap these tools answer 429 until the month resets at 00:00 UTC on the 1st; every other tool keeps working and nothing extra is billed.",
};

/** The model-backed tools' allowances by plan, for /v1/plans (`available`: the server has a model). */
export function modelPlansInfo(available: boolean) {
  return {
    available,
    tools: MODEL_TOOLS,
    free: MODEL_ALLOWANCES.anonymous,
    pro: MODEL_ALLOWANCES.pro,
    team: MODEL_ALLOWANCES.team,
    rules: MODEL_QUOTA_RULES,
  };
}

// --- Reports ------------------------------------------------------------------------------------

/**
 * Reports (report_create over MCP, POST /v1/reports) per calendar month (UTC): without a key per
 * IP address (a month-salted hash of it), with one per subscription, shared by its keys. Only a
 * report that was built and stored counts; input errors are free.
 */
export const REPORTS_PER_MONTH: Record<Tier, number> = {
  anonymous: 3,
  pro: 50,
  team: 1_000,
};

/** Hours a report's download link works. */
export const REPORT_DOWNLOAD_HOURS = 24;

/** The reports block of /v1/plans. */
export function reportLimits() {
  return {
    per_month: {
      free: REPORTS_PER_MONTH.anonymous,
      pro: REPORTS_PER_MONTH.pro,
      team: REPORTS_PER_MONTH.team,
    },
    counted: `One report is one document built and stored (report_create or POST /v1/reports). Without a key, per IP address (stored only as a hash) per calendar month (UTC); with a key, per subscription per calendar month (UTC). A Texas batch (report_create with properties) counts one report for each packet built and stored; dry_run says the count first. Input errors are free. Download links work for ${REPORT_DOWNLOAD_HOURS} hours.`,
  };
}

// --- Watch lists --------------------------------------------------------------------------------

/** Watch lists (Worker variable WATCH_LISTS_ENABLED = "true"; off when unset). */
export function watchEnabled(env: { WATCH_LISTS_ENABLED?: string }): boolean {
  return env.WATCH_LISTS_ENABLED === "true";
}

/**
 * Watched subjects (list memberships) and named lists per subscription. The free tier has none:
 * watch tools answer PlanRequired, unmetered.
 */
export const WATCH_LIMITS: Record<PlanId, { subjects: number; lists: number }> =
  {
    pro: { subjects: 200, lists: 20 },
    team: { subjects: 5_000, lists: 100 },
  };

/** Subjects one watch_add call may name. */
export const WATCH_ADD_MAX = 50;

/** How watch lists are counted, one sentence each (in /v1/plans while they are on). */
export const WATCH_RULES = {
  tools:
    "watch_add, watch_remove, watch_list, watch_changes and watch_alerts are hosted only, for Pro and Team keys.",
  counted:
    "watch_add reads each new subject once and counts one registry lookup per subject added; a subject already watched in another list of the subscription, an invalid URN and a subject the registry does not hold are not counted.",
  free: "Listing, removing, reading changes, alerts and the checks after each registry update are not counted.",
  checks:
    "After each registry update every watched subject is compared with the new data once; changes stay readable with watch_changes for 400 days (at most 10,000 per subscription).",
  alerts:
    "watch_alerts sends a new address one confirmation email; once confirmed, one email per registry update that changed something the subscription watches, each with a one-click stop link.",
};

/** The watch-lists block of /v1/plans. */
export function watchPlansInfo() {
  return {
    available: true,
    free: { subjects: 0, lists: 0 },
    pro: WATCH_LIMITS.pro,
    team: WATCH_LIMITS.team,
    rules: WATCH_RULES,
  };
}

/** What the optional free key gives (in /v1/plans when FREE_KEY_ENABLED is on, and on the site). */
export const FREE_KEY_NOTE = `An optional free key (emailed link, shown once, one active key per address) counts requests and registry lookups on its own meter instead of one shared per IP address: ${ANONYMOUS_REQUESTS_PER_MINUTE} requests a minute and ${ANONYMOUS_REGISTRY_LOOKUPS_PER_DAY} registry lookups a day per key, with all the free keys used from one IP address together held to ${ANONYMOUS_REQUESTS_PER_MINUTE} requests a minute and ${FREE_KEY_ADDRESS_LOOKUPS_PER_DAY} lookups a day. Reports stay counted per IP address as well: ${REPORTS_PER_MONTH.anonymous} a month per email address, and the same ${REPORTS_PER_MONTH.anonymous} a month per IP address that calls without a key share.`;
