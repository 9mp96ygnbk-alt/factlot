/**
 * The record-backed registry source (plan phase 1, "one store"): the registry tools for the counties configuration
 * names, answered from the record's api.* functions through its bridge (the record's edge function `registry`,
 * supabase/functions/registry in the record repository), in the same answer shapes the pack gives. Every other
 * county is answered from the pack as before. docs/ONE-STORE-MAPPING.md maps each answer field and lists the gaps.
 *
 * Configuration (Worker vars and secrets):
 *   RECORD_COUNTIES      5-digit county FIPS codes served from the record, comma-separated ("48995,48201"). Unset or
 *                        empty: no county is, and the Worker answers from the pack alone (today's behaviour).
 *   RECORD_BRIDGE_URL    the bridge's HTTPS address.
 *   RECORD_BRIDGE_TOKEN  the application token (cre_...), a secret.
 *
 * Rights: the record serves only sources whose use_serve_ai decision is "allowed". This side checks it again and only
 * narrows: an answer part whose source is not in the answer's cleared rights is dropped, a source whose publisher
 * terms prohibit AI use is dropped, and each fact and each candidate source carries its source's rights in the
 * machine-readable form the pack's answers use (ai_use, redistribution, license, attribution).
 *
 * The Texas candidate tool applies FactLot's own default rule (packages/tools/src/registry.ts: equityRule,
 * selectEquityCandidates, equityFunnel, equityReturned, assembleTxEquity) to rows the record supplies
 * (api.registry_equity_subject, api.registry_equity_pool); the record's stand-in rule (api.registry_candidates) is
 * never used.
 */
import { FactLotIdError, parcelId, parse } from "@factlot/id";

import { countyName } from "../../../packages/tools/src/county_names.ts";
import { labelValueHistory } from "../../../packages/tools/src/fields.ts";
import {
  addressCard,
  addressQueryWithPlace,
  areaWarnings,
  assembleTxEquity,
  coverageReport,
  equityFunnel,
  equityReturned,
  equityRule,
  equityShape,
  equityYearUsed,
  hostedWithheldCounties,
  improvementWarnings,
  mergeCoverage,
  selectEquityCandidates,
  stateCode,
  stateFipsOf,
  type AddressWhere,
  type CountyCoverage,
  type EquityCandidate,
  type RegistryCoverage,
  type TxEquityParams,
} from "../../../packages/tools/src/registry.ts";

type Row = Record<string, unknown>;

// --- the bridge ---------------------------------------------------------------------------------------------------

/** One call to the record's bridge: an operation of supabase/functions/registry/handler.ts and its arguments. */
export interface RecordBridge {
  call(op: string, args: Row): Promise<unknown>;
}

/** An input the bridge refused, naming the field (an input error: never metered). */
export class BridgeInputError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}

/** The bridge could not answer (network, token, server error): no answer for any record-served county. */
export class BridgeUnavailable extends Error {}

/** The bridge over HTTPS with an application token. `fetcher` is the global fetch unless a test passes its own. */
export function httpBridge(
  url: string,
  token: string,
  fetcher: (req: Request) => Promise<Response> = (req) => fetch(req),
): RecordBridge {
  return {
    async call(op, args) {
      let res: Response;
      try {
        res = await fetcher(
          new Request(url, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ op, args }),
          }),
        );
      } catch {
        throw new BridgeUnavailable("the record bridge could not be reached");
      }
      let body: Row;
      try {
        body = (await res.json()) as Row;
      } catch {
        throw new BridgeUnavailable(
          `the record bridge answered HTTP ${res.status} without JSON`,
        );
      }
      if (res.ok && body.ok === true) return body.result;
      const err = (body.error ?? {}) as Row;
      if (res.status === 400 && err.error === "InputError")
        throw new BridgeInputError(
          String(err.field ?? ""),
          String(err.message),
        );
      // A refused token, a server error: the operator's problem, said without detail to the caller.
      throw new BridgeUnavailable(
        `the record bridge answered HTTP ${res.status}`,
      );
    },
  };
}

/** The record source of one Worker: its bridge and the counties it serves. */
export interface RecordBackend {
  bridge: RecordBridge;
  /** 5-digit county FIPS codes served from the record. */
  counties: ReadonlySet<string>;
  /** The record's coverage, kept for a while per isolate (api.registry_coverage aggregates the whole store). */
  coverageCache?: { at: number; value: Row };
}

/** How long an isolate keeps the record's coverage answer. */
export const RECORD_COVERAGE_TTL_MS = 10 * 60 * 1000;

const WITHHELD = hostedWithheldCounties();

/**
 * The counties a RECORD_COUNTIES value names: 5-digit codes, never a county the hosted service withholds. Throws on
 * a malformed entry (a misconfigured Worker must not quietly serve a different set).
 */
export function recordCounties(value: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const raw of (value ?? "").split(",")) {
    const v = raw.trim();
    if (!v) continue;
    if (!/^[0-9]{5}$/.test(v))
      throw new Error(
        `RECORD_COUNTIES: "${v}" is not a 5-digit county FIPS code`,
      );
    if (!Object.hasOwn(WITHHELD, v)) out.add(v);
  }
  return out;
}

export interface RecordEnv {
  RECORD_COUNTIES?: string;
  RECORD_BRIDGE_URL?: string;
  RECORD_BRIDGE_TOKEN?: string;
}

