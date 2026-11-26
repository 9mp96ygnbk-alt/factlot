"""Input errors carry `fields` and `fix` as the TypeScript side does (packages/tools/src/actionable.ts); `issues` stay as the check made them."""

import unittest

import factlot


class Actionable(unittest.TestCase):
    def test_id_that_does_not_parse_names_its_field(self):
        for tool in ("registry_tx_equity_candidates", "id_parse"):
            e = factlot.run_tool(tool, {"urn": "nonsense"})
            self.assertEqual(e["fields"], ["urn"], tool)
            self.assertIn("nonsense", e["message"])
            self.assertIn("urn", e["fix"].lower())

    def test_every_tool_says_what_to_change(self):
        bad = []
        for t in factlot.tool_definitions():
            for args in ({}, {"zzz_not_a_field": 1}):
                e = factlot.run_tool(t["name"], args)
                if "error" not in e or e["error"] == "RegistryUnavailable":
                    continue
                if not e.get("fields") or e["fields"][0] not in e["message"] or len(e.get("fix", "")) <= 10:
                    bad.append((t["name"], args, str(e)[:160]))
        self.assertEqual(bad, [])

    def test_issues_are_unchanged_and_errors_not_about_input_get_nothing(self):
        e = factlot.run_tool("calc_npv", {"cash_flows": [-100, 10], "rate": 0.1, "zzz": 1})
        self.assertEqual(e["issues"][0]["path"], "zzz")
        self.assertEqual(e["fields"], ["zzz"])
        self.assertIn("remove zzz", e["fix"])
        u = factlot.run_tool("no_such_tool", {})
        self.assertEqual(u["error"], "UnknownTool")
        self.assertNotIn("fix", u)

    def test_long_field_names_are_cut_to_64_characters(self):
        for key in ("Q" * 200000, "sk_live_" + "Z" * 100):
            e = factlot.run_tool("calc_npv", {"cash_flows": [-100, 10], "rate": 0.1, key: 1})
            self.assertLess(len(e["fix"]), 600)
            self.assertLess(len(e["message"]), 600)
            self.assertNotIn(key[:65], e["fix"])
            self.assertNotIn(key[:65], e["message"])
            self.assertEqual(e["issues"][0]["path"], key)


if __name__ == "__main__":
    unittest.main()
