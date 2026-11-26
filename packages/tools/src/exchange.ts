/**
 * fact_package_send and fact_package_status: send a fact package to a counterparty for
 * confirmation through the FactLot record, and read the counterparty's answers.
 *
 * Both call the FactLot record's public exchange endpoint, the same one anyone could call (no private
 * door). The one thing a configured FactLot service adds is an application token: with it, the
 * Record counts the package as real; without it (a local server, a test) the package is a
 * sandbox package and never counts in the FactLot record's measure. Nothing is sent without a named
 * person's approval (approved_by and approval_confirmed), and the package must pass
 * fact_package_verify's integrity checks first.
 *
 * These are the only tools that make an outbound call. They are `async` (like fact_package_verify)
 * and reach the network through `fetch`, which can be replaced for tests with configureExchange.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { z } from "zod";

import { ToolInputError } from "./documents.ts";
import type { Json } from "./documents.ts";
import type { FreeDocumentHost } from "./free_document.ts";
import { verifyFactPackage } from "./packages.ts";

export const EXCHANGE_URL =
  "https://czmyqwkauymguoznzpzr.supabase.co/functions/v1/exchange";
/** The most facts the FactLot record takes in one rent roll package (a lease-by-lease roll is larger than an estoppel). */
export const RENT_ROLL_PACKAGE_FACTS = 600;
export const EXCHANGE_SITE_URL = "https://cre-record.vercel.app";

export interface ExchangeConfig {
  /** The exchange endpoint (default EXCHANGE_URL, or FACTLOT_EXCHANGE_URL). */
  url?: string;
  /** Where counterparty links point (default EXCHANGE_SITE_URL, or FACTLOT_EXCHANGE_SITE_URL). */
  siteUrl?: string;
  /** Application token (default FACTLOT_EXCHANGE_TOKEN). With it a package is real, without it a sandbox. */
  token?: string;
  /** Replaces the global fetch (tests). */
  fetch?: typeof fetch;
}

let config: ExchangeConfig = {};

/** Set the exchange endpoint, site, application token or fetch. Pass {} to go back to the defaults. */
export function configureExchange(next: ExchangeConfig): void {
  config = { ...next };
}

const envOf = (name: string): string | undefined => {
  const p = (globalThis as { process?: { env?: Record<string, string> } })
    .process;
  const v = p?.env?.[name];
  return v ? v : undefined;
};
const endpoint = (): string =>
  config.url ?? envOf("FACTLOT_EXCHANGE_URL") ?? EXCHANGE_URL;
const siteUrl = (): string =>
  (
    config.siteUrl ??
    envOf("FACTLOT_EXCHANGE_SITE_URL") ??
    EXCHANGE_SITE_URL
  ).replace(/\/$/, "");
const appToken = (): string | undefined =>
  config.token ?? envOf("FACTLOT_EXCHANGE_TOKEN");

/**
 * The party a key acts for: an organisation's name and a role in it. A key is marked by the
 * maintainer, never by a caller. It names an organisation, never a private individual's details.
 */
export interface ActingFor {
  organisation: string;
  role: string;
}

