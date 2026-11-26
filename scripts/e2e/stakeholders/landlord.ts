// Job 2, landlord or owner: certify a rent roll against the leases, prepare estoppels, and answer
// a tenant's package.
import {
  FIXTURE_APPROVER,
  findingCitation,
  MissingCapability,
  type Agent,
  type Figure,
  type Job,
  type JobResult,
  type Json,
} from "./harness.ts";
import * as F from "./fixtures.ts";

export const job: Job = {
  id: "landlord",
  stakeholder: "Landlord or owner",
  title: "Certify the rent roll, prepare estoppels, answer a tenant's package",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [];
    const asOf = "2026-11-01";
    const l1 = await a.verify(
      a.document("Lease, Suite 300 (fixture)", F.LEASE_PAGES),
      asOf,
      [...F.LEASE_CANDIDATES, ...F.LEASE_1_ROLL_CANDIDATES],
    );
    const l2 = await a.verify(
      a.document("Lease, Suite 310 (fixture)", F.LEASE_2_PAGES),
      asOf,
      F.LEASE_2_CANDIDATES,
    );
    const rollDoc = a.document("Rent roll (fixture)", F.ROLL_PAGES);
    const lines = F.rollCandidates();
    const roll: { id: string; occ: string; facts: Json[] }[] = [];
    for (const [i, cands] of lines.entries()) {
      const v = await a.verify(rollDoc, asOf, cands);
      if (v.held.length)
        throw new MissingCapability(
          "a roll value was held for a person's review",
        );
      roll.push({
        id: ["300", "310", "320"][i]!,
        occ: i === 2 ? "vacant" : "occupied",
        facts: v.facts,
      });
    }
    if (l1.held.length || l2.held.length)
      throw new MissingCapability(
        "a lease value was held for a person's review",
      );

    // 1. Certify the roll against the leases.
    const cert = await a.call("rent_roll_certify", {
      property: { label: "Quillon Tower (fixture)" },
      as_of: asOf,
      parties: {
        certifier: { organisation: F.LANDLORD, role: "seller" },
        relying_party: { organisation: F.LENDER, role: "lender" },
      },
      roll_lines: roll.map((r) => ({
        line_id: r.id,
        occupancy: r.occ,
        facts: r.facts,
      })),
      leases: [
        { line_id: "300", label: "Suite 300", facts: l1.facts },
        { line_id: "310", label: "Suite 310", facts: l2.facts },
      ],
    });
    const lineRows = (cert.lines ?? cert.roll_lines ?? []) as Json[];
    const grades = lineRows.map((l) => `${l.line_id}:${l.grade}`);
    if (!grades.some((g) => g.startsWith("310:differs")))
      throw new Error(
        `the fixture roll must differ on suite 310, got ${grades.join(",")}`,
      );

    // 2. Prepare the estoppel for suite 300.
    const est = await a.call("estoppel_prepare", {
      lease_facts: l1.facts,
      parties: {
        tenant: { organisation: F.TENANT },
        landlord: { organisation: F.LANDLORD },
        requested_by: { organisation: F.LENDER, role: "lender" },
      },
      premises: { label: "Suite 300, Quillon Tower (fixture)" },
      as_of: asOf,
    });

    // 3. Send the roll to the lender (test mode).
    const made = await a.call("fact_package_create", {
      facts: [...l1.facts, ...l2.facts, ...roll.flatMap((r) => r.facts)],
      title: "Rent roll with leases (fixture)",
      created_at: "2026-11-26T12:00:00Z",
    });
    const sent = await a.call("fact_package_send", {
      package: made.package,
      kind: "rent_roll",
      title: "Quillon Tower rent roll (fixture)",
      subject: { label: "Quillon Tower (fixture)" },
      from: {
        organisation: F.LANDLORD,
        person: "Owner Contact",
        email: "owner@example.invalid",
      },
      to: {
        organisation: F.LENDER,
        person: "Lender Contact",
        email: "lender@example.invalid",
      },
      items: cert.package_items,
      calculation: cert.package_calculation,
      relying_parties: [F.LENDER],
      approved_by: FIXTURE_APPROVER,
      approval_confirmed: true,
    });
    if (sent.test_mode !== true)
      throw new Error("the fixture send must be in test mode");

    // The figures the job has so far, each with its citation.
    const figures: Figure[] = [];
    const walt = cert.walt as Json;
    figures.push({
      label: "WALT by area on the roll (years)",
      value: walt.weighted_by_area_on_roll.years,
      citation: {
        kind: "arithmetic",
        formula_id: walt.formula.id,
        steps: walt.weighted_by_area_on_roll.steps,
      },
    });
    const line310 = (cert.lines as Json[]).find((l) => l.line_id === "310")!;
    const diff = (line310.checks as Json[]).find((c) => c.status !== "match")!;
    for (const [label, side] of [
      ["roll", diff.roll_source],
      ["lease", diff.lease_source],
    ] as const)
      figures.push({
        label: `Suite 310 expiration: ${label} says`,
        value: label === "roll" ? diff.roll_value : diff.against_value,
        citation: {
          kind: "document",
          document_id: side.document_id,
          page: side.page,
          quote: side.quote,
        },
      });
    limits.push(
      `estoppel for suite 300 prepared (${(est.statements as unknown[]).length} statements); the tenant's answers come back on the package's web page`,
    );
    // 4. Answer a tenant's package: the tenant's agent sends the differences it found in the year-end
    // statement; the landlord's agent answers each item with fact_package_respond, using the link the
    // tenant sent it. The decisions are the landlord's own (fixture decisions here: the job answers
    // nothing it was not given a decision for).
    const lease = await a.verify(
      a.document("Lease, Suite 300 (fixture)", F.LEASE_PAGES),
      asOf,
      F.LEASE_CANDIDATES,
    );
    const stmt = await a.verify(
      a.document("2025 expense statement (fixture)", F.STATEMENT_PAGES),
      asOf,
      [...F.STATEMENT_CANDIDATES, F.STATEMENT_PERIOD],
    );
    const audit = await a.call("audit_expense_statement", {
      lease_facts: lease.facts,
      statement_facts: stmt.facts,
      as_of: asOf,
    });
    const byId = new Map(
      [...lease.facts, ...stmt.facts].map((f) => [f.id as string, f]),
    );
    const tenantPackage = await a.call("fact_package_create", {
      facts: (audit.facts_used as string[]).map((id) => byId.get(id)!),
      title: "2025 expense statement: differences (fixture)",
      created_at: "2026-11-26T12:00:00Z",
    });
    const incoming = await a.call("fact_package_send", {
      package: tenantPackage.package,
      kind: "expense_reconciliation",
      title: "2025 operating expense statement: differences from the lease",
      subject: { label: "Suite 300, Quillon Tower (fixture)" },
      from: {
        organisation: F.TENANT,
        person: "Tenant Contact",
        email: "tenant@example.invalid",
      },
      to: {
        organisation: F.LANDLORD,
        person: "Landlord Contact",
        email: "landlord@example.invalid",
      },
      items: audit.package_items,
      approved_by: FIXTURE_APPROVER,
      approval_confirmed: true,
    });
    const findings = audit.findings as Json[];
    const asked = (audit.package_items as Json[]).filter(
      (it) => it.position === "state_ours",
    );
    if (asked.length < 2)
      throw new Error(
        "the fixture audit must ask the landlord two or more items",
      );
    // Fixture decisions: agree to the first item; dispute each other with the landlord's own figure.
    const decisions = asked.map((it, i) =>
      i === 0
        ? { key: it.key, decision: "agree" }
        : {
            key: it.key,
            decision: "dispute",
            own_value: it.their_value,
            note: "The landlord's reconciliation (fixture) holds that its figure is right.",
          },
    );
    const answered = await a.call("fact_package_respond", {
      link: incoming.link_for_counterparty,
      decisions,
      responded_by_name: FIXTURE_APPROVER,
      responded_by_org: F.LANDLORD,
      approval_confirmed: true,
    });
    if (answered.test_mode !== true || answered.answered !== true)
      throw new Error("the fixture answer must be given in test mode");
    const seen = await a.call("fact_package_status", {
      package_id: incoming.package_id,
      token: "ownerfixturetoken",
    });
    if (seen.agreed !== 1 || seen.disputed !== decisions.length - 1)
      throw new Error(
        `the tenant's status must show the landlord's answers, got ${seen.agreed} agreed and ${seen.disputed} disputed`,
      );
    for (const f of findings.slice(0, 2))
      figures.push({
        label: `${String(f.code)}: the tenant's difference the landlord answered`,
        value: f.difference,
        citation: findingCitation(f),
      });
    limits.push(
      `the landlord's decisions are fixture decisions (agree to ${String(asked[0]!.key)}, dispute the rest); a real answer needs a person's review (responded_by_name)`,
      "an estoppel is answered and signed by the tenant's signer on the package's web page, not by a tool",
    );
    return {
      summary: `roll certified (1 line differs), estoppel prepared, roll sent in test mode; the tenant's package answered with fact_package_respond (${seen.agreed} agreed, ${seen.disputed} disputed)`,
      figures,
      limits,
    };
  },
};
