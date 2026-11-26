// A stand-in for the FactLot record's exchange function, in process (no network). It models what the
// jobs and tests need of the operations send, get, status, respond, request_code, verify_code and
// rely, with the record's own rules where they matter (who may call what; every state_ours item needs
// a decision; a dispute needs a note; an estoppel, a rent roll and a fact sheet are not answered on
// respond; a reliance is a different firm from the sender and is recorded once per item and firm).
// Every package is a sandbox package here. The fact_sheet kind is modelled as the request shape
// fact_package_send sends (see docs/stakeholders/JOBS.md); the record side is adding it in parallel.
import { createHash } from "node:crypto";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

/** The one-time code the fake sends to any address: request_code, then verify_code with this. */
export const FAKE_EMAIL_CODE = "246810";

export interface FakeExchangeOptions {
  /** True: respond and rely are refused until the party behind the link has verified an email (as for a real package under identity enforcement). */
  requireEmailCode?: boolean;
  /**
   * True: status is the sender's link only, as the record has it. Default false: any of a package's links
   * may read it, because jobs 4 and 5 (lender, buyer) read an estoppel's status with a relying party's
   * token, which the record refuses (there is no tool for a relying party to read a package; see JOBS.md).
   */
  statusForOwnerOnly?: boolean;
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

  const view = (p: Json, role: string) => {
    const owner = role === "owner";
    const items = (p.items as Json[]).map((it) => ({
      ...it,
      response: p.responses.get(it.key) ?? null,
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
    if (!b.approved_by || b.approval_confirmed !== true)
      throw new Bad(
        "approval_confirmed must be true: a named person has to approve what is sent",
      );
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
    const p: Json = {
      ...b,
      id,
      digest,
      status: "sent",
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
      status: "sent",
      sandbox: true,
      owner_token: p.owner_token,
      counterparty_token: p.counterparty_token,
      ...(relyKind(p) ? { relier_tokens: p.relier_tokens } : {}),
      reliances_recorded: [],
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
      recorded.push({ item: it.key });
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
      if (options.statusForOwnerOnly && role !== "owner")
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
