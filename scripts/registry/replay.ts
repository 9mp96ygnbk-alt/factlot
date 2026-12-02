// Replays recorded registry calls against two backends and reports, per call, whether the answers agree.
//
//   node --experimental-strip-types --conditions=factlot-source --import ./scripts/test/workers-stub.mjs \
//     scripts/registry/replay.ts --calls <calls.jsonl> --pack <pack dir> [--fake-capture <api_capture.json>] \
//     [--counties 48995,...] [--out <report.json>] [--show <n>]
//
// Backend A answers from the pack alone (today's hosted registry). Backend B answers from the same pack with the
// counties of RECORD_COUNTIES (or --counties) served from the record: through the bridge named by RECORD_BRIDGE_URL
// and RECORD_BRIDGE_TOKEN, or, with --fake-capture, through the fake bridge over a capture of the record's functions
// (deploy/registry/src/record_fake.ts; its county is 48995). The token is read from the environment only and never
// printed.
//
// Calls file: one JSON object per line, {"tool": "registry_get", "input": {...}} (or "arguments" for "input", or
// "name" for "tool"); other keys (a recorded answer, a time) are ignored; blank lines and lines starting with "#"
// are skipped. A line that is not such an object stops the run with its line number.
//
// Per call the report says:
//   agree      the two outcomes are the same JSON;
//   explained  they differ, and the difference is explained by newer data: both outcomes are of the same kind (both
//              answers, or the same error), the newest as-of date in each differs, and every differing path lies in a
//              dated part of the answer (DATED_PARTS);
//   differ     any other difference.
// with the differing paths ($.result.facts[2].value, ...) and each backend's time in milliseconds.
import { readFileSync, writeFileSync } from "node:fs";

import { fileAssets } from "../../deploy/registry/src/file_assets.ts";
import {
  recordBackendFromEnv,
  type RecordBackend,
} from "../../deploy/registry/src/record.ts";
import {
  fakeBridge,
  type ApiCapture,
} from "../../deploy/registry/src/record_fake.ts";
import { Pack, assetsSource } from "../../deploy/registry/src/store.ts";
import {
  runRegistryTool,
  type ToolOutcome,
} from "../../deploy/registry/src/tools.ts";

type Row = Record<string, unknown>;

export interface ReplayCall {
  /** 1-based line number in the calls file. */
  line: number;
  tool: string;
  input: Row;
}

/** The calls of a JSONL recording. Throws with the line number for a line that is not a call. */
export function readRecording(text: string): ReplayCall[] {
  const out: ReplayCall[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      throw new Error(`line ${i + 1}: not JSON`);
    }
    const o = (v ?? {}) as Row;
    const tool = o.tool ?? o.name;
    const input = o.input ?? o.arguments ?? {};
    if (
      typeof tool !== "string" ||
      !input ||
      typeof input !== "object" ||
      Array.isArray(input)
    )
      throw new Error(
        `line ${i + 1}: expected {"tool": "...", "input": {...}}`,
      );
    out.push({ line: i + 1, tool, input: input as Row });
  });
  return out;
}

/** Keys that identify the objects of a list (a list keyed by one is compared by it, not by position). */
const LIST_KEYS = ["region", "urn", "id", "document_id"];

function listKey(a: unknown[], b: unknown[]): string | null {
  for (const k of LIST_KEYS) {
    const ok = [a, b].every((l) => {
      const seen = new Set<string>();
      return l.every((x) => {
        const v = x && typeof x === "object" ? (x as Row)[k] : undefined;
        if (typeof v !== "string" || seen.has(v)) return false;
        seen.add(v);
        return true;
      });
    });
    if (ok && (a.length || b.length)) return k;
  }
  return null;
}

/**
 * The JSON paths at which two values differ (a key on one side only is a difference at that key). Lists of objects
 * with a unique region, urn, id or document_id are compared by it ("$.result.counties[region=us-48995]"), so one
 * added entry is one difference; other lists by position.
 */
export function diffPaths(a: unknown, b: unknown, path = "$"): string[] {
  if (a === b) return [];
  if (Array.isArray(a) && Array.isArray(b)) {
    const k = listKey(a, b);
    if (k) {
      const left = new Map(a.map((x) => [String((x as Row)[k]), x]));
      const right = new Map(b.map((x) => [String((x as Row)[k]), x]));
      const out: string[] = [];
      for (const v of [...new Set([...left.keys(), ...right.keys()])])
        out.push(...diffPaths(left.get(v), right.get(v), `${path}[${k}=${v}]`));
      // The same entries in another order is a difference too.
      if (
        !out.length &&
        [...left.keys()].join("\u0000") !== [...right.keys()].join("\u0000")
      )
        out.push(`${path}(order)`);
      return out;
    }
    const out: string[] = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++)
      out.push(...diffPaths(a[i], b[i], `${path}[${i}]`));
    return out;
  }
  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const out: string[] = [];
    const keys = [
      ...new Set([...Object.keys(a as Row), ...Object.keys(b as Row)]),
    ];
    for (const k of keys.sort())
      out.push(...diffPaths((a as Row)[k], (b as Row)[k], `${path}.${k}`));
    return out;
  }
  return [path];
}

