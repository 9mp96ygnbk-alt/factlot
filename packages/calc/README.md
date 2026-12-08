# @factlot/calc

**26 deterministic, traceable Commercial Real Estate (CRE) calculators for Houston & US markets.**

Built for CRE underwriting, brokerage, leasing, property tax protest, and AI agents so models never hallucinate lease or loan math in context. Every result includes `steps` (a verifiable audit trail), `warnings`, and a versioned `formula` ID.

- **Interactive Calculators:** [https://factlot.com/calculators/](https://factlot.com/calculators/)
- **Texas Property Tax Unequal Appraisal (§41.43 / §42.26):** [https://factlot.com/calculators/texas-unequal-appraisal/](https://factlot.com/calculators/texas-unequal-appraisal/)
- **Greater Houston CRE & HCAD:** [https://factlot.com/houston/](https://factlot.com/houston/)
- **Hosted MCP Server:** `https://api.factlot.com/mcp` · **Local MCP:** `npx -y @factlot/mcp`

## Install

```bash
npm install @factlot/calc
```

## Included Calculators

- **Leasing & Operations:** Rent schedules, Net Effective Rent (NER), proposal comparison, percentage rent, CAM reconciliation (cumulative/non-cumulative caps, gross-ups), ASC 842 lease remeasurement, WALT, Lease vs. Own, Renew vs. Relocate
- **Valuation, Debt & Equity:** NOI, Cap Rate, Loan sizing (DSCR, LTV, Debt Yield), loan prepayment and defeasance, NPV, IRR, waterfall distributions, hotel operating metrics (USALI)
- **Texas & Houston Property Tax:** Unequal appraisal median & assessment ratio math for Harris County (HCAD) and Texas commercial properties

Part of [FactLot](https://factlot.com) — the open fact layer for Houston and US commercial real estate AI agents ([GitHub](https://github.com/9mp96ygnbk-alt/factlot) · [FactLease](https://factlease.com)).

License: Apache-2.0
