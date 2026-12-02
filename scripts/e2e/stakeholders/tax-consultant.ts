// Job 7, tax consultant: run a protest portfolio: deadlines, candidate lists, arithmetic in one
// batch, and the batch packet path with dry_run (nothing is built or counted).
import {
  MissingCapability,
  arith,
  recordCitation,
  rightsLine,
  type Agent,
  type Figure,
  type Job,
  type JobResult,
  type Json,
} from "./harness.ts";

const CLIENTS = [5, 14, 15].map((n) => ({
  id: `client-${n}`,
  urn: `fl:parcel:us-48997:${1000000 + n}`,
}));

export const job: Job = {
  id: "tax-consultant",
  stakeholder: "Tax consultant",
  title:
    "Run a protest portfolio: deadlines, candidates, arithmetic, batch packets (dry run)",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [];
    // 1. Deadlines for every client, one call.
    const dl = await a.call("rules_tx_property_tax_protest_deadline_batch", {
      items: CLIENTS.map((c) => ({ id: c.id, tax_year: 2027 })),
      as_of: "2026-11-26",
    });
    const deadlines = dl.value.results as Json[];
    const rule = dl.value.rule as Json;
    // 2. Candidate lists under FactLot's default rule: FactLot selects none.
    const cand = await a.call("registry_tx_equity_candidates_batch", {
      subjects: CLIENTS.map((c) => ({ id: c.id, urn: c.urn })),
    });
    const rows = cand.results as Json[];
    limits.push(
      "the review of each candidate list is a person's step (FactLot selects no comparables); the job keeps every candidate as returned, with no adjustments",
    );
    for (const r of rows) {
      for (const w of (r.warnings ?? []) as string[])
        limits.push(`${r.id}: ${w}`);
      if (!r.calc_args || (r.calc_args.comparables?.length ?? 0) < 3)
        throw new MissingCapability(
          `${r.id} has fewer than 3 candidates for the arithmetic`,
        );
    }
    // 3. The arithmetic for the whole portfolio in one call.
    const batch = await a.call("calculate_batch", {
      calculations: rows.map((r) => ({
        tool: "calc_tx_unequal_appraisal",
        id: r.id,
        arguments: r.calc_args,
      })),
    });
    const results = batch.results as Json[];
    if (results.some((x) => x.ok !== true))
      throw new Error("a calc_tx_unequal_appraisal item failed in the batch");
    // 4. The packets: a dry run says what the batch would count and builds nothing.
    const dry = await a.report({
      kind: "tx_unequal_appraisal",
      format: "pdf",
      properties: rows.map((r) => ({ ref: r.id, arguments: r.calc_args })),
      dry_run: true,
    });
    if (!dry.ok || dry.body.dry_run !== true || dry.body.billed !== false)
      throw new MissingCapability(
        `the batch packet dry run did not answer (${dry.status}): ${JSON.stringify(dry.body).slice(0, 200)}`,
      );
    limits.push(
      `batch packet dry run: would count ${String(dry.body.will_count)} reports, ${String(dry.body.input_errors)} input errors, nothing built or counted`,
    );
    limits.push(
      "report_create is a hosted-only tool: the in-process MCP server does not list it, so the job reaches the batch path through the Worker's report code",
    );

    const figures: Figure[] = [];
    for (const d of deadlines) {
      figures.push({
        label: `${d.id}: protest deadline, tax year 2027`,
        value: d.deadline,
        citation: {
          kind: "pack",
          citation: `${rule.id}@${rule.version}: ${(rule.citations as Json[]).map((c) => c.law).join("; ")}`,
        },
      });
    }
    for (const [i, r] of rows.entries()) {
      const calc = results[i]!.result as Json;
      const v = calc.value as Json;
      const sources = r.sources as Json[];
      for (const s of sources)
        limits.push(`rights relayed, ${r.id}: ${rightsLine(s)}`);
      figures.push({
        label: `${r.id}: subject value on the roll`,
        value: v.subject_value,
        citation: recordCitation(
          r.calc_args.subject.citation ?? {
            document_id: sources[0]!.document_id,
          },
          sources,
        ),
      });
      figures.push({
        label: `${r.id}: median of the adjusted comparable values (${String(v.comparables_count)} comparables)`,
        value: v.median_adjusted_value,
        citation: arith(calc, "calc_tx_unequal_appraisal"),
      });
      figures.push({
        label: `${r.id}: subject minus median`,
        value: v.subject_minus_median,
        citation: arith(calc, "calc_tx_unequal_appraisal"),
      });
    }
    return {
      summary: `${CLIENTS.length} clients: deadlines, candidates, arithmetic in one batch, ${String(dry.body.will_count)} packets dry-run`,
      figures,
      limits: [...new Set(limits)],
    };
  },
};
