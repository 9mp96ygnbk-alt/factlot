/**
 * The registry tools answered from a pack. Each returns the ToolOutcome runTool (packages/tools/src/catalog.ts)
 * returns for the same input against one registry file holding every region of the pack. Input arrives already
 * validated and defaulted by the catalog's schema.
 */
import { FactLotIdError, parse } from "@factlot/id";

import type { RegistryCoverage } from "../../../packages/tools/src/registry.ts";
import {
  TEXAS_FIPS,
  TX_EQUITY_NOTICE,
  TX_EQUITY_RULE,
  TX_EQUITY_WHICH_PARCEL,
  addressFound,
  addressWhereOf,
  externalMiss,
  parcelUrnForRule,
  parseRecordedCursor,
  recordedPage,
  RECORDED_CURSOR_HELP,
  RECORDED_PAGE_DEFAULT,
  RECORDED_PAGE_MAX,
  RECORDED_PREDICATES,
  texasOnly,
  txEquityWithheld,
} from "../../../packages/tools/src/registry.ts";

import { EQUITY_ROW_VERSION, equityFromPack } from "./equity.ts";
import {
  MAX_LIMIT,
  RECORDED_PAGE_ROWS,
  getResult,
  listPages,
  type PagedList,
} from "./format.ts";
import {
  hostedAddressFoundOf,
  hostedAddressMiss,
  hostedEntitiesMiss,
  hostedEntityMiss,
  hostedParcelMiss,
  hostedRecordMiss,
} from "./hosted.ts";
import {
  BridgeInputError,
  BridgeUnavailable,
  PoolTooLarge,
  mergedCoverage,
  mergedCoverageResult,
  parcelCounty,
  recordCoverageAnswer,
  recordCoveragePart,
  recordGetResult,
  recordParcel,
  recordSearchAddress,
  recordTxEquity,
  servedByRecord,
  whereCounty,
  type RecordBackend,
} from "./record.ts";
import { searchAddress, searchEntities } from "./search.ts";
import type { Pack } from "./store.ts";

export interface ToolError {
  error:
    | "FactLotIdError"
    | "InputError"
    | "UnknownTool"
    | "RegistryUnavailable"
    | "NotFound";
  message: string;
  issues: { path: string; message: string }[];
  coverage?: unknown;
}

export type ToolOutcome =
  { ok: true; result: unknown } | { ok: false; error: ToolError };

export const REGISTRY_TOOLS = [
  "registry_get",
  "registry_resolve_parcel",
  "registry_resolve_external",
  "registry_search_address",
  "registry_search_entities",
  "registry_owned_by",
  "registry_recorded_facts",
  "registry_coverage",
  "registry_tx_equity_candidates",
  "registry_tx_equity_candidates_batch",
] as const;

/** The parcel rule the pack's file for a county was built with; a county the pack lacks gets the current rule. */
const CURRENT_PARCEL_RULE = "2";

class InputIssue extends Error {
  readonly issues: { path: string; message: string }[];
  constructor(issues: { path: string; message: string }[]) {
    super(
      `invalid input: ${issues.map((i) => `${i.path || "(root)"}: ${i.message}`).join("; ")}`,
    );
    this.issues = issues;
  }
}

class Missing extends Error {
  readonly coverage: unknown;
  constructor(message: string, coverage: unknown) {
    super(message);
    this.coverage = coverage;
  }
}

class Unavailable extends Error {}

type Input = Record<string, unknown>;

const str = (i: Input, k: string): string => {
  const v = i[k];
  if (typeof v !== "string")
    throw new InputIssue([{ path: k, message: "expected string" }]);
  return v;
};
const optStr = (i: Input, k: string): string | undefined =>
  i[k] === undefined ? undefined : str(i, k);
const limitOf = (i: Input): number => {
  const v = i.limit ?? 20;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_LIMIT)
    throw new InputIssue([
      { path: "limit", message: `expected an integer from 1 to ${MAX_LIMIT}` },
    ]);
  return v;
};

async function parcelUrn(
  pack: Pack,
  stateFips: string,
  countyFips: string,
  apn: string,
  rb?: RecordBackend,
): Promise<string> {
  const m = await pack.manifest();
  const region = `us-${stateFips}${countyFips}`;
  // A record-served county: the record keys parcels with rule 2 (ops.parcel_key), whatever the pack was built with.
  if (servedByRecord(rb, `${stateFips}${countyFips}`))
    return parcelUrnForRule(CURRENT_PARCEL_RULE, stateFips, countyFips, apn);
  const rule = Object.hasOwn(m.counties, region)
    ? m.dbs[m.counties[region]!]!.parcel_rule
    : CURRENT_PARCEL_RULE;
  return parcelUrnForRule(rule, stateFips, countyFips, apn);
}

