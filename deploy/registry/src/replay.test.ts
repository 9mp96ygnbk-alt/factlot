// The replay harness (scripts/registry/replay.ts) on a synthetic recording: pack alone (A) against the pack with the
// record-served test county (B), and the "explained by newer data" rule.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compareOutcomes,
  diffPaths,
  newestAsOf,
  packBackend,
  readRecording,
  replay,
  reportLine,
  type Backend,
} from "../../../scripts/registry/replay.ts";
import { buildPack } from "../../../scripts/registry/pack.ts";

import type { RecordBackend } from "./record.ts";
import { fakeBridge, type ApiCapture } from "./record_fake.ts";
import type { ToolOutcome } from "./tools.ts";

const spec = fileURLToPath(new URL("../../../spec/registry/", import.meta.url));
const capture = JSON.parse(
  readFileSync(join(spec, "record", "api_capture.json"), "utf8"),
) as ApiCapture;
const recording = readFileSync(
  join(spec, "record", "replay_synthetic.jsonl"),
  "utf8",
);

const dir = mkdtempSync(join(tmpdir(), "factlot-replay-"));
execFileSync("python3", [join(spec, "build_fixture.py"), join(dir, "f.db")]);
buildPack([{ name: "fixture", path: join(dir, "f.db") }], join(dir, "pack"));
const record = (cap: ApiCapture): RecordBackend => ({
  bridge: fakeBridge(cap),
  counties: new Set(["48995"]),
});

test("reads JSONL recordings in either key spelling, and names a bad line", () => {
  const calls = readRecording(recording);
  assert.equal(calls.length, 10);
  assert.equal(calls[3]!.tool, "registry_tx_equity_candidates");
  assert.equal(calls[4]!.tool, "registry_search_address", '"name" for "tool"');
  assert.deepEqual(calls[4]!.input, {
    query: "1 Alpha Plaza",
    county_fips: "48997",
  });
  assert.throws(
    () => readRecording('{"tool": "x", "input": {}}\n{oops'),
    /line 2: not JSON/,
  );
  assert.throws(() => readRecording('{"input": {}}'), /line 1: expected/);
});

test("pack alone against pack + record: pack counties agree, the record county differs with its paths", async () => {
  const a = packBackend(join(dir, "pack"));
  const b = packBackend(join(dir, "pack"), record(capture));
  const { results, summary } = await replay(readRecording(recording), a, b);
  const verdicts = results.map((r) => [r.line, r.verdict]);
  assert.deepEqual(verdicts, [
    [3, "differ"], // coverage: the record county is added (no as-of change in the pack's counties)
    [4, "agree"],
    [5, "agree"],
    [6, "agree"],
    [7, "agree"],
    [8, "differ"], // the pack cannot resolve 48995; the record can
    [9, "differ"],
    [10, "differ"],
    [11, "differ"], // a miss: the message now names 48995 among the loaded counties
    [12, "agree"], // a malformed URN is the same error on both
  ]);
  assert.deepEqual(summary, { agree: 5, explained: 0, differ: 5 });
  const resolve = results.find((r) => r.line === 8)!;
  assert.ok(resolve.paths.includes("$.result.urn"), resolve.paths.join(" "));
  assert.match(
    reportLine(resolve),
    /^line 8 registry_resolve_parcel: differ: /,
  );
  assert.ok(results.every((r) => r.ms.a >= 0 && r.ms.b >= 0));
});

test("explained by newer data: same kind of answer, a later as-of date, differences only in dated parts", async () => {
  // B: the record's data a month newer (every as-of date moved on, one value changed).
  const newer = JSON.parse(
    JSON.stringify(capture)
      .replaceAll("2026-07-20", "2026-08-20")
      .replaceAll("10000000", "10500000"),
  ) as ApiCapture;
  const a = packBackend(join(dir, "pack"), record(capture));
  const b = packBackend(join(dir, "pack"), record(newer));
  const calls = readRecording(recording).filter((c) =>
    /48995|"995"/.test(JSON.stringify(c.input)),
  );
  const { results, summary } = await replay(calls, a, b);
  const get = results.find((r) => r.tool === "registry_get" && r.line === 9)!;
  assert.equal(get.verdict, "explained", reportLine(get));
  assert.deepEqual(get.as_of, { a: "2026-07-20", b: "2026-08-20" });
  assert.match(
    reportLine(get),
    /explained by newer data \(A as of 2026-07-20, B as of 2026-08-20\)/,
  );
  assert.ok(get.paths.some((p) => p.startsWith("$.result.facts")));
  // Resolving gives the same URN whatever the date: agree.
  assert.equal(
    results.find((r) => r.tool === "registry_resolve_parcel")!.verdict,
    "agree",
  );
  // A miss carries no as-of field: its message (which quotes the coverage's dates) differing is reported as differ.
  assert.deepEqual(
    results.filter((r) => r.verdict === "differ").map((r) => r.line),
    [11],
    JSON.stringify(results.map((r) => reportLine(r))),
  );
  assert.equal(summary.explained, 2, "registry_get and the candidates");
});

