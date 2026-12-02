# Refresh runbook, protest season 2027

How to refresh one Texas county when its appraisal district publishes 2027 values, how to rehearse it on
three counties with their 2026 files, and how to bring the offer and coverage pages up to date from the
record on the same day.

Legend. **[LIVE]** needs a live system (a network fetch, the GitHub runner, Cloudflare, the hosted API, the
deploy). **[PERSON]** needs a named person to look and decide. A step with neither tag runs on a local
machine against local files. An agent session without live access stops at the first **[LIVE]** step and
hands over; it never works around that.

FactLot is software. It computes dates from the text of the statutes, lists appraisal roll records with
their sources, and does arithmetic on the comparables and adjustments the user chooses. This runbook changes
what the record holds and says; it gives no opinion of value and states no legal conclusion.

## 0. Rules that never bend

- **Frozen scope.** Only counties already loaded (the configs in `registry/sources/tx/` with `verified: true`
  and a county in `docs/registry/coverage-counties.json`). No new county, no new source, no new field during
  the refresh. A new county is a separate change with its own source review.
- **Official sources only.** The district's own page or the state's open-data portal that the config's
  `landing_pages` and `allowed_hosts` already name. No mirrors, no resellers, no third-party copies.
- **Never work around a block.** If a fee, a login, a captcha, a robots.txt bar, a rate limit, a terms change
  or any block appears, stop that county. Do not retry from another network, change the user agent, slow-roll
  past the limit, or ask the district for a bypass. Write what happened in the county's source record and in
  the release log, and move on. A refusal recorded in the manifest is the correct result.
- **Rights are never widened.** Serve a source to people or AI only when its own decision field says
  `allowed`; redistribute only when `use_redistribute` says `allowed`. A terms change can only narrow what
  is served until a person re-reviews it.
- **Privacy.** No natural person's name or address in a fixture, a log, a page or a report. Raw rolls stay in
  maintainers-only drafts (data policy, "Raw archives stay private").
- **No hand edits of generated files.** Pages, counts, schemas and the pack come from their generators.

## 1. Refresh one county

Pick the county by watching its publisher page (the config's `landing_pages`). Do not poll faster than the
collector's `min_interval`. Work in a scratch directory, never in the repository, for downloaded files.

Placeholders: `<id>` the config's `source_id` (for example `tx-dallas-cad`), `<year>` 2027, `<db>` a scratch
registry file.

1. **[PERSON] Confirm the file is the one to load.** Read the publisher's page. Is it a preliminary or a
   certified 2027 roll, and which supplement? Write the label the publisher uses, its date and the URL in the
   county's source record (`docs/registry/sources/<id>.md` or `registry/sources/tx/PROTEST-SEASON.md`).
   Anything the publisher does not state is written "unconfirmed".
2. **[PERSON] Re-read the terms.** Open the config's `terms_url` and the page's robots.txt. If either changed
   since the config's `reviewed` date, or a fee, login or captcha now stands in front of the file: stop and
   write it down (section 0). Otherwise keep `license`, `ai_use` and `redistribution` as reviewed and update
   `reviewed` to today.
3. **Config for the new year.** A new tax year is its own source: the plain id keeps the year it was first
   loaded for; another year is `<id>-<year>` (`tx-dallas-cad-2027`; see "How tax years are kept apart" in
   `registry/sources/tx/PROTEST-SEASON.md`). Add the file URL(s) to a config for that source with the same
   `allowed_hosts`, the same rights fields and `verified: true` only after step 2. Check it parses:
   `python3 -c "import json,sys;json.load(open(sys.argv[1]))" registry/sources/tx/<config>.json`.
4. **[LIVE] Discover, then snapshot.** From the repository root:
   `PYTHONPATH=python/src python3 -m factlot.collector discover --config registry/sources/tx/<config>.json --out collected --source <id>`
   then `... snapshot ...` with the same arguments. The collector identifies itself, obeys robots.txt, waits
   its per-host interval, uses conditional requests, and refuses a partial file. A large file that a local
   connection cannot finish may run on the runner:
   `gh workflow run collect.yml -f only=<id>` (**[LIVE]**; archives are maintainers-only draft assets). Read
   `collected/<id>/manifest.jsonl`: the decision must be `archived` or `unchanged`. `refused`, `unreachable`
   or `error` means stop this county (section 0), except `error: incomplete read`, which may be run again once
   at the collector's own pace.
5. **Load into a scratch registry.** Use the county's adapter with the file's own as-of date and tax year.
   The exact command is in the county's source record (for example `docs/registry/sources/tx-travis-cad.md`,
   `tx-collin-cad.md`, `tx-bell-cad.md`); the general form is
   `PYTHONPATH=python/src python3 -m factlot.registry.adapters.tx_<county> <file> <db> --as-of <file date> --tax-year <year> --retrieved-at <manifest time>`.
   Load the 2027 roll **in addition to** the 2026 roll: a file for the next tax year does not retire this
   year's facts, and a certified 2027 roll replaces the 2027 preliminary.