const ISO_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}/;

/** The newest `as_of` date anywhere in a value (YYYY-MM-DD), or null. */
export function newestAsOf(v: unknown): string | null {
  let best: string | null = null;
  const walk = (x: unknown, key?: string) => {
    if (Array.isArray(x)) x.forEach((y) => walk(y));
    else if (x && typeof x === "object")
      for (const [k, y] of Object.entries(x as Row)) walk(y, k);
    else if (key === "as_of" && typeof x === "string" && ISO_DATE.test(x)) {
      const d = x.slice(0, 10);
      if (best === null || d > best) best = d;
    }
  };
  walk(v);
  return best;
}

/**
 * The parts of an answer whose content follows the data's date: a difference inside one of them can be newer data.
 * A difference anywhere else (the outcome's kind, an error, a URN asked about) never is.
 */
export const DATED_PARTS = [
  "facts",
  "history",
  "value_history",
  "subject",
  "candidates",
  "selection",
  "sources",
  "calc_args",
  "warnings",
  "results",
  "counties",
  "totals",
  "coverage",
  "label",
  "crosswalk",
  "status",
];

/** The steps of a diffPaths path below `$`: ".key", "[k=v]" (a keyed list entry) or "[i]" (a position). */
function pathSteps(path: string): string[] {
  return path.match(/\.[^.[(]+|\[[^\]]*\]/g) ?? [];
}

function child(v: unknown, step: string): unknown {
  if (step.startsWith(".")) {
    return v && typeof v === "object" && !Array.isArray(v)
      ? (v as Row)[step.slice(1)]
      : undefined;
  }
  const inner = step.slice(1, -1);
  if (!Array.isArray(v)) return undefined;
  const eq = inner.indexOf("=");
  if (eq < 0) return v[Number(inner)];
  const k = inner.slice(0, eq);
  const want = inner.slice(eq + 1);
  return v.find((x) => x && String((x as Row)[k]) === want);
}

/**
 * True when the difference at `path` is the data's own newer date: the nearest object on the path (the differing
 * value's own object or the closest one above it) that holds an `as_of` anywhere inside it has a different newest
 * `as_of` in the two outcomes. The answer as a whole (`$.result`) is never that object, so a date elsewhere in the
 * answer (another fact's, the coverage's) explains nothing. A text difference (a string on either side) is explained
 * only by an object with its own `as_of` key: text beside or outside the object whose as_of changed (warnings beside
 * coverage.as_of) is never explained. A path under `rights` is never explained (a change of rights is not newer data).
 */
function ownDateDiffers(a: unknown, b: unknown, path: string): boolean {
  const steps = pathSteps(path);
  if (steps.includes(".rights")) return false;
  const chain: [unknown, unknown][] = [[a, b]];
  for (const st of steps) {
    const [x, y] = chain[chain.length - 1]!;
    chain.push([child(x, st), child(y, st)]);
  }
  const ownAsOf = (v: unknown) =>
    v !== null &&
    typeof v === "object" &&
    !Array.isArray(v) &&
    Object.hasOwn(v, "as_of");
  const [va, vb] = chain[chain.length - 1]!;
  const text = typeof va === "string" || typeof vb === "string";
  // chain[0] is the outcome and chain[1] the answer as a whole: neither explains a part of it.
  for (let n = chain.length - 1; n >= 2; n--) {
    const [x, y] = chain[n]!;
    if (text && !ownAsOf(x) && !ownAsOf(y)) continue;
    const xa = newestAsOf(x);
    const ya = newestAsOf(y);
    if (xa !== null || ya !== null)
      return xa !== null && ya !== null && xa !== ya;
  }
  return false;
}

function inDatedPart(path: string): boolean {
  const m = /^\$\.result\.([a-z_]+)/.exec(path);
  return !!m && DATED_PARTS.includes(m[1]!);
}

function kind(o: ToolOutcome): string {
  return o.ok ? "ok" : `error:${o.error.error}`;
}

export type Verdict = "agree" | "explained" | "differ";

export interface Comparison {
  verdict: Verdict;
  paths: string[];
  as_of: { a: string | null; b: string | null };
}

/** One call's verdict (see the header). */
export function compareOutcomes(a: ToolOutcome, b: ToolOutcome): Comparison {
  const paths = diffPaths(a, b);
  const as_of = { a: newestAsOf(a), b: newestAsOf(b) };
  if (!paths.length) return { verdict: "agree", paths, as_of };
  const explained =
    kind(a) === kind(b) &&
    as_of.a !== null &&
    as_of.b !== null &&
    as_of.a !== as_of.b &&
    paths.every((p) => inDatedPart(p) && ownDateDiffers(a, b, p));
  return { verdict: explained ? "explained" : "differ", paths, as_of };
}

export interface ReplayResult extends Comparison {
  line: number;
  tool: string;
  ms: { a: number; b: number };
}

export type Backend = (tool: string, input: Row) => Promise<ToolOutcome>;

/** Replays each call against both backends, one call at a time, in order. */
export async function replay(
  calls: ReplayCall[],
  a: Backend,
  b: Backend,
): Promise<{ results: ReplayResult[]; summary: Record<Verdict, number> }> {
  const results: ReplayResult[] = [];
  const summary: Record<Verdict, number> = {
    agree: 0,
    explained: 0,
    differ: 0,
  };
  for (const c of calls) {
    const t0 = performance.now();
    const oa = await a(c.tool, structuredClone(c.input));
    const t1 = performance.now();
    const ob = await b(c.tool, structuredClone(c.input));
    const t2 = performance.now();
    const cmp = compareOutcomes(oa, ob);
    summary[cmp.verdict] += 1;
    results.push({
      line: c.line,
      tool: c.tool,
      ...cmp,
      ms: { a: Math.round(t1 - t0), b: Math.round(t2 - t1) },
    });
  }
  return { results, summary };
}

/** One report line per call. */
export function reportLine(r: ReplayResult, show = 5): string {
  const head = `line ${r.line} ${r.tool}: `;
  if (r.verdict === "agree") return `${head}agree`;
  const paths =
    r.paths.slice(0, show).join(", ") +
    (r.paths.length > show ? ` (+${r.paths.length - show} more)` : "");
  return r.verdict === "explained"
    ? `${head}differ, explained by newer data (A as of ${r.as_of.a}, B as of ${r.as_of.b}): ${paths}`
    : `${head}differ: ${paths}`;
}

/** A pack directory's backend (A), or with `record` the same pack with those counties from the record (B). */
export function packBackend(dir: string, record?: RecordBackend): Backend {
  const pack = new Pack(assetsSource(fileAssets(dir)));
  return (tool, input) => runRegistryTool(pack, tool, input, record);
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(argv: string[]): Promise<number> {
  const callsFile = arg(argv, "--calls");
  const packDir = arg(argv, "--pack");
  if (!callsFile || !packDir) {
    console.error(
      "usage: replay.ts --calls <calls.jsonl> --pack <pack dir> [--fake-capture <json>] [--counties <fips,...>] [--out <report.json>] [--show <n>]",
    );
    return 2;
  }
  const capture = arg(argv, "--fake-capture");
  const counties =
    arg(argv, "--counties") ??
    process.env.RECORD_COUNTIES ??
    (capture ? "48995" : "");
  let record: RecordBackend | undefined;
  if (capture) {
    const cap = JSON.parse(readFileSync(capture, "utf8")) as ApiCapture;
    record = recordBackendFromEnv({
      RECORD_COUNTIES: counties,
      RECORD_BRIDGE_URL: "https://fake.invalid/",
      RECORD_BRIDGE_TOKEN: "cre_fake",
    });
    if (record) record.bridge = fakeBridge(cap);
  } else
    record = recordBackendFromEnv({
      RECORD_COUNTIES: counties,
      RECORD_BRIDGE_URL: process.env.RECORD_BRIDGE_URL,
      RECORD_BRIDGE_TOKEN: process.env.RECORD_BRIDGE_TOKEN,
    });
  if (!record) {
    console.error(
      "no county is served from the record: set RECORD_COUNTIES or --counties",
    );
    return 2;
  }
  const calls = readRecording(readFileSync(callsFile, "utf8"));
  const { results, summary } = await replay(
    calls,
    packBackend(packDir),
    packBackend(packDir, record),
  );
  const show = Number(arg(argv, "--show") ?? 5);
  for (const r of results) console.log(reportLine(r, show));
  console.log(
    `${calls.length} calls: ${summary.agree} agree, ${summary.explained} differ explained by newer data, ${summary.differ} differ`,
  );
  const out = arg(argv, "--out");
  if (out)
    writeFileSync(out, JSON.stringify({ summary, results }, null, 1) + "\n");
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
