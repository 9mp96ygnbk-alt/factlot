// The registry contract: FactLot's record-backed registry source (deploy/registry/src/record.ts and the registry
// tools in deploy/registry/src/tools.ts) against the record's real bridge (supabase/functions/registry) served
// locally over HTTP, on the record kit's fixture in the reserved state 99 (county 005, configured as RECORD_COUNTIES
// 99005). The same answers are then compared with FactLot's fake bridge (record_fake.ts), which serves JSON captured
// from the same functions on the same fixture, relabelled as Texas county 48995: the fake must stay faithful.
// Started by run.ts, which sets the environment; run alone it skips.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { TX_EQUITY_DEFAULTS } from "@factlot/tools";

import {
  BridgeInputError,
  BridgeUnavailable,
  httpBridge,
  recordTxEquity,
  type RecordBackend,
} from "../../../deploy/registry/src/record.ts";
import {
  fakeBridge,
  type ApiCapture,
} from "../../../deploy/registry/src/record_fake.ts";
import { backend, registryTool } from "./registry_env.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const ON = process.env.FACTLOT_CONTRACT === "1";
const capture = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        "../../../spec/registry/record/api_capture.json",
        import.meta.url,
      ),
    ),
    "utf8",
  ),
) as ApiCapture;

async function okTool(tool: string, input: Json, rb?: RecordBackend) {
  const out = await registryTool(tool, input, rb);
  assert.ok(out.ok, `${tool}: ${JSON.stringify(out).slice(0, 1200)}`);
  return out.result as Json;
}
/** Texas county 48995 of the fake, written as the record's state 99 county 005 (the fake's one relabelling). */
const unrelabel = (v: unknown): unknown =>
  JSON.parse(
    JSON.stringify(v)
      .replace(/us-48995/g, "us-99005")
      .replace(/"48995"/g, '"99005"')
      .replace(/"state_fips":"48"/g, '"state_fips":"99"')
      .replace(/"county_fips":"995"/g, '"county_fips":"005"')
      .replace(/ TX (\d{5})/g, " ZZ $1"),
  );

