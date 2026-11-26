// calc_direct_cap and calc_dcf_pro_forma return a value computed from the caller's own rate. Each
// result says so in plain words (in its warnings, which a caller must relay), and the notice never
// changes a number.
import assert from "node:assert/strict";
import test from "node:test";

import { VALUE_ARITHMETIC_NOTICE, dcfProForma, directCap } from "./index.ts";

const DCF = {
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
};

test("the notice says it is arithmetic on the caller's inputs, not an appraisal or opinion of value", () => {
  assert.match(
    VALUE_ARITHMETIC_NOTICE,
    /Arithmetic on the rates and inputs you supplied/,
  );
  assert.match(
    VALUE_ARITHMETIC_NOTICE,
    /not an appraisal or an opinion of value/,
  );
});

test("calc_direct_cap carries the notice, with a rate and with only a price", () => {
  const withRate = directCap({ noi: 208000, cap_rate: 0.065 } as never);
  assert.ok(withRate.warnings.includes(VALUE_ARITHMETIC_NOTICE));
  assert.equal(withRate.value.stabilized_value !== null, true);
  const priceOnly = directCap({ noi: 208000, price: 3200000 } as never);
  assert.ok(priceOnly.warnings.includes(VALUE_ARITHMETIC_NOTICE));
  assert.equal(
    priceOnly.warnings.filter((w) => w === VALUE_ARITHMETIC_NOTICE).length,
    1,
  );
});

test("calc_dcf_pro_forma carries the notice", () => {
  const r = dcfProForma(DCF as never);
  assert.equal(
    r.warnings.filter((w) => w === VALUE_ARITHMETIC_NOTICE).length,
    1,
  );
});