async function notFound(
  pack: Pack,
  urn: string,
  rb?: RecordBackend,
): Promise<never> {
  const m = await pack.manifest();
  const coverage = hostedRecordMiss(m, await coverageOf(pack, rb), urn);
  throw new Missing(
    `no registry record for ${urn}: ${String(coverage.message)}`,
    coverage,
  );
}

/**
 * What the Worker serves: the pack's coverage, or with a record source the pack's without the record-served
 * counties and the record's part (api.registry_coverage) merged in.
 */
async function coverageOf(
  pack: Pack,
  rb: RecordBackend | undefined,
): Promise<RegistryCoverage> {
  const m = await pack.manifest();
  if (!rb) return m.coverage;
  try {
    return mergedCoverage(
      m.coverage,
      recordCoveragePart(await recordCoverageAnswer(rb), rb.counties),
      rb.counties,
    );
  } catch (err) {
    if (!(err instanceof BridgeUnavailable)) throw err;
    // The record did not answer: the pack's counties stay answerable; the record-served ones are left out (the
    // registry_coverage answer names them as temporarily unavailable).
    return mergedCoverage(m.coverage, EMPTY_COVERAGE, rb.counties);
  }
}

const EMPTY_COVERAGE: RegistryCoverage = {
  counties: [],
  entity_registries: [],
  crosswalk_systems: [],
  totals: { parcels: 0, entities: 0, buildings: 0, counties: 0, states: [] },
};

async function run(
  pack: Pack,
  tool: string,
  i: Input,
  rb?: RecordBackend,
): Promise<unknown> {
  const m = await pack.manifest();
  // The pack's own coverage when no county is record-served: exactly today's answers.
  const covAll = (): Promise<RegistryCoverage> =>
    rb ? coverageOf(pack, rb) : Promise.resolve(m.coverage);
  switch (tool) {
    case "registry_get": {
      const urn = str(i, "urn");
      const asOf = optStr(i, "as_of");
      parse(urn);
      if (servedByRecord(rb, parcelCounty(urn))) {
        const rec = await recordParcel(rb, urn);
        if (!rec) return notFound(pack, urn, rb);
        return recordGetResult(urn, rec, i.include_history === true, asOf);
      }
      const entry = await pack.entry(urn);
      if (!entry) return notFound(pack, urn, rb);
      return getResult(
        entry,
        m.dbs[entry.k]!.dates,
        i.include_history === true,
        asOf,
        m.value_files,
      );
    }
    case "registry_resolve_parcel": {
      const s = str(i, "state_fips");
      const c = str(i, "county_fips");
      const urn = await parcelUrn(pack, s, c, str(i, "apn"), rb);
      if (servedByRecord(rb, `${s}${c}`))
        return (await recordParcel(rb, urn, false))
          ? { urn }
          : { urn: null, coverage: hostedParcelMiss(m, await covAll(), s, c) };
      return (await pack.entry(urn))
        ? { urn }
        : { urn: null, coverage: hostedParcelMiss(m, await covAll(), s, c) };
    }
    case "registry_resolve_external": {
      const system = str(i, "system");
      const id = str(i, "external_id");
      const urn = await pack.crosswalk(system, id);
      return urn
        ? { urn }
        : { urn: null, coverage: externalMiss(await covAll(), system, id) };
    }
    case "registry_search_address": {
      const query = typeof i.query === "string" ? i.query : str(i, "address");
      const where = addressWhereOf(i);
      const county = whereCounty(where);
      if (county !== null && servedByRecord(rb, county)) {
        const found = await recordSearchAddress(rb, county, query, limitOf(i));
        return found.length
          ? hostedAddressFoundOf(
              m,
              await covAll(),
              addressFound(query, where, found),
            )
          : {
              results: found,
              coverage: hostedAddressMiss(
                m,
                await covAll(),
                query,
                where,
                null,
              ),
            };
      }
      const { results, hint } = await searchAddress(
        pack,
        query,
        limitOf(i),
        where,
      );
      return results.length
        ? hostedAddressFoundOf(
            m,
            m.coverage,
            addressFound(query, where, results),
          )
        : {
            results,
            coverage: hostedAddressMiss(m, await covAll(), query, where, hint),
          };
    }
    case "registry_search_entities": {
      const results = await searchEntities(pack, str(i, "query"), limitOf(i));
      return results.length
        ? { results }
        : { results, coverage: hostedEntitiesMiss(m, await covAll()) };
    }
    case "registry_owned_by": {
      const urn = str(i, "entity_urn");
      const { kind, parts } = parse(urn);
      if (kind !== "entity")
        throw new FactLotIdError(
          `"${urn}" is a ${kind} URN; registry_owned_by needs an entity URN`,
        );
      const entry = await pack.entry(urn);
      if (entry?.o)
        return { results: entry.o.results, buildings: entry.o.buildings };
      return {
        results: [],
        buildings: [],
        coverage: hostedEntityMiss(
          m,
          await covAll(),
          parts[0] ?? "",
          entry !== undefined,
        ),
      };
    }
    case "registry_recorded_facts":
      return recordedFacts(pack, i, rb);
    case "registry_coverage": {
      const packResult =
        i.fields === true && m.coverage_result_fields !== undefined
          ? m.coverage_result_fields
          : m.coverage_result;
      if (!rb) return packResult;
      // The record-served counties from api.registry_coverage, never from a hand-written list.
      let recordPart: RegistryCoverage;
      let unavailable: string[] | undefined;
      try {
        recordPart = recordCoveragePart(
          await recordCoverageAnswer(rb),
          rb.counties,
        );
      } catch (err) {
        if (!(err instanceof BridgeUnavailable)) throw err;
        recordPart = EMPTY_COVERAGE;
        unavailable = [...rb.counties].sort().map((c) => `us-${c}`);
      }
      const merged = mergedCoverageResult(
        packResult as Record<string, unknown>,
        await covAll(),
        recordPart,
        m.versions,
        i.fields === true && m.coverage_result_fields !== undefined,
      );
      return unavailable
        ? {
            ...merged,
            temporarily_unavailable: unavailable,
            note: "The record source did not answer: the counties listed in temporarily_unavailable are not shown and cannot be looked up right now; every other county is answered from the pack.",
          }
        : merged;
    }
    case "registry_tx_equity_candidates":
      return txEquity(pack, i, rb);
    case "registry_tx_equity_candidates_batch":
      return txEquityBatch(pack, i, rb);
  }
  throw new Error(`unhandled tool ${tool}`);
}

