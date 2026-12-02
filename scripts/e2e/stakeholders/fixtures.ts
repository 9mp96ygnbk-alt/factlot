import { createHash } from "node:crypto";

// Invented fixtures for every job: fictional organisations, no real person, no real address.
// Quillon Tower, Marrow Street Holdings LLC and Tarn Analytics Inc do not exist.

export const LANDLORD = "Marrow Street Holdings LLC";
export const TENANT = "Tarn Analytics Inc";
export const LENDER = "Northgate Fictional Credit Corp";
export const BUYER = "Ashgrove Fictional Capital LP";
export const BROKER = "Ferrule Fictional Advisory LLC";
/**
 * Two invented public-record captures (SHA-256 of an invented label; no real file). The one the record "holds" has an
 * ops.capture row and a landed row 7 of a load of it (state 99): the contract runner seeds it in the scratch record and
 * the fake exchange is told it holds it. The other is held by nobody, so an item citing it comes back not checked.
 */
export const HELD_CAPTURE_SHA256 = createHash("sha256")
  .update("factlot fixture capture the record holds (invented)")
  .digest("hex");
export const UNHELD_CAPTURE_SHA256 = createHash("sha256")
  .update("factlot fixture capture nobody holds (invented)")
  .digest("hex");
export const CAPTURE_ROW = "row 7";

export const LEASE_URN = "fl:lease:01jbx3k8q2v7m9c4t6w8y0a2b4";

/** The lease of Suite 300 (three pages). Every term the jobs read is written out in these words. */
export const LEASE_PAGES = [
  `OFFICE LEASE (fictional fixture, state code 99). This Lease is entered into by Marrow Street Holdings LLC ("Landlord") and Tarn Analytics Inc ("Tenant"). The Premises are Suite 300 of Quillon Tower, containing approximately 5,000 rentable square feet. The Commencement Date is January 1, 2023. The Term shall expire on December 31, 2032.`,
  `Tenant's Proportionate Share is 10.00% of Operating Expenses. Capital expenditures, including the replacement of the roof, are excluded from Operating Expenses. Landlord may charge an administrative fee of ten percent (10%) of actual Operating Expenses other than real estate taxes and insurance. Controllable Operating Expenses shall not increase by more than five percent (5%) per year over the prior year. The Base Year shall be calendar year 2022.`,
  `Base Rent is $30.00 per rentable square foot per year from January 1, 2023 through December 31, 2032. Tenant may audit Operating Expenses within one hundred twenty (120) days after receiving a statement, by written notice to Landlord's notice address by certified mail.`,
];

/** Lease terms a machine can verify from the words alone (no person's confirmation needed). */
export const LEASE_CANDIDATES = [
  {
    predicate: "lease.tenant",
    value: TENANT,
    quote: `Tarn Analytics Inc ("Tenant")`,
    page: 1,
  },
  {
    predicate: "lease.landlord",
    value: LANDLORD,
    quote: `Marrow Street Holdings LLC ("Landlord")`,
    page: 1,
  },
  {
    predicate: "lease.rentable_area_sf",
    value: 5000,
    quote: "containing approximately 5,000 rentable square feet",
    page: 1,
  },
  {
    predicate: "lease.commencement_date",
    value: "2023-01-01",
    quote: "The Commencement Date is January 1, 2023",
    page: 1,
  },
  {
    predicate: "lease.expiration_date",
    value: "2032-12-31",
    quote: "The Term shall expire on December 31, 2032",
    page: 1,
  },
  {
    predicate: "lease.pro_rata_share",
    value: 0.1,
    quote: "Tenant's Proportionate Share is 10.00%",
    page: 2,
  },
  {
    predicate: "lease.cam_exclusion",
    value: "capital expenditures, including the replacement of the roof",
    quote:
      "capital expenditures, including the replacement of the roof, are excluded from Operating Expenses",
    page: 2,
  },
  {
    predicate: "lease.capex_treatment",
    value: { keywords: ["roof"], recoverable: "excluded" },
    quote:
      "capital expenditures, including the replacement of the roof, are excluded from Operating Expenses",
    page: 2,
  },
  {
    predicate: "lease.cam_admin_fee",
    value: {
      rate: 0.1,
      base: "actual",
      excluded_from_base: ["real estate taxes", "insurance"],
    },
    quote:
      "administrative fee of ten percent (10%) of actual Operating Expenses other than real estate taxes and insurance",
    page: 2,
  },
  {
    predicate: "lease.cam_cap_rate",
    value: { rate: 0.05 },
    quote:
      "shall not increase by more than five percent (5%) per year over the prior year",
    page: 2,
  },
  {
    predicate: "lease.operating_expense_base_year",
    value: 2022,
    quote: "The Base Year shall be calendar year 2022",
    page: 2,
  },
];

