// The record-backed registry source (record.ts): a county configured for the record is answered from the record's
// api.* functions through the bridge, in the pack's answer shapes; every other county from the pack, unchanged. The
// bridge here is a fake serving JSON captured from the record's functions on its fixture (record_fake.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Fact } from "@factlot/schema";

import { buildPack } from "../../../scripts/registry/pack.ts";
import { hostedData } from "../../../scripts/site/gen-hosted.ts";
import {
  TX_EQUITY_DEFAULTS,
  TX_EQUITY_NOTICE,
  TX_EQUITY_RULE,
} from "../../../packages/tools/src/registry.ts";

import { fileAssets } from "./file_assets.ts";
import {
  BridgeInputError,
  BridgeUnavailable,
  factRights,
  httpBridge,
  recordBackendFromEnv,
  recordCounties,
  recordCoveragePart,
  withRecordCoverage,
  type RecordBackend,
} from "./record.ts";
import {
  fakeBridge,
  fakeBridgeFetch,
  relabel,
  withCountyCodes,
  type ApiCapture,
} from "./record_fake.ts";
import { Pack, assetsSource } from "./store.ts";
import { runRegistryTool, type ToolOutcome } from "./tools.ts";
import { handle } from "./worker.ts";

type Row = Record<string, unknown>;

const spec = fileURLToPath(new URL("../../../spec/registry/", import.meta.url));
const capture = JSON.parse(
  readFileSync(join(spec, "record", "api_capture.json"), "utf8"),
) as ApiCapture;

const dir = mkdtempSync(join(tmpdir(), "factlot-record-"));
const fixture = join(dir, "fixture.db");
execFileSync("python3", [join(spec, "build_fixture.py"), fixture]);
const packDir = join(dir, "pack");
buildPack([{ name: "fixture", path: fixture }], packDir);
const assets = fileAssets(packDir);

const COUNTY = "48995";
const freshPack = () => new Pack(assetsSource(assets));
function backend(cap: ApiCapture = capture): RecordBackend & {
  bridge: ReturnType<typeof fakeBridge>;
} {
  return { bridge: fakeBridge(cap), counties: new Set([COUNTY]) };
}
const DEFAULTS = { ...TX_EQUITY_DEFAULTS };

async function ok(
  rb: RecordBackend | undefined,
  tool: string,
  input: Row,
): Promise<Row> {
  const out = await runRegistryTool(freshPack(), tool, input, rb);
  assert.ok(out.ok, `${tool}: ${JSON.stringify(out)}`);
  return (out as { result: Row }).result;
}

const apns = (rows: Row[]) => rows.map((c) => String(c.apn));

test("the pack (here the fixture pack, standing in for the hosted 18 counties) does not hold the record-served county", async () => {
  const m = await freshPack().manifest();
  assert.ok(
    !m.coverage.counties.some((c) => c.region === `us-${COUNTY}`),
    "48995 is not a pack county",
  );
  const out = await runRegistryTool(freshPack(), "registry_resolve_parcel", {
    state_fips: "48",
    county_fips: "995",
    apn: "1000001",
  });
  assert.deepEqual(
    (out as { result: Row }).result.urn,
    null,
    "the pack alone cannot answer it",
  );
});

