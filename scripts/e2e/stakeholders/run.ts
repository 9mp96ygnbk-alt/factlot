// Runs the ten stakeholder jobs, each an unattended, scripted sequence of FactLot tool calls against
// the in-process server, and prints one line per job.
//
//   node --experimental-strip-types --conditions=factlot-source --import ./scripts/test/workers-stub.mjs \
//     scripts/e2e/stakeholders/run.ts [--out summary.json] [--only <job id>]
//
// A job PASSES only if it finishes and every figure in its final result carries a citation. A job that
// cannot finish with today's tools FAILs with the missing capability named. A FAIL listed in
// known-gaps.json is a reported result; a FAIL that is not listed (a new failure), or an unexpected
// error, makes the run exit 1.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  MissingCapability,
  assertCited,
  startAgent,
  type Job,
  type JobResult,
} from "./harness.ts";
import { job as tenant } from "./tenant.ts";
import { job as landlord } from "./landlord.ts";
import { job as propertyManager } from "./property-manager.ts";
import { job as lender } from "./lender.ts";
import { job as buyer } from "./buyer.ts";
import { job as broker } from "./broker.ts";
import { job as taxConsultant } from "./tax-consultant.ts";
import { job as appraiser } from "./appraiser.ts";
import { job as attorney } from "./attorney.ts";
import { job as anyAgent } from "./any-agent.ts";

export const JOBS: Job[] = [
  tenant,
  landlord,
  propertyManager,
  lender,
  buyer,
  broker,
  taxConsultant,
  appraiser,
  attorney,
  anyAgent,
];

export type Status = "PASS" | "FAIL" | "ERROR";

export interface JobOutcome {
  number: number;
  id: string;
  stakeholder: string;
  title: string;
  status: Status;
  /** FAIL: the exact missing capability. ERROR: the unexpected error's message. */
  capability?: string;
  summary?: string;
  figures: number;
  /** FAIL: figures the job had finished, each cited, before it reached the missing capability. */
  figures_before_failure?: number;
  tools: string[];
  limits: string[];
  /** Which exchange the job reached, if any: the in-process fake, or the record's real function (contract test). */
  exchange?: "fake" | "real";
  known_gap?: boolean;
  new_failure?: boolean;
  gap_closed?: boolean;
  ms: number;
}

export interface KnownGaps {
  gaps: Record<string, { capability_contains: string; note?: string }>;
}

export function loadKnownGaps(): KnownGaps {
  return JSON.parse(
    readFileSync(new URL("./known-gaps.json", import.meta.url), "utf8"),
  ) as KnownGaps;
}

/** Mark each outcome against the known gaps; return the exit code (1 only for an error or a new failure). */
export function judge(outcomes: JobOutcome[], known: KnownGaps): number {
  let code = 0;
  for (const o of outcomes) {
    const gap = known.gaps[o.id];
    if (o.status === "ERROR") code = 1;
    else if (o.status === "FAIL") {
      if (gap && (o.capability ?? "").includes(gap.capability_contains))
        o.known_gap = true;
      else {
        o.new_failure = true;
        code = 1;
      }
    } else if (gap) o.gap_closed = true;
  }
  return code;
}

export async function runJob(job: Job, number: number): Promise<JobOutcome> {
  const started = Date.now();
  const base = {
    number,
    id: job.id,
    stakeholder: job.stakeholder,
    title: job.title,
  };
  const agent = await startAgent();
  const done = () => ({
    ms: Date.now() - started,
    tools: agent.toolsUsed(),
    ...(agent.usedExchange() ? { exchange: agent.exchangeMode } : {}),
  });
  try {
    const r: JobResult = await job.run(agent);
    assertCited(agent, r);
    return {
      ...base,
      status: "PASS",
      summary: r.summary,
      figures: r.figures.length,
      limits: r.limits,
      ...done(),
    };
  } catch (e) {
    if (e instanceof MissingCapability) {
      let partial = 0;
      if (e.partial) {
        try {
          assertCited(agent, e.partial);
          partial = e.partial.figures.length;
        } catch {
          partial = 0;
        }
      }
      return {
        ...base,
        status: "FAIL",
        capability: e.capability,
        summary: e.partial?.summary,
        figures: 0,
        figures_before_failure: partial,
        limits: e.partial?.limits ?? [],
        ...done(),
      };
    }
    return {
      ...base,
      status: "ERROR",
      capability: e instanceof Error ? e.message : String(e),
      figures: 0,
      limits: [],
      ...done(),
    };
  }
}

export function line(o: JobOutcome): string {
  const head = `${o.status.padEnd(5)} ${String(o.number).padStart(2)} ${o.id}`;
  if (o.status === "PASS")
    return `${head}: ${o.figures} figures, every one cited`;
  if (o.status === "FAIL")
    return `${head}: missing capability: ${o.capability}`;
  return `${head}: unexpected error: ${o.capability}`;
}

export async function runAll(only?: string): Promise<{
  outcomes: JobOutcome[];
  code: number;
}> {
  const outcomes: JobOutcome[] = [];
  const jobs = JOBS.map((j, i) => ({ j, n: i + 1 })).filter(
    (x) => !only || x.j.id === only,
  );
  for (const { j, n } of jobs) outcomes.push(await runJob(j, n));
  return { outcomes, code: judge(outcomes, loadKnownGaps()) };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const arg = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const out =
    arg("--out") ??
    process.env.FACTLOT_STAKEHOLDER_SUMMARY ??
    join(tmpdir(), "factlot-stakeholder-jobs-summary.json");
  const { outcomes, code } = await runAll(arg("--only"));
  for (const o of outcomes) {
    console.log(line(o));
    if (o.new_failure) console.log("      NEW FAILURE: not in known-gaps.json");
    if (o.gap_closed)
      console.log("      gap closed: remove this job from known-gaps.json");
  }
  const count = (s: Status) => outcomes.filter((o) => o.status === s).length;
  const summary = {
    generated_at: new Date().toISOString(),
    server:
      "in-process FactLot MCP server (packages/mcp createServer, in-memory transport)",
    totals: {
      jobs: outcomes.length,
      pass: count("PASS"),
      fail: count("FAIL"),
      known_gaps: outcomes.filter((o) => o.known_gap).length,
      new_failures: outcomes.filter((o) => o.new_failure).length,
      errors: count("ERROR"),
    },
    exit_code: code,
    jobs: outcomes,
  };
  writeFileSync(out, JSON.stringify(summary, null, 2) + "\n");
  console.log(
    `${summary.totals.pass} pass, ${summary.totals.fail} fail (${summary.totals.known_gaps} known gaps, ${summary.totals.new_failures} new), ${summary.totals.errors} errors; summary ${out}`,
  );
  process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