/** The role of a mark as the FactLot record takes it: a short plain word or phrase. */
const ACTING_ROLE = /^[A-Za-z][A-Za-z0-9 _.,'&-]{0,59}$/;

/**
 * The mark as shown and sent: only its two fields, whatever else a store or the Record returned, and only when the
 * FactLot record would take it (organisation 2 to 120 characters, one line, no email address; role a short plain word
 * or phrase). The record refuses a whole send whose mark breaks its rule, so a mark that does not pass is not one.
 */
export function cleanActingFor(v: unknown): ActingFor | undefined {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const { organisation, role } = v as Record<string, unknown>;
  return typeof organisation === "string" &&
    organisation.trim() === organisation &&
    organisation.length >= 2 &&
    organisation.length <= 120 &&
    !organisation.includes("@") &&
    // No control, format (bidi overrides, zero-width), line or paragraph separator characters.
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(organisation) &&
    typeof role === "string" &&
    ACTING_ROLE.test(role)
    ? { organisation, role }
    : undefined;
}

/**
 * Who is calling, set by a host that knows (the hosted Worker, after it has checked a FactLot
 * key). accountId is a stable id for the account behind the key (never the key itself). Without it
 * a package is sent in test mode.
 */
export interface ExchangeCaller {
  accountId?: string;
  /**
   * Set by the host when the key behind the call is marked as acting for a named party (an
   * organisation and a role). It never comes from the request: a caller cannot type it in.
   */
  actingFor?: ActingFor;
  /**
   * Where the host keeps, per package id, who the sending key acted for, so fact_package_status can
   * show it. Both calls may fail; a failure never stops a send or a status read.
   */
  actingForStore?: {
    put(packageId: string, actingFor: ActingFor): Promise<void>;
    get(packageId: string): Promise<ActingFor | undefined>;
  };
  /** Why this caller sends test packages only, when the host knows (a guest key). */
  testReason?: string;
  /**
   * The hosted plan rule for audit_expense_statement: false means this caller gets the summary
   * only (no Pro or Team key while gating is on). Unset (a local call) means the whole answer.
   */
  fullAudit?: boolean;
  /**
   * The hosted rule that gives a free, email-verified account one full document (free_document.ts).
   * Only read when fullAudit is false.
   */
  freeDocument?: FreeDocumentHost;
  /**
   * True when the host is the hosted FactLot service. Then a computing tool run without a signing
   * key says that its result carries no attestation; a local run adds nothing.
   */
  hosted?: boolean;
}
const callerStore = new AsyncLocalStorage<ExchangeCaller>();

/** The caller set by runWithExchangeCaller around the current call, if any. */
export function currentExchangeCaller(): ExchangeCaller | undefined {
  return callerStore.getStore();
}

/** Run `fn` with the caller's account known to fact_package_send. */
export function runWithExchangeCaller<T>(
  caller: ExchangeCaller,
  fn: () => T,
): T {
  return callerStore.run(caller, fn);
}

/** The exchange could not be reached or failed on its side; nothing was sent or recorded as far as FactLot knows. */
export class ExchangeUnavailableError extends Error {
  override name = "ExchangeUnavailableError";
}

// --- input ---------------------------------------------------------------------------------------

const Party = z.object({
  organisation: z.string().min(1).max(120),
  person: z.string().min(1).max(120),
  email: z
    .string()
    .max(200)
    .optional()
    .describe(
      "Kept by FactLot to reach the person; never shown to the other party.",
    ),
});
const Counterparty = z.object({
  organisation: z.string().min(1).max(120),
  person: z.string().max(120).optional(),
  email: z
    .string()
    .max(200)
    .optional()
    .describe("Kept by FactLot; never shown to anyone else."),
});
const Figure = z.union([z.string().min(1).max(400), z.number().finite()]);

const RENT_ROLL_GRADES = [
  "matches_lease",
  "matches_lease_confirmed_by_tenant",
  "differs",
  "no_lease_supplied",
  "not_checkable",
] as const;

export const ExchangeItem = z.object({
  key: z
    .string()
    .regex(
      /^[A-Za-z0-9_.-]{1,60}$/,
      "letters, digits, _ . and - only (1 to 60)",
    )
    .describe("A short stable name for the item, unique in the package."),
  label: z
    .string()
    .min(1)
    .max(160)
    .describe("What the item is, in plain words the counterparty will read."),
  value: Figure.describe(
    "The sender's figure. For accept_theirs it is the figure the sender accepts (the counterparty's own); for state_ours it is the figure the sender says is right.",
  ),
  unit: z.string().max(30).optional().describe("For example USD, SF, percent."),
  position: z
    .enum(["accept_theirs", "state_ours"])
    .describe(
      "accept_theirs: the sender accepts the counterparty's figure (no answer is asked for it, and it is not recorded as a reliance). state_ours: the sender states its own figure and asks the counterparty to agree or dispute it; an agreed item is recorded as relied on by the counterparty when it answers.",
    ),
  their_value: Figure.optional().describe(
    "The counterparty's figure, when it differs (always give it for state_ours).",
  ),
  fact_ids: z
    .array(z.string().min(1).max(200))
    .min(0)
    .max(20)
    .describe(
      "The ids of the facts in the package this item rests on. Each fact must carry a source quote, page and document sha256; on a fact sheet a public-record fact (registry_get) may instead carry its row or line in the captured file (section) with the capture's sha256. Only an estoppel statement the tenant alone can confirm (tenant_to_confirm true) may have none.",
    ),
  note: z
    .string()
    .max(600)
    .optional()
    .describe("A sentence on why, shown to the counterparty."),
  number: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe("Estoppel: the statement's number in the certificate."),
  text: z
    .string()
    .min(1)
    .max(700)
    .optional()
    .describe(
      "Estoppel: the statement as the tenant reads and answers it (estoppel_prepare package_items[].text).",
    ),
  tenant_to_confirm: z
    .boolean()
    .optional()
    .describe(
      "Estoppel: true for a statement with no lease source that only the tenant can confirm. It has no fact_ids.",
    ),
  needs_tenant_value: z
    .boolean()
    .optional()
    .describe(
      "Estoppel: true when the tenant must state the figure or date itself (for example the date rent is paid through); the tenant's answer then carries its own version.",
    ),
  grade: z
    .enum(RENT_ROLL_GRADES)
    .optional()
    .describe(
      "Rent roll: the line's grade from rent_roll_certify. Reliance is recorded only for matches_lease and matches_lease_confirmed_by_tenant.",
    ),
  grade_label: z
    .string()
    .max(80)
    .optional()
    .describe("Rent roll: the grade in words, as rent_roll_certify gives it."),
  differences: z
    .array(
      z.object({
        field: z.string().min(1).max(40).describe("The field that differs."),
        label: z.string().max(80).describe("The field in words."),
        roll: z
          .union([z.string().max(200), z.number().finite()])
          .nullable()
          .describe("The roll's figure."),
        against: z
          .union([z.string().max(200), z.number().finite()])
          .nullable()
          .describe("The figure it was compared with."),
        against_label: z
          .string()
          .max(20)
          .describe("What it was compared with: Lease, Tenant or Roll."),
        difference: z
          .number()
          .finite()
          .optional()
          .describe("Roll minus the figure compared with."),
      }),
    )
    .max(12)
    .optional()
    .describe("Rent roll: the fields of the line that differ."),
  estoppel_package_id: z
    .string()
    .max(60)
    .optional()
    .describe(
      "Rent roll: the estoppel package whose confirmed statements back a matches_lease_confirmed_by_tenant grade.",
    ),
  estoppel_statements: z
    .array(z.string().min(1).max(60))
    .max(60)
    .optional()
    .describe(
      "Rent roll: the keys of the estoppel statements the tenant agreed.",
    ),
});

export const FactPackageSendInput = z.object({
  package: z
    .record(z.string(), z.unknown())
    .describe("The package from fact_package_create (signed or not)."),
  kind: z
    .enum([
      "expense_reconciliation",
      "fact_confirmation",
      "estoppel",
      "rent_roll",
      "fact_sheet",
    ])
    .describe(
      "What is being confirmed. fact_sheet: a one-way sheet of facts the sender states, each item resting on its source quote and page (or, for a public-record fact from the registry, its row in the captured file), with no answer step; the firm named in to and each of relying_parties get their own link and record reliance on each item. estoppel: the statements from estoppel_prepare, answered by the tenant and then open to a lender or buyer through relying_parties. rent_roll: a certified rent roll from rent_roll_certify, asserted by the sender (no answer step) and open at once to the lender or buyer named in to, and to relying_parties, who record reliance on each line graded as matching.",
    ),
  title: z.string().min(1).max(160).describe("A title the counterparty sees."),
  subject: z
    .object({
      label: z
        .string()
        .min(1)
        .max(240)
        .describe("What it is about, in words (for example an address)."),
      record_id: z
        .string()
        .regex(
          /^par_[0-9A-Za-z]{13}$/,
          "a Record ID looks like par_ plus 13 characters",
        )
        .optional(),
      urn: z
        .string()
        .regex(
          /^fl:[a-z_]+:[A-Za-z0-9_.:-]+$/,
          "a FactLot URN looks like fl:parcel:...",
        )
        .max(120)
        .optional(),
    })
    .describe("The property or lease the facts are about."),
  from: Party.describe("The sender: organisation, person, email."),
  to: Counterparty.describe("The counterparty."),
  items: z
    .array(ExchangeItem)
    .min(1)
    .max(60)
    .describe(
      "The line items. The counterparty answers each state_ours item (not for kinds rent_roll and fact_sheet, which have no answer step: every item is state_ours and a relying party records reliance on it).",
    ),
  calculation: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "A calc tool's output (for example calc_cam_reconciliation) shown to the counterparty with every step.",
    ),
  relying_parties: z
    .array(z.string().min(1).max(120))
    .max(5)
    .optional()
    .describe(
      "Kinds estoppel, rent_roll and fact_sheet only: a label for each lender or buyer that is to get its own view link and token (for example the lender's name). Each can read the package and record its own reliance; none can answer for the tenant. For an estoppel with none given FactLot makes one link; for a rent roll or a fact sheet the party named in to has a link already and these are additional.",
    ),
  estoppel_links: z
    .array(z.string().max(500))
    .max(60)
    .optional()
    .describe(
      "Rent roll only: the sender's status link (status_link_for_sender) of each estoppel that backs a matches_lease_confirmed_by_tenant line. The FactLot record opens each with its private token to check the tenant agreed the statements; the token is not stored.",
    ),
  attestation: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "The attestation that the hosted FactLot service returned with package_items from audit_expense_statement, estoppel_prepare or rent_roll_certify, passed unchanged. The FactLot record checks the service's signature and that the items, grades, figures and facts sent are the ones the service computed. Without it the package is recorded as unattested.",
    ),
  approved_by: z
    .string()
    .min(1)
    .max(120)
    .describe(
      "The full name of the person at the sender who reviewed every item and approved sending this package. Recorded with the package and shown to the counterparty.",
    ),
  approval_confirmed: z
    .boolean()
    .describe(
      "Confirms that the person named in approved_by reviewed every item, both figures, the quote and page behind each, the calculation and the recipient, and approved sending. The tool refuses unless it is true.",
    ),
});

export const FactPackageStatusInput = z.object({
  status_link: z
    .string()
    .max(500)
    .optional()
    .describe("The sender's private status link from fact_package_send."),
  package_id: z.string().max(60).optional(),
  token: z
    .string()
    .max(200)
    .optional()
    .describe(
      "The sender's private token (with package_id), if there is no link.",
    ),
});

export const FactPackageRespondInput = z.object({
  link: z
    .string()
    .max(500)
    .optional()
    .describe(
      "The private link you were sent for the package (link_for_counterparty, ending #/r/<package id>/<token>).",
    ),
  package_id: z.string().max(60).optional(),
  token: z
    .string()
    .max(200)
    .optional()
    .describe(
      "The private token you were sent (with package_id), if there is no link.",
    ),
  decisions: z
    .array(
      z.object({
        key: z
          .string()
          .min(1)
          .max(60)
          .describe("The item's key, as the package shows it."),
        decision: z
          .enum(["agree", "dispute"])
          .describe(
            "agree: the sender's figure is right. dispute: it is not; give your own figure and say what is wrong.",
          ),
        own_value: Figure.optional().describe(
          "Required for dispute: the figure you say is right. Not for agree (a different figure is a dispute).",
        ),
        note: z
          .string()
          .max(600)
          .optional()
          .describe(
            "Required for dispute: what is wrong with the sender's figure, in a sentence the sender will read.",
          ),
      }),
    )
    .min(1)
    .max(60)
    .describe(
      "One decision for every item the sender states (position state_ours). Nothing is filled in for you: an item without a decision is refused and listed.",
    ),
  responded_by_name: z
    .string()
    .min(1)
    .max(120)
    .describe(
      "The full name of the person at the receiving firm who reviewed every item and answers. Recorded with the answer and shown to the sender.",
    ),
  responded_by_org: z
    .string()
    .min(1)
    .max(120)
    .describe("The receiving firm's name."),
  approval_confirmed: z
    .boolean()
    .describe(
      "Confirms that the person named in responded_by_name reviewed every item, the sender's figure, the quote and page behind each, and each decision. The tool refuses unless it is true.",
    ),
  email: z
    .string()
    .max(200)
    .optional()
    .describe(
      "Only when the record asks you to confirm an email address first: an address you control. A one-time code is sent to it (valid 15 minutes); nothing is answered on this call. Then call again with code.",
    ),
  code: z
    .string()
    .min(1)
    .max(20)
    .optional()
    .describe(
      "The one-time code that was sent to your email address. It is checked, then the answer is sent in the same call.",
    ),
});