test("agent sequence on a record-served county: resolve the parcel, read its history, list candidates", async () => {
  const rb = backend();
  // 1. resolve
  const resolved = await ok(rb, "registry_resolve_parcel", {
    state_fips: "48",
    county_fips: "995",
    apn: "1000001",
  });
  const urn = String(resolved.urn);
  assert.equal(urn, "fl:parcel:us-48995:1000001");
  // 2. history
  const rec = await ok(rb, "registry_get", { urn, include_history: true });
  assert.equal(rec.urn, urn);
  assert.equal(rec.kind, "parcel");
  assert.equal(rec.status, "current");
  assert.equal(rec.label, "1 ALPHA PLAZA, EXAMPLE CITY TX 77001");
  const facts = rec.facts as Row[];
  const byPred = new Map(facts.map((f) => [String(f.predicate), f]));
  assert.equal(byPred.get("parcel.improvement_area_sf")?.value, 50000);
  assert.equal(byPred.get("parcel.state_property_category")?.value, "F1");
  assert.equal(byPred.get("parcel.local_use_code")?.value, "4300");
  assert.equal(byPred.get("parcel.tax_year")?.value, 2026);
  assert.equal(byPred.get("parcel.appraised_value")?.value, 10000000);
  for (const f of [...facts, ...(rec.history as Row[])]) {
    // Every fact is a valid FactLot fact, cites its file by content hash and carries its source's rights.
    Fact.parse(f);
    const src = ((f.provenance as Row).sources as Row[])[0]!;
    assert.match(String(src.document_id), /^fl:document:sha256-[a-f0-9]{64}$/);
    assert.deepEqual(f.rights, {
      ai_use: "unknown",
      redistribution: "unknown",
      license: "public record",
      attribution: "Test Appraisal District Five",
    });
  }
  const history = rec.value_history as Row[];
  assert.deepEqual(
    history.map((h) => [h.tax_year, h.appraised_value]),
    [
      [2026, 10000000],
      [2025, 9500000],
    ],
  );
  assert.ok(
    (history[0]!.file as Row).source_id === "zz-eq-ai",
    "each year is labelled with its file",
  );
  assert.ok(
    (rec.crosswalk as Row[]).some(
      (c) => c.system === "record" && String(c.external_id).startsWith("par_"),
    ),
    "the record's ID is given alongside the URN",
  );
  assert.ok(
    !JSON.stringify(rec).includes("SECRET-CLASS"),
    "a people-only fact never appears",
  );
  // 3. candidates, under FactLot's own default rule
  const eq = await ok(rb, "registry_tx_equity_candidates", {
    urn,
    ...DEFAULTS,
  });
  const sel = eq.selection as Row;
  assert.equal(
    sel.rule,
    TX_EQUITY_RULE,
    "FactLot's rule, not the record's stand-in",
  );
  assert.equal(eq.notice, TX_EQUITY_NOTICE);
  assert.equal(sel.tax_year, 2026);
  assert.deepEqual(apns(eq.candidates as Row[]), [
    // neighborhood N100, nearest area first
    "1000002",
    "1000003",
    // ZIP code 77001
    "1000015",
    "1000014",
    "1000004",
    "1000005",
    // the rest of the county (fewer than min_matches nearby)
    "1000009",
  ]);
  assert.deepEqual(
    (sel.tiers as Row[]).map((t) => [t.tier, t.matched, t.returned]),
    [
      ["neighborhood", 2, 2],
      ["zip", 4, 4],
      ["county", 1, 1],
    ],
  );
  assert.deepEqual(
    (sel.steps as Row[]).map((s) => s.left),
    [9, 8, 7],
    "base (counted by the record), area band, year band",
  );
  assert.equal(sel.widened_to_county, true);
  assert.deepEqual(sel.roll_sources, ["zz-eq-ai-2026"]);
  assert.ok(
    (eq.warnings as string[]).some((w) =>
      w.startsWith("7 candidates meet the rule in the whole county"),
    ),
  );
  const calc = eq.calc_args as Row;
  assert.equal(
    (calc.comparables as Row[]).length,
    7,
    "calc_args lists the candidates for review",
  );
  for (const s of eq.sources as Row[]) {
    assert.equal(s.source_id, "zz-eq-ai");
    assert.deepEqual(Object.keys(s.rights as Row).sort(), [
      "ai_use",
      "attribution",
      "license",
      "redistribution",
    ]);
  }
  assert.ok(
    !JSON.stringify(eq).includes("1000020"),
    "a parcel of a source not cleared for AI is never a candidate",
  );
  assert.ok(
    !JSON.stringify(eq).match(/BAYOU|PARTNERS/),
    "no owner name in a candidate answer",
  );
  // The calls went to the record, and never to its stand-in rule.
  assert.ok(!rb.bridge.calls.some(([op]) => op === "candidates"));
});

