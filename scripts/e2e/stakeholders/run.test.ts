// The stakeholder jobs inside npm test: the runner runs to the end, every PASS is fully cited, every
// FAIL is a listed known gap, and the checks that make a PASS honest do refuse what they should.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  citationProblem,
  noValueOpinion,
  startAgent,
  type Figure,
} from "./harness.ts";
import { JOBS, judge, loadKnownGaps, type JobOutcome } from "./run.ts";

const root = fileURLToPath(new URL("../../..", import.meta.url));

interface Summary {
  exit_code: number;
  totals: Record<string, number>;
  jobs: JobOutcome[];
}

test("the runner runs all ten jobs to the end and exits 0 on honest results", () => {
  const out = join(
    mkdtempSync(join(tmpdir(), "stakeholders-")),
    "summary.json",
  );
  const r = spawnSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--conditions=factlot-source",
      "--import",
      join(root, "scripts/test/workers-stub.mjs"),
      join(root, "scripts/e2e/stakeholders/run.ts"),
      "--out",
      out,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`.slice(-2000));
  const lines = r.stdout
    .split("\n")
    .filter((l) => /^(PASS|FAIL|ERROR) /.test(l));
  assert.equal(lines.length, 10);
  const summary = JSON.parse(readFileSync(out, "utf8")) as Summary;
  assert.equal(summary.jobs.length, 10);
  assert.deepEqual(
    summary.jobs.map((j) => j.id),
    JOBS.map((j) => j.id),
  );
  assert.equal(summary.totals.errors, 0);
  assert.equal(summary.totals.new_failures, 0);
  const known = loadKnownGaps();
  for (const j of summary.jobs) {
    if (j.status === "PASS") {
      assert.ok(j.figures > 0, `${j.id}: no figures`);
      assert.ok(
        !(j.id in known.gaps),
        `${j.id}: passes, so its known gap is closed`,
      );
    } else {
      assert.equal(j.status, "FAIL", `${j.id}: ${j.capability}`);
      assert.equal(j.known_gap, true, `${j.id} is a new failure`);
    }
  }
});

test("a figure passes only with the right kind of citation", () => {
  const docs = new Map([
    [
      "fl:document:sha256-" + "a".repeat(64),
      ["The Term shall expire on June 30, 2031."],
    ],
  ]);
  const fig = (citation: Figure["citation"]): Figure => ({
    label: "x",
    value: 1,
    citation,
  });
  assert.match(citationProblem(fig(null), docs) ?? "", /no citation/);
  assert.match(
    citationProblem(
      fig({ kind: "arithmetic", formula_id: "calc.x", steps: [] }),
      docs,
    ) ?? "",
    /steps/,
  );
  assert.equal(
    citationProblem(
      fig({ kind: "arithmetic", formula_id: "calc.x", steps: ["a"] }),
      docs,
    ),
    undefined,
  );
  const id = "fl:document:sha256-" + "a".repeat(64);
  assert.equal(
    citationProblem(
      fig({
        kind: "document",
        document_id: id,
        page: 1,
        quote: "shall expire on June 30, 2031",
      }),
      docs,
    ),
    undefined,
  );
  assert.match(
    citationProblem(
      fig({
        kind: "document",
        document_id: id,
        page: 1,
        quote: "shall expire on June 30, 2033",
      }),
      docs,
    ) ?? "",
    /not on the cited page/,
  );
  assert.match(
    citationProblem(
      fig({
        kind: "document",
        document_id: id,
        page: 2,
        quote: "shall expire",
      }),
      docs,
    ) ?? "",
    /not on the cited page/,
  );
  assert.match(
    citationProblem(
      fig({
        kind: "document",
        document_id: "fl:document:sha256-" + "b".repeat(64),
        page: 1,
        quote: "shall expire",
      }),
      docs,
    ) ?? "",
    /not one the job read/,
  );
  assert.match(
    citationProblem(
      fig({
        kind: "public_record",
        source: "s",
        load: "2026-01-01",
        capture_hash: "nope",
      }),
      docs,
    ) ?? "",
    /capture hash/,
  );
  assert.equal(
    citationProblem(
      fig({
        kind: "public_record",
        source: "s",
        load: "2026-01-01",
        capture_hash: id,
      }),
      docs,
    ),
    undefined,
  );
  assert.equal(
    citationProblem(
      fig({ kind: "pack", citation: "rules.tx@2: Tex. Tax Code" }),
      docs,
    ),
    undefined,
  );
  assert.match(
    citationProblem(fig({ kind: "pack", citation: "" }), docs) ?? "",
    /empty/,
  );
});

test("the run fails on a new failure or an error, and notes a closed gap", () => {
  const known = { gaps: { a: { capability_contains: "missing thing" } } };
  const o = (
    id: string,
    status: JobOutcome["status"],
    capability?: string,
  ): JobOutcome => ({
    number: 1,
    id,
    stakeholder: "",
    title: "",
    status,
    capability,
    figures: 0,
    tools: [],
    limits: [],
    ms: 0,
  });
  const listed = [o("a", "FAIL", "the missing thing, in detail")];
  assert.equal(judge(listed, known), 0);
  assert.equal(listed[0]!.known_gap, true);
  const fresh = [o("b", "FAIL", "something new")];
  assert.equal(judge(fresh, known), 1);
  assert.equal(fresh[0]!.new_failure, true);
  const changed = [o("a", "FAIL", "a different capability")];
  assert.equal(judge(changed, known), 1);
  assert.equal(judge([o("c", "ERROR", "boom")], known), 1);
  const closed = [o("a", "PASS")];
  assert.equal(judge(closed, known), 0);
  assert.equal(closed[0]!.gap_closed, true);
});

test("a value opinion in any answer, or a value-computing tool, is found", async () => {
  const a = await startAgent();
  await a.call("registry_coverage", {});
  assert.deepEqual(noValueOpinion(a), []);
  a.answers.push({ name: "x", data: { nested: [{ indicated_value: 5 }] } });
  assert.match(noValueOpinion(a).join(), /indicated_value carries a value/);
  const b = await startAgent();
  await b.call("calc_direct_cap", { noi: 100000, cap_rate: 0.07 });
  assert.match(noValueOpinion(b).join(), /calc_direct_cap/);
});