// --- citations ------------------------------------------------------------------------------------

/** A public-record fact's place in its captured file, as FactLot's registry cites it ("row 12", "line 2"). */
export const RECORD_LOCATOR = /^(row|line) [1-9][0-9]{0,8}$/;
const SHA_DOCUMENT = /^fl:document:sha256-([a-f0-9]{64})$/;

/** The package's documents that carry a SHA-256 fingerprint (their own sha256, or a fl:document:sha256- id). */
export function documentFingerprints(pkg: Json): Set<string> {
  const out = new Set<string>();
  for (const d of Array.isArray(pkg.documents)
    ? (pkg.documents as Json[])
    : []) {
    if (typeof d?.document_id !== "string") continue;
    if (
      (typeof d.sha256 === "string" && d.sha256) ||
      SHA_DOCUMENT.test(d.document_id)
    )
      out.add(d.document_id);
  }
  return out;
}

const SHA256_HEX = /^[a-f0-9]{64}$/;
const SHA_ID_PREFIX = "fl:document:sha256-";
/** A SHA-256 that cannot be a real capture's: not 64 lower-case hexadecimal characters, or all zeros. */
const badSha = (v: string): boolean => !SHA256_HEX.test(v) || /^0+$/.test(v);

/**
 * The package's documents whose SHA-256 (their own sha256, or the one in a fl:document:sha256- id) is all zeros or
 * malformed. A public-record fact that cites one is refused before sending: the record cannot hold such a capture.
 */
export function badCaptureDocuments(pkg: Json): Set<string> {
  const out = new Set<string>();
  for (const d of Array.isArray(pkg.documents)
    ? (pkg.documents as Json[])
    : []) {
    if (typeof d?.document_id !== "string") continue;
    const id = d.document_id;
    if (typeof d.sha256 === "string" && d.sha256 !== "" && badSha(d.sha256))
      out.add(id);
    if (id.startsWith(SHA_ID_PREFIX) && badSha(id.slice(SHA_ID_PREFIX.length)))
      out.add(id);
  }
  return out;
}

/**
 * Why a fact an item rests on does not carry its proof as the FactLot record requires, or undefined when it does.
 * Each source needs a verbatim quote and its page; on a fact sheet a public-record fact (method public_record) may
 * instead give its row or line in the captured file (section "row N" or "line N"). Either way the source's document
 * must carry a SHA-256 fingerprint in the package (for a public record, the capture's). A fact sheet refuses an
 * inferred fact (provenance method inferred). A public-record fact whose document is in `badCaptures` (an all-zero
 * or malformed SHA-256, see badCaptureDocuments) is refused.
 */
export function citationProblem(
  fact: Json,
  fingerprints: Set<string>,
  factSheet: boolean,
  badCaptures: ReadonlySet<string> = new Set(),
): string | undefined {
  const prov = fact.provenance as Json | undefined;
  const sources = Array.isArray(prov?.sources) ? (prov!.sources as Json[]) : [];
  if (!sources.length) return "has no source in its provenance";
  // A fact sheet states facts that rest on a source; an inferred fact is a conclusion, not one of them.
  if (factSheet && prov?.method === "inferred")
    return "is an inferred fact (provenance method inferred); a fact sheet takes only facts read from a source, so give the extracted or public-record facts it rests on";
  for (const src of sources) {
    const quoted =
      typeof src?.quote === "string" &&
      src.quote.replace(/\uFEFF/g, "").trim() !== "" &&
      typeof src.page === "number";
    const located =
      factSheet &&
      prov?.method === "public_record" &&
      typeof src?.section === "string" &&
      RECORD_LOCATOR.test(src.section);
    if (!quoted && !located)
      return factSheet
        ? 'needs, in each source, a quote and a page, or, for a public-record fact, the row or line of the captured file it was read from (section "row N" or "line N")'
        : "needs a quote and a page in each source (only a fact sheet takes a public-record fact's row instead)";
    if (
      prov?.method === "public_record" &&
      typeof src?.document_id === "string" &&
      badCaptures.has(src.document_id)
    )
      return `cites document ${src.document_id}, whose SHA-256 is all zeros or not 64 lower-case hexadecimal characters, so it cannot be a capture's SHA-256`;
    if (
      typeof src?.document_id !== "string" ||
      !fingerprints.has(src.document_id)
    )
      return `cites document ${String(src?.document_id)}, which has no SHA-256 fingerprint in the package`;
  }
  return undefined;
}

// --- platform calls ------------------------------------------------------------------------------

async function call(body: Json, forwardToken: boolean): Promise<Json> {
  const f = config.fetch ?? globalThis.fetch;
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  const token = appToken();
  if (forwardToken && token) headers.authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await f(endpoint(), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  } catch {
    throw new ExchangeUnavailableError(
      "the FactLot record's exchange did not answer, so nothing was sent; retry in a moment",
    );
  }
  let out: Json;
  try {
    out = (await res.json()) as Json;
  } catch {
    throw new ExchangeUnavailableError(
      "the FactLot record's exchange gave an unreadable answer; check fact_package_status before sending again",
    );
  }
  if (out.ok === true) return out.result as Json;
  const message = String(out.error ?? `the exchange answered ${res.status}`);
  if (res.status >= 500)
    throw new ExchangeUnavailableError(
      `the FactLot record's exchange failed (${message}); check fact_package_status before sending again`,
    );
  throw new ToolInputError([{ path: "", message }]);
}

const link = (id: string, token: string): string =>
  `${siteUrl()}/#/r/${id}/${token}`;

// --- fact_package_send ----------------------------------------------------------------------------

