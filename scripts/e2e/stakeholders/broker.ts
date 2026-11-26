// Job 6, broker: build a property fact sheet where every figure has a source, send it to a
// prospect, and track who has relied on it.
import {
  FIXTURE_APPROVER,
  MissingCapability,
  cite,
  type Agent,
  type Figure,
  type Job,
  type JobResult,
  type Json,
} from "./harness.ts";
import * as F from "./fixtures.ts";

export const job: Job = {
  id: "broker",
  stakeholder: "Broker",
  title:
    "Build a property fact sheet with a source for every figure, and track who has relied on it",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [];
    const found = await a.call("registry_search_address", {
      query: "100 Main Street",
    });
    const hit = (found.results as Json[])[0];
    if (!hit?.urn)
      throw new MissingCapability("registry_search_address found no parcel");
    const urn = String(hit.urn);
    const parcel = await a.call("registry_get", { urn });
    const facts = parcel.facts as Json[];
    const pick = (p: string) => {
      const f = facts.find((x) => x.predicate === p);
      if (!f)
        throw new MissingCapability(
          `the registry has no ${p} fact for the parcel`,
        );
      return f;
    };
    const sale = facts
      .filter((f) => f.predicate === "transaction.sale")
      .sort((x, y) =>
        String(y.value.date).localeCompare(String(x.value.date)),
      )[0]!;
    const floors = pick("parcel.num_floors");
    const area = pick("parcel.area_by_use_sf");
    const far = pick("zoning.max_far_commercial");
    const mv = pick("parcel.market_value");
    const sheetFacts = [floors, area, far, mv, sale];
    for (const f of sheetFacts)
      if (!["allowed", "permitted"].includes(String(f.rights?.ai_use)))
        limits.push(
          `rights relayed: ${f.predicate} source ai_use is "${String(f.rights?.ai_use)}"`,
        );
    for (const w of (parcel.warnings ?? []) as string[])
      limits.push(`registry warning relayed: ${w}`);

    const figures: Figure[] = [
      { label: "Floors", value: floors.value, citation: cite(floors) },
      {
        label: "Office area (sf)",
        value: area.value.office,
        citation: cite(area),
      },
      {
        label: "Retail area (sf)",
        value: area.value.retail,
        citation: cite(area),
      },
      {
        label: "Maximum commercial floor-area ratio",
        value: far.value,
        citation: cite(far),
      },
      {
        label: "County market value on the roll",
        value: mv.value,
        citation: cite(mv),
      },
      {
        label: "Last recorded sale price",
        value: sale.value.price_usd,
        citation: cite(sale),
      },
    ];
    const partial: JobResult = {
      summary: "fact sheet built (6 figures, each with its source); not sent",
      figures,
      limits,
    };

    // Send the sheet to a prospect and let the prospect rely on it.
    const made = await a.call("fact_package_create", {
      facts: sheetFacts,
      title: "Property fact sheet (fixture)",
      created_at: "2026-11-26T12:00:00Z",
    });
    const attempt = await a.tryCall("fact_package_send", {
      package: made.package,
      kind: "fact_confirmation",
      title: "Property fact sheet (fixture)",
      subject: { label: "100 Main Street (fixture)", urn },
      from: {
        organisation: F.BROKER,
        person: "Broker Contact",
        email: "broker@example.invalid",
      },
      to: {
        organisation: F.BUYER,
        person: "Prospect Contact",
        email: "prospect@example.invalid",
      },
      items: figures.slice(0, 2).map((f, i) => ({
        key: `F${i + 1}`,
        label: f.label,
        value: f.value,
        position: "state_ours",
        fact_ids: [i === 0 ? floors.id : area.id],
      })),
      relying_parties: [F.BUYER],
      approved_by: FIXTURE_APPROVER,
      approval_confirmed: true,
    });
    if (!attempt.ok) {
      partial.limits.push(
        `fact_package_send refused: ${JSON.stringify(attempt.data.issues ?? attempt.data.message).slice(0, 400)}`,
      );
      throw new MissingCapability(
        "a one-way fact sheet cannot be sent for the recipient's reliance: relying_parties exist only for estoppel and rent_roll packages, and a fact_confirmation item needs the counterparty's own figure",
        partial,
      );
    }
    const status = await a.call("fact_package_status", {
      package_id: attempt.data.package_id,
      token: "owner-fixture-token",
    });
    limits.push(`reliances recorded: ${JSON.stringify(status.reliances)}`);
    return { summary: "sheet sent; reliance tracked", figures, limits };
  },
};