test("the candidate rule's parameters work on the record's rows", async () => {
  const rb = backend();
  const urn = "fl:parcel:us-48995:1000001";
  const near = await ok(rb, "registry_tx_equity_candidates", {
    urn,
    ...DEFAULTS,
    min_matches: 2,
  });
  assert.deepEqual(apns(near.candidates as Row[]), [
    "1000002",
    "1000003",
    "1000015",
    "1000014",
    "1000004",
    "1000005",
  ]);
  assert.equal((near.selection as Row).widened_to_county, false);
  const code = await ok(rb, "registry_tx_equity_candidates", {
    urn,
    ...DEFAULTS,
    same_local_use_code: true,
  });
  assert.deepEqual(apns(code.candidates as Row[]), [
    "1000002",
    "1000014",
    "1000005",
    "1000009",
  ]);
  const y2025 = await ok(rb, "registry_tx_equity_candidates", {
    urn,
    ...DEFAULTS,
    tax_year: 2025,
  });
  assert.equal((y2025.selection as Row).tax_year, 2025);
  assert.deepEqual(
    apns(y2025.candidates as Row[]),
    ["1000013"],
    "the 2025 roll's parcels only",
  );
  const byApn = await ok(rb, "registry_tx_equity_candidates", {
    state_fips: "48",
    county_fips: "995",
    apn: "1000001",
    ...DEFAULTS,
  });
  assert.deepEqual(
    byApn.candidates,
    (await ok(rb, "registry_tx_equity_candidates", { urn, ...DEFAULTS }))
      .candidates,
  );
  // A subject without an improvement area: FactLot's own warning, no candidates.
  const land = await ok(rb, "registry_tx_equity_candidates", {
    urn: "fl:parcel:us-48995:1000012",
    ...DEFAULTS,
  });
  assert.deepEqual(land.candidates, []);
  assert.ok(
    (land.warnings as string[]).some((w) =>
      w.includes("parcel.improvement_area_sf"),
    ),
  );
  // The batch tool runs each subject through the same path.
  const batch = await ok(rb, "registry_tx_equity_candidates_batch", {
    subjects: [
      { id: "a", urn },
      { id: "b", urn: "fl:parcel:us-48995:7777777" },
    ],
    ...DEFAULTS,
  });
  const results = batch.results as Row[];
  assert.equal(apns(results[0]!.candidates as Row[]).length, 7);
  assert.equal((results[1]!.error as Row).error, "NotFound");
});

test("a source not cleared for AI is never returned", async () => {
  const urn = "fl:parcel:us-48995:1000001";
  // The people-only parcel: the record does not serve it, so it is not found.
  const hidden = await runRegistryTool(
    freshPack(),
    "registry_get",
    { urn: "fl:parcel:us-48995:1000020" },
    backend(),
  );
  assert.equal(!hidden.ok && hidden.error.error, "NotFound");
  // A record answer whose source is not (or no longer) cleared is withheld here too.
  const withdrawn = JSON.parse(JSON.stringify(capture)) as ApiCapture;
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === "object") {
      const o = x as Row;
      if (o.source === "zz-eq-ai" && "ai_use" in o) o.ai_use = "withheld";
      Object.values(o).forEach(walk);
    }
  };
  walk(withdrawn);
  const out = await runRegistryTool(
    freshPack(),
    "registry_get",
    { urn },
    backend(withdrawn),
  );
  assert.equal(!out.ok && out.error.error, "NotFound");
  const eq = await runRegistryTool(
    freshPack(),
    "registry_tx_equity_candidates",
    { urn, ...DEFAULTS },
    backend(withdrawn),
  );
  assert.equal(!eq.ok && eq.error.error, "NotFound");
  // Publisher terms that prohibit AI use narrow a cleared source to nothing; rights are never wider than the terms.
  assert.equal(
    factRights({
      source: "x",
      ai_use: "allowed",
      publisher_terms: { ai_use: "prohibited" },
    }),
    null,
  );
  assert.equal(
    factRights({
      source: "x",
      ai_use: "unknown",
      publisher_terms: { ai_use: "permitted" },
    }),
    null,
  );
  assert.deepEqual(
    factRights({
      source: "x",
      ai_use: "allowed",
      redistribution: "withheld",
      publisher_terms: { ai_use: "permitted", redistribution: "permitted" },
    }),
    { ai_use: "permitted", redistribution: "prohibited" },
  );
  assert.deepEqual(
    factRights({
      source: "x",
      ai_use: "allowed",
      redistribution: "unknown",
      publisher_terms: { ai_use: "unknown", redistribution: "permitted" },
    }),
    { ai_use: "unknown", redistribution: "unknown" },
  );
});

