"""calculate_batch: each item is the single calculator's answer, an invalid item is its own error, the order and the
counts are the caller's, and only the envelope fails the whole call (mirrors packages/tools/src/calculate_batch.test.ts)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from factlot import run_tool  # noqa: E402

IRR = {"cash_flows": [-1000, 300, 400, 500]}


class CalcBatch(unittest.TestCase):
    def test_each_result_and_error_is_the_single_tools(self):
        items = [
            {"tool": "calc_irr", "id": "a", "arguments": IRR},
            {"tool": "calc_irr", "id": "b", "arguments": {"cash_flows": [1]}},
            {"tool": "calc_irr", "arguments": {"cash_flows": [-5, 10], "typo": 1}},
            {"tool": "calc_irr", "id": "d", "arguments": {"cash_flows": [-10, 12], "rate": 8}},
            {"tool": "calc_npv", "id": "e", "arguments": {"rate": 0.08, "cash_flows": [-100, 60, 60]}},
        ]
        out = run_tool("calculate_batch", {"calculations": items})
        self.assertNotIn("error", out)
        self.assertEqual([r["ok"] for r in out["results"]], [True, False, False, False, True])
        for i, (item, r) in enumerate(zip(items, out["results"])):
            single = run_tool(item["tool"], item["arguments"])
            self.assertEqual(r["index"], i)
            self.assertEqual(r["id"], item.get("id"))
            self.assertEqual(r["result" if r["ok"] else "error"], single)
        self.assertEqual(out["summary"], {"items": 5, "ok": 2, "failed": 3, "failed_indexes": [1, 2, 3]})

    def test_bad_items_are_their_own_errors(self):
        out = run_tool("calculate_batch", {"calculations": [
            "x", {"arguments": IRR}, {"tool": "calc_nope", "arguments": IRR},
            {"tool": "calculate_batch", "arguments": {"calculations": []}},
            {"tool": "rules_tx_property_tax_protest_deadline", "arguments": {}},
            {"tool": "calc_irr", "arguments": [1]}, {"tool": "calc_irr", "argument": IRR},
            {"tool": "calc_irr", "id": "", "arguments": IRR}, {"tool": "calc_irr", "arguments": IRR}]})
        r = out["results"]
        self.assertEqual([e["ok"] for e in r], [False] * 8 + [True])
        self.assertEqual(r[0]["error"]["error"], "CalcInputError")
        self.assertEqual(r[1]["error"]["issues"][0]["path"], "tool")
        self.assertEqual([r[k]["error"]["error"] for k in (2, 3, 4)], ["UnknownTool"] * 3)
        self.assertEqual([r[k]["error"]["issues"][0]["path"] for k in (5, 6, 7)], ["arguments", "argument", "id"])

    def test_only_the_envelope_fails_the_whole_call(self):
        one = {"tool": "calc_irr", "arguments": IRR}
        self.assertNotIn("error", run_tool("calculate_batch", {"calculations": [one]}))
        for bad in ({"calculations": []}, {}, {"calculations": [one], "extra": 1},
                    {"calculations": [one] * 101}):
            self.assertIn("error", run_tool("calculate_batch", bad), bad)
        self.assertEqual(run_tool("calculate_batch", {"calculations": [one] * 100})["summary"]["ok"], 100)


if __name__ == "__main__":
    unittest.main()
