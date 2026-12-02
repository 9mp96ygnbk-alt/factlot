// The exchange contract: FactLot's real tools (fact_package_send, fact_package_respond, fact_package_status) against
// the record's real exchange function served locally (FACTLOT_EXCHANGE_URL), with no fake in between. A step that a
// person takes on the package's web page (the tenant's signature, a relying party's reliance, entering a code there)
// is the page's own request, posted to the same function. The mailer is the restricted contact-reader role.
// Started by run.ts, which sets the environment; run alone it skips.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";

import {
  relyOnFactSheet,
  runTool,
  runToolAsync,
  runWithExchangeCaller,
} from "@factlot/tools";
import type { ExchangeCaller } from "@factlot/tools";

import {
  HELD_CAPTURE_SHA256,
  UNHELD_CAPTURE_SHA256,
} from "../stakeholders/fixtures.ts";
import {
  mailCode,
  mailerFromEnv,
  northStarCounts,
  ownerJson,
  relianceLedger,
} from "./db.ts";
import { registryTool } from "./registry_env.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const ON = process.env.FACTLOT_CONTRACT === "1";
const URL_ = process.env.FACTLOT_EXCHANGE_URL ?? "";
const DB = process.env.CONTRACT_DB ?? "";
const mailer = mailerFromEnv();

async function tool(name: string, args: Json, caller?: ExchangeCaller) {
  const run = () => runToolAsync(name, args);
  const out = caller ? await runWithExchangeCaller(caller, run) : await run();
  return out as { ok: boolean; result?: Json; error?: Json };
}
async function ok(name: string, args: Json, caller?: ExchangeCaller) {
  const out = await tool(name, args, caller);
  assert.ok(
    out.ok,
    `${name}: ${JSON.stringify(out.error ?? out).slice(0, 1500)}`,
  );
  return out.result!;
}
/** What the package's web page posts to the exchange (a person's action no tool takes). */
async function page(body: Json): Promise<{ status: number; j: Json }> {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, j: (await r.json()) as Json };
}
async function pageOk(body: Json): Promise<Json> {
  const r = await page(body);
  assert.ok(
    r.status === 200 && r.j.ok === true,
    `${body.action}: ${r.status} ${JSON.stringify(r.j).slice(0, 800)}`,
  );
  return r.j.result as Json;
}
const parts = (link: string) => {
  const m = /#\/r\/([0-9a-f-]{36})\/([0-9a-zA-Z]+)$/.exec(link);
  assert.ok(m, `not a package link: ${link}`);
  return { id: m[1]!, token: m[2]! };
};

/** doc_verify_facts on one invented document: the verified facts, each with its quote and page. */
function docFacts(title: string, pages: string[], candidates: Json[]): Json[] {
  const v = runTool("doc_verify_facts", {
    document: { title, pages },
    as_of: "2026-11-20",
    candidates,
  });
  assert.ok(v.ok, JSON.stringify(v));
  const r = v.result as Json;
  assert.equal(
    r.verified.length,
    candidates.length,
    JSON.stringify(r).slice(0, 800),
  );
  return r.verified.map((x: Json) => x.fact);
}
function makePackage(facts: Json[], title: string): Json {
  const made = runTool("fact_package_create", {
    facts,
    title,
    created_at: "2026-11-26T12:00:00Z",
  });
  assert.ok(made.ok, JSON.stringify(made));
  return (made.result as Json).package;
}

let seq = 0;
const party = (org: string, person = `Test Person ${++seq}`) => ({
  organisation: org,
  person,
  email: `p${seq}@${org.toLowerCase().replace(/[^a-z]+/g, "")}.invalid`,
});
const LANDLORD = "Ridgeline Contract Properties LLC";
const TENANT = "Copperleaf Contract Tenant Inc";
const LENDER = "Harbor Contract Bank NA";
const BUYER = "Oakmont Contract Buyers LP";
const APPROVER = "Avery Contract Approver";