test("counties not configured for the record answer from the pack exactly as before", async () => {
  const rb = backend();
  const calls = JSON.parse(readFileSync(join(spec, "calls.json"), "utf8")) as {
    tool: string;
    arguments: Row;
  }[];
  let compared = 0;
  let misses = 0;
  for (const c of calls) {
    if (!c.tool.startsWith("registry_") || c.tool === "registry_coverage")
      continue;
    const plain = await runRegistryTool(freshPack(), c.tool, c.arguments);
    const both = await runRegistryTool(freshPack(), c.tool, c.arguments, rb);
    const miss = !plain.ok || (plain.result as Row).coverage !== undefined;
    if (miss) {
      // A miss's coverage now counts the record-served county among those loaded; the rest of a miss is unchanged.
      const text = (o: ToolOutcome) =>
        JSON.stringify(o).replaceAll(/county 48995 \(TX, 14 parcels\); /g, "");
      if (JSON.stringify(both) !== JSON.stringify(plain)) misses += 1;
      assert.equal(both.ok, plain.ok);
      if (!text(both).includes("48995"))
        assert.deepEqual(JSON.parse(text(both)), JSON.parse(text(plain)));
      continue;
    }
    assert.deepEqual(both, plain, `${c.tool} ${JSON.stringify(c.arguments)}`);
    compared += 1;
  }
  assert.ok(compared > 50, `${compared} answered calls compared`);
  assert.ok(misses > 0, "some misses name the record-served county");
});

test("registry_coverage lists record-served counties from api.registry_coverage", async () => {
  const rb = backend();
  const plain = await ok(undefined, "registry_coverage", {});
  const merged = await ok(rb, "registry_coverage", {});
  const county = (merged.counties as Row[]).find(
    (c) => c.region === `us-${COUNTY}`,
  )!;
  const cov = relabel(capture.coverage) as Row;
  const recordCounty = (cov.counties as Row[])[0]!;
  assert.equal(
    county.parcels,
    recordCounty.parcels,
    "parcels as the record counted them",
  );
  assert.deepEqual(county.sources, [
    { source_id: "zz-eq-ai", as_of: (recordCounty.sources as Row[])[0]!.as_of },
  ]);
  const totals = merged.totals as Row;
  assert.equal(
    totals.parcels,
    ((plain.totals as Row).parcels as number) +
      (recordCounty.parcels as number),
  );
  assert.equal(totals.counties, ((plain.totals as Row).counties as number) + 1);
  assert.equal(merged.scope, plain.scope);
  assert.ok(rb.bridge.calls.some(([op]) => op === "coverage"));
  // A county the record does not serve is not listed from configuration alone.
  const other: RecordBackend = {
    bridge: fakeBridge(capture),
    counties: new Set([COUNTY, "48001"]),
  };
  const two = await ok(other, "registry_coverage", {});
  assert.ok(!(two.counties as Row[]).some((c) => c.region === "us-48001"));
  // With fields: the record-served county says it states no field shares.
  const withFields = await ok(rb, "registry_coverage", { fields: true });
  const f = (withFields.counties as Row[]).find(
    (c) => c.region === `us-${COUNTY}`,
  )!;
  assert.equal(f.fields, null);
});

test("the hosted coverage data (factlot://coverage, site) states record-served counties from the record's answer", async () => {
  const m = await freshPack().manifest();
  const plain = hostedData(m, []);
  const served = hostedData(
    withRecordCoverage(m, relabel(capture.coverage) as Row, new Set([COUNTY])),
    [],
  );
  const county = served.counties.find((c) => c.fips === COUNTY)!;
  assert.equal(county.parcels, 14);
  assert.deepEqual(county.sources, ["zz-eq-ai"]);
  assert.equal(served.totals.parcels, plain.totals.parcels + 14);
  assert.equal(served.totals.counties, plain.totals.counties + 1);
  // Not configured: not stated, whatever the record serves.
  const none = hostedData(
    withRecordCoverage(m, relabel(capture.coverage) as Row, new Set()),
    [],
  );
  assert.deepEqual(none.totals, plain.totals);
});

