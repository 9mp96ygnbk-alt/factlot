// Job 8, appraiser: pull a subject's cited history and the candidate list as inputs, and assert
// that no value opinion is given anywhere in the answers. The appraiser's own opinion stays theirs.
import {
  MissingCapability,
  noValueOpinion,
  recordCitation,
  rightsLine,
  type Agent,
  type Citation,
  type Figure,
  type Job,
  type JobResult,
  type Json,
} from "./harness.ts";

const SUBJECT = "fl:parcel:us-48997:1000005";

export const job: Job = {
  id: "appraiser",
  stakeholder: "Appraiser",
  title:
    "Pull the subject's cited history and the candidate list; no value opinion anywhere",
  async run(a: Agent): Promise<JobResult> {
    const limits: string[] = [];
    const subject = await a.call("registry_get", {
      urn: SUBJECT,
      include_history: true,
    });
    const history = subject.value_history as Json[];
    if (!history?.length)
      throw new MissingCapability(
        "the registry returns no value history for the subject",
      );
    const cand = await a.call("registry_tx_equity_candidates", {
      urn: SUBJECT,
    });
    const comps = (cand.calc_args?.comparables ?? []) as Json[];
    if (!comps.length)
      throw new MissingCapability("the candidate list is empty");
    if (
      !/Not an appraisal or an opinion of value/i.test(
        JSON.stringify(cand.notice),
      )
    )
      throw new MissingCapability(
        "the candidate answer does not carry its not-an-opinion-of-value statement",
      );
    for (const w of (cand.warnings ?? []) as string[])
      limits.push(`candidate list: ${w}`);
    for (const s of cand.sources as Json[])
      limits.push(`rights relayed: ${rightsLine(s)}`);

    const figures: Figure[] = [];
    for (const h of history) {
      for (const k of ["market_value", "appraised_value"] as const) {
        const ref = h.citations?.[k];
        if (h[k] == null || !ref) continue;
        const citation: Citation = {
          kind: "public_record",
          source: `${String(h.file?.source_id)} ${String(h.file?.filename)}`,
          load: String(h.file?.read_on),
          capture_hash: String(ref.document_id),
          locator: String(ref.locator),
        };
        figures.push({
          label: `Subject ${k.replace("_", " ")}, tax year ${h.tax_year} (the district's, public record)`,
          value: h[k],
          citation,
        });
      }
    }
    for (const c of comps)
      figures.push({
        label: `Candidate ${String(c.id)}: ${String(c.value_basis)} value on the roll`,
        value: c.value,
        citation: recordCitation(c.citation, cand.sources),
      });

    // The assertion: nothing in any answer is a value opinion, and no value-computing tool was used.
    const opinions = noValueOpinion(a);
    if (opinions.length)
      throw new Error(`a value opinion was found: ${opinions.join("; ")}`);
    limits.push(
      `checked ${a.answers.length} answers: no opinion-of-value field and no value-computing tool; the values above are the district's, from the public record`,
    );
    return {
      summary: `${history.length} year(s) of cited history and ${comps.length} candidates; no value opinion in ${a.answers.length} answers`,
      figures,
      limits,
    };
  },
};