6. **Maintain.** `PYTHONPATH=python/src python3 -m factlot.registry.maintain <db> --all`.

### Review checks (a person looks at the numbers before anything ships)

1. **Counts.** Parcels loaded for the in-scope categories against the 2026 count for the county
   (`docs/registry/coverage-data.json`; each figure quotes its record). Write both. A change of more than a
   few percent is explained in the source record before release, or the release stops.
2. **Re-read audit.** `PYTHONPATH=python/src python3 -m factlot.registry.audit <db> --collected collected --reread --format markdown --out <report>`
   The adapter must yield exactly the parcels the registry holds.
3. **Privacy scan.** `PYTHONPATH=python/src python3 -m factlot.registry.privacy_scan <db>` exits 0. Any
   finding blocks the release (`maintain --purge-persons` removes what the current rule reads as persons;
   run it and scan again).
4. **Values.** Spot check, **[PERSON]**, at least 20 parcels per county against the district's own public
   search page (read only, one request every few seconds, within robots.txt): the roll value, the value basis,
   the year. A Dallas `TOT_VAL` of 0 is not a value and is not written as one.
5. **Rights.** The decision fields in the config match `docs/registry/rights.md` after regeneration (step 7
   below), and no source served to people or AI says anything other than `allowed`.
6. **History.** The 2026 facts are still present for the county and the 2027 facts carry the new file's
   capture hash (`fl:document:sha256-...`) and row.

## 2. Release the county

1. **Pack.** `node --experimental-strip-types --conditions=factlot-source scripts/registry/pack.ts --out <pack dir> <db>...`
   (it runs the privacy scan on every file and refuses a file with findings). With several files use
   `--jobs <n>`; the files must hold disjoint regions.
2. **Pack parity.** `node --experimental-strip-types --conditions=factlot-source scripts/registry/check_pack.ts --pack <pack dir> --scratch <dir> --backend r2-memory <db>...`
   Zero mismatches. Withheld counties (Tarrant) stay withheld.
3. **[LIVE] Upload and verify.** `npm run sync:registry -- <pack dir> --id <pack id> --no-switch`
   (R2 credentials from the environment only; never printed). Then `--status`.
4. **[LIVE][PERSON] Switch.** A person approves, then `npm run sync:registry -- --switch <pack id>`. Check
   the Worker's `/health` names the new pack. Rollback is `npm run sync:registry -- --rollback`.
5. **[LIVE] Hosted spot check.** `registry_coverage` lists the county with 2027; one `registry_get` and one
   `registry_tx_equity_candidates` on a parcel give cited facts. (`npm run test:hosted` runs the hosted suite
   with a key from the environment.)

## 3. The same day: offer and coverage pages from the record

Nothing here is typed in by hand. Each generator reads the built registry file or the pack.

1. `node --experimental-strip-types --conditions=factlot-source scripts/site/gen-hosted.ts <pack dir>`
   writes `site/_data/hosted.json` and rewrites every marked span and the `llms.txt` line.
2. `node --experimental-strip-types scripts/site/gen-texas-counties.ts <tx.db>` then `gen-hosted.ts` again
   (its own header says why: the Texas order comes from the counties file).
3. `node --experimental-strip-types --conditions=factlot-source scripts/site/gen-texas-examples.ts <tx.db>`
   (worked examples from the real tools; owner strings never enter the file).