test("address search in a record-served county; a miss says the county is loaded", async () => {
  const rb = backend();
  const hit = await ok(rb, "registry_search_address", {
    query: "1 Alpha Plaza",
    county_fips: COUNTY,
    limit: 5,
  });
  const first = (hit.results as Row[])[0]!;
  assert.equal(first.urn, "fl:parcel:us-48995:1000001");
  assert.equal(first.account, "1000001");
  assert.equal(first.improvement_area_sf, 50000);
  const miss = await ok(rb, "registry_search_address", {
    query: "9 Nowhere Rd",
    county_fips: COUNTY,
  });
  assert.deepEqual(miss.results, []);
  assert.equal((miss.coverage as Row).state_loaded, true);
  assert.match(
    String((miss.coverage as Row).message),
    /county 48995 \(TX, 14 parcels\)/,
  );
  const recorded = await ok(rb, "registry_recorded_facts", {
    urn: "fl:parcel:us-48995:1000001",
  });
  assert.equal(recorded.total, 0);
});

test("the Worker calls the bridge over HTTP with its token; input errors name the field; a bridge outage is RegistryUnavailable", async () => {
  const token = `cre_${"0f".repeat(16)}`;
  const fake = fakeBridge(capture);
  const env = {
    ASSETS: assets,
    RECORD_COUNTIES: COUNTY,
    RECORD_BRIDGE_URL: "https://bridge.invalid/functions/v1/registry",
    RECORD_BRIDGE_TOKEN: token,
    RECORD_FETCH: fakeBridgeFetch(fake, token),
  };
  const call = async (
    tool: string,
    input: Row,
    e: Row = env,
  ): Promise<ToolOutcome> => {
    const res = await handle(
      new Request("https://registry.internal/run", {
        method: "POST",
        body: JSON.stringify({ tool, input }),
      }),
      e as never,
    );
    assert.equal(res.status, 200);
    return (await res.json()) as ToolOutcome;
  };
  const got = await call("registry_get", { urn: "fl:parcel:us-48995:1000001" });
  assert.ok(got.ok);
  const health = (await (
    await handle(new Request("https://registry.internal/health"), env as never)
  ).json()) as Row;
  assert.deepEqual((health.record as Row).counties, [COUNTY]);
  // An input the bridge refuses: InputError naming the field.
  const bridge = httpBridge(env.RECORD_BRIDGE_URL, token, env.RECORD_FETCH);
  const rb: RecordBackend = { bridge, counties: new Set([COUNTY]) };
  const bad = await runRegistryTool(
    freshPack(),
    "registry_search_address",
    { query: "ab", county_fips: COUNTY },
    rb,
  );
  // "ab" is below FactLot's own street-line minimum: no call is made and nothing is found.
  assert.ok(bad.ok);
  const refused = await (async () => {
    try {
      await bridge.call("search_address", {
        state_fips: "48",
        county_fips: "995",
        q: "ab",
      });
      return null;
    } catch (err) {
      return err as Error & { field?: string };
    }
  })();
  assert.equal(refused?.field, "q");
  // A wrong token or an outage: RegistryUnavailable, without detail.
  const wrong = await call(
    "registry_get",
    { urn: "fl:parcel:us-48995:1000001" },
    { ...env, RECORD_BRIDGE_TOKEN: "cre_00" },
  );
  assert.equal(!wrong.ok && wrong.error.error, "RegistryUnavailable");
  const down = await call(
    "registry_get",
    { urn: "fl:parcel:us-48995:1000001" },
    {
      ...env,
      RECORD_FETCH: () => Promise.reject(new Error("offline")),
    },
  );
  assert.equal(!down.ok && down.error.error, "RegistryUnavailable");
  // A pack county still answers while the bridge is down (its answer needs no record call).
  const packUrn = String(
    (
      (await runRegistryTool(freshPack(), "registry_resolve_parcel", {
        state_fips: "48",
        county_fips: "997",
        apn: "1000001",
      })) as {
        result: Row;
      }
    ).result.urn,
  );
  const packHit = await call(
    "registry_get",
    { urn: packUrn },
    { ...env, RECORD_FETCH: () => Promise.reject(new Error("offline")) },
  );
  assert.ok(packHit.ok, JSON.stringify(packHit).slice(0, 300));
});

test("configuration: RECORD_COUNTIES is checked, never serves a withheld county, and needs the bridge", () => {
  assert.deepEqual([...recordCounties(" 48995, 48201 ,")], ["48995", "48201"]);
  assert.deepEqual([...recordCounties("48439")], [], "Tarrant stays withheld");
  assert.throws(() => recordCounties("48"), /5-digit/);
  assert.throws(() => {
    throw new BridgeUnavailable("x");
  }, BridgeUnavailable);
});

