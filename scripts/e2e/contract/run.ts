// The contract test: FactLot's real tool code against the record's real functions, served locally, with no fake in
// between. See README.md in this folder.
//
//   RECORD_KIT_DIR=<record rebuild kit> npm run test:contract
//
// It rebuilds a scratch database with the record kit's own scripts (scripts/rebuild_local.sh, then every branch
// folder in the live order of scripts/apply_live_order.sh), loads the kit's state-99 registry fixture, creates three
// local login roles with random passwords (the exchange function and the registry bridge as members of record_fn,
// the mailer as a member of record_contact_reader) and two application tokens (one for the exchange, one of kind
// factlot_registry for the bridge), serves supabase/functions/exchange and supabase/functions/registry under Deno,
// and then runs, in separate processes:
//   1. exchange.contract.ts  fact_package_send / respond / status and the web page's own requests, every kind
//   2. registry.contract.ts  the record-backed registry source against the bridge
//   3. the ten stakeholder jobs (scripts/e2e/stakeholders/run.ts) with the real exchange in place of the fake
// Skips (exit 0, with the reason) when the record kit, Deno, psql or a local Postgres superuser is not available;
// CONTRACT_REQUIRED=1 turns a skip into a failure (use it before a deploy). No password or token is printed.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { HELD_CAPTURE_SHA256 } from "../stakeholders/fixtures.ts";
import { DB_NAME, asOwner, ownerSql, seedHeldCapture, viaSu } from "./db.ts";
import { exchangeJobsVerdict } from "./exchange_jobs.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const here = fileURLToPath(new URL(".", import.meta.url));
const required = process.env.CONTRACT_REQUIRED === "1";

function skip(reason: string): never {
  console.log(`test:contract SKIPPED: ${reason}`);
  if (required) {
    console.log("CONTRACT_REQUIRED=1: a skip is a failure");
    process.exit(1);
  }
  process.exit(0);
}

// --- prerequisites --------------------------------------------------------------------------------------------------
const kit = process.env.RECORD_KIT_DIR
  ? resolve(process.env.RECORD_KIT_DIR)
  : "";
if (!kit)
  skip(
    "RECORD_KIT_DIR is not set (the path of the record rebuild kit, the repository with scripts/rebuild_local.sh and supabase/functions/exchange)",
  );
for (const f of [
  "scripts/rebuild_local.sh",
  "scripts/apply_live_order.sh",
  "scripts/serve_exchange_local.ts",
  "scripts/serve_registry_local.ts",
  "tests/fixtures/adapter_equity_fixture.sql",
  "supabase/functions/exchange/index.ts",
  "supabase/functions/registry/handler.ts",
])
  if (!existsSync(join(kit, f))) skip(`RECORD_KIT_DIR has no ${f}`);
const deno = process.env.DENO || "deno";
if (spawnSync(deno, ["--version"], { encoding: "utf8" }).status !== 0)
  skip(`Deno is not installed (set DENO=<path to deno>; tried "${deno}")`);
if (spawnSync("psql", ["--version"], { encoding: "utf8" }).status !== 0)
  skip("psql is not installed");
const db = process.env.CONTRACT_DB ?? "record_contract";
if (!DB_NAME.test(db)) skip(`CONTRACT_DB "${db}" is not a plain database name`);
{
  const r = asOwner(
    `psql -X -d postgres -Atqc "select rolsuper from pg_roles where rolname = current_user"`,
  );
  if (r.status !== 0 || r.stdout.trim() !== "t")
    skip(
      `no local Postgres superuser through psql${viaSu() ? " (tried su postgres)" : " (set PGUSER/PGHOST)"}: ${(r.stderr.split("\n")[0] ?? "").slice(0, 160)}`,
    );
}

const PGHOST = "127.0.0.1";
const PGPORT = process.env.CONTRACT_PGPORT ?? "5432";
const stage = (s: string) => console.log(`== ${s}`);
const children: ChildProcess[] = [];
const stopAll = () => {
  for (const c of children) if (c.exitCode === null) c.kill("SIGTERM");
};
process.on("exit", stopAll);
process.on("SIGINT", () => {
  stopAll();
  process.exit(130);
});

// --- the record side ------------------------------------------------------------------------------------------------
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
// CONTRACT_SKIP_REBUILD=1 (while working on the test only): reuse the database as the last run left it.
const rebuild = process.env.CONTRACT_SKIP_REBUILD !== "1";
if (rebuild)
  stage(
    `rebuild ${db} with the record kit (rebuild_local.sh, apply_live_order.sh)`,
  );
