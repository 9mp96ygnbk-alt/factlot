// Every tool says, in its description, what it needs, one worked call, its cost and what it
// never does; the worked call is run through the tool's own input check.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COST_TEXT,
  TOOL_GUIDE,
  checkToolInput,
  inputJsonSchema,
  tools,
} from "./index.ts";

test("every catalog tool has a guide, and a description that states the four things", () => {
  for (const t of tools) {
    const g = TOOL_GUIDE[t.name];
    assert.ok(g, `${t.name}: no entry in TOOL_GUIDE`);
    const d = t.description;
    for (const marker of ["Needs: ", "Example: ", "Cost: ", "Never: "])
      assert.ok(d.includes(marker), `${t.name}: no "${marker}"`);
    assert.ok(d.includes(`Cost: ${COST_TEXT[g.cost]}`), t.name);
    assert.ok(d.includes(`Example: ${t.name} {`), `${t.name}: example call`);
    assert.ok(g.never.length > 15, `${t.name}: what it never does`);
  }
});

test("no guide entry is for a tool that does not exist (catalog, hosted or local)", () => {
  const known = new Set([
    ...tools.map((t) => t.name),
    "search",
    "fetch",
    "schema_get",
    "account_status",
    "account_usage",
    "report_create",
    "doc_extract_lease",
    "report_narrative",
    "doc_read_pdf",
    "fact_package_sign",
  ]);
  for (const n of Object.keys(TOOL_GUIDE)) assert.ok(known.has(n), n);
});

test("every worked example passes its tool's input check, and stays short", () => {
  const bad: string[] = [];
  for (const t of tools) {
    const g = TOOL_GUIDE[t.name]!;
    const c = checkToolInput(t.name, g.example);
    if (!c.ok) bad.push(`${t.name}: ${JSON.stringify(c.error).slice(0, 300)}`);
    assert.ok(JSON.stringify(g.example).length <= 1500, `${t.name}: example`);
  }
  assert.deepEqual(bad, []);
});

test("a tool's required fields are all named in its Needs statement", () => {
  for (const t of tools) {
    const needs = /Needs: ([^]*?)\. Example: /.exec(t.description)![1]!;
    const schema = (inputJsonSchema(t) as { required?: string[] }).required;
    for (const f of schema ?? [])
      assert.ok(needs.includes(f), `${t.name}: ${f}`);
  }
});

test("a worked example runs: it is refused only where it needs the FactLot Record or a registry", async () => {
  const { runToolAsync } = await import("./index.ts");
  const bad: string[] = [];
  for (const t of tools) {
    if (t.requires === "registry") continue;
    const o = await runToolAsync(t.name, TOOL_GUIDE[t.name]!.example);
    if (o.ok) continue;
    if (o.error.error === "ExchangeUnavailable") continue;
    // A status link for a package that was never sent.
    if (/package not found/.test(o.error.message)) continue;
    bad.push(`${t.name}: ${JSON.stringify(o.error).slice(0, 300)}`);
  }
  assert.deepEqual(bad, []);
});

test("review: no doubled words, no legal conclusion in estoppel_prepare, and a metered pro registry tool states its lookup cost", () => {
  const d = (n: string) => tools.find((t) => t.name === n)?.description ?? "";
  for (const t of tools)
    assert.ok(
      !/\bnever never\b/i.test(t.description),
      `${t.name}: doubled word`,
    );
  const estoppel = TOOL_GUIDE.estoppel_prepare!.never;
  assert.ok(!/make an estoppel|makes an estoppel/i.test(estoppel), estoppel);
  assert.match(estoppel, /sign/i);
  assert.match(
    d("registry_recorded_facts"),
    /also counts as one registry lookup/,
  );
});

test("G7: no description, prompt or comment says what makes a certificate an estoppel (a legal conclusion)", async () => {
  const { readFileSync } = await import("node:fs");
  const conclusion =
    /makes? (a certificate |it |this |this certificate )?an estoppel|what makes a certificate|binds the tenant/i;
  for (const t of tools) assert.doesNotMatch(t.description, conclusion, t.name);
  for (const f of [
    "../../mcp/src/prompts.ts",
    "./estoppel.ts",
    "../../reports/src/kinds/estoppel.ts",
    "../../../python/src/factlot/estoppel.py",
  ]) {
    const text = readFileSync(new URL(f, import.meta.url), "utf8");
    assert.doesNotMatch(text, conclusion, f);
  }
});
