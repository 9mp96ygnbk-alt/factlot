// Portfolio rehearsal: a consultant's book of N accounts run unattended against a FactLot server.
//
//   FACTLOT_URL=http://127.0.0.1:8787 node --experimental-strip-types scripts/e2e/portfolio.ts
//
// For each account it asks, in order:
//   1. deadline    rules_tx_property_tax_protest_deadline (tax year, notice date if the account has one)
//   2. candidates  registry_tx_equity_candidates (the registry's list for the subject, for a person to review)
//   3. arithmetic  calc_tx_unequal_appraisal on the comparables the ACCOUNT states (the harness chooses none)
// then, in batches (default 25), a packet dry run: the evidence packet an account would get is assembled from
// those answers and checked for completeness (cited deadline, cited arithmetic with its disclaimer, the subject's
// value as stated) without building a document. Nothing is created or stored on the server.
//
// An account ends "done" (every step has a cited result), "refused" (at least one step has a typed refusal: the
// server's own `error` name and message; the rest are cited) or "failed" (a step ended with neither: a network
// error, a 5xx, an answer that is not JSON, a result without its citation). A refusal is never retried or worked
// around: a 429 or a missing plan is the answer. Exit status 1 if any account failed, 2 on a usage error.
//
// Environment:
//   FACTLOT_URL                   server base URL (required; the REST API: <url>/v1/...)
//   FACTLOT_API_KEY               bearer key, if the server needs one (never printed)
//   FACTLOT_PORTFOLIO_N           number of accounts (default 500); the fixture accounts repeat, ids suffixed
//   FACTLOT_PORTFOLIO_FILE        accounts JSON (default scripts/e2e/fixtures/portfolio.json)
//   FACTLOT_PORTFOLIO_CONCURRENCY accounts in flight at once (default 4)
//   FACTLOT_PORTFOLIO_BATCH       dry-run batch size (default 25)
//   FACTLOT_PORTFOLIO_OUT         also write the summary JSON here
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface Account {
  id: string;
  label?: string;
  county_fips: string;
  apn: string;
  tax_year: number;
  notice_delivered_date?: string;
  subject: Record<string, unknown>;
  normalize_by?: string;
  comparables: Record<string, unknown>[];
}

export type StepName = "deadline" | "candidates" | "arithmetic";
export type StepOutcome =
  | { step: StepName; kind: "cited"; cite: string; ms: number }
  | {
      step: StepName;
      kind: "refused";
      error: string;
      message: string;
      status: number;
      ms: number;
    }
  | { step: StepName; kind: "failed"; why: string; ms: number };

export interface AccountResult {
  id: string;
  status: "done" | "refused" | "failed";
  steps: StepOutcome[];
  packet: "ready" | "not_ready" | "not_checked";
  packet_note?: string;
  ms: number;
}

export interface Summary {
  accounts: number;
  done: number;
  refused: number;
  failed: number;
  refusals: Record<string, number>;
  packets_ready: number;
  seconds: number;
  per_account_ms: { p50: number; p95: number; max: number };
  results: AccountResult[];
}

export interface Options {
  url: string;
  key?: string;
  n?: number;
  accounts: Account[];
  concurrency?: number;
  batch?: number;
  fetch?: typeof fetch;
}

type Json = Record<string, unknown>;
const obj = (x: unknown): Json | undefined =>
  x && typeof x === "object" && !Array.isArray(x) ? (x as Json) : undefined;
const str = (x: unknown): string | undefined =>
  typeof x === "string" && x.trim() ? x : undefined;

/** The accounts, repeated to n with suffixed ids (the first lap keeps its own ids). */
export function expand(accounts: Account[], n: number): Account[] {
  if (!accounts.length) throw new Error("the portfolio has no accounts");
  return Array.from({ length: n }, (_, i) => {
    const a = accounts[i % accounts.length]!;
    const lap = Math.floor(i / accounts.length);
    return lap === 0 ? a : { ...a, id: `${a.id}-${lap + 1}` };
  });
}

