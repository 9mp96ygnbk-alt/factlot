// Job 4, lender: rely on a certified rent roll and estoppels, then size a loan with cited steps.
// The owner's side (certify, send the roll and an estoppel in test mode) is setup, not the job.
import {
  MissingCapability,
  arith,
  type Agent,
  type Figure,
  type Job,
  type JobResult,
  linkParts,
  type Json,
} from "./harness.ts";
import { ownerScenario, rollRentCitation } from "./scenario.ts";

export const job: Job = {
  id: "lender",
  stakeholder: "Lender",
  title: "Rely on the certified rent roll and estoppels, then size the loan",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [
      "setup: the owner's side (certification and the test-mode sends) is run by the job's fixture",
    ];
    const s = await ownerScenario(a);

    // 1. The received roll package: its integrity, then its line grades.
    const pkg = await a.call("fact_package_verify", {
      package: (
        await a.call("fact_package_create", {
          facts: [...s.l1, ...s.l2, ...s.roll.flatMap((r) => r.facts)],
          created_at: "2026-11-26T12:00:00Z",
        })
      ).package,
    });
    if (pkg.valid !== true) throw new Error("the roll package must verify");
    const lines = s.cert.lines as Json[];
    const reliable = lines.filter(
      (l) => l.grade === "matches_lease" && l.reliance_possible === true,
    );
    const excluded = lines.filter(
      (l) => l.occupancy === "occupied" && !reliable.includes(l),
    );
    if (reliable.length === 0)
      throw new MissingCapability(
        "no roll line is graded as matching its lease",
      );

    // 2. The estoppel: what has the tenant said?
    // fact_package_status is the sender's link only; the lender reads the estoppel on its own link's web page.
    const est = await a.onWebPage({
      action: "get",
      ...linkParts(String(s.estoppelSent.links_for_relying_parties[0].link)),
    });
    if (!est.ok)
      throw new Error(`the lender's page did not open: ${est.error}`);
    const awaiting = (est.result!.items as Json[]).filter(
      (it) => it.position === "state_ours" && !it.response,
    ).length;
    limits.push(
      `estoppel for Suite 300: ${awaiting} statements are awaiting the tenant's answer; nothing is relied on from it (a tenant answers on the package's web page, there is no tool for it)`,
    );
    limits.push(
      `roll lines excluded from reliance (graded differs or not checkable): ${excluded.map((l) => l.line_id).join(", ") || "none"}`,
    );

    // 3. Size the loan on the rent the lender can rely on (the lender's own underwriting inputs are named).
    const relied = reliable.reduce(
      (sum, l) => sum + Number(l.roll.annual_base_rent),
      0,
    );
    const sizing = await a.call("calc_debt_sizing", {
      noi: relied,
      value: 2_000_000,
      rate_annual: 0.0625,
      amortization_years: 30,
      max_ltv: 0.65,
      min_dscr: 1.25,
    });
    limits.push(
      "loan inputs other than the relied-on rent (value 2,000,000, rate 6.25%, 30 years, 65% LTV, 1.25 DSCR) are the lender's own and carry no FactLot citation; FactLot gives no value opinion",
    );
    const figures: Figure[] = [
      ...reliable.map((l) => ({
        label: `Suite ${l.line_id}: annual base rent, graded matches lease`,
        value: l.roll.annual_base_rent,
        citation: rollRentCitation(s.cert, l.line_id),
      })),
      {
        label: "Maximum loan",
        value: sizing.value.max_loan,
        citation: arith(sizing, "calc_debt_sizing"),
      },
      {
        label: "Resulting DSCR",
        value: sizing.value.resulting.dscr,
        citation: arith(sizing, "calc_debt_sizing"),
      },
      {
        label: "Annual debt service",
        value: sizing.value.annual_debt_service,
        citation: arith(sizing, "calc_debt_sizing"),
      },
    ];
    return {
      summary: `loan sized on ${reliable.length} reliable line(s), ${excluded.length} excluded, estoppel awaiting the tenant`,
      figures,
      limits,
    };
  },
};
