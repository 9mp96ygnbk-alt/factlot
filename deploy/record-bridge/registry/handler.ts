// The registry bridge's request handling, without a database driver, so it can be tested on its own (handler.test.ts)
// and wired to Postgres by index.ts.
//
// The bridge exposes the record's api.* functions (supabase/branches/one-store-adapter) to FactLot over HTTPS.
//
//   POST {"op": "<operation>", "args": {...}}   Authorization: Bearer cre_<hex>   →   200 {"ok": true, "result": ...}
//
// - Every operation needs an application token of the agent reserved for this bridge (api.bridge_agent: an active
//   ops.agent of kind 'factlot_registry'; a collector's or any other agent's token is refused). Missing: 401. Not
//   valid: 401. Nothing is answered without one.
// - The body is at most 64 KB counted in bytes; reading stops at the limit (413). A NUL character in any text
//   argument is an input error naming the field (Postgres text cannot hold it).
// - search_address takes the search text as `q` or, as FactLot's tool names it, `query`; an error names the one sent.
// - Input errors are typed and name the field: 400 {"ok": false, "error": {"error": "InputError", "field": "<name>",
//   "message": "...", "issues": [{"path": "<name>", "message": "..."}]}, "metered": false}. They are never counted as
//   lookups ("metered": false says so to the caller, which does the counting).
// - Rights are enforced in the database (api.served, cleared loads only); the bridge adds nothing and widens nothing.
// - "Not found" and "not cleared" are one answer, as the api.* functions give it.

export interface Db {
  /** The agent id behind an application token reserved for the bridge, or null when the token is not valid for it. */
  authenticate(token: string): Promise<string | null>;
  /** One api.* function's JSON answer. Throws DbInputError for an input the function refuses (SQLSTATE 22023). */
  call(fn: ApiFunction, args: unknown[]): Promise<unknown>;
}

export type ApiFunction =
  | "registry_coverage"
  | "registry_resolve_parcel"
  | "registry_get"
  | "registry_get_batch"
  | "registry_search_address"
  | "registry_candidates"
  | "registry_owned_by"
  | "registry_equity_subject"
  | "registry_equity_pool";

/** The SQL argument types of each function, in order (index.ts casts each parameter to these). */
export const API_SIGNATURES: Record<ApiFunction, string[]> = {
  registry_coverage: ["text"],
  registry_resolve_parcel: ["text", "text", "text"],
  registry_get: ["text", "boolean"],
  registry_get_batch: ["text[]", "boolean"],
  registry_search_address: ["text", "text", "text", "int"],
  registry_candidates: ["text", "int"],
  registry_owned_by: ["text", "text", "int"],
  registry_equity_subject: ["text"],
  registry_equity_pool: ["text", "int", "float8", "float8", "int"],
};

/** An input the database refused (raise ... using errcode '22023', message "<field>: <what to give>"). */
export class DbInputError extends Error {}

