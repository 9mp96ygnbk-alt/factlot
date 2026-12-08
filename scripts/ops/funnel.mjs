#!/usr/bin/env node
// Prints today's and the last N days' FactLot visitor, click, engagement, and conversion funnel
// report directly from the production Cloudflare KV usage namespace (no extra secrets required).
//
//   npm run ops:funnel                   today + last 7 days
//   npm run ops:funnel -- --days 14      today + last 14 days
//   npm run ops:funnel -- --json         JSON output
//   npm run ops:funnel -- --fixture <d>  read local fixture JSON files
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildFunnelReport,
  formatFunnelReport,
  parseRecords,
  windowWithToday,
} from "./funnel-lib.mjs";
import { jsonOf, namespaceId } from "./usage.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const worker = join(here, "../../deploy/cloudflare");
const PREFIX = "usage:v1:";

function parseArgs(argv) {
  const out = { json: false, days: 7 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--days") out.days = Math.max(1, Number(argv[++i]) || 7);
    else if (["--fixture", "--today", "--namespace-id"].includes(a))
      out[a.slice(2)] = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function wrangler(rest) {
  const [cmd, ...pre] = (process.env.WRANGLER ?? "npx --yes wrangler@4").split(
    " ",
  );
  return execFileSync(cmd, [...pre, ...rest], {
    cwd: worker,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function fetchRecords(namespace, days) {
  const values = [];
  for (const day of days) {
    const listed = jsonOf(
      wrangler([
        "kv",
        "key",
        "list",
        "--remote",
        "--namespace-id",
        namespace,
        "--prefix",
        `${PREFIX}${day}:`,
      ]),
    );
    const names = listed.map((k) => k.name);
    for (let i = 0; i < names.length; i += 50) {
      const dir = mkdtempSync(join(tmpdir(), "factlot-funnel-"));
      const file = join(dir, "keys.json");
      writeFileSync(file, JSON.stringify(names.slice(i, i + 50)));
      try {
        const got = jsonOf(
          wrangler([
            "kv",
            "bulk",
            "get",
            file,
            "--remote",
            "--namespace-id",
            namespace,
          ]),
        );
        for (const v of Object.values(got))
          if (typeof v === "string") values.push(v);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  return parseRecords(values);
}

function fixtureRecords(dir) {
  return parseRecords(
    readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => readFileSync(join(dir, f), "utf8")),
  );
}

function main() {
  const opt = parseArgs(process.argv.slice(2));
  const today = opt.today ?? new Date().toISOString().slice(0, 10);
  const { window: days } = windowWithToday(today, opt.days);
  let records;
  if (opt.fixture) {
    records = fixtureRecords(opt.fixture);
  } else {
    const ns =
      opt["namespace-id"] ??
      namespaceId(readFileSync(join(worker, "wrangler.jsonc"), "utf8"));
    if (!ns) throw new Error("KEYS namespace id not found in wrangler.jsonc");
    records = fetchRecords(ns, days);
  }
  const report = buildFunnelReport(records, today, opt.days);
  console.log(
    opt.json ? JSON.stringify(report, null, 2) : formatFunnelReport(report),
  );
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === join(process.argv[1])
) {
  main();
}