export async function sendFactPackage(
  input: z.output<typeof FactPackageSendInput>,
): Promise<Json> {
  const issues: { path: string; message: string }[] = [];
  if (input.approval_confirmed !== true)
    issues.push({
      path: "approval_confirmed",
      message:
        "refused: nothing is sent without approval_confirmed true, confirming that the person named in approved_by reviewed every item, both figures, the quote and page behind each, the calculation and the recipient, and approved sending",
    });
  if (!input.approved_by.trim())
    issues.push({
      path: "approved_by",
      message: "the full name of the person who approved sending is required",
    });
  if (
    input.from.organisation.trim().toLowerCase() ===
    input.to.organisation.trim().toLowerCase()
  )
    issues.push({
      path: "to.organisation",
      message:
        "the counterparty must be a different organisation from the sender",
    });
  const seen = new Set<string>();
  const estoppel = input.kind === "estoppel";
  const rentRoll = input.kind === "rent_roll";
  const factSheet = input.kind === "fact_sheet";
  if (!estoppel && !rentRoll && !factSheet && input.relying_parties)
    issues.push({
      path: "relying_parties",
      message:
        "relying parties are for kinds estoppel, rent_roll and fact_sheet only",
    });
  if (!rentRoll && input.estoppel_links)
    issues.push({
      path: "estoppel_links",
      message: "estoppel_links are for kind rent_roll only",
    });
  const linked: { id: string; token: string }[] = [];
  (input.estoppel_links ?? []).forEach((l, i) => {
    const m = /#\/r\/([0-9a-f-]{36})\/([0-9a-zA-Z]+)\/?$/.exec(l.trim());
    if (!m)
      issues.push({
        path: `estoppel_links.${i}`,
        message: "not a status link from fact_package_send",
      });
    else linked.push({ id: m[1]!, token: m[2]! });
  });
  input.items.forEach((it, i) => {
    if (seen.has(it.key))
      issues.push({
        path: `items.${i}.key`,
        message: `duplicate item key ${it.key}`,
      });
    seen.add(it.key);
    const rrOnly =
      it.grade !== undefined ||
      it.grade_label !== undefined ||
      it.differences !== undefined ||
      it.estoppel_package_id !== undefined ||
      it.estoppel_statements !== undefined;
    if (rrOnly && !rentRoll)
      issues.push({
        path: `items.${i}`,
        message:
          "grade, grade_label, differences, estoppel_package_id and estoppel_statements are for kind rent_roll only",
      });
    if (rentRoll) {
      if (it.position !== "state_ours")
        issues.push({
          path: `items.${i}.position`,
          message:
            "every rent roll line is state_ours: the sender asserts it and the lender or buyer relies on it",
        });
      if (it.grade === undefined)
        issues.push({
          path: `items.${i}.grade`,
          message: "give the line's grade from rent_roll_certify",
        });
      if (it.fact_ids.length === 0)
        issues.push({
          path: `items.${i}.fact_ids`,
          message: "give the roll and lease facts the line rests on",
        });
      if (
        it.tenant_to_confirm !== undefined ||
        it.needs_tenant_value !== undefined ||
        it.text !== undefined
      )
        issues.push({
          path: `items.${i}`,
          message:
            "text, tenant_to_confirm and needs_tenant_value are for kind estoppel only",
        });
      if (it.grade === "matches_lease_confirmed_by_tenant") {
        if (!it.estoppel_package_id || !(it.estoppel_statements ?? []).length)
          issues.push({
            path: `items.${i}.estoppel_package_id`,
            message:
              "a line graded confirmed by tenant names the estoppel package and the statements the tenant agreed",
          });
        else if (!linked.some((l) => l.id === it.estoppel_package_id))
          issues.push({
            path: `items.${i}.estoppel_package_id`,
            message:
              "give the status link of that estoppel in estoppel_links so the FactLot record can check the tenant's answers",
          });
      } else if (it.estoppel_package_id !== undefined)
        issues.push({
          path: `items.${i}.estoppel_package_id`,
          message: "only a line graded confirmed by tenant names an estoppel",
        });
    } else if (estoppel) {
      if (it.position !== "state_ours")
        issues.push({
          path: `items.${i}.position`,
          message:
            "every estoppel statement is state_ours: the tenant answers each one",
        });
      if (it.tenant_to_confirm === true && it.fact_ids.length > 0)
        issues.push({
          path: `items.${i}.fact_ids`,
          message:
            "a tenant_to_confirm statement has no lease source: leave fact_ids empty",
        });
      if (it.tenant_to_confirm !== true && it.fact_ids.length === 0)
        issues.push({
          path: `items.${i}.fact_ids`,
          message:
            "give the lease facts the statement rests on, or mark it tenant_to_confirm",
        });
    } else {
      if (factSheet && it.position !== "state_ours")
        issues.push({
          path: `items.${i}.position`,
          message:
            "every fact sheet item is state_ours: the sender states it and a relying party records reliance on it (there is no figure to accept from the other side)",
        });
      if (it.fact_ids.length === 0)
        issues.push({
          path: `items.${i}.fact_ids`,
          message: factSheet
            ? "give the facts the item rests on: each carries its source quote, page and document fingerprint"
            : "give at least one fact the item rests on",
        });
      if (
        it.tenant_to_confirm !== undefined ||
        it.needs_tenant_value !== undefined ||
        it.number !== undefined ||
        it.text !== undefined
      )
        issues.push({
          path: `items.${i}`,
          message:
            "number, text, tenant_to_confirm and needs_tenant_value are for kind estoppel only",
        });
      if (
        !factSheet &&
        it.position === "state_ours" &&
        it.their_value === undefined
      )
        issues.push({
          path: `items.${i}.their_value`,
          message:
            "give the counterparty's figure for an item the sender states",
        });
    }
  });
  const ids = new Set(
    Array.isArray(input.package.facts)
      ? (input.package.facts as Json[])
          .map((f) => f?.id)
          .filter((x) => typeof x === "string")
      : [],
  );
  input.items.forEach((it, i) =>
    it.fact_ids.forEach((fid, j) => {
      if (!ids.has(fid))
        issues.push({
          path: `items.${i}.fact_ids.${j}`,
          message: `${fid} is not a fact in the package`,
        });
    }),
  );
  // Every fact an item rests on carries its proof, by the FactLot record's own rule (citationProblem), so the
  // record does not refuse what FactLot let through.
  {
    const byId = new Map(
      (Array.isArray(input.package.facts)
        ? (input.package.facts as Json[])
        : []
      ).map((f) => [f?.id, f]),
    );
    const fingerprints = documentFingerprints(input.package);
    const badCaptures = badCaptureDocuments(input.package);
    input.items.forEach((it, i) =>
      it.fact_ids.forEach((fid, j) => {
        const f = byId.get(fid);
        const problem =
          f && citationProblem(f, fingerprints, factSheet, badCaptures);
        if (problem)
          issues.push({
            path: `items.${i}.fact_ids.${j}`,
            message: `${fid} ${problem}`,
          });
      }),
    );
  }
  if (
    rentRoll &&
    Array.isArray(input.package.facts) &&
    input.package.facts.length > RENT_ROLL_PACKAGE_FACTS
  )
    issues.push({
      path: "package.facts",
      message: `a rent roll package holds at most ${RENT_ROLL_PACKAGE_FACTS} facts (this one has ${input.package.facts.length}): send the roll in parts, by building or floor`,
    });
  if (issues.length) throw new ToolInputError(issues.slice(0, 20));

  // The package must pass the same integrity and fact checks fact_package_verify makes.
  const check = (await verifyFactPackage({ package: input.package })) as Json;
  if (check.valid !== true) {
    const integrity = check.integrity as Json;
    const problems = [
      ...((integrity.problems as string[] | undefined) ?? []).map((m) => ({
        path: "package",
        message: m,
      })),
      ...((check.facts as Json).invalid as Json[]).map((x) => ({
        path: `package.facts.${String(x.fact)}`,
        message:
          "the fact does not pass fact_validate (run fact_package_verify for details)",
      })),
    ];
    throw new ToolInputError(
      problems.length
        ? problems.slice(0, 20)
        : [
            {
              path: "package",
              message: "the package does not pass fact_package_verify",
            },
          ],
    );
  }

  const ref = input.subject.record_id ?? input.subject.urn;
  // A package can be real only when this service holds the FactLot record's application token and the
  // host has said which FactLot account is calling. Otherwise it is sent without the token, which
  // the Record can only take as a test.
  const caller = callerStore.getStore();
  const accountId = caller?.accountId;
  // Only the host's mark on the key counts; nothing in the request can set it.
  const actingFor = cleanActingFor(caller?.actingFor);
  const forward = Boolean(appToken() && accountId);
  const sent = await call(
    {
      action: "send",
      package: input.package,
      kind: input.kind,
      title: input.title,
      subject: { label: input.subject.label, ...(ref ? { ref } : {}) },
      from: input.from,
      to: input.to,
      items: input.items,
      ...(input.calculation ? { calculation: input.calculation } : {}),
      ...((estoppel || rentRoll || factSheet) && input.relying_parties
        ? { relying_parties: input.relying_parties }
        : {}),
      ...(rentRoll && linked.length ? { linked_estoppels: linked } : {}),
      approved_by: input.approved_by,
      approval_confirmed: true,
      ...(input.attestation ? { attestation: input.attestation } : {}),
      ...(forward ? { sender_account: accountId } : {}),
      // The record keeps a mark only from a caller holding its application token, so it is sent only then.
      ...(forward && actingFor ? { acting_for: actingFor } : {}),
    },
    forward,
  );
  const id = String(sent.id);
  // Who the key acts for: the record stores it with a real package and returns it; the host also keeps it beside
  // the package, so fact_package_status can show it.
  const markByRecord = cleanActingFor(sent.acting_for);
  const markForwarded = forward && !!actingFor;
  const actingByRecord =
    markForwarded &&
    !!actingFor &&
    !!markByRecord &&
    markByRecord.organisation === actingFor.organisation &&
    markByRecord.role === actingFor.role;
  let actingRecorded = false;
  if (actingFor && caller?.actingForStore) {
    try {
      await caller.actingForStore.put(id, actingFor);
      actingRecorded = true;
    } catch {
      actingRecorded = false;
    }
  }
  // Why the record did not store the mark: it was not sent to it, or it was sent and not returned.
  const notStoredByRecord = markForwarded
    ? "The mark was sent with the package, but the FactLot record did not return it, so it did not store it,"
    : "The mark was not sent to the FactLot record (it takes the mark only from a call made with a full account key through the record's application token),";
  const reliances = (sent.reliances_recorded as Json[]) ?? [];
  const sandbox = sent.sandbox === true;
  const reason = !appToken()
    ? "this FactLot is not connected to the hosted FactLot record as an accredited service (a local or self-hosted install, or a service without the FactLot record's application token)"
    : !accountId
      ? (caller?.testReason ??
        "no full FactLot account key came with the call, and a full FactLot account key (a paid fl_live_ key or an email-verified fl_free_ key) is needed to send for real")
      : String(sent.test_mode_reason ?? "the FactLot record took it as a test");
  const message = sandbox
    ? `TEST MODE: this package was sent in test mode. It does not count in the FactLot record's measure and records no real reliance, because ${reason}. The counterparty can still open the link and ${rentRoll || factSheet ? "read it" : "answer"}.`
    : factSheet
      ? `SENT FOR REAL: the fact sheet was sent to ${input.to.organisation}. Nothing is recorded as relied on yet: a reliance is recorded for each item when a relying party, a different firm from the sender, records its own on its link. There is no answer step. FactLot checked only that each fact an item rests on gives, in each source, a quote and page (or, for a public-record fact, its row or line in the captured file) and a document whose SHA-256 fingerprint is in the package; it did not read the documents. The sender's statement of the items, not FactLot, is what a relying party relies on.`
      : rentRoll
        ? `SENT FOR REAL: the certified rent roll was sent to ${input.to.organisation}. Nothing is recorded as relied on yet: a reliance is recorded for each line graded as matching when a lender or buyer, a different firm from the sender, records its own. A line that differs from its lease, has no lease or could not be checked is never recorded as relied on. The sender's certification, not FactLot, is what the lender or buyer relies on.`
        : estoppel
          ? `SENT FOR REAL: the estoppel statements were sent to ${input.to.organisation}. Nothing is recorded as relied on yet: a reliance is recorded for each statement the tenant confirms when a lender or buyer, a different firm from the sender and the tenant, records its own. A disputed statement is never recorded as relied on.`
          : reliances.length
            ? `SENT FOR REAL: the FactLot record recorded ${reliances.length} reliance${reliances.length === 1 ? "" : "s"} now, and each item ${input.to.organisation} agrees to will be recorded as relied on by them. Each is tied to the sender's FactLot account.`
            : `SENT FOR REAL: nothing is recorded as relied on yet (${String(sent.reliance_note ?? "the FactLot record records nothing at sending")}). Each item the sender states that ${input.to.organisation} agrees to is recorded as relied on by them when they answer; an item the sender accepts (accept_theirs) needs no answer and is not recorded as a reliance. Each is tied to the sender's FactLot account.`;
  const att = isJson(sent.attestation) ? sent.attestation : undefined;
  const attNote = att
    ? att.status === "attested"
      ? ` ATTESTED: ${String(att.line)}`
      : ` NOT ATTESTED: ${String(att.line)}`
    : "";
  // Per-item proof labels, where the record's answer carries them: passed through, never softened.
  const sentChecks = proofFromRecordChecks(sent.record_checks);
  const itemsProof = (Array.isArray(sent.items) ? (sent.items as Json[]) : [])
    .filter(isJson)
    .flatMap((it) => {
      const p = proofWithChecks(it, sentChecks);
      return p ? [{ key: it.key ?? null, ...p }] : [];
    });
  for (const [key, p] of sentChecks)
    if (!itemsProof.some((x) => x.key === key)) itemsProof.push({ key, ...p });
  const sentNote = proofNote(
    itemsProof.filter((x) => x.proof_status !== "proven_by_record").length,
  );
  const relierTokens = Array.isArray(sent.relier_tokens)
    ? (sent.relier_tokens as Json[])
    : [];
  return {
    package_id: id,
    digest: sent.digest,
    package_root: sent.package_root,
    status: sent.status,
    recorded_as: sandbox ? "sandbox" : "real",
    test_mode: sandbox,
    message: `${message}${attNote}${sentNote ? ` ${sentNote}` : ""}`,
    ...(itemsProof.length ? { items_proof: itemsProof } : {}),
    ...(att ? { attestation: att } : {}),
    ...(isJson(sent.package_signature)
      ? { package_signature: sent.package_signature }
      : {}),
    ...(actingFor
      ? {
          acting_for: {
            ...actingFor,
            recorded: actingByRecord || actingRecorded,
            recorded_by_record: actingByRecord,
            note: actingByRecord
              ? `The FactLot record stored with this package that it was sent by an agent acting for ${actingFor.organisation} (${actingFor.role}), as marked on the key. fact_package_status shows it.`
              : actingRecorded
                ? `The key is marked as acting for ${actingFor.organisation} (${actingFor.role}). ${notStoredByRecord} so only this FactLot service's own note shows it in fact_package_status.`
                : `The key is marked as acting for ${actingFor.organisation} (${actingFor.role}). ${notStoredByRecord} and this service did not store it either, so fact_package_status will not show it.`,
          },
        }
      : {}),
    link_for_counterparty: link(id, String(sent.counterparty_token)),
    status_link_for_sender: link(id, String(sent.owner_token)),
    ...(estoppel || rentRoll || factSheet
      ? {
          links_for_relying_parties: relierTokens.map((r) => ({
            label: r.label ?? null,
            link: link(id, String(r.token)),
          })),
        }
      : {}),
    recorded: {
      reliances_recorded: reliances.length,
      items_accepted: reliances.map((r) => r.item),
      items_awaiting_answer: input.items
        .filter((x) => !rentRoll && !factSheet && x.position === "state_ours")
        .map((x) => x.key),
      counts_in_the_measure: !sandbox,
    },
    note: factSheet
      ? `Send link_for_counterparty to ${input.to.organisation} (the first relying party); it needs no account and shows each item with its source quote and page and the document fingerprints, and lets that party record reliance on each item. Give any other relying party its own link from links_for_relying_parties. Nobody answers a fact sheet. Keep status_link_for_sender private: fact_package_status shows who has relied on which item.`
      : rentRoll
        ? `Send link_for_counterparty to ${input.to.organisation} (the lender or buyer); it needs no account and shows each line with its grade, its quotes and pages, and the document fingerprints, and lets that party record reliance on the lines graded as matching. Give any other lender or buyer its own link from links_for_relying_parties. Keep status_link_for_sender private: it reads who has relied (fact_package_status).`
        : estoppel
          ? `Send link_for_counterparty to ${input.to.organisation} (the tenant); it needs no account. Give each lender or buyer its own link from links_for_relying_parties only after the tenant has answered: it shows the statements, the tenant's answers and the document fingerprints, and lets that party record reliance. The tenant gives the signer's full name and title and signs electronically on the same page before the answers are accepted. Keep status_link_for_sender private: it reads the answers, the signer, who opened each lender or buyer link and who relied (fact_package_status).`
          : `Send link_for_counterparty to ${input.to.organisation}; it needs no account. Keep status_link_for_sender private: it reads the answers (fact_package_status).`,
  };
}