/** The record source a Worker's configuration names, or undefined when it names no county. */
export function recordBackendFromEnv(
  env: RecordEnv,
  fetcher?: (req: Request) => Promise<Response>,
): RecordBackend | undefined {
  const counties = recordCounties(env.RECORD_COUNTIES);
  if (!counties.size) return undefined;
  if (!env.RECORD_BRIDGE_URL || !env.RECORD_BRIDGE_TOKEN) {
    // A Worker published with the county list but without the bridge's address or its secret must not take the pack
    // counties down with it. The record counties answer RegistryUnavailable, exactly as when the bridge is down, and
    // every pack county answers as before.
    const unavailable = new BridgeUnavailable(
      "RECORD_COUNTIES is set but RECORD_BRIDGE_URL or RECORD_BRIDGE_TOKEN is not",
    );
    return { bridge: { call: () => Promise.reject(unavailable) }, counties };
  }
  return {
    bridge: httpBridge(env.RECORD_BRIDGE_URL, env.RECORD_BRIDGE_TOKEN, fetcher),
    counties,
  };
}

export function servedByRecord(
  rb: RecordBackend | undefined,
  fips5: string | null | undefined,
): rb is RecordBackend {
  return !!rb && !!fips5 && rb.counties.has(fips5);
}

/** The 5-digit county of a parcel URN ("fl:parcel:us-48995:1000001" → "48995"), or null for any other URN. */
export function parcelCounty(urn: string): string | null {
  return /^fl:parcel:us-([0-9]{5}):/.exec(urn)?.[1] ?? null;
}

/** The county a search's place parameters name (5 digits, or 3 with a state), or null. */
export function whereCounty(where: AddressWhere): string | null {
  const c = where.county_fips?.trim();
  if (!c) return null;
  if (/^[0-9]{5}$/.test(c)) return c;
  if (/^[0-9]{3}$/.test(c) && where.state !== undefined) {
    const st = stateCode(where.state);
    const f = st ? stateFipsOf(st) : null;
    return f ? `${f}${c}` : null;
  }
  return null;
}

// --- rights -------------------------------------------------------------------------------------------------------

/** One entry of an api.* answer's `rights` (api.rights_of). */
export interface RecordRights {
  source: string;
  name?: string | null;
  url?: string | null;
  license?: string | null;
  ai_use?: string | null;
  redistribution?: string | null;
  publisher_terms?: { ai_use?: string | null; redistribution?: string | null };
  attribution?: string | null;
}

/** A fact's `rights` (packages/schema Rights). */
export interface FactRights {
  ai_use: "permitted" | "prohibited" | "unknown";
  redistribution:
    "permitted" | "attribution_required" | "prohibited" | "unknown";
  license?: string;
  attribution?: string;
}

const REDIST = new Set([
  "permitted",
  "attribution_required",
  "prohibited",
  "unknown",
]);

/**
 * A record source's rights as a fact's `rights`, or null when the source may not be served to AI: the record's own
 * decision (use_serve_ai) is not "allowed", or the publisher's terms prohibit AI use. Never wider than either:
 * ai_use is the publisher's terms (permitted or unknown); redistribution is the publisher's terms only where the
 * record's decision allows redistribution, "prohibited" where it withholds it, and otherwise "unknown" (or
 * "prohibited" where the terms say so).
 */
export function factRights(r: RecordRights): FactRights | null {
  if (r.ai_use !== "allowed") return null;
  const terms = r.publisher_terms ?? {};
  if (terms.ai_use === "prohibited") return null;
  const ai = terms.ai_use === "permitted" ? "permitted" : "unknown";
  const t = REDIST.has(String(terms.redistribution))
    ? (terms.redistribution as FactRights["redistribution"])
    : "unknown";
  const redistribution =
    r.redistribution === "withheld"
      ? "prohibited"
      : r.redistribution === "allowed"
        ? t
        : t === "prohibited"
          ? "prohibited"
          : "unknown";
  const out: FactRights = { ai_use: ai, redistribution };
  if (r.license) out.license = r.license;
  if (r.attribution) out.attribution = r.attribution;
  return out;
}

/**
 * The cleared sources of an answer, by slug (a source not listed, or not cleared, is absent). An answer without a
 * rights block, or with one that is not a list, is an empty list: nothing it holds is served.
 */
function clearedRights(
  answer: Row,
): Map<string, { rights: FactRights; entry: RecordRights }> {
  const out = new Map<string, { rights: FactRights; entry: RecordRights }>();
  const list = Array.isArray(answer?.rights)
    ? (answer.rights as unknown[])
    : [];
  for (const e of list) {
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    const entry = e as RecordRights;
    if (typeof entry.source !== "string") continue;
    const rights = factRights(entry);
    if (rights) out.set(entry.source, { rights, entry });
  }
  return out;
}

/** A view of `docs` that cites only the sources in `allowed` (the rights of one answer), for the rows of that answer. */
function limitedTo(
  docs: Docs,
  allowed: ReadonlyMap<string, unknown>,
): Pick<Docs, "of"> {
  return {
    of: (p, asOf) =>
      p && allowed.has(p.source) ? docs.of(p, asOf) : undefined,
  };
}

// --- proof and documents -------------------------------------------------------------------------------------------

/** The proof of one record fact or value (api.registry_get, api.proof_of). */
export interface Proof {
  source: string;
  load: number;
  row: number | null;
  capture_sha256?: string | null;
  capture_url?: string | null;
  retrieved_at?: string | null;
  hash_verified?: boolean | null;
}