// registry_recorded_facts: a capped record's lists from its pages (g/<k>/r/), any other record's from its facts.
async function recordedFacts(
  pack: Pack,
  i: Input,
  rb?: RecordBackend,
): Promise<unknown> {
  const urn = str(i, "urn");
  const predicate = optStr(i, "predicate");
  const cursor = optStr(i, "cursor");
  const limit = i.limit ?? RECORDED_PAGE_DEFAULT;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > RECORDED_PAGE_MAX
  )
    throw new InputIssue([
      {
        path: "limit",
        message: `expected an integer from 1 to ${RECORDED_PAGE_MAX}`,
      },
    ]);
  parse(urn);
  if (servedByRecord(rb, parcelCounty(urn))) {
    // The record holds no recorded sales or documents in FactLot's model yet (docs/ONE-STORE-MAPPING.md): an
    // empty page for a parcel it serves.
    if (!(await recordParcel(rb, urn, false))) return notFound(pack, urn, rb);
    const none = parseRecordedCursor(cursor, {});
    if (!none)
      throw new InputIssue([{ path: "cursor", message: RECORDED_CURSOR_HELP }]);
    return recordedPage(urn, predicate, {}, none, {}, limit);
  }
  const entry = await pack.entry(urn);
  if (!entry) return notFound(pack, urn, rb);
  const lists: Record<string, PagedList | unknown[]> = {};
  const totals: Record<string, number> = {};
  if (entry.f) {
    for (const [p, l] of Object.entries(entry.f)) {
      lists[p] = l;
      totals[p] = l.n;
    }
  } else
    for (const f of (entry.r.facts ?? []) as { predicate?: unknown }[]) {
      const p = String(f.predicate);
      if (!(RECORDED_PREDICATES as readonly string[]).includes(p)) continue;
      ((lists[p] ??= []) as unknown[]).push(f);
      totals[p] = (totals[p] ?? 0) + 1;
    }
  const offsets = parseRecordedCursor(cursor, totals);
  if (!offsets)
    throw new InputIssue([{ path: "cursor", message: RECORDED_CURSOR_HELP }]);
  const prefix = `g/${entry.k}/r`;
  const slices: Record<string, Record<string, unknown>[]> = {};
  for (const [n, p] of RECORDED_PREDICATES.entries()) {
    const l = lists[p];
    if (!l || (predicate !== undefined && p !== predicate)) continue;
    const from = offsets[n]!;
    if (Array.isArray(l)) {
      slices[p] = l.slice(from, from + limit) as Record<string, unknown>[];
      continue;
    }
    const part: PagedList = {
      n: Math.max(0, Math.min(limit, l.n - from)),
      s: l.s + from,
    };
    const rows: Record<string, unknown>[] = [];
    if (part.n > 0)
      for await (const page of listPages<Record<string, unknown>>(
        pack,
        prefix,
        RECORDED_PAGE_ROWS,
        part,
      ))
        rows.push(...page);
    slices[p] = rows;
  }
  return recordedPage(urn, predicate, totals, offsets, slices, limit);
}