// --- proof label (a public-record fact checked against the record, or not) ------------------------

export type ProofStatus =
  "proven_by_record" | "not_checked_against_record" | "unknown";
export type ProofLabel = {
  proof_status: ProofStatus;
  proof_label: string;
  proof_note?: string;
};

const PROOF_LABELS: Record<ProofStatus, string> = {
  proven_by_record: "Proven by the record",
  not_checked_against_record: "Not checked against the record",
  unknown:
    "The record did not say whether this item was checked against it; read it as not checked against the record",
};

/**
 * The record's own field for an item's proof label is record_check ("proven_by_record" or
 * "not_checked_against_record"), with record_check_label and record_check_note beside it; the key is absent when
 * the item cites no public-record fact. The older names proof_status, proof and checked_against_record stay as
 * defensive fallbacks. All are read on the item, else on its facts. A value may be a string, a boolean
 * (checked_against_record) or an object with status/state/value/result/checked/proven and a label.
 */
const PROOF_FIELDS = [
  "record_check",
  "proof_status",
  "proof",
  "checked_against_record",
];
const NOT_WORDS =
  /\b(not|no|never|without|unchecked|unproven|unverified|false|missing|absent|none|failed)\b/;
const PROVEN_WORDS =
  /\b(proven|proved|checked|verified|confirmed)\b|^(held|ok|yes|true)$/;