/** A cited file: what a citation's document_id names, with its source. */
interface Doc {
  document_id: string;
  source: string;
  name: string;
  uri: string | null;
  retrieved_at: string | null;
  as_of: string | null;
  sha256: string | null;
  rights: FactRights;
}

/** The FactLot document ID of a proof: the capture's content hash where the record holds it, else the load. */
export function documentIdOf(p: Proof): string {
  return p.capture_sha256 && /^[a-f0-9]{64}$/.test(p.capture_sha256)
    ? `fl:document:sha256-${p.capture_sha256}`
    : `record:load:${p.load}`;
}

/** Collects the documents an answer cites, each once, with its source's rights. */
class Docs {
  readonly byId = new Map<string, Doc>();
  private readonly cleared: Map<
    string,
    { rights: FactRights; entry: RecordRights }
  >;
  constructor(
    cleared: Map<string, { rights: FactRights; entry: RecordRights }>,
  ) {
    this.cleared = cleared;
  }

  /** The document of a proof, or undefined when its source is not cleared (the caller then drops what cites it). */
  of(p: Proof | undefined, asOf: string | null): Doc | undefined {
    if (!p) return undefined;
    const c = this.cleared.get(p.source);
    if (!c) return undefined;
    const id = documentIdOf(p);
    let d = this.byId.get(id);
    if (!d) {
      d = {
        document_id: id,
        source: p.source,
        name: c.entry.name ?? p.source,
        uri: p.capture_url ?? c.entry.url ?? null,
        retrieved_at: p.retrieved_at ?? null,
        as_of: asOf,
        sha256: p.capture_sha256 ?? null,
        rights: c.rights,
      };
      this.byId.set(id, d);
    } else if (asOf !== null && (d.as_of === null || asOf > d.as_of))
      d.as_of = asOf;
    return d;
  }

