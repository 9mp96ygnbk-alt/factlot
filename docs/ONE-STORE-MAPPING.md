# One store: the registry tools answered from the record

State on 2026-11-26 (UTC): built and tested on this machine against a scratch rebuild of the record. **Not deployed.
No county is configured, so the hosted registry still answers every call from the pack.**

## How a call is routed

The registry Worker (`deploy/registry`) answers every tool through `runRegistryTool(pack, tool, input, record)`.
`record` comes from configuration (`deploy/registry/src/record.ts`):

| Var                   | Meaning                                                                                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RECORD_COUNTIES`     | 5-digit county FIPS codes answered from the record. Unset: none (today's behaviour). A county the hosted service withholds (Tarrant, 48439) is never record-served, whatever this says |
| `RECORD_BRIDGE_URL`   | The record's edge function `registry` (`supabase/functions/registry` in the record repository)                                                                                         |
| `RECORD_BRIDGE_TOKEN` | Application token (`cre_...`) checked by `ops.authenticate`. A secret                                                                                                                  |

A call is record-served when the county it names is configured: by the URN's region (`registry_get`,
`registry_recorded_facts`, `registry_tx_equity_candidates` by `urn`), by `state_fips` + `county_fips`
(`registry_resolve_parcel`, the candidate tool by APN), or by the `county_fips` place parameter
(`registry_search_address`). Every other call is answered from the pack exactly as before (tested: every answered
call of `spec/registry/calls.json` gives the same JSON with and without a record source). Tool names, inputs and
answer shapes do not change. A miss's coverage message counts the record-served counties among those loaded.

Rights: the record serves only sources whose `use_serve_ai` is `allowed` (`api.served`, cleared loads only). The
Worker checks again and only narrows: a fact, value or candidate whose source is not in the answer's cleared rights is
dropped; a parcel whose own source is not cleared is not found; a source whose publisher terms prohibit AI use is
dropped. Each fact and each candidate source carries `rights` as the pack's answers do:

| `rights` field           | From `api.rights_of`                                                                                                                                                                          |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai_use`                 | `publisher_terms.ai_use` (`permitted` or `unknown`; `prohibited` withholds the source)                                                                                                        |
| `redistribution`         | `publisher_terms.redistribution` where the record's `redistribution` decision is `allowed`; `prohibited` where it is `withheld`; otherwise `unknown` (or `prohibited` where the terms say so) |
| `license`, `attribution` | `license`, `attribution` (left out when null, as the pack does)                                                                                                                               |

Bridge errors: an input the bridge refuses (400, typed, `field` named, `metered: false`) becomes the tool's
`InputError` with `issues[0].path` = that field (never metered). A refused token, an outage or a 5xx becomes
`RegistryUnavailable` without detail for a record-served county. A pack county still answers while the bridge is down:
`registry_coverage` lists the pack's counties and names the record-served ones in `temporarily_unavailable`, and a
pack-county lookup or address search that finds nothing answers with the pack's coverage miss (the record-served
counties left out) instead of failing. The bridge's field names are translated to the FactLot tool's own (`q` is
`query`, or `address` when that is what the caller sent).

## Per tool: answer field, where it comes from, gaps

### registry_resolve_parcel

| Field             | From                                                                                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `urn`             | Computed by FactLot from the input (`parcelId`, parcel rule 2), returned when `api.registry_resolve_parcel(state, county, apn)` finds a served parcel whose own number gives the same URN |
| `coverage` (miss) | `hostedParcelMiss` over the merged coverage (below)                                                                                                                                       |

Gaps: the record keys numbers with `ops.parcel_key` (its port of rule 2). A county the pack built with rule 1 would
get different URNs once it is record-served; the replay harness shows this as `$.result.urn` differences.

### registry_get (and /get-many, which registry_lookup_batch uses)

The bridge's `get` resolves the URN's county and number and calls `api.registry_get(record_id, true)`.

