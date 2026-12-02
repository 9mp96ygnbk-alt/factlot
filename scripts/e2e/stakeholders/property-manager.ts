// Job 3, property manager: reconcile recoveries for a building and issue a statement that carries
// its arithmetic (CAM reconciliation for the whole building, then the report).
import {
  MissingCapability,
  type Agent,
  type Figure,
  type Job,
  type JobResult,
  type Json,
} from "./harness.ts";

export const job: Job = {
  id: "property-manager",
  stakeholder: "Property manager",
  title:
    "Reconcile the building's recoveries and issue a statement with its arithmetic",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [];
    const args = {
      year: 2025,
      expenses: [
        { category: "Real estate taxes", amount: 400000, controllable: false },
        { category: "Insurance", amount: 100000, controllable: false },
        {
          category: "Janitorial",
          amount: 150000,
          controllable: true,
          variable: true,
        },
        {
          category: "Repairs and maintenance",
          amount: 120000,
          controllable: true,
        },
      ],
      tenants: [
        {
          name: "Tarn Analytics Inc",
          pro_rata_share: 0.1,
          estimates_paid: 60000,
        },
        {
          name: "Fennel Ledger Co",
          pro_rata_share: 0.04,
          estimates_paid: 30000,
        },
        {
          name: "Linnet Print Works LLC",
          pro_rata_share: 0.06,
          estimates_paid: 50000,
        },
      ],
    };
    const rec = await a.call("calc_cam_reconciliation_batch", args);
    const building = rec.value.building as Json;
    const tenants = rec.value.tenants as Json[];
    for (const w of rec.warnings as string[])
      limits.push(`warning relayed: ${w}`);

    // The statement: one entry per tenant, each figure with the formula id and steps behind it.
    const figures: Figure[] = [
      {
        label: "Total tenant charges, building",
        value: building.total_tenant_charges,
        citation: {
          kind: "arithmetic",
          formula_id: rec.formula.id,
          steps: rec.steps,
        },
      },
      {
        label: "Total balance due, building",
        value: building.total_balance_due,
        citation: {
          kind: "arithmetic",
          formula_id: rec.formula.id,
          steps: rec.steps,
        },
      },
    ];
    for (const t of tenants) {
      const s = t.statement as Json;
      if (!s?.formula?.id || !Array.isArray(s.steps) || s.steps.length === 0)
        throw new MissingCapability(
          `tenant statement for ${t.name} carries no formula id and steps`,
        );
      for (const [k, label] of [
        ["tenant_charge", "charge"],
        ["balance_due", "balance due"],
      ] as const)
        figures.push({
          label: `${t.name}: ${label}`,
          value: s.value[k],
          citation: {
            kind: "arithmetic",
            formula_id: s.formula.id,
            steps: s.steps,
          },
        });
      for (const w of (s.warnings ?? []) as string[])
        limits.push(`${t.name}: ${w}`);
    }

    // Issue the document: the hosted report path builds it from FactLot's own run of the tool.
    const report = await a.report({
      kind: "cam_reconciliation",
      format: "pdf",
      arguments: args,
    });
    if (!report.ok)
      throw new MissingCapability(
        `report_create did not build the statement (${String(report.status)}): ${JSON.stringify(report.body).slice(0, 200)}`,
        { summary: "reconciled, not issued", figures, limits },
      );
    limits.push(
      "report_create is a hosted-only tool: the in-process MCP server does not list it, so the job reaches it through the Worker's report path",
    );
    return {
      summary: `${tenants.length} tenant statements and a PDF (sha256 ${String(report.body.sha256).slice(0, 12)}), source ${String(report.body.source)}`,
      figures,
      limits,
    };
  },
};