describe(
  "the registry contract (FactLot's record source against the record's bridge)",
  { skip: !ON && "run by scripts/e2e/contract/run.ts" },
  () => {
    const rb = () => {
      const b = backend();
      assert.ok(b && b.counties.has("99005"), "RECORD_COUNTIES names 99005");
      return b;
    };

    test("coverage: the record-served county is listed from api.registry_coverage", async () => {
      const cov = await okTool("registry_coverage", {}, rb());
      const text = JSON.stringify(cov);
      assert.match(text, /us-99005|99005/);
      assert.doesNotMatch(text, /temporarily_unavailable":\s*\[\s*"/);
    });

    let urn = "";
    test("resolve: a parcel number of the record-served county gives its URN; an unknown one a miss with coverage", async () => {
      const hit = await okTool(
        "registry_resolve_parcel",
        { state_fips: "99", county_fips: "005", apn: "1000001" },
        rb(),
      );
      assert.match(String(hit.urn), /^fl:parcel:us-99005:/);
      urn = String(hit.urn);
      const miss = await okTool(
        "registry_resolve_parcel",
        { state_fips: "99", county_fips: "005", apn: "NO-SUCH-1" },
        rb(),
      );
      assert.equal(miss.urn, null);
      assert.ok(miss.coverage);
    });

    test("get: cited public-record facts with their capture, rights on every fact, a value history, no owner names", async () => {
      const got = await okTool(
        "registry_get",
        { urn, include_history: true },
        rb(),
      );
      const facts = got.facts as Json[];
      assert.ok(facts.length > 3);
      for (const f of facts) {
        assert.equal(f.provenance.method, "public_record", f.predicate);
        const s = f.provenance.sources[0];
        assert.match(
          s.document_id,
          /^fl:document:sha256-[a-f0-9]{64}$|^record:load:\d+$/,
        );
        assert.ok(
          f.rights && f.rights.ai_use,
          `${f.predicate} carries its rights`,
        );
        assert.doesNotMatch(String(f.predicate), /owner|mailing/);
      }
      assert.ok(
        facts.some((f) =>
          /^row \d+$/.test(String(f.provenance.sources[0].section)),
        ),
        "a fact names its row in the capture",
      );
      assert.ok(
        Array.isArray(got.value_history) && got.value_history.length > 0,
      );
      // The same answer from FactLot's fake bridge over the captured JSON (relabelled back to state 99).
      const fakeUrn = urn.replace("us-99005", "us-48995");
      const fake = await okTool(
        "registry_get",
        { urn: fakeUrn, include_history: true },
        { bridge: fakeBridge(capture), counties: new Set(["48995"]) },
      );
      const shape = (r: Json) =>
        (r.facts as Json[])
          .map((f) => `${f.predicate}=${JSON.stringify(f.value)}`)
          .sort();
      assert.deepEqual(
        shape(unrelabel(fake) as Json),
        shape(got),
        "the fake bridge serves the facts the real bridge serves",
      );
    });

    test("address search in the record-served county", async () => {
      const found = await okTool(
        "registry_search_address",
        { query: "1 ALPHA PLAZA", county_fips: "99005" },
        rb(),
      );
      assert.ok(
        (found.results as Json[]).length >= 1,
        JSON.stringify(found).slice(0, 400),
      );
      assert.equal((found.results as Json[])[0]!.urn, urn);
      const none = await okTool(
        "registry_search_address",
        { query: "NOWHERE RD", county_fips: "99005" },
        rb(),
      );
      assert.equal((none.results as Json[]).length, 0);
    });

    test("candidates: FactLot's own rule on the rows the bridge supplies (equity_subject, equity_pool) matches the fake's; the tool itself stays Texas-only", async () => {
      const params = { ...TX_EQUITY_DEFAULTS };
      const real = await recordTxEquity(rb(), urn, params);
      assert.ok(real, "the subject is found");
      const fake = await recordTxEquity(
        { bridge: fakeBridge(capture), counties: new Set(["48995"]) },
        urn.replace("us-99005", "us-48995"),
        params,
      );
      const apns = (r: Json | null) =>
        ((r?.candidates ?? []) as Json[]).map((c) => String(c.apn));
      assert.ok(apns(real).length > 0, JSON.stringify(real).slice(0, 600));
      assert.deepEqual(
        apns(real),
        apns(fake),
        "the fake bridge gives the same candidates",
      );
      const refused = await registryTool(
        "registry_tx_equity_candidates",
        { urn },
        rb(),
      );
      assert.equal(refused.ok, false);
      assert.match(JSON.stringify(refused.error), /Texas/);
    });

    test("bridge errors: a field the bridge refuses names the field (not metered); a wrong token is the bridge being unavailable", async () => {
      const url = process.env.RECORD_BRIDGE_URL!;
      const good = httpBridge(url, process.env.RECORD_BRIDGE_TOKEN!);
      await assert.rejects(
        good.call("resolve_parcel", {
          state_fips: "99",
          county_fips: "5",
          apn: "1",
        }),
        (e: unknown) =>
          e instanceof BridgeInputError && e.field === "county_fips",
      );
      await assert.rejects(
        good.call("search_address", {
          state_fips: "99",
          county_fips: "005",
          query: "ab",
        }),
        (e: unknown) => e instanceof BridgeInputError && e.field === "query",
      );
      const bad = httpBridge(url, "cre_" + "0".repeat(40));
      await assert.rejects(
        bad.call("coverage", {}),
        (e: unknown) => e instanceof BridgeUnavailable,
      );
      const down = await registryTool(
        "registry_get",
        { urn },
        { bridge: bad, counties: new Set(["99005"]) },
      );
      assert.equal(down.ok, false);
    });
  },
);
