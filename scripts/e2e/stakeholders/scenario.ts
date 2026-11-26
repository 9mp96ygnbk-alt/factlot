// The owner's side of a deal, as setup for the jobs that receive its packages (lender, buyer,
// broker): leases and a rent roll read from the fixture documents, the roll certified, the roll
// and one estoppel sent in test mode through the fake exchange. A job that uses this says so.
import {
  FIXTURE_APPROVER,
  MissingCapability,
  type Agent,
  type Json,
} from "./harness.ts";
import * as F from "./fixtures.ts";

export const AS_OF = "2026-11-01";

export interface Scenario {
  l1: Json[];
  l2: Json[];
  roll: { id: string; occ: string; facts: Json[] }[];
  cert: Json;
  estoppel: Json;
  rollSent: Json;
  estoppelSent: Json;
}

export async function ownerScenario(a: Agent): Promise<Scenario> {
  const l1 = await a.verify(
    a.document("Lease, Suite 300 (fixture)", F.LEASE_PAGES),
    AS_OF,
    [...F.LEASE_CANDIDATES, ...F.LEASE_1_ROLL_CANDIDATES],
  );
  const l2 = await a.verify(
    a.document("Lease, Suite 310 (fixture)", F.LEASE_2_PAGES),
    AS_OF,
    F.LEASE_2_CANDIDATES,
  );
  const rollDoc = a.document("Rent roll (fixture)", F.ROLL_PAGES);
  const roll: Scenario["roll"] = [];
  for (const [i, cands] of F.rollCandidates().entries())
    roll.push({
      id: ["300", "310", "320"][i]!,
      occ: i === 2 ? "vacant" : "occupied",
      facts: (await a.verify(rollDoc, AS_OF, cands)).facts,
    });
  const cert = await a.call("rent_roll_certify", {
    property: { label: "Quillon Tower (fixture)" },
    as_of: AS_OF,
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
  const estoppel = await a.call("estoppel_prepare", {
    lease_facts: l1.facts,
    parties: {
      tenant: { organisation: F.TENANT },
      landlord: { organisation: F.LANDLORD },
      requested_by: { organisation: F.LENDER, role: "lender" },
    },
    premises: { label: "Suite 300, Quillon Tower (fixture)" },
    as_of: AS_OF,
  });
  const from = {
    organisation: F.LANDLORD,
    person: "Owner Contact",
    email: "owner@example.invalid",
  };
  const rollPackage = await a.call("fact_package_create", {
    facts: [...l1.facts, ...l2.facts, ...roll.flatMap((r) => r.facts)],
    title: "Rent roll with leases (fixture)",
    created_at: "2026-11-26T12:00:00Z",
  });
  const rollSent = await a.call("fact_package_send", {
    package: rollPackage.package,
    kind: "rent_roll",
    title: "Quillon Tower rent roll (fixture)",
    subject: { label: "Quillon Tower (fixture)" },
    from,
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
  const byId = new Map(l1.facts.map((f) => [f.id as string, f]));
  const estoppelPackage = await a.call("fact_package_create", {
    facts: (estoppel.package_facts as string[]).map((id) => {
      const f = byId.get(id);
      if (!f)
        throw new Error(
          `estoppel package fact ${id} is not a lease fact the job holds`,
        );
      return f;
    }),
    title: "Estoppel statements, Suite 300 (fixture)",
    created_at: "2026-11-26T12:00:00Z",
  });
  const estoppelSent = await a.call("fact_package_send", {
    package: estoppelPackage.package,
    kind: "estoppel",
    title: "Estoppel certificate, Suite 300 (fixture)",
    subject: { label: "Suite 300, Quillon Tower (fixture)" },
    from,
    to: {
      organisation: F.TENANT,
      person: "Tenant Contact",
      email: "tenant@example.invalid",
    },
    items: estoppel.package_items,
    relying_parties: [F.LENDER],
    approved_by: FIXTURE_APPROVER,
    approval_confirmed: true,
  });
  if (rollSent.test_mode !== true || estoppelSent.test_mode !== true)
    throw new MissingCapability("the fixture sends must be in test mode");
  return {
    l1: l1.facts,
    l2: l2.facts,
    roll,
    cert,
    estoppel,
    rollSent,
    estoppelSent,
  };
}

/** The roll line's rent as a document citation: the roll's own quote and page. */
export function rollRentCitation(cert: Json, lineId: string) {
  const line = (cert.lines as Json[]).find((l) => l.line_id === lineId)!;
  const c = (line.checks as Json[]).find(
    (x) => String(x.field).includes("rent") && x.roll_source,
  );
  if (!c)
    throw new MissingCapability(
      `roll line ${lineId} has no rent check with a source`,
    );
  return {
    kind: "document" as const,
    document_id: c.roll_source.document_id as string,
    page: c.roll_source.page as number,
    quote: c.roll_source.quote as string,
  };
}
