"""calc_direct_cap and calc_dcf_pro_forma carry the plain notice that the value is arithmetic on the caller's inputs."""

import unittest

from factlot._core import VALUE_ARITHMETIC_NOTICE
from factlot.valuation import dcf_pro_forma, direct_cap

DCF = {
    "hold_years": 5,
    "leases": [{"name": "Whole building", "area_sf": 10000, "rent_psf_annual": 20, "months_remaining": 120,
                "market_rent_psf_annual": 20}],
    "market_leasing": {"renewal_probability": 0.7, "lease_term_months": 60, "downtime_months": 6},
    "operating_expenses_psf_annual": 8,
    "exit_cap_rate": 0.08,
    "discount_rate": 0.08,
}


class ValueNotice(unittest.TestCase):
    def test_text(self) -> None:
        self.assertIn("not an appraisal or an opinion of value", VALUE_ARITHMETIC_NOTICE)
        self.assertIn("Arithmetic on the rates and inputs you supplied", VALUE_ARITHMETIC_NOTICE)

    def test_direct_cap(self) -> None:
        for args in ({"noi": 208000, "cap_rate": 0.065}, {"noi": 208000, "price": 3200000}):
            r = direct_cap(args)
            self.assertEqual(r["warnings"].count(VALUE_ARITHMETIC_NOTICE), 1)

    def test_dcf(self) -> None:
        self.assertEqual(dcf_pro_forma(DCF)["warnings"].count(VALUE_ARITHMETIC_NOTICE), 1)


if __name__ == "__main__":
    unittest.main()
