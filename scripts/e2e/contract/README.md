# The contract test: FactLot against the record's real functions

`npm test` checks FactLot's exchange tools against an in-process fake exchange
(`scripts/e2e/stakeholders/fake_exchange.ts`, and the small fakes in `packages/tools/src/exchange.test.ts`) and the
record-backed registry source against a fake bridge (`deploy/registry/src/record_fake.ts`). The record checks its own
functions with its own scripts. Neither side alone shows that the two agree. This test does: FactLot's real tool code
calls the record's real exchange function and registry bridge, served locally, with no fake in between.

**It must pass before any deploy of either side**: the FactLot API or registry Worker, or the record's `exchange`
or `registry` edge function or a database file they depend on.

## Run it

```sh
RECORD_KIT_DIR=/path/to/record-rebuild-kit DENO=/path/to/deno npm run test:contract
```

Needs: the record rebuild kit (`RECORD_KIT_DIR`, the repository with `scripts/rebuild_local.sh`), Deno (`DENO`, or
`deno` on the PATH; its cache must hold `npm:postgres@3.4.5` or be able to fetch it), `psql`, and a local Postgres 16
whose superuser psql can reach (with `PGUSER`/`PGHOST`, or, when run as root, as the `postgres` OS user through
`su postgres`). When any of these is missing the test prints `test:contract SKIPPED: <reason>` and exits 0;
`CONTRACT_REQUIRED=1` makes a skip fail (use that in a deploy check). Other settings: `CONTRACT_DB` (scratch database,
default `record_contract`; dropped and rebuilt on every run), `CONTRACT_PGPORT` (default 5432), `CONTRACT_VERBOSE=1`
(every test line), `CONTRACT_SKIP_REBUILD=1` (reuse the database while working on the test itself; the record refuses
more than 60 test packages an hour, so rebuild before a real run).

## What it does

`run.ts`, in order:

1. Rebuilds the scratch database with the kit's own scripts: `scripts/rebuild_local.sh`, then
   `scripts/apply_live_order.sh` (every branch folder, in the live order), then loads the kit's registry fixture
   `tests/fixtures/adapter_equity_fixture.sql` (invented data, reserved state 99, county 005).
2. Creates three login roles with random passwords, never printed: `contract_exchange_fn` and `contract_bridge_fn`
   (members of `record_fn`, so the run proves that role's grants are enough) and `contract_mailer` (member of
   `record_contact_reader`, the only role that reads contact data). Creates two application tokens in `ops.agent`:
   one for the exchange (kind `factlot`) and one for the bridge (kind `factlot_registry`). Secrets go to psql on
   standard input and to the child processes in their environment, and are scrubbed from any output.
3. Serves `supabase/functions/exchange` (`scripts/serve_exchange_local.ts`) and `supabase/functions/registry`
   (`scripts/serve_registry_local.ts`) under Deno on free local ports.
4. Runs, each in its own process, with `FACTLOT_EXCHANGE_URL`, `FACTLOT_EXCHANGE_TOKEN`, `RECORD_BRIDGE_URL`,
   `RECORD_BRIDGE_TOKEN` and `RECORD_COUNTIES=99005` pointing at those servers:
   - `exchange.contract.ts`: `fact_package_send`, `fact_package_respond` and `fact_package_status` through
     `runToolAsync` (the same path as the MCP server and the REST API), for the four kinds, in test mode:
     - expense reconciliation: send; respond with the one-time email code (the test plays the mailer through
       `exchange_private.outbox_claim` as `contract_mailer`); a wrong code refused; agree and dispute; status;
       what the record stored (the dispute's figure is in the note; `own_value` is kept for an estoppel only);
     - estoppel: the tool refuses to sign; the tenant's page (`get`, `request_code`, `verify_code`, `respond` with
       consent and signature); the lender's page (`get`, `rely`); status with signature, links and reliances;
     - rent roll: confirmed at sending; the tool refuses to answer; the lender relies on the matching line only;
     - fact sheet: one item on a quoted document fact, one on a public-record fact read from the record-served
       county through FactLot's registry tools; the page shows the public record's row; reliance per item from
       two links; status shows who relied on which item; a public-record fact without its row is refused by
       FactLot before sending and by the record when sent anyway;
     - `acting_for`: a key marked as acting for a firm (with an account, so the record's token is forwarded)
       sends; the record stored the mark (row and audit), the answer says so and status returns it; a test send
       without the token does not send the mark and does not claim it was stored.
       A page step (a person's action no tool takes) is the page's own request posted to the same function.
   - `registry.contract.ts`: coverage, resolve (hit and miss), get, address search and the Texas candidate rule
     (FactLot's own rule on the rows `equity_subject` and `equity_pool` return) through the registry Worker's
     code (`deploy/registry/src/tools.ts` and `record.ts`) and the real bridge; each answer compared with FactLot's
     fake bridge over the captured JSON (`spec/registry/record/api_capture.json`); typed input errors and a wrong
     token. `registry_tx_equity_candidates` itself is Texas-only, so it is shown refusing state 99, and its rule
     is run directly (`recordTxEquity`).
   - the ten stakeholder jobs (`scripts/e2e/stakeholders/run.ts`) with `FACTLOT_STAKEHOLDER_EXCHANGE=real`: the
     harness points the tools at the real exchange instead of the fake. Each job line says whether it reached
     the exchange.
5. Prints one line per test and per job, then `test:contract PASSED` or `FAILED` (exit 1).

## When it fails

A mismatch is a defect on one side. The rule used so far: for anything the deployed record function already did,
the record is right and FactLot changes; for a new operation (the `fact_sheet` kind, tool-driven `respond`,
`acting_for`, the registry bridge) the simpler, safer shape wins and the other side changes, never loosening the
rule that every fact carries its proof. Fix it with a unit test on the side that changed, and keep the fakes
faithful: a fake that accepts what the real function refuses is itself a defect.