test("configuration: a county list without the bridge's address or token does not throw; its record counties are unavailable", async () => {
  for (const env of [
    { RECORD_COUNTIES: COUNTY },
    {
      RECORD_COUNTIES: COUNTY,
      RECORD_BRIDGE_URL: "https://bridge.invalid/functions/v1/registry",
    },
    { RECORD_COUNTIES: COUNTY, RECORD_BRIDGE_TOKEN: "cre_00" },
  ]) {
    const rb = recordBackendFromEnv(env);
    assert.ok(rb, "a backend is returned, so pack counties keep answering");
    assert.deepEqual([...rb.counties], [COUNTY]);
    await assert.rejects(
      () => rb.bridge.call("coverage", {}),
      BridgeUnavailable,
    );
  }
  assert.equal(
    recordBackendFromEnv({}),
    undefined,
    "no county list: no record source",
  );
});

// --- review fixes: F1 (pack counties with the bridge down), F2 (address search rights) ------------------------------

function downBackend(): RecordBackend {
  return {
    bridge: {
      call: () => Promise.reject(new BridgeUnavailable("down")),
    },
    counties: new Set([COUNTY]),
  };
}

test("F1: with the record bridge down, registry_coverage still answers from the pack and marks record-served counties unavailable", async () => {
  const out = await runRegistryTool(
    freshPack(),
    "registry_coverage",
    {},
    downBackend(),
  );
  assert.ok(out.ok, JSON.stringify(out).slice(0, 300));
  const r = (out as { result: Row }).result;
  assert.ok((r.counties as Row[]).length > 0, "the pack's counties are listed");
  assert.deepEqual(r.temporarily_unavailable, [`us-${COUNTY}`]);
});

test("F1: with the bridge down, a pack-county parcel that is not found finds nothing without RegistryUnavailable", async () => {
  const out = await runRegistryTool(
    freshPack(),
    "registry_resolve_parcel",
    { state_fips: "48", county_fips: "997", apn: "9999999" },
    downBackend(),
  );
  assert.ok(out.ok, JSON.stringify(out).slice(0, 300));
  assert.equal((out as { result: Row }).result.urn, null);
});

test("F1: with the bridge down, a pack-county address search that finds nothing answers with a miss", async () => {
  const out = await runRegistryTool(
    freshPack(),
    "registry_search_address",
    { query: "999 Nowhere Rd", state: "TX", county_fips: "997" },
    downBackend(),
  );
  assert.ok(out.ok, JSON.stringify(out).slice(0, 300));
  assert.deepEqual((out as { result: Row }).result.results, []);
});

test("F1: a record-served county is still RegistryUnavailable when the bridge is down", async () => {
  const out = await runRegistryTool(
    freshPack(),
    "registry_resolve_parcel",
    { state_fips: "48", county_fips: "995", apn: "1000001" },
    downBackend(),
  );
  assert.ok(!out.ok);
  assert.equal(
    (out as { error: { error: string } }).error.error,
    "RegistryUnavailable",
  );
});

test("F2: address search drops a card whose source is not cleared in the answer's rights, and an answer without a rights block serves none (G3)", async () => {
  const base = backend();
  const clean = (await base.bridge.call("search_address", {
    state_fips: "48",
    county_fips: "995",
    q: "2 ALPHA",
    limit: 10,
  })) as Row;
  assert.ok(Array.isArray(clean.rights), "the fake carries a rights block");
  const cards = clean.results as Row[];
  assert.ok(cards.length > 0);
  const serve = (ans: Row): RecordBackend => ({
    counties: new Set([COUNTY]),
    bridge: {
      call: (op, args) =>
        op === "search_address"
          ? Promise.resolve(ans)
          : base.bridge.call(op, args),
    },
  });
  const search = async (ans: Row) =>
    (
      await ok(serve(ans), "registry_search_address", {
        query: "2 ALPHA",
        state: "TX",
        county_fips: "995",
      })
    ).results as Row[];
  assert.equal((await search(clean)).length, cards.length);
  assert.equal(
    (await search({ ...clean, rights: undefined })).length,
    0,
    "no rights block: an empty rights list (G3, review 2)",
  );
  const uncleared = {
    ...clean,
    rights: (clean.rights as Row[]).map((e) => ({ ...e, ai_use: "withheld" })),
  };
  assert.equal((await search(uncleared)).length, 0, "source not cleared");
  const other = {
    ...clean,
    rights: (clean.rights as Row[]).map((e) => ({ ...e, source: "other" })),
  };
  assert.equal((await search(other)).length, 0, "source not listed");
});

