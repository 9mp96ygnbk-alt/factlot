// Database helpers of the contract test (scripts/e2e/contract): the scratch database's owner (to rebuild it with the
// record kit's scripts and to check what the record stored) and the mailer (the restricted contact-reader role).
//
// The owner is reached through psql as the local Postgres superuser: with PGUSER/PGHOST when they are set, and
// otherwise, when this process runs as root, as the postgres OS user (su postgres). No secret is ever passed on a
// command line: SQL that holds one is written to psql's standard input, and a password goes in PGPASSWORD.
import { spawnSync } from "node:child_process";

export const DB_NAME = /^[a-z][a-z0-9_]{0,40}$/;

/** True when psql runs as root without PGUSER, so the owner's commands go through su postgres. */
export function viaSu(): boolean {
  return (
    typeof process.getuid === "function" &&
    process.getuid() === 0 &&
    !process.env.PGUSER &&
    !process.env.PGHOST
  );
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Run a shell command line as the database owner (su postgres when needed). */
export function asOwner(
  line: string,
  input?: string,
  timeoutMs = 600_000,
): { status: number; stdout: string; stderr: string } {
  const r = viaSu()
    ? spawnSync("su", ["postgres", "-c", line], {
        input,
        encoding: "utf8",
        timeout: timeoutMs,
      })
    : spawnSync("bash", ["-c", line], {
        input,
        encoding: "utf8",
        timeout: timeoutMs,
      });
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? String(r.error ?? ""),
  };
}

/** SQL as the database owner, from standard input; the rows as unaligned text. Throws with psql's error line. */
export function ownerSql(db: string, sql: string): string {
  if (!DB_NAME.test(db)) throw new Error(`not a scratch database name: ${db}`);
  const r = asOwner(
    `psql -X -d ${quote(db)} -v ON_ERROR_STOP=1 -Atq -f -`,
    `set client_min_messages = warning;\n${sql}`,
  );
  if (r.status !== 0)
    throw new Error(
      `psql (owner) failed: ${(r.stderr.match(/ERROR:.*$/m) ?? [r.stderr.trim().slice(0, 300)])[0]}`,
    );
  return r.stdout.trim();
}

/** One JSON value from the owner's query (the query must return one jsonb column, one row). */
export function ownerJson<T = unknown>(db: string, sql: string): T {
  return JSON.parse(ownerSql(db, sql) || "null") as T;
}

export interface Login {
  user: string;
  password: string;
  host: string;
  port: string;
  db: string;
}

/** SQL as a login role over TCP (PGPASSWORD in the environment, never on the command line). */
export function loginSql(l: Login, sql: string): string {
  const r = spawnSync(
    "psql",
    [
      "-X",
      "-h",
      l.host,
      "-p",
      l.port,
      "-U",
      l.user,
      "-d",
      l.db,
      "-v",
      "ON_ERROR_STOP=1",
      "-Atq",
      "-f",
      "-",
    ],
    {
      input: sql,
      encoding: "utf8",
      env: { ...process.env, PGPASSWORD: l.password },
    },
  );
  if (r.status !== 0)
    throw new Error(
      `psql (${l.user}) failed: ${(r.stderr.match(/ERROR:.*$/m) ?? [r.stderr.trim().slice(0, 300)])[0]}`,
    );
  return r.stdout.trim();
}

/** The mailer login from the environment the runner sets (CONTRACT_MAILER_*). */
export function mailerFromEnv(): Login {
  const e = process.env;
  return {
    user: e.CONTRACT_MAILER_USER ?? "",
    password: e.CONTRACT_MAILER_PASSWORD ?? "",
    host: e.CONTRACT_PGHOST ?? "127.0.0.1",
    port: e.CONTRACT_PGPORT ?? "5432",
    db: e.CONTRACT_DB ?? "",
  };
}

/**
 * The mailer: claims the outbox through exchange_private.outbox_claim as the contact-reader role (never as the
 * owner), marks each row sent, and returns the one-time code addressed to `address`. Throws when none is there.
 */
