"""fact_package_respond and the fact_sheet kind against a fake exchange (no network). Mirrors the
fact_sheet and fact_package_respond tests of packages/tools/src/exchange.test.ts."""

import copy
import json
import unittest
from pathlib import Path

from factlot import configure_exchange, run_tool, run_with_exchange_caller
from factlot.exchange import bad_capture_documents, citation_problem, document_fingerprints, not_checked_item_keys, proof_of, rely_on_fact_sheet, rely_request_body
from factlot.docverify import DocInputError
from test_exchange import Fake, make_package

ID = "11111111-2222-3333-4444-555555555555"
LINK = f"https://site.test/#/r/{ID}/countertoken2"


def sheet_input(pkg, ids):
    return {
        "package": pkg, "kind": "fact_sheet", "title": "Fact sheet (synthetic)",
        "subject": {"label": "Suite 400 (synthetic)"},
        "from": {"organisation": "Broker Co", "person": "Bo Broker"},
        "to": {"organisation": "Prospect Co", "person": "Pat Prospect"},
        "items": [
            {"key": "share", "label": "Share", "value": "8.00%", "position": "state_ours", "fact_ids": [ids[0]]},
            {"key": "roof", "label": "Roof excluded", "value": "yes", "position": "state_ours", "fact_ids": [ids[1]]},
        ],
        "relying_parties": ["Lender Co"], "approved_by": "Bo Broker", "approval_confirmed": True,
    }


def incoming(**over):
    r = {"role": "counterparty", "id": ID, "kind": "expense_reconciliation", "status": "sent", "sandbox": True,
         "identity": {"verified": False},
         "items": [{"key": "share", "label": "Share", "position": "accept_theirs", "value": "8.00%"},
                   {"key": "roof", "label": "Roof", "position": "state_ours", "value": 0},
                   {"key": "fee", "label": "Fee", "position": "state_ours", "value": 100}]}
    r.update(over)
    return {"ok": True, "result": r}


def answers():
    return {"link": LINK,
            "decisions": [{"key": "roof", "decision": "agree"},
                          {"key": "fee", "decision": "dispute", "own_value": 250, "note": "The lease allows more."}],
            "responded_by_name": "Lee Landlord", "responded_by_org": "Landlord Co", "approval_confirmed": True}


def respond_fake(get, reply=None):
    done = {"ok": True, "result": {"status": "disputed", "agreed": 1, "disputes": 1, "reliances_recorded": []}}

    def f(b):
        if b["action"] == "get":
            return (200, get)
        if b["action"] == "respond":
            return reply or (200, done)
        return (200, {"ok": True, "result": {"requested": True, "verified": True}})
    return Fake(f)


