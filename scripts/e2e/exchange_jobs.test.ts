// The contract runner states how many stakeholder jobs used the real exchange, and fails when fewer did than are
// designed to (scripts/e2e/contract/exchange_jobs.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EXCHANGE_JOBS,
  exchangeJobsVerdict,
} from "./contract/exchange_jobs.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
type Row = { id: string; status: string; exchange?: string };
const rows = (mode: string | undefined, skip: string[] = []): Row[] =>
  [...EXCHANGE_JOBS, "attorney"].map((id) => ({
    id,
    status: "PASS",
    ...(EXCHANGE_JOBS.includes(id) && !skip.includes(id) && mode
      ? { exchange: mode }
      : {}),
  }));

test("the jobs designed to reach the exchange are the five that do", () => {
  assert.deepEqual(EXCHANGE_JOBS, [
    "tenant",
    "landlord",
    "lender",
    "buyer",
    "broker",
  ]);
  const out = join(mkdtempSync(join(tmpdir(), "factlot-jobs-")), "jobs.json");
  execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--conditions=factlot-source",
      join(root, "scripts/e2e/stakeholders/run.ts"),
      "--out",
      out,
    ],
    {
      stdio: "ignore",
      env: { ...process.env, FACTLOT_STAKEHOLDER_EXCHANGE: "" },
    },
  );
  const jobs = (JSON.parse(readFileSync(out, "utf8")) as { jobs: Row[] }).jobs;
  assert.deepEqual(
    jobs.filter((j) => j.exchange).map((j) => j.id),
    EXCHANGE_JOBS,
  );
});

test("exchangeJobsVerdict: all five on the real exchange passes and says how many", () => {
  const v = exchangeJobsVerdict(rows("real"));
  assert.equal(v.ok, true);
  assert.match(
    v.line,
    /5 of 5 designed stakeholder jobs used the real exchange/,
  );
});

test("exchangeJobsVerdict: jobs that fell back to the fake, or none that used the exchange, fail and are named", () => {
  const some = exchangeJobsVerdict(rows("real", ["lender", "buyer"]));
  assert.equal(some.ok, false);
  assert.match(some.line, /3 of 5/);
  assert.match(some.line, /lender, buyer/);
  const fake = exchangeJobsVerdict(rows("fake"));
  assert.equal(fake.ok, false);
  assert.match(fake.line, /0 of 5/);
  assert.equal(exchangeJobsVerdict(rows(undefined)).ok, false);
  // A job on the real exchange that did not pass does not count.
  const failedJob = rows("real");
  failedJob[0]!.status = "FAIL";
  assert.equal(exchangeJobsVerdict(failedJob).ok, false);
});

test("asking the harness for the real exchange without its address is refused, never answered by the fake", () => {
  const out = join(mkdtempSync(join(tmpdir(), "factlot-jobs-")), "jobs.json");
  let code = 0;
  try {
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--conditions=factlot-source",
        join(root, "scripts/e2e/stakeholders/run.ts"),
        "--out",
        out,
      ],
      {
        stdio: "ignore",
        env: {
          ...process.env,
          FACTLOT_STAKEHOLDER_EXCHANGE: "real",
          FACTLOT_EXCHANGE_URL: "",
        },
      },
    );
  } catch (e) {
    code = (e as { status?: number }).status ?? 1;
  }
  assert.notEqual(code, 0);
  let fakeUsed = false;
  try {
    fakeUsed = (
      JSON.parse(readFileSync(out, "utf8")) as { jobs: Row[] }
    ).jobs.some((j) => j.exchange === "fake" && j.status === "PASS");
  } catch {
    /* no summary written: nothing passed on the fake */
  }
  assert.equal(fakeUsed, false);
});