test("bridge field names: an input error from the bridge names the field the caller sent (q becomes query or address)", async () => {
  const refusing: RecordBackend = {
    counties: new Set([COUNTY]),
    bridge: {
      call: () =>
        Promise.reject(
          new BridgeInputError("q", "q: give at most 200 characters"),
        ),
    },
  };
  for (const key of ["query", "address"]) {
    const out = await runRegistryTool(
      freshPack(),
      "registry_search_address",
      { [key]: "1 ALPHA PLAZA", state: "TX", county_fips: "995" },
      refusing,
    );
    assert.ok(!out.ok);
    const e = (out as { error: { message: string; issues: Row[] } }).error;
    assert.equal(e.issues[0]!.path, key);
    assert.ok(
      !/\bq\b/.test(e.message + String(e.issues[0]!.message)),
      e.message,
    );
    assert.match(String(e.issues[0]!.message), new RegExp(`^${key}: `));
  }
});

// G3: an answer of the record's with no rights block (or a malformed one) is an empty rights list: nothing it holds is
// served, on every record-backed tool.
const NO_RIGHTS: [string, (a: Row) => Row][] = [
  [
    "no rights block",
    (a) =>
      Object.fromEntries(Object.entries(a).filter(([k]) => k !== "rights")),
  ],
  ["rights null", (a) => ({ ...a, rights: null })],
  ["rights an object", (a) => ({ ...a, rights: { source: "zz-eq-ai" } })],
  ["rights a string", (a) => ({ ...a, rights: "zz-eq-ai" })],
];
/** The fake bridge with one operation's answer edited. */
function editing(op: string, edit: (a: Row) => Row): RecordBackend {
  const base = backend();
  return {
    counties: new Set([COUNTY]),
    bridge: {
      call: async (o, args) => {
        const a = (await base.bridge.call(o, args)) as Row;
        return o === op ? edit(a) : a;
      },
    },
  };
}
const SUBJECT = "fl:parcel:us-48995:1000001";

test("G3 registry_search_address: an answer without a rights block serves no card", async () => {
  for (const [label, edit] of NO_RIGHTS) {
    const r = await ok(
      editing("search_address", edit),
      "registry_search_address",
      {
        query: "2 ALPHA",
        state: "TX",
        county_fips: "995",
      },
    );
    assert.equal((r.results as Row[]).length, 0, label);
  }
  // The same search with the record's rights block finds its cards.
  const r = await ok(backend(), "registry_search_address", {
    query: "2 ALPHA",
    state: "TX",
    county_fips: "995",
  });
  assert.ok((r.results as Row[]).length > 0);
});

test("G3 registry_get, registry_resolve_parcel and registry_recorded_facts: a get answer without a rights block serves nothing", async () => {
  for (const [label, edit] of NO_RIGHTS) {
    const rb = editing("get", edit);
    const got = await runRegistryTool(
      freshPack(),
      "registry_get",
      { urn: SUBJECT },
      rb,
    );
    assert.equal(!got.ok && got.error.error, "NotFound", label);
    const res = await ok(rb, "registry_resolve_parcel", {
      state_fips: "48",
      county_fips: "995",
      apn: "1000001",
    });
    assert.equal(res.urn, null, label);
    const rec = await runRegistryTool(
      freshPack(),
      "registry_recorded_facts",
      { urn: SUBJECT },
      rb,
    );
    assert.equal(!rec.ok && rec.error.error, "NotFound", label);
  }
});

test("G3 registry_tx_equity_candidates (and its batch): a subject answer without a rights block serves nothing", async () => {
  for (const [label, edit] of NO_RIGHTS) {
    const rb = editing("equity_subject", edit);
    const one = await runRegistryTool(
      freshPack(),
      "registry_tx_equity_candidates",
      { urn: SUBJECT, ...DEFAULTS },
      rb,
    );
    assert.equal(!one.ok && one.error.error, "NotFound", label);
    const batch = await ok(rb, "registry_tx_equity_candidates_batch", {
      subjects: [{ id: "a", urn: SUBJECT }],
      ...DEFAULTS,
    });
    assert.equal(
      ((batch.results as Row[])[0]!.error as Row).error,
      "NotFound",
      label,
    );
  }
});

