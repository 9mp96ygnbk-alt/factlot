// calculate_batch: each item is the single calculator's answer for the same arguments, an invalid item is its
// own error, order and counts are the caller's, and only the envelope can fail the whole call.
import assert from "node:assert/strict";
import test from "node:test";

import { CALC_BATCH_MAX_ITEMS, runTool } from "./catalog.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

function ok(name: string, args: unknown): Json {
  const o = runTool(name, args);
  assert.ok(o.ok, JSON.stringify(o));
  return o.result as Json;
}

const irr = { cash_flows: [-1000, 300, 400, 500] };

test("each result and each error equals the single tool's for the same arguments, in order", () => {
  const items = [
    { tool: "calc_irr", id: "a", arguments: irr },
    { tool: "calc_irr", id: "b", arguments: { cash_flows: [1] } },
    { tool: "calc_irr", arguments: { cash_flows: [-5, 10], typo: 1 } },
    {
      tool: "calc_irr",
      id: "d",
      arguments: { cash_flows: [-10, 12], rate: 8 },
    },
    {
      tool: "calc_npv",
      id: "e",
      arguments: { rate: 0.08, cash_flows: [-100, 60, 60] },
    },
  ];
  const batch = ok("calculate_batch", { calculations: items });
  const r = batch.results as Json[];
  assert.equal(r.length, items.length);
  r.forEach((e, i) => {
    assert.equal(e.index, i);
    assert.equal(e.tool, items[i]!.tool);
    assert.equal(e.id, items[i]!.id ?? null);
    const single = runTool(items[i]!.tool, items[i]!.arguments);
    if (single.ok) {
      assert.equal(e.ok, true);
      assert.deepEqual(e.result, single.result);
    } else {
      assert.equal(e.ok, false);
      assert.deepEqual(e.error, single.error);
    }
  });
  assert.deepEqual(
    r.map((e) => e.ok),
    [true, false, false, false, true],
  );
  assert.ok(!r[1]!.ok && !r[2]!.ok && !r[3]!.ok);
  assert.equal(batch.summary.items, 5);
  assert.equal(batch.summary.ok, 2);
  assert.equal(batch.summary.failed, 3);
  assert.deepEqual(batch.summary.failed_indexes, [1, 2, 3]);
});

test("a bad item is its own error: unknown tool, not a calculator, bad shapes, unknown item field", () => {
  const batch = ok("calculate_batch", {
    calculations: [
      "x",
      { arguments: irr },
      { tool: "calc_nope", arguments: irr },
      { tool: "calculate_batch", arguments: { calculations: [] } },
      { tool: "rules_tx_property_tax_protest_deadline", arguments: {} },
      { tool: "calc_irr", arguments: [1] },
      { tool: "calc_irr", argument: irr },
      { tool: "calc_irr", id: "", arguments: irr },
      { tool: "calc_irr", arguments: irr },
    ],
  });
  const r = batch.results as Json[];
  assert.deepEqual(
    r.map((e) => e.ok),
    [false, false, false, false, false, false, false, false, true],
  );
  assert.equal(r[0]!.error.error, "CalcInputError");
  assert.equal(r[1]!.error.issues[0].path, "tool");
  assert.equal(r[2]!.error.error, "UnknownTool");
  assert.equal(r[3]!.error.error, "UnknownTool");
  assert.equal(r[4]!.error.error, "UnknownTool");
  assert.equal(r[5]!.error.issues[0].path, "arguments");
  assert.equal(r[6]!.error.issues[0].path, "argument");
  assert.equal(r[7]!.error.issues[0].path, "id");
  assert.equal(batch.summary.failed, 8);
  // Every failed item names its field and a fix, the same as the single tools do.
  for (const e of r.filter((x) => !x.ok)) {
    assert.ok(Array.isArray(e.error.fields) && e.error.fields.length > 0);
    assert.ok(typeof e.error.fix === "string" && e.error.fix.length > 10);
  }
  assert.deepEqual(r[1]!.error.fields, ["tool"]);
  assert.deepEqual(r[2]!.error.fields, ["tool"]);
  assert.deepEqual(r[5]!.error.fields, ["arguments"]);
  assert.deepEqual(r[6]!.error.fields, ["argument"]);
  assert.deepEqual(r[7]!.error.fields, ["id"]);
});