4. `python3 scripts/registry/gen_coverage_docs.py` rewrites `docs/registry/coverage.md` and `rights.md`;
   update `docs/registry/coverage-data.json` first with each new count and the quote it was read from (the
   script fails if a quote is missing or a number is not in it).
5. Checks: `node ... gen-hosted.ts --check`, `python3 scripts/registry/gen_coverage_docs.py --check`,
   `npm run schemas:check`, `npm run -s format:check`, `npm test`, `npm run build && npm run test:built`,
   `npm run build:site -- "$TMPDIR/site"`.
6. The protest page's season dates are computed at build from the deadline rule and say they are computed
   from statute text and a draft pending review; a test pins that wording. Do not remove it on refresh.
7. **[PERSON]** Read the diff of the generated pages (counts, county names, as-of dates, the rights lines).
   **[LIVE]** Deploy (`npm run deploy:cloudflare`) only after a person approves the diff.

## 4. Order of the real refresh

Largest first, because the largest rolls take longest to download, load and pack, and are the most used.
Sizes below are the commercial-scope parcels in the 2026 files
(`registry/sources/tx/PROTEST-SEASON.md`; others read from their source records):

1. Harris (87,717), 2. Dallas (59,645), 3. Travis (30,551), 4. Collin (18,035), then the rest of the loaded
   counties by the parcel count in `docs/registry/coverage-data.json`, descending. Denton and Williamson already
   hold 2027 preliminary values: refresh them when their certified roll replaces the preliminary. Tarrant is not
   served while the publisher's AI-use terms are unclear; it is not refreshed for serving.

One county at a time through sections 1 and 2; sections 3 once per release batch, the same day as the
switch. If a county is blocked, the batch goes without it and the county's page keeps saying what the record
holds (2026).

## 5. Rehearsal on three counties with their 2026 files

Purpose: learn how long each stage takes and where it stops, before real 2027 files exist. No new fetch is
needed if the 2026 archives are already under `collected/`; a rehearsal never re-downloads from a publisher
that is not needed (and if an archive is missing, the fetch is a normal **[LIVE]** step with section 0 in
force).

Counties: Harris, Dallas and Travis (largest first; three different layouts: Harris `Real_acct_owner.zip` plus
`Real_building_land.zip`, Dallas `DCAD2026_CURRENT.ZIP`, Travis the certified supplement 0 export).

1. Scratch directory and scratch registry `<db>` outside the repository. The rehearsal never touches the
   hosted pointer: use `sync:registry ... --dry-run` or `--no-switch` with a staging pack id, **[LIVE]** only
   for the upload, and never `--switch`.
2. For each county, in the order above, run steps 5 and 6 of section 1 with the 2026 file and its own as-of
   date. Write a time for each stage with `date +%s` before and after (or `/usr/bin/time -v`): load,
   maintain, audit `--reread`, privacy scan.
3. Pack the three: `pack.ts --jobs 2 --out <dir> harris.db dallas.db travis.db` (names or `name=path`),
   timed; then `check_pack.ts --backend r2-memory`, timed.
4. Regenerate the pages into a scratch copy of the repository (section 3, steps 1 to 5), timed, and confirm
   `git diff` shows no change to the committed pages other than what the scratch registry explains. A diff
   that is not explained is a finding.
5. Record in `docs/ops/` (a dated file, for example `REHEARSAL-2027-<date>.md`) one table: county, parcels,
   stage, seconds, result, and anything that needed a person. The sum of the three counties' stage times is
   the planning figure for the real refresh of the same three; add the time for the **[PERSON]** steps as
   the people involved estimate them.
6. Stop conditions to try on purpose with a local test server, not a publisher: a robots bar, a 429, a file
   cut short. The collector's tests do this (`npm run -s test:python`); the rehearsal confirms the manifest
   says `refused`, `unreachable` or `error` and that the county is skipped, not forced.

## 6. When it goes wrong

- Pack parity fails: do not switch. Rebuild from the registry files; if it fails again, ship without the county.
- A county is bad after the switch: `npm run sync:registry -- --rollback` (**[LIVE][PERSON]**), then fix.
- A publisher changes its terms or adds a block: that county stops; record it; no workaround.