// The catalog's registry_tx_equity_candidates checks, in its order; then the candidates from the pack (equity.ts), or
// the SDK's NotFound for a parcel the pack does not hold.
async function txEquity(
  pack: Pack,
  i: Input,
  rb?: RecordBackend,
): Promise<unknown> {
  const urnIn = optStr(i, "urn");
  const stateIn = optStr(i, "state_fips");
  const countyIn = optStr(i, "county_fips");
  const apnIn = optStr(i, "apn");
  const byApn =
    stateIn !== undefined || countyIn !== undefined || apnIn !== undefined;
  if (
    (urnIn !== undefined) === byApn ||
    (byApn && (countyIn === undefined || apnIn === undefined))
  )
    throw new InputIssue([{ path: "", message: TX_EQUITY_WHICH_PARCEL }]);
  let urn: string;
  if (urnIn !== undefined) {
    const { kind, parts } = parse(urnIn);
    if (kind !== "parcel")
      throw new FactLotIdError(
        `"${urnIn}" is a ${kind} URN; registry_tx_equity_candidates needs a parcel URN`,
      );
    const state = (parts[0] ?? "").slice(3, 5);
    if (state !== TEXAS_FIPS)
      throw new InputIssue([{ path: "urn", message: texasOnly(state) }]);
    const withheld = txEquityWithheld((parts[0] ?? "").slice(5, 8));
    if (withheld) throw new InputIssue([{ path: "urn", message: withheld }]);
    urn = urnIn;
  } else {
    const state = stateIn ?? TEXAS_FIPS;
    if (state !== TEXAS_FIPS)
      throw new InputIssue([{ path: "state_fips", message: texasOnly(state) }]);
    const withheld = txEquityWithheld(countyIn!);
    if (withheld)
      throw new InputIssue([{ path: "county_fips", message: withheld }]);
    urn = await parcelUrn(pack, state, countyIn!, apnIn!, rb);
  }
  const record = servedByRecord(rb, parcelCounty(urn));
  const entry = record ? undefined : await pack.entry(urn);
  if (!record && !entry) return notFound(pack, urn, rb);
  const num = (k: string): number => {
    const v = i[k];
    if (typeof v !== "number")
      throw new InputIssue([{ path: k, message: "expected number" }]);
    return v;
  };
  // The narrowing parameters: absent from a call the catalog checked before they existed.
  const flag = (k: string): boolean => {
    const v = i[k];
    if (v === undefined) return false;
    if (typeof v !== "boolean")
      throw new InputIssue([{ path: k, message: "expected boolean" }]);
    return v;
  };
  const codes = i.local_use_codes;
  if (
    codes !== undefined &&
    (!Array.isArray(codes) || codes.some((c) => typeof c !== "string"))
  )
    throw new InputIssue([
      { path: "local_use_codes", message: "expected array of strings" },
    ]);
  const params = {
    area_band: num("area_band"),
    year_band: num("year_band"),
    min_matches: num("min_matches"),
    limit: num("limit"),
    ...(i.tax_year === undefined ? {} : { tax_year: num("tax_year") }),
    same_building_class: flag("same_building_class"),
    same_local_use_code: flag("same_local_use_code"),
    ...(codes === undefined ? {} : { local_use_codes: codes as string[] }),
  };
  if (record) {
    // FactLot's own rule on the record's rows (record.ts), never the record's stand-in rule.
    const answer = await recordTxEquity(rb!, urn, params);
    if (!answer) return notFound(pack, urn, rb);
    return answer;
  }
  if (
    (params.same_local_use_code || params.local_use_codes) &&
    ((await pack.manifest()).equity?.rv ?? 1) < EQUITY_ROW_VERSION
  )
    throw new Unavailable(
      "this registry build holds no local use codes for candidates; same_local_use_code and local_use_codes need the next registry build",
    );
  return equityFromPack(pack, urn, entry!, params);
}