export class InputError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.field = field;
  }
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The part of a postgres.js client sqlDb uses. */
export interface SqlLike {
  (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<Record<string, unknown>[]>;
  unsafe(query: string, params: unknown[]): Promise<Record<string, unknown>[]>;
}

/** The Db of a postgres.js client: api.bridge_agent, and api.<fn> with each parameter cast to its SQL type. */
export function sqlDb(sql: SqlLike): Db {
  return {
    async authenticate(token) {
      // Only the agent reserved for this bridge (kind factlot_registry), never any active token (review P6).
      const [r] = await sql`select api.bridge_agent(${token}) as id`;
      return (r?.id as string | null | undefined) ?? null;
    },
    async call(fn, args) {
      // The function name comes from the fixed list above, never from the request; arguments are parameters.
      if (!Object.hasOwn(API_SIGNATURES, fn))
        throw new Error(`no api function ${fn}`);
      const params = API_SIGNATURES[fn]
        .map((t, i) => `$${i + 1}::${t}`)
        .join(", ");
      try {
        const [r] = await sql.unsafe(`select api.${fn}(${params}) as r`, args);
        return r?.r ?? null;
      } catch (e) {
        if ((e as { code?: string }).code === "22023")
          throw new DbInputError((e as Error).message);
        throw e;
      }
    },
  };
}

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, authorization",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });

const MAX_BODY = 64 * 1024;
const RECORD_ID = /^\s*par_[0-9a-hjkmnp-tv-z]{13}\s*$/i;

type Args = Record<string, unknown>;

function has(a: Args, k: string): boolean {
  return a[k] !== undefined && a[k] !== null;
}
function fips(
  a: Args,
  k: string,
  digits: number,
  required = true,
): string | null {
  if (!has(a, k)) {
    if (required)
      throw new InputError(k, `${k}: give the ${digits}-digit FIPS code`);
    return null;
  }
  const v = a[k];
  if (typeof v !== "string" || !new RegExp(`^[0-9]{${digits}}$`).test(v))
    throw new InputError(
      k,
      `${k}: expected a ${digits}-digit FIPS code as a string`,
    );
  return v;
}
function text(a: Args, k: string, max: number, min = 1, name = k): string {
  const v = a[k];
  if (typeof v !== "string")
    throw new InputError(name, `${name}: expected a string`);
  if (v.includes("\u0000"))
    throw new InputError(name, `${name}: must not contain a NUL character`);
  if (v.trim().length < min)
    throw new InputError(
      name,
      `${name}: give at least ${min} character${min === 1 ? "" : "s"}`,
    );
  if (v.length > max)
    throw new InputError(name, `${name}: at most ${max} characters`);
  return v;
}
function recordId(a: Args, k = "record_id"): string {
  const v = a[k];
  if (typeof v !== "string" || !RECORD_ID.test(v))
    throw new InputError(
      k,
      `${k}: expected a parcel Record ID (par_ and 13 characters)`,
    );
  return v.trim();
}
function int(
  a: Args,
  k: string,
  lo: number,
  hi: number,
  dflt?: number,
): number {
  if (!has(a, k)) {
    if (dflt === undefined)
      throw new InputError(k, `${k}: give an integer from ${lo} to ${hi}`);
    return dflt;
  }
  const v = a[k];
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi)
    throw new InputError(k, `${k}: expected an integer from ${lo} to ${hi}`);
  return v;
}
function num(a: Args, k: string): number {
  const v = a[k];
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0)
    throw new InputError(k, `${k}: expected a finite number, 0 or more`);
  return v;
}
function bool(a: Args, k: string, dflt: boolean): boolean {
  if (!has(a, k)) return dflt;
  if (typeof a[k] !== "boolean")
    throw new InputError(k, `${k}: expected true or false`);
  return a[k] as boolean;
}
function only(a: Args, allowed: string[]): void {
  for (const k of Object.keys(a))
    if (!allowed.includes(k))
      throw new InputError(
        k,
        `${k}: not an argument of this operation (expected ${allowed.join(", ")})`,
      );
}

type Op = (a: Args, db: Db) => Promise<unknown>;

/** The operations, each checking its arguments before any database call. */
export const OPS: Record<string, Op> = {
  coverage: (a, db) => {
    only(a, ["state_fips"]);
    return db.call("registry_coverage", [fips(a, "state_fips", 2, false)]);
  },
  resolve_parcel: (a, db) => {
    only(a, ["state_fips", "county_fips", "apn"]);
    return db.call("registry_resolve_parcel", [
      fips(a, "state_fips", 2),
      fips(a, "county_fips", 3),
      text(a, "apn", 64),
    ]);
  },
  // One parcel by Record ID, or by county and parcel number (resolved first; a miss is the resolve answer).
  get: async (a, db) => {
    only(a, ["record_id", "state_fips", "county_fips", "apn", "history"]);
    const history = bool(a, "history", true);
    const byApn =
      has(a, "apn") || has(a, "county_fips") || has(a, "state_fips");
    if (has(a, "record_id") === byApn)
      throw new InputError(
        "record_id",
        "record_id: give record_id, or state_fips, county_fips and apn (not both)",
      );
    if (has(a, "record_id"))
      return db.call("registry_get", [recordId(a), history]);
    const resolved = (await db.call("registry_resolve_parcel", [
      fips(a, "state_fips", 2),
      fips(a, "county_fips", 3),
      text(a, "apn", 64),
    ])) as { found?: boolean; parcel?: { record_id?: string } };
    if (!resolved?.found || !resolved.parcel?.record_id) return resolved;
    return db.call("registry_get", [resolved.parcel.record_id, history]);
  },
  get_batch: (a, db) => {
    only(a, ["record_ids", "history"]);
    const ids = a.record_ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100)
      throw new InputError(
        "record_ids",
        "record_ids: give between 1 and 100 Record IDs",
      );
    ids.forEach((id, i) => {
      if (typeof id !== "string" || !RECORD_ID.test(id))
        throw new InputError(
          `record_ids[${i}]`,
          `record_ids[${i}]: expected a parcel Record ID (par_ and 13 characters)`,
        );
    });
    return db.call("registry_get_batch", [
      ids.map((x) => String(x).trim()),
      bool(a, "history", false),
    ]);
  },
  search_address: async (a, db) => {
    only(a, ["state_fips", "county_fips", "q", "query", "limit"]);
    // FactLot's tool calls the search text `query`; the bridge's own name is `q`. Either is accepted, and an error
    // names the one the caller sent.
    if (has(a, "q") && has(a, "query"))
      throw new InputError(
        "query",
        "query: give the search text as query or q, not both",
      );
    const name = has(a, "query") ? "query" : "q";
    const out = (await db.call("registry_search_address", [
      fips(a, "state_fips", 2),
      fips(a, "county_fips", 3),
      text(a, name, 200, 3),
      int(a, "limit", 1, 50, 10),
    ])) as { error?: string; field?: string };
    if (out && typeof out.error === "string") {
      const field =
        out.field === "q" || out.field === undefined ? name : out.field;
      throw new InputError(field, out.error.replace(/^q:/, `${field}:`));
    }
    return out;
  },
  candidates: (a, db) => {
    only(a, ["record_id", "limit"]);
    return db.call("registry_candidates", [
      recordId(a),
      int(a, "limit", 1, 100, 25),
    ]);
  },
  owned_by: (a, db) => {
    only(a, ["state_fips", "owner_key", "limit"]);
    return db.call("registry_owned_by", [
      fips(a, "state_fips", 2),
      text(a, "owner_key", 200),
      int(a, "limit", 1, 200, 50),
    ]);
  },
  equity_subject: (a, db) => {
    only(a, ["record_id"]);
    return db.call("registry_equity_subject", [recordId(a)]);
  },
  equity_pool: (a, db) => {
    only(a, ["record_id", "tax_year", "area_min", "area_max", "max_rows"]);
    const lo = num(a, "area_min");
    const hi = num(a, "area_max");
    if (lo > hi)
      throw new InputError(
        "area_min",
        "area_min: must be no larger than area_max",
      );
    return db.call("registry_equity_pool", [
      recordId(a),
      int(a, "tax_year", 1900, 2100),
      lo,
      hi,
      int(a, "max_rows", 1, 20000, 20000),
    ]);
  },
};

