// A stand-in for the FactLot record's exchange function, in process (no network). It models what the
// jobs and tests need of the operations send, get, status, respond, request_code, verify_code and
// rely, with the record's own rules where they matter (who may call what; every state_ours item needs
// a decision; a dispute needs a note; an estoppel, a rent roll and a fact sheet are not answered on
// respond; a reliance is a different firm from the sender and is recorded once per item and firm).
// Every package is a sandbox package here. Checked against the record's real function by the contract test
// (scripts/e2e/contract, 2026-11-26): a rent roll and a fact sheet are confirmed at sending; nothing is recorded at
// sending; every fact an item rests on carries its proof (a quote and a page, or on a fact sheet a public-record
// fact's row in the captured file, and a document fingerprint either way); the two parties are different
// organisations; status is the sender's link only; acting_for is never stored on a test package. Where the fake is
// stricter than the record (it does not take an estoppel's answer or a relier's estoppel reliance), it says so.
import { createHash } from "node:crypto";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

/** The one-time code the fake sends to any address: request_code, then verify_code with this. */
export const FAKE_EMAIL_CODE = "246810";

export interface FakeExchangeOptions {
  /** True: respond and rely are refused until the party behind the link has verified an email (as for a real package under identity enforcement). */
  requireEmailCode?: boolean;
  /**
   * Default true: status is the sender's link only, as the record has it. False only for a test that needs
   * the old, looser behaviour (no job does: a relying party reads a package on its own link's page, get).
   */
  statusForOwnerOnly?: boolean;
  /**
   * Capture document ids the fake "record" holds. A fact sheet item that cites a public-record fact comes back
   * proven when every such fact's capture is held, else carried as not checked against the record (as the record
   * does since 2026-11-26). Default: none held.
   */
  recordHolds?: ReadonlySet<string>;
  /**
   * The per-item field name that carries it. Default record_check, the record's own (with record_check_label and
   * record_check_note, and record_checks on send, get and status). The others are the older names, for tests of
   * FactLot's fallbacks only.
   */
  proofField?:
    "record_check" | "proof_status" | "proof" | "checked_against_record";
}

export interface FakeExchange {
  fetch: typeof fetch;
  /** Every request body, in order. */
  requests: Json[];
  /** Direct access for tests: the stored packages by id. */
  packages: Map<string, Json>;
}

class Bad extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const RELIANCE_GRADES = new Set([
  "matches_lease",
  "matches_lease_confirmed_by_tenant",
]);
/** A public-record fact's place in its captured file ("row 12", "line 2"), as the record takes it on a fact sheet. */
const RECORD_LOCATOR = /^(row|line) [1-9][0-9]{0,8}$/;
const SHA_DOCUMENT = /^fl:document:sha256-[a-f0-9]{64}$/;
const SHA_ID_PREFIX = "fl:document:sha256-";
/** An all-zero or malformed SHA-256 (not 64 lower-case hex characters) is refused, as the record refuses it. */
const badSha = (v: string): boolean =>
  !/^[a-f0-9]{64}$/.test(v) || /^0+$/.test(v);