/** A tool error as runTool reports it, or undefined for an error that is not a tool outcome. */
function toolError(err: unknown, input?: Input): ToolError | undefined {
  if (err instanceof FactLotIdError)
    return { error: "FactLotIdError", message: err.message, issues: [] };
  if (err instanceof InputIssue)
    return { error: "InputError", message: err.message, issues: err.issues };
  if (err instanceof Missing)
    return {
      error: "NotFound",
      message: err.message,
      issues: [],
      coverage: err.coverage,
    };
  if (err instanceof Unavailable)
    return { error: "RegistryUnavailable", message: err.message, issues: [] };
  // The record bridge: a refused input names its field (an input error, never metered); no answer is unavailable.
  if (err instanceof BridgeInputError) {
    // The bridge names its own field (`q`); the caller sent `query` or `address`: say the field they sent.
    const sent =
      err.field === "q" && input
        ? typeof input.query === "string"
          ? "query"
          : "address"
        : err.field;
    const message =
      sent === err.field
        ? err.message
        : err.message.replace(new RegExp(`^${err.field}\\b`), sent);
    return {
      error: "InputError",
      message: `invalid input: ${message}`,
      issues: [{ path: sent, message }],
    };
  }
  if (err instanceof BridgeUnavailable)
    return {
      error: "RegistryUnavailable",
      message: "the registry's record source did not answer; try again shortly",
      issues: [],
    };
  if (err instanceof PoolTooLarge)
    return { error: "RegistryUnavailable", message: err.message, issues: [] };
  return undefined;
}

const TX_EQUITY_PARAMS = [
  "area_band",
  "year_band",
  "min_matches",
  "limit",
  "tax_year",
  "same_building_class",
  "same_local_use_code",
  "local_use_codes",
] as const;

// registry_tx_equity_candidates_batch (catalog.ts): each subject through the single-subject path, with its own
// checks and errors; the rule and notice once at the top.
async function txEquityBatch(
  pack: Pack,
  i: Input,
  rb?: RecordBackend,
): Promise<unknown> {
  const subjects = i.subjects;
  if (!Array.isArray(subjects))
    throw new InputIssue([{ path: "subjects", message: "expected array" }]);
  const params: Input = {};
  for (const k of TX_EQUITY_PARAMS) if (i[k] !== undefined) params[k] = i[k];
  const results: Input[] = [];
  for (const raw of subjects as Input[]) {
    const { id, ...subject } = raw;
    let answer: Input;
    try {
      answer = (await txEquity(pack, { ...subject, ...params }, rb)) as Input;
    } catch (err) {
      const error = toolError(err, { ...subject, ...params });
      // No registry is no answer for any subject: the whole call fails, as the single tool does.
      if (!error || error.error === "RegistryUnavailable") throw err;
      results.push({ id, error });
      continue;
    }
    const { notice: _notice, selection, ...rest } = answer;
    const { rule: _rule, ...perSubject } = selection as Input;
    void _notice;
    void _rule;
    results.push({ id, ...rest, selection: perSubject });
  }
  const errors = results.filter((r) => "error" in r).length;
  return {
    results,
    summary: {
      subjects: results.length,
      answered: results.length - errors,
      errors,
    },
    rule: TX_EQUITY_RULE,
    notice: TX_EQUITY_NOTICE,
  };
}

/** One registry tool call, as a ToolOutcome. Errors that are not tool outcomes are thrown. */
export async function runRegistryTool(
  pack: Pack,
  tool: string,
  input: unknown,
  record?: RecordBackend,
): Promise<ToolOutcome> {
  if (!(REGISTRY_TOOLS as readonly string[]).includes(tool))
    return {
      ok: false,
      error: {
        error: "UnknownTool",
        message: `no FactLot tool named "${tool}"`,
        issues: [],
      },
    };
  const i = (
    input && typeof input === "object" && !Array.isArray(input) ? input : {}
  ) as Input;
  try {
    return { ok: true, result: await run(pack, tool, i, record) };
  } catch (err) {
    const error = toolError(err, i);
    if (error) return { ok: false, error };
    throw err;
  }
}
