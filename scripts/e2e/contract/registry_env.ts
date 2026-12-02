// The registry Worker's code as the contract test runs it: the fixture pack (spec/registry/build_fixture.py, standing
// in for the hosted counties) and the record source the environment names (RECORD_COUNTIES, RECORD_BRIDGE_URL,
// RECORD_BRIDGE_TOKEN), which reaches the record's real bridge over HTTP.
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildPack } from "../../registry/pack.ts";
import { fileAssets } from "../../../deploy/registry/src/file_assets.ts";
import {
  recordBackendFromEnv,
  type RecordBackend,
} from "../../../deploy/registry/src/record.ts";
import { Pack, assetsSource } from "../../../deploy/registry/src/store.ts";
import { runRegistryTool } from "../../../deploy/registry/src/tools.ts";

type Row = Record<string, unknown>;

const spec = fileURLToPath(new URL("../../../spec/registry/", import.meta.url));
let assets: ReturnType<typeof fileAssets> | undefined;

function packAssets() {
  if (!assets) {
    const dir = mkdtempSync(join(tmpdir(), "factlot-contract-pack-"));
    const fixture = join(dir, "fixture.db");
    execFileSync("python3", [join(spec, "build_fixture.py"), fixture]);
    buildPack([{ name: "fixture", path: fixture }], join(dir, "pack"));
    assets = fileAssets(join(dir, "pack"));
  }
  return assets;
}

/** The record source from the environment (a real HTTP bridge), or undefined when no county is configured. */
export function backend(): RecordBackend | undefined {
  return recordBackendFromEnv(process.env);
}

/** One registry tool, as the registry Worker answers it, with the record source of the environment. */
export async function registryTool(
  tool: string,
  input: Row,
  rb: RecordBackend | undefined = backend(),
): Promise<{ ok: boolean; result?: Row; error?: Row }> {
  const out = await runRegistryTool(
    new Pack(assetsSource(packAssets())),
    tool,
    input,
    rb,
  );
  return out as { ok: boolean; result?: Row; error?: Row };
}
