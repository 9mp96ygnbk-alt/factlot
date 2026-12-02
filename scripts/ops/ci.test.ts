// Pins what .github/workflows/ci.yml must keep running: on every push and pull request and nightly, lint,
// format check, typecheck, the TypeScript and Python tests, the schema-drift check and the differential suite.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ci = readFileSync(
  new URL("../../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);
const on = /^on:\n((?:[ ]{2}.*\n|\n)+)/m.exec(ci)?.[1] ?? "";

test("ci.yml runs on every push, every pull request and nightly", () => {
  assert.match(on, /^ {2}push:\s*$/m, "push with no branch filter");
  assert.doesNotMatch(on, /branches:/);
  assert.match(on, /^ {2}pull_request:\s*$/m);
  assert.match(on, /^ {2}schedule:\s*\n\s+- cron: "[^"]+"/m);
});

test("ci.yml runs the checks", () => {
  for (const run of [
    "npm run lint",
    "npm run format:check",
    "npm run typecheck",
    "npm test",
    "npm run test:python",
    "npm run schemas:check",
    "npm run differential",
  ])
    assert.ok(ci.includes(`run: ${run}`), run);
});