function classifyProof(
  v: unknown,
  depth = 0,
): "proven" | "not" | "unknown" | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === "boolean") return v ? "proven" : "not";
  if (typeof v === "string") {
    const t = v
      .trim()
      .toLowerCase()
      .replace(/[_\-\s]+/g, " ");
    if (t === "") return undefined;
    if (NOT_WORDS.test(t)) return "not";
    return PROVEN_WORDS.test(t) ? "proven" : "unknown";
  }
  if (isJson(v) && depth < 1) {
    for (const k of [
      "status",
      "state",
      "value",
      "result",
      "checked",
      "proven",
    ]) {
      const c = classifyProof(v[k], depth + 1);
      if (c !== undefined) return c;
    }
    return "unknown";
  }
  return "unknown";
}

function proofText(v: unknown, own?: unknown): string | undefined {
  // A bare code (not_checked) is not a label; only words with spaces, or an object's label, are the record's own.
  // record_check_label (own) is the record's label for record_check.
  const t =
    typeof own === "string" && own.trim() !== ""
      ? own
      : typeof v === "string" && /\s/.test(v.trim())
        ? v
        : isJson(v)
          ? (v.label ?? v.text ?? v.description)
          : undefined;
  return typeof t === "string" && t.trim() !== ""
    ? t.trim().slice(0, 200)
    : undefined;
}

/**
 * An item's proof label, normalised to proof_status (proven_by_record, not_checked_against_record or unknown) and
 * proof_label (the record's own words where it gave a string, else ours), or undefined when the record sent none.
 * Where several names disagree, or one fact of the item is not checked, the item is not checked: a doubt is never
 * read as proof. Shared vectors with the Python mirror: spec/vectors/proof_status.json.
 */
export function proofOf(item: Json): ProofLabel | undefined {
  const rank = { proven: 0, unknown: 1, not: 2 } as const;
  const found: {
    c: "proven" | "not" | "unknown";
    label?: string;
    note?: string;
  }[] = [];
  const read = (o: Json) => {
    for (const k of PROOF_FIELDS) {
      const c = classifyProof(o[k]);
      if (c === undefined) continue;
      const rec = k === "record_check";
      const note = rec ? o.record_check_note : undefined;
      found.push({
        c,
        label: proofText(o[k], rec ? o.record_check_label : undefined),
        note:
          typeof note === "string" && note.trim() !== ""
            ? note.trim().slice(0, 300)
            : undefined,
      });
    }
  };
  read(item);
  if (!found.length && Array.isArray(item.facts))
    for (const f of item.facts as Json[]) if (isJson(f)) read(f);
  if (!found.length) return undefined;
  const worst = found.reduce((a, b) => (rank[b.c] > rank[a.c] ? b : a));
  const status: ProofStatus =
    worst.c === "proven"
      ? "proven_by_record"
      : worst.c === "not"
        ? "not_checked_against_record"
        : "unknown";
  // The record's own words are used only where they agree with the status: a not-checked or unknown item never
  // carries wording that reads as checked, and a proven one never wording that reads as not checked.
  const own = worst.label;
  const agrees =
    own !== undefined &&
    (status === "proven_by_record"
      ? !NOT_WORDS.test(own.toLowerCase())
      : status === "not_checked_against_record"
        ? /not checked|unchecked/.test(own.toLowerCase())
        : false);
  const note = worst.note;
  const noteAgrees =
    note !== undefined &&
    status !== "unknown" &&
    (status === "proven_by_record") === !NOT_WORDS.test(note.toLowerCase());
  return {
    proof_status: status,
    proof_label: agrees ? own : PROOF_LABELS[status],
    ...(noteAgrees ? { proof_note: note } : {}),
  };
}

/**
 * The per-item verdict in the record's `record_checks` ({proven_by_record: [keys], not_checked_against_record: [keys]},
 * on send, get and status), as one label per item key. A key listed as not checked wins over one listed as proven.
 */
export function proofFromRecordChecks(rc: unknown): Map<string, ProofLabel> {
  const out = new Map<string, ProofLabel>();
  if (!isJson(rc)) return out;
  const put = (list: unknown, status: ProofStatus) => {
    if (Array.isArray(list))
      for (const k of list)
        if (
          typeof k === "string" &&
          !(out.get(k)?.proof_status === "not_checked_against_record")
        )
          out.set(k, {
            proof_status: status,
            proof_label: PROOF_LABELS[status],
          });
  };
  put(rc.proven_by_record, "proven_by_record");
  put(rc.not_checked_against_record, "not_checked_against_record");
  return out;
}

/** An item's label from its own fields, made no better than the record's `record_checks` list says. */
export function proofWithChecks(
  item: Json,
  checks: Map<string, ProofLabel>,
): ProofLabel | undefined {
  const own = proofOf(item);
  const listed = checks.get(String(item.key));
  if (!listed) return own;
  if (!own) return listed;
  return listed.proof_status === "not_checked_against_record" &&
    own.proof_status !== "not_checked_against_record"
    ? listed
    : own;
}

/** What a caller is told about items that are not proven by the record (never that they are checked). */
function proofNote(notChecked: number): string | undefined {
  return notChecked > 0
    ? `${notChecked} item${notChecked === 1 ? "" : "s"} cite${notChecked === 1 ? "s" : ""} a public-record fact that was not checked against the record (proof_status not_checked_against_record, or unknown where the record did not say). Say so when you pass them on: they are carried with that label, and are not proven by the record.`
    : undefined;
}

// --- reliance on a fact sheet, on behalf of a relying party -----------------------------------------

/**
 * The keys of the items a relying party would rely on that are not checked against the record, read from the
 * page's own answer (get or status): per-item record_check (or the older names) and the record's record_checks.
 * `wanted` limits it to those item keys; none means every item.
 */
export function notCheckedItemKeys(
  view: Json,
  wanted?: readonly string[] | null,
): string[] {
  const checks = proofFromRecordChecks(view.record_checks);
  const keys: string[] = [];
  for (const it of Array.isArray(view.items) ? (view.items as Json[]) : []) {
    if (!isJson(it)) continue;
    if (wanted && !wanted.includes(String(it.key))) continue;
    if (
      proofWithChecks(it, checks)?.proof_status === "not_checked_against_record"
    )
      keys.push(String(it.key));
  }
  return keys;
}

/**
 * The request body for a reliance on a fact sheet, made from what the relying party has read. The acknowledgement
 * is the relying party's own decision and is never added silently: acknowledged_not_checked: true goes out only
 * when `acknowledged` is explicitly true AND some item to be relied on is not checked against the record. When
 * items are not checked and it was not given, this throws an input error naming the items and what to do.
 */
export function relyRequestBody(
  view: Json,
  body: Json,
  acknowledged?: boolean,
): Json {
  const wanted = Array.isArray(body.items)
    ? (body.items as unknown[]).map(String)
    : null;
  const notChecked = notCheckedItemKeys(view, wanted);
  const { acknowledged_not_checked: _drop, ...rest } = body;
  void _drop;
  if (!notChecked.length) return rest;
  if (acknowledged !== true)
    throw new ToolInputError([
      {
        path: "acknowledged_not_checked",
        message: `${notChecked.length === 1 ? "item" : "items"} ${notChecked.join(", ")} ${notChecked.length === 1 ? "is" : "are"} not checked against the record: the record does not hold the capture and row ${notChecked.length === 1 ? "it cites" : "they cite"}. Read ${notChecked.length === 1 ? "it" : "them"} and decide: pass acknowledged_not_checked: true to rely on ${notChecked.length === 1 ? "it" : "them"} anyway (the reliance is recorded but never counted), or leave ${notChecked.length === 1 ? "it" : "them"} out of items. Nothing was recorded.`,
      },
    ]);
  return { ...rest, acknowledged_not_checked: true };
}

/**
 * Record a relying party's reliance on a fact sheet's items through the exchange (the package's page request):
 * first read the package (get) to see which items are not checked against the record, then rely, sending the
 * acknowledgement only as relyRequestBody allows. `link` is the relying party's own package link.
 */
