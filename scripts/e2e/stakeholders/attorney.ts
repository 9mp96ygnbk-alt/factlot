// Job 9, attorney or title: verify a claim against a document with its quote and page, and read a
// parcel's deed history from the public record. What each claim means in law is for the lawyer.
import {
  MissingCapability,
  cite,
  type Agent,
  type Figure,
  type Job,
  type JobResult,
  type Json,
} from "./harness.ts";
import * as F from "./fixtures.ts";

const QUOTE = "The Term shall expire on December 31, 2032";

export const job: Job = {
  id: "attorney",
  stakeholder: "Attorney or title",
  title:
    "Verify a claim against a document with quote and page; read a parcel's deed history",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [];
    const doc = a.document("Lease, Suite 300 (fixture)", F.LEASE_PAGES);
    const figures: Figure[] = [];

    // 1. Two claims against the lease page: one the quote supports, one it contradicts.
    for (const [claimed, expect] of [
      ["2032-12-31", "supported"],
      ["2033-12-31", "contradicted"],
    ] as const) {
      const r = await a.call("doc_verify_claim", {
        document: doc,
        claim: { predicate: "lease.expiration_date", value: claimed },
        quote: QUOTE,
        page: 1,
      });
      if (r.status !== expect)
        throw new Error(
          `claim ${claimed}: expected ${expect}, got ${String(r.status)}`,
        );
      figures.push({
        label: `Claim "expires ${claimed}": ${String(r.status)}; the page states`,
        value: (r.quote_states?.dates?.[0] as string | undefined) ?? claimed,
        citation: {
          kind: "document",
          document_id: r.evidence.document_id,
          page: r.evidence.page,
          quote: r.evidence.quote,
        },
      });
    }
    // 2. A claim in words: FactLot checks the numbers and dates, not the meaning of the sentence.
    const words = await a.call("doc_verify_claim", {
      document: doc,
      claim: { text: "Tenant may audit within 120 days" },
      quote:
        "Tenant may audit Operating Expenses within one hundred twenty (120) days",
      page: 3,
    });
    limits.push(
      `claim in words: ${String(words.status)} (${String(words.reason)})`,
    );

    // 3. The parcel's deed history, from the recorded documents of the public record.
    const urn = "fl:parcel:us-48999:0001-000-0001";
    const deeds = await a.call("registry_recorded_facts", {
      urn,
      predicate: "transaction.deed",
    });
    const rows = deeds.facts as Json[];
    if (!rows.length)
      throw new MissingCapability("the registry holds no deed for the parcel");
    for (const f of rows) {
      figures.push({
        label: `Deed recorded ${f.value.date}: amount`,
        value: f.value.amount_usd,
        citation: cite(f),
      });
      const r = f.rights as Json;
      if (r?.ai_use !== "permitted")
        limits.push(
          `rights relayed: deeds come from a source with ai_use "${String(r?.ai_use)}", redistribution "${String(r?.redistribution)}"`,
        );
    }
    limits.push(
      "the deed facts are dates and amounts with their recorded-document capture; the job reads no instrument and states no conclusion about title",
    );
    return {
      summary: `2 claims checked (1 supported, 1 contradicted), ${rows.length} deeds read`,
      figures,
      limits: [...new Set(limits)],
    };
  },
};