test("an item whose calculator refuses its arguments carries the calculator's own fields and fix", () => {
  const batch = ok("calculate_batch", {
    calculations: [{ tool: "calc_irr", arguments: {} }],
  });
  const e = (batch.results as Json[])[0]!;
  assert.equal(e.ok, false);
  assert.ok(e.error.fields.length > 0);
  assert.ok(e.error.fix.length > 10);
});

test("the whole call fails only on its own shape: 1 to the cap, and nothing else at the top", () => {
  const one = { tool: "calc_irr", arguments: irr };
  assert.ok(runTool("calculate_batch", { calculations: [one] }).ok);
  assert.ok(!runTool("calculate_batch", { calculations: [] }).ok);
  assert.ok(!runTool("calculate_batch", {}).ok);
  assert.ok(!runTool("calculate_batch", { calculations: [one], extra: 1 }).ok);
  const over = runTool("calculate_batch", {
    calculations: Array.from({ length: CALC_BATCH_MAX_ITEMS + 1 }, () => one),
  });
  assert.ok(!over.ok);
  const full = ok("calculate_batch", {
    calculations: Array.from({ length: CALC_BATCH_MAX_ITEMS }, () => one),
  });
  assert.equal(full.summary.ok, CALC_BATCH_MAX_ITEMS);
});

test("F7: an unknown item key is echoed cut to 64 characters in the fix, the message and the fields", () => {
  const key = "K".repeat(5000);
  const batch = ok("calculate_batch", {
    calculations: [{ tool: "calc_irr", arguments: irr, [key]: 1 }],
  });
  const e = batch.results[0].error as Json;
  assert.ok(e.fix.length < 300, `fix is ${e.fix.length} long`);
  assert.ok(e.message.length < 400, `message is ${e.message.length} long`);
  assert.ok(e.fields[0].length < 100);
});

test("G5: an unknown calculator name is echoed cut to 64 characters, in the message and the item's tool", () => {
  const batch = ok("calculate_batch", {
    calculations: [{ tool: "Q".repeat(200_000) }],
  });
  const r = batch.results[0] as Json;
  assert.equal(r.error.error, "UnknownTool");
  assert.ok(
    r.error.message.length < 200,
    `message is ${r.error.message.length} long`,
  );
  assert.ok(
    String(r.tool).length < 100,
    `tool is ${String(r.tool).length} long`,
  );
  assert.ok(JSON.stringify(r).length < 600);
});

test("a name shaped like a key or token is never echoed in an error, short or long", () => {
  for (const secret of [
    "sk_live_" + "Z".repeat(40),
    "fl_live_abc123DEF456ghi789",
    "ghp_" + "a1B2".repeat(9),
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln",
    "Zx9" + "aB3dE6fG9hJ2kL5mN8pQ1rS4tU7vW0yZ",
  ]) {
    const batch = ok("calculate_batch", {
      calculations: [
        { tool: secret },
        { tool: "calc_irr", arguments: { cash_flows: [-1, 2] }, [secret]: 1 },
        { tool: "calc_irr", arguments: { cash_flows: [-1, 2], [secret]: 1 } },
      ],
    });
    for (const r of batch.results as Json[]) {
      assert.equal(r.ok, false);
      assert.ok(
        !JSON.stringify(r).includes(secret),
        `${secret}: ${JSON.stringify(r)}`,
      );
    }
    const direct = runTool("calc_irr", { cash_flows: [-1, 2], [secret]: 1 });
    assert.equal(direct.ok, false);
    assert.ok(!JSON.stringify(direct).includes(secret), secret);
    assert.match(JSON.stringify(direct), /looks like a key or token/);
  }
  // An ordinary misspelled field is still named, so the caller can fix it.
  const plain = runTool("calc_irr", { cash_flows: [-1, 2], discount_rat: 0.1 });
  assert.match(JSON.stringify(plain), /discount_rat/);
});
