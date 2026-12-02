// fact_package_send and fact_package_status, against a fake exchange (no network).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import {
  configureExchange,
  runTool,
  runToolAsync,
  runWithExchangeCaller,
} from "./index.ts";
import {
  badCaptureDocuments,
  citationProblem,
  cleanActingFor,
  documentFingerprints,
  proofOf,
  relyOnFactSheet,
  relyRequestBody,
} from "./exchange.ts";

afterEach(() => configureExchange({}));

type Json = Record<string, unknown>;
const pages = [
  "Tenant's Proportionate Share is 8.00% of Operating Expenses.\nOperating Expenses shall not include capital expenditures, including the replacement of the roof.",
];
const SHA = "a".repeat(64);

function makePackage(): { pkg: Json; ids: string[] } {
  const v = runTool("doc_verify_facts", {
    document: { pages, sha256: SHA, title: "Synthetic lease" },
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
  const facts = (v.result as { verified: { fact: Json }[] }).verified.map(
    (x) => x.fact,
  );
  assert.equal(facts.length, 2);
  const made = runTool("fact_package_create", {
    facts,
    title: "Synthetic",
    created_at: "2026-11-19T12:00:00Z",
  });
  assert.ok(made.ok);
  return {
    pkg: (made.result as { package: Json }).package,
    ids: facts.map((f) => f.id as string),
  };
}

const baseInput = (pkg: Json, ids: string[]): Json => ({
  package: pkg,
  kind: "expense_reconciliation",
  title: "2025 reconciliation (synthetic)",
  subject: { label: "Suite 400 (synthetic)" },
  from: {
    organisation: "Tenant Co",
    person: "Pat Tenant",
    email: "pat@example.invalid",
  },
  to: {
    organisation: "Landlord Co",
    person: "Lee Landlord",
    email: "lee@example.invalid",
  },
  items: [
    {
      key: "share",
      label: "Tenant's share",
      value: "8.00%",
      position: "accept_theirs",
      their_value: "8.00%",
      fact_ids: [ids[0]],
    },
    {
      key: "roof",
      label: "Roof",
      value: 0,
      unit: "USD",
      position: "state_ours",
      their_value: 20000,
      fact_ids: [ids[1]],
    },
  ],
  approved_by: "Pat Tenant",
  approval_confirmed: true,
});

interface Seen {
  url: string;
  headers: Record<string, string>;
  body: Json;
}
function fakeExchange(
  reply: (b: Json) => { status?: number; json: unknown } | "throw",
  seen: Seen[] = [],
) {
  const f = (async (
    url: string,
    init: { headers: Record<string, string>; body: string },
  ) => {
    const body = JSON.parse(init.body) as Json;
    seen.push({ url, headers: init.headers, body });
    const r = reply(body);
    if (r === "throw") throw new Error("network down");
    return { status: r.status ?? 200, json: async () => r.json };
  }) as unknown as typeof fetch;
  return { f, seen };
}
const sentOk = (sandbox: boolean) => () => ({
  json: {
    ok: true,
    result: {
      id: "11111111-2222-3333-4444-555555555555",
      digest: "d".repeat(64),
      package_root: "r".repeat(64),
      status: "sent",
      sandbox,
      owner_token: "ownertoken1",
      counterparty_token: "countertoken2",
      // As the record answers (contract test): nothing is recorded at sending.
      reliances_recorded: [],
      reliance_note: "nothing is recorded at sending",
      acting_for: null,
    },
  },
});

test("refuses without approval_confirmed or approved_by, and calls nothing", async () => {
  const { pkg, ids } = makePackage();
  const { f, seen } = fakeExchange(sentOk(true));
  configureExchange({ fetch: f });
  for (const patch of [
    { approval_confirmed: false },
    { approved_by: "" },
    { approved_by: undefined },
    { approval_confirmed: undefined },
  ]) {
    const out = await runToolAsync("fact_package_send", {
      ...baseInput(pkg, ids),
      ...patch,
    });
    assert.equal(out.ok, false, JSON.stringify(patch));
  }
  const noConfirm = await runToolAsync("fact_package_send", {
    ...baseInput(pkg, ids),
    approval_confirmed: false,
  });
  assert.ok(
    !noConfirm.ok &&
      /nothing is sent without approval/.test(noConfirm.error.message),
  );
  assert.equal(seen.length, 0);
});

test("refuses a package that fails verification, an unknown fact id, a missing counterparty figure", async () => {
  const { pkg, ids } = makePackage();
  const { f, seen } = fakeExchange(sentOk(true));
  configureExchange({ fetch: f });
  const tampered = structuredClone(pkg) as { facts: Json[] };
  tampered.facts[0]!.value = 0.09;
  const a = await runToolAsync(
    "fact_package_send",
    baseInput(tampered as Json, ids),
  );
  assert.ok(
    !a.ok &&
      a.error.error === "InputError" &&
      /leaf hashes|merkle|digest/i.test(JSON.stringify(a.error.issues)),
  );
  const input = baseInput(pkg, ids) as { items: Json[] };
  input.items[0]!.fact_ids = ["flf_not_in_package"];
  const b = await runToolAsync("fact_package_send", input);
  assert.ok(
    !b.ok && /not a fact in the package/.test(JSON.stringify(b.error.issues)),
  );
  const input2 = baseInput(pkg, ids) as { items: Json[] };
  delete input2.items[1]!.their_value;
  const c = await runToolAsync("fact_package_send", input2);
  assert.ok(
    !c.ok && /counterparty's figure/.test(JSON.stringify(c.error.issues)),
  );
  const same = baseInput(pkg, ids) as { to: Json };
  same.to.organisation = "tenant co";
  const d = await runToolAsync("fact_package_send", same);
  assert.ok(
    !d.ok && /different organisation/.test(JSON.stringify(d.error.issues)),
  );
  assert.equal(seen.length, 0);
});

test("sends through the public endpoint; the token is added only when configured", async () => {
  const { pkg, ids } = makePackage();
  const one = fakeExchange(sentOk(true));
  configureExchange({
    fetch: one.f,
    url: "https://exchange.test/fn",
    siteUrl: "https://site.test/",
  });
  const sandboxOut = await runToolAsync("fact_package_send", {
    ...baseInput(pkg, ids),
    subject: { label: "Suite 400", record_id: "par_87EYYZCFGTZEB" },
  });
  assert.ok(sandboxOut.ok);
  const r = sandboxOut.result as Json;
  assert.equal(one.seen[0]!.url, "https://exchange.test/fn");
  assert.equal(one.seen[0]!.headers.authorization, undefined);
  assert.equal(one.seen[0]!.body.action, "send");
  assert.equal(one.seen[0]!.body.approval_confirmed, true);
  assert.deepEqual(
    (one.seen[0]!.body.subject as Json).ref,
    "par_87EYYZCFGTZEB",
  );
  assert.equal(r.recorded_as, "sandbox");
  assert.equal(
    r.link_for_counterparty,
    "https://site.test/#/r/11111111-2222-3333-4444-555555555555/countertoken2",
  );
  assert.equal(
    r.status_link_for_sender,
    "https://site.test/#/r/11111111-2222-3333-4444-555555555555/ownertoken1",
  );
  assert.deepEqual((r.recorded as Json).items_awaiting_answer, ["roof"]);
  assert.equal((r.recorded as Json).counts_in_the_measure, false);
  assert.equal(r.test_mode, true);

  // A token without a known account is still a test: the token is not forwarded.
  const noAcct = fakeExchange(sentOk(true));
  configureExchange({ fetch: noAcct.f, token: "cre_testtoken" });
  const t = await runToolAsync("fact_package_send", baseInput(pkg, ids));
  assert.ok(t.ok);
  assert.equal(noAcct.seen[0]!.headers.authorization, undefined);
  assert.equal(noAcct.seen[0]!.body.sender_account, undefined);
  assert.equal((t.result as Json).test_mode, true);
  assert.match(
    (t.result as Json).message as string,
    /^TEST MODE: .*no full FactLot account key came with the call, and a full FactLot account key .* is needed to send for real/,
  );
  // Nothing at all is forwarded: no Authorization header, no sender account.
  assert.equal(noAcct.seen[0]!.body.sender_account, undefined);

  // A guest key: the host gives no account and its reason; the token is not forwarded.
  const guest = fakeExchange(sentOk(true));
  configureExchange({ fetch: guest.f, token: "cre_testtoken" });
  const g = await runWithExchangeCaller(
    { testReason: "the call came with a guest key" },
    () => runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(g.ok);
  assert.equal(guest.seen[0]!.headers.authorization, undefined);
  assert.equal(guest.seen[0]!.body.sender_account, undefined);
  assert.equal((g.result as Json).recorded_as, "sandbox");
  assert.match(
    (g.result as Json).message as string,
    /^TEST MODE: .*because the call came with a guest key\. The counterparty can still open the link and answer\.$/,
  );

  // An account without the application token (local or self-hosted) is a test too.
  const noTok = fakeExchange(sentOk(true));
  configureExchange({ fetch: noTok.f });
  const u = await runWithExchangeCaller({ accountId: "acct_abc12345" }, () =>
    runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(u.ok);
  assert.equal(noTok.seen[0]!.headers.authorization, undefined);
  assert.equal(noTok.seen[0]!.body.sender_account, undefined);
  assert.match(
    (u.result as Json).message as string,
    /^TEST MODE: .*not connected to the hosted FactLot record/,
  );

  // Token and account together: forwarded, and the answer says it was for real.
  const real = fakeExchange(sentOk(false));
  configureExchange({ fetch: real.f, token: "cre_testtoken" });
  const realOut = await runWithExchangeCaller(
    { accountId: "acct_abc12345" },
    () => runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(realOut.ok);
  assert.equal(real.seen[0]!.headers.authorization, "Bearer cre_testtoken");
  assert.equal(real.seen[0]!.body.sender_account, "acct_abc12345");
  const rr = realOut.result as Json;
  assert.equal(rr.recorded_as, "real");
  assert.equal(rr.test_mode, false);
  assert.match(
    rr.message as string,
    /^SENT FOR REAL: nothing is recorded as relied on yet \(nothing is recorded at sending\)/,
  );
  assert.equal((rr.recorded as Json).reliances_recorded, 0);
  assert.ok(!JSON.stringify(rr).includes("cre_testtoken"));
});

test("platform refusals are input errors; an unreachable or failing platform is ExchangeUnavailable", async () => {
  const { pkg, ids } = makePackage();
  configureExchange({
    fetch: fakeExchange(() => ({
      status: 400,
      json: {
        ok: false,
        error: "the two parties must be different organisations",
      },
    })).f,
  });
  const a = await runToolAsync("fact_package_send", baseInput(pkg, ids));
  assert.ok(
    !a.ok &&
      a.error.error === "InputError" &&
      /different organisations/.test(a.error.message),
  );
  configureExchange({ fetch: fakeExchange(() => "throw").f });
  const b = await runToolAsync("fact_package_send", baseInput(pkg, ids));
  assert.ok(
    !b.ok &&
      b.error.error === "ExchangeUnavailable" &&
      /nothing was sent/.test(b.error.message),
  );
  configureExchange({
    fetch: fakeExchange(() => ({
      status: 500,
      json: { ok: false, error: "something went wrong" },
    })).f,
  });
  const c = await runToolAsync("fact_package_send", baseInput(pkg, ids));
  assert.ok(!c.ok && c.error.error === "ExchangeUnavailable");
});

test("fact_package_status reads the sender's link and summarises the answers", async () => {
  const view = {
    ok: true,
    result: {
      id: "11111111-2222-3333-4444-555555555555",
      title: "T",
      status: "disputed",
      sandbox: true,
      to: { organisation: "Landlord Co" },
      package_root: "r",
      integrity: "ok",
      responded_at: "2026-11-19T00:00:00Z",
      reliances: [],
      items: [
        {
          key: "share",
          label: "Share",
          position: "accept_theirs",
          value: "8%",
          their_value: "8%",
          response: null,
        },
        {
          key: "roof",
          label: "Roof",
          position: "state_ours",
          value: 0,
          their_value: 20000,
          response: {
            decision: "confirm",
            note: null,
            responded_by_name: "Lee",
            responded_at: "x",
          },
        },
        {
          key: "fee",
          label: "Fee",
          position: "state_ours",
          value: 1,
          their_value: 2,
          response: {
            decision: "dispute",
            note: "amended",
            responded_by_name: "Lee",
            responded_at: "x",
          },
        },
        {
          key: "late",
          label: "Late",
          position: "state_ours",
          value: 1,
          their_value: 2,
          response: null,
        },
      ],
    },
  };
  const { f, seen } = fakeExchange(() => ({ json: view }));
  configureExchange({ fetch: f, token: "cre_must_not_be_sent" });
  const out = await runToolAsync("fact_package_status", {
    status_link:
      "https://site.test/#/r/11111111-2222-3333-4444-555555555555/ownertoken1",
  });
  assert.ok(out.ok);
  const r = out.result as Json;
  assert.equal(r.agreed, 1);
  assert.equal(r.disputed, 1);
  assert.equal(r.awaiting_answer, 1);
  assert.deepEqual(seen[0]!.body, {
    action: "status",
    id: "11111111-2222-3333-4444-555555555555",
    token: "ownertoken1",
  });
  assert.equal(
    seen[0]!.headers.authorization,
    undefined,
    "status is read with the link only",
  );
  const bad = await runToolAsync("fact_package_status", {
    status_link: "https://site.test/nope",
  });
  assert.ok(!bad.ok && bad.error.error === "InputError");
  const none = await runToolAsync("fact_package_status", {});
  assert.ok(!none.ok);
});

test("fact_package_status returns the signer, the signature record and each relying-party link", async () => {
  const hash = "d".repeat(64);
  const view = {
    ok: true,
    result: {
      id: "11111111-2222-3333-4444-555555555555",
      title: "T",
      status: "confirmed",
      sandbox: true,
      to: { organisation: "Tenant Co" },
      package_root: "r",
      integrity: "ok",
      responded_at: "2026-11-19T00:00:00Z",
      reliances: [],
      items: [],
      signature: {
        signed: true,
        signer_name: "Tess Tenant",
        signer_title: "Controller",
        signer_organisation: "Tenant Co",
        signed_at: "2026-11-19T10:00:00.000Z",
        signed_line:
          "Signed electronically by Tess Tenant, Controller, November 19, 2026",
        consent_version: "v1",
        consent_text: "text",
        content_sha256: hash,
        content_check: "unchanged",
        ip: "must not pass through",
      },
      links: [
        {
          link: 1,
          label: "Lender",
          first_opened_at: "2026-11-19T11:00:00Z",
          last_opened_at: "2026-11-19T12:00:00Z",
          open_count: 3,
          reliance: [
            {
              name: "Rae",
              firm: "Bank Co",
              role: "lender",
              statements_disputed: ["S06"],
            },
          ],
        },
      ],
    },
  };
  const { f } = fakeExchange(() => ({ json: view }));
  configureExchange({ fetch: f });
  const out = await runToolAsync("fact_package_status", {
    status_link:
      "https://site.test/#/r/11111111-2222-3333-4444-555555555555/ownertoken1",
  });
  assert.ok(out.ok);
  const r = out.result as Json;
  const sg = r.signature as Json;
  assert.equal(sg.signer_title, "Controller");
  assert.equal(sg.content_sha256, hash);
  assert.equal(sg.content_check, "unchanged");
  assert.equal(sg.ip, undefined, "no address passes through");
  const l = (r.links as Json[])[0]!;
  assert.equal(l.open_count, 3);
  assert.equal(l.first_opened_at, "2026-11-19T11:00:00Z");
  // A package answered before signing says so.
  const old = {
    ok: true,
    result: {
      ...view.result,
      signature: { signed: false, answered_without_signature: true },
    },
  };
  const { f: f2 } = fakeExchange(() => ({ json: old }));
  configureExchange({ fetch: f2 });
  const o2 = await runToolAsync("fact_package_status", {
    status_link:
      "https://site.test/#/r/11111111-2222-3333-4444-555555555555/ownertoken1",
  });
  assert.ok(o2.ok);
  assert.deepEqual((o2.result as Json).signature, {
    signed: false,
    answered_without_signature: true,
    signature_required: false,
  });
});

test("fact_package_send and fact_package_status need runToolAsync; runTool says so", () => {
  const { pkg, ids } = makePackage();
  const a = runTool("fact_package_send", baseInput(pkg, ids));
  assert.ok(!a.ok && /call runToolAsync/.test(a.error.message));
  const b = runTool("fact_package_status", { package_id: "x", token: "y" });
  assert.ok(!b.ok && /call runToolAsync/.test(b.error.message));
});

// --- acting for a named party ----------------------------------------------------------------------

const PKG_ID = "11111111-2222-3333-4444-555555555555";
const statusLink = `https://site.test/#/r/${PKG_ID}/ownertoken1`;
const statusView = {
  ok: true,
  result: {
    id: PKG_ID,
    title: "T",
    status: "sent",
    sandbox: false,
    to: { organisation: "Landlord Co" },
    package_root: "r",
    integrity: "ok",
    responded_at: null,
    reliances: [],
    items: [],
  },
};
function memoryStore() {
  const m = new Map<string, { organisation: string; role: string }>();
  return {
    m,
    store: {
      put: async (id: string, v: { organisation: string; role: string }) => {
        m.set(id, v);
      },
      get: async (id: string) => m.get(id),
    },
  };
}
const AGENT = { organisation: "Agent Services Co", role: "property_manager" };

test("a key marked as acting for a party: the package records it, and fact_package_status shows it", async () => {
  const { pkg, ids } = makePackage();
  const { f, seen } = fakeExchange((b) =>
    b.action === "status" ? { json: statusView } : sentOk(false)(),
  );
  configureExchange({ fetch: f, token: "cre_app" });
  const { m, store } = memoryStore();
  const caller = {
    accountId: "acct_x",
    actingFor: AGENT,
    actingForStore: store,
  };
  const sent = await runWithExchangeCaller(caller, () =>
    runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(sent.ok, JSON.stringify(sent));
  const r = sent.result as Json;
  assert.deepEqual((r.acting_for as Json).organisation, AGENT.organisation);
  assert.equal((r.acting_for as Json).role, AGENT.role);
  assert.equal((r.acting_for as Json).recorded, true);
  assert.deepEqual(seen[0]!.body.acting_for, AGENT);
  assert.deepEqual(m.get(PKG_ID), AGENT);
  // Status, read by anyone holding the link (even a call with no marked key), shows who the agent acts for.
  const st = await runWithExchangeCaller({ actingForStore: store }, () =>
    runToolAsync("fact_package_status", { status_link: statusLink }),
  );
  assert.ok(st.ok);
  assert.deepEqual((st.result as Json).acting_for, AGENT);
});

test("a key without the mark behaves as before: nothing about a party in the request, the answer or the status", async () => {
  const { pkg, ids } = makePackage();
  const { f, seen } = fakeExchange((b) =>
    b.action === "status" ? { json: statusView } : sentOk(false)(),
  );
  configureExchange({ fetch: f, token: "cre_app" });
  const { m, store } = memoryStore();
  const sent = await runWithExchangeCaller(
    { accountId: "acct_x", actingForStore: store },
    () => runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(sent.ok);
  assert.ok(!("acting_for" in (sent.result as Json)));
  assert.ok(!("acting_for" in seen[0]!.body));
  assert.equal(m.size, 0);
  const st = await runWithExchangeCaller({ actingForStore: store }, () =>
    runToolAsync("fact_package_status", { status_link: statusLink }),
  );
  assert.ok(st.ok);
  assert.ok(!("acting_for" in (st.result as Json)));
  // No caller at all (a local call): the same.
  const local = await runToolAsync("fact_package_send", baseInput(pkg, ids));
  assert.ok(local.ok && !("acting_for" in (local.result as Json)));
});

test("a caller cannot claim to act for a party by typing it in the request", async () => {
  const { pkg, ids } = makePackage();
  const { f, seen } = fakeExchange(sentOk(false));
  configureExchange({ fetch: f, token: "cre_app" });
  const claim = { organisation: "Someone Else LLC", role: "attorney" };
  const typed = {
    ...baseInput(pkg, ids),
    acting_for: claim,
    actingFor: claim,
    from: {
      ...(baseInput(pkg, ids).from as Json),
      acting_for: claim,
    },
  };
  // Unmarked key: the claim is not recorded anywhere (it is refused or ignored, never kept).
  const { m, store } = memoryStore();
  const a = await runWithExchangeCaller(
    { accountId: "acct_x", actingForStore: store },
    () => runToolAsync("fact_package_send", typed),
  );
  if (a.ok) assert.ok(!("acting_for" in (a.result as Json)));
  for (const s of seen)
    assert.ok(!JSON.stringify(s.body).includes("Someone Else"));
  assert.equal(m.size, 0);
  // Marked key: the key's own mark is recorded, never the typed one.
  const b = await runWithExchangeCaller(
    { accountId: "acct_x", actingFor: AGENT, actingForStore: store },
    () => runToolAsync("fact_package_send", typed),
  );
  if (b.ok) {
    assert.equal(
      ((b.result as Json).acting_for as Json).organisation,
      AGENT.organisation,
    );
  }
  for (const s of seen)
    assert.ok(!JSON.stringify(s.body).includes("Someone Else"));
  assert.ok(
    [...m.values()].every((v) => v.organisation === AGENT.organisation),
  );
  // A mark that is not an organisation and a role (a host's mistake) is dropped, not shown.
  const c = await runWithExchangeCaller(
    {
      accountId: "acct_x",
      actingFor: { organisation: "", role: "x" } as never,
      actingForStore: store,
    },
    () => runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(c.ok && !("acting_for" in (c.result as Json)));
});

// --- fact_sheet and fact_package_respond ----------------------------------------------------------

const ID = "11111111-2222-3333-4444-555555555555";
const COUNTER_LINK = `https://site.test/#/r/${ID}/countertoken2`;
const sheetInput = (pkg: Json, ids: string[]): Json => ({
  package: pkg,
  kind: "fact_sheet",
  title: "Fact sheet (synthetic)",
  subject: { label: "Suite 400 (synthetic)" },
  from: { organisation: "Broker Co", person: "Bo Broker" },
  to: { organisation: "Prospect Co", person: "Pat Prospect" },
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
  approved_by: "Bo Broker",
  approval_confirmed: true,
});
const sheetSent = (sandbox: boolean) => () => ({
  json: {
    ok: true,
    result: {
      id: ID,
      digest: "d".repeat(64),
      package_root: "r".repeat(64),
      status: "sent",
      sandbox,
      owner_token: "ownertoken1",
      counterparty_token: "countertoken2",
      relier_tokens: [{ label: "Lender Co", token: "reliertoken3" }],
      reliances_recorded: [],
    },
  },
});

test("fact_sheet: sent with state_ours items and no their_value; relying parties get their own links; no answer awaited", async () => {
  const { pkg, ids } = makePackage();
  const x = fakeExchange(sheetSent(true));
  configureExchange({ fetch: x.f, siteUrl: "https://site.test" });
  const o = await runToolAsync("fact_package_send", sheetInput(pkg, ids));
  assert.ok(o.ok, JSON.stringify(o));
  const body = x.seen[0]!.body;
  assert.equal(body.kind, "fact_sheet");
  assert.deepEqual(body.relying_parties, ["Lender Co"]);
  assert.equal(body.linked_estoppels, undefined);
  const r = o.result as Json;
  assert.equal(r.test_mode, true);
  assert.deepEqual(r.links_for_relying_parties, [
    { label: "Lender Co", link: `https://site.test/#/r/${ID}/reliertoken3` },
  ]);
  assert.deepEqual((r.recorded as Json).items_awaiting_answer, []);
  assert.match(r.message as string, /can still open the link and read it/);
  assert.match(r.note as string, /Nobody answers a fact sheet/);
});

test("fact_sheet: refusals say what to change", async () => {
  const { pkg, ids } = makePackage();
  const x = fakeExchange(sheetSent(true));
  configureExchange({ fetch: x.f });
  const accept = sheetInput(pkg, ids);
  (accept.items as Json[])[0]!.position = "accept_theirs";
  const noFact = sheetInput(pkg, ids);
  (noFact.items as Json[])[0]!.fact_ids = [];
  const est = sheetInput(pkg, ids);
  (est.items as Json[])[0]!.text = "A statement";
  const noSource = sheetInput(
    {
      ...pkg,
      facts: (pkg.facts as Json[]).map((f) => ({
        ...f,
        provenance: { ...(f.provenance as Json), sources: [] },
      })),
    },
    ids,
  );
  for (const [input, path] of [
    [accept, "items.0.position"],
    [noFact, "items.0.fact_ids"],
    [est, "items.0"],
  ] as const) {
    const o = await runToolAsync("fact_package_send", input);
    assert.equal(o.ok, false);
    assert.ok(
      (o as { error: { issues: { path: string }[] } }).error.issues.some(
        (i) => i.path === path,
      ),
      path,
    );
  }
  // A source-less fact is refused (the integrity check or the citation check); nothing is sent.
  assert.equal((await runToolAsync("fact_package_send", noSource)).ok, false);
  assert.equal(x.seen.length, 0);
  // relying_parties on the other kinds stay refused.
  const other = { ...baseInput(pkg, ids), relying_parties: ["Lender Co"] };
  const o = await runToolAsync("fact_package_send", other);
  assert.equal(o.ok, false);
});

test("fact_package_status shows who has relied on which item of a fact sheet", async () => {
  const x = fakeExchange(() => ({
    json: {
      ok: true,
      result: {
        id: ID,
        kind: "fact_sheet",
        title: "Fact sheet",
        status: "sent",
        sandbox: false,
        to: { organisation: "Prospect Co" },
        package_root: "r".repeat(64),
        integrity: "ok",
        items: [
          {
            key: "share",
            label: "Share",
            value: "8.00%",
            position: "state_ours",
          },
          { key: "roof", label: "Roof", value: "yes", position: "state_ours" },
        ],
        reliances: [
          {
            item_key: "share@abcdef1234",
            relied_by: "Lender Co",
            recorded_at: "2026-11-26T12:00:00Z",
          },
        ],
        links: [
          {
            link: 1,
            label: "Lender Co",
            reliance: [
              {
                name: "Lee Lender",
                firm: "Lender Co",
                role: "lender",
                at: "2026-11-26T12:00:00Z",
                statements: ["share"],
              },
            ],
          },
        ],
      },
    },
  }));
  configureExchange({ fetch: x.f });
  const o = await runToolAsync("fact_package_status", {
    status_link: `https://site.test/#/r/${ID}/ownertoken1`,
  });
  assert.ok(o.ok, JSON.stringify(o));
  const r = o.result as Json;
  const items = r.items as Json[];
  assert.deepEqual(items[0]!.relied_by, [
    {
      firm: "Lender Co",
      name: "Lee Lender",
      role: "lender",
      at: "2026-11-26T12:00:00Z",
    },
  ]);
  assert.deepEqual(items[1]!.relied_by, []);
  assert.deepEqual(items[0]!.answer, { decision: "asserted_by_sender" });
  assert.equal(r.items_relied_on, 1);
  assert.equal(r.items_not_yet_relied_on, 1);
  assert.equal(r.awaiting_answer, 0);
  assert.equal(r.kind, "fact_sheet");
});

const incoming = (over: Json = {}) => ({
  ok: true,
  result: {
    role: "counterparty",
    id: ID,
    kind: "expense_reconciliation",
    status: "sent",
    sandbox: true,
    identity: { verified: false },
    items: [
      {
        key: "share",
        label: "Share",
        position: "accept_theirs",
        value: "8.00%",
      },
      { key: "roof", label: "Roof", position: "state_ours", value: 0 },
      { key: "fee", label: "Fee", position: "state_ours", value: 100 },
    ],
    ...over,
  },
});
const answers = (): Json => ({
  link: COUNTER_LINK,
  decisions: [
    { key: "roof", decision: "agree" },
    {
      key: "fee",
      decision: "dispute",
      own_value: 250,
      note: "The lease allows more.",
    },
  ],
  responded_by_name: "Lee Landlord",
  responded_by_org: "Landlord Co",
  approval_confirmed: true,
});
const respondFake = (
  get: Json,
  respondReply?: { status?: number; json: unknown },
) =>
  fakeExchange((b) =>
    b.action === "get"
      ? { json: get }
      : b.action === "respond"
        ? (respondReply ?? {
            json: {
              ok: true,
              result: {
                status: "disputed",
                agreed: 1,
                disputes: 1,
                reliances_recorded: [],
              },
            },
          })
        : { json: { ok: true, result: { requested: true, verified: true } } },
  );

test("fact_package_respond: reads the package, sends one decision per stated item, in test mode for a test package", async () => {
  const x = respondFake(incoming());
  configureExchange({ fetch: x.f });
  const o = await runToolAsync("fact_package_respond", answers());
  assert.ok(o.ok, JSON.stringify(o));
  assert.deepEqual(
    x.seen.map((s) => s.body.action),
    ["get", "respond"],
  );
  assert.equal(x.seen[0]!.body.count, false);
  assert.deepEqual(x.seen[1]!.body, {
    action: "respond",
    id: ID,
    token: "countertoken2",
    responded_by_name: "Lee Landlord",
    responded_by_org: "Landlord Co",
    decisions: [
      { key: "roof", decision: "agree" },
      {
        key: "fee",
        decision: "dispute",
        // The record keeps own_value for an estoppel only: the figure is in the note, and own_value is not sent.
        note: "The lease allows more. Our figure: 250.",
      },
    ],
  });
  const r = o.result as Json;
  assert.equal(r.answered, true);
  assert.equal(r.test_mode, true);
  assert.equal(r.recorded_as, "sandbox");
  assert.equal(r.agreed, 1);
  assert.equal(r.disputed, 1);
  assert.match(r.message as string, /^TEST MODE: /);
});

test("fact_package_respond: never decides for the caller; every refusal is listed and nothing is sent", async () => {
  const x = respondFake(incoming());
  configureExchange({ fetch: x.f });
  const refuse = async (input: Json) => {
    const o = await runToolAsync("fact_package_respond", input);
    assert.equal(o.ok, false);
    return (o as { error: { issues: { path: string; message: string }[] } })
      .error.issues;
  };
  // Not approved.
  assert.ok(
    (await refuse({ ...answers(), approval_confirmed: false })).some(
      (i) => i.path === "approval_confirmed",
    ),
  );
  // A dispute without a figure, a note, or with neither.
  const noFig = answers();
  delete (noFig.decisions as Json[])[1]!.own_value;
  assert.ok(
    (await refuse(noFig)).some((i) => i.path === "decisions.1.own_value"),
  );
  const noNote = answers();
  delete (noNote.decisions as Json[])[1]!.note;
  assert.ok((await refuse(noNote)).some((i) => i.path === "decisions.1.note"));
  // An agreement with a different figure is a dispute.
  const agreeFig = answers();
  (agreeFig.decisions as Json[])[0]!.own_value = 5;
  assert.ok(
    (await refuse(agreeFig)).some((i) => i.path === "decisions.0.own_value"),
  );
  // A bad link.
  assert.ok(
    (await refuse({ ...answers(), link: "https://x.test/nope" })).some(
      (i) => i.path === "link",
    ),
  );
  assert.equal(x.seen.length, 0);
  // A missing item (read from the package), an unknown key.
  const missing = answers();
  (missing.decisions as Json[]).pop();
  const a = await refuse(missing);
  assert.ok(
    a.some(
      (i) =>
        i.path === "decisions" && /no decision for item fee/.test(i.message),
    ),
  );
  const unknown = answers();
  (unknown.decisions as Json[]).push({ key: "nope", decision: "agree" });
  assert.ok((await refuse(unknown)).some((i) => i.path === "decisions.2.key"));
  assert.ok(x.seen.every((s) => s.body.action === "get"));
});

test("fact_package_respond: an estoppel, a rent roll, a fact sheet, a sender's link and an answered package are refused with where to go", async () => {
  for (const [over, re] of [
    [{ kind: "estoppel" }, /signed by the tenant's signer .*web page/],
    [{ kind: "rent_roll" }, /rent roll has no answer step/],
    [{ kind: "fact_sheet" }, /fact sheet has no answer step/],
    [{ role: "owner" }, /only the link sent to the receiving party/],
    [{ status: "confirmed" }, /already confirmed/],
  ] as const) {
    const x = respondFake(incoming(over));
    configureExchange({ fetch: x.f });
    const o = await runToolAsync("fact_package_respond", answers());
    assert.equal(o.ok, false);
    assert.match(JSON.stringify((o as { error: unknown }).error), re);
    assert.ok(x.seen.every((s) => s.body.action === "get"));
  }
});

test("fact_package_respond: a package sent for real is answered only with a key that may send real packages", async () => {
  const real = incoming({ sandbox: false });
  const x = respondFake(real, {
    json: {
      ok: true,
      result: {
        status: "disputed",
        agreed: 1,
        disputes: 1,
        reliances_recorded: [{ item: "roof", reliance_id: 9 }],
      },
    },
  });
  configureExchange({ fetch: x.f });
  const refused = await runToolAsync("fact_package_respond", answers());
  assert.equal(refused.ok, false);
  assert.match(
    JSON.stringify((refused as { error: unknown }).error),
    /sent for real.*full FactLot account key/,
  );
  assert.deepEqual(
    x.seen.map((s) => s.body.action),
    ["get"],
  );
  // With the application token and an account, as fact_package_send needs.
  configureExchange({ fetch: x.f, token: "cre_testtoken" });
  const o = await runWithExchangeCaller({ accountId: "acct_1" }, () =>
    runToolAsync("fact_package_respond", answers()),
  );
  assert.ok(o.ok, JSON.stringify(o));
  const r = o.result as Json;
  assert.equal(r.recorded_as, "real");
  assert.equal(r.test_mode, false);
  assert.equal(r.reliances_recorded, 1);
  assert.match(r.message as string, /^ANSWERED FOR REAL: /);
  // The token is never forwarded on an answer.
  assert.ok(x.seen.every((s) => s.headers.authorization === undefined));
});

test("fact_package_respond: the one-time code step (email, then code) and the record's request for it", async () => {
  const real = incoming({ sandbox: false });
  const identity = {
    json: {
      ok: false,
      error: "confirm your email address first: ask for a code, then enter it",
    },
    status: 403,
  };
  const x = respondFake(real, identity);
  configureExchange({ fetch: x.f, token: "cre_testtoken" });
  const caller = { accountId: "acct_1" };
  // The record asks for the code: the error says what to do.
  const asked = await runWithExchangeCaller(caller, () =>
    runToolAsync("fact_package_respond", answers()),
  );
  assert.equal(asked.ok, false);
  const issues = (asked as { error: { issues: { path: string }[] } }).error
    .issues;
  assert.equal(issues[0]!.path, "email");
  // email: a code is requested, nothing is answered.
  const requested = await runWithExchangeCaller(caller, () =>
    runToolAsync("fact_package_respond", {
      ...answers(),
      email: "lee@example.invalid",
    }),
  );
  assert.ok(requested.ok, JSON.stringify(requested));
  assert.equal((requested.result as Json).answered, false);
  assert.equal((requested.result as Json).code_requested, true);
  const rc = x.seen.find((s) => s.body.action === "request_code")!;
  assert.deepEqual(rc.body, {
    action: "request_code",
    id: ID,
    token: "countertoken2",
    email: "lee@example.invalid",
  });
  // code: it is verified, then the answer is sent in the same call.
  const before = x.seen.length;
  await runWithExchangeCaller(caller, () =>
    runToolAsync("fact_package_respond", { ...answers(), code: "123456" }),
  );
  const after = x.seen.slice(before).map((s) => s.body.action);
  assert.deepEqual(after, ["get", "verify_code", "respond"]);
  assert.deepEqual(x.seen[before + 1]!.body, {
    action: "verify_code",
    id: ID,
    token: "countertoken2",
    code: "123456",
  });
  // Both at once is refused.
  const both = await runToolAsync("fact_package_respond", {
    ...answers(),
    email: "a@example.invalid",
    code: "1",
  });
  assert.equal(both.ok, false);
});

// --- what the FactLot record requires (found by the contract test, scripts/e2e/contract) ----------------

test("acting_for: the record's own answer says whether it stored the mark; without the record's token the mark is not sent", async () => {
  const { pkg, ids } = makePackage();
  // With the token and an account: sent, and the record returns it (no host store needed).
  const stored = fakeExchange((b) => {
    const r = sentOk(false)();
    (r.json.result as Json).acting_for = b.acting_for ?? null;
    return r;
  });
  configureExchange({ fetch: stored.f, token: "cre_app" });
  const a = await runWithExchangeCaller(
    { accountId: "acct_x", actingFor: AGENT },
    () => runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(a.ok, JSON.stringify(a));
  const af = (a.result as Json).acting_for as Json;
  assert.equal(af.recorded, true);
  assert.equal(af.recorded_by_record, true);
  assert.match(af.note as string, /The FactLot record stored/);
  // No account (a test send): the token is not forwarded, so the mark is not sent and nothing claims it was stored.
  const test = fakeExchange(sentOk(true));
  configureExchange({ fetch: test.f, token: "cre_app" });
  const b = await runWithExchangeCaller({ actingFor: AGENT }, () =>
    runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(b.ok);
  assert.ok(!("acting_for" in test.seen[0]!.body));
  const bf = (b.result as Json).acting_for as Json;
  assert.equal(bf.recorded, false);
  assert.equal(bf.recorded_by_record, false);
});

test("acting_for: a mark the record would refuse (an email address, one character, a long free-text role) is not a mark", () => {
  assert.deepEqual(cleanActingFor(AGENT), AGENT);
  for (const bad of [
    { organisation: "agent@example.invalid", role: "broker" },
    { organisation: "A", role: "broker" },
    { organisation: " Padded Co", role: "broker" },
    { organisation: "Agent Co", role: "x".repeat(61) },
    { organisation: "Agent Co", role: "agent (Dallas)" },
  ])
    assert.equal(cleanActingFor(bad), undefined, JSON.stringify(bad));
});

test("acting_for: control, format, line and paragraph separator characters (Cc, Cf, Zl, Zp) are not a mark", () => {
  for (const ch of [
    "\u0085",
    "\u009b",
    "\u200b",
    "\u202e",
    "\u2028",
    "\u2029",
    "\ufeff",
  ])
    assert.equal(
      cleanActingFor({ organisation: `Agent${ch}Co`, role: "broker" }),
      undefined,
      `U+${ch.charCodeAt(0).toString(16)}`,
    );
});

const pubFact = (section?: string): Json => ({
  id: "pub1",
  predicate: "parcel.market_value",
  value: 1000000,
  provenance: {
    method: "public_record",
    sources: [
      {
        document_id: `fl:document:sha256-${"c".repeat(64)}`,
        title: "Roll (record load 1)",
        ...(section ? { section } : {}),
      },
    ],
  },
});

test("citationProblem: a fact sheet refuses an inferred fact, even one with a quote and page", () => {
  const docs = new Set(["doc:a"]);
  const inferred: Json = {
    provenance: {
      method: "inferred",
      sources: [{ document_id: "doc:a", page: 2, quote: "Rent is $10." }],
    },
  };
  assert.match(citationProblem(inferred, docs, true)!, /inferred/);
});

test("fact_sheet sent for real: the answer says only what FactLot checked", async () => {
  const { pkg, ids } = makePackage();
  const x = fakeExchange(sheetSent(false));
  configureExchange({ fetch: x.f, siteUrl: "https://site.test" });
  const o = await runWithExchangeCaller({ accountId: "acct_1" }, () =>
    runToolAsync("fact_package_send", sheetInput(pkg, ids)),
  );
  assert.ok(o.ok, JSON.stringify(o));
  const m = (o.result as Json).message as string;
  assert.match(m, /^SENT FOR REAL: the fact sheet/);
  assert.doesNotMatch(m, /rests on a quoted source/);
  assert.match(m, /did not read the documents/);
});

test("citationProblem: the record's rule for what proves a fact", () => {
  const docs = new Set([`fl:document:sha256-${"c".repeat(64)}`, "doc:a"]);
  const quoted: Json = {
    provenance: {
      method: "extracted",
      sources: [{ document_id: "doc:a", page: 2, quote: "Rent is $10." }],
    },
  };
  assert.equal(citationProblem(quoted, docs, false), undefined);
  assert.equal(citationProblem(quoted, docs, true), undefined);
  // A public-record fact: its row in the capture proves it on a fact sheet only.
  assert.equal(citationProblem(pubFact("row 12"), docs, true), undefined);
  assert.equal(citationProblem(pubFact("line 2"), docs, true), undefined);
  assert.match(
    citationProblem(pubFact("row 12"), docs, false)!,
    /quote and a page/,
  );
  assert.match(citationProblem(pubFact(), docs, true)!, /row or line/);
  assert.match(
    citationProblem(pubFact("somewhere"), docs, true)!,
    /row or line/,
  );
  // An extracted fact never gets the row exemption, and every source's document needs a fingerprint.
  const rowOnly: Json = {
    provenance: {
      method: "extracted",
      sources: [{ document_id: "doc:a", section: "row 3" }],
    },
  };
  assert.match(citationProblem(rowOnly, docs, true)!, /row or line/);
  assert.match(
    citationProblem(quoted, new Set(), false)!,
    /no SHA-256 fingerprint/,
  );
  assert.match(
    citationProblem({ provenance: { sources: [] } }, docs, true)!,
    /no source/,
  );
});

test("documentFingerprints: a document's own sha256, or a fl:document:sha256- id", () => {
  const fp = documentFingerprints({
    documents: [
      { document_id: "doc:a", sha256: "a".repeat(64) },
      { document_id: `fl:document:sha256-${"b".repeat(64)}` },
      { document_id: "doc:none" },
    ],
  });
  assert.deepEqual(
    [...fp].sort(),
    [`fl:document:sha256-${"b".repeat(64)}`, "doc:a"].sort(),
  );
});

test("fact_package_send refuses, before any call, an item whose fact does not carry its proof", async () => {
  const { pkg, ids } = makePackage();
  const { f, seen } = fakeExchange(sentOk(true));
  configureExchange({ fetch: f });
  // Strip the quote from the first fact: the package no longer verifies as the same package, so build one.
  const facts = (pkg.facts as Json[]).map((x) =>
    x.id === ids[0]
      ? {
          ...x,
          provenance: {
            ...(x.provenance as Json),
            sources: ((x.provenance as Json).sources as Json[]).map((s) => ({
              ...s,
              quote: undefined,
            })),
          },
        }
      : x,
  );
  const made = runTool("fact_package_create", {
    facts,
    title: "No quote",
    created_at: "2026-11-19T12:00:00Z",
  });
  if (!made.ok) return; // fact_package_create itself refuses a fact without its quote: nothing to send.
  const o = await runToolAsync(
    "fact_package_send",
    baseInput((made.result as Json).package as Json, ids),
  );
  assert.equal(o.ok, false);
  assert.match(JSON.stringify(o), /quote and a page/);
  assert.equal(seen.length, 0);
});

test("citationProblem: the shared vectors (spec/vectors/fact_sheet_citation.json), as the Python mirror runs them", () => {
  const spec = JSON.parse(
    readFileSync(
      new URL(
        "../../../spec/vectors/fact_sheet_citation.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as {
    cases: {
      name: string;
      fact: Record<string, unknown>;
      documents: Record<string, unknown>[];
      accepted: boolean;
    }[];
  };
  assert.equal(spec.cases.length, 14);
  for (const c of spec.cases) {
    const pkgLike = { documents: c.documents };
    const problem = citationProblem(
      c.fact,
      documentFingerprints(pkgLike),
      true,
      badCaptureDocuments(pkgLike),
    );
    assert.equal(problem === undefined, c.accepted, `${c.name}: ${problem}`);
  }
});

test("acting_for: recorded_by_record is true only when the mark was forwarded; the note gives the reason it was not stored", async () => {
  const { pkg, ids } = makePackage();
  // (a) A test send (no account): the mark is not forwarded; a record answer that carries one anyway is not "recorded".
  const echoed = fakeExchange(() => {
    const r = sentOk(true)();
    (r.json.result as Json).acting_for = AGENT;
    return r;
  });
  configureExchange({ fetch: echoed.f, token: "cre_app" });
  const a = await runWithExchangeCaller({ actingFor: AGENT }, () =>
    runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(a.ok);
  assert.ok(!("acting_for" in echoed.seen[0]!.body));
  const af = (a.result as Json).acting_for as Json;
  assert.equal(af.recorded_by_record, false);
  assert.equal(af.recorded, false);
  assert.match(af.note as string, /not sent to the FactLot record/);
  // (b) A real send where the record drops the mark: the reason is the record's answer, not "a package sent for real".
  const dropped = fakeExchange(() => {
    const r = sentOk(false)();
    (r.json.result as Json).acting_for = null;
    return r;
  });
  configureExchange({ fetch: dropped.f, token: "cre_app" });
  const b = await runWithExchangeCaller(
    { accountId: "acct_x", actingFor: AGENT },
    () => runToolAsync("fact_package_send", baseInput(pkg, ids)),
  );
  assert.ok(b.ok);
  assert.deepEqual(dropped.seen[0]!.body.acting_for, AGENT);
  const bf = (b.result as Json).acting_for as Json;
  assert.equal(bf.recorded_by_record, false);
  assert.match(
    bf.note as string,
    /sent with the package, but the FactLot record did not return it/,
  );
  assert.doesNotMatch(bf.note as string, /only with a package sent for real/);
});

test("proofOf: the shared vectors (spec/vectors/proof_status.json), as the Python mirror runs them", () => {
  const spec = JSON.parse(
    readFileSync(
      new URL("../../../spec/vectors/proof_status.json", import.meta.url),
      "utf8",
    ),
  ) as {
    cases: {
      name: string;
      item: Json;
      proof_status: string | null;
      proof_label: string | null;
      proof_note?: string | null;
    }[];
  };
  assert.equal(spec.cases.length, 29);
  for (const c of spec.cases) {
    const p = proofOf(c.item);
    assert.equal(p?.proof_status ?? null, c.proof_status, c.name);
    if (c.proof_label !== null)
      assert.equal(p?.proof_label, c.proof_label, c.name);
    if (p?.proof_status === "not_checked_against_record")
      assert.match(p.proof_label, /not checked/i, c.name);
    if (p) assert.ok(p.proof_label.length > 0, c.name);
    if (c.proof_note !== undefined)
      assert.equal(p?.proof_note ?? null, c.proof_note, c.name);
  }
});

const statusOfSheet = (itemExtra: Json[]) =>
  fakeExchange(() => ({
    json: {
      ok: true,
      result: {
        id: ID,
        kind: "fact_sheet",
        title: "Fact sheet",
        status: "sent",
        sandbox: false,
        to: { organisation: "Prospect Co" },
        package_root: "r".repeat(64),
        integrity: "ok",
        items: itemExtra.map((x, i) => ({
          key: `k${i}`,
          label: `L${i}`,
          value: "v",
          position: "state_ours",
          ...x,
        })),
        reliances: [],
      },
    },
  }));

test("fact_package_status: the record's per-item proof label is passed through under any accepted field name, and a not-checked item is never called checked", async () => {
  const x = statusOfSheet([
    { proof_status: "proven" },
    { proof: "not_checked" },
    { checked_against_record: false },
    { checked_against_record: true },
    {},
  ]);
  configureExchange({ fetch: x.f });
  const o = await runToolAsync("fact_package_status", {
    status_link: `https://site.test/#/r/${ID}/ownertoken1`,
  });
  assert.ok(o.ok, JSON.stringify(o));
  const r = o.result as Json;
  const items = r.items as Json[];
  assert.deepEqual(
    items.map((i) => i.proof_status),
    [
      "proven_by_record",
      "not_checked_against_record",
      "not_checked_against_record",
      "proven_by_record",
      undefined,
    ],
  );
  assert.match(items[1]!.proof_label as string, /not checked/i);
  assert.equal(r.items_not_checked_against_record, 2);
  assert.match(r.proof_note as string, /not checked against the record/);
  assert.doesNotMatch(r.proof_note as string, /\b(is|are) (checked|proven)\b/i);
  // None of the record's original field names is left beside ours.
  for (const i of items) {
    assert.equal("proof" in i, false);
    assert.equal("checked_against_record" in i, false);
  }
});

test("fact_package_send refuses an all-zero or malformed capture SHA-256 on a public-record fact, before sending", async () => {
  for (const sha of ["0".repeat(64), "abc", "G".repeat(64)]) {
    const doc = "capture:1";
    const pkg: Json = {
      format: "factlot.fact_package",
      documents: [{ document_id: doc, sha256: sha }],
      facts: [
        {
          id: "pub1",
          predicate: "parcel.market_value",
          value: 1,
          provenance: {
            method: "public_record",
            sources: [{ document_id: doc, section: "row 7" }],
          },
        },
      ],
    };
    const x = fakeExchange(sheetSent(true));
    configureExchange({ fetch: x.f });
    const o = await runToolAsync("fact_package_send", {
      ...sheetInput(pkg, ["pub1", "pub1"]),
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
    assert.equal(o.ok, false, sha);
    assert.match(JSON.stringify(o), /SHA-256/, sha);
    assert.equal(x.seen.length, 0, "nothing was sent");
  }
});

test("fact_package_send: a send answer that carries per-item proof labels is passed through, and a not-checked item is said to be not checked", async () => {
  const { pkg, ids } = makePackage();
  const x = fakeExchange(() => {
    const r = sheetSent(false)();
    (r.json.result as Json).items = [
      { key: "share", proof: "not_checked" },
      { key: "roof", checked_against_record: true },
    ];
    return r;
  });
  configureExchange({ fetch: x.f, siteUrl: "https://site.test" });
  const o = await runWithExchangeCaller({ accountId: "acct_1" }, () =>
    runToolAsync("fact_package_send", sheetInput(pkg, ids)),
  );
  assert.ok(o.ok, JSON.stringify(o));
  const r = o.result as Json;
  assert.deepEqual(
    (r.items_proof as Json[]).map((i) => [i.key, i.proof_status]),
    [
      ["share", "not_checked_against_record"],
      ["roof", "proven_by_record"],
    ],
  );
  assert.match(r.message as string, /not checked against the record/);
});

const REAL_VIEW: Json = {
  role: "counterparty",
  kind: "fact_sheet",
  items: [
    {
      key: "H1",
      record_check: "proven_by_record",
      record_check_label: "proven by the record",
      record_check_note:
        "the record holds the capture this fact cites and the row it was read from",
    },
    {
      key: "U1",
      record_check: "not_checked_against_record",
      record_check_label: "not checked against the record",
      record_check_note:
        "the record does not hold the capture and row this fact cites, so it was not checked against the record; a reliance on this item is recorded but never counted",
    },
    { key: "Q1" },
  ],
  record_checks: {
    proven_by_record: ["H1"],
    not_checked_against_record: ["U1"],
    rule: "r",
  },
};

test("fact_package_status reads the record's record_check, label and note, and its record_checks list", async () => {
  const x = statusOfSheet([
    {
      record_check: "proven_by_record",
      record_check_label: "proven by the record",
      record_check_note: "the record holds the capture this fact cites",
    },
    {
      record_check: "not_checked_against_record",
      record_check_label: "not checked against the record",
      record_check_note: "the record does not hold the capture",
    },
    {},
  ]);
  configureExchange({
    fetch: (async (u: string, i: { body: string }) => {
      const r = (await (await x.f(u, i as never)).json()) as { result: Json };
      // The record lists k2 as not checked although the item itself carries nothing.
      r.result.record_checks = {
        proven_by_record: ["k0"],
        not_checked_against_record: ["k1", "k2"],
        rule: "r",
      };
      return { status: 200, json: async () => r };
    }) as unknown as typeof fetch,
  });
  const o = await runToolAsync("fact_package_status", {
    status_link: `https://site.test/#/r/${ID}/ownertoken1`,
  });
  assert.ok(o.ok, JSON.stringify(o));
  const r = o.result as Json;
  const items = r.items as Json[];
  assert.deepEqual(
    items.map((i) => i.proof_status),
    [
      "proven_by_record",
      "not_checked_against_record",
      "not_checked_against_record",
    ],
  );
  assert.equal(items[0]!.proof_label, "proven by the record");
  assert.match(items[1]!.proof_note as string, /does not hold the capture/);
  assert.equal(r.items_not_checked_against_record, 2);
});

test("relyRequestBody: the acknowledgement is never added silently, and the refusal names the items and what to do", () => {
  const base = { action: "rely", id: ID, token: "t", firm: "F" };
  // Only a proven item: nothing to acknowledge, so none is sent (even when the caller offers it).
  assert.equal(
    "acknowledged_not_checked" in
      relyRequestBody(REAL_VIEW, { ...base, items: ["H1"] }, true),
    false,
  );
  // A not-checked item without the caller's acknowledgement: input error naming it.
  for (const ack of [undefined, false]) {
    assert.throws(
      () => relyRequestBody(REAL_VIEW, { ...base, items: ["H1", "U1"] }, ack),
      (e: Error & { issues?: { path: string; message: string }[] }) =>
        e.issues?.[0]?.path === "acknowledged_not_checked" &&
        /item U1 is not checked/.test(e.issues[0].message) &&
        /acknowledged_not_checked: true/.test(e.issues[0].message) &&
        !/H1/.test(e.issues[0].message),
    );
  }
  // No item list means every item: U1 is still caught.
  assert.throws(() => relyRequestBody(REAL_VIEW, base), /U1/);
  // A body that already carries the flag does not get it through without the explicit argument.
  assert.throws(
    () =>
      relyRequestBody(REAL_VIEW, {
        ...base,
        items: ["U1"],
        acknowledged_not_checked: true,
      }),
    /U1/,
  );
  // Explicit acknowledgement: sent.
  assert.equal(
    relyRequestBody(REAL_VIEW, { ...base, items: ["U1"] }, true)
      .acknowledged_not_checked,
    true,
  );
});

test("relyOnFactSheet reads the package first, refuses without the acknowledgement (nothing sent), and sends it only when passed", async () => {
  const seen: Json[] = [];
  configureExchange({
    fetch: (async (_u: string, i: { body: string }) => {
      const b = JSON.parse(i.body) as Json;
      seen.push(b);
      if (b.action === "get")
        return {
          status: 200,
          json: async () => ({ ok: true, result: REAL_VIEW }),
        };
      return {
        status: 200,
        json: async () => ({
          ok: true,
          result: {
            reliances_recorded: [],
            acknowledged_not_checked: b.acknowledged_not_checked === true,
          },
        }),
      };
    }) as unknown as typeof fetch,
  });
  const link = `https://site.test/#/r/${ID}/tok1`;
  const who = { link, name: "N", firm: "F", role: "buyer" };
  await assert.rejects(
    relyOnFactSheet({ ...who, items: ["U1"] }),
    /item U1 is not checked/,
  );
  assert.deepEqual(
    seen.map((b) => b.action),
    ["get"],
  );
  const ok = await relyOnFactSheet({ ...who, items: ["H1"] });
  assert.equal(ok.acknowledged_not_checked, false);
  assert.equal(seen.at(-1)!.acknowledged_not_checked, undefined);
  const acked = await relyOnFactSheet({
    ...who,
    items: ["U1"],
    acknowledged_not_checked: true,
  });
  assert.equal(acked.acknowledged_not_checked, true);
  assert.equal(seen.at(-1)!.acknowledged_not_checked, true);
});
