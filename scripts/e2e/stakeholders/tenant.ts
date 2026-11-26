// Job 1, tenant: audit a year-end expense statement against the lease, send the differences to the
// landlord as a cited package (fact package, test mode).
import {
  FIXTURE_APPROVER,
  findingCitation,
  findingLeaseSource,
  type Agent,
  type Figure,
  type Job,
  type JobResult,
  MissingCapability,
  type Json,
} from "./harness.ts";
import * as F from "./fixtures.ts";

export const job: Job = {
  id: "tenant",
  stakeholder: "Tenant",
  title:
    "Audit the year-end expense statement against the lease and send the differences",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [];
    // 1. Read the lease and the statement: every value with its quote and page, checked by FactLot.
    const lease = await a.verify(
      a.document("Lease, Suite 300 (fixture)", F.LEASE_PAGES),
      "2026-11-26",
      F.LEASE_CANDIDATES,
    );
    const stmt = await a.verify(
      a.document("2025 expense statement (fixture)", F.STATEMENT_PAGES),
      "2026-11-26",
      [...F.STATEMENT_CANDIDATES, F.STATEMENT_PERIOD],
    );
    if (lease.held.length || stmt.held.length)
      throw new MissingCapability(
        "doc_verify_facts held a candidate for a person's review",
      );
    // 2. Audit.
    const audit = await a.call("audit_expense_statement", {
      lease_facts: lease.facts,
      statement_facts: stmt.facts,
      as_of: "2026-11-26",
    });
    const findings = audit.findings as Json[];
    if (findings.length === 0)
      throw new Error("the fixture statement must yield findings");
    for (const c of audit.checks_not_run as Json[])
      limits.push(`check not run: ${c.check} (${c.reason})`);
    // 3. Package and send in test mode.
    const byId = new Map(
      [...lease.facts, ...stmt.facts].map((f) => [f.id as string, f]),
    );
    const used = (audit.facts_used as string[]).map((id) => byId.get(id)!);
    const made = await a.call("fact_package_create", {
      facts: used,
      title: "2025 expense statement: differences (fixture)",
      created_at: "2026-11-26T12:00:00Z",
    });
    const sent = await a.call("fact_package_send", {
      package: made.package,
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
    if (sent.test_mode !== true)
      throw new Error("the fixture send must be in test mode");
    const status = await a.call("fact_package_status", {
      package_id: sent.package_id,
      token: "owner-fixture-token",
    });
    limits.push(
      "lease.audit_right is left out: its starts_from is not written in the clause, so doc_verify_facts holds it for a person's confirmation; the deadline and cost-shifting checks do not run unattended",
      "statement.line controllable and variable flags are classifications no quote proves, so they need a person's confirmation; the cap and gross-up checks do not run unattended",
      "fact_package_send needs a named person's approval; the job supplies a fixture approver, so a real send still needs a person",
    );
    // 4. The final result: every figure with its citation.
    const figures: Figure[] = [];
    for (const f of findings) {
      figures.push({
        label: `${f.code}: difference (${f.class})`,
        value: f.difference,
        citation: findingCitation(f),
      });
      figures.push({
        label: `${f.code}: figure the lease yields`,
        value: f.lease_figure,
        citation: findingLeaseSource(f),
      });
    }
    figures.push({
      label: "Total of the differences",
      value: (audit.totals as Json).total_difference,
      citation: {
        kind: "arithmetic",
        formula_id: "audit_expense_statement/totals",
        steps: findings.map((f) => `${f.code}: ${f.difference}`),
      },
    });
    return {
      summary: `${findings.length} findings, sent in test mode as package ${String(status.package_id)}`,
      figures,
      limits,
    };
  },
};
