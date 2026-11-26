# Stakeholder jobs

One scripted, unattended agent job for each stakeholder, run with no human against the in-process FactLot
MCP server (`createServer` from `packages/mcp`, over an in-memory transport). Each job is a fixed
sequence of tool calls a competent agent would make for that person, on invented fixtures (fictional
organisations, state code 99 for the documents, the registry's own synthetic fixture county for public
records). No network, no key, no account.

A job **passes** only if it finishes and every figure in its final result carries a citation:

- arithmetic: a formula id and its steps (an audit finding carries `formula` {id, version} and its steps);
- a document fact: the quote and page, and the quote must be on that page of the document the job read;
- a public-record fact: the source, the load (the date the record was read) and the capture hash, or the
  rules pack's citation.

A job that cannot finish with today's tools **fails** and names the missing capability. Honest FAILs are
listed in `scripts/e2e/stakeholders/known-gaps.json`; the runner exits non-zero for a FAIL that is not
listed there, or for an unexpected error. Since `fact_package_respond` and the `fact_sheet` kind, all ten jobs
pass and `gaps` is empty; the limits that still need the record side or a web page are listed in that file under
`remaining_limits`.

Run: `node --experimental-strip-types --conditions=factlot-source --import ./scripts/test/workers-stub.mjs scripts/e2e/stakeholders/run.ts [--out summary.json] [--only <id>]`.
It also runs inside `npm test` (`scripts/e2e/stakeholders/run.test.ts`) and nightly
(`.github/workflows/stakeholder-jobs-nightly.yml`, summary kept as an artifact).