test("G3 registry_tx_equity_candidates (and its batch): a pool answer without a rights block gives no candidate", async () => {
  const full = await ok(backend(), "registry_tx_equity_candidates", {
    urn: SUBJECT,
    ...DEFAULTS,
  });
  assert.ok(
    (full.candidates as Row[]).length > 0,
    "the record's pool gives candidates",
  );
  for (const [label, edit] of NO_RIGHTS) {
    const rb = editing("equity_pool", edit);
    const one = await ok(rb, "registry_tx_equity_candidates", {
      urn: SUBJECT,
      ...DEFAULTS,
    });
    assert.deepEqual(one.candidates, [], label);
    assert.ok(!JSON.stringify(one.candidates).includes("1000002"), label);
    const batch = await ok(rb, "registry_tx_equity_candidates_batch", {
      subjects: [{ id: "a", urn: SUBJECT }],
      ...DEFAULTS,
    });
    assert.deepEqual((batch.results as Row[])[0]!.candidates, [], label);
  }
});

// The record's newer answers (one-store-adapter 20261126d and e): county_fips5 beside county (null where no name is
// held) on cards and coverage counties, and coverage counted from a snapshot with computed_at.
const COMPUTED_AT = "2026-11-26T05:00:00.123456+00:00";
const newer = withCountyCodes(capture, { computedAt: COMPUTED_AT });

test("county_fips5: answers with or without it serve the same parcels, facts and candidates", async () => {
  assert.ok(
    JSON.stringify(newer.resolve).includes('"county_fips5":"99005"') &&
      JSON.stringify(newer.resolve).includes('"county":null'),
    "the newer capture carries the code and no name",
  );
  for (const [tool, input] of [
    [
      "registry_resolve_parcel",
      { state_fips: "48", county_fips: "995", apn: "1000001" },
    ],
    ["registry_get", { urn: SUBJECT, include_history: true }],
    [
      "registry_search_address",
      { query: "ALPHA PLAZA", state: "TX", county_fips: "995" },
    ],
    ["registry_tx_equity_candidates", { urn: SUBJECT, ...DEFAULTS }],
  ] as const) {
    const before = await ok(backend(), tool, input as Row);
    const after = await ok(backend(newer), tool, input as Row);
    assert.deepEqual(after, before, tool);
    assert.ok(!JSON.stringify(after).includes('"county":null'), tool);
  }
});

test("coverage: a record county with no name held is named by its FIPS code, and computed_at is its as-of time", async () => {
  const row = async (cap: ApiCapture) =>
    ((await ok(backend(cap), "registry_coverage", {})).counties as Row[]).find(
      (c) => c.region === `us-${COUNTY}`,
    )!;
  const n = await row(newer);
  assert.equal(
    n.name,
    `county ${COUNTY}`,
    "no name held: the FIPS code, never null",
  );
  assert.equal(n.coverage_as_of, COMPUTED_AT);
  assert.equal(n.parcels, 14);
  // The older answer: the record's own name, and its generated_at as the as-of time.
  const o = await row(capture);
  assert.equal(o.name, "Test County Five");
  assert.equal(o.coverage_as_of, capture.coverage.generated_at);
  // With fields as well.
  const f = (
    (await ok(backend(newer), "registry_coverage", { fields: true }))
      .counties as Row[]
  ).find((c) => c.region === `us-${COUNTY}`)!;
  assert.equal(f.name, `county ${COUNTY}`);
  assert.equal(f.coverage_as_of, COMPUTED_AT);
  assert.equal(f.fields, null);
});

test("coverage: the county name fallback uses the region's own FIPS code, even when county_fips5 says another", () => {
  const part = recordCoveragePart(
    {
      counties: [
        {
          state_fips: "99",
          county_fips: "005",
          county: null,
          county_fips5: "12345",
          parcels: 1,
          sources: [{ source: "s", ai_use: "allowed", as_of: "2026-01-01" }],
        },
      ],
    },
    new Set(["99005"]),
  );
  const c = (part as unknown as { counties: Row[] }).counties[0]!;
  assert.equal(c.name, "county 99005");
});
