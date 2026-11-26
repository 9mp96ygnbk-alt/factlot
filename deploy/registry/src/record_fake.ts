/**
 * A fake record bridge for tests and local replays: it serves JSON captured from the record's api.* functions on the
 * record rebuild kit's fixture (spec/registry/record/api_capture.json, written by the record repository's
 * tests/adapter_capture.sql), the way the bridge (supabase/functions/registry/handler.ts) serves the live functions.
 *
 * The record's fixtures use the reserved state code 99 (county 005). The candidate tool is Texas-only, so the fake
 * serves them as an invented Texas county, 48995 (no Texas county has that code): state 99 ↔ 48, county 005 ↔ 995,
 * "ZZ" ↔ "TX". Nothing else is changed.
 *
 * What the fake does itself, because the capture cannot hold every argument: it keys parcel numbers with FactLot's
 * parcel rule 2 (the record's ops.parcel_key is its port), and it applies equity_pool's area window to the captured
 * whole pool (every area), as the SQL does (area_min <= area <= area_max; base_count unchanged).
 */
import { normalizeApn } from "@factlot/id";

import { BridgeInputError, type RecordBridge } from "./record.ts";

type Row = Record<string, unknown>;

export interface ApiCapture {
  coverage: Row;
  resolve: Record<string, Row>;
  get: Record<string, { history: Row; current: Row }>;
  search_address: Record<string, Row>;
  equity_subject: Record<string, Row>;
  equity_pool: Record<string, Record<string, Row>>;
  not_found: { get: Row; equity_subject: Row };
}

export const FAKE_STATE = "48";
export const FAKE_COUNTY = "995";
const CAPTURED_STATE = "99";
const CAPTURED_COUNTY = "005";

/** The capture as the fake serves it: state 99 county 005 relabelled as Texas county 48995. */
export function relabel<T>(v: T): T {
  const walk = (x: unknown, key?: string): unknown => {
    if (Array.isArray(x))
      return key === "states"
        ? x.map((s) => (s === "ZZ" ? "TX" : s))
        : x.map((y) => walk(y));
    if (x && typeof x === "object")
      return Object.fromEntries(
        Object.entries(x).map(([k, y]) => [k, walk(y, k)]),
      );
    if (key === "state_fips" && x === CAPTURED_STATE) return FAKE_STATE;
    if (key === "county_fips" && x === CAPTURED_COUNTY) return FAKE_COUNTY;
    if (key === "county_fips5" && x === `${CAPTURED_STATE}${CAPTURED_COUNTY}`)
      return `${FAKE_STATE}${FAKE_COUNTY}`;
    if (key === "state" && x === "ZZ") return "TX";
    return x;
  };
  return walk(v) as T;
}

/**
 * The capture in the record's newer answer shape (one-store-adapter 20261126d and e): every parcel card and every
 * coverage county carries `county_fips5` (state code and county code) beside `county`, and `county` is null where
 * the record holds no county name (as on live, where ref.county is empty); the coverage answer is served from a
 * snapshot and says when it was counted (`computed_at`, `from_snapshot`, `snapshot_max_age_seconds`).
 */
export function withCountyCodes(
  capture: ApiCapture,
  opts: { namesHeld?: boolean; computedAt?: string } = {},
): ApiCapture {
  const walk = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(walk);
    if (!x || typeof x !== "object") return x;
    const o = Object.fromEntries(
      Object.entries(x).map(([k, v]) => [k, walk(v)]),
    ) as Row;
    if (
      typeof o.state_fips === "string" &&
      typeof o.county_fips === "string" &&
      "county" in o
    ) {
      o.county_fips5 = `${o.state_fips}${o.county_fips}`;
      if (opts.namesHeld !== true) o.county = null;
    }
    return o;
  };
  const out = walk(capture) as ApiCapture;
  out.coverage = {
    ...out.coverage,
    computed_at: opts.computedAt ?? "2026-11-26T05:00:00.123456+00:00",
    from_snapshot: true,
    snapshot_max_age_seconds: 7200,
  };
  return out;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** A fake bridge over a capture. `calls` records each operation for assertions. */