| #   | Stakeholder       | Job                                                                                          | Tools used                                                                                                                                                                                        | Result today           | What is missing                                                                                                                                                                                                                                                                                     |
| --- | ----------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Tenant            | Audit the year-end expense statement against the lease; send the differences to the landlord | `doc_verify_facts`, `audit_expense_statement`, `fact_package_create`, `fact_package_send` (test mode), `fact_package_status`                                                                      | PASS, 5 cited figures  | Unattended, the cap, gross-up, deadline and cost-shifting checks do not run: `lease.audit_right` and the statement lines' controllable and variable flags are held by `doc_verify_facts` for a person's confirmation. A send needs a named person's approval (the job supplies a fixture approver). |
| 2   | Landlord or owner | Certify a rent roll against leases; prepare estoppels; answer a tenant's package             | `doc_verify_facts`, `rent_roll_certify`, `estoppel_prepare`, `audit_expense_statement`, `fact_package_create`, `fact_package_send`, `fact_package_respond`, `fact_package_status`                 | PASS, 5 cited figures  | The answering decisions are fixture decisions and the approver is a fixture name; a real answer needs a person's review. An estoppel is answered and signed by the tenant's signer on the package's web page, so `fact_package_respond` refuses it on purpose.                                      |
| 3   | Property manager  | Reconcile recoveries for a building; issue a statement with its arithmetic                   | `calc_cam_reconciliation_batch`, `report_create`                                                                                                                                                  | PASS, 8 cited figures  | `report_create` is not on the in-process MCP server (hosted only); the job reaches it through the Worker's report code.                                                                                                                                                                             |
| 4   | Lender            | Rely on a certified rent roll and estoppels; size a loan with cited steps                    | `fact_package_verify`, `fact_package_status`, `calc_debt_sizing` (the owner's side is setup)                                                                                                      | PASS, 4 cited figures  | The tenant's estoppel answers: they come back only on the package's web page, so no estoppel can be relied on unattended. The lender's own loan inputs carry no FactLot citation.                                                                                                                   |
| 5   | Buyer or investor | Due-diligence fact package: public record, certified roll, estoppel status, DCF and cap rate | `registry_coverage`, `registry_resolve_parcel`, `registry_get`, `rent_roll_certify`, `fact_package_create`, `fact_package_verify`, `fact_package_status`, `calc_dcf_pro_forma`, `calc_direct_cap` | PASS, 7 cited figures  | Same estoppel limit as the lender. The registry's fixture parcel and the fixture roll are tied together by the job's configuration.                                                                                                                                                                 |
| 6   | Broker            | Property fact sheet with a source for every figure; track who has relied on it               | `registry_search_address`, `registry_get`, `fact_package_create`, `fact_package_send` (kind `fact_sheet`), `fact_package_status`                                                                  | PASS, 6 cited figures  | No tool records reliance: each relying party does it on its own link, so the job performs the page's request against the in-process fake. The sheet rests on public-record facts, which carry no quote and page; see finding 2.                                                                     |
| 7   | Tax consultant    | Protest portfolio: deadlines, candidates, arithmetic, batch packets (dry run)                | `rules_tx_property_tax_protest_deadline_batch`, `registry_tx_equity_candidates_batch`, `calculate_batch`, `report_create` (batch with `dry_run`)                                                  | PASS, 12 cited figures | The review of each candidate list is a person's step (FactLot selects none); the job keeps every candidate as returned. The batch packet path is hosted only.                                                                                                                                       |
| 8   | Appraiser         | Subject's cited history and candidate list as inputs; no value opinion anywhere              | `registry_get`, `registry_tx_equity_candidates`                                                                                                                                                   | PASS, 11 cited figures | Nothing for this job. The check scans every answer for an opinion-of-value field and the trace for value-computing tools.                                                                                                                                                                           |
| 9   | Attorney or title | Verify a claim against a document with quote and page; read a parcel's deed history          | `doc_verify_claim`, `registry_recorded_facts`                                                                                                                                                     | PASS, 4 cited figures  | A claim in words is checked for its numbers and dates only, not its meaning (the tool says so).                                                                                                                                                                                                     |
| 10  | Any agent         | Discover coverage, rights and cost, then start a job                                         | `registry_coverage`, resources `factlot://coverage`, `factlot://sources`, `factlot://plans`, then job 7                                                                                           | PASS, 13 cited figures | The fixture sources are not in the reviewed sources list, so their rights come from the facts' own fields (ai_use unknown). On the hosted API the batch registry tools need a Pro or Team key.                                                                                                      |

## Findings (what the jobs found missing or awkward, and where each stands)

1. **No answer tool for a received package** (job 2). **Closed**: `fact_package_respond` (the receiving party
   answers item by item with the link it was sent; every state_ours item needs an explicit decision; a dispute
   needs its own figure and a note; the one-time email code step is `email`, then `code`; test mode unless
   the key may send real packages; an estoppel, a rent roll and a fact sheet are refused with where to go).
2. **No one-way fact sheet with reliance** (job 6). **Closed on the FactLot side**: `fact_package_send` kind
   `fact_sheet`, relying parties as for estoppel and rent roll, and `fact_package_status` shows per item who
   has relied (`relied_by`). **Closed on the record side** (contract test, 2026-11-26): the record's exchange
   function takes the kind, and on a fact sheet only it takes a public-record fact's row or line in the captured
   file (source `section` "row N" or "line N", method `public_record`) with the capture's SHA-256 as that fact's
   proof, in place of a quote and page. Every other fact still needs its quote and page.
3. **Structured lease terms need a person unattended.** `doc_verify_facts` holds `lease.cam_cap` (method),
   `lease.audit_right` (starts_from), statement line flags and similar parts for confirmation, and says an
   agent must not confirm its own extraction. The tenant job therefore runs without the cap, gross-up and
   deadline checks and lists them as not run. Open (needs a person).
4. **Estoppel answers only on the web page** (jobs 2, 4 and 5). Open by design: the tenant's signer signs on
   the page; `fact_package_respond` does not sign for anyone. A relying party also has no tool to read a
   package or record reliance (job 6 performs the page's request; jobs 4 and 5 read the estoppel on the
   relying party's own link, as its page does).
5. **`report_create` is hosted only.** The in-process server does not list it; jobs 3 and 7 call the Worker's
   report code through an in-memory copy of its storage (`worker_env.ts`). Open.
6. **Audit findings carried steps but no formula id.** **Closed**: each finding has `formula`
   `{ id: "audit.expense.<code in lower case>", version: 1 }`, the calculators' scheme, in TypeScript and Python;
   no number changed. Job 1 cites it.
7. **Registry facts carry `retrieved_at` and a capture hash, not a separate load id** (the job reads
   `retrieved_at` as the load). Open (record side).
8. **Tools that return a value from the caller's own rate.** `calc_direct_cap` with a cap rate returns
   `stabilized_value` and `as_is_value`, and `calc_dcf_pro_forma` returns `value`. **Closed**: the arithmetic is
   unchanged and each result now carries, in its warnings, the notice "Arithmetic on the rates and inputs you
   supplied. It is not an appraisal or an opinion of value, and FactLot did not choose the rate."
   (`VALUE_ARITHMETIC_NOTICE`, pinned by `value_notice.test.ts` and `test_value_notice.py`). The buyer job reports
   none of the values; the appraiser job treats these tools as forbidden.
9. **The exchange is a fake in `npm test`.** The jobs use `fake_exchange.ts`, an in-process stand-in for send,
   get, status, respond, request_code, verify_code and rely; every package is a test package. The contract test
   (`npm run test:contract`, `scripts/e2e/contract/README.md`) runs the same ten jobs against the record's real
   exchange function served locally (`FACTLOT_STAKEHOLDER_EXCHANGE=real`), and the fake follows what that run
   showed: status is the sender's link only, a rent roll and a fact sheet are confirmed at sending, nothing is
   recorded at sending, and every fact an item rests on carries its proof. Real (not test) reliances and signed
   packages are exercised by the contract test's own cases, not by the jobs.
