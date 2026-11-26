// An input error names the field, the rule and the fix, whichever check raised it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { runTool, runToolAsync, tools } from "./index.ts";

type Err = {
  error: string;
  message: string;
  fix?: string;
  fields?: string[];
  issues: { path: string; message: string }[];
};
const errOf = (o: { ok: boolean; error?: unknown }) => {
  assert.equal(o.ok, false);
  return o.error as Err;
};

test("an ID that does not parse names the field that held it, and says how to fix it", async () => {
  for (const [tool, args, field] of [
    ["registry_tx_equity_candidates", { urn: "nonsense" }, "urn"],
    ["id_parse", { urn: "nonsense" }, "urn"],
  ] as const) {
    const e = errOf(await runToolAsync(tool, args));
    assert.deepEqual(e.fields, [field], tool);
    assert.match(e.message, /nonsense/);
    assert.match(e.fix ?? "", /urn/i);
  }
});

test("a rule across fields names a field, and every tool that is sent an empty or unknown-field input says what to change", async () => {
  const bad: string[] = [];
  for (const t of tools) {
    for (const args of [{}, { zzz_not_a_field: 1 }]) {
      const o = await runToolAsync(t.name, args);
      if (o.ok) continue; // a tool with nothing required
      const e = o.error;
      if (e.error === "RegistryUnavailable") continue;
      if (
        !e.fields?.length ||
        !e.message.includes(e.fields[0]!) ||
        !(e.fix && e.fix.length > 10)
      )
        bad.push(
          `${t.name} ${JSON.stringify(args)}: ${JSON.stringify(e).slice(0, 200)}`,
        );
    }
  }
  assert.deepEqual(bad, []);
});

test("an error that is not about input is left as it was", () => {
  const o = runTool("no_such_tool", {});
  assert.equal(errOf(o).error, "UnknownTool");
  assert.equal(errOf(o).fix, undefined);
});