export function fakeBridge(
  capture: ApiCapture,
): RecordBridge & { calls: [string, Row][] } {
  const cap = relabel(capture);
  const calls: [string, Row][] = [];
  const inCounty = (a: Row) =>
    a.state_fips === FAKE_STATE && a.county_fips === FAKE_COUNTY;
  const resolve = (a: Row): Row => {
    if (typeof a.apn !== "string" || !a.apn.trim())
      throw new BridgeInputError("apn", "apn: give at least 1 character");
    if (inCounty(a)) {
      let key: string | null;
      try {
        key = normalizeApn(a.apn);
      } catch {
        key = null;
      }
      for (const [apn, ans] of Object.entries(cap.resolve))
        if (ans.found === true && key !== null && normalizeApn(apn) === key)
          return clone(ans);
    }
    return clone(cap.resolve["NO-SUCH-1"]!);
  };
  const get = (rid: string, history: boolean): Row => {
    const g = cap.get[rid.trim().toUpperCase().replace(/^PAR_/, "par_")];
    return clone(g ? (history ? g.history : g.current) : cap.not_found.get);
  };
  return {
    calls,
    call(op, args) {
      calls.push([op, args]);
      switch (op) {
        case "coverage":
          return Promise.resolve(clone(cap.coverage));
        case "resolve_parcel":
          return Promise.resolve(resolve(args));
        case "get": {
          const history = args.history !== false;
          if (typeof args.record_id === "string")
            return Promise.resolve(get(args.record_id, history));
          const r = resolve(args);
          if (r.found !== true) return Promise.resolve(r);
          return Promise.resolve(
            get(String((r.parcel as Row).record_id), history),
          );
        }
        case "search_address": {
          const q = String(args.q ?? "");
          if (q.trim().length < 3)
            return Promise.reject(
              new BridgeInputError("q", "q: give at least 3 characters"),
            );
          const hit = inCounty(args) ? cap.search_address[q] : undefined;
          const out = clone(
            hit ?? { results: [], coverage: { county_loaded: inCounty(args) } },
          );
          out.results = ((out.results as Row[]) ?? []).slice(
            0,
            Number(args.limit ?? 10),
          );
          // The record's address search carries a rights block (the captured one: the rights of each source its
          // cards name; an empty list when nothing is found).
          if (!hit) out.rights = [];
          return Promise.resolve(out);
        }
        case "equity_subject":
          return Promise.resolve(
            clone(
              cap.equity_subject[String(args.record_id)] ??
                cap.not_found.equity_subject,
            ),
          );
        case "equity_pool": {
          const lo = Number(args.area_min);
          const hi = Number(args.area_max);
          if (!(lo <= hi))
            return Promise.reject(
              new BridgeInputError(
                "area_min",
                "area_min: must be no larger than area_max",
              ),
            );
          const byYear = cap.equity_pool[String(args.record_id)];
          if (!byYear)
            return Promise.resolve(clone(cap.not_found.equity_subject));
          const pool = byYear[String(args.tax_year)];
          if (!pool)
            throw new Error(
              `the capture holds no pool for tax year ${String(args.tax_year)}`,
            );
          const out = clone(pool);
          out.rows = ((out.rows as Row[]) ?? []).filter((r) => {
            const f = (r.facts as Row).building_area_sf as Row | undefined;
            const area = Number(f?.value_num ?? f?.value);
            return area >= lo && area <= hi;
          });
          return Promise.resolve(out);
        }
      }
      return Promise.reject(
        new BridgeInputError("op", `op: no operation ${op}`),
      );
    },
  };
}

/**
 * The fake as an HTTP endpoint (a fetch function), speaking the bridge's protocol: a bearer token, {op, args}, and
 * {ok, result} or a 400 input error naming its field. For tests of the Worker's HTTP bridge client.
 */
export function fakeBridgeFetch(
  bridge: RecordBridge,
  token: string,
): (req: Request) => Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  return async (req) => {
    if (req.headers.get("authorization") !== `Bearer ${token}`)
      return json(
        {
          ok: false,
          error: {
            error: "Unauthorized",
            message: "the application token is not valid",
          },
        },
        401,
      );
    const { op, args } = (await req.json()) as { op: string; args: Row };
    try {
      return json({ ok: true, result: await bridge.call(op, args ?? {}) });
    } catch (err) {
      if (err instanceof BridgeInputError)
        return json(
          {
            ok: false,
            error: {
              error: "InputError",
              field: err.field,
              message: err.message,
              issues: [{ path: err.field, message: err.message }],
            },
            metered: false,
          },
          400,
        );
      return json(
        {
          ok: false,
          error: { error: "InternalError", message: "something went wrong" },
        },
        500,
      );
    }
  };
}
