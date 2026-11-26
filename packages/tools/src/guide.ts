/**
 * What an agent needs to know to call a tool without reading anything else: what it needs, one
 * worked call, what it costs and what it never does. Every tool's description ends with these
 * four statements (`withGuide`), built from this table and from the tool's own input schema, so
 * the REST API, MCP, OpenAPI, every provider format and the Python twin carry the same words.
 * A test (guide.test.ts) fails for a tool without an entry, an example the tool refuses, or a
 * cost that is not one of the classes below.
 */

/** The cost classes, and the words each is stated with. The hosted router meters by these rules. */
export const COST_TEXT = {
  free: "free, not counted as a registry lookup or a report",
  unmetered:
    "free and never counted (call it before a registry lookup to see what is loaded)",
  lookup: "counted as one registry lookup",
  report:
    "counted as a report (free 3 a month per IP address, Pro 50, Team 1,000)",
  summary:
    "free callers get a summary only; the whole answer needs a Pro or Team key",
  pro: "needs a Pro or Team key (free callers get PlanRequired)",
} as const;
export type CostClass = keyof typeof COST_TEXT;

export interface ToolGuide {
  cost: CostClass;
  /** Added to the cost words: what else the plan decides for this tool. */
  costNote?: string;
  /** One worked call: the arguments, as the tool takes them. A test runs them through the tool's input check. */
  example: unknown;
  /** What the tool never does (one clause). */
  never: string;
  /** The input in words, where the tool's required fields do not say it (a fact's shape, a nested object). */
  shape?: string;
  /** For tools outside the catalog: what the input needs (the catalog's come from the schema). */
  needs?: string;
}

const FACT =
  'each fact is {"id", "subject" (a fl:lease:... ID), "predicate", "value", "as_of" (YYYY-MM-DD), "provenance": {"method": "extracted", "sources": [{"document_id": "fl:document:sha256-<64 hex>", "page", "quote"}]}}, the quote stating the value';

const LEASE_FACT = {
  id: "flf_a1",
  subject: "fl:lease:01jbx3k8q2v7m9c4t6w8y0a2b4",
  predicate: "lease.pro_rata_share",
  value: 0.08,
  as_of: "2026-03-01",
  provenance: {
    method: "extracted",
    sources: [
      {
        document_id: `fl:document:sha256-${"a".repeat(64)}`,
        page: 3,
        quote: "Tenant's Proportionate Share is 8.00%",
      },
    ],
  },
};
const STATEMENT_FACT = {
  ...LEASE_FACT,
  id: "flf_s1",
  predicate: "statement.tenant_charge",
  value: { amount: 48000 },
  provenance: {
    method: "extracted",
    sources: [
      {
        document_id: `fl:document:sha256-${"b".repeat(64)}`,
        page: 1,
        quote: "Tenant's total charge for 2025: $48,000.00",
      },
    ],
  },
};
const ROLL_FACT = {
  ...LEASE_FACT,
  id: "flf_r1",
  predicate: "rent_roll.rentable_area_sf",
  value: 5000,
  provenance: {
    method: "extracted",
    sources: [
      {
        document_id: `fl:document:sha256-${"d".repeat(64)}`,
        page: 1,
        quote: "Suite 200 5,000 SF",
      },
    ],
  },
};
/** What fact_package_create returns as package, for the one fact above. */
const PACKAGE = {
  format: "factlot.fact_package",
  version: 1,
  documents: [
    {
      document_id: `fl:document:sha256-${"a".repeat(64)}`,
      sha256: "a".repeat(64),
    },
  ],
  facts: [LEASE_FACT],
  integrity: {
    hash: "sha256",
    canonicalization: "RFC 8785 (JCS)",
    tree: "RFC 6962 Merkle tree hash",
    leaf_hashes: [
      "f5a953a08fdff21e23e5a333c62355dd1010ebbbc3d17794cdbe28641b41f18b",
    ],
    merkle_root:
      "f5a953a08fdff21e23e5a333c62355dd1010ebbbc3d17794cdbe28641b41f18b",
    digest: "1d40b244a0db9dfcfa6ad5baa76f717cc8e5707560df76f8a95563ef3db67213",
  },
};
const STATUS_LINK =
  "https://factlot.com/record/#/r/3f2b8c1e-5d4a-4b7e-9c1a-2e6f0a8d7b31/AbC123xyz";
