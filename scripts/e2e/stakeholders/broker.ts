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
    const sheetItems = figures.slice(0, 3).map((f, i) => ({
      key: `F${i + 1}`,
      label: f.label,
      value: f.value,
      position: "state_ours",
      fact_ids: [[floors, area, area][i]!.id],
    }));

    // Send the sheet to a prospect and let the prospect rely on it.
    const made = await a.call("fact_package_create", {
      facts: sheetFacts,
      title: "Property fact sheet (fixture)",
      created_at: "2026-11-26T12:00:00Z",
    });
    const sent = await a.call("fact_package_send", {
      package: made.package,
      kind: "fact_sheet",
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
      items: sheetItems,
      relying_parties: [F.LENDER],
      approved_by: FIXTURE_APPROVER,
      approval_confirmed: true,
    });
    if (sent.test_mode !== true)
      throw new Error("the fixture send must be in test mode");
    const links = sent.links_for_relying_parties as Json[];
    if (links.length !== 1)
      throw new Error(
        "the sheet must give the named relying party its own link",
      );

    // The prospect opens its link and records reliance on two items. That is a person's action on the
    // package's web page (no tool does it), so the job performs the page's own request.
    const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);
    const relied = await a.onWebPage({
      action: "rely",
      id: sent.package_id,
      token: tokenOf(String(sent.link_for_counterparty)),
      name: "Prospect Contact",
      firm: F.BUYER,
      role: "buyer",
      items: ["F1", "F2"],
    });
    if (!relied.ok)
      throw new Error(
        `the page refused the prospect's reliance: ${relied.error}`,
      );
    const status = await a.call("fact_package_status", {
      package_id: sent.package_id,
      token: "ownerfixturetoken",
    });
    const rows = status.items as Json[];
    const reliedItems = rows
      .filter((r) => (r.relied_by as Json[]).length > 0)
      .map(
        (r) =>
          `${String(r.key)} by ${String((r.relied_by as Json[])[0]!.firm)}`,
      );
    if (
      reliedItems.length !== 2 ||
      status.items_not_yet_relied_on !== rows.length - 2
    )
      throw new Error(
        `fact_package_status must show who relied on which item, got ${JSON.stringify(reliedItems)}`,
      );
    limits.push(
      `reliance recorded on the package's page by the prospect (${reliedItems.join("; ")}); no tool records reliance: each relying party does it on its own link`,
      `${links.length} further relying party has its own link (${F.LENDER}); no one has relied through it yet`,
      "the sheet's items rest on public-record facts, which carry a capture and load but no quote and page; the record's present send requires a quote and page for every fact an item rests on, so the record side must accept public-record citations for the fact_sheet kind",
    );
    return {
      summary: `sheet sent in test mode to ${F.BUYER}; reliance tracked (${reliedItems.length} of ${rows.length} items relied on)`,
      figures,
      limits,
    };
  },
};