/** What the call produced: the JSON body with its status, or why there is none. */
async function call(
  f: typeof fetch,
  base: string,
  key: string | undefined,
  path: string,
  body: unknown,
): Promise<{ status: number; json: Json } | { why: string }> {
  try {
    const res = await f(`${base}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { why: `HTTP ${res.status}, answer is not JSON` };
    }
    const o = obj(json);
    if (!o) return { why: `HTTP ${res.status}, answer is not an object` };
    return { status: res.status, json: o };
  } catch (e) {
    return {
      why: `no answer: ${e instanceof Error ? e.message : String(e)}`.slice(
        0,
        200,
      ),
    };
  }
}

/** A typed refusal is a 4xx (or the 503 of a feature not configured) whose body names its error. */
function classify(
  step: StepName,
  r: { status: number; json: Json } | { why: string },
  ms: number,
  cited: (json: Json) => string | undefined,
): StepOutcome {
  if ("why" in r) return { step, kind: "failed", why: r.why, ms };
  const { status, json } = r;
  if (status === 200) {
    const cite = cited(json);
    return cite
      ? { step, kind: "cited", cite, ms }
      : { step, kind: "failed", why: "answer has no citation", ms };
  }
  const error = str(json.error);
  if (error && (status < 500 || status === 503))
    return {
      step,
      kind: "refused",
      error,
      message: (str(json.message) ?? "").slice(0, 200),
      status,
      ms,
    };
  return {
    step,
    kind: "failed",
    why: `HTTP ${status} without a typed error`,
    ms,
  };
}

const deadlineCite = (j: Json): string | undefined => {
  const rule = obj(obj(j.value)?.rule);
  const id = str(rule?.id);
  return id && Array.isArray(rule?.citations) && rule.citations.length
    ? `${id}@${String(rule.version)}`
    : undefined;
};
const candidatesCite = (j: Json): string | undefined =>
  str(obj(obj(j.subject)?.citation)?.document_id);
const arithmeticCite = (j: Json): string | undefined => {
  const f = obj(j.formula);
  const v = obj(j.value);
  const id = str(f?.id);
  return id && Array.isArray(j.steps) && j.steps.length && str(v?.disclaimer)
    ? `${id}@${String(f?.version)}`
    : undefined;
};

interface Answers {
  deadline?: Json;
  arithmetic?: Json;
}

async function runAccount(
  o: Required<Pick<Options, "url">> & Options,
  a: Account,
): Promise<{ result: AccountResult; answers: Answers }> {
  const f = o.fetch ?? fetch;
  const t0 = Date.now();
  const steps: StepOutcome[] = [];
  const answers: Answers = {};
  const timed = async (
    step: StepName,
    path: string,
    body: unknown,
    cited: (j: Json) => string | undefined,
  ) => {
    const t = Date.now();
    const r = await call(f, o.url, o.key, path, body);
    steps.push(classify(step, r, Date.now() - t, cited));
    return "json" in r && r.status === 200 ? r.json : undefined;
  };
  answers.deadline = await timed(
    "deadline",
    "/v1/rules/tx_property_tax_protest_deadline",
    {
      tax_year: a.tax_year,
      ...(a.notice_delivered_date
        ? { notice_delivered_date: a.notice_delivered_date }
        : {}),
    },
    deadlineCite,
  );
  await timed(
    "candidates",
    "/v1/registry/tx_equity_candidates",
    { county_fips: a.county_fips, apn: a.apn },
    candidatesCite,
  );
  answers.arithmetic = await timed(
    "arithmetic",
    "/v1/calc/tx_unequal_appraisal",
    {
      tax_year: a.tax_year,
      subject: { id: a.id, ...a.subject },
      ...(a.normalize_by ? { normalize_by: a.normalize_by } : {}),
      comparables: a.comparables,
    },
    arithmeticCite,
  );
  const status = steps.some((s) => s.kind === "failed")
    ? "failed"
    : steps.some((s) => s.kind === "refused")
      ? "refused"
      : "done";
  return {
    result: {
      id: a.id,
      status,
      steps,
      packet: "not_checked",
      ms: Date.now() - t0,
    },
    answers,
  };
}

/** The packet dry run for one account: is everything its evidence packet is made of present and cited? */
function dryRun(
  a: Account,
  r: AccountResult,
  ans: Answers,
): { ok: boolean; note?: string } {
  const need = (s: StepName) =>
    r.steps.find((x) => x.step === s)?.kind === "cited";
  if (!need("deadline")) return { ok: false, note: "no cited deadline" };
  if (!need("arithmetic")) return { ok: false, note: "no cited arithmetic" };
  const v = obj(ans.arithmetic?.value);
  if (v?.subject_value !== a.subject.value)
    return { ok: false, note: "subject value differs from the one stated" };
  if (v?.comparables_count !== a.comparables.length)
    return { ok: false, note: "comparables differ from the ones stated" };
  if (!str(obj(ans.deadline?.value)?.disclaimer))
    return { ok: false, note: "deadline has no disclaimer" };
  return { ok: true };
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((x, y) => x - y);
  return s.length
    ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]!
    : 0;
};

export async function runPortfolio(opts: Options): Promise<Summary> {
  const base = opts.url.replace(/\/+$/, "");
  const accounts = expand(opts.accounts, opts.n ?? 500);
  const concurrency = Math.max(1, opts.concurrency ?? 4);
  const batch = Math.max(1, opts.batch ?? 25);
  const t0 = Date.now();
  const out: { result: AccountResult; answers: Answers }[] = new Array(
    accounts.length,
  );
  const o = { ...opts, url: base };
  for (let from = 0; from < accounts.length; from += batch) {
    const slice = accounts.slice(from, from + batch);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, slice.length) }, async () => {
        while (next < slice.length) {
          const i = next++;
          out[from + i] = await runAccount(o, slice[i]!);
        }
      }),
    );
    // The batch's packet dry run, once its accounts have answered.
    slice.forEach((a, i) => {
      const e = out[from + i]!;
      const d = dryRun(a, e.result, e.answers);
      e.result.packet = d.ok ? "ready" : "not_ready";
      if (d.note) e.result.packet_note = d.note;
    });
  }
  const results = out.map((e) => e.result);
  const refusals: Record<string, number> = {};
  for (const r of results)
    for (const s of r.steps)
      if (s.kind === "refused")
        refusals[`${s.step}: ${s.error}`] =
          (refusals[`${s.step}: ${s.error}`] ?? 0) + 1;
  const ms = results.map((r) => r.ms);
  return {
    accounts: results.length,
    done: results.filter((r) => r.status === "done").length,
    refused: results.filter((r) => r.status === "refused").length,
    failed: results.filter((r) => r.status === "failed").length,
    refusals,
    packets_ready: results.filter((r) => r.packet === "ready").length,
    seconds: Math.round(((Date.now() - t0) / 1000) * 100) / 100,
    per_account_ms: {
      p50: pct(ms, 50),
      p95: pct(ms, 95),
      max: Math.max(0, ...ms),
    },
    results,
  };
}

/** The text a person reads: counts, the reasons for refusals, the failures by account. */
export function render(s: Summary): string {
  const lines = [
    `accounts ${s.accounts}: done ${s.done}, refused ${s.refused}, failed ${s.failed}; packets ready ${s.packets_ready}`,
    `time ${s.seconds}s; per account p50 ${s.per_account_ms.p50} ms, p95 ${s.per_account_ms.p95} ms, max ${s.per_account_ms.max} ms`,
    ...Object.entries(s.refusals).map(([k, n]) => `refused ${n} x ${k}`),
    ...s.results
      .filter((r) => r.status === "failed")
      .slice(0, 20)
      .map(
        (r) =>
          `FAILED ${r.id}: ${r.steps
            .filter((x) => x.kind === "failed")
            .map((x) => `${x.step}: ${(x as { why: string }).why}`)
            .join("; ")}`,
      ),
  ];
  return lines.join("\n");
}

async function main(): Promise<number> {
  const url = process.env.FACTLOT_URL;
  if (!url) {
    console.error(
      "usage: FACTLOT_URL=<server base url> node --experimental-strip-types scripts/e2e/portfolio.ts",
    );
    return 2;
  }
  const file =
    process.env.FACTLOT_PORTFOLIO_FILE ??
    fileURLToPath(new URL("./fixtures/portfolio.json", import.meta.url));
  const n = Number(process.env.FACTLOT_PORTFOLIO_N ?? 500);
  if (!Number.isInteger(n) || n < 1) {
    console.error("FACTLOT_PORTFOLIO_N must be a positive integer");
    return 2;
  }
  const accounts = (
    JSON.parse(readFileSync(file, "utf8")) as { accounts: Account[] }
  ).accounts;
  const summary = await runPortfolio({
    url,
    ...(process.env.FACTLOT_API_KEY
      ? { key: process.env.FACTLOT_API_KEY }
      : {}),
    n,
    accounts,
    concurrency: Number(process.env.FACTLOT_PORTFOLIO_CONCURRENCY ?? 4),
    batch: Number(process.env.FACTLOT_PORTFOLIO_BATCH ?? 25),
  });
  console.log(render(summary));
  if (process.env.FACTLOT_PORTFOLIO_OUT)
    writeFileSync(
      process.env.FACTLOT_PORTFOLIO_OUT,
      `${JSON.stringify(summary, null, 2)}\n`,
    );
  return summary.failed > 0 ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exitCode = await main();