describe(
  "the exchange contract (FactLot tools against the record's exchange function)",
  { skip: !ON && "run by scripts/e2e/contract/run.ts" },
  () => {
    before(() =>
      assert.ok(URL_ && DB && mailer.user, "run.ts sets the environment"),
    );

    test("expense reconciliation: send, the email-code step played by the mailer, respond (agree and dispute), status", async () => {
      const facts = docFacts(
        "Contract lease (invented)",
        [
          "Tenant's Proportionate Share is 8.00% of Operating Expenses.\nOperating Expenses shall not include capital expenditures, including the replacement of the roof.\nOperating Expenses shall not include charitable contributions.",
        ],
        [
          {
            predicate: "lease.pro_rata_share",
            value: 0.08,
            quote: "Tenant's Proportionate Share is 8.00%",
            page: 1,
          },
          {
            predicate: "lease.cam_exclusion",
            value:
              "capital expenditures, including the replacement of the roof",
            quote:
              "shall not include capital expenditures, including the replacement of the roof",
            page: 1,
          },
          {
            predicate: "lease.cam_exclusion",
            value: "charitable contributions",
            quote: "shall not include charitable contributions",
            page: 1,
          },
        ],
      );
      const from = party(TENANT),
        to = party(LANDLORD);
      const sent = await ok("fact_package_send", {
        package: makePackage(facts, "Contract reconciliation"),
        kind: "expense_reconciliation",
        title: "2025 reconciliation (contract test)",
        subject: { label: "Suite 400 (invented)" },
        from,
        to,
        items: [
          {
            key: "share",
            label: "Tenant's share",
            value: "8.00%",
            position: "accept_theirs",
            their_value: "8.00%",
            fact_ids: [facts[0]!.id],
          },
          {
            key: "roof",
            label: "Roof replacement",
            value: 0,
            unit: "USD",
            position: "state_ours",
            their_value: 20000,
            fact_ids: [facts[1]!.id],
          },
          {
            key: "mgmt",
            label: "Charitable contributions",
            value: 3000,
            unit: "USD",
            position: "state_ours",
            their_value: 3000,
            fact_ids: [facts[2]!.id],
          },
        ],
        approved_by: APPROVER,
        approval_confirmed: true,
      });
      assert.equal(sent.test_mode, true);
      assert.equal(sent.status, "sent");
      assert.equal(
        sent.recorded.reliances_recorded,
        0,
        "the record records nothing at sending",
      );
      assert.doesNotMatch(sent.message, /recorded [1-9]/);
      const decisions = [
        {
          key: "roof",
          decision: "dispute",
          own_value: 20000,
          note: "The roof was repaired, not replaced.",
        },
        { key: "mgmt", decision: "agree" },
      ];
      const base = {
        link: sent.link_for_counterparty,
        decisions,
        responded_by_name: to.person,
        responded_by_org: to.organisation,
        approval_confirmed: true,
      };
      const asked = await ok("fact_package_respond", {
        ...base,
        email: to.email,
      });
      assert.equal(asked.code_requested, true);
      assert.equal(asked.answered, false);
      const code = mailCode(mailer, to.email);
      const wrong = await tool("fact_package_respond", {
        ...base,
        code: code === "000000" ? "111111" : "000000",
      });
      assert.equal(wrong.ok, false, "a wrong code is refused by the record");
      const answered = await ok("fact_package_respond", { ...base, code });
      assert.equal(answered.answered, true);
      assert.equal(answered.status, "disputed");
      assert.equal(answered.agreed, 1);
      assert.equal(answered.disputed, 1);
      assert.equal(answered.reliances_recorded, 1);
      const again = await tool("fact_package_respond", base);
      assert.equal(
        again.ok,
        false,
        "an answered package cannot be answered again",
      );

      const st = await ok("fact_package_status", {
        status_link: sent.status_link_for_sender,
      });
      const by = Object.fromEntries(
        (st.items as Json[]).map((i) => [i.key, i]),
      );
      assert.equal(by.share.answer.decision, "accepted_by_sender");
      assert.equal(by.mgmt.answer.decision, "agreed");
      assert.equal(by.roof.answer.decision, "disputed");
      assert.match(
        by.roof.answer.note,
        /repaired, not replaced\. Our figure: 20000\.$/,
      );
      assert.equal(by.roof.answer.tenants_own_version, null);
      assert.equal(st.reliances.length, 1);
      assert.equal(st.reliances[0].item_key, "mgmt");
      assert.equal(st.reliances[0].relied_by, LANDLORD);
      // What the record stored: the note with the figure, and no own_value (it keeps own_value for an estoppel only).
      const rows = ownerJson<Json[]>(
        DB,
        `select jsonb_agg(jsonb_build_object('k', fact_key, 'own', own_value, 'note', note) order by fact_key) from exchange.response where package_id = '${sent.package_id}'`,
      );
      const roof = rows.find((r) => r.k === "roof")!;
      assert.equal(roof.own, null);
      assert.match(roof.note, /Our figure: 20000\./);
    });

    test("estoppel: send, the tool refuses to sign, the tenant signs on the page after the email code, a lender relies, status", async () => {
      const facts = docFacts(
        "Contract estoppel lease (invented)",
        ["The security deposit is $9,500.\nThe term ends on June 30, 2030."],
        [
          {
            predicate: "lease.security_deposit",
            value: 9500,
            quote: "The security deposit is $9,500.",
            page: 1,
          },
          {
            predicate: "lease.expiration_date",
            value: "2030-06-30",
            quote: "The term ends on June 30, 2030.",
            page: 1,
          },
        ],
      );
      const from = party(LANDLORD),
        to = party(TENANT);
      const sent = await ok("fact_package_send", {
        package: makePackage(facts, "Contract estoppel"),
        kind: "estoppel",
        title: "Estoppel (contract test)",
        subject: { label: "Suite 200 (invented)" },
        from,
        to,
        items: [
          {
            key: "rent",
            number: 1,
            label: "Security deposit",
            text: "The security deposit is $9,500.",
            value: 9500,
            unit: "USD",
            position: "state_ours",
            fact_ids: [facts[0]!.id],
          },
          {
            key: "term",
            number: 2,
            label: "Expiration",
            text: "The term ends on June 30, 2030.",
            value: "2030-06-30",
            position: "state_ours",
            fact_ids: [facts[1]!.id],
          },
        ],
        relying_parties: [LENDER],
        approved_by: APPROVER,
        approval_confirmed: true,
      });
      assert.equal(sent.test_mode, true);
      assert.equal(sent.links_for_relying_parties.length, 1);
      const refused = await tool("fact_package_respond", {
        link: sent.link_for_counterparty,
        decisions: [
          { key: "rent", decision: "agree" },
          { key: "term", decision: "agree" },
        ],
        responded_by_name: "Sam Contract Signer",
        responded_by_org: TENANT,
        approval_confirmed: true,
      });
      assert.equal(refused.ok, false);
      assert.match(
        JSON.stringify(refused.error),
        /signed by the tenant's signer/,
      );
      // The tenant's page.
      const t = parts(sent.link_for_counterparty);
      const view = await pageOk({ action: "get", ...t });
      assert.equal(view.role, "counterparty");
      assert.equal(view.signature.signed, false);
      await pageOk({ action: "request_code", ...t, email: to.email });
      await pageOk({
        action: "verify_code",
        ...t,
        code: mailCode(mailer, to.email),
      });
      const signer = "Sam Contract Signer";
      const signed = await pageOk({
        action: "respond",
        ...t,
        responded_by_name: signer,
        responded_by_org: TENANT,
        responded_by_title: "Contract Manager",
        consent: {
          accepted: true,
          version: view.consent.version,
          typed_name: signer,
        },
        decisions: [
          { key: "rent", decision: "agree" },
          { key: "term", decision: "agree" },
        ],
      });
      assert.equal(signed.status, "confirmed");
      assert.ok(signed.signature.content_sha256);
      // The lender's page.
      const l = parts(sent.links_for_relying_parties[0].link);
      const lv = await pageOk({ action: "get", ...l });
      assert.equal(lv.signature.content_check, "unchanged");
      const relied = await pageOk({
        action: "rely",
        ...l,
        name: "Lee Contract Analyst",
        firm: LENDER,
        role: "lender",
      });
      assert.equal(relied.reliances_recorded.length, 2);
      const st = await ok("fact_package_status", {
        status_link: sent.status_link_for_sender,
      });
      assert.equal(st.status, "confirmed");
      assert.equal(st.signature.signed, true);
      assert.equal(st.signature.signer_name, signer);
      assert.equal(st.signature.content_check, "unchanged");
      assert.equal(st.agreed, 2);
      assert.equal(st.reliances.length, 2);
      assert.equal(st.links.length, 1);
      assert.equal(st.links[0].open_count, 1);
      assert.equal(st.links[0].reliance[0].firm, LENDER);
      assert.deepEqual(st.links[0].reliance[0].statements, ["rent", "term"]);
    });

    test("rent roll: send (confirmed at sending), the tool refuses to answer, the lender relies on the matching line only, status", async () => {
      const facts = docFacts(
        "Contract rent roll (invented)",
        ["Unit 101 rent is $2,100.\nUnit 102 rent is $2,300."],
        [
          {
            predicate: "rent_roll.base_rent_monthly",
            value: 2100,
            quote: "Unit 101 rent is $2,100.",
            page: 1,
          },
          {
            predicate: "rent_roll.base_rent_monthly",
            value: 2300,
            quote: "Unit 102 rent is $2,300.",
            page: 1,
          },
        ],
      );
      const from = party(LANDLORD),
        to = party(LENDER);
      const sent = await ok("fact_package_send", {
        package: makePackage(facts, "Contract rent roll"),
        kind: "rent_roll",
        title: "Rent roll (contract test)",
        subject: { label: "Building 300 (invented)" },
        from,
        to,
        items: [
          {
            key: "u101",
            number: 1,
            label: "Unit 101",
            value: 2100,
            unit: "USD",
            position: "state_ours",
            fact_ids: [facts[0]!.id],
            grade: "matches_lease",
          },
          {
            key: "u102",
            number: 2,
            label: "Unit 102",
            value: 2300,
            unit: "USD",
            position: "state_ours",
            fact_ids: [facts[1]!.id],
            grade: "differs",
            their_value: 2250,
            differences: [
              {
                field: "rent",
                label: "Monthly rent",
                roll: 2300,
                against: 2250,
                against_label: "Lease",
              },
            ],
          },
        ],
        approved_by: APPROVER,
        approval_confirmed: true,
      });
      assert.equal(sent.test_mode, true);
      assert.equal(sent.status, "confirmed");
      const refused = await tool("fact_package_respond", {
        link: sent.link_for_counterparty,
        decisions: [{ key: "u101", decision: "agree" }],
        responded_by_name: to.person,
        responded_by_org: LENDER,
        approval_confirmed: true,
      });
      assert.equal(refused.ok, false);
      assert.match(JSON.stringify(refused.error), /no answer step/);
      const c = parts(sent.link_for_counterparty);
      const relied = await pageOk({
        action: "rely",
        ...c,
        name: to.person,
        firm: LENDER,
        role: "lender",
      });
      assert.deepEqual(
        relied.reliances_recorded.map((x: Json) => x.item),
        ["u101"],
      );
      assert.equal(relied.not_recorded[0].item, "u102");
      const st = await ok("fact_package_status", {
        status_link: sent.status_link_for_sender,
      });
      assert.equal(st.reliances.length, 1);
      assert.equal(
        st.items.find((i: Json) => i.key === "u102").grade,
        "differs",
      );
      assert.equal(
        st.items.find((i: Json) => i.key === "u101").answer.decision,
        "asserted_by_sender",
      );
    });

    test("fact sheet: an item on a quoted document fact and an item on a public-record fact from the record-served county; reliance per item; status", async () => {
      const doc = docFacts(
        "Contract offering memorandum (invented)",
        ["The building contains 42,000 rentable square feet."],
        [
          {
            predicate: "lease.rentable_area_sf",
            value: 42000,
            quote: "The building contains 42,000 rentable square feet.",
            page: 1,
          },
        ],
      );
      const resolved = await registryTool("registry_resolve_parcel", {
        state_fips: "99",
        county_fips: "005",
        apn: "1000001",
      });
      assert.ok(resolved.ok && resolved.result!.urn, JSON.stringify(resolved));
      const got = await registryTool("registry_get", {
        urn: resolved.result!.urn,
      });
      assert.ok(got.ok, JSON.stringify(got));
      const pub = (got.result!.facts as Json[]).find(
        (f) =>
          f.provenance?.method === "public_record" &&
          typeof f.value === "number",
      );
      assert.ok(
        pub,
        "the record-served parcel has a numeric public-record fact",
      );
      const from = party("Summit Contract Brokerage LLC"),
        to = party(BUYER);
      const items = [
        {
          key: "area",
          label: "Rentable area",
          value: 42000,
          unit: "sf",
          position: "state_ours",
          fact_ids: [doc[0]!.id],
        },
        {
          key: "roll",
          label: `County roll: ${String(pub!.predicate)}`,
          value: pub!.value,
          position: "state_ours",
          fact_ids: [pub!.id],
        },
      ];
      const sent = await ok("fact_package_send", {
        package: makePackage([...doc, pub], "Contract fact sheet"),
        kind: "fact_sheet",
        title: "Fact sheet (contract test)",
        subject: {
          label: "1 Alpha Plaza (invented)",
          urn: resolved.result!.urn,
        },
        from,
        to,
        items,
        relying_parties: [LENDER],
        approved_by: APPROVER,
        approval_confirmed: true,
      });
      assert.equal(sent.test_mode, true);
      assert.equal(sent.status, "confirmed");
      const refused = await tool("fact_package_respond", {
        link: sent.link_for_counterparty,
        decisions: [{ key: "area", decision: "agree" }],
        responded_by_name: to.person,
        responded_by_org: BUYER,
        approval_confirmed: true,
      });
      assert.equal(refused.ok, false);
      const b = parts(sent.link_for_counterparty);
      const view = await pageOk({ action: "get", ...b });
      const roll = (view.items as Json[]).find((i) => i.key === "roll")!;
      assert.match(
        String(roll.facts[0].sources[0].section),
        /^row \d+$/,
        "the relier sees the public record's row",
      );
      assert.match(String(roll.facts[0].sources[0].sha256), /^[a-f0-9]{64}$/);
      const r1 = await pageOk({
        action: "rely",
        ...b,
        name: to.person,
        firm: BUYER,
        role: "buyer",
        items: ["area", "roll"],
      });
      assert.equal(r1.reliances_recorded.length, 2);
      const l = parts(sent.links_for_relying_parties[0].link);
      const r2 = await pageOk({
        action: "rely",
        ...l,
        name: "Lee Contract Analyst",
        firm: LENDER,
        role: "lender",
        items: ["roll"],
      });
      assert.equal(r2.reliances_recorded.length, 1);
      const st = await ok("fact_package_status", {
        status_link: sent.status_link_for_sender,
      });
      assert.equal(st.kind, "fact_sheet");
      const relied = Object.fromEntries(
        (st.items as Json[]).map((i) => [
          i.key,
          (i.relied_by as Json[])
            .map((x) => `${x.firm}|${x.name}|${x.role}`)
            .sort(),
        ]),
      );
      assert.deepEqual(relied.area, [`${BUYER}|${to.person}|buyer`]);
      assert.deepEqual(
        relied.roll,
        [
          `${BUYER}|${to.person}|buyer`,
          `${LENDER}|Lee Contract Analyst|lender`,
        ].sort(),
      );
      assert.equal(st.items_not_yet_relied_on, 0);

      // Every fact still carries its proof: a public-record fact without its row, or a document fact without its
      // quote, is refused by FactLot before sending and by the record if sent anyway.
      const bare = {
        ...pub,
        provenance: {
          ...pub!.provenance,
          sources: pub!.provenance.sources.map((s: Json) => ({
            ...s,
            section: undefined,
          })),
        },
      };
      const bad = makePackage(
        [...doc, bare],
        "Contract fact sheet without a row",
      );
      const badArgs = {
        package: bad,
        kind: "fact_sheet",
        title: "Bad sheet",
        subject: { label: "x" },
        from,
        to,
        items,
        approved_by: APPROVER,
        approval_confirmed: true,
      };
      const local = await tool("fact_package_send", badArgs);
      assert.equal(local.ok, false);
      assert.match(JSON.stringify(local.error), /row|locator/);
      const direct = await page({ action: "send", ...badArgs, sandbox: true });
      assert.equal(direct.status, 400);
      assert.match(direct.j.error, /row|locator/);
    });

    test("fact sheet proof rule: an item citing a capture the record holds is proven and relied on without acknowledgement; one citing a capture it does not hold is not checked, refused without the acknowledgement, accepted with it, and not counted", async () => {
      const recordFact = (id: string, sha: string, value: number): Json => ({
        id,
        subject: "fl:parcel:99-005-1000001",
        predicate: "parcel.land_value",
        value,
        as_of: "2026-11-01",
        unit: "usd",
        provenance: {
          method: "public_record",
          sources: [
            { document_id: `fl:document:sha256-${sha}`, section: "row 7" },
          ],
        },
      });
      const held = recordFact("held-1", HELD_CAPTURE_SHA256, 1100000);
      const unheld = recordFact("unheld-1", UNHELD_CAPTURE_SHA256, 1200000);
      const pkg = makePackage([held, unheld], "Contract proof-rule sheet");
      const from = party("Summit Contract Brokerage LLC"),
        to = party(BUYER);
      const item = (key: string, f: Json) => ({
        key,
        label: `Land value ${key}`,
        value: f.value,
        position: "state_ours",
        fact_ids: [f.id],
      });
      const sent = await ok("fact_package_send", {
        package: pkg,
        kind: "fact_sheet",
        title: "Proof-rule sheet (contract test)",
        subject: { label: "2 Beta Court (invented)" },
        from,
        to,
        items: [item("H1", held), item("U1", unheld)],
        approved_by: APPROVER,
        approval_confirmed: true,
      });
      assert.equal(sent.test_mode, true);
      assert.deepEqual(
        sent.items_proof.map((x: Json) => [x.key, x.proof_status]),
        [
          ["H1", "proven_by_record"],
          ["U1", "not_checked_against_record"],
        ],
      );
      const c = parts(sent.link_for_counterparty);
      const view = await pageOk({ action: "get", ...c });
      const byKey = Object.fromEntries(
        (view.items as Json[]).map((i) => [i.key, i]),
      );
      assert.equal(byKey.H1.record_check, "proven_by_record");
      assert.equal(byKey.H1.record_check_label, "proven by the record");
      assert.equal(byKey.U1.record_check, "not_checked_against_record");
      assert.match(
        byKey.U1.record_check_note,
        /not checked against the record/,
      );
      assert.deepEqual(view.record_checks.proven_by_record, ["H1"]);
      assert.deepEqual(view.record_checks.not_checked_against_record, ["U1"]);
      // The status the sender reads through the tool carries one normalised label per item.
      const st0 = await ok("fact_package_status", {
        status_link: sent.status_link_for_sender,
      });
      assert.deepEqual(
        st0.items.map((i: Json) => [i.key, i.proof_status]),
        [
          ["H1", "proven_by_record"],
          ["U1", "not_checked_against_record"],
        ],
      );
      assert.equal(st0.items_not_checked_against_record, 1);

      const who = {
        link: sent.link_for_counterparty,
        name: "Pat Contract Buyer",
        firm: BUYER,
        role: "buyer",
      };
      // 1. Proven: relied on with no acknowledgement.
      const r1 = (await relyOnFactSheet({ ...who, items: ["H1"] })) as Json;
      assert.equal(r1.reliances_recorded.length, 1);
      assert.equal(r1.reliances_recorded[0].record_check, "proven_by_record");
      assert.deepEqual(r1.not_checked_items, []);
      assert.equal(r1.acknowledged_not_checked, false);
      // 2. Not checked: refused by FactLot's helper (nothing sent) and by the record's own 400.
      await assert.rejects(
        relyOnFactSheet({ ...who, items: ["U1"] }),
        /item U1 is not checked.*acknowledged_not_checked: true/s,
      );
      const bare = await page({
        action: "rely",
        ...c,
        name: who.name,
        firm: BUYER,
        role: "buyer",
        items: ["U1"],
      });
      assert.equal(bare.status, 400);
      assert.match(bare.j.error, /U1.*not checked against the record/s);
      // 3. Accepted with the relying party's explicit acknowledgement.
      const r2 = (await relyOnFactSheet({
        ...who,
        items: ["U1"],
        acknowledged_not_checked: true,
      })) as Json;
      assert.equal(r2.reliances_recorded.length, 1);
      assert.equal(
        r2.reliances_recorded[0].record_check,
        "not_checked_against_record",
      );
      assert.deepEqual(r2.not_checked_items, ["U1"]);
      assert.equal(r2.acknowledged_not_checked, true);
      // The record's measure: the not-checked item's reliance is never counted, and says why; the proven one is not
      // held back by that rule (the package is a test, so neither counts in the real measure).
      const before = northStarCounts(DB);
      const ledger = relianceLedger(DB, sent.package_id);
      const reasons = (key: string) =>
        (ledger.find((l) => l.item_key === key)?.not_counted_reasons ??
          []) as string[];
      assert.equal(ledger.length, 2, JSON.stringify(ledger));
      assert.ok(ledger.every((l) => l.counted === false));
      assert.ok(
        reasons("U1").includes("item_not_checked_against_record"),
        JSON.stringify(ledger),
      );
      assert.ok(
        !reasons("H1").includes("item_not_checked_against_record"),
        JSON.stringify(ledger),
      );
      assert.deepEqual(northStarCounts(DB), before);
      const st = await ok("fact_package_status", {
        status_link: sent.status_link_for_sender,
      });
      assert.equal(st.items_relied_on, 2);

      // The record refuses an all-zero capture SHA-256 on a public-record fact (400), as FactLot does before sending.
      const zero = recordFact("zero-1", "0".repeat(64), 1);
      const direct = await page({
        action: "send",
        package: makePackage([zero], "Contract zero capture"),
        kind: "fact_sheet",
        title: "Zero capture",
        subject: { label: "x" },
        from,
        to,
        items: [item("Z1", zero)],
        approved_by: APPROVER,
        approval_confirmed: true,
        sandbox: true,
      });
      assert.equal(direct.status, 400, JSON.stringify(direct.j));
    });

    test("acting_for: a key marked as acting for a firm sends; the record stores the mark and status returns it; a test send without the record's token does not claim it", async () => {
      const facts = docFacts(
        "Contract sheet for an agent (invented)",
        ["The premises contain 2,500 rentable square feet."],
        [
          {
            predicate: "lease.rentable_area_sf",
            value: 2500,
            quote: "The premises contain 2,500 rentable square feet.",
            page: 1,
          },
        ],
      );
      const actingFor = {
        organisation: "Harbor Contract Advisors LLC",
        role: "leasing agent",
      };
      const args = {
        package: makePackage(facts, "Contract agent sheet"),
        kind: "fact_sheet",
        title: "Agent's sheet (contract test)",
        subject: { label: "Pad site (invented)" },
        from: party("Summit Contract Brokerage LLC"),
        to: party(BUYER),
        items: [
          {
            key: "site",
            label: "Rentable area (sf)",
            value: 2500,
            position: "state_ours",
            fact_ids: [facts[0]!.id],
          },
        ],
        approved_by: APPROVER,
        approval_confirmed: true,
      };
      const sent = await ok("fact_package_send", args, {
        accountId: "acct_contract_00000001",
        actingFor,
      });
      assert.equal(sent.recorded_as, "real");
      assert.equal(sent.acting_for.organisation, actingFor.organisation);
      assert.equal(sent.acting_for.recorded, true);
      const row = ownerJson<Json>(
        DB,
        `select jsonb_build_object('af', acting_for, 'agent', sent_by_agent is not null, 'demo', is_demo, 'audit', (select count(*) from exchange.audit a where a.action = 'acting_for_recorded' and a.package_id = p.id)) from exchange.package p where id = '${sent.package_id}'`,
      );
      assert.deepEqual(row.af, actingFor);
      assert.equal(row.agent, true);
      assert.equal(row.demo, false);
      assert.equal(row.audit, 1);
      const st = await ok("fact_package_status", {
        status_link: sent.status_link_for_sender,
      });
      assert.deepEqual(
        st.acting_for,
        actingFor,
        "status reads the mark from the record (no host store here)",
      );

      // No account behind the call: FactLot does not forward the record's token, the record ignores the mark, and the
      // answer says so instead of claiming the package records it.
      const test2 = await ok(
        "fact_package_send",
        { ...args, title: "Agent's sheet, test" },
        { actingFor },
      );
      assert.equal(test2.test_mode, true);
      assert.equal(test2.acting_for.recorded, false);
      const row2 = ownerJson<Json>(
        DB,
        `select jsonb_build_object('af', acting_for) from exchange.package where id = '${test2.package_id}'`,
      );
      assert.equal(row2.af, null);
      const st2 = await ok("fact_package_status", {
        status_link: test2.status_link_for_sender,
      });
      assert.equal(st2.acting_for, undefined);
    });
  },
);