export async function relyOnFactSheet(input: {
  link: string;
  name: string;
  firm: string;
  role: string;
  items?: string[];
  acknowledged_not_checked?: boolean;
}): Promise<Json> {
  const m = /#\/r\/([0-9a-f-]{36})\/([0-9a-zA-Z]+)\/?$/.exec(input.link.trim());
  if (!m)
    throw new ToolInputError([
      { path: "link", message: "not a package link from fact_package_send" },
    ]);
  const [, id, token] = m;
  const view = await call({ action: "get", id, token }, false);
  const body = relyRequestBody(
    view,
    {
      action: "rely",
      id,
      token,
      name: input.name,
      firm: input.firm,
      role: input.role,
      ...(input.items ? { items: input.items } : {}),
    },
    input.acknowledged_not_checked,
  );
  return await call(body, false);
}

// --- fact_package_status --------------------------------------------------------------------------

function idAndToken(input: z.output<typeof FactPackageStatusInput>): {
  id: string;
  token: string;
} {
  if (input.status_link) {
    const m = /#\/r\/([0-9a-f-]{36})\/([0-9a-zA-Z]+)\/?$/.exec(
      input.status_link.trim(),
    );
    if (!m)
      throw new ToolInputError([
        {
          path: "status_link",
          message: "not a status link from fact_package_send",
        },
      ]);
    return { id: m[1]!, token: m[2]! };
  }
  if (input.package_id && input.token)
    return { id: input.package_id, token: input.token };
  throw new ToolInputError([
    { path: "", message: "give status_link, or package_id with token" },
  ]);
}

// --- fact_package_respond -------------------------------------------------------------------------

function respondIdAndToken(input: z.output<typeof FactPackageRespondInput>): {
  id: string;
  token: string;
} {
  if (input.link) {
    const m = /#\/r\/([0-9a-f-]{36})\/([0-9a-zA-Z]+)\/?$/.exec(
      input.link.trim(),
    );
    if (!m)
      throw new ToolInputError([
        {
          path: "link",
          message:
            "not a link from fact_package_send: give the link you were sent (it ends #/r/<package id>/<token>), or package_id with token",
        },
      ]);
    return { id: m[1]!, token: m[2]! };
  }
  if (input.package_id && input.token)
    return { id: input.package_id, token: input.token };
  throw new ToolInputError([
    {
      path: "link",
      message: "give link (the link you were sent), or package_id with token",
    },
  ]);
}

/**
 * The receiving party answers a package it was sent, item by item. The caller decides every item;
 * nothing is filled in. The package is read first (with the counterparty link, not counted as an
 * open) so that missing or unknown decisions are refused before anything is sent. An estoppel (the
 * tenant signs it on the package's page), a rent roll and a fact sheet (no answer step) are refused
 * with where to go instead. A real package is answered only by a caller whose FactLot key may send
 * real packages (the rule fact_package_send uses); a test package is answered in test mode.
 */
export async function respondFactPackage(
  input: z.output<typeof FactPackageRespondInput>,
): Promise<Json> {
  const issues: { path: string; message: string }[] = [];
  if (input.approval_confirmed !== true)
    issues.push({
      path: "approval_confirmed",
      message:
        "refused: nothing is answered without approval_confirmed true, confirming that the person named in responded_by_name reviewed every item, the sender's figure, the quote and page behind each, and each decision",
    });
  if (input.email !== undefined && input.code !== undefined)
    issues.push({
      path: "code",
      message:
        "give email to be sent a code, or code to enter it, not both on one call",
    });
  const { id, token } = respondIdAndToken(input);
  const seen = new Set<string>();
  input.decisions.forEach((d, i) => {
    if (seen.has(d.key))
      issues.push({
        path: `decisions.${i}.key`,
        message: `two decisions for item ${d.key}: give one`,
      });
    seen.add(d.key);
    if (d.decision === "agree") {
      if (d.own_value !== undefined)
        issues.push({
          path: `decisions.${i}.own_value`,
          message:
            "a figure that differs from the sender's is a dispute: set decision to dispute, or remove own_value",
        });
    } else {
      if (d.own_value === undefined)
        issues.push({
          path: `decisions.${i}.own_value`,
          message: `give your own figure for item ${d.key} (the figure you say is right), or set decision to agree`,
        });
      if (!d.note || !d.note.trim())
        issues.push({
          path: `decisions.${i}.note`,
          message: `say what is wrong with item ${d.key} in a sentence`,
        });
      else if (
        d.own_value !== undefined &&
        disputeNote(d.note, d.own_value).length > 600
      )
        issues.push({
          path: `decisions.${i}.note`,
          message:
            "the note and your figure together are over 600 characters: shorten the note",
        });
    }
  });
  if (issues.length) throw new ToolInputError(issues.slice(0, 20));

  // Read the package as the receiving party sees it. Not counted as an open.
  const pkg = await call({ action: "get", id, token, count: false }, false);
  const kind = String(pkg.kind ?? "");
  if (pkg.role !== "counterparty")
    throw new ToolInputError([
      {
        path: "link",
        message:
          "this link cannot answer the package: only the link sent to the receiving party (link_for_counterparty) can",
      },
    ]);
  if (kind === "estoppel")
    throw new ToolInputError([
      {
        path: "link",
        message:
          "an estoppel is answered and signed by the tenant's signer (full name, title and electronic signature) on the package's web page: open the link in a browser; this tool does not sign for anyone",
      },
    ]);
  if (kind === "rent_roll" || kind === "fact_sheet")
    throw new ToolInputError([
      {
        path: "link",
        message: `a ${kind === "rent_roll" ? "rent roll" : "fact sheet"} has no answer step: the sender states it and a relying party records reliance on each item on the package's web page`,
      },
    ]);
  if (pkg.status !== "sent")
    throw new ToolInputError([
      {
        path: "link",
        message: `this package was already ${String(pkg.status)}: it cannot be answered again; read it with fact_package_status (the sender's link)`,
      },
    ]);
  const items = Array.isArray(pkg.items) ? (pkg.items as Json[]) : [];
  const stated = items.filter((x) => x.position === "state_ours");
  const byKey = new Map(input.decisions.map((d) => [d.key, d]));
  const known = new Set(stated.map((x) => String(x.key)));
  input.decisions.forEach((d, i) => {
    if (!known.has(d.key))
      issues.push({
        path: `decisions.${i}.key`,
        message: `${d.key} is not an item that needs your answer; the items are: ${[...known].join(", ")}`,
      });
  });
  for (const it of stated)
    if (!byKey.has(String(it.key)))
      issues.push({
        path: "decisions",
        message: `no decision for item ${String(it.key)} ("${String(it.label)}"): add { key: "${String(it.key)}", decision: "agree" } or a dispute with your own figure and a note`,
      });
  if (issues.length) throw new ToolInputError(issues.slice(0, 20));

  // A real package is answered only as a caller that may send real packages. A test package is
  // answered in test mode, which records no real reliance.
  const sandbox = pkg.sandbox === true;
  const caller = callerStore.getStore();
  if (!sandbox && !(appToken() && caller?.accountId))
    throw new ToolInputError([
      {
        path: "link",
        message:
          "this package was sent for real, and answering it records a reliance between the two firms, which needs a full FactLot account key (a paid fl_live_ key or an email-verified fl_free_ key) on a connection to the hosted FactLot service; none came with this call. Open the link in a browser to answer there",
      },
    ]);

  // The record may ask the answering party to confirm an email address first (real packages).
  if (input.email !== undefined) {
    await call(
      { action: "request_code", id, token, email: input.email },
      false,
    );
    return {
      package_id: id,
      answered: false,
      code_requested: true,
      test_mode: sandbox,
      message:
        "A one-time code was requested for the address you gave (valid 15 minutes). Nothing was answered.",
      next: "Call fact_package_respond again with the same decisions and code set to the code that arrives at that address.",
    };
  }
  if (input.code !== undefined)
    await call({ action: "verify_code", id, token, code: input.code }, false);

  let done: Json;
  try {
    done = await call(
      {
        action: "respond",
        id,
        token,
        responded_by_name: input.responded_by_name,
        responded_by_org: input.responded_by_org,
        decisions: input.decisions.map((d) => ({
          key: d.key,
          decision: d.decision,
          // The record keeps own_value for an estoppel only (signed on its page, never here), so the figure goes in
          // the note and own_value is not sent.
          ...(d.decision === "dispute"
            ? { note: disputeNote(d.note!, d.own_value!) }
            : d.note
              ? { note: d.note }
              : {}),
        })),
      },
      false,
    );
  } catch (e) {
    if (
      e instanceof ToolInputError &&
      /confirm your email address/i.test(JSON.stringify(e.issues))
    )
      throw new ToolInputError([
        {
          path: "email",
          message:
            "the record asks the answering party to confirm an email address first: give email (an address you control) to be sent a one-time code, then call again with the same decisions and code",
        },
      ]);
    throw e;
  }
  const reliances = Array.isArray(done.reliances_recorded)
    ? (done.reliances_recorded as Json[])
    : [];
  const note = (done.reliance_note as string | undefined) ?? undefined;
  return {
    package_id: id,
    answered: true,
    status: done.status,
    agreed: done.agreed,
    disputed: done.disputes,
    recorded_as: sandbox ? "sandbox" : "real",
    test_mode: sandbox,
    items: input.decisions.map((d) => ({
      key: d.key,
      decision: d.decision === "agree" ? "agreed" : "disputed",
      ...(d.own_value !== undefined ? { own_value: d.own_value } : {}),
    })),
    reliances_recorded: reliances.length,
    message: sandbox
      ? "TEST MODE: the package was sent in test mode, so this answer records no real reliance and does not count in the FactLot record's measure. The sender can read it with fact_package_status."
      : `ANSWERED FOR REAL: ${String(done.agreed)} item${done.agreed === 1 ? "" : "s"} agreed and ${String(done.disputes)} disputed. A reliance is recorded for each agreed item (${reliances.length} now). A disputed item is never recorded as relied on.${note ? ` ${note}` : ""}`,
    note: "The sender reads the answer with fact_package_status. The answer cannot be changed after it is sent.",
  };
}

