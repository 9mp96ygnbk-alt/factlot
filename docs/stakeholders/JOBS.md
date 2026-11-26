# Stakeholder jobs

One scripted, unattended agent job for each stakeholder, run with no human against the in-process FactLot
MCP server (`createServer` from `packages/mcp`, over an in-memory transport). Each job is a fixed
sequence of tool calls a competent agent would make for that person, on invented fixtures (fictional
organisations, state code 99 for the documents, the registry's own synthetic fixture county for public
records). No network, no key, no account.

A job **passes** only if it finishes and every figure in its final result carries a citation:

- arithmetic: a formula id and its steps (an audit finding carries its stable code and steps);
- a document fact: the quote and page, and the quote must be on that page of the document the job read;
- a public-record fact: the source, the load (the date the record was read) and the capture hash, or the
  rules pack's citation.

A job that cannot finish with today's tools **fails** and names the missing capability. Honest FAILs are
listed in `scripts/e2e/stakeholders/known-gaps.json`; the runner exits non-zero for a FAIL that is not
listed there, or for an unexpected error.

Run: `node --experimental-strip-types --conditions=factlot-source --import ./scripts/test/workers-stub.mjs scripts/e2e/stakeholders/run.ts [--out summary.json] [--only <id>]`.
It also runs inside `npm test` (`scripts/e2e/stakeholders/run.test.ts`) and nightly
(`.github/workflows/stakeholder-jobs-nightly.yml`, summary kept as an artifact).

| #   | Stakeholder       | Job                                                                                          | Tools used                                                                                                                                                                                        | Result today                    | What is missing                                                                                                                                                                                                                                                                                     |
| --- | ----------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Tenant            | Audit the year-end expense statement against the lease; send the differences to the landlord | `doc_verify_facts`, `audit_expense_statement`, `fact_package_create`, `fact_package_send` (test mode), `fact_package_status`                                                                      | PASS, 5 cited figures           | Unattended, the cap, gross-up, deadline and cost-shifting checks do not run: `lease.audit_right` and the statement lines' controllable and variable flags are held by `doc_verify_facts` for a person's confirmation. A send needs a named person's approval (the job supplies a fixture approver). |
| 2   | Landlord or owner | Certify a rent roll against leases; prepare estoppels; answer a tenant's package             | `doc_verify_facts`, `rent_roll_certify`, `estoppel_prepare`, `fact_package_create`, `fact_package_send`                                                                                           | FAIL (3 cited figures finished) | A tool for the receiving party to answer a fact package. `fact_package_send` and `fact_package_status` send and read; an answer is given on the package's web page by a person.                                                                                                                     |
| 3   | Property manager  | Reconcile recoveries for a building; issue a statement with its arithmetic                   | `calc_cam_reconciliation_batch`, `report_create`                                                                                                                                                  | PASS, 8 cited figures           | `report_create` is not on the in-process MCP server (hosted only); the job reaches it through the Worker's report code.                                                                                                                                                                             |
| 4   | Lender            | Rely on a certified rent roll and estoppels; size a loan with cited steps                    | `fact_package_verify`, `fact_package_status`, `calc_debt_sizing` (the owner's side is setup)                                                                                                      | PASS, 4 cited figures           | The tenant's estoppel answers: they come back only on the package's web page, so no estoppel can be relied on unattended. The lender's own loan inputs carry no FactLot citation.                                                                                                                   |
| 5   | Buyer or investor | Due-diligence fact package: public record, certified roll, estoppel status, DCF and cap rate | `registry_coverage`, `registry_resolve_parcel`, `registry_get`, `rent_roll_certify`, `fact_package_create`, `fact_package_verify`, `fact_package_status`, `calc_dcf_pro_forma`, `calc_direct_cap` | PASS, 7 cited figures           | Same estoppel limit as the lender. The registry's fixture parcel and the fixture roll are tied together by the job's configuration.                                                                                                                                                                 |
| 6   | Broker            | Property fact sheet with a source for every figure; track who has relied on it               | `registry_search_address`, `registry_get`, `fact_package_create`, `fact_package_send`                                                                                                             | FAIL (6 cited figures finished) | A way to send a one-way fact sheet and track reliance on it. `relying_parties` exist only for estoppel and rent roll packages, and a `fact_confirmation` item needs the counterparty's own figure.                                                                                                  |
| 7   | Tax consultant    | Protest portfolio: deadlines, candidates, arithmetic, batch packets (dry run)                | `rules_tx_property_tax_protest_deadline_batch`, `registry_tx_equity_candidates_batch`, `calculate_batch`, `report_create` (batch with `dry_run`)                                                  | PASS, 12 cited figures          | The review of each candidate list is a person's step (FactLot selects none); the job keeps every candidate as returned. The batch packet path is hosted only.                                                                                                                                       |
| 8   | Appraiser         | Subject's cited history and candidate list as inputs; no value opinion anywhere              | `registry_get`, `registry_tx_equity_candidates`                                                                                                                                                   | PASS, 11 cited figures          | Nothing for this job. The check scans every answer for an opinion-of-value field and the trace for value-computing tools.                                                                                                                                                                           |
| 9   | Attorney or title | Verify a claim against a document with quote and page; read a parcel's deed history          | `doc_verify_claim`, `registry_recorded_facts`                                                                                                                                                     | PASS, 4 cited figures           | A claim in words is checked for its numbers and dates only, not its meaning (the tool says so).                                                                                                                                                                                                     |
| 10  | Any agent         | Discover coverage, rights and cost, then start a job                                         | `registry_coverage`, resources `factlot://coverage`, `factlot://sources`, `factlot://plans`, then job 7                                                                                           | PASS, 13 cited figures          | The fixture sources are not in the reviewed sources list, so their rights come from the facts' own fields (ai_use unknown). On the hosted API the batch registry tools need a Pro or Team key.                                                                                                      |

## Findings (what the jobs found missing or awkward)

1. **No answer tool for a received package** (job 2). Known gap.
2. **No one-way fact sheet with reliance** (job 6). Known gap.
3. **Structured lease terms need a person unattended.** `doc_verify_facts` holds `lease.cam_cap` (method),
   `lease.audit_right` (starts_from), statement line flags and similar parts for confirmation, and says an
   agent must not confirm its own extraction. The tenant job therefore runs without the cap, gross-up and
   deadline checks and lists them as not run.
4. **Estoppel answers only on the web page** (jobs 4 and 5).
5. **`report_create` is hosted only.** The in-process server does not list it; jobs 3 and 7 call the Worker's
   report code through an in-memory copy of its storage (`worker_env.ts`).
6. **Audit findings carry steps but no versioned formula id** (job 1 cites the finding code).
7. **Registry facts carry `retrieved_at` and a capture hash, not a separate load id** (the job reads
   `retrieved_at` as the load).
8. **Tools that return a value from the caller's own rate.** `calc_direct_cap` with a cap rate returns
   `stabilized_value` and `as_is_value`, and `calc_dcf_pro_forma` returns `value`. The buyer job reports none
   of them; the appraiser job treats these tools as forbidden. Worth a look against the rule that nothing
   gives an opinion of value.
9. **The exchange is a fake.** `fact_package_send` goes to an in-process stand-in that stores the package and
   answers status; every send is test mode. The real exchange, reliances and signed packages are not exercised.