test("the rule never explains a different kind of answer, or a difference outside the dated parts", () => {
  const ok = (result: unknown): ToolOutcome => ({ ok: true, result });
  const older = ok({ urn: "u", facts: [{ value: 1, as_of: "2026-01-01" }] });
  const newer = ok({ urn: "u", facts: [{ value: 2, as_of: "2026-02-01" }] });
  assert.equal(compareOutcomes(older, older).verdict, "agree");
  assert.equal(compareOutcomes(older, newer).verdict, "explained");
  const otherUrn = ok({ urn: "v", facts: [{ value: 2, as_of: "2026-02-01" }] });
  assert.equal(
    compareOutcomes(older, otherUrn).verdict,
    "differ",
    "a different subject is not newer data",
  );
  const sameDate = ok({ urn: "u", facts: [{ value: 2, as_of: "2026-01-01" }] });
  assert.equal(
    compareOutcomes(older, sameDate).verdict,
    "differ",
    "same date, different value",
  );
  const miss: ToolOutcome = {
    ok: false,
    error: { error: "NotFound", message: "m", issues: [] },
  };
  assert.equal(
    compareOutcomes(older, miss).verdict,
    "differ",
    "an answer and an error",
  );
  assert.deepEqual(diffPaths({ a: [1, 2], b: 1 }, { a: [1, 3, 4], c: 1 }), [
    "$.a[1]",
    "$.a[2]",
    "$.b",
    "$.c",
  ]);
  assert.deepEqual(
    diffPaths(
      { c: [{ region: "a", n: 1 }] },
      {
        c: [
          { region: "b", n: 2 },
          { region: "a", n: 1 },
        ],
      },
    ),
    ["$.c[region=b]"],
    "a list keyed by region: one added county is one difference",
  );
  assert.deepEqual(
    diffPaths([{ id: "x" }, { id: "y" }], [{ id: "y" }, { id: "x" }]),
    ["$(order)"],
  );
  assert.equal(
    newestAsOf({
      x: [{ as_of: "2025-01-01" }, { as_of: "2026-03-04T00:00:00Z" }],
    }),
    "2026-03-04",
  );
  const echo: Backend = (tool, input) => Promise.resolve(ok({ tool, input }));
  return replay([{ line: 1, tool: "t", input: { q: 1 } }], echo, echo).then(
    ({ summary }) =>
      assert.deepEqual(summary, { agree: 1, explained: 0, differ: 0 }),
  );
});

test("F5: a difference is explained only by its own object's newer as_of, never under rights, and not by an unrelated fact's date", () => {
  const ok = (result: unknown): ToolOutcome => ({ ok: true, result });
  const outcome = (ai: string, v: number, f2AsOf: string) =>
    ok({
      urn: "u",
      facts: [
        {
          id: "f1",
          predicate: "parcel.market_value",
          value: v,
          as_of: "2026-07-20",
          rights: { ai_use: ai },
        },
        {
          id: "f2",
          predicate: "parcel.year_built",
          value: 2005,
          as_of: f2AsOf,
          rights: { ai_use: "permitted" },
        },
      ],
    });
  const r = compareOutcomes(
    outcome("permitted", 100, "2026-07-20"),
    outcome("prohibited", 999, "2026-08-01"),
  );
  assert.equal(r.verdict, "differ", r.paths.join(" "));
  // A rights change is never newer data, even when the same object's as_of moved.
  const moved = (ai: string, asOf: string) =>
    ok({
      facts: [{ id: "f1", value: 1, as_of: asOf, rights: { ai_use: ai } }],
    });
  assert.equal(
    compareOutcomes(
      moved("permitted", "2026-01-01"),
      moved("prohibited", "2026-02-01"),
    ).verdict,
    "differ",
  );
});

test("G8: a text difference outside the object whose as_of changed is never explained", () => {
  const ok = (result: unknown): ToolOutcome => ({ ok: true, result });
  const a = ok({
    warnings: ["value is an appraisal opinion"],
    coverage: { as_of: "2026-01-01" },
  });
  const b = ok({
    warnings: ["something unrelated"],
    coverage: { as_of: "2026-02-01" },
  });
  assert.equal(compareOutcomes(a, b).verdict, "differ");
  // Inside one fact, a sibling object's date explains nothing either.
  const f = (note: string, as_of: string) =>
    ok({ facts: [{ id: "f1", note, citation: { as_of } }] });
  assert.equal(
    compareOutcomes(f("x", "2026-01-01"), f("y", "2026-02-01")).verdict,
    "differ",
  );
  // The object's own date still explains its own change.
  const own = (value: number, as_of: string) =>
    ok({ facts: [{ id: "f1", value, as_of }] });
  assert.equal(
    compareOutcomes(own(1, "2026-01-01"), own(2, "2026-02-01")).verdict,
    "explained",
  );
});
