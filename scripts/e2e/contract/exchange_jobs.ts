// The stakeholder jobs that are designed to reach the exchange (they send, read or answer a package). In the contract
// test they must reach the record's real exchange: a job that quietly used the in-process fake proves nothing about
// the record, so the runner counts the jobs that used the real one and fails when fewer did than are designed to.
export const EXCHANGE_JOBS: readonly string[] = [
  "tenant",
  "landlord",
  "lender",
  "buyer",
  "broker",
];

export type JobRow = { id: string; status: string; exchange?: string };

/** How many designed jobs passed on the real exchange, as one line, and whether that is all of them. */
export function exchangeJobsVerdict(jobs: readonly JobRow[]): {
  ok: boolean;
  line: string;
  real: number;
  missing: string[];
} {
  const onReal = new Set(
    jobs
      .filter((j) => j.exchange === "real" && j.status === "PASS")
      .map((j) => j.id),
  );
  const missing = EXCHANGE_JOBS.filter((id) => !onReal.has(id));
  const real = EXCHANGE_JOBS.length - missing.length;
  const ok = missing.length === 0;
  return {
    ok,
    real,
    missing,
    line: `${real} of ${EXCHANGE_JOBS.length} designed stakeholder jobs used the real exchange and passed${ok ? "" : `; not on the real exchange: ${missing.join(", ")}`}`,
  };
}
