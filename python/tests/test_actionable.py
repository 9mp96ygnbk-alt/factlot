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
            # A plain long key stays in full in issues (the shared vectors pin them); a key-shaped one is not
            # shown anywhere, issues included.
            if key.startswith("sk_live_"):
                self.assertNotIn("sk_live_", str(e))
                self.assertEqual(e["issues"][0]["path"], factlot.actionable.REDACTED_NAME)
            else:
                self.assertEqual(e["issues"][0]["path"], key)


if __name__ == "__main__":
    unittest.main()


class BatchItems(unittest.TestCase):
    def test_calculate_batch_item_errors_carry_fields_and_fix(self):
        key = "K" * 5000
        out = factlot.run_tool("calculate_batch", {"calculations": [
            {"tool": "calc_irr", "id": ""}, {"tool": "nope_x"}, {"tool": "calc_irr", "arguments": {"cash_flows": [-1, 2]}, key: 1}]})
        e = [r["error"] for r in out["results"]]
        self.assertEqual(e[0]["fields"], ["id"])
        self.assertEqual(e[0]["fix"], "send id as a text of 1 to 200 characters, or leave it out")
        self.assertEqual(e[1]["fields"], ["tool"])
        self.assertLess(len(e[2]["fix"]) + len(e[2]["message"]), 400)


class EchoedNames(unittest.TestCase):
    SECRETS = ("sk_live_" + "Z" * 40, "fl_live_abc123DEF456ghi789", "ghp_" + "a1B2" * 9,
               "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln", "Zx9" + "aB3dE6fG9hJ2kL5mN8pQ1rS4tU7vW0yZ")

    def test_unknown_calculator_name_is_cut(self):
        out = factlot.run_tool("calculate_batch", {"calculations": [{"tool": "Q" * 200000}]})
        r = out["results"][0]
        self.assertEqual(r["error"]["error"], "UnknownTool")
        self.assertLess(len(r["error"]["message"]), 200)
        self.assertLess(len(r["tool"]), 100)

    def test_key_shaped_names_are_never_echoed(self):
        import json
        for secret in self.SECRETS:
            out = factlot.run_tool("calculate_batch", {"calculations": [
                {"tool": secret},
                {"tool": "calc_irr", "arguments": {"cash_flows": [-1, 2]}, secret: 1},
                {"tool": "calc_irr", "arguments": {"cash_flows": [-1, 2], secret: 1}}]})
            for r in out["results"]:
                self.assertFalse(r["ok"])
                self.assertNotIn(secret, json.dumps(r), secret)
            direct = factlot.run_tool("calc_irr", {"cash_flows": [-1, 2], secret: 1})
            self.assertNotIn(secret, json.dumps(direct), secret)
            self.assertIn("looks like a key or token", json.dumps(direct))
        plain = factlot.run_tool("calc_irr", {"cash_flows": [-1, 2], "discount_rat": 0.1})
        self.assertIn("discount_rat", json.dumps(plain))


class SecretValues(unittest.TestCase):
    """Key- or token-shaped values are not echoed (shapes listed in actionable.ts); ordinary values are."""

    SK = "sk_live_" + "Ab3" * 10
    FL = "fl_live_" + "Zz9" * 10
    GEN = "Q7f" + "kL2pX9" * 6

    def test_values_not_echoed(self):
        cases = [
            ("calculate_batch", {"calculations": [{"tool": self.SK, "arguments": {}}]}),
            ("calc_npv", {"rate": self.SK, "cash_flows": [1, 2]}),
            ("calc_npv", {"rate": 0.1, "cash_flows": [self.GEN]}),
            ("calc_npv", {"rate": "Bearer abcDEF123456", "cash_flows": [1]}),
            ("fact_package_send", {
                "package": {"facts": []}, "kind": "fact_sheet", "title": "x", "subject": {"label": "x"},
                "from": {"organisation": "A Co", "person": "a"}, "to": {"organisation": "B Co", "person": "b"},
                "items": [{"key": self.SK, "label": "l", "value": "v", "position": "state_ours", "fact_ids": [self.FL]}],
                "approved_by": "a", "approval_confirmed": True}),
        ]
        for tool, args in cases:
            e = factlot.run_tool(tool, args)
            if tool != "calculate_batch":
                self.assertIn("error", e, tool)
            s = str(e)
            for secret in (self.SK, self.FL, self.GEN, "abcDEF123456"):
                self.assertNotIn(secret, s, tool)

    def test_ordinary_values_shown(self):
        h = "a" * 10 + "0123456789abcdef" * 3 + "ab"
        e = factlot.run_tool("id_parse", {"urn": f"parcel-48-0123-4567-{h}"})
        self.assertIn(h, e["message"])
