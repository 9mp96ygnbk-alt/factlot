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