  /** registry_get's source reference of a fact (packages/schema SourceRef). */
  sourceRef(d: Doc, p: Proof): Row {
    const ref: Row = {
      document_id: d.document_id,
      title: `${d.name} (record load ${p.load})`,
    };
    if (d.uri && /^https?:\/\//.test(d.uri)) ref.uri = d.uri;
    if (p.row !== null && p.row !== undefined) ref.section = `row ${p.row}`;
    if (d.sha256) ref.sha256 = d.sha256;
    if (d.retrieved_at) ref.retrieved_at = d.retrieved_at;
    return ref;
  }

  /** The candidate tool's `sources` entry of a document (equitySource's shape). */
  equitySource(id: string): Row | undefined {
    const d = this.byId.get(id);
    if (!d) return undefined;
    return {
      document_id: d.document_id,
      source_id: d.source,
      title: `${d.name} (${fileName(d.uri) ?? d.document_id})`,
      uri: d.uri,
      retrieved_at: d.retrieved_at,
      as_of: d.as_of,
      rights: {
        ai_use: d.rights.ai_use,
        redistribution: d.rights.redistribution,
        license: d.rights.license ?? null,
        attribution: d.rights.attribution ?? null,
      },
    };
  }
}

function fileName(uri: string | null): string | null {
  if (!uri) return null;
  const tail = uri.split(/[?#]/)[0]!.split("/").pop();
  return tail ? tail : null;
}

// --- identifiers and cards -----------------------------------------------------------------------------------------

/** The FactLot parcel URN of a record parcel: parcel rule 2, the rule the record keys parcels with (ops.parcel_key). */
export function urnOf(
  stateFips: string,
  countyFips: string,
  apn: string,
): string {
  return parcelId({ stateFips, countyFips, apn }).urn;
}

/** A parcel card of the record (api.parcel_card). */
export interface RecordCard {
  record_id: string;
  state: string | null;
  state_fips: string;
  county_fips: string;
  /** The county's name as the record holds it; null where it holds none (newer answers; older ones always named it). */
  county?: string | null;
  /** State code and county code ("48201"), in the record's newer answers; FactLot reads the two codes either way. */
  county_fips5?: string;
  apn: string;
  address: string | null;
  city: string | null;
  zip: string | null;
  building_area_sf: number | null;
  year_built: number | null;
  land_area_sf: number | null;
  /** The slug of the source the parcel is served from. */
  source: string;
}

/** "100 MAIN ST, EXAMPLE CITY TX 77001": the situs as the pack's Texas labels write it, from the record's parts. */
export function situsOf(
  address: string | null | undefined,
  city: string | null | undefined,
  state: string | null | undefined,
  zip: string | null | undefined,
): string | null {
  if (!address) return null;
  const place = [city, state, zip].filter((x) => x).join(" ");
  return place ? `${address}, ${place}` : address;
}

// --- registry_get --------------------------------------------------------------------------------------------------

/** One fact of api.registry_get. */
interface RecordFact {
  field: string;
  unit?: string | null;
  value: string;
  as_of: string;
  current: boolean;
  proof: Proof;
}

/** One value of api.registry_get's value_history. */
interface RecordValue {
  tax_year: number;
  value_type: string;
  total: number | null;
  as_of: string;
  proof: Proof;
}

/** Record vocabulary field → FactLot predicate, and whether its value is a number. Fields not listed are not served. */
export const FIELD_PREDICATES: Record<
  string,
  { predicate: string; number: boolean; unit?: string }
> = {
  parcel_apn: { predicate: "parcel.apn", number: false },
  state_property_category: {
    predicate: "parcel.state_property_category",
    number: false,
  },
  land_use_local: { predicate: "parcel.local_use_code", number: false },
  building_area_sf: {
    predicate: "parcel.improvement_area_sf",
    number: true,
    unit: "sf",
  },
  land_area_sf: { predicate: "parcel.land_area_sf", number: true, unit: "sf" },
  year_built: { predicate: "parcel.year_built", number: true },
  neighborhood: { predicate: "parcel.neighborhood_code", number: false },
  building_class: { predicate: "parcel.building_class", number: false },
  stories: { predicate: "parcel.num_floors", number: true },
  units: { predicate: "parcel.units_total", number: true },
  zoning: { predicate: "parcel.zoning_district", number: false },
  site_address: { predicate: "parcel.situs_address", number: false },
};

function numberOf(v: unknown): number | null {
  const n =
    typeof v === "number"
      ? v
      : typeof v === "string" && v.trim() !== ""
        ? Number(v)
        : NaN;
  return Number.isFinite(n) ? n : null;
}

const byPredicateNewest = (a: Row, b: Row): number =>
  String(a.predicate) < String(b.predicate)
    ? -1
    : String(a.predicate) > String(b.predicate)
      ? 1
      : String(b.as_of).localeCompare(String(a.as_of)) ||
        String(a.id).localeCompare(String(b.id));

/** The FactLot facts of a record answer: its attribute facts and, per tax year, its values. */
function factsOf(
  urn: string,
  rec: Row,
  docs: Docs,
): { all: Row[]; current: Row[] } {
  const card = rec.parcel as RecordCard;
  const out: Row[] = [];
  const current: Row[] = [];
  const facts = (rec.facts ?? []) as RecordFact[];
  // The situs: the site address with the site city and ZIP of the same load, as the pack's labels write it.
  const part = (field: string, load: number) =>
    facts.find((f) => f.field === field && f.proof.load === load)?.value ??
    null;
  for (const f of facts) {
    const m = FIELD_PREDICATES[f.field];
    if (!m) continue;
    const doc = docs.of(f.proof, f.as_of);
    if (!doc) continue;
    let value: unknown = f.value;
    if (m.number) {
      value = numberOf(f.value);
      if (value === null) continue;
    }
    if (f.field === "site_address")
      value = situsOf(
        f.value,
        part("site_city", f.proof.load),
        card.state,
        part("site_zip", f.proof.load),
      );
    const fact: Row = {
      id: `record:${f.proof.load}:${f.proof.row ?? 0}:${f.field}`,
      subject: urn,
      predicate: m.predicate,
      value,
      as_of: f.as_of,
      provenance: {
        method: "public_record",
        sources: [docs.sourceRef(doc, f.proof)],
        producer: { name: "factlot.registry.record", version: "1" },
      },
      rights: doc.rights,
    };
    if (m.unit) fact.unit = m.unit;
    out.push(fact);
    if (f.current) current.push(fact);
  }
  // Values: parcel.tax_year, parcel.market_value and parcel.appraised_value facts per load and tax year.
  const values = (rec.value_history ?? []) as RecordValue[];
  const newestYear = Math.max(...values.map((v) => v.tax_year), -Infinity);
  const yearFacts = new Set<string>();
  for (const v of values) {
    if (v.value_type !== "market" && v.value_type !== "appraised") continue;
    const total = numberOf(v.total);
    if (total === null) continue;
    const doc = docs.of(v.proof, v.as_of);
    if (!doc) continue;
    const fact = (id: string, predicate: string, value: unknown): Row => ({
      id,
      subject: urn,
      predicate,
      value,
      as_of: v.as_of,
      provenance: {
        method: "public_record",
        sources: [docs.sourceRef(doc, v.proof)],
        producer: { name: "factlot.registry.record", version: "1" },
      },
      rights: doc.rights,
    });
    const valueFact = fact(
      `record:${v.proof.load}:${v.proof.row ?? 0}:${v.value_type}_total:${v.tax_year}`,
      `parcel.${v.value_type}_value`,
      total,
    );
    valueFact.unit = "USD";
    out.push(valueFact);
    const yearKey = `${v.proof.load}:${v.tax_year}`;
    const yearFact = yearFacts.has(yearKey)
      ? null
      : fact(
          `record:${v.proof.load}:${v.proof.row ?? 0}:tax_year:${v.tax_year}`,
          "parcel.tax_year",
          v.tax_year,
        );
    yearFacts.add(yearKey);
    if (yearFact) out.push(yearFact);
    if (v.tax_year === newestYear) {
      current.push(valueFact);
      if (yearFact) current.push(yearFact);
    }
  }
  return {
    all: out.sort(byPredicateNewest),
    current: oneEach(current.sort(byPredicateNewest)),
  };
}

/** The newest fact of each predicate. */
function oneEach(facts: Row[]): Row[] {
  const seen = new Set<string>();
  return facts.filter((f) => {
    const p = String(f.predicate);
    if (seen.has(p)) return false;
    seen.add(p);
    return true;
  });
}

/** registry_get's value_history from a record answer: one entry per load and tax year, newest year first. */
function valueHistoryOf(rec: Row, docs: Docs, asOf?: string): Row[] {
  const groups = new Map<
    string,
    {
      year: number;
      as_of: string;
      market?: RecordValue;
      appraised?: RecordValue;
    }
  >();
  for (const v of (rec.value_history ?? []) as RecordValue[]) {
    if (asOf !== undefined && v.as_of > asOf) continue;
    if (v.value_type !== "market" && v.value_type !== "appraised") continue;
    if (numberOf(v.total) === null || !docs.of(v.proof, v.as_of)) continue;
    const k = `${v.proof.load}:${v.tax_year}`;
    const g = groups.get(k) ?? { year: v.tax_year, as_of: v.as_of };
    g[v.value_type] = v;
    groups.set(k, g);
  }
  const cite = (v: RecordValue | undefined, field: string): Row | null =>
    v
      ? {
          fact_id: `record:${v.proof.load}:${v.proof.row ?? 0}:${field}_total:${v.tax_year}`,
          document_id: documentIdOf(v.proof),
          locator:
            v.proof.row === null || v.proof.row === undefined
              ? null
              : `row ${v.proof.row}`,
          as_of: v.as_of,
        }
      : null;
  const kept: Row[] = [];
  for (const g of [...groups.values()].sort((a, b) =>
    b.as_of.localeCompare(a.as_of),
  )) {
    const mv = g.market ? numberOf(g.market.total) : null;
    const av = g.appraised ? numberOf(g.appraised.total) : null;
    if (
      kept.some(
        (e) =>
          e.tax_year === g.year &&
          e.market_value === mv &&
          e.appraised_value === av,
      )
    )
      continue;
    kept.push({
      tax_year: g.year,
      market_value: mv,
      appraised_value: av,
      as_of: g.as_of,
      citations: {
        market_value: cite(g.market, "market"),
        appraised_value: cite(g.appraised, "appraised"),
      },
    });
  }
  kept.sort((a, b) => (b.tax_year as number) - (a.tax_year as number));
  return labelValueHistory(kept, (id) => {
    const d = docs.byId.get(id);
    return d
      ? {
          source_id: d.source,
          filename: fileName(d.uri),
          as_of: d.as_of ?? "",
          read_on: (d.retrieved_at ?? d.as_of ?? "").slice(0, 10),
        }
      : undefined;
  });
}

/** The record's answer for one parcel URN (api.registry_get through the bridge), or null when it serves none. */
export async function recordParcel(
  rb: RecordBackend,
  urn: string,
  history = true,
): Promise<Row | null> {
  const { parts } = parse(urn);
  const region = parts[0] ?? "";
  const rec = (await rb.bridge.call("get", {
    state_fips: region.slice(3, 5),
    county_fips: region.slice(5, 8),
    apn: parts[1] ?? "",
    history,
  })) as Row;
  if (!rec || rec.found !== true) return null;
  // The record keys parcels with ops.parcel_key (rule 2); a parcel whose number gives another URN is not this one.
  const card = rec.parcel as RecordCard;
  let own: string;
  try {
    own = urnOf(card.state_fips, card.county_fips, card.apn);
  } catch (err) {
    if (err instanceof FactLotIdError) return null;
    throw err;
  }
  if (own !== urn) return null;
  // Nothing is served from a parcel whose own source this side does not see cleared.
  if (!clearedRights(rec).has(String(card.source))) return null;
  return rec;
}

/** registry_get from a record answer, in the pack's shape (getResult). */
export function recordGetResult(
  urn: string,
  rec: Row,
  includeHistory: boolean,
  asOf?: string,
): Row {
  const docs = new Docs(clearedRights(rec));
  const card = rec.parcel as RecordCard;
  const { all, current } = factsOf(urn, rec, docs);
  let facts = current;
  if (asOf !== undefined)
    facts = oneEach(all.filter((f) => String(f.as_of) <= asOf));
  const crosswalk = [
    { system: "record", external_id: card.record_id },
    ...((rec.keys ?? []) as { system: string; key: string }[]).map((k) => ({
      system: k.system,
      external_id: k.key,
    })),
  ];
  const out: Row = {
    urn,
    kind: "parcel",
    short: parcelId({
      stateFips: card.state_fips,
      countyFips: card.county_fips,
      apn: card.apn,
    }).short,
    label: situsOf(card.address, card.city, card.state, card.zip),
    ...(asOf === undefined ? {} : { as_of: asOf }),
    status:
      asOf !== undefined && !facts.length ? "not_yet_recorded" : "current",
    facts,
    relationships: [],
    crosswalk,
    building: null,
    value_history: valueHistoryOf(rec, docs, asOf),
    warnings: [...areaWarnings(facts), ...improvementWarnings(facts, null, [])],
  };
  if (includeHistory)
    out.history =
      asOf === undefined ? all : all.filter((f) => String(f.as_of) <= asOf);
  return out;
}

// --- registry_search_address ---------------------------------------------------------------------------------------

/** registry_search_address inside one record-served county: the street line, matched by the record as typed. */
export async function recordSearchAddress(
  rb: RecordBackend,
  county5: string,
  query: string,
  limit: number,
): Promise<Row[]> {
  const line = (addressQueryWithPlace(query).split(",")[0] ?? "")
    .trim()
    .toUpperCase();
  if (line.length < 3) return [];
  const ans = (await rb.bridge.call("search_address", {
    state_fips: county5.slice(0, 2),
    county_fips: county5.slice(2),
    q: line,
    limit: Math.min(limit, 50),
  })) as Row;
  const out: Row[] = [];
  // Narrow only: a card whose source is not cleared in the answer's rights is dropped, and an answer without a
  // rights block clears nothing.
  const cleared = clearedRights(ans);
  for (const c of (ans.results ?? []) as RecordCard[]) {
    if (!cleared.has(c.source)) continue;
    let urn: string;
    try {
      urn = urnOf(c.state_fips, c.county_fips, c.apn);
    } catch (err) {
      if (err instanceof FactLotIdError) continue;
      throw err;
    }
    const label = situsOf(c.address, c.city, c.state, c.zip);
    const facts = [
      { predicate: "parcel.apn", value: c.apn },
      ...(c.building_area_sf === null
        ? []
        : [
            {
              predicate: "parcel.improvement_area_sf",
              value: c.building_area_sf,
            },
          ]),
      ...(c.year_built === null
        ? []
        : [{ predicate: "parcel.year_built", value: c.year_built }]),
    ];
    out.push({ urn, label, ...addressCard(label, facts) });
  }
  return out;
}

// --- coverage ------------------------------------------------------------------------------------------------------

/** The record's coverage (api.registry_coverage), kept per isolate for RECORD_COVERAGE_TTL_MS. */
export async function recordCoverageAnswer(
  rb: RecordBackend,
  now = Date.now(),
): Promise<Row> {
  if (rb.coverageCache && now - rb.coverageCache.at < RECORD_COVERAGE_TTL_MS)
    return rb.coverageCache.value;
  const value = (await rb.bridge.call("coverage", {})) as Row;
  rb.coverageCache = { at: now, value };
  return value;
}

/** A record-served county as the coverage states it: its display name and when the record counted it. */
type RecordCounty = CountyCoverage & {
  name: string;
  coverage_as_of: string | null;
};

/**
 * A record county's display name, never null: FactLot's own Census name, else the name the record holds, else the
 * county by the region's own FIPS code ("county 48201") where the record holds no name (`county` null in newer answers).
 */
function recordCountyName(c: Row, fips: string): string {
  const held =
    typeof c.county === "string" && c.county.trim() !== ""
      ? c.county.trim()
      : null;
  // The region's own code, whatever county_fips5 says: a name must never belong to another county.
  return countyName(fips) ?? held ?? `county ${fips}`;
}

/**
 * When the record counted its coverage: `computed_at` of a snapshot answer, else `generated_at` (an answer counted
 * live at that time), else null.
 */
function recordCoverageAsOf(answer: Row): string | null {
  for (const k of ["computed_at", "generated_at"])
    if (typeof answer[k] === "string" && answer[k] !== "")
      return answer[k] as string;
  return null;
}

/**
 * The record-served part of the coverage, generated from api.registry_coverage (never written by hand): each
 * configured county the record serves, with its cleared sources and their newest as-of dates, its display name and
 * the time the record counted it (coverage_as_of).
 */
export function recordCoveragePart(
  answer: Row,
  counties: ReadonlySet<string>,
): RegistryCoverage {
  const list: RecordCounty[] = [];
  const asOf = recordCoverageAsOf(answer);
  for (const c of (answer.counties ?? []) as Row[]) {
    const fips = `${String(c.state_fips)}${String(c.county_fips)}`;
    if (!counties.has(fips) || Object.hasOwn(WITHHELD, fips)) continue;
    const sources = ((c.sources ?? []) as Row[])
      .filter((s) => s.ai_use === "allowed")
      .map((s) => ({
        source_id: String(s.source),
        as_of: String(s.as_of ?? ""),
      }))
      .sort((a, b) =>
        a.source_id < b.source_id ? -1 : a.source_id > b.source_id ? 1 : 0,
      );
    if (!sources.length) continue;
    list.push({
      region: `us-${fips}`,
      state_fips: String(c.state_fips),
      county_fips: String(c.county_fips),
      state: typeof c.state === "string" ? c.state : null,
      parcels: Number(c.parcels ?? 0),
      buildings: 0,
      sources,
      name: recordCountyName(c, fips),
      coverage_as_of: asOf,
    });
  }
  list.sort((a, b) => (a.region < b.region ? -1 : 1));
  return {
    counties: list,
    entity_registries: [],
    crosswalk_systems: [],
    totals: {
      parcels: list.reduce((a, c) => a + c.parcels, 0),
      entities: 0,
      buildings: 0,
      counties: list.length,
      states: [
        ...new Set(list.map((c) => c.state ?? `state ${c.state_fips}`)),
      ].sort(),
    },
  };
}

/** The pack's coverage without the counties the record serves, and the record's part merged in. */
export function mergedCoverage(
  pack: RegistryCoverage,
  record: RegistryCoverage,
  served: ReadonlySet<string>,
): RegistryCoverage {
  const dropped = pack.counties.filter((c) =>
    served.has(`${c.state_fips}${c.county_fips}`),
  );
  const kept = pack.counties.filter(
    (c) => !served.has(`${c.state_fips}${c.county_fips}`),
  );
  const packPart: RegistryCoverage = {
    ...pack,
    counties: kept,
    totals: {
      ...pack.totals,
      parcels: kept.reduce((a, c) => a + c.parcels, 0),
      buildings:
        pack.totals.buildings - dropped.reduce((a, c) => a + c.buildings, 0),
      counties: kept.length,
    },
  };
  return mergeCoverage([packPart, record]);
}

/**
 * A pack manifest whose coverage is what the Worker serves with a record source: the record-served counties from
 * api.registry_coverage (`answer`), the rest from the pack. For generators that state coverage from a manifest
 * (scripts/site/gen-hosted.ts, and through it the factlot://coverage resources).
 */
export function withRecordCoverage<M extends { coverage: RegistryCoverage }>(
  manifest: M,
  answer: Row,
  counties: ReadonlySet<string>,
): M {
  return {
    ...manifest,
    coverage: mergedCoverage(
      manifest.coverage,
      recordCoveragePart(answer, counties),
      counties,
    ),
  };
}

/**
 * registry_coverage with the record-served counties from the record: the pack's answer (`packResult`, the manifest's
 * coverage_result or coverage_result_fields), its counties list and totals rebuilt from the merged coverage; a
 * record-served county carries `fields: null` when fields were asked for (the record states no field shares yet).
 */
export function mergedCoverageResult(
  packResult: Row,
  merged: RegistryCoverage,
  record: RegistryCoverage,
  versions: {
    name_key_version: string | null;
    address_key_version: string | null;
  },
  fields: boolean,
): Row {
  const packCounties = new Map(
    ((packResult.counties ?? []) as Row[]).map((c) => [String(c.region), c]),
  );
  // A record row keeps the record's display name (never null) and the time the record counted it.
  const recordInfo = new Map(
    (record.counties as Partial<RecordCounty>[]).map((c) => [
      String(c.region),
      c,
    ]),
  );
  const recordRows = new Map(
    (coverageReport(record, versions).counties as Row[]).map((c) => {
      const info = recordInfo.get(String(c.region));
      return [
        String(c.region),
        info?.name !== undefined
          ? {
              ...c,
              name: info.name,
              coverage_as_of: info.coverage_as_of ?? null,
            }
          : c,
      ];
    }),
  );
  const counties = merged.counties.map((c) => {
    const r = recordRows.get(c.region);
    if (r) return fields ? { ...r, fields: null } : r;
    return (
      packCounties.get(c.region) ??
      (
        coverageReport({ ...merged, counties: [c] }, versions).counties as Row[]
      )[0]!
    );
  });
  return {
    ...packResult,
    counties,
    totals: merged.totals,
    crosswalk_systems: merged.crosswalk_systems,
  };
}

// --- registry_tx_equity_candidates ---------------------------------------------------------------------------------

interface YearFacts {
  tax_year: number;
  facts: Record<
    string,
    { value: string; value_num: number | null; as_of: string; proof: Proof }
  >;
  values: Record<string, { total: number; as_of: string; proof: Proof }>;
  sources: string[];
}

/** A per-year roll source id, as the pack names a district's per-year sources (`<source>-<year>`). */
const rollSourceId = (slug: string, year: number): string => `${slug}-${year}`;

/** The candidate rule's row (equityShape) of one parcel's year facts; null when the value's source is not cleared. */
function equityRowOf(
  urn: string,
  countyFips: string,
  apn: string | null,
  y: YearFacts,
  docs: Pick<Docs, "of">,
  addressParts: {
    address: string | null;
    city: string | null;
    zip: string | null;
    state: string | null;
  },
): { row: Row; docs: string[] } | null {
  const used = new Set<string>();
  const fact = (
    field: string,
  ): { value: string; value_num: number | null } | null => {
    const f = y.facts[field];
    if (!f) return null;
    const d = docs.of(f.proof, f.as_of);
    if (!d) return null;
    used.add(d.document_id);
    return f;
  };
  const val = (type: string) => {
    const v = y.values[type];
    if (!v) return null;
    const d = docs.of(v.proof, v.as_of);
    if (!d) return null;
    used.add(d.document_id);
    return v;
  };
  const market = val("market");
  const appraised = val("appraised");
  const mv = market ? numberOf(market.total) : null;
  const av = appraised ? numberOf(appraised.total) : null;
  const basis = av !== null ? "appraised" : mv !== null ? "market" : null;
  const cited =
    basis === "appraised" ? appraised : basis === "market" ? market : null;
  const num = (field: string) => {
    const f = fact(field);
    return f ? (f.value_num ?? numberOf(f.value)) : null;
  };
  const txt = (field: string) => {
    const f = fact(field);
    return f && f.value !== "" ? f.value : null;
  };
  const site = txt("site_address");
  const situs = situsOf(
    site ?? addressParts.address,
    txt("site_city") ?? addressParts.city,
    addressParts.state,
    txt("site_zip") ?? addressParts.zip,
  );
  const row = equityShape({
    id: urn,
    county_fips: countyFips,
    apn,
    value: basis === "appraised" ? av : mv,
    value_basis: basis,
    market_value: mv,
    appraised_value: av,
    improvement_area_sf: num("building_area_sf"),
    land_area_sf: num("land_area_sf"),
    year_built: num("year_built"),
    state_property_category: txt("state_property_category"),
    local_use_code: txt("land_use_local"),
    neighborhood_code: txt("neighborhood"),
    building_class: txt("building_class"),
    situs_address: situs,
    tax_year:
      Object.keys(y.facts).length || Object.keys(y.values).length
        ? y.tax_year
        : null,
    citation: cited
      ? {
          fact_id: `record:${cited.proof.load}:${cited.proof.row ?? 0}:${basis}_total:${y.tax_year}`,
          document_id: documentIdOf(cited.proof),
          locator:
            cited.proof.row === null || cited.proof.row === undefined
              ? null
              : `row ${cited.proof.row}`,
          as_of: cited.as_of,
        }
      : null,
  });
  return { row, docs: [...used].sort() };
}

export class PoolTooLarge extends Error {}

/**
 * registry_tx_equity_candidates for a record-served parcel: FactLot's default rule on the record's rows. Null when
 * the record serves no such parcel.
 */
export async function recordTxEquity(
  rb: RecordBackend,
  urn: string,
  params: TxEquityParams,
): Promise<Row | null> {
  const rec = await recordParcel(rb, urn, true);
  if (!rec) return null;
  const card = rec.parcel as RecordCard;
  const subj = (await rb.bridge.call("equity_subject", {
    record_id: card.record_id,
  })) as Row;
  if (subj.found !== true) return null;
  // The subject's year rows are served only under the equity_subject answer's own rights, and nothing is served
  // when that answer does not clear the parcel's own source (or carries no rights block).
  const subjCleared = clearedRights(subj);
  if (!subjCleared.has(String(card.source))) return null;
  const cleared = new Map(subjCleared);
  for (const [k, v] of clearedRights(rec)) cleared.set(k, v);
  const docs = new Docs(cleared);
  const years = (subj.years ?? []) as YearFacts[];
  // The subject's roll years, keyed as the pack keys per-year roll sources: source → [tax year, valued].
  const rollYears = new Map<string, [number, boolean]>();
  for (const y of years) {
    const valued = ["market", "appraised"].some(
      (t) => (numberOf(y.values[t]?.total) ?? 0) > 0,
    );
    for (const slug of y.sources)
      if (subjCleared.has(slug))
        rollYears.set(rollSourceId(slug, y.tax_year), [y.tax_year, valued]);
  }
  const { yearUsed, available, warnings } = equityYearUsed(
    rollYears,
    params.tax_year ?? null,
  );
  const rolls = [...rollYears.entries()]
    .filter(([, [y]]) => y === yearUsed)
    .map(([s]) => s)
    .sort();
  const parts = {
    address: card.address,
    city: card.city,
    zip: card.zip,
    state: card.state,
  };
  const yearFacts: YearFacts = years.find((y) => y.tax_year === yearUsed) ?? {
    tax_year: yearUsed ?? 0,
    facts: {},
    values: {},
    sources: [],
  };
  const shaped = equityRowOf(
    urn,
    card.county_fips,
    card.apn,
    yearFacts,
    limitedTo(docs, subjCleared),
    parts,
  )!;
  if (yearUsed === null) shaped.row.tax_year = null;
  // The subject's value history, as registry_get gives it.
  const getDocs = new Docs(clearedRights(rec));
  const subject: Row = {
    ...shaped.row,
    value_history: valueHistoryOf(rec, getDocs),
  };
  for (const [id, d] of getDocs.byId)
    if (!docs.byId.has(id)) docs.byId.set(id, d);
  let matched: ReturnType<typeof selectEquityCandidates> = [];
  let funnel: number[] = [];
  const rule = equityRule(urn, subject, params);
  if (rule) {
    const pool = (await rb.bridge.call("equity_pool", {
      record_id: card.record_id,
      tax_year: yearUsed,
      area_min: rule.lo,
      area_max: rule.hi,
    })) as Row;
    if (pool.found !== true) return null;
    if (pool.truncated === true)
      throw new PoolTooLarge(
        "the record holds more candidate parcels in the area band than one answer reads; narrow area_band",
      );
    // A candidate row is served only under the pool answer's own rights (none without a rights block).
    const poolCleared = clearedRights(pool);
    for (const [k, v] of poolCleared) cleared.set(k, v);
    const poolDocs = limitedTo(docs, poolCleared);
    const cands: EquityCandidate[] = [];
    for (const r of (pool.rows ?? []) as Row[]) {
      let candUrn: string;
      try {
        candUrn = urnOf(card.state_fips, String(r.county_fips), String(r.apn));
      } catch (err) {
        if (err instanceof FactLotIdError) continue;
        throw err;
      }
      const y: YearFacts = {
        tax_year: yearUsed!,
        facts: (r.facts ?? {}) as YearFacts["facts"],
        values: (r.values ?? {}) as YearFacts["values"],
        sources: [],
      };
      const c = equityRowOf(
        candUrn,
        String(r.county_fips),
        String(r.apn),
        y,
        poolDocs,
        {
          address: (r.address as string | null) ?? null,
          city: (r.city as string | null) ?? null,
          zip: (r.zip as string | null) ?? null,
          state: card.state,
        },
      );
      // A row whose value is not cited to a cleared source is not a candidate.
      if (!c || !c.row.citation) continue;
      cands.push({ urn: candUrn, row: c.row, docs: c.docs });
    }
    matched = selectEquityCandidates(urn, subject, cands, params);
    funnel = equityFunnel(rule, cands);
    // The pool holds the rows inside the area band; the first step counts the whole base, as the record counted it.
    funnel[0] = Number(pool.base_count ?? funnel[0]);
  }
  const { counts, returned } = equityReturned(matched, params);
  return assembleTxEquity(
    {
      subject,
      subjectDocs: shaped.docs,
      params,
      yearUsed,
      available,
      rolls,
      companions: [],
      warnings,
      counts,
      funnel,
      returned,
    },
    (ids) => {
      const out: Row[] = [];
      for (const id of [...ids].sort()) {
        const e = docs.equitySource(id);
        if (e) out.push(e);
      }
      return out;
    },
  );
}