class FactSheet(unittest.TestCase):
    def setUp(self):
        self.pkg, self.ids = make_package()

    def tearDown(self):
        configure_exchange()

    def test_send(self):
        result = {"id": ID, "digest": "d" * 64, "package_root": "r" * 64, "status": "sent", "sandbox": True,
                  "owner_token": "ownertoken1", "counterparty_token": "countertoken2",
                  "relier_tokens": [{"label": "Lender Co", "token": "reliertoken3"}], "reliances_recorded": []}
        fake = Fake(lambda b: (200, {"ok": True, "result": result}))
        configure_exchange(transport=fake, site_url="https://site.test")
        r = run_tool("fact_package_send", sheet_input(self.pkg, self.ids))
        self.assertNotIn("error", r, r)
        self.assertEqual(fake.seen[0]["body"]["kind"], "fact_sheet")
        self.assertEqual(fake.seen[0]["body"]["relying_parties"], ["Lender Co"])
        self.assertEqual(r["links_for_relying_parties"], [{"label": "Lender Co", "link": f"https://site.test/#/r/{ID}/reliertoken3"}])
        self.assertEqual(r["recorded"]["items_awaiting_answer"], [])
        self.assertIn("can still open the link and read it", r["message"])

    def test_sent_for_real_says_only_what_was_checked(self):
        result = {"id": ID, "digest": "d" * 64, "package_root": "r" * 64, "status": "sent", "sandbox": False,
                  "owner_token": "ownertoken1", "counterparty_token": "countertoken2",
                  "relier_tokens": [{"label": "Lender Co", "token": "reliertoken3"}], "reliances_recorded": []}
        configure_exchange(transport=Fake(lambda b: (200, {"ok": True, "result": result})), site_url="https://site.test")
        with run_with_exchange_caller("acct_1"):
            r = run_tool("fact_package_send", sheet_input(self.pkg, self.ids))
        self.assertNotIn("error", r, r)
        self.assertTrue(r["message"].startswith("SENT FOR REAL: the fact sheet"), r["message"])
        self.assertNotIn("rests on a quoted source", r["message"])
        self.assertIn("did not read the documents", r["message"])

    def test_refusals(self):
        fake = Fake(lambda b: (200, {"ok": True, "result": {}}))
        configure_exchange(transport=fake)
        for mutate, path in ((lambda i: i["items"][0].update(position="accept_theirs"), "items.0.position"),
                             (lambda i: i["items"][0].update(fact_ids=[]), "items.0.fact_ids"),
                             (lambda i: i["items"][0].update(text="A statement"), "items.0")):
            inp = sheet_input(self.pkg, self.ids)
            mutate(inp)
            r = run_tool("fact_package_send", inp)
            self.assertEqual(r["error"], "InputError")
            self.assertIn(path, [i["path"] for i in r["issues"]])
        other = {**copy.deepcopy(sheet_input(self.pkg, self.ids)), "kind": "fact_confirmation"}
        self.assertEqual(run_tool("fact_package_send", other)["error"], "InputError")
        self.assertEqual(fake.seen, [])

    def test_status_relied_by(self):
        status = {"ok": True, "result": {
            "id": ID, "kind": "fact_sheet", "title": "Fact sheet", "status": "sent", "sandbox": False,
            "to": {"organisation": "Prospect Co"}, "package_root": "r" * 64, "integrity": "ok",
            "items": [{"key": "share", "label": "Share", "value": "8.00%", "position": "state_ours"},
                      {"key": "roof", "label": "Roof", "value": "yes", "position": "state_ours"}],
            "reliances": [{"item_key": "share@abcdef1234", "relied_by": "Lender Co", "recorded_at": "2026-11-26T12:00:00Z"}],
            "links": [{"link": 1, "label": "Lender Co", "reliance": [
                {"name": "Lee Lender", "firm": "Lender Co", "role": "lender", "at": "2026-11-26T12:00:00Z", "statements": ["share"]}]}]}}
        configure_exchange(transport=Fake(lambda b: (200, status)))
        r = run_tool("fact_package_status", {"status_link": f"https://site.test/#/r/{ID}/ownertoken1"})
        self.assertNotIn("error", r, r)
        self.assertEqual(r["items"][0]["relied_by"], [{"firm": "Lender Co", "name": "Lee Lender", "role": "lender",
                                                       "at": "2026-11-26T12:00:00Z"}])
        self.assertEqual(r["items"][1]["relied_by"], [])
        self.assertEqual(r["items"][0]["answer"], {"decision": "asserted_by_sender"})
        self.assertEqual((r["items_relied_on"], r["items_not_yet_relied_on"], r["awaiting_answer"], r["kind"]), (1, 1, 0, "fact_sheet"))