/** The landlord's 2025 statement for Suite 300 (two pages). Building-level lines, tenant-level charge. */
export const STATEMENT_PAGES = [
  `Quillon Tower Operating Expense Statement (fictional fixture): the 2025 statement is dated March 1, 2026 and was received March 10, 2026. Tenant's share applied: 10.00%. Real estate taxes $400,000. Insurance $100,000. Janitorial $150,000. Repairs and maintenance $120,000. Landscaping $80,000. Roof replacement $60,000.`,
  `Total Operating Expenses $910,000. Administrative fee: 10% of $910,000 = $91,000 (building level). Tenant's total charge for 2025: $100,100.`,
];

export const STATEMENT_CANDIDATES = [
  {
    predicate: "statement.share_applied",
    value: { share: 0.1 },
    quote: "Tenant's share applied: 10.00%",
    page: 1,
  },
  {
    predicate: "statement.line",
    value: {
      label: "Real estate taxes",
      amount: 400000,
    },
    quote: "Real estate taxes $400,000",
    page: 1,
  },
  {
    predicate: "statement.line",
    value: {
      label: "Insurance",
      amount: 100000,
    },
    quote: "Insurance $100,000",
    page: 1,
  },
  {
    predicate: "statement.line",
    value: {
      label: "Janitorial",
      amount: 150000,
    },
    quote: "Janitorial $150,000",
    page: 1,
  },
  {
    predicate: "statement.line",
    value: {
      label: "Repairs and maintenance",
      amount: 120000,
    },
    quote: "Repairs and maintenance $120,000",
    page: 1,
  },
  {
    predicate: "statement.line",
    value: {
      label: "Landscaping",
      amount: 80000,
    },
    quote: "Landscaping $80,000",
    page: 1,
  },
  {
    predicate: "statement.line",
    value: {
      label: "Roof replacement",
      amount: 60000,
    },
    quote: "Roof replacement $60,000",
    page: 1,
  },
  {
    predicate: "statement.total",
    value: { amount: 910000 },
    quote: "Total Operating Expenses $910,000",
    page: 2,
  },
  {
    predicate: "statement.admin_fee",
    value: { rate: 0.1, base_amount: 910000, amount: 91000 },
    quote: "Administrative fee: 10% of $910,000 = $91,000",
    page: 2,
  },
  {
    predicate: "statement.tenant_charge",
    value: { amount: 100100 },
    quote: "Tenant's total charge for 2025: $100,100",
    page: 2,
  },
];

/** Dates the statement carries, entered as the period fact. */
export const STATEMENT_PERIOD = {
  predicate: "statement.period",
  value: {
    year: 2025,
    statement_date: "2026-03-01",
    received_date: "2026-03-10",
  },
  quote:
    "the 2025 statement is dated March 1, 2026 and was received March 10, 2026",
  page: 1,
};

// ---- a second lease, a rent roll and a vacant suite (landlord, lender, buyer, broker jobs) --------

export const TENANT_2 = "Fennel Ledger Co";

export const LEASE_2_PAGES = [
  `OFFICE LEASE (fictional fixture, state code 99). This Lease is entered into by Marrow Street Holdings LLC ("Landlord") and Fennel Ledger Co ("Tenant"). The Premises are Suite 310 of Quillon Tower, containing approximately 2,000 rentable square feet. The Commencement Date is July 1, 2021. The Term shall expire on June 30, 2030. Base Rent is $28.00 per rentable square foot per year from July 1, 2021 through June 30, 2030.`,
];

