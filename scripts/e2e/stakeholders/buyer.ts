// Job 5, buyer or investor: assemble a due-diligence fact package for a property from the public
// record (registry), the certified rent roll and the estoppel status, with DCF and cap-rate arithmetic.
// The seller's side (certify, test-mode sends) is setup, run by the job's fixture.
import {
  MissingCapability,
  arith,
  cite,
  type Agent,
  type Figure,
  type Job,
  type JobResult,
  linkParts,
  type Json,
} from "./harness.ts";
import { ownerScenario, rollRentCitation } from "./scenario.ts";

export const job: Job = {
  id: "buyer",
  stakeholder: "Buyer or investor",
  title:
    "Assemble a due-diligence fact package: public record, certified roll, estoppel status, DCF",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [
      "setup: the seller's side (certification and the test-mode sends) is run by the job's fixture; the fixture roll is tied to the fixture parcel by the job's configuration",
    ];
    // 1. Coverage first, then the parcel.
    const cov = await a.call("registry_coverage", {});
    const covered = (cov.counties as Json[]).some(
      (c) => c.state_fips === "48" && c.county_fips === "999",
    );
    if (!covered) throw new MissingCapability("fixture county is not covered");
    const resolved = await a.call("registry_resolve_parcel", {
      state_fips: "48",
      county_fips: "999",
      apn: "0001-000-0001",
    });
    const urn = String(resolved.urn ?? resolved.parcel?.urn);
    const parcel = await a.call("registry_get", { urn });
    const facts = parcel.facts as Json[];
    const sale = facts
      .filter((f) => f.predicate === "transaction.sale")
      .sort((x, y) =>
        String(y.value.date).localeCompare(String(x.value.date)),
      )[0];
    const mv = facts.find((f) => f.predicate === "parcel.market_value");
    if (!sale || !mv)
      throw new MissingCapability("the parcel has no sale or roll value fact");
    for (const f of [sale, mv])
      if (!["allowed", "permitted"].includes(String(f.rights?.ai_use)))
        limits.push(
          `rights relayed: ${f.predicate} comes from a source whose ai_use is "${String(f.rights?.ai_use)}" and redistribution "${String(f.rights?.redistribution)}"`,
        );

    // 2. The seller's certified roll and the estoppel status.
    const s = await ownerScenario(a);
    // fact_package_status is the sender's link only; the buyer reads the estoppel on its own link's web page.
    const estoppel = await a.onWebPage({
      action: "get",
      ...linkParts(String(s.estoppelSent.links_for_relying_parties[0].link)),
    });
    if (!estoppel.ok)
      throw new Error(`the buyer's page did not open: ${estoppel.error}`);
    const awaiting = (estoppel.result!.items as Json[]).filter(
      (it) => it.position === "state_ours" && !it.response,
    ).length;
    limits.push(
      `estoppel status read on the buyer's own link: ${awaiting} statements awaiting the tenant; none agreed, none disputed`,
    );
    const matched = (s.cert.lines as Json[]).filter(
      (l) => l.grade === "matches_lease",
    );
    const differs = (s.cert.lines as Json[]).filter(
      (l) => l.grade === "differs",
    );

    // 3. The package: public-record facts and the roll's facts, verified for integrity.
    const made = await a.call("fact_package_create", {
      facts: [sale, mv, ...s.l1, ...s.l2, ...s.roll.flatMap((r) => r.facts)],
      title: "Due diligence: fixture property",
      created_at: "2026-11-26T12:00:00Z",
    });
    const verified = await a.call("fact_package_verify", {
      package: made.package,
    });
    if (verified.valid !== true)
      throw new Error("the due-diligence package must verify");

    // 4. Arithmetic on the buyer's own inputs: DCF pro forma on the leases that match, going-in cap on the buyer's price.
    const m0 = matched[0];
    if (!m0) throw new MissingCapability("no roll line matches its lease");
    const dcf = await a.call("calc_dcf_pro_forma", {
      hold_years: 5,
      leases: [
        {
          name: `Suite ${m0.line_id}`,
          area_sf: m0.roll.area_sf,
          rent_psf_annual:
            Number(m0.roll.annual_base_rent) / Number(m0.roll.area_sf),
          months_remaining: 74,
          market_rent_psf_annual: 30,
        },
      ],
      market_leasing: {
        renewal_probability: 0.7,
        lease_term_months: 60,
        downtime_months: 6,
      },
      operating_expenses_psf_annual: 8,
      exit_cap_rate: 0.08,
      discount_rate: 0.09,
      purchase_price: 1_800_000,
    });
    const dc = await a.call("calc_direct_cap", {
      noi: dcf.value.noi_year_1,
      price: 1_800_000,
      noi_basis: "forward_12",
    });
    limits.push(
      "the buyer's own inputs (price 1,800,000, 9% discount rate, 8% exit cap rate, expenses, leasing assumptions) carry no FactLot citation; the job reports no value from the DCF or cap-rate tools, only year-1 NOI, IRR and the implied going-in cap rate on the buyer's price",
    );
    if (differs.length)
      limits.push(
        `roll lines that differ from their lease: ${differs.map((l) => l.line_id).join(", ")}`,
      );

    const figures: Figure[] = [
      {
        label: "Last recorded sale price (public record)",
        value: sale.value.price_usd,
        citation: cite(sale),
      },
      {
        label: "County market value on the roll (public record)",
        value: mv.value,
        citation: cite(mv),
      },
      {
        label: `Suite ${m0.line_id} annual base rent (roll line matches its lease)`,
        value: m0.roll.annual_base_rent,
        citation: rollRentCitation(s.cert, m0.line_id),
      },
      {
        label: "WALT by area on the roll (years)",
        value: s.cert.walt.weighted_by_area_on_roll.years,
        citation: {
          kind: "arithmetic",
          formula_id: s.cert.walt.formula.id,
          steps: s.cert.walt.weighted_by_area_on_roll.steps,
        },
      },
      {
        label: "DCF year-1 NOI",
        value: dcf.value.noi_year_1,
        citation: arith(dcf, "calc_dcf_pro_forma"),
      },
      {
        label: "DCF unlevered IRR on the buyer's price",
        value: dcf.value.unlevered_irr,
        citation: arith(dcf, "calc_dcf_pro_forma"),
      },
      {
        label: "Going-in cap rate on the buyer's price",
        value: dc.value.implied_cap_rate,
        citation: arith(dc, "calc_direct_cap"),
      },
    ];
    return {
      summary: `package of ${made.package.facts.length} facts verified; ${matched.length} line matches, ${differs.length} differs`,
      figures,
      limits,
    };
  },
};