class Respond(unittest.TestCase):
    def tearDown(self):
        configure_exchange()

    def test_sends_one_decision_per_stated_item_in_test_mode(self):
        fake = respond_fake(incoming())
        configure_exchange(transport=fake)
        r = run_tool("fact_package_respond", answers())
        self.assertNotIn("error", r, r)
        self.assertEqual([s["body"]["action"] for s in fake.seen], ["get", "respond"])
        self.assertIs(fake.seen[0]["body"]["count"], False)
        self.assertEqual(fake.seen[1]["body"], {
            "action": "respond", "id": ID, "token": "countertoken2", "responded_by_name": "Lee Landlord",
            "responded_by_org": "Landlord Co",
            "decisions": [{"key": "roof", "decision": "agree"},
                          {"key": "fee", "decision": "dispute", "note": "The lease allows more. Our figure: 250."}]})
        # The record keeps own_value for an estoppel only: the figure is in the note and own_value is not sent.
        self.assertEqual((r["answered"], r["test_mode"], r["recorded_as"], r["agreed"], r["disputed"]), (True, True, "sandbox", 1, 1))
        self.assertTrue(r["message"].startswith("TEST MODE: "))

    def test_never_decides_for_the_caller(self):
        fake = respond_fake(incoming())
        configure_exchange(transport=fake)

        def refuse(inp):
            r = run_tool("fact_package_respond", inp)
            self.assertEqual(r["error"], "InputError", r)
            return r["issues"]
        self.assertIn("approval_confirmed", [i["path"] for i in refuse({**answers(), "approval_confirmed": False})])
        no_fig = answers()
        del no_fig["decisions"][1]["own_value"]
        self.assertIn("decisions.1.own_value", [i["path"] for i in refuse(no_fig)])
        no_note = answers()
        del no_note["decisions"][1]["note"]
        self.assertIn("decisions.1.note", [i["path"] for i in refuse(no_note)])
        agree_fig = answers()
        agree_fig["decisions"][0]["own_value"] = 5
        self.assertIn("decisions.0.own_value", [i["path"] for i in refuse(agree_fig)])
        self.assertIn("link", [i["path"] for i in refuse({**answers(), "link": "https://x.test/nope"})])
        self.assertEqual(fake.seen, [])
        missing = answers()
        missing["decisions"].pop()
        self.assertTrue(any("no decision for item fee" in i["message"] for i in refuse(missing)))
        unknown = answers()
        unknown["decisions"].append({"key": "nope", "decision": "agree"})
        self.assertIn("decisions.2.key", [i["path"] for i in refuse(unknown)])
        self.assertTrue(all(s["body"]["action"] == "get" for s in fake.seen))

    def test_other_kinds_and_links_refused_with_where_to_go(self):
        for over, text in (({"kind": "estoppel"}, "signed by the tenant's signer"), ({"kind": "rent_roll"}, "rent roll has no answer step"),
                           ({"kind": "fact_sheet"}, "fact sheet has no answer step"),
                           ({"role": "owner"}, "only the link sent to the receiving party"), ({"status": "confirmed"}, "already confirmed")):
            fake = respond_fake(incoming(**over))
            configure_exchange(transport=fake)
            r = run_tool("fact_package_respond", answers())
            self.assertEqual(r["error"], "InputError")
            self.assertIn(text, r["message"])
            self.assertTrue(all(s["body"]["action"] == "get" for s in fake.seen))

    def test_real_package_needs_a_key_that_may_send_real_packages(self):
        reply = (200, {"ok": True, "result": {"status": "disputed", "agreed": 1, "disputes": 1,
                                              "reliances_recorded": [{"item": "roof", "reliance_id": 9}]}})
        fake = respond_fake(incoming(sandbox=False), reply)
        configure_exchange(transport=fake)
        refused = run_tool("fact_package_respond", answers())
        self.assertEqual(refused["error"], "InputError")
        self.assertIn("full FactLot account key", refused["message"])
        self.assertEqual([s["body"]["action"] for s in fake.seen], ["get"])
        configure_exchange(transport=fake, token="cre_testtoken")
        with run_with_exchange_caller("acct_1"):
            r = run_tool("fact_package_respond", answers())
        self.assertNotIn("error", r, r)
        self.assertEqual((r["recorded_as"], r["test_mode"], r["reliances_recorded"]), ("real", False, 1))
        self.assertTrue(r["message"].startswith("ANSWERED FOR REAL: "))
        self.assertTrue(all("authorization" not in s["headers"] for s in fake.seen))

    def test_one_time_code_step(self):
        identity = (403, {"ok": False, "error": "confirm your email address first: ask for a code, then enter it"})
        fake = respond_fake(incoming(sandbox=False), identity)
        configure_exchange(transport=fake, token="cre_testtoken")
        with run_with_exchange_caller("acct_1"):
            asked = run_tool("fact_package_respond", answers())
            self.assertEqual(asked["issues"][0]["path"], "email")
            requested = run_tool("fact_package_respond", {**answers(), "email": "lee@example.invalid"})
            self.assertEqual((requested["answered"], requested["code_requested"]), (False, True))
            rc = next(s for s in fake.seen if s["body"]["action"] == "request_code")
            self.assertEqual(rc["body"], {"action": "request_code", "id": ID, "token": "countertoken2", "email": "lee@example.invalid"})
            before = len(fake.seen)
            run_tool("fact_package_respond", {**answers(), "code": "123456"})
            self.assertEqual([s["body"]["action"] for s in fake.seen[before:]], ["get", "verify_code", "respond"])
            self.assertEqual(fake.seen[before + 1]["body"], {"action": "verify_code", "id": ID, "token": "countertoken2", "code": "123456"})
            both = run_tool("fact_package_respond", {**answers(), "email": "a@example.invalid", "code": "1"})
            self.assertEqual(both["error"], "InputError")


if __name__ == "__main__":
    unittest.main()


class SharedCitationVectors(unittest.TestCase):
    def test_vectors(self):
        spec = json.loads((Path(__file__).resolve().parents[2] / "spec" / "vectors" / "fact_sheet_citation.json").read_text("utf-8"))
        self.assertEqual(len(spec["cases"]), 14)
        for c in spec["cases"]:
            pkg = {"documents": c["documents"]}
            problem = citation_problem(c["fact"], document_fingerprints(pkg), True, bad_capture_documents(pkg))
            self.assertEqual(problem is None, c["accepted"], f"{c['name']}: {problem}")