const PARCEL = "fl:parcel:us-48201:0011440000001";
const URN_NEVER = "guesses a parcel from a partial match";

export const TOOL_GUIDE: Record<string, ToolGuide> = {
  calc_rent_schedule: {
    cost: "free",
    example: {
      commencement_date: "2026-01-01",
      term_months: 60,
      area_sf: 10000,
      starting_rent_psf_annual: 30,
      escalation: { type: "percent", rate: 0.03 },
    },
    never: "estimates a market rent or assumes an escalation you did not give",
  },
  calc_net_effective_rent: {
    cost: "free",
    example: {
      schedule: {
        commencement_date: "2026-01-01",
        term_months: 120,
        area_sf: 10000,
        starting_rent_psf_annual: 40,
        abated_months: [1, 2, 3, 4, 5, 6],
      },
      ti_allowance_psf: 50,
      leasing_commissions: 100000,
      discount_rate_annual: 0.08,
    },
    never: "picks a discount rate or counts a cost you did not enter",
  },
  calc_compare_proposals: {
    cost: "free",
    example: {
      proposals: [
        {
          name: "Greenway",
          schedule: {
            commencement_date: "2027-01-01",
            term_months: 84,
            area_sf: 12000,
            starting_rent_psf_annual: 28,
          },
          ti_allowance_psf: 40,
          operating_expenses: { type: "gross", expense_psf_annual: 12 },
        },
        {
          name: "Galleria",
          schedule: {
            commencement_date: "2027-01-01",
            term_months: 84,
            area_sf: 12000,
            starting_rent_psf_annual: 14,
          },
          ti_allowance_psf: 45,
          operating_expenses: { type: "gross", expense_psf_annual: 14 },
        },
      ],
    },
    never: "recommends a proposal: it ranks them on the measures you can read",
  },
  calc_multifamily_rent_roll: {
    cost: "free",
    example: { lease: { lease_rent: 2200, lease_term_months: 12 } },
    never: "treats a vacant unit as occupied or guesses a market rent",
  },
  calc_percentage_rent: {
    cost: "free",
    example: { gross_sales: 5000000, rate: 0.06, base_rent_annual: 240000 },
    never: "reads sales from a document: you give the gross sales",
  },
  calc_cam_reconciliation: {
    cost: "free",
    example: {
      year: 2025,
      pro_rata_share: 0.05,
      expenses: [
        { category: "common area maintenance", amount: 50000 },
        { category: "real estate taxes", amount: 62000, controllable: false },
      ],
    },
    never: "decides what the lease allows: it applies the terms you enter",
  },
  calculate_batch: {
    cost: "free",
    example: {
      calculations: [
        {
          tool: "calc_capex_recovery",
          arguments: { cost: 250000, amortization_years: 7 },
          id: "roof",
        },
      ],
    },
    never:
      "runs anything but the calc_ calculators named in each item, or reads a lease: each item's arguments are the ones you enter",
  },
  calc_cam_reconciliation_batch: {
    cost: "free",
    example: {
      year: 2026,
      expenses: [
        { category: "taxes", amount: 200000, controllable: false },
        { category: "janitorial", amount: 100000, variable: true },
      ],
      tenants: [
        { name: "A", pro_rata_share: 0.6 },
        { name: "B", pro_rata_share: 0.4 },
      ],
    },
    never: "reads a lease: each tenant's terms are the ones you enter",
  },
  calc_capex_recovery: {
    cost: "free",
    example: { cost: 250000, amortization_years: 7 },
    never: "decides whether a capital item is recoverable under the lease",
  },
  calc_debt_sizing: {
    cost: "free",
    example: {
      noi: 1000000,
      rate_annual: 0.06,
      amortization_years: 30,
      min_dscr: 1.25,
    },
    never: "quotes a lender's terms: the rate and the tests are yours",
  },
  calc_lease_remeasurement_asc842: {
    cost: "free",
    example: {
      classification: "operating",
      payments: [
        { period: 1, amount: 1000 },
        { period: 2, amount: 1000 },
      ],
      remaining_periods: 4,
      discount_rate_annual: 0.05,
      discount_rate_updated: true,
      liability_before: 3800,
      rou_asset_before: 3800,
      event: "modification_extend_term",
    },
    never: "decides the lease classification or gives accounting advice",
  },
  calc_prepayment_and_defeasance: {
    cost: "free",
    example: {
      balance: 1000000,
      note_rate_annual: 0.04,
      remaining_term_months: 24,
      amortization_months: 0,
      prepayment: { type: "defeasance", replacement_yield: 0.06 },
    },
    never: "reads the loan document: the note's terms are the ones you enter",
  },
  calc_walt: {
    cost: "free",
    example: {
      as_of: "2026-01-01",
      leases: [
        { expiration_date: "2031-01-01", area_sf: 10000, annual_rent: 500000 },
        { expiration_date: "2028-01-01", area_sf: 30000, annual_rent: 600000 },
      ],
    },
    never: "assumes a renewal: a lease counts to its expiration date",
  },
  calc_npv: {
    cost: "free",
    example: { cash_flows: [-100, 10, 10, 110], rate: 0.1 },
    never: "picks the discount rate or the period length for you",
  },
  calc_irr: {
    cost: "free",
    example: { cash_flows: [-100, 230, -132] },
    never:
      "hides a second solution: several IRRs are all returned with a warning",
  },
  calc_lease_vs_own: {
    cost: "free",
    example: {
      horizon_years: 5,
      discount_rate_annual: 0.08,
      lease: {
        rent: {
          type: "schedule",
          annual_rent: [100000, 103000, 106000, 109000, 112000],
        },
      },
      own: {
        purchase_price: 1000000,
        loan: { amount: 700000, rate_annual: 0.06, amortization_years: 25 },
        residual: { type: "value", amount: 1100000 },
      },
    },
    never:
      "gives tax or investment advice: it shows the cash flows of both choices",
  },
  calc_renew_vs_relocate: {
    cost: "free",
    example: {
      horizon_months: 60,
      discount_rate_annual: 0.08,
      renew: {
        schedule: {
          commencement_date: "2027-01-01",
          area_sf: 12000,
          starting_rent_psf_annual: 20,
        },
      },
      relocate: {
        schedule: {
          commencement_date: "2027-01-01",
          area_sf: 12000,
          starting_rent_psf_annual: 18,
        },
        moving_cost: 300000,
      },
    },
    never: "recommends renewing or moving: it compares the costs you enter",
  },
  calc_hotel_metrics: {
    cost: "free",
    example: { nights: 30, rooms: 80, rooms_sold: 1680, room_revenue: 302400 },
    never: "reads a hotel statement: you give the nights, rooms and revenue",
  },
  calc_dcf_pro_forma: {
    cost: "free",
    example: {
      hold_years: 5,
      leases: [
        {
          name: "Whole building",
          area_sf: 10000,
          rent_psf_annual: 20,
          months_remaining: 120,
          market_rent_psf_annual: 20,
        },
      ],
      market_leasing: {
        renewal_probability: 0.7,
        lease_term_months: 60,
        downtime_months: 6,
      },
      operating_expenses_psf_annual: 8,
      exit_cap_rate: 0.08,
      discount_rate: 0.08,
    },
    never:
      "values a property or picks a cap rate, rent growth or discount rate",
  },
  calc_direct_cap: {
    cost: "free",
    example: { noi: 208000, price: 3200000, noi_basis: "trailing_12" },
    never: "chooses a cap rate or states a market value",
  },
  calc_amortization_schedule: {
    cost: "free",
    example: {
      principal: 5000000,
      rate_annual: 0.065,
      term_months: 120,
      amortization_months: 360,
    },
    never: "quotes a loan or adds fees you did not enter",
  },
  calc_equity_waterfall: {
    cost: "free",
    example: {
      cash_flows: [-5000000, 400000, 400000, 400000, 400000, 6500000],
      lp_share: 0.9,
      tiers: [{ until_irr: 0.1, promote: 0 }],
      residual_promote: 0.2,
    },
    never: "reads a partnership agreement: the tiers are the ones you enter",
  },
  calc_exchange_1031: {
    cost: "free",
    example: {
      relinquished_transfer_date: "2026-09-15",
      relinquished: { sale_price: 1000000 },
      identified_properties: [
        { name: "A", fair_market_value: 900000, identified_date: "2026-11-01" },
      ],
    },
    never:
      "gives tax advice or says an exchange qualifies: it counts the days and the dollars",
  },
  calc_critical_dates: {
    cost: "free",
    example: {
      expiration_date: "2032-02-29",
      renewal_option: { count: 1, term_months: 12, notice_months: 6 },
    },
    never:
      "reads the lease: the option terms are the ones you enter, and it is not for protest deadlines",
  },
  calc_reconcile_dcf: {
    cost: "free",
    example: {
      dcf: {
        hold_years: 5,
        leases: [
          {
            name: "Suite A",
            area_sf: 10000,
            rent_psf_annual: 30,
            months_remaining: 24,
            market_rent_psf_annual: 32,
          },
        ],
        market_leasing: {
          renewal_probability: 0.55,
          lease_term_months: 60,
          downtime_months: 1,
        },
        operating_expenses_psf_annual: 9,
        exit_cap_rate: 0.07,
        discount_rate: 0.08,
      },
      other: {
        lines: [{ label: "General Vacancy", values: [-56500, -57745] }],
      },
    },
    never:
      "says which system is right: it lines the other system's numbers up against the recomputed ones and names each difference",
  },
  calc_reconcile_cam: {
    cost: "free",
    example: {
      cam: {
        year: 2026,
        expenses: [{ category: "Janitorial", amount: 96000 }],
        tenants: [{ name: "Suite 100", pro_rata_share: 0.12 }],
      },
      other: { tenants: [{ tenant: "Suite 100", billed_amount: 11520 }] },
    },
    never: "says which system is right: it names each difference and its cause",
  },
  calc_tx_unequal_appraisal: {
    cost: "free",
    example: {
      tax_year: 2027,
      subject: {
        value: 800000,
        value_basis: "market",
        improvement_area_sf: 10000,
      },
      comparables: [
        { value: 750000, value_basis: "market", improvement_area_sf: 10000 },
        { value: 820000, value_basis: "market", improvement_area_sf: 10000 },
        { value: 790000, value_basis: "market", improvement_area_sf: 10000 },
      ],
    },
    never:
      "selects comparables, reads the appraisal roll or gives appraisal, legal or tax advice",
  },
  rules_tx_property_tax_protest_deadline: {
    cost: "free",
    example: { tax_year: 2027, notice_delivered_date: "2027-04-20" },
    never:
      "files a protest or gives legal advice: it states the statutory dates and their basis",
  },
  rules_tx_property_tax_protest_deadline_batch: {
    cost: "free",
    example: {
      items: [
        { id: "A", tax_year: 2027, notice_delivered_date: "2027-04-20" },
        { id: "B", tax_year: 2027 },
      ],
    },
    never: "files a protest or gives legal advice",
  },
  id_parcel: {
    cost: "free",
    example: { state_fips: "06", county_fips: "037", apn: "5432-001-012" },
    never: "checks that the parcel exists: it builds the ID from what you give",
  },
  id_entity: {
    cost: "free",
    example: { jurisdiction: "us-de", registry_number: "7654-321" },
    never: "looks an entity up: it builds the ID from what you give",
  },
  id_space: {
    cost: "free",
    example: {
      building_urn: "fl:building:us-48201:77002:1000-louisiana-st",
      suite: "1200",
    },
    never: "checks that the suite exists",
  },
  id_building: {
    cost: "free",
    example: {
      state_fips: "48",
      county_fips: "201",
      zip: "77002",
      street: "1000 Louisiana St",
    },
    never: "geocodes or checks the address",
  },
  id_document: {
    cost: "free",
    example: { content_base64: "SGVsbG8=" },
    never: "stores or reads the document: the ID is a hash of its bytes",
  },
  id_parse: {
    cost: "free",
    example: { urn: PARCEL },
    never: "looks the ID up: it only checks the form",
  },
  fact_validate: {
    cost: "free",
    shape: FACT,
    example: { fact: LEASE_FACT },
    never:
      "decides whether a fact is true: it checks the shape and that the quote states the value",
  },
  doc_verify_facts: {
    cost: "free",
    shape:
      "document is {pages (an array of page texts), sha256, title}; each candidate is {predicate, value, quote, page}",
    example: {
      document: {
        pages: ["Tenant's Proportionate Share is 8.00%"],
        sha256: "c".repeat(64),
        title: "Lease",
      },
      candidates: [
        {
          predicate: "lease.pro_rata_share",
          value: 0.08,
          quote: "Tenant's Proportionate Share is 8.00%",
          page: 1,
        },
      ],
      as_of: "2026-03-01",
    },
    never:
      "reads the document itself: you extract each value and its quote, and it keeps only what the quote states",
  },
  doc_abstract_lease: {
    cost: "free",
    shape:
      "documents is the lease and each amendment: {role (original or amendment), title, sha256, pages (page texts), candidates [{predicate, value, quote, page}]}",
    example: {
      documents: [
        {
          role: "original",
          title: "Lease",
          sha256: "c".repeat(64),
          pages: ["Tenant's Proportionate Share is 8.00%"],
          candidates: [
            {
              predicate: "lease.pro_rata_share",
              value: 0.08,
              quote: "Tenant's Proportionate Share is 8.00%",
              page: 1,
            },
          ],
        },
      ],
      as_of: "2026-03-01",
    },
    never: "reads a document itself or guesses a term the text does not state",
  },
  doc_compare: {
    cost: "free",
    shape:
      "lease_facts are verified facts (see fact_validate); each asserted item is {predicate, value, label}",
    example: {
      lease_facts: [LEASE_FACT],
      asserted: [
        { predicate: "lease.pro_rata_share", value: 0.09, label: "Estoppel" },
      ],
    },
    never:
      "decides which side is right: it lists each difference with the lease's quote",
  },
  doc_verify_claim: {
    cost: "free",
    example: {
      document: {
        pages: ["Tenant's Proportionate Share is 8.00%"],
        sha256: "c".repeat(64),
        title: "Lease",
      },
      claim: { predicate: "lease.pro_rata_share", value: 0.08 },
      quote: "Tenant's Proportionate Share is 8.00%",
      page: 1,
    },
    never:
      "finds the quote for you or accepts a claim the quote does not state",
  },
  doc_spread_statement: {
    cost: "free",
    example: {
      document: {
        pages: ["Rental income 120,000"],
        sha256: "c".repeat(64),
        title: "T-12",
      },
      property_type: "commercial",
      lines: [
        {
          label: "Rental income",
          amount: 120000,
          quote: "Rental income 120,000",
          page: 1,
        },
      ],
    },
    never:
      "invents a line or moves an amount to a category the label does not support",
  },
  doc_check_use_conflict: {
    cost: "free",
    example: {
      facts: [LEASE_FACT],
      proposed_use: { text: "Fitness studio", category: "fitness" },
    },
    never:
      "gives a legal opinion: it lists the exclusive and use clauses that may conflict, with quotes",
  },
  doc_predicates: {
    cost: "free",
    example: { prefix: "lease." },
    never:
      "extracts anything from a document: it lists the predicates a fact may use",
  },
  fact_package_create: {
    cost: "free",
    example: { facts: [LEASE_FACT] },
    never:
      "signs the package or sends it: fact_package_send sends, and signing stays with the key holder",
  },
  fact_package_verify: {
    cost: "free",
    example: { package: PACKAGE },
    never: "vouches for the facts: it checks the package's hash and signature",
  },
  audit_expense_statement: {
    cost: "summary",
    costNote: "(one whole document in total for an email-verified free key)",
    shape: `lease_facts and statement_facts are lists of verified facts, ${FACT}; lease_facts use lease.* predicates (lease.pro_rata_share first), statement_facts use statement.* predicates (statement.line, statement.total, statement.tenant_charge, ...), and the field descriptions give each value's shape and level`,
    example: {
      lease_facts: [LEASE_FACT],
      statement_facts: [STATEMENT_FACT],
      as_of: "2026-06-01",
    },
    never:
      "calls a difference an overcharge, gives legal advice, or reads a lease or statement: it audits the facts you give and lists the checks it could not run",
  },
  audit_expense_portfolio: {
    cost: "summary",
    costNote: "(a free key's one whole document does not cover it)",
    shape: `audits is up to 50 locations, each {label, landlord, lease_facts, statement_facts}, with the facts as audit_expense_statement takes them`,
    example: {
      audits: [
        {
          label: "Alder Court",
          landlord: "Alder Court Holdings LLC",
          lease_facts: [LEASE_FACT],
          statement_facts: [STATEMENT_FACT],
        },
      ],
      as_of: "2026-06-01",
    },
    never:
      "merges locations or averages their findings: each location is audited on its own facts",
  },
  estoppel_prepare: {
    cost: "summary",
    costNote: "(one whole document in total for an email-verified free key)",
    shape: `lease_facts are verified facts, ${FACT}; parties is {tenant: {organisation}, landlord: {organisation}, requested_by: {organisation, role}}, premises is {label}`,
    example: {
      lease_facts: [LEASE_FACT],
      parties: {
        tenant: { organisation: "Birchwood Analytics Inc" },
        landlord: { organisation: "Alder Court Holdings LLC" },
        requested_by: { organisation: "First Lender", role: "lender" },
      },
      premises: { label: "Suite 200, Alder Court" },
      as_of: "2026-06-01",
    },
    never:
      "signs for the tenant: it prepares the statements and the tenant's answer page, and a statement the lease does not support is left out, not guessed",
  },
  rent_roll_certify: {
    cost: "summary",
    costNote: "(one whole document in total for an email-verified free key)",
    shape: `property is {label}; parties is {certifier: {organisation, role: borrower, seller or broker}, relying_party: {organisation, role}}; each roll line is {line_id, occupancy (occupied or vacant), facts: [verified facts, ${FACT}]}`,
    example: {
      property: { label: "Alder Court" },
      as_of: "2026-06-01",
      parties: {
        certifier: {
          organisation: "Alder Court Holdings LLC",
          role: "borrower",
        },
        relying_party: { organisation: "First Lender", role: "lender" },
      },
      roll_lines: [
        {
          line_id: "200",
          occupancy: "occupied",
          facts: [ROLL_FACT],
        },
      ],
    },
    never:
      "certifies the roll: the certifying party does, and each line is graded against the lease, never assumed to match",
  },
  fact_package_send: {
    cost: "free",
    costNote:
      "(a real send is recorded only with a FactLot key; without one it is a test)",
    shape:
      "package is a fact_package_create result; to and from are {organisation, person, email}; each item is {key, label, value, position (accept_theirs or state_ours), fact_ids}",
    example: {
      package: PACKAGE,
      kind: "fact_confirmation",
      title: "Confirm Suite 200 terms",
      subject: { label: "Suite 200, Alder Court" },
      from: {
        organisation: "First Lender",
        person: "A. Lee",
        email: "a.lee@example.com",
      },
      to: {
        organisation: "Alder Court Holdings LLC",
        person: "B. Cho",
        email: "b.cho@example.com",
      },
      items: [
        {
          key: "share",
          label: "Pro rata share",
          value: "8.00%",
          position: "accept_theirs",
          fact_ids: ["flf_a1"],
        },
      ],
      approved_by: "A. Lee",
      approval_confirmed: true,
    },
    never:
      "sends without approval_confirmed: true, or sends a package you have not reviewed; a sent package cannot be recalled",
  },
  fact_package_respond: {
    cost: "free",
    costNote:
      "(a package sent for real is answered only with a FactLot key; a test package is answered in test mode)",
    shape:
      "link is the link you were sent; each decision is {key, decision (agree or dispute), own_value and note (both required for dispute)}, one for every item the sender states",
    example: {
      link: STATUS_LINK,
      decisions: [
        { key: "share", decision: "agree" },
        {
          key: "roof",
          decision: "dispute",
          own_value: 0,
          note: "The lease excludes roof replacement from recoverable expenses.",
        },
      ],
      responded_by_name: "B. Cho",
      responded_by_org: "Alder Court Holdings LLC",
      approval_confirmed: true,
    },
    never:
      "decides an item for you, signs an estoppel, or answers without approval_confirmed: true and a decision for every item",
  },
  fact_package_status: {
    cost: "free",
    example: { status_link: STATUS_LINK },
    never:
      "changes a package or answers for the counterparty: it reports what the Record holds",
  },
  lease_comp_validate: {
    cost: "free",
    example: { fact: LEASE_FACT },
    never: "accepts a lease comp without its source quote and rights",
  },
  lease_comp_search: {
    cost: "free",
    example: { state: "TX", limit: 5 },
    never:
      "ranks comps as appraisal evidence: it lists the matching comps with their sources",
  },
  registry_get: {
    cost: "lookup",
    costNote:
      "(value history, recorded sales and as_of beyond the current record need a Pro or Team key)",
    example: { urn: PARCEL },
    never: `${URN_NEVER}, or looks up the owners of other parcels for you`,
  },
  registry_resolve_parcel: {
    cost: "lookup",
    example: { state_fips: "48", county_fips: "201", apn: "0011440000001" },
    never: URN_NEVER,
  },
  registry_resolve_external: {
    cost: "lookup",
    example: { system: "hcad", external_id: "0011440000001" },
    never: URN_NEVER,
  },
  registry_search_address: {
    cost: "lookup",
    example: { query: "1000 Louisiana St, Houston, TX" },
    never:
      "picks one parcel across counties or among several at one address: it returns the ambiguity",
  },
  registry_search_entities: {
    cost: "lookup",
    example: { query: "Alder Court Holdings" },
    never:
      "merges entities of the same name: each match is its own registered entity",
  },
  registry_owned_by: {
    cost: "lookup",
    costNote: "(a free caller gets the first three parcels)",
    example: { entity_urn: "fl:entity:us-de:7654321" },
    never:
      "links an owner of record to a person: it lists parcels held by a registered entity",
  },
  registry_recorded_facts: {
    cost: "pro",
    costNote: "(for a paying key it also counts as one registry lookup)",
    example: { urn: PARCEL },
    never:
      "reads deeds for you: it returns the recorded facts the registry holds, each with its source",
  },
  registry_coverage: {
    cost: "unmetered",
    example: {},
    never:
      "says a parcel is absent: a miss outside the regions listed means not loaded",
  },
  registry_tx_equity_candidates: {
    cost: "lookup",
    costNote: "(tax_year and the subject's history need a Pro or Team key)",
    example: { urn: PARCEL },
    never:
      "selects comparables for you, or looks up their owners: you review and edit the candidates",
  },
  registry_tx_equity_candidates_batch: {
    cost: "pro",
    costNote: "(each subject counts as the lookup its single call would)",
    example: { subjects: [{ id: "A", urn: PARCEL }] },
    never: "selects comparables for you, or looks up their owners",
  },
  registry_lookup_batch: {
    cost: "pro",
    costNote: "(each item counts as the lookup its single call would)",
    example: { items: [{ ref: "A", urn: PARCEL }] },
    never: "picks a parcel for an ambiguous item: it returns the ambiguity",
  },
  search: {
    cost: "free",
    needs: "query",
    example: { query: "cam reconciliation" },
    never:
      "searches the web or the registry: it searches FactLot's own tool and specification documents",
  },
  fetch: {
    cost: "free",
    needs: "id (from search)",
    example: { id: "tool:calc_npv" },
    never: "fetches a URL: the id comes from search",
  },
  schema_get: {
    cost: "free",
    needs: "no input",
    example: {},
    never: "validates a fact: fact_validate does",
  },
  account_status: {
    cost: "pro",
    needs: "no input",
    example: {},
    never: "changes the plan or the key, or shows the key",
  },
  account_usage: {
    cost: "pro",
    needs: "nothing; days (optional, 1 to 90) sets how far back",
    example: { days: 7 },
    never: "counts itself as a lookup or a report",
  },
  report_create: {
    cost: "report",
    costNote:
      "(a report of a paid-only kind needs a Pro or Team key; the registry-backed property_sheet also counts one lookup)",
    needs:
      "kind (the document), format (pdf, xlsx or ics) and arguments (the tool's own arguments), plus optional context, title and prepared_for",
    example: {
      kind: "debt_sizing",
      format: "pdf",
      arguments: {
        noi: 1000000,
        rate_annual: 0.06,
        amortization_years: 30,
        min_dscr: 1.25,
      },
    },
    never:
      "uses a model, or builds a number from a result you send: it runs the tool on the arguments and prints that run",
  },
  doc_extract_lease: {
    cost: "pro",
    costNote: "(pages count against the plan's monthly ingest allowance)",
    needs:
      "document: exactly one of pages (page texts), text, pdf_base64 or url, with an optional title",
    example: {
      document: {
        text: "Tenant's Proportionate Share is 8.00%",
        title: "Lease",
      },
    },
    never:
      "keeps a value the lease's own words do not state: each value is checked against its verbatim quote and page",
  },
  report_narrative: {
    cost: "pro",
    costNote: "(one narrative from the plan's monthly allowance)",
    needs:
      "tool (the FactLot tool to narrate), audience (summary, client_memo or plain_english) and its input (FactLot runs the tool itself; required for Texas tools) or its result",
    example: {
      tool: "calc_npv",
      input: { cash_flows: [-100, 10, 10, 110], rate: 0.1 },
      audience: "summary",
    },
    never:
      "adds a number the tool did not return, or gives advice: a sentence with an unmatched figure is removed",
  },
  doc_read_pdf: {
    cost: "free",
    needs: "path (a PDF on this machine) or content_base64, with optional ocr",
    example: { path: "/Users/me/lease.pdf" },
    never:
      "runs OCR unless you name a backend, or leaves this machine: it reads the PDF's own text layer locally",
  },
  fact_package_sign: {
    cost: "free",
    needs:
      "package (from fact_package_create) and an optional key_id; the key is read from FACTLOT_SIGNING_KEY_FILE",
    example: { package: PACKAGE, key_id: "my-key" },
    never:
      "sends the key or the package anywhere: it signs locally and FactLot never sees the key",
  },
};

function needsFrom(required: readonly string[]): string {
  return required.length > 0
    ? `${required.join(", ")} (every other field is optional)`
    : "no required field (every field is optional)";
}

/**
 * The tool's description with its guide: what it needs, one worked call, its cost and what it
 * never does. `required` is the input schema's required field names, for a tool whose entry does
 * not say its input.
 */
export function withGuide(
  name: string,
  description: string,
  required?: readonly string[],
): string {
  const g = TOOL_GUIDE[name];
  if (!g || description.includes(" Needs: ")) return description;
  const needs = g.needs ?? needsFrom(required ?? []);
  const input = g.shape ? `${needs}; ${g.shape}` : needs;
  const cost = `${COST_TEXT[g.cost]}${g.costNote ? ` ${g.costNote}` : ""}; an input error is never counted`;
  return `${description.trimEnd()}\n\n Needs: ${input}. Example: ${name} ${JSON.stringify(g.example)}. Cost: ${cost}. Never: ${g.never}.`;
}