| Field                         | From                                                                                                                                                                                                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `urn`                         | The URN asked for (checked against the parcel card's own number)                                                                                                                                                                                                                                                          |
| `kind`, `short`               | `"parcel"`; `short` from `@factlot/id`                                                                                                                                                                                                                                                                                    |
| `label`                       | Card `address`, `city`, `state`, `zip`: `"1 ALPHA PLAZA, EXAMPLE CITY TX 77001"`                                                                                                                                                                                                                                          |
| `status`                      | `"current"` (`"not_yet_recorded"` for an `as_of` before every fact)                                                                                                                                                                                                                                                       |
| `facts[]`                     | `facts[]` (`current: true`) and the newest tax year of `value_history[]`, one per predicate. Field map below                                                                                                                                                                                                              |
| `facts[].id`                  | `record:<load>:<row>:<field>`                                                                                                                                                                                                                                                                                             |
| `facts[].provenance`          | `method: "public_record"`; `sources[0]`: `document_id` `fl:document:sha256-<capture_sha256>` (or `record:load:<id>` when the record has no capture of the same source), `title` source name + load, `uri` `capture_url`, `section` `row <n>`, `sha256`, `retrieved_at`                                                    |
| `facts[].rights`              | The fact's own source in `rights` (table above)                                                                                                                                                                                                                                                                           |
| `history` (`include_history`) | Every fact of `facts[]` and every value, newest first per predicate                                                                                                                                                                                                                                                       |
| `value_history[]`             | `value_history[]` grouped by load and tax year: `market_value`, `appraised_value` = `total` of `value_type` market / appraised; `as_of` the load's; `citations` per value; labels by `labelValueHistory` with `file.source_id` = source slug, `filename` = last segment of `capture_url`, `read_on` = `retrieved_at` date |
| `crosswalk[]`                 | `{system: "record", external_id: <Record ID>}` first, then `keys[]` (`system`, `key`)                                                                                                                                                                                                                                     |
| `warnings[]`                  | `areaWarnings`, `improvementWarnings` on the mapped facts                                                                                                                                                                                                                                                                 |

Field map (record vocabulary → predicate): `parcel_apn` → `parcel.apn`; `state_property_category` →
`parcel.state_property_category`; `land_use_local` → `parcel.local_use_code`; `building_area_sf` →
`parcel.improvement_area_sf`; `land_area_sf` → `parcel.land_area_sf`; `year_built` → `parcel.year_built`;
`neighborhood` → `parcel.neighborhood_code`; `building_class` → `parcel.building_class`; `stories` →
`parcel.num_floors`; `units` → `parcel.units_total`; `zoning` → `parcel.zoning_district`; `site_address` (+
`site_city`, `site_zip` of the same load) → `parcel.situs_address`; annual values → `parcel.tax_year`,
`parcel.market_value`, `parcel.appraised_value`.

Gaps: `building` is null and `relationships` empty (the record has no building roll-up and no ownership links to
entity URNs). Not served (no FactLot predicate chosen yet): `improvement_condition`, `improvement_type`,
`land_front_feet`, `land_lots`, `property_type` (the national type), `segment_type`, `loc_*`, `latitude`,
`longitude`, `source_updated_on`, `deed_*`. `as_of` is answered by keeping facts and values dated on or before it;
the pack's dated view also follows each source's coverage snapshots (a parcel dropped from a later file), which the
record does not expose. Fact order within a predicate and fact IDs differ from the pack's.

### registry_tx_equity_candidates (and _batch)

FactLot's own default rule (`TX_EQUITY_RULE`) and notice (`TX_EQUITY_NOTICE`) on the record's rows. The record's
stand-in (`api.registry_candidates`) is never called. Steps: `api.registry_get` (subject value history),
`api.registry_equity_subject` (every roll year's rule facts), `equityYearUsed` (FactLot picks the year),
`equityRule` (FactLot computes the area band), `api.registry_equity_pool(record_id, year, area_min, area_max)`
(added for this; tests T13 in the record's `tests/adapter_equity.sql`), then `selectEquityCandidates`,
`equityFunnel`, `equityReturned`, `assembleTxEquity`.

| Field                                                  | From                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `subject`, `candidates[]`                              | `equityShape` of a year's `facts` and `values`: `apn` card; `value` appraised total, else market; `improvement_area_sf` `building_area_sf`; `state_property_category`; `local_use_code` `land_use_local`; `neighborhood_code` `neighborhood`; `building_class`; `year_built`; `land_area_sf`; `situs_address` as `label`; `tax_year` the year; `citation` the value's proof (`fact_id`, `document_id`, `locator` `row <n>`, `as_of`) |
| `subject.value_history`                                | As registry_get                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `selection.steps[0].left`                              | `base_count` of the pool (the record counts the whole base; rows come back only inside the area band)                                                                                                                                                                                                                                                                                                                                |
| `selection.steps[1..]`, `tiers`, `matched`, `returned` | FactLot's functions on the rows                                                                                                                                                                                                                                                                                                                                                                                                      |
| `selection.roll_sources`                               | `<source slug>-<year>` of the subject's sources for the year, as the pack names per-year sources                                                                                                                                                                                                                                                                                                                                     |
| `selection.building_class_sources`                     | `[]` (the record has no separate building files)                                                                                                                                                                                                                                                                                                                                                                                     |
| `sources[]`, `compared_files[]`                        | One entry per cited capture: `source_id` slug, `title` source name and file name, `uri`, `retrieved_at`, `as_of`, `rights`                                                                                                                                                                                                                                                                                                           |
| `calc_args`, `notice`, `warnings`                      | `assembleTxEquity` (unchanged)                                                                                                                                                                                                                                                                                                                                                                                                       |

Gaps: **the record's loaders do not yet map the roll's state property category code.** The vocabulary field
`state_property_category` is added by the record's adapter part 2, but until a loader fills it, a real record-served
subject has no category and FactLot's rule lists no candidates (its warning names `parcel.state_property_category`).
A pool larger than 20,000 rows inside the area band is refused as `RegistryUnavailable` rather than answered in
part. A year's facts are the newest cleared facts of loads with that `tax_year`; the pack reads the roll source and
its building-file companion of that year.

### registry_search_address

Record-served only when `county_fips` names a configured county (5 digits, or 3 with `state`). The street line (the
query before its first comma, upper-cased) goes to `api.registry_search_address(state, county, q, limit)`.

| Field                                                 | From                                                            |
| ----------------------------------------------------- | --------------------------------------------------------------- |
| `results[].urn`                                       | `parcelId` of the card's `apn`                                  |
| `results[].label`                                     | Card address, city, state, ZIP                                  |
| `account`, `improvement_area_sf`, `land_only`, `unit` | `addressCard` over card `apn`, `building_area_sf`, `year_built` |
| `place_differs`, `note`                               | `addressFound` (unchanged)                                      |
| `coverage` (miss)                                     | `hostedAddressMiss` over the merged coverage                    |

Gaps: the record matches the text as typed (`ilike`), not FactLot's address keys (abbreviations, ordinals, house-number
ranges); `property_category` and `use_code` are null (the card has neither); no street hint on a miss; a query with
no `county_fips` (a city, ZIP code or state only) is answered from the pack and does not reach record-only counties.

### registry_coverage and factlot://coverage

Generated from `api.registry_coverage`, never written by hand. The Worker drops the configured counties from the
pack's coverage and merges in the record's (`recordCoveragePart`, `mergedCoverage`): `region`, `state_fips`,
`county_fips`, `state`, `parcels` and `sources[]` (`source_id` slug, `as_of` the newest standardized load) per
configured county the record lists; a configured county the record does not list is not stated. Totals are
recomputed. The record's answer is kept 10 minutes per isolate (it aggregates the whole store).
`scripts/site/gen-hosted.ts <pack> --record-coverage <answer.json> --record-counties <list>` writes
`site/_data/hosted.json` (and through it the MCP resource data) the same way.

Gaps: `buildings` is 0 and `fields` is null for record-served counties (the record states no field shares or roll
years yet); `site/_data/fields.json` is not generated for them.

### Pack only (gaps)

`registry_owned_by`, `registry_search_entities` and `registry_resolve_external` are answered from the pack for every
county: the record keys owners by a name key (`owner_key`), not by entity URN, and has no lookup by external key.
`registry_recorded_facts` gives an empty page for a record-served parcel (the record's `deed_*` fields are not mapped
to `transaction.*` facts).

## Replay

`scripts/registry/replay.ts --calls <calls.jsonl> --pack <dir> [--fake-capture <json>]` replays recorded calls
against the pack alone (A) and the pack with the record-served counties (B) and reports per call `agree`, `differ`
with the differing JSON paths (lists keyed by `region`, `urn`, `id` or `document_id`), or `differ, explained by newer
data`: both outcomes of the same kind, a different newest `as_of`, and every difference inside a dated part of the
answer. Tested on `spec/registry/record/replay_synthetic.jsonl`. The November 20 recordings (1,299 calls) were not
on this machine.

## Test data

`spec/registry/record/api_capture.json` is the record's api.* answers on its equity fixture, written by the record
repository's `tests/adapter_capture.sql` (state 99, county 005). `deploy/registry/src/record_fake.ts` serves it as an
invented Texas county, 48995, so the Texas-only tool can be tested.
