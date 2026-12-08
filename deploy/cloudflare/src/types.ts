/**
 * The small slices of the Cloudflare Workers runtime this deployment uses, typed locally so the
 * modules stay testable under plain Node (`node --test`) without the workers type package.
 */
export interface KV {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void>;
  delete(key: string): Promise<void>;
  /** Optional: list keys by prefix (the Workers KV binding has it; the lifecycle sweep uses it). */
  list?(options: {
    prefix?: string;
    cursor?: string;
    limit?: number;
  }): Promise<{
    keys: { name: string }[];
    list_complete: boolean;
    cursor?: string;
  }>;
}

export interface RateLimit {
  /** Count one request; success is false once the minute's budget is spent. */
  limit(options: { key: string }): Promise<{ success: boolean }>;
  /** Whether one more request would pass, counting nothing. */
  peek(options: { key: string }): Promise<{ success: boolean }>;
}

export type QuotaKind = "hour" | "day" | "month";

/**
 * Which counter a quota uses: registry lookups (the default), reports, or registry answers that
 * found nothing and were not counted as lookups (the hourly guard on them, see router.ts).
 */
export type QuotaCounter = "lookups" | "reports" | "empty";

export interface QuotaSpec {
  kind: QuotaKind;
  limit: number;
  /** Lookups (or reports) this request wants. */
  n: number;
  /** Default "lookups". */
  counter?: QuotaCounter;
}

export interface QuotaState {
  used: number;
  limit: number;
  remaining: number;
  /** ISO 8601, UTC: when the window ends and the count restarts. */
  resets_at: string;
}

export interface HitResult {
  /** Within the per-minute limit. */
  ok: boolean;
  /** Registry lookups granted (0 to quota.n). */
  granted: number;
  quota?: QuotaState;
}

/** Per-caller metering (Durable Objects): requests per minute, registry quota, claims. */
/** The one free full document of a free account (free-document.ts). */
export interface FreeDocumentRecord {
  tool: string;
  /** SHA-256 of the whole answer (documentId in @factlot/tools). */
  document_id: string;
  /** ISO time it was recorded. */
  at: string;
}

export type FreeDocumentReservation =
  | { state: "available"; id: string }
  | { state: "used"; used: FreeDocumentRecord }
  | { state: "busy" };

/** Durable, strongly consistent (one Durable Object per account); never expires. */
export interface FreeDocumentMeter {
  /** Take the free document for one request (held for `ttl_ms`), unless used or held. */
  reserve(subject: string, ttl_ms: number): Promise<FreeDocumentReservation>;
  /** Make a reservation the account's use. False when it is no longer this request's to commit. */
  commit(
    subject: string,
    id: string,
    tool: string,
    document_id: string,
  ): Promise<boolean>;
  /** Give a reservation back unused. */
  release(subject: string, id: string): Promise<void>;
  /** Whether it was used, with no side effect. */
  status(subject: string): Promise<{ used?: FreeDocumentRecord }>;
}

export interface MeterService {
  /** The free account's one full document; absent on a meter that does not keep it (then none is given). */
  freeDocument?: FreeDocumentMeter;
  /**
   * One request against `perMinute` for `subject` (`ip:<hash>` or `key:<key id>`), plus up to
   * `quota.n` registry lookups from the same subject's quota when given.
   */
  hit(
    subject: string,
    perMinute: number,
    quota?: QuotaSpec,
  ): Promise<HitResult>;
  /** Registry lookups only (no minute limit), for `sub:<subscription>`. */
  consume(subject: string, quota: QuotaSpec): Promise<HitResult>;
  quota(
    subject: string,
    kind: QuotaKind,
    limit: number,
    counter?: QuotaCounter,
  ): Promise<QuotaState>;
  /**
   * Give back lookups the registry could not answer (same window only). Resolves to how many
   * were given back: 0 once that window has ended (a fake meter may resolve to nothing).
   */
  refund(
    subject: string,
    kind: QuotaKind,
    n: number,
    resets_at: string,
    counter?: QuotaCounter,
  ): Promise<number | void>;
  /** First writer wins, strongly consistent: returns the value stored under `name`. */
  claim(name: string, value: string): Promise<string>;
  /** Record charged registry lookups for `sub:<subscription>` (tool name, region prefix). */
  record(
    subject: string,
    items: { tool: string; region: string }[],
  ): Promise<void>;
  /** Daily lookups and totals by tool and region for the last `days` UTC days. */
  usage(subject: string, days: number): Promise<UsageSummary>;
  /** When `key:<key id>` last made a request (ISO, to the minute). */
  lastUsed(subject: string): Promise<string | undefined>;
  /** Erase everything the meter holds for `subject` (counters, usage, last use). */
  forget(subject: string): Promise<void>;
}

export interface UsageSummary {
  from: string;
  to: string;
  daily: { date: string; lookups: number }[];
  by_tool: Record<string, number>;
  by_region: Record<string, number>;
  total: number;
}

export interface AnalyticsDataset {
  writeDataPoint(point: {
    indexes?: string[];
    blobs?: string[];
    doubles?: number[];
  }): void;
}

export interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

/** One address, optionally with a display name (Cloudflare Email Service). */
export interface EmailAddress {
  email: string;
  name?: string;
}

/** The structured message of the Email Service `send_email` binding. */
export interface EmailMessageBuilder {
  to: string | EmailAddress;
  from: string | EmailAddress;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string | EmailAddress;
  headers?: Record<string, string>;
}

