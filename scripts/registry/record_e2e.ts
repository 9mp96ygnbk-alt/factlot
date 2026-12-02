// End to end through a real record bridge: the agent sequence (coverage, resolve a parcel, read its history, list
// candidates under FactLot's rule) for one record-served county, through the registry Worker's own code.
//
//   RECORD_BRIDGE_URL=https://... RECORD_BRIDGE_TOKEN=cre_... \
//   node --experimental-strip-types --conditions=factlot-source --import ./scripts/test/workers-stub.mjs \
//     scripts/registry/record_e2e.ts --pack <pack dir> --county <5-digit FIPS> --apn <parcel number> [--search <street>]
//
// The token is read from the environment and never printed. The candidate tool is Texas-only; for a county outside
// Texas (the record's test fixtures use the reserved state code 99) the same rule code is called directly
// (recordTxEquity), and the output says so. Exit status 0 only when every step answered as expected.
import { TX_EQUITY_DEFAULTS } from "../../packages/tools/src/registry.ts";
import { fileAssets } from "../../deploy/registry/src/file_assets.ts";
import {
  recordBackendFromEnv,
  recordTxEquity,
} from "../../deploy/registry/src/record.ts";
import { Pack, assetsSource } from "../../deploy/registry/src/store.ts";
import { runRegistryTool } from "../../deploy/registry/src/tools.ts";

type Row = Record<string, unknown>;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<number> {
  const packDir = arg("--pack");
  const county = arg("--county");
  const apn = arg("--apn");
  if (!packDir || !county || !apn) {
    console.error(
      "usage: record_e2e.ts --pack <dir> --county <fips5> --apn <apn> [--search <street>]",
    );
    return 2;
  }
  const rb = recordBackendFromEnv({
    RECORD_COUNTIES: county,
    RECORD_BRIDGE_URL: process.env.RECORD_BRIDGE_URL,
    RECORD_BRIDGE_TOKEN: process.env.RECORD_BRIDGE_TOKEN,
  });
  if (!rb) throw new Error(`${county} cannot be served from the record`);
  const pack = new Pack(assetsSource(fileAssets(packDir)));
  const run = async (tool: string, input: Row) => {
    const t = performance.now();
    const out = await runRegistryTool(pack, tool, input, rb);
    return { out, ms: Math.round(performance.now() - t) };
  };
  let failed = 0;
  const step = (name: string, good: boolean, detail: string) => {
    if (!good) failed += 1;
    console.log(`${good ? "ok  " : "FAIL"} ${name}: ${detail}`);
  };

  const cov = await run("registry_coverage", {});
  const listed = cov.out.ok
    ? ((cov.out.result as Row).counties as Row[]).find(
        (c) => c.region === `us-${county}`,
      )
    : undefined;
  step(
    "registry_coverage",
    !!listed,
    listed
      ? `us-${county} listed, ${String(listed.parcels)} parcels (${cov.ms} ms)`
      : JSON.stringify(cov.out).slice(0, 200),
  );

  const res = await run("registry_resolve_parcel", {
    state_fips: county.slice(0, 2),
    county_fips: county.slice(2),
    apn,
  });
  const urn = res.out.ok
    ? ((res.out.result as Row).urn as string | null)
    : null;
  step("registry_resolve_parcel", !!urn, `${String(urn)} (${res.ms} ms)`);
  if (!urn) return 1;

  const got = await run("registry_get", { urn, include_history: true });
  const rec = got.out.ok ? (got.out.result as Row) : null;
  const facts = (rec?.facts as Row[] | undefined) ?? [];
  const history = (rec?.value_history as Row[] | undefined) ?? [];
  const allRights = facts.every(
    (f) => f.rights && (f.rights as Row).ai_use !== undefined,
  );
  step(
    "registry_get",
    !!rec && facts.length > 0 && allRights,
    `${facts.length} facts, each with rights; value history years ${history.map((h) => String(h.tax_year)).join(", ")}; ${((rec?.history as Row[] | undefined) ?? []).length} facts in history (${got.ms} ms)`,
  );

  const params = { ...TX_EQUITY_DEFAULTS };
  let eq: Row | null;
  let how: string;
  const t = performance.now();
  if (county.startsWith("48")) {
    const out = await runRegistryTool(
      pack,
      "registry_tx_equity_candidates",
      { urn, ...params },
      rb,
    );
    eq = out.ok ? (out.result as Row) : null;
    how = "registry_tx_equity_candidates";
  } else {
    eq = await recordTxEquity(rb, urn, params);
    how = "FactLot's rule called directly (the tool is Texas-only)";
  }
  const sel = (eq?.selection as Row | undefined) ?? {};
  step(
    "candidates",
    !!eq,
    `${how}: ${((eq?.candidates as Row[] | undefined) ?? []).map((c) => String(c.apn)).join(", ") || "none"}; steps ${JSON.stringify(((sel.steps as Row[] | undefined) ?? []).map((s) => s.left))}; ${((eq?.warnings as string[] | undefined) ?? []).length} warnings (${Math.round(performance.now() - t)} ms)`,
  );

  const street = arg("--search");
  if (street) {
    const s = await run("registry_search_address", {
      query: street,
      county_fips: county,
      limit: 5,
    });
    const results = s.out.ok ? ((s.out.result as Row).results as Row[]) : [];
    step(
      "registry_search_address",
      results.length > 0,
      `${results.length} results for "${street}" (${s.ms} ms)`,
    );
  }
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
