// Job 10, any agent: discover coverage, rights and cost before calling (registry_coverage, the
// sources resource, the plans resource), then start one of the jobs above (the tax consultant's).
import {
  MissingCapability,
  type Agent,
  type Figure,
  type Job,
  type JobResult,
  type Json,
} from "./harness.ts";
import { job as taxConsultant } from "./tax-consultant.ts";

const COUNTY = { state_fips: "48", county_fips: "997" };
// What the consultant's job will spend: one metered candidate lookup per client and one report per dry-run packet.
const PLANNED = { lookups: 3, reports: 3 };

export const job: Job = {
  id: "any-agent",
  stakeholder: "Any agent",
  title: "Discover coverage, rights and cost before calling, then start a job",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [];
    // 1. Coverage: never metered; what does this server's registry hold for the county?
    const cov = await a.call("registry_coverage", {});
    const county = (cov.counties as Json[]).find(
      (c) =>
        c.state_fips === COUNTY.state_fips &&
        c.county_fips === COUNTY.county_fips,
    );
    if (!county)
      throw new MissingCapability(
        "registry_coverage does not list the county the job needs",
      );
    const hosted = JSON.parse(await a.resource("factlot://coverage")) as Json;
    limits.push(
      `factlot://coverage says what the hosted service held at pack build ${String(hosted.pack_built_at)}, not what this server holds`,
    );

    // 2. Rights: each source of the county, from the reviewed list when it is there.
    const reviewed = JSON.parse(await a.resource("factlot://sources")) as Json;
    const byId = new Map(
      (reviewed.sources as Json[]).map((s) => [String(s.source_id), s]),
    );
    for (const s of county.sources as Json[]) {
      const known = byId.get(String(s.source_id));
      limits.push(
        known
          ? `rights for ${s.source_id}: found in factlot://sources`
          : `rights for ${s.source_id}: not in the reviewed sources list; the facts' own rights fields are relayed (ai_use unknown until read)`,
      );
    }

    // 3. Cost: the plans resource, against what the job will spend.
    const plans = JSON.parse(await a.resource("factlot://plans")) as Json;
    const free = plans.free as {
      registry_lookups_per_day: number;
      reports_per_month: number;
    };
    if (!(PLANNED.lookups <= free.registry_lookups_per_day))
      throw new MissingCapability(
        "the planned lookups do not fit the free daily allowance",
      );
    const fitsReports = PLANNED.reports <= free.reports_per_month;
    limits.push(
      `cost: ${PLANNED.lookups} lookups of ${free.registry_lookups_per_day} a day, ${PLANNED.reports} packets (dry run) of ${free.reports_per_month} reports a month: ${fitsReports ? "fits the free plan" : "does not fit"}`,
    );
    const gated = JSON.stringify(plans.paid_gating).includes("registry_batch");
    if (gated)
      limits.push(
        `on the hosted API the batch registry tools need a Pro or Team key (${String(plans.paid_gating.registry_batch)}); this in-process server does not gate`,
      );

    // 4. Start the job.
    const inner = await taxConsultant.run(a);
    const figures: Figure[] = [
      {
        label: `Parcels the registry file holds in county ${COUNTY.state_fips}${COUNTY.county_fips}`,
        value: county.parcels,
        citation: {
          kind: "pack",
          citation: `registry_coverage: ${(county.sources as Json[]).map((s) => `${s.source_id} as of ${s.as_of}`).join("; ")}`,
        },
      },
      ...inner.figures,
    ];
    return {
      summary: `discovered coverage, rights and cost, then ran the tax consultant job: ${inner.summary}`,
      figures,
      limits: [...limits, ...inner.limits],
    };
  },
};