/** The record's check of the facts an item rests on (supabase/functions/exchange send), with its own wording. */
function checkItemFacts(b: Json, factSheet: boolean): void {
  const pkg = (b.package ?? {}) as Json;
  const byId = new Map(
    ((Array.isArray(pkg.facts) ? pkg.facts : []) as Json[]).map((f) => [
      f.id,
      f,
    ]),
  );
  const docs = new Map(
    ((Array.isArray(pkg.documents) ? pkg.documents : []) as Json[]).map((d) => [
      d.document_id,
      d,
    ]),
  );
  for (const it of b.items as Json[]) {
    const tenantOnly = b.kind === "estoppel" && it.tenant_to_confirm === true;
    const ids = Array.isArray(it.fact_ids) ? (it.fact_ids as string[]) : [];
    if (ids.length < (tenantOnly ? 0 : 1) || ids.length > 20)
      throw new Bad(
        `item "${it.key}": fact_ids must list 1 to 20 facts from the package`,
      );
    for (const fid of ids) {
      const f = byId.get(fid) as Json | undefined;
      if (!f)
        throw new Bad(`item "${it.key}": fact ${fid} is not in the package`);
      const sources = (f.provenance?.sources ?? []) as Json[];
      if (!sources.length)
        throw new Bad(`item "${it.key}": fact ${fid} has no source`);
      for (const s of sources) {
        const quoted =
          typeof s.quote === "string" &&
          s.quote.trim() &&
          typeof s.page === "number";
        const located =
          factSheet &&
          f.provenance?.method === "public_record" &&
          typeof s.section === "string" &&
          RECORD_LOCATOR.test(s.section);
        if (!quoted && !located)
          throw new Bad(
            factSheet
              ? `item "${it.key}": fact ${fid} needs, in each source, a quote and a page, or, for a public-record fact, the row or line of the captured file it was read from (section "row N" or "line N")`
              : `item "${it.key}": fact ${fid} needs a quote and a page in each source`,
          );
        const d = docs.get(s.document_id) as Json | undefined;
        if (f.provenance?.method === "public_record" && d) {
          const own =
            typeof d.sha256 === "string" && d.sha256 !== ""
              ? d.sha256
              : undefined;
          const inId = String(d.document_id).startsWith(SHA_ID_PREFIX)
            ? String(d.document_id).slice(SHA_ID_PREFIX.length)
            : undefined;
          if (
            (own !== undefined && badSha(own)) ||
            (inId !== undefined && badSha(inId))
          )
            throw new Bad(
              `item "${it.key}": the SHA-256 of document ${String(s.document_id)} is all zeros or malformed (64 lower-case hex characters are needed)`,
            );
        }
        if (!d || !(d.sha256 || SHA_DOCUMENT.test(String(d.document_id))))
          throw new Bad(
            `item "${it.key}": the document ${String(s.document_id)} has no SHA-256 fingerprint in the package`,
          );
      }
    }
  }
}

