// The in-process fake exchange, driven through the real tools: a received package is answered with
// fact_package_respond (and the one-time code step), and a fact sheet is relied on per item and shown
// by fact_package_status.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { configureExchange, runTool, runToolAsync } from "@factlot/tools";

import { FAKE_EMAIL_CODE, createFakeExchange } from "./fake_exchange.ts";

afterEach(() => configureExchange({}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const PAGES = [
  "Tenant's Proportionate Share is 8.00% of Operating Expenses.\nOperating Expenses shall not include capital expenditures, including the replacement of the roof.",
];

function packageAndIds(): { pkg: Json; ids: string[] } {
  const v = runTool("doc_verify_facts", {
    document: {
      pages: PAGES,
      sha256: "a".repeat(64),
      title: "Synthetic lease",
    },
    as_of: "2026-11-19",
    candidates: [
      {
        predicate: "lease.pro_rata_share",
        value: 0.08,
        quote: "Tenant's Proportionate Share is 8.00%",
        page: 1,
      },
      {
        predicate: "lease.cam_exclusion",
        value: "capital expenditures, including the replacement of the roof",
        quote:
          "shall not include capital expenditures, including the replacement of the roof",
        page: 1,
      },
    ],
  });
  assert.ok(v.ok);
  const facts = (v.result as Json).verified.map((x: Json) => x.fact);
  const made = runTool("fact_package_create", {
    facts,
    title: "Synthetic",
    created_at: "2026-11-19T12:00:00Z",
  });
  assert.ok(made.ok);
  return {
    pkg: (made.result as Json).package,
    ids: facts.map((f: Json) => f.id),
  };
}

const parties = {
  from: { organisation: "Sender Co", person: "Sam Sender" },
  to: { organisation: "Receiver Co", person: "Rae Receiver" },
  approved_by: "Sam Sender",
  approval_confirmed: true,
};

test("respond end to end: a missing decision is refused, a full answer lands, status shows it, and it cannot be given twice", async () => {
  const fx = createFakeExchange();
  configureExchange({ fetch: fx.fetch });
  const { pkg, ids } = packageAndIds();
  const sent = await runToolAsync("fact_package_send", {
    ...parties,
    package: pkg,
    kind: "expense_reconciliation",
    title: "Differences (synthetic)",
    subject: { label: "Suite 1 (synthetic)" },
    items: [
      {
        key: "share",
        label: "Share",
        value: "8.00%",
        position: "state_ours",
        their_value: "9.00%",
        fact_ids: [ids[0]],
      },
      {
        key: "roof",
        label: "Roof",
        value: 0,
        position: "state_ours",
        their_value: 20000,
        fact_ids: [ids[1]],
      },
    ],
  });
  assert.ok(sent.ok, JSON.stringify(sent));
  const s = sent.result as Json;
  const respond = (decisions: Json[]) =>
    runToolAsync("fact_package_respond", {
      link: s.link_for_counterparty,
      decisions,
      responded_by_name: "Rae Receiver",
      responded_by_org: "Receiver Co",
      approval_confirmed: true,
    });
  const partial = await respond([{ key: "share", decision: "agree" }]);
  assert.equal(partial.ok, false);
  assert.match(JSON.stringify(partial), /no decision for item roof/);
  const done = await respond([
    { key: "share", decision: "agree" },
    {
      key: "roof",
      decision: "dispute",
      own_value: 20000,
      note: "Roof is recoverable in our books.",
    },
  ]);
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal((done.result as Json).test_mode, true);
  const st = await runToolAsync("fact_package_status", {
    status_link: s.status_link_for_sender,
  });
  assert.ok(st.ok);
  const r = st.result as Json;
  assert.equal(r.agreed, 1);
  assert.equal(r.disputed, 1);
  assert.equal(r.status, "disputed");
  const again = await respond([
    { key: "share", decision: "agree" },
    { key: "roof", decision: "agree" },
  ]);
  assert.equal(again.ok, false);
  assert.match(JSON.stringify(again), /already disputed/);
});

test("respond with the one-time code step when the record asks for it", async () => {
  const fx = createFakeExchange([], { requireEmailCode: true });
  configureExchange({ fetch: fx.fetch });
  const { pkg, ids } = packageAndIds();
  const sent = (
    (await runToolAsync("fact_package_send", {
      ...parties,
      package: pkg,
      kind: "fact_confirmation",
      title: "Confirm (synthetic)",
      subject: { label: "Suite 1 (synthetic)" },
      items: [
        {
          key: "share",
          label: "Share",
          value: "8.00%",
          position: "state_ours",
          their_value: "9.00%",
          fact_ids: [ids[0]],
        },
      ],
    })) as { result: Json }
  ).result;
  const base = {
    link: sent.link_for_counterparty,
    decisions: [{ key: "share", decision: "agree" }],
    responded_by_name: "Rae Receiver",
    responded_by_org: "Receiver Co",
    approval_confirmed: true,
  };
  const blocked = await runToolAsync("fact_package_respond", base);
  assert.equal(blocked.ok, false);
  assert.match(JSON.stringify(blocked), /one-time code/);
  const asked = await runToolAsync("fact_package_respond", {
    ...base,
    email: "rae@example.invalid",
  });
  assert.ok(asked.ok);
  assert.equal((asked.result as Json).answered, false);
  const wrong = await runToolAsync("fact_package_respond", {
    ...base,
    code: "000000",
  });
  assert.equal(wrong.ok, false);
  assert.match(JSON.stringify(wrong), /code was not accepted/);
  const done = await runToolAsync("fact_package_respond", {
    ...base,
    code: FAKE_EMAIL_CODE,
  });
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal((done.result as Json).answered, true);
});

test("fact_sheet end to end: relying parties have their own links, reliance is per item, status shows who relied on which", async () => {
  const fx = createFakeExchange();
  configureExchange({ fetch: fx.fetch });
  const { pkg, ids } = packageAndIds();
  const sent = (
    (await runToolAsync("fact_package_send", {
      ...parties,
      package: pkg,
      kind: "fact_sheet",
      title: "Sheet (synthetic)",
      subject: { label: "Suite 1 (synthetic)" },
      items: [
        {
          key: "share",
          label: "Share",
          value: "8.00%",
          position: "state_ours",
          fact_ids: [ids[0]],
        },
        {
          key: "roof",
          label: "Roof excluded",
          value: "yes",
          position: "state_ours",
          fact_ids: [ids[1]],
        },
      ],
      relying_parties: ["Lender Co"],
    })) as { result: Json }
  ).result;
  assert.equal(sent.links_for_relying_parties.length, 1);
  const tokenOf = (l: string) => l.slice(l.lastIndexOf("/") + 1);
  const rely = async (link: string, firm: string, items?: string[]) =>
    (
      await fx.fetch("x", {
        body: JSON.stringify({
          action: "rely",
          id: sent.package_id,
          token: tokenOf(link),
          name: "Lee Lender",
          firm,
          role: "lender",
          ...(items ? { items } : {}),
        }),
      } as never)
    ).json() as Promise<Json>;
  // The sender's own firm cannot rely.
  const own = await rely(sent.link_for_counterparty, "Sender Co");
  assert.equal(own.ok, false);
  // The relying party relies on one item; a second try is already recorded.
  const lender = sent.links_for_relying_parties[0].link as string;
  const one = await rely(lender, "Lender Co", ["share"]);
  assert.deepEqual(one.result.reliances_recorded, [{ item: "share" }]);
  const two = await rely(lender, "Lender Co", ["share"]);
  assert.deepEqual(two.result.already_recorded, ["share"]);
  // Nobody answers a fact sheet.
  const answer = await runToolAsync("fact_package_respond", {
    link: sent.link_for_counterparty,
    decisions: [{ key: "share", decision: "agree" }],
    responded_by_name: "Rae Receiver",
    responded_by_org: "Receiver Co",
    approval_confirmed: true,
  });
  assert.equal(answer.ok, false);
  assert.match(JSON.stringify(answer), /fact sheet has no answer step/);
  const st = (
    (await runToolAsync("fact_package_status", {
      status_link: sent.status_link_for_sender,
    })) as { result: Json }
  ).result;
  assert.equal(st.kind, "fact_sheet");
  assert.equal(st.items_relied_on, 1);
  assert.equal(st.items_not_yet_relied_on, 1);
  const byKey = new Map(st.items.map((i: Json) => [i.key, i]));
  assert.equal((byKey.get("share") as Json).relied_by[0].firm, "Lender Co");
  assert.equal((byKey.get("share") as Json).relied_by[0].name, "Lee Lender");
  assert.deepEqual((byKey.get("roof") as Json).relied_by, []);
});

test("the fake refuses what the record refuses (contract test, 2026-11-26): a fact without its proof, one organisation on both sides, status on a link that is not the sender's", async () => {
  const fx = createFakeExchange();
  const post = async (body: Json) =>
    (await (
      await fx.fetch("x", { body: JSON.stringify(body) } as never)
    ).json()) as Json;
  const doc = `fl:document:sha256-${"c".repeat(64)}`;
  const pub = (section?: string) => ({
    format: "factlot.fact_package",
    documents: [{ document_id: doc }],
    facts: [
      {
        id: "pub1",
        predicate: "parcel.market_value",
        value: 1000000,
        provenance: {
          method: "public_record",
          sources: [{ document_id: doc, ...(section ? { section } : {}) }],
        },
      },
    ],
  });
  const sheet = (pkg: Json, kind = "fact_sheet") => ({
    action: "send",
    kind,
    ...parties,
    title: "Sheet",
    package: pkg,
    items: [
      {
        key: "roll",
        label: "Roll",
        value: 1000000,
        position: "state_ours",
        fact_ids: ["pub1"],
      },
    ],
  });
  // A public-record fact with its row: taken on a fact sheet, confirmed at sending, nothing recorded.
  const okSend = await post(sheet(pub("row 7")));
  assert.equal(okSend.ok, true, JSON.stringify(okSend));
  assert.equal(okSend.result.status, "confirmed");
  assert.deepEqual(okSend.result.reliances_recorded, []);
  assert.equal(okSend.result.acting_for, null);
  // The relier's page shows the row.
  const page = await post({
    action: "get",
    id: okSend.result.id,
    token: "counterpartyfixturetoken",
  });
  assert.equal(page.result.items[0].facts[0].sources[0].section, "row 7");
  // Without its row, or on another kind: refused, as the record refuses it.
  const noRow = await post(sheet(pub()));
  assert.equal(noRow.ok, false);
  assert.match(noRow.error, /row or line/);
  const onEstoppel = await post(sheet(pub("row 7"), "estoppel"));
  assert.equal(onEstoppel.ok, false);
  assert.match(onEstoppel.error, /quote and a page/);
  // One organisation on both sides.
  const same = await post({
    ...sheet(pub("row 7")),
    to: { organisation: "SENDER CO" },
  });
  assert.equal(same.ok, false);
  // status is the sender's link only.
  const st = await post({
    action: "status",
    id: okSend.result.id,
    token: "counterpartyfixturetoken",
  });
  assert.equal(st.ok, false);
  assert.match(st.error, /sender's private link/);
});

test("the fake refuses an all-zero or malformed capture SHA-256 on a public-record fact, and says what it holds", async () => {
  const fx = createFakeExchange();
  const post = async (body: Json) =>
    (await (
      await fx.fetch("x", { body: JSON.stringify(body) } as never)
    ).json()) as Json;
  for (const sha of ["0".repeat(64), "abc", "G".repeat(64)]) {
    const r = await post({
      action: "send",
      kind: "fact_sheet",
      ...parties,
      title: "Sheet",
      package: {
        format: "factlot.fact_package",
        documents: [{ document_id: "capture:1", sha256: sha }],
        facts: [
          {
            id: "pub1",
            predicate: "parcel.market_value",
            value: 1,
            provenance: {
              method: "public_record",
              sources: [{ document_id: "capture:1", section: "row 7" }],
            },
          },
        ],
      },
      items: [
        {
          key: "roll",
          label: "Roll",
          value: 1,
          position: "state_ours",
          fact_ids: ["pub1"],
        },
      ],
    });
    assert.equal(r.ok, false, sha);
    assert.match(r.error, /SHA-256/, sha);
  }
});

test("a fact sheet item that cites a public-record fact comes back proven or not checked, under each field name the record may use, and fact_package_status says which", async () => {
  const GOOD = "ab12".repeat(16);
  const HELD = `fl:document:sha256-${GOOD}`;
  const OTHER = `fl:document:sha256-${"cd34".repeat(16)}`;
  const pkg: Json = {
    format: "factlot.fact_package",
    documents: [{ document_id: HELD }, { document_id: OTHER }],
    facts: [HELD, OTHER].map((doc, i) => ({
      id: `pub${i}`,
      predicate: "parcel.market_value",
      value: 1,
      provenance: {
        method: "public_record",
        sources: [{ document_id: doc, section: "row 7" }],
      },
    })),
  };
  for (const field of [
    "proof_status",
    "proof",
    "checked_against_record",
  ] as const) {
    const fx = createFakeExchange([], {
      recordHolds: new Set([HELD]),
      proofField: field,
    });
    configureExchange({ fetch: fx.fetch });
    const sent = (await (
      await fx.fetch("x", {
        body: JSON.stringify({
          action: "send",
          kind: "fact_sheet",
          ...parties,
          title: "Sheet",
          package: pkg,
          items: [0, 1].map((i) => ({
            key: `k${i}`,
            label: `L${i}`,
            value: 1,
            position: "state_ours",
            fact_ids: [`pub${i}`],
          })),
        }),
      } as never)
    ).json()) as Json;
    assert.equal(sent.ok, true, JSON.stringify(sent));
    const st = (
      (await runToolAsync("fact_package_status", {
        package_id: sent.result.id,
        token: sent.result.owner_token,
      })) as { result: Json }
    ).result;
    assert.deepEqual(
      st.items.map((i: Json) => i.proof_status),
      ["proven_by_record", "not_checked_against_record"],
      field,
    );
    assert.equal(st.items_not_checked_against_record, 1, field);
    assert.match(st.items[1].proof_label, /not checked/i, field);
  }
});

test("the fake behaves as the record does for a fact sheet's proof rule: record_check fields, record_checks, and the acknowledgement on rely", async () => {
  const HELD = `fl:document:sha256-${"ab12".repeat(16)}`;
  const OTHER = `fl:document:sha256-${"cd34".repeat(16)}`;
  const pkg: Json = {
    format: "factlot.fact_package",
    documents: [{ document_id: HELD }, { document_id: OTHER }],
    facts: [HELD, OTHER].map((doc, i) => ({
      id: `pub${i}`,
      predicate: "parcel.market_value",
      value: 1,
      provenance: {
        method: "public_record",
        sources: [{ document_id: doc, section: "row 7" }],
      },
    })),
  };
  const fx = createFakeExchange([], { recordHolds: new Set([HELD]) });
  const post = async (body: Json) => {
    const r = await fx.fetch("x", { body: JSON.stringify(body) } as never);
    return { status: r.status, j: (await r.json()) as Json };
  };
  const sent = await post({
    action: "send",
    kind: "fact_sheet",
    ...parties,
    title: "Sheet",
    package: pkg,
    items: [0, 1].map((i) => ({
      key: i === 0 ? "H1" : "U1",
      label: `L${i}`,
      value: 1,
      position: "state_ours",
      fact_ids: [`pub${i}`],
    })),
  });
  assert.equal(sent.j.ok, true, JSON.stringify(sent.j));
  const expected = {
    proven_by_record: ["H1"],
    not_checked_against_record: ["U1"],
  };
  assert.deepEqual(
    { ...sent.j.result.record_checks, rule: undefined },
    { ...expected, rule: undefined },
    "send",
  );
  const c = {
    id: sent.j.result.id,
    token: sent.j.result.counterparty_token,
  };
  const got = await post({ action: "get", ...c });
  const [h, u] = got.j.result.items;
  assert.equal(h.record_check, "proven_by_record");
  assert.equal(h.record_check_label, "proven by the record");
  assert.match(h.record_check_note, /holds the capture/);
  assert.equal(u.record_check, "not_checked_against_record");
  assert.match(u.record_check_note, /does not hold the capture/);
  assert.deepEqual(got.j.result.record_checks.not_checked_against_record, [
    "U1",
  ]);
  const rely = (extra: Json) =>
    post({
      action: "rely",
      ...c,
      name: "N",
      firm: "Buyer Co",
      role: "buyer",
      ...extra,
    });
  // Proven: no acknowledgement needed.
  const r1 = await rely({ items: ["H1"] });
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.j.result.not_checked_items, []);
  assert.equal(r1.j.result.acknowledged_not_checked, false);
  // Not checked: 400 without it (also when only true-ish values are given), naming the item.
  for (const extra of [
    {},
    { acknowledged_not_checked: "yes" },
    { acknowledged_not_checked: false },
  ]) {
    const r = await rely({ items: ["U1"], ...extra });
    assert.equal(r.status, 400);
    assert.match(r.j.error, /item U1 is not checked against the record/);
  }
  // An item left out of the request does not need it; all items do.
  assert.equal((await rely({})).status, 400);
  const r2 = await rely({ items: ["U1"], acknowledged_not_checked: true });
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.j.result.not_checked_items, ["U1"]);
  assert.equal(r2.j.result.acknowledged_not_checked, true);
  assert.equal(
    r2.j.result.reliances_recorded[0].record_check,
    "not_checked_against_record",
  );
  assert.equal(
    r2.j.result.reliances_recorded[0].record_check_label,
    "not checked against the record",
  );
  // An item that cites no public-record fact carries no record_check key at all.
  const plain = await post({
    action: "send",
    kind: "fact_sheet",
    ...parties,
    title: "Plain",
    package: {
      format: "factlot.fact_package",
      documents: [{ document_id: "doc:a", sha256: "e".repeat(64) }],
      facts: [
        {
          id: "q1",
          predicate: "lease.area",
          value: 1,
          provenance: {
            method: "extracted",
            sources: [{ document_id: "doc:a", page: 1, quote: "q" }],
          },
        },
      ],
    },
    items: [
      {
        key: "P1",
        label: "L",
        value: 1,
        position: "state_ours",
        fact_ids: ["q1"],
      },
    ],
  });
  assert.equal(plain.j.ok, true, JSON.stringify(plain.j));
  const pv = await post({
    action: "get",
    id: plain.j.result.id,
    token: plain.j.result.counterparty_token,
  });
  assert.equal("record_check" in pv.j.result.items[0], false);
  assert.equal(
    (
      await post({
        action: "rely",
        id: plain.j.result.id,
        token: plain.j.result.counterparty_token,
        name: "N",
        firm: "Buyer Co",
        role: "buyer",
      })
    ).status,
    200,
  );
});
