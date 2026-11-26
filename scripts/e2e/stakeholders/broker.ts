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
    // Two public-record facts the job builds itself, each citing row 7 of a captured file: one the record holds
    // (fixtures.ts HELD_CAPTURE_SHA256: seeded in the real record, held by the fake) and one nobody holds. Invented values.
    const recordFact = (id: string, sha: string, value: number): Json => ({
      id,
      subject: String(mv.subject),
      predicate: "parcel.land_value",
      value,
      as_of: "2026-11-01",
      unit: "usd",
      provenance: {
        method: "public_record",
        sources: [
          { document_id: `fl:document:sha256-${sha}`, section: F.CAPTURE_ROW },
        ],
      },
    });
    const heldFact = recordFact(
      "held-roll-1",
      F.HELD_CAPTURE_SHA256,
      1_100_000,
    );
    const unheldFact = recordFact(
      "unheld-roll-1",
      F.UNHELD_CAPTURE_SHA256,
      1_200_000,
    );
    const sheetFacts = [floors, area, far, mv, sale, heldFact, unheldFact];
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
    sheetItems.push(
      ...[
        {
          key: "H1",
          label: "Land value (capture the record holds)",
          fact: heldFact,
        },
        {
          key: "U1",
          label: "Land value (capture the record does not hold)",
          fact: unheldFact,
        },
      ].map((x) => ({
        key: x.key,
        label: x.label,
        value: x.fact.value,
        position: "state_ours",
        fact_ids: [x.fact.id],
      })),
    );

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

    // The prospect opens its link and records reliance. That is a person's action on the package's web page (no
    // tool does it), so the job performs the page's own requests, through FactLot's helper that reads which items
    // are not checked against the record first and never acknowledges on the prospect's behalf.
    const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);
    const link = String(sent.link_for_counterparty);
    const prospect = {
      link,
      name: "Prospect Contact",
      firm: F.BUYER,
      role: "buyer",
    };
    const view = await a.onWebPage({
      action: "get",
      id: sent.package_id,
      token: tokenOf(link),
    });
    if (!view.ok) throw new Error(`the page would not open: ${view.error}`);
    const checks = view.result!.record_checks as Json;
    if (
      !(checks?.proven_by_record as string[])?.includes("H1") ||
      !(checks?.not_checked_against_record as string[])?.includes("U1")
    )
      throw new Error(
        `the record must say H1 is proven and U1 not checked, got ${JSON.stringify(checks)}`,
      );
    // 1. The item the record proves is relied on without any acknowledgement.
    const proven = await a.relyOnSheet({ ...prospect, items: ["H1"] });
    if (
      proven.reliances_recorded.length !== 1 ||
      proven.acknowledged_not_checked !== false
    )
      throw new Error(
        `the proven item must be relied on without an acknowledgement, got ${JSON.stringify(proven)}`,
      );
    // 2. The item that is not checked is refused without the prospect's own acknowledgement: by FactLot's helper
    // before anything is sent, and by the exchange itself when the page's request lacks it.
    let refusal = "";
    try {
      await a.relyOnSheet({ ...prospect, items: ["U1"] });
    } catch (e) {
      refusal = e instanceof Error ? e.message : String(e);
    }
    if (!/U1/.test(refusal) || !/acknowledged_not_checked/.test(refusal))
      throw new Error(
        `a reliance on the not-checked item must be refused naming it, got: ${refusal}`,
      );
    const bare = await a.onWebPage({
      action: "rely",
      id: sent.package_id,
      token: tokenOf(link),
      name: prospect.name,
      firm: prospect.firm,
      role: prospect.role,
      items: ["U1"],
    });
    if (bare.ok || !/not checked/.test(String(bare.error)))
      throw new Error(
        `the exchange must refuse the not-checked item without the acknowledgement, got ${JSON.stringify(bare)}`,
      );
    // 3. With the prospect's explicit acknowledgement it is recorded.
    const acked = await a.relyOnSheet({
      ...prospect,
      items: ["U1"],
      acknowledged_not_checked: true,
    });
    if (
      acked.reliances_recorded.length !== 1 ||
      acked.acknowledged_not_checked !== true ||
      (acked.not_checked_items as string[]).join() !== "U1"
    )
      throw new Error(
        `the acknowledged reliance must be recorded, got ${JSON.stringify(acked)}`,
      );
    const status = await a.call("fact_package_status", {
      status_link: sent.status_link_for_sender,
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
      !reliedItems.some((x) => x.startsWith("H1 ")) ||
      !reliedItems.some((x) => x.startsWith("U1 ")) ||
      status.items_not_yet_relied_on !== rows.length - 2
    )
      throw new Error(
        `fact_package_status must show who relied on which item, got ${JSON.stringify(reliedItems)}`,
      );
    limits.push(
      `reliance recorded on the package's page by the prospect (${reliedItems.join("; ")}): H1 rests on a capture the record holds and was relied on as given; U1 is not checked against the record and was relied on only after the prospect's own acknowledgement (such a reliance is recorded but never counted); no tool records reliance: each relying party does it on its own link`,
      `${links.length} further relying party has its own link (${F.LENDER}); no one has relied through it yet`,
      "the sheet's items rest on public-record facts: each carries no quote or page but its row in the captured file and the capture's SHA-256, which the record takes as a public-record fact's proof on a fact sheet (and on no other kind)",
    );
    return {
      summary: `sheet sent in test mode to ${F.BUYER}; reliance tracked (${reliedItems.length} of ${rows.length} items relied on)`,
      figures,
      limits,
    };
  },
};