const norm = (x: unknown) =>
  String(x ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function createFakeExchange(
  sent: Json[] = [],
  options: FakeExchangeOptions = {},
): FakeExchange {
  const packages = new Map<string, Json>();
  const requests: Json[] = [];

  const roleOf = (p: Json, token: string): { role: string; link?: number } => {
    if (token === p.owner_token) return { role: "owner" };
    if (token === p.counterparty_token) return { role: "counterparty" };
    const i = (p.relier_tokens as Json[]).findIndex((r) => r.token === token);
    if (i >= 0) return { role: "relier", link: i + 1 };
    throw new Bad("package not found or the link is not valid", 404);
  };
  const load = (id: unknown, token: unknown) => {
    const p = packages.get(String(id));
    if (!p || !token)
      throw new Bad("package not found or the link is not valid", 404);
    return { p, ...roleOf(p, String(token)) };
  };
  const relyKind = (p: Json) =>
    p.kind === "rent_roll" || p.kind === "fact_sheet" || p.kind === "estoppel";
  const verifiedKey = (role: string, link?: number) => `${role}:${link ?? 0}`;

  /** The per-item proof label of a fact sheet item citing a public-record fact (nothing for any other item). */
  const proofFields = (p: Json, it: Json): Json => {
    if (p.kind !== "fact_sheet") return {};
    const pkgFacts = new Map(
      ((p.package?.facts ?? []) as Json[]).map((f) => [f.id, f]),
    );
    const record = ((it.fact_ids ?? []) as string[])
      .map((fid) => pkgFacts.get(fid) as Json | undefined)
      .filter((f) => f?.provenance?.method === "public_record");
    if (!record.length) return {};
    const held = record.every((f) =>
      ((f!.provenance.sources ?? []) as Json[]).every((s) =>
        options.recordHolds?.has(String(s.document_id)),
      ),
    );
    const name = options.proofField ?? "record_check";
    if (name === "record_check")
      return {
        record_check: held ? "proven_by_record" : "not_checked_against_record",
        record_check_label: held
          ? "proven by the record"
          : "not checked against the record",
        record_check_note: held
          ? "the record holds the capture this fact cites and the row it was read from"
          : "the record does not hold the capture and row this fact cites, so it was not checked against the record; a reliance on this item is recorded but never counted",
      };
    return {
      [name]:
        name === "checked_against_record"
          ? held
          : held
            ? "proven"
            : "not_checked",
    };
  };

  /** The record's per-sheet lists (record_checks) on send, get and status; none for any other kind. */
  const recordChecks = (p: Json): Json => {
    if (p.kind !== "fact_sheet") return {};
    const rows = (p.items as Json[]).map((it) => ({
      key: it.key as string,
      c: proofFields(p, it).record_check as string | undefined,
    }));
    return {
      record_checks: {
        proven_by_record: rows
          .filter((r) => r.c === "proven_by_record")
          .map((r) => r.key),
        not_checked_against_record: rows
          .filter((r) => r.c === "not_checked_against_record")
          .map((r) => r.key),
        rule: "an item citing a public-record fact is proven by the record when the record holds the capture (its SHA-256) and the cited row of a load of it; otherwise it is not checked against the record, and a reliance on it is recorded but never counted",
      },
    };
  };
  const view = (p: Json, role: string) => {
    const owner = role === "owner";
    const pkgFacts = new Map(
      ((p.package?.facts ?? []) as Json[]).map((f) => [f.id, f]),
    );
    const items = (p.items as Json[]).map((it) => ({
      ...it,
      // As the record shows them: each fact with its sources (quote, page or a public record's row).
      facts: ((it.fact_ids ?? []) as string[]).map((fid) => {
        const f = (pkgFacts.get(fid) ?? {}) as Json;
        return {
          id: fid,
          predicate: f.predicate,
          value: f.value,
          method: f.provenance?.method ?? null,
          sources: ((f.provenance?.sources ?? []) as Json[]).map((s) => ({
            document_id: s.document_id,
            page: s.page ?? null,
            quote: s.quote ?? null,
            section: typeof s.section === "string" ? s.section : null,
          })),
        };
      }),
      response: p.responses.get(it.key) ?? null,
      ...proofFields(p, it),
    }));
    const reliers = (p.events as Json[])
      .filter((e) => e.action === "relied")
      .map((e) => ({
        who: e.actor,
        role: e.detail.role,
        lines: e.detail.items,
        statements: e.detail.items,
        at: e.at,
      }));
    const links = [
      ...(p.kind === "rent_roll" || p.kind === "fact_sheet"
        ? [
            {
              link: "to",
              label: `${p.to.organisation} (the party named in to)`,
              key: "counterparty",
            },
          ]
        : []),
      ...(p.relier_tokens as Json[]).map((r, i) => ({
        link: i + 1,
        label: r.label,
        key: String(i + 1),
      })),
    ].map((l) => ({
      link: l.link,
      label: l.label,
      first_opened_at: null,
      last_opened_at: null,
      open_count: 0,
      reliance: (p.events as Json[])
        .filter((e) => e.action === "relied" && String(e.detail.link) === l.key)
        .map((e) => ({
          name: e.detail.name,
          firm: e.detail.firm,
          role: e.detail.role,
          at: e.at,
          statements: e.detail.items,
        })),
    }));
    return {
      role,
      id: p.id,
      kind: p.kind,
      title: p.title,
      status: p.status,
      sandbox: true,
      from: p.from,
      to: p.to,
      package_root: p.package?.integrity?.merkle_root ?? p.digest,
      integrity: "ok",
      identity: { verified: false },
      items,
      calculation: p.calculation ?? null,
      events: p.events,
      reliances: p.reliances,
      reliers,
      responded_at: p.responded_at ?? null,
      ...recordChecks(p),
      ...(owner && relyKind(p) ? { links } : {}),
    };
  };

  const send = (b: Json) => {
    const kinds = [
      "expense_reconciliation",
      "fact_confirmation",
      "estoppel",
      "rent_roll",
      "fact_sheet",
    ];
    if (!kinds.includes(b.kind))
      throw new Bad(`kind must be one of ${kinds.join(", ")}`);
    if (
      norm(b.from?.organisation) !== "" &&
      String(b.from?.organisation).toLowerCase() ===
        String(b.to?.organisation ?? "").toLowerCase()
    )
      throw new Bad("the two parties must be different organisations");
    if (!b.approved_by || b.approval_confirmed !== true)
      throw new Bad(
        "approval_confirmed must be true: a named person has to approve what is sent",
      );
    if (!Array.isArray(b.items) || b.items.length < 1 || b.items.length > 60)
      throw new Bad("between 1 and 60 items are required");
    checkItemFacts(b, b.kind === "fact_sheet");
    if (b.kind === "fact_sheet") {
      for (const it of b.items as Json[]) {
        if (it.position !== "state_ours")
          throw new Bad(
            `item "${it.key}": every fact sheet item is stated by the sender (state_ours) and relied on by the recipient`,
          );
        if (!Array.isArray(it.fact_ids) || it.fact_ids.length < 1)
          throw new Bad(
            `item "${it.key}": fact_ids must list the facts the item rests on`,
          );
      }
    }
    if (
      b.relying_parties !== undefined &&
      !["estoppel", "rent_roll", "fact_sheet"].includes(b.kind)
    )
      throw new Bad(
        "relying parties belong to estoppel, rent roll and fact sheet packages",
      );
    const id = `00000000-0000-4000-8000-${String(packages.size + 1).padStart(12, "0")}`;
    const digest = createHash("sha256")
      .update(JSON.stringify(b.package?.integrity ?? id))
      .digest("hex");
    const relying: (string | null)[] =
      b.kind === "estoppel"
        ? (b.relying_parties ?? [null])
        : b.kind === "rent_roll" || b.kind === "fact_sheet"
          ? (b.relying_parties ?? [])
          : [];
    // A rent roll and a fact sheet have no answer step: confirmed at sending, as the record has them.
    const status =
      b.kind === "rent_roll" ||
      b.kind === "fact_sheet" ||
      !(b.items as Json[]).some((x) => x.position === "state_ours")
        ? "confirmed"
        : "sent";
    const p: Json = {
      ...b,
      id,
      digest,
      status,
      owner_token: "ownerfixturetoken",
      counterparty_token: "counterpartyfixturetoken",
      relier_tokens: relying.map((label, i) => ({
        label,
        token: `relierfixturetoken${i + 1}`,
      })),
      responses: new Map<string, Json>(),
      events: [],
      reliances: [],
      verified: new Set<string>(),
      codes: new Map<string, string>(),
    };
    packages.set(id, p);
    sent.push(b);
    return {
      id,
      digest,
      package_root: b.package?.integrity?.merkle_root ?? digest,
      status,
      sandbox: true,
      test_mode_reason:
        "the request carried no valid application token for the FactLot record",
      // Never stored on a test package (the record keeps it only with a valid application token).
      acting_for: null,
      owner_token: p.owner_token,
      counterparty_token: p.counterparty_token,
      ...(relyKind(p) ? { relier_tokens: p.relier_tokens } : {}),
      reliances_recorded: [],
      reliance_note: "nothing is recorded at sending",
      ...recordChecks(p),
    };
  };

  const respond = (b: Json) => {
    const { p, role, link } = load(b.id, b.token);
    if (role !== "counterparty")
      throw new Bad("this link cannot respond to the package", 403);
    if (p.kind === "rent_roll")
      throw new Bad(
        "a rent roll needs no answer: the sender asserts it and the lender or buyer records reliance on each line (rely)",
        409,
      );
    if (p.kind === "fact_sheet")
      throw new Bad(
        "a fact sheet needs no answer: the sender states it and a relying party records reliance on each item (rely)",
        409,
      );
    if (p.kind === "estoppel")
      throw new Bad(
        "an estoppel is answered and signed by the tenant's signer on the package's page (consent and signature are not part of this fake)",
        409,
      );
    if (!b.responded_by_name || !b.responded_by_org)
      throw new Bad("give your name and your organisation");
    if (p.status !== "sent")
      throw new Bad(`this package was already ${p.status}`, 409);
    if (options.requireEmailCode && !p.verified.has(verifiedKey(role, link)))
      throw new Bad(
        "confirm your email address first: ask for a code, then enter it",
        403,
      );
    const byKey = new Map(
      (Array.isArray(b.decisions) ? b.decisions : []).map((d: Json) => [
        String(d.key),
        d,
      ]),
    );
    let agreed = 0;
    let disputes = 0;
    const rows: Json[] = [];
    for (const it of (p.items as Json[]).filter(
      (x) => x.position === "state_ours",
    )) {
      const d = byKey.get(it.key) as Json | undefined;
      if (!d || (d.decision !== "agree" && d.decision !== "dispute"))
        throw new Bad(`a decision is needed for "${it.label}"`);
      if (d.decision === "dispute" && !String(d.note ?? "").trim())
        throw new Bad(`say what is wrong with "${it.label}"`);
      rows.push({
        fact_key: it.key,
        decision: d.decision === "agree" ? "confirm" : "dispute",
        note: d.note ?? null,
        own_value: null, // the record keeps own_value for an estoppel only
        responded_by_name: b.responded_by_name,
        responded_at: "2026-11-26T12:00:00Z",
      });
      if (d.decision === "dispute") disputes++;
      else {
        agreed++;
        p.reliances.push({
          item_key: it.key,
          established_by: p.from.organisation,
          relied_by: p.to.organisation,
          decision: `agreed: ${it.label}`,
          recorded_at: "2026-11-26T12:00:00Z",
        });
      }
    }
    for (const r of rows) p.responses.set(r.fact_key, r);
    p.status = disputes === 0 ? "confirmed" : "disputed";
    p.responded_at = "2026-11-26T12:00:00Z";
    p.events.push({
      actor: `${b.responded_by_name} (${b.responded_by_org})`,
      action: p.status,
      detail: { agreed, disputes },
      at: p.responded_at,
    });
    return {
      status: p.status,
      agreed,
      disputes,
      reliances_recorded: p.reliances.map((r: Json) => ({ item: r.item_key })),
    };
  };

  const rely = (b: Json) => {
    const { p, role, link } = load(b.id, b.token);
    if (p.kind !== "fact_sheet" && p.kind !== "rent_roll")
      throw new Bad(
        "reliance by a third party is for estoppel packages (not modelled in this fake)",
      );
    if (role !== "relier" && role !== "counterparty")
      throw new Bad("this link cannot record reliance", 403);
    if (options.requireEmailCode && !p.verified.has(verifiedKey(role, link)))
      throw new Bad(
        "confirm your email address first: ask for a code, then enter it",
        403,
      );
    for (const f of ["name", "firm", "role"])
      if (!String(b[f] ?? "").trim())
        throw new Bad(
          `give ${f === "name" ? "your name" : f === "firm" ? "your firm" : "your role"}`,
        );
    if (norm(b.firm) === norm(p.from.organisation))
      throw new Bad(
        "the relying party must be a different firm from the sender",
        400,
      );
    const wanted: string[] | null = Array.isArray(b.items)
      ? b.items.map(String)
      : null;
    const firmKey = createHash("sha256")
      .update(norm(b.firm))
      .digest("hex")
      .slice(0, 10);
    // As the record has it: an item not checked against the record is relied on only when the relying party says
    // it read that (acknowledged_not_checked: true), else 400; such a reliance is recorded but never counted.
    const notChecked: string[] =
      p.kind === "fact_sheet"
        ? (p.items as Json[])
            .filter(
              (it) =>
                (!wanted || wanted.includes(it.key)) &&
                proofFields(p, it).record_check ===
                  "not_checked_against_record",
            )
            .map((it) => String(it.key))
        : [];
    if (notChecked.length && b.acknowledged_not_checked !== true) {
      const one = notChecked.length === 1;
      throw new Bad(
        `${one ? "item" : "items"} ${notChecked.join(", ")} ${one ? "is" : "are"} not checked against the record: the record does not hold the capture and row ${one ? "it cites" : "they cite"}. Read ${one ? "it" : "them"}, then set acknowledged_not_checked to true to record reliance; such a reliance is recorded but never counted`,
        400,
      );
    }
    const recorded: Json[] = [];
    const already: string[] = [];
    const notRecorded: Json[] = [];
    for (const w of wanted ?? [])
      if (!(p.items as Json[]).some((i) => i.key === w))
        notRecorded.push({
          item: w,
          reason: "there is no such item in this package",
        });
    for (const it of p.items as Json[]) {
      if (wanted && !wanted.includes(it.key)) continue;
      if (p.kind === "rent_roll" && !RELIANCE_GRADES.has(it.grade)) {
        notRecorded.push({
          item: it.key,
          reason:
            "this line is not graded as matching its lease, so reliance on it is not recorded",
        });
        continue;
      }
      const rk = `${it.key}@${firmKey}`;
      if (p.reliances.some((r: Json) => r.item_key === rk)) {
        already.push(it.key);
        continue;
      }
      p.reliances.push({
        item_key: rk,
        established_by: p.from.organisation,
        relied_by: b.firm,
        decision: `relied on: ${it.label}`,
        recorded_at: "2026-11-26T12:00:00Z",
      });
      recorded.push({
        item: it.key,
        ...(p.kind === "fact_sheet" ? proofFields(p, it) : {}),
      });
    }
    if (recorded.length)
      p.events.push({
        actor: `${b.name} (${b.firm})`,
        action: "relied",
        detail: {
          role: b.role,
          items: recorded.map((x) => x.item),
          name: b.name,
          firm: b.firm,
          link: role === "relier" ? String(link) : "counterparty",
        },
        at: "2026-11-26T12:00:00Z",
      });
    return {
      reliances_recorded: recorded,
      already_recorded: already,
      not_recorded: notRecorded,
      sandbox: true,
      ...(p.kind === "fact_sheet"
        ? {
            not_checked_items: recorded
              .filter((x) => x.record_check === "not_checked_against_record")
              .map((x) => x.item),
            acknowledged_not_checked: notChecked.length > 0,
          }
        : {}),
    };
  };

  const ops: Record<string, (b: Json) => unknown> = {
    send,
    respond,
    rely,
    get: (b) => {
      const { p, role } = load(b.id, b.token);
      const v = view(p, role) as Json;
      const link =
        role === "relier" ? Number(roleOf(p, String(b.token)).link) : undefined;
      v.identity = { verified: p.verified.has(verifiedKey(role, link)) };
      return v;
    },
    status: (b) => {
      const { p, role } = load(b.id, b.token);
      if (options.statusForOwnerOnly !== false && role !== "owner")
        throw new Bad("status is for the sender's private link", 403);
      return view(p, "owner");
    },
    request_code: (b) => {
      const { p, role, link } = load(b.id, b.token);
      if (!String(b.email ?? "").includes("@"))
        throw new Bad("give an email address");
      p.codes.set(verifiedKey(role, link), FAKE_EMAIL_CODE);
      return {
        requested: true,
        note: "if this link and this address belong together, a code is on its way; it is valid for 15 minutes",
      };
    },
    verify_code: (b) => {
      const { p, role, link } = load(b.id, b.token);
      const k = verifiedKey(role, link);
      if (p.codes.get(k) !== String(b.code ?? ""))
        throw new Bad(
          "the code was not accepted: it may be mistyped, already used or expired; ask for a new one",
          400,
        );
      p.codes.delete(k);
      p.verified.add(k);
      return { verified: true };
    },
  };

  const f = (async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Json;
    requests.push(body);
    try {
      const op = ops[String(body.action)];
      if (!op)
        return {
          status: 400,
          json: async () => ({ ok: false, error: "unknown operation" }),
        };
      const result = op(body);
      return { status: 200, json: async () => ({ ok: true, result }) };
    } catch (e) {
      if (!(e instanceof Bad)) throw e;
      return {
        status: e.status,
        json: async () => ({ ok: false, error: e.message }),
      };
    }
  }) as unknown as typeof fetch;
  return { fetch: f, requests, packages };
}