/** The `send_email` binding (Cloudflare Email Service). Errors carry a `code` such as E_SENDER_NOT_VERIFIED. */
export interface SendEmail {
  send(message: EmailMessageBuilder): Promise<{ messageId: string }>;
}

/**
 * Watch-list storage (watch-store.ts): operations on one subscription's object or on the index,
 * inside the LIMITER Durable Object class.
 */
export interface WatchService {
  sub<T>(
    subscription: string,
    op: string,
    args?: Record<string, unknown>,
  ): Promise<T>;
  index<T>(op: string, args?: Record<string, unknown>): Promise<T>;
}

export interface Env {
  /** API-key records, Stripe checkout sessions already redeemed, cached price IDs. */
  KEYS: KV;
  /** Per-address minute limiter for billing pages and rejected keys (60 per minute). */
  RL_ANON: RateLimit;
  /** Per-caller minute limits and registry quotas. */
  METER: MeterService;
  /** Per agent-claim token: one poll every 2 seconds. */
  RL_CLAIM: RateLimit;
  /** Optional usage metering (Workers Analytics Engine). */
  USAGE?: AnalyticsDataset;
  /**
   * Optional: the registry service (Worker factlot-registry, bound by service binding). When set,
   * the registry tools answer from it; without it they report that no registry is loaded.
   */
  REGISTRY?: Fetcher;
  /** Static landing page (Workers static assets). */
  ASSETS?: Fetcher;
  /**
   * Secret, optional: the Record's application token for fact_package_send. With it the hosted
   * API's sent packages are recorded as real; without it they are sandbox packages.
   */
  EXCHANGE_TOKEN?: string;
  /**
   * Secret, optional: the service's Ed25519 private key (PKCS#8, PEM or base64) that signs the
   * attestation returned with the items of audit_expense_statement, estoppel_prepare and
   * rent_roll_certify. Without it those tools work and return no attestation. Its public key is
   * published at /.well-known/factlot-attestation-keys.json.
   */
  ATTESTATION_SIGNING_KEY?: string;
  /** Variable, optional: an id for the signing key (default: derived from its public key). */
  ATTESTATION_KEY_ID?: string;
  /** Variable, optional: earlier public keys (base64url, comma-separated) still published, so attestations they signed still verify. */
  ATTESTATION_PREVIOUS_PUBLIC_KEYS?: string;
  /**
   * Secret. Without it billing answers 503. Checkout opens only with a live key (sk_live_ or
   * rk_live_); with a test key, existing records keep working but checkout stays closed.
   */
  STRIPE_SECRET_KEY?: string;
  /** Secret, optional: verifies Stripe webhooks at /v1/billing/webhook. */
  STRIPE_WEBHOOK_SECRET?: string;
  /** Secret: salts the hash that names a keyless caller's meter (never the raw address). */
  IP_HASH_SALT?: string;
  /** Public site origin used in checkout return URLs (default https://factlot.com). */
  SITE_URL?: string;
  /** Public API origin advertised to agents (default https://api.factlot.com). */
  API_URL?: string;
  /**
   * Optional: Cloudflare Email Service binding (wrangler.jsonc `send_email`). Without it the
   * welcome email is skipped and email recovery says it is being set up.
   */
  EMAIL?: SendEmail;
  /** Secret: signs account-recovery links. Without it email recovery stays off. */
  RECOVERY_SIGNING_SECRET?: string;
  /**
   * Secret, optional: Anthropic API key for the two model-backed tools (doc_extract_lease,
   * report_narrative). Without it they are not listed and their routes answer 503
   * ModelUnavailable; every other tool runs without a model either way.
   */
  ANTHROPIC_API_KEY?: string;
  /** "true" opens report_create and POST /v1/reports; anything else keeps them closed (downloads still serve). */
  REPORTS_ENABLED?: string;
  /** "true" turns paid gating on: value history and batch registry tools for Pro and Team only. Unset: off. */
  GATING_ENABLED?: string;
  /** "true" turns the usage counters on (usage.ts). Unset or anything else: nothing is counted. */
  USAGE_COUNTERS_ENABLED?: string;
  /** "true" opens the free API key by email (POST /v1/keys/free, /account/free-key). Anything else, or unset: off, the routes answer 404 and the form is not shown. */
  FREE_KEY_ENABLED?: string;
  /**
   * "true" turns the lifecycle emails on (lifecycle.ts): the optional-email consent boxes, the
   * stop link, the optional notes and the checkout return link. Anything else, or unset: off, no
   * lifecycle message is sent, the boxes are not shown and the stop route answers 404.
   */
  LIFECYCLE_EMAILS_ENABLED?: string;
  /**
   * The operator's postal address as one line, printed in the footer of every optional note.
   * Without it no optional note is sent.
   */
  POSTAL_ADDRESS?: string;
  /** "true" turns watch lists on (watch.ts). Unset or anything else: off, tools unlisted, routes 404, no checks. */
  WATCH_LISTS_ENABLED?: string;
  /** Optional Microsoft Clarity project ID (e.g. "q7x9k2m4p1"). When set, /try/telemetry.js loads Clarity for heatmaps and session replays. */
  CLARITY_PROJECT_ID?: string;
  /** Watch-list storage (set by worker.ts over the LIMITER namespace). */
  WATCH?: WatchService;
}