for (const step of rebuild
  ? [
      `${q(join(kit, "scripts/rebuild_local.sh"))} ${db}`,
      `${q(join(kit, "scripts/apply_live_order.sh"))} ${db}`,
    ]
  : []) {
  const r = asOwner(step);
  if (r.status !== 0) {
    console.log(
      `FAILED: ${step.split("/").pop()}\n${(r.stdout + r.stderr)
        .split("\n")
        .filter((l) => /ERROR|FAILED|failed/.test(l))
        .slice(0, 5)
        .join("\n")}`,
    );
    process.exit(1);
  }
}
if (rebuild)
  ownerSql(
    db,
    readFileSync(
      join(kit, "tests/fixtures/adapter_equity_fixture.sql"),
      "utf8",
    ),
  );

const rand = (n: number) => randomBytes(n).toString("hex");
const secrets = {
  fn: rand(24),
  bridge: rand(24),
  mailer: rand(24),
  exchangeToken: `cre_${rand(20)}`,
  bridgeToken: `cre_${rand(20)}`,
};
const login = (name: string, group: string, pw: string) => `
do $$ begin if not exists (select 1 from pg_roles where rolname = '${name}') then create role ${name} login; end if; end $$;
alter role ${name} login inherit nosuperuser nobypassrls password '${pw}';
grant ${group} to ${name};`;
// Hex secrets only, so they are safe inside the statements; the SQL goes to psql's standard input.
ownerSql(
  db,
  [
    login("contract_exchange_fn", "record_fn", secrets.fn),
    login("contract_bridge_fn", "record_fn", secrets.bridge),
    login("contract_mailer", "record_contact_reader", secrets.mailer),
    `insert into ops.agent (name, kind, token_sha256) values ('contract exchange ${rand(3)}', 'factlot', sha256(convert_to('${secrets.exchangeToken}', 'UTF8')));`,
    `insert into ops.agent (name, kind, token_sha256) values ('contract registry ${rand(3)}', 'factlot_registry', sha256(convert_to('${secrets.bridgeToken}', 'UTF8')));`,
  ].join("\n"),
);
// The one capture the record holds for the fact sheet cases (an ops.capture row and a landed row 7 of a load of it,
// state 99, invented values); the broker job and the exchange contract cite it, and cite another the record does not hold.
seedHeldCapture(db, HELD_CAPTURE_SHA256);

async function freePort(): Promise<number> {
  return await new Promise((ok) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => ok(p));
    });
  });
}
const dbUrl = (user: string, pw: string) =>
  `postgres://${user}:${pw}@${PGHOST}:${PGPORT}/${db}`;