/** The dispute's note as sent: the record keeps only the note for this kind, so the figure goes in it too. */
function disputeNote(note: string, own: string | number): string {
  return `${note.trim()} Our figure: ${String(own)}.`;
}

export async function factPackageStatus(
  input: z.output<typeof FactPackageStatusInput>,
): Promise<Json> {
  const { id, token } = idAndToken(input);
  const s = await call({ action: "status", id, token }, false);
  const statusChecks = proofFromRecordChecks(s.record_checks);
  // Who the sending key acted for: from the Record if it returns it, else from the host's own note.
  let actingFor = cleanActingFor(s.acting_for);
  if (!actingFor) {
    try {
      actingFor = cleanActingFor(
        await callerStore.getStore()?.actingForStore?.get(String(s.id ?? id)),
      );
    } catch {
      actingFor = undefined;
    }
  }
  const factSheet = s.kind === "fact_sheet";
  const items = (s.items as Json[]).map((it) => ({
    key: it.key,
    label: it.label,
    position: it.position,
    value: it.value,
    their_value: it.their_value ?? null,
    ...(it.number !== undefined ? { number: it.number } : {}),
    ...(it.text !== undefined ? { text: it.text } : {}),
    ...(it.tenant_to_confirm === true ? { tenant_to_confirm: true } : {}),
    ...(it.grade !== undefined
      ? {
          grade: it.grade,
          grade_label: it.grade_label ?? null,
          ...(it.differences ? { differences: it.differences } : {}),
        }
      : {}),
    answer: it.response
      ? {
          decision:
            (it.response as Json).decision === "confirm"
              ? "agreed"
              : "disputed",
          note: (it.response as Json).note ?? null,
          tenants_own_version: (it.response as Json).own_value ?? null,
          by: (it.response as Json).responded_by_name,
          at: (it.response as Json).responded_at,
        }
      : it.position === "accept_theirs"
        ? { decision: "accepted_by_sender" }
        : it.grade !== undefined || factSheet
          ? { decision: "asserted_by_sender" }
          : null,
    ...(factSheet ? { relied_by: reliedBy(s, String(it.key)) } : {}),
    ...(proofWithChecks(it, statusChecks) ?? {}),
  }));
  const notChecked = items.filter(
    (x) =>
      (x as Json).proof_status !== undefined &&
      (x as Json).proof_status !== "proven_by_record",
  ).length;
  return {
    package_id: s.id,
    ...(factSheet ? { kind: "fact_sheet" } : {}),
    ...(actingFor ? { acting_for: actingFor } : {}),
    title: s.title,
    status: s.status,
    sandbox: s.sandbox,
    test_mode: s.sandbox,
    to: (s.to as Json).organisation,
    package_root: s.package_root,
    integrity: s.integrity,
    items,
    awaiting_answer: items.filter(
      (x) => x.position === "state_ours" && x.answer === null,
    ).length,
    ...(notChecked > 0
      ? {
          items_not_checked_against_record: notChecked,
          proof_note: proofNote(notChecked),
        }
      : {}),
    ...(factSheet
      ? {
          items_relied_on: items.filter(
            (x) => ((x as Json).relied_by as unknown[]).length > 0,
          ).length,
          items_not_yet_relied_on: items.filter(
            (x) => ((x as Json).relied_by as unknown[]).length === 0,
          ).length,
        }
      : {}),
    agreed: items.filter(
      (x) => (x.answer as Json | null)?.decision === "agreed",
    ).length,
    disputed: items.filter(
      (x) => (x.answer as Json | null)?.decision === "disputed",
    ).length,
    reliances: s.reliances,
    ...(isJson(s.attestation) ? { attestation: s.attestation } : {}),
    ...(isJson(s.package_signature)
      ? { package_signature: s.package_signature }
      : {}),
    ...(Array.isArray(s.reliers) ? { reliers: s.reliers } : {}),
    ...(isJson(s.signature) ? { signature: signatureOut(s.signature) } : {}),
    ...(Array.isArray(s.links)
      ? {
          links: (s.links as Json[]).map((l) => ({
            link: l.link,
            label: l.label ?? null,
            first_opened_at: l.first_opened_at ?? null,
            last_opened_at: l.last_opened_at ?? null,
            open_count: l.open_count ?? 0,
            reliance: l.reliance ?? [],
          })),
        }
      : {}),
    responded_at: s.responded_at,
  };
}

/**
 * Fact sheet: who has relied on one item. From the reliances the Record lists (the firm and when;
 * an item's reliance key is its key, then @ and a short code for the firm) and, where the sender's
 * view lists each link's reliance, the name and role the relying party gave.
 */
function reliedBy(s: Json, key: string): Json[] {
  const rows = Array.isArray(s.reliances) ? (s.reliances as Json[]) : [];
  const linked = (Array.isArray(s.links) ? (s.links as Json[]) : []).flatMap(
    (l) => (Array.isArray(l.reliance) ? (l.reliance as Json[]) : []),
  );
  return rows
    .filter((r) => String(r.item_key ?? "").split("@")[0] === key)
    .map((r) => {
      const who = linked.find(
        (x) =>
          x.firm === r.relied_by &&
          Array.isArray(x.statements) &&
          (x.statements as unknown[]).includes(key),
      );
      return {
        firm: r.relied_by ?? null,
        name: who?.name ?? null,
        role: who?.role ?? null,
        at: r.recorded_at ?? who?.at ?? null,
      };
    });
}

const isJson = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The tenant's signature as the FactLot record holds it: the signer's name and title, the time (UTC), the
 * consent wording's version and text, and the SHA-256 over the canonical answered statements, with whether
 * the signed content is unchanged. A package answered before signing existed says so.
 */
function signatureOut(g: Json): Json {
  if (g.signed !== true)
    return {
      signed: false,
      answered_without_signature: g.answered_without_signature === true,
      signature_required: g.signature_required === true,
    };
  return {
    signed: true,
    signer_name: g.signer_name,
    signer_title: g.signer_title,
    signer_organisation: g.signer_organisation ?? null,
    signed_at: g.signed_at,
    signed_line: g.signed_line,
    consent_version: g.consent_version,
    consent_text: g.consent_text,
    content_sha256: g.content_sha256,
    content_check: g.content_check,
  };
}
