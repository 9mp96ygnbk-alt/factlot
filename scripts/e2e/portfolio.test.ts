// The portfolio rehearsal harness against the in-process server (as packages/server's own tests start it),
// with the synthetic registry of spec/registry/build_fixture.py.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { configureRegistry } from "@factlot/tools";
import { createFactLotServer } from "../../packages/server/src/index.ts";

import { expand, render, runPortfolio, type Account } from "./portfolio.ts";

const fixture = (
  JSON.parse(
    readFileSync(new URL("./fixtures/portfolio.json", import.meta.url), "utf8"),
  ) as { accounts: Account[] }
).accounts;

async function start() {
  const server = createFactLotServer({});
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

test("expand repeats the accounts with suffixed ids", () => {
  const ids = expand(fixture, 12).map((a) => a.id);
  assert.equal(new Set(ids).size, 12);
  assert.equal(ids[0], "acct-001");
  assert.equal(ids[5], "acct-001-2");
});

test("the fixture portfolio runs unattended: cited results and typed refusals, no failures", async () => {
  const db = join(mkdtempSync(join(tmpdir(), "factlot-portfolio-")), "f.db");
  execFileSync("python3", [
    fileURLToPath(
      new URL("../../spec/registry/build_fixture.py", import.meta.url),
    ),
    db,
  ]);
  configureRegistry(db);
  const { url, close } = await start();
  try {
    const s = await runPortfolio({
      url,
      accounts: fixture,
      n: 20,
      concurrency: 3,
      batch: 7,
    });
    assert.equal(s.accounts, 20);
    assert.equal(s.failed, 0, render(s));
    assert.equal(s.done + s.refused, 20);
    // Per lap of five: acct-003's parcel is not in the registry (NotFound), acct-004 states two comparables
    // (CalcInputError); acct-001, -002 and -005 are done.
    assert.equal(s.done, 12);
    assert.equal(s.refused, 8);
    assert.equal(s.refusals["candidates: NotFound"], 4);
    assert.equal(s.refusals["arithmetic: CalcInputError"], 4);
    // A refused account still has its other steps cited.
    const r3 = s.results.find((r) => r.id === "acct-003")!;
    assert.equal(r3.status, "refused");
    assert.deepEqual(
      r3.steps.map((x) => x.kind),
      ["cited", "refused", "cited"],
    );
    assert.equal(r3.packet, "ready", "its deadline and arithmetic are cited");
    assert.equal(
      s.results.find((r) => r.id === "acct-004")!.packet,
      "not_ready",
    );
    assert.equal(s.packets_ready, 16);
    assert.ok(s.per_account_ms.p95 >= s.per_account_ms.p50);
    assert.match(render(s), /accounts 20: done 12, refused 8, failed 0/);
  } finally {
    configureRegistry(undefined);
    await close();
  }
});

test("an account whose step ends without a cited result or a typed refusal fails the run (exit 1)", async () => {
  // An unreachable server and a server that answers without a typed error.
  const dead = await runPortfolio({
    url: "http://127.0.0.1:9",
    accounts: fixture.slice(0, 1),
    n: 1,
  });
  assert.equal(dead.failed, 1);
  const bad = await runPortfolio({
    url: "http://example.invalid",
    accounts: fixture.slice(0, 1),
    n: 2,
    fetch: (async () =>
      new Response("<html>oops</html>", { status: 502 })) as typeof fetch,
  });
  assert.equal(bad.failed, 2);
  const uncited = await runPortfolio({
    url: "http://example.invalid",
    accounts: fixture.slice(0, 1),
    n: 1,
    fetch: (async () =>
      new Response(JSON.stringify({ value: {} }), {
        status: 200,
      })) as typeof fetch,
  });
  assert.equal(uncited.failed, 1);
  assert.match(JSON.stringify(uncited.results[0]), /no citation/);
  // A 429 with its typed error is the server's answer, not a failure, and is not retried.
  let calls = 0;
  const limited = await runPortfolio({
    url: "http://example.invalid",
    accounts: fixture.slice(0, 1),
    n: 1,
    fetch: (async () => {
      calls++;
      return new Response(
        JSON.stringify({ error: "RateLimited", message: "slow down" }),
        { status: 429 },
      );
    }) as typeof fetch,
  });
  assert.equal(limited.failed, 0);
  assert.equal(limited.refused, 1);
  assert.equal(calls, 3, "one call per step, no retry");
});

test("the script exits 2 without a URL and 1 when an account fails", () => {
  const script = fileURLToPath(new URL("./portfolio.ts", import.meta.url));
  const run = (env: Record<string, string>) => {
    try {
      execFileSync("node", ["--experimental-strip-types", script], {
        env: { PATH: process.env.PATH ?? "", ...env },
        stdio: "pipe",
      });
      return 0;
    } catch (e) {
      return (e as { status: number }).status;
    }
  };
  assert.equal(run({}), 2);
  assert.equal(
    run({ FACTLOT_URL: "http://127.0.0.1:9", FACTLOT_PORTFOLIO_N: "1" }),
    1,
  );
});