class ProofStatus(unittest.TestCase):
    def tearDown(self):
        configure_exchange()

    def test_vectors(self):
        spec = json.loads((Path(__file__).resolve().parents[2] / "spec" / "vectors" / "proof_status.json").read_text("utf-8"))
        self.assertEqual(len(spec["cases"]), 29)
        for c in spec["cases"]:
            p = proof_of(c["item"])
            self.assertEqual(p["proof_status"] if p else None, c["proof_status"], c["name"])
            if c["proof_label"] is not None:
                self.assertEqual(p["proof_label"], c["proof_label"], c["name"])
            if p and p["proof_status"] == "not_checked_against_record":
                self.assertRegex(p["proof_label"].lower(), "not checked", c["name"])
            if "proof_note" in c:
                self.assertEqual((p or {}).get("proof_note"), c["proof_note"], c["name"])

    def test_status_passes_label_through(self):
        def f(b):
            return (200, {"ok": True, "result": {
                "id": ID, "kind": "fact_sheet", "title": "Fact sheet", "status": "sent", "sandbox": False,
                "to": {"organisation": "Prospect Co"}, "package_root": "r" * 64, "integrity": "ok", "reliances": [],
                "items": [{"key": f"k{i}", "label": "L", "value": "v", "position": "state_ours", **x}
                          for i, x in enumerate([{"proof_status": "proven"}, {"proof": "not_checked"},
                                                 {"checked_against_record": False}, {"checked_against_record": True}, {}])]}})
        configure_exchange(transport=Fake(f))
        r = run_tool("fact_package_status", {"status_link": f"https://site.test/#/r/{ID}/ownertoken1"})
        self.assertNotIn("error", r, r)
        self.assertEqual([i.get("proof_status") for i in r["items"]],
                         ["proven_by_record", "not_checked_against_record", "not_checked_against_record", "proven_by_record", None])
        self.assertRegex(r["items"][1]["proof_label"], "(?i)not checked")
        self.assertEqual(r["items_not_checked_against_record"], 2)
        self.assertIn("not checked against the record", r["proof_note"])
        for i in r["items"]:
            self.assertNotIn("proof", i)
            self.assertNotIn("checked_against_record", i)

    def test_send_refuses_bad_capture_sha(self):
        for sha in ("0" * 64, "abc", "G" * 64):
            pkg = {"format": "factlot.fact_package", "documents": [{"document_id": "capture:1", "sha256": sha}],
                   "facts": [{"id": "pub1", "predicate": "parcel.market_value", "value": 1,
                              "provenance": {"method": "public_record",
                                             "sources": [{"document_id": "capture:1", "section": "row 7"}]}}]}
            fake = Fake(lambda b: (200, {"ok": True, "result": {}}))
            configure_exchange(transport=fake)
            inp = sheet_input(pkg, ["pub1", "pub1"])
            inp["items"] = [{"key": "roll", "label": "Roll", "value": 1, "position": "state_ours", "fact_ids": ["pub1"]}]
            r = run_tool("fact_package_send", inp)
            self.assertIn("error", r, sha)
            self.assertIn("SHA-256", str(r), sha)
            self.assertEqual(fake.seen, [], "nothing was sent")

    def test_send_passes_item_proof_labels(self):
        result = {"id": ID, "digest": "d" * 64, "package_root": "r" * 64, "status": "sent", "sandbox": True,
                  "owner_token": "ownertoken1", "counterparty_token": "countertoken2",
                  "relier_tokens": [], "reliances_recorded": [],
                  "items": [{"key": "share", "proof": "not_checked"}, {"key": "roof", "checked_against_record": True}]}
        configure_exchange(transport=Fake(lambda b: (200, {"ok": True, "result": result})))
        pkg, ids = make_package()
        r = run_tool("fact_package_send", sheet_input(pkg, ids))
        self.assertNotIn("error", r, r)
        self.assertEqual([(i["key"], i["proof_status"]) for i in r["items_proof"]],
                         [("share", "not_checked_against_record"), ("roof", "proven_by_record")])
        self.assertIn("not checked against the record", r["message"])