async function serve(
  name: string,
  script: string,
  args: string[],
  url: string,
): Promise<{ url: string; log: string[] }> {
  const port = await freePort();
  const log: string[] = [];
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    SUPABASE_DB_URL: url,
  };
  // A certificate file this user cannot read would stop Deno from starting a TLS client.
  for (const v of ["DENO_CERT", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS"]) {
    const f = env[v];
    if (f && spawnSync("test", ["-r", f]).status !== 0) delete env[v];
  }
  const c = spawn(
    deno,
    [
      "run",
      "--allow-net",
      "--allow-env",
      "--allow-read",
      join(kit, script),
      ...args,
      String(port),
    ],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  children.push(c);
  c.stdout!.on("data", (d) => log.push(String(d)));
  c.stderr!.on("data", (d) => log.push(String(d)));
  const base = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 600; i++) {
    if (c.exitCode !== null) break;
    try {
      const r = await fetch(base, { method: "OPTIONS" });
      await r.body?.cancel();
      return { url: base, log };
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  console.log(
    `FAILED: the ${name} did not start:\n${log.join("").slice(-1500)}`,
  );
  process.exit(1);
}

stage(
  "serve supabase/functions/exchange and supabase/functions/registry under Deno (logins of record_fn)",
);
const exchange = await serve(
  "exchange function",
  "scripts/serve_exchange_local.ts",
  [],
  dbUrl("contract_exchange_fn", secrets.fn),
);
const bridge = await serve(
  "registry bridge",
  "scripts/serve_registry_local.ts",
  [db],
  dbUrl("contract_bridge_fn", secrets.bridge),
);

const testEnv: Record<string, string> = {
  ...(process.env as Record<string, string>),
  FACTLOT_CONTRACT: "1",
  FACTLOT_EXCHANGE_URL: exchange.url,
  FACTLOT_EXCHANGE_TOKEN: secrets.exchangeToken,
  FACTLOT_EXCHANGE_SITE_URL: "https://record.example.invalid",
  RECORD_BRIDGE_URL: bridge.url,
  RECORD_BRIDGE_TOKEN: secrets.bridgeToken,
  RECORD_COUNTIES: "99005",
  CONTRACT_DB: db,
  CONTRACT_PGHOST: PGHOST,
  CONTRACT_PGPORT: PGPORT,
  CONTRACT_MAILER_USER: "contract_mailer",
  CONTRACT_MAILER_PASSWORD: secrets.mailer,
};
const node = [
  "--experimental-strip-types",
  "--conditions=factlot-source",
  "--import",
  "./scripts/test/workers-stub.mjs",
];
const scrub = (s: string) =>
  Object.values(secrets).reduce((t, v) => t.split(v).join("<secret>"), s);

function runNode(
  args: string[],
  env: Record<string, string>,
): Promise<{ code: number; out: string }> {
  return new Promise((ok) => {
    const c = spawn(process.execPath, [...node, ...args], {
      cwd: root,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(c);
    let out = "";
    c.stdout!.on("data", (d) => (out += String(d)));
    c.stderr!.on("data", (d) => (out += String(d)));
    c.on("close", (code) => ok({ code: code ?? 1, out: scrub(out) }));
  });
}

const summary: string[] = [];
let failed = false;
for (const [label, file] of [
  ["exchange", "exchange.contract.ts"],
  ["registry", "registry.contract.ts"],
] as const) {
  stage(`${label}: scripts/e2e/contract/${file}`);
  const r = await runNode(
    ["--test", "--test-reporter=tap", join(here, file)],
    testEnv,
  );
  const pass = Number(/^# pass (\d+)/m.exec(r.out)?.[1] ?? 0);
  const fail = Number(/^# fail (\d+)/m.exec(r.out)?.[1] ?? 0);
  for (const l of r.out.split("\n"))
    if (/^ {4}(not ok|ok) \d+ - /.test(l)) console.log(`   ${l.trim()}`);
  if (process.env.CONTRACT_VERBOSE === "1") console.log(r.out);
  if (r.code !== 0 || fail > 0 || pass === 0) {
    failed = true;
    console.log(
      `   server log (last lines):\n${scrub([...exchange.log, ...bridge.log].join("")).slice(-1500)}`,
    );
    console.log(
      r.out
        .split("\n")
        .filter((l) => /not ok|error:|Error|expected|actual|FAILED/.test(l))
        .slice(0, 40)
        .join("\n"),
    );
  }
  summary.push(`contract ${label}: ${pass} passed, ${fail} failed`);
}

stage(
  "stakeholder jobs with the real exchange (scripts/e2e/stakeholders/run.ts)",
);
const outFile = join(
  mkdtempSync(join(tmpdir(), "factlot-contract-")),
  "jobs.json",
);
const jobs = await runNode(
  [join(root, "scripts/e2e/stakeholders/run.ts"), "--out", outFile],
  {
    ...testEnv,
    FACTLOT_STAKEHOLDER_EXCHANGE: "real",
    FACTLOT_EXCHANGE_TOKEN: "",
  },
);
let jobLines: {
  id: string;
  status: string;
  exchange?: string;
  capability?: string;
}[] = [];
try {
  jobLines = (
    JSON.parse(readFileSync(outFile, "utf8")) as { jobs: typeof jobLines }
  ).jobs;
} catch {
  failed = true;
  console.log(jobs.out.slice(-3000));
}
for (const j of jobLines)
  console.log(
    `   ${j.status.padEnd(5)} ${j.id}${j.exchange ? ` (exchange: ${j.exchange})` : ""}${j.capability ? ` - ${j.capability}` : ""}`,
  );
const passed = jobLines.filter((j) => j.status === "PASS");
const real = jobLines.filter((j) => j.exchange === "real");
summary.push(
  `stakeholder jobs: ${passed.length}/${jobLines.length} PASS; ${real.filter((j) => j.status === "PASS").length} of them used the real exchange (${real.map((j) => j.id).join(", ") || "none"})`,
);
// Jobs that fell back to the fake would let this pass without testing the record: fail unless every designed job
// used the real exchange.
const reach = exchangeJobsVerdict(jobLines);
summary.push(`stakeholder jobs on the real exchange: ${reach.line}`);
if (!reach.ok) failed = true;
if (
  jobs.code !== 0 ||
  passed.length !== jobLines.length ||
  jobLines.length !== 10
) {
  failed = true;
  if (jobs.code !== 0)
    console.log(
      jobs.out
        .split("\n")
        .filter((l) => /FAIL|ERROR|Error/.test(l))
        .slice(0, 20)
        .join("\n"),
    );
}

stopAll();
stage("result");
for (const s of summary) console.log(s);
console.log(failed ? "test:contract FAILED" : "test:contract PASSED");
process.exit(failed ? 1 : 0);