/** The body as text, at most `max` bytes: refused from a declared length, and reading stops once past the limit. */
async function readBody(req: Request, max: number): Promise<string> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max)
    throw new HttpError(413, "request is too large");
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, "request is too large");
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

function inputError(e: InputError) {
  return json(
    {
      ok: false,
      error: {
        error: "InputError",
        field: e.field,
        message: e.message,
        issues: [{ path: e.field, message: e.message }],
      },
      metered: false,
    },
    400,
  );
}

/** One request to the bridge. `log` receives unexpected errors only (never a token or an input). */
export async function handle(
  req: Request,
  db: Db,
  log: (e: unknown) => void = () => {},
): Promise<Response> {
  if (req.method === "OPTIONS")
    return new Response(null, { status: 204, headers: CORS });
  try {
    if (req.method !== "POST") throw new HttpError(405, "POST a JSON body");
    const auth = req.headers.get("authorization") ?? "";
    const m = /^Bearer\s+(cre_[0-9a-f]+)$/i.exec(auth);
    if (!m)
      throw new HttpError(
        401,
        "an application token is required (Authorization: Bearer cre_...)",
      );
    if (!(await db.authenticate(m[1]!)))
      throw new HttpError(401, "the application token is not valid");
    const body = await readBody(req, MAX_BODY);
    let b: unknown;
    try {
      b = JSON.parse(body);
    } catch {
      throw new InputError("body", "body: must be JSON");
    }
    if (!b || typeof b !== "object" || Array.isArray(b))
      throw new InputError("body", "body: must be a JSON object");
    const { op, args = {} } = b as { op?: unknown; args?: unknown };
    if (typeof op !== "string" || !Object.hasOwn(OPS, op))
      throw new InputError(
        "op",
        `op: expected one of ${Object.keys(OPS).join(", ")}`,
      );
    if (!args || typeof args !== "object" || Array.isArray(args))
      throw new InputError("args", "args: must be a JSON object");
    return json({ ok: true, result: await OPS[op]!(args as Args, db) });
  } catch (e) {
    if (e instanceof InputError) return inputError(e);
    if (e instanceof DbInputError) {
      const field = /^([a-z_]+):/.exec(e.message)?.[1] ?? "args";
      return inputError(new InputError(field, e.message));
    }
    if (e instanceof HttpError)
      return json(
        {
          ok: false,
          error: {
            error:
              e.status === 401
                ? "Unauthorized"
                : e.status === 413
                  ? "TooLarge"
                  : "BadRequest",
            message: e.message,
          },
        },
        e.status,
      );
    log(e);
    return json(
      {
        ok: false,
        error: { error: "InternalError", message: "something went wrong" },
      },
      500,
    );
  }
}