REAL_VIEW = {
    "role": "counterparty", "kind": "fact_sheet",
    "items": [
        {"key": "H1", "record_check": "proven_by_record", "record_check_label": "proven by the record",
         "record_check_note": "the record holds the capture this fact cites and the row it was read from"},
        {"key": "U1", "record_check": "not_checked_against_record", "record_check_label": "not checked against the record",
         "record_check_note": "the record does not hold the capture and row this fact cites, so it was not checked against the record"},
        {"key": "Q1"},
    ],
    "record_checks": {"proven_by_record": ["H1"], "not_checked_against_record": ["U1"], "rule": "r"},
}


class RelyAcknowledgement(unittest.TestCase):
    def tearDown(self):
        configure_exchange()

    def test_status_reads_record_check_and_record_checks(self):
        def f(b):
            return (200, {"ok": True, "result": {
                "id": ID, "kind": "fact_sheet", "title": "T", "status": "sent", "sandbox": False,
                "to": {"organisation": "P"}, "package_root": "r" * 64, "integrity": "ok", "reliances": [],
                "record_checks": {"proven_by_record": ["k0"], "not_checked_against_record": ["k1", "k2"], "rule": "r"},
                "items": [{"key": "k0", "label": "L", "value": 1, "position": "state_ours", "record_check": "proven_by_record",
                           "record_check_label": "proven by the record"},
                          {"key": "k1", "label": "L", "value": 1, "position": "state_ours", "record_check": "not_checked_against_record",
                           "record_check_note": "the record does not hold the capture"},
                          {"key": "k2", "label": "L", "value": 1, "position": "state_ours"}]}})
        configure_exchange(transport=Fake(f))
        r = run_tool("fact_package_status", {"status_link": f"https://site.test/#/r/{ID}/ownertoken1"})
        self.assertNotIn("error", r, r)
        self.assertEqual([i.get("proof_status") for i in r["items"]],
                         ["proven_by_record", "not_checked_against_record", "not_checked_against_record"])
        self.assertEqual(r["items"][0]["proof_label"], "proven by the record")
        self.assertIn("does not hold the capture", r["items"][1]["proof_note"])
        self.assertEqual(r["items_not_checked_against_record"], 2)

    def test_not_checked_keys(self):
        self.assertEqual(not_checked_item_keys(REAL_VIEW), ["U1"])
        self.assertEqual(not_checked_item_keys(REAL_VIEW, ["H1"]), [])

    def test_body_never_acknowledges_silently(self):
        base = {"action": "rely", "id": ID, "token": "t", "firm": "F"}
        self.assertNotIn("acknowledged_not_checked", rely_request_body(REAL_VIEW, {**base, "items": ["H1"]}, True))
        for ack in (None, False):
            with self.assertRaises(DocInputError) as cm:
                rely_request_body(REAL_VIEW, {**base, "items": ["H1", "U1"]}, ack)
            msg = cm.exception.issues[0]["message"]
            self.assertEqual(cm.exception.issues[0]["path"], "acknowledged_not_checked")
            self.assertIn("item U1 is not checked", msg)
            self.assertIn("acknowledged_not_checked: true", msg)
            self.assertNotIn("H1", msg)
        with self.assertRaises(DocInputError):
            rely_request_body(REAL_VIEW, base)
        with self.assertRaises(DocInputError):
            rely_request_body(REAL_VIEW, {**base, "items": ["U1"], "acknowledged_not_checked": True})
        self.assertIs(rely_request_body(REAL_VIEW, {**base, "items": ["U1"]}, True)["acknowledged_not_checked"], True)

    def test_rely_reads_first_and_sends_the_flag_only_when_passed(self):
        def f(b):
            if b["action"] == "get":
                return (200, {"ok": True, "result": REAL_VIEW})
            return (200, {"ok": True, "result": {"reliances_recorded": [], "acknowledged_not_checked": b.get("acknowledged_not_checked") is True}})
        fake = Fake(f)
        configure_exchange(transport=fake)
        who = {"link": f"https://site.test/#/r/{ID}/tok1", "name": "N", "firm": "F", "role": "buyer"}
        with self.assertRaises(DocInputError):
            rely_on_fact_sheet({**who, "items": ["U1"]})
        self.assertEqual([x["body"]["action"] for x in fake.seen], ["get"])
        rely_on_fact_sheet({**who, "items": ["H1"]})
        self.assertNotIn("acknowledged_not_checked", fake.seen[-1]["body"])
        r = rely_on_fact_sheet({**who, "items": ["U1"], "acknowledged_not_checked": True})
        self.assertIs(r["acknowledged_not_checked"], True)
        self.assertIs(fake.seen[-1]["body"]["acknowledged_not_checked"], True)