export const LEASE_2_CANDIDATES = [
  {
    predicate: "lease.tenant",
    value: TENANT_2,
    quote: `Fennel Ledger Co ("Tenant")`,
    page: 1,
  },
  {
    predicate: "lease.suite",
    value: "310",
    quote: "The Premises are Suite 310 of Quillon Tower",
    page: 1,
  },
  {
    predicate: "lease.rentable_area_sf",
    value: 2000,
    quote: "containing approximately 2,000 rentable square feet",
    page: 1,
  },
  {
    predicate: "lease.commencement_date",
    value: "2021-07-01",
    quote: "The Commencement Date is July 1, 2021",
    page: 1,
  },
  {
    predicate: "lease.expiration_date",
    value: "2030-06-30",
    quote: "The Term shall expire on June 30, 2030",
    page: 1,
  },
  {
    predicate: "lease.base_rent_schedule",
    value: [{ from: "2021-07-01", to: "2030-06-30", annual_rent_psf: 28 }],
    quote:
      "Base Rent is $28.00 per rentable square foot per year from July 1, 2021 through June 30, 2030",
    page: 1,
  },
];

/** Lease 1's lines for a roll check (suite and rent schedule), as candidates on LEASE_PAGES. */
export const LEASE_1_ROLL_CANDIDATES = [
  {
    predicate: "lease.suite",
    value: "300",
    quote: "The Premises are Suite 300 of Quillon Tower",
    page: 1,
  },
  {
    predicate: "lease.base_rent_schedule",
    value: [{ from: "2023-01-01", to: "2032-12-31", annual_rent_psf: 30 }],
    quote:
      "Base Rent is $30.00 per rentable square foot per year from January 1, 2023 through December 31, 2032",
    page: 3,
  },
];

/** The owner's rent roll as of November 1, 2026. Suite 310's expiration is wrong on purpose. */
export const ROLL_PAGES = [
  `Quillon Tower rent roll as of November 1, 2026 (fictional fixture). Suite 300, Tarn Analytics Inc, 5,000 SF, lease start 01/01/2023, expires 12/31/2032, base rent $150,000 per year ($30.00/SF). Suite 310, Fennel Ledger Co, 2,000 SF, lease start 07/01/2021, expires 06/30/2031, base rent $56,000 per year ($28.00/SF). Suite 320, vacant, 3,000 SF.`,
];

export function rollCandidates(): Record<string, unknown>[][] {
  const q300 =
    "Suite 300, Tarn Analytics Inc, 5,000 SF, lease start 01/01/2023, expires 12/31/2032, base rent $150,000 per year ($30.00/SF)";
  const q310 =
    "Suite 310, Fennel Ledger Co, 2,000 SF, lease start 07/01/2021, expires 06/30/2031, base rent $56,000 per year ($28.00/SF)";
  const line = (
    q: string,
    t: string,
    s: string,
    sf: number,
    st: string,
    ex: string,
    rent: number,
    psf: number,
  ) => [
    { predicate: "rent_roll.tenant_name", value: t, quote: q, page: 1 },
    { predicate: "rent_roll.suite", value: s, quote: q, page: 1 },
    { predicate: "rent_roll.rentable_area_sf", value: sf, quote: q, page: 1 },
    { predicate: "rent_roll.lease_start_date", value: st, quote: q, page: 1 },
    {
      predicate: "rent_roll.lease_expiration_date",
      value: ex,
      quote: q,
      page: 1,
    },
    { predicate: "rent_roll.base_rent_annual", value: rent, quote: q, page: 1 },
    { predicate: "rent_roll.base_rent_psf", value: psf, quote: q, page: 1 },
  ];
  return [
    line(q300, TENANT, "300", 5000, "2023-01-01", "2032-12-31", 150000, 30),
    line(q310, TENANT_2, "310", 2000, "2021-07-01", "2031-06-30", 56000, 28),
    [
      {
        predicate: "rent_roll.rentable_area_sf",
        value: 3000,
        quote: "Suite 320, vacant, 3,000 SF",
        page: 1,
      },
    ],
  ];
}