export function mailCode(mailer: Login, address: string): string {
  const out = loginSql(
    mailer,
    "select id || E'\\t' || to_email || E'\\t' || coalesce(body->>'code', '') from exchange_private.outbox_claim(100);",
  );
  let code: string | undefined;
  for (const line of out.split("\n").filter(Boolean)) {
    const [id, to, c] = line.split("\t");
    if (to?.toLowerCase() === address.toLowerCase() && c) code = c;
    loginSql(mailer, `select exchange_private.outbox_done(${Number(id)});`);
  }
  if (!code || !/^\d{6}$/.test(code))
    throw new Error("no one-time code reached the outbox for that address");
  return code;
}

/**
 * Make the scratch record hold a capture, the way the record's own HTTP test does: an invented test source of the
 * reserved state code 99, one ops.capture row with this SHA-256, one standardized load of it and its landed row
 * `row` (state 99, invented values). A fact sheet item citing "row <row>" of that capture is then proven by the
 * record. Safe to run again (it does nothing when the capture is already held).
 */
export function seedHeldCapture(
  db: string,
  captureSha256: string,
  row = 7,
): void {
  if (!/^[a-f0-9]{64}$/.test(captureSha256))
    throw new Error("a capture SHA-256 is 64 lower-case hex characters");
  ownerSql(
    db,
    `insert into ref.state (state_fips, usps, name) values ('99', 'ZZ', 'Test State') on conflict do nothing;
create table if not exists landed.row_99 partition of landed.row for values in ('99');
do $$
declare src bigint; ld bigint;
begin
  if exists (select 1 from ops.capture where sha256 = '${captureSha256}') then return; end if;
  insert into ops.source (slug, name, state_fips, kind, url, status, use_collect, use_serve_people, use_serve_ai, use_redistribute, attribution, license, is_test)
  values ('zz-contract-held-${captureSha256.slice(0, 8)}', 'Test roll (contract, invented)', '99', 'bulk_file', 'https://example.invalid/contract-roll', 'approved', 'allowed', 'allowed', 'allowed', 'unknown', 'Test roll', 'public record', true)
  returning id into src;
  insert into ops.capture (sha256, source_id, url, storage_bucket, storage_path, fetched_by, bytes, hash_verified)
  values ('${captureSha256}', src, 'https://example.invalid/contract-roll/roll.csv', 'raw', 'zz-contract-held/${captureSha256}', 'server', 10, true);
  insert into ops.load (source_id, capture_sha256, state_fips, as_of, tax_year, status)
  values (src, '${captureSha256}', '99', '2026-11-01', 2026, 'standardized') returning id into ld;
  insert into landed.row (state_fips, load_id, row_num, data) values ('99', ld, ${Number(row)}, '{"invented": true}');
end $$;`,
  );
}

/** The record's measure rows for one package (ops.reliance_ledger): who relied on which item, and whether it counted. */
export function relianceLedger(
  db: string,
  packageId: string,
): {
  item_key: string;
  relied_by: string;
  counted: boolean;
  not_counted_reasons: unknown;
}[] {
  if (!/^[0-9a-f-]{36}$/.test(packageId)) throw new Error("not a package id");
  return ownerJson(
    db,
    `select coalesce(jsonb_agg(jsonb_build_object('item_key', split_part(item_key, '@', 1), 'relied_by', relied_by, 'counted', counted, 'not_counted_reasons', to_jsonb(not_counted_reasons)) order by reliance_id), '[]'::jsonb)
     from ops.reliance_ledger where package_id = '${packageId}';`,
  );
}

/** The measure's cross-party reliance counts for this year (ops.north_star): real and test. */
export function northStarCounts(db: string): { real: number; test: number } {
  return ownerJson(
    db,
    `select coalesce((select jsonb_build_object('real', cross_party_reliances::int, 'test', test_cross_party_reliances::int)
       from ops.north_star where year = extract(year from current_date)::int), '{"real":0,"test":0}'::jsonb);`,
  );
}
