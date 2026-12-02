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

test("F7: a long or secret-looking unknown field name is cut to 64 characters in the message and the fix", async () => {
  const big = "Q".repeat(200000);
  const secret = "sk_live_" + "Z".repeat(100);
  for (const key of [big, secret]) {
    const e = errOf(
      await runToolAsync("calc_npv", {
        cash_flows: [-100, 10],
        rate: 0.1,
        [key]: 1,
      }),
    );
    assert.ok((e.fix ?? "").length < 600, `fix is ${e.fix?.length} long`);
    assert.ok(e.message.length < 600, `message is ${e.message.length} long`);
    assert.ok(!(e.fix ?? "").includes(key.slice(0, 65)));
    assert.ok(!e.message.includes(key.slice(0, 65)));
    // A plain long key stays in full in issues; a key-shaped one is not shown anywhere.
    if (key === secret) assert.ok(!JSON.stringify(e).includes("sk_live_"));
    else assert.equal(e.issues[0]!.path, key);
  }
});

// Secret-shaped VALUES (not only names) are never echoed in `message` or `issues[i].message`.
// Shapes treated as secrets: sk_/pk_/rk_ live|test keys, fl_live_/fl_free_/fl_guest_ keys, GitHub tokens
// (ghp_ ... github_pat_), Slack xox tokens, AWS AKIA ids, JWTs (eyJ...), "Bearer <credential>", and any run of
// 32 or more key characters that mixes upper case, lower case and digits. Shown as they are: a parcel number,
// a tax year, a hexadecimal hash (lower case and digits only, such as a SHA-256 document id), a short ID.
test("a key- or token-shaped value is not echoed in message or issues[].message, on any tool", async () => {
  const SK = "sk_live_" + "Ab3".repeat(10);
  const FL = "fl_live_" + "Zz9".repeat(10);
  const GEN = "Q7f" + "kL2pX9".repeat(6);
  const BEARER = "Bearer abcDEF123456";
  const cases: [string, unknown][] = [
    ["calculate_batch", { calculations: [{ tool: SK, arguments: {} }] }],
    ["calc_npv", { rate: SK, cash_flows: [1, 2] }],
    ["calc_npv", { rate: 0.1, cash_flows: [GEN] }],
    ["calc_npv", { rate: BEARER, cash_flows: [1] }],
    [
      "fact_package_send",
      {
        package: { facts: [] },
        kind: "fact_sheet",
        title: "x",
        subject: { label: "x" },
        from: { organisation: "A Co", person: "a" },
        to: { organisation: "B Co", person: "b" },
        items: [
          {
            key: SK,
            label: "l",
            value: "v",
            position: "state_ours",
            fact_ids: [FL],
          },
        ],
        approved_by: "a",
        approval_confirmed: true,
      },
    ],
  ];
  for (const [tool, args] of cases) {
    const o = await runToolAsync(tool, args);
    // calculate_batch answers ok with each calculator's error inside its entry.
    const all = JSON.stringify(tool === "calculate_batch" ? o : errOf(o));
    for (const s of [SK, FL, GEN, "abcDEF123456"])
      assert.equal(all.includes(s), false, `${tool} leaks ${s.slice(0, 8)}`);
  }
});

test("an ordinary value (parcel number, tax year, hash id) is still shown in the error", async () => {
  const HASH = "a".repeat(10) + "0123456789abcdef".repeat(3) + "ab";
  const e = errOf(
    await runToolAsync("id_parse", { urn: `parcel-48-0123-4567-${HASH}` }),
  );
  assert.ok(e.message.includes(HASH), e.message);
  for (const v of ["2026", "48-0123-4567-089"]) {
    const e2 = errOf(await runToolAsync("id_parse", { urn: v }));
    assert.ok(e2.message.includes(v), e2.message);
  }
});
