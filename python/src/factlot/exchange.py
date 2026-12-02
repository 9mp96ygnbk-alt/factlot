"""fact_package_send and fact_package_status: the Python mirror of packages/tools/src/exchange.ts.

Send a fact package to a counterparty for confirmation through the FactLot record, and read the answers.
Both call the FactLot record's public exchange endpoint. A package is sent for real only when this service
holds the FactLot record's application token (FACTLOT_EXCHANGE_TOKEN or configure_exchange(token=...)) AND
the host has said which FactLot account is calling (run_with_exchange_caller); anything else is a
test that never counts in the FactLot record's measure. Nothing is sent without a named approver and an
explicit confirmation. The only network use is urllib; `transport` replaces it for tests.
"""
from __future__ import annotations

import contextlib
import contextvars
import json
import os
import re
import urllib.error
import urllib.request
from typing import Any, Callable, Iterator

from .docverify import DocInputError
from .factpackage import verify_fact_package

EXCHANGE_URL = "https://czmyqwkauymguoznzpzr.supabase.co/functions/v1/exchange"
EXCHANGE_SITE_URL = "https://cre-record.vercel.app"
# The most facts the FactLot record takes in one rent roll package (a lease-by-lease roll is larger than an estoppel).
RENT_ROLL_PACKAGE_FACTS = 600

# (url, headers, body) -> (http status, parsed JSON). Raises OSError when nothing answers.
Transport = Callable[[str, dict[str, str], bytes], "tuple[int, Any]"]

_config: dict[str, Any] = {}
_caller: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar("factlot_exchange_caller", default=None)


class ExchangeUnavailable(RuntimeError):
    """The exchange could not be reached or failed on its side."""


def configure_exchange(url: str | None = None, site_url: str | None = None, token: str | None = None,
                       transport: Transport | None = None) -> None:
    """Set the exchange endpoint, site, application token or transport. No arguments: the defaults."""
    _config.clear()
    for k, v in (("url", url), ("site_url", site_url), ("token", token), ("transport", transport)):
        if v is not None:
            _config[k] = v


@contextlib.contextmanager
def run_with_exchange_caller(account_id: str | None, full_audit: bool | None = None,
                             test_reason: str | None = None, free_document: Any = None) -> Iterator[None]:
    """Say which FactLot account is calling (never its key) for the fact_package_send calls inside, why
    this caller sends test packages only when the host knows (test_reason, e.g. a guest key), and
    (full_audit False) that this caller gets audit_expense_statement's summary only, as the hosted API does.
    free_document is the host's hook that gives a free account one whole document (free_document.py)."""
    from . import audit, free_document as fd

    caller: dict[str, Any] = {"account_id": account_id} if account_id else {}
    if test_reason:
        caller["test_reason"] = test_reason
    t = _caller.set(caller)
    a = audit.set_full_audit(full_audit)
    f = fd.set_free_document(free_document)
    try:
        yield
    finally:
        fd._free_document.reset(f)
        audit._full_audit.reset(a)
        _caller.reset(t)


def current_exchange_caller() -> dict[str, Any] | None:
    return _caller.get()


def _endpoint() -> str:
    return _config.get("url") or os.environ.get("FACTLOT_EXCHANGE_URL") or EXCHANGE_URL


def _site() -> str:
    return (_config.get("site_url") or os.environ.get("FACTLOT_EXCHANGE_SITE_URL") or EXCHANGE_SITE_URL).rstrip("/")


def _token() -> str | None:
    return _config.get("token") or os.environ.get("FACTLOT_EXCHANGE_TOKEN") or None


def _urllib_transport(url: str, headers: dict[str, str], body: bytes) -> tuple[int, Any]:
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:  # noqa: S310 - the FactLot record's own https endpoint
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8"))


def _call(body: dict[str, Any], forward_token: bool) -> dict[str, Any]:
    headers = {"content-type": "application/json"}
    token = _token()
    if forward_token and token:
        headers["authorization"] = f"Bearer {token}"
    transport: Transport = _config.get("transport") or _urllib_transport
    try:
        status, out = transport(_endpoint(), headers, json.dumps(body).encode("utf-8"))
    except json.JSONDecodeError:
        raise ExchangeUnavailable("the FactLot record's exchange gave an unreadable answer; check fact_package_status before sending again") from None
    except OSError:
        raise ExchangeUnavailable("the FactLot record's exchange did not answer, so nothing was sent; retry in a moment") from None
    if isinstance(out, dict) and out.get("ok") is True:
        return out["result"]
    message = str((out or {}).get("error") or f"the exchange answered {status}") if isinstance(out, dict) else \
        f"the exchange answered {status}"
    if status >= 500:
        raise ExchangeUnavailable(f"the FactLot record's exchange failed ({message}); check fact_package_status before sending again")
    raise DocInputError([{"path": "", "message": message}])


def _link(id_: str, token: str) -> str:
    return f"{_site()}/#/r/{id_}/{token}"


RECORD_LOCATOR = re.compile(r"^(row|line) [1-9][0-9]{0,8}$")
_SHA_DOCUMENT = re.compile(r"^fl:document:sha256-[a-f0-9]{64}$")


def document_fingerprints(pkg: dict[str, Any]) -> set[str]:
    """The package's documents that carry a SHA-256 fingerprint (their own sha256, or a fl:document:sha256- id)."""
    out: set[str] = set()
    for d in pkg.get("documents") if isinstance(pkg.get("documents"), list) else []:
        if not isinstance(d, dict) or not isinstance(d.get("document_id"), str):
            continue
        if (isinstance(d.get("sha256"), str) and d["sha256"]) or _SHA_DOCUMENT.fullmatch(d["document_id"]):
            out.add(d["document_id"])
    return out


_SHA256_HEX = re.compile(r"[a-f0-9]{64}")
_SHA_ID_PREFIX = "fl:document:sha256-"


def _bad_sha(v: str) -> bool:
    """A SHA-256 that cannot be a real capture's: not 64 lower-case hexadecimal characters, or all zeros."""
    return _SHA256_HEX.fullmatch(v) is None or set(v) == {"0"}


def bad_capture_documents(pkg: dict[str, Any]) -> set[str]:
    """The package's documents whose SHA-256 (their own sha256, or the one in a fl:document:sha256- id) is all zeros or
    malformed (exchange.ts badCaptureDocuments). A public-record fact that cites one is refused before sending."""
    out: set[str] = set()
    for d in pkg.get("documents") if isinstance(pkg.get("documents"), list) else []:
        if not isinstance(d, dict) or not isinstance(d.get("document_id"), str):
            continue
        i = d["document_id"]
        if isinstance(d.get("sha256"), str) and d["sha256"] != "" and _bad_sha(d["sha256"]):
            out.add(i)
        if i.startswith(_SHA_ID_PREFIX) and _bad_sha(i[len(_SHA_ID_PREFIX):]):
            out.add(i)
    return out


def citation_problem(fact: dict[str, Any], fingerprints: set[str], fact_sheet: bool,
                     bad_captures: set[str] | frozenset[str] = frozenset()) -> str | None:
    """Why a fact does not carry its proof as the FactLot record requires (exchange.ts citationProblem), or None."""
    prov = fact.get("provenance") if isinstance(fact.get("provenance"), dict) else {}
    sources = prov.get("sources") if isinstance(prov.get("sources"), list) else []
    if not sources:
        return "has no source in its provenance"
    # A fact sheet states facts that rest on a source; an inferred fact is a conclusion, not one of them.
    if fact_sheet and prov.get("method") == "inferred":
        return ("is an inferred fact (provenance method inferred); a fact sheet takes only facts read from a source, "
                "so give the extracted or public-record facts it rests on")
    for src in sources:
        src = src if isinstance(src, dict) else {}
        quote = src.get("quote")
        page = src.get("page")
        quoted = isinstance(quote, str) and quote.replace("\ufeff", "").strip() != "" and isinstance(page, (int, float)) and not isinstance(page, bool)
        section = src.get("section")
        located = (fact_sheet and prov.get("method") == "public_record" and isinstance(section, str)
                   and RECORD_LOCATOR.fullmatch(section) is not None)
        if not quoted and not located:
            return ('needs, in each source, a quote and a page, or, for a public-record fact, the row or line of the captured file '
                    'it was read from (section "row N" or "line N")' if fact_sheet else
                    "needs a quote and a page in each source (only a fact sheet takes a public-record fact's row instead)")
        if prov.get("method") == "public_record" and isinstance(src.get("document_id"), str) and src["document_id"] in bad_captures:
            return (f"cites document {src['document_id']}, whose SHA-256 is all zeros or not 64 lower-case hexadecimal characters, "
                    "so it cannot be a capture's SHA-256")
        if not isinstance(src.get("document_id"), str) or src["document_id"] not in fingerprints:
            return f"cites document {src.get('document_id')}, which has no SHA-256 fingerprint in the package"
    return None


def send_fact_package(args: dict[str, Any]) -> dict[str, Any]:
    inp = args
    issues: list[dict[str, str]] = []
    if inp.get("approval_confirmed") is not True:
        issues.append({"path": "approval_confirmed", "message":
                       "refused: nothing is sent without approval_confirmed true, confirming that the person named in approved_by "
                       "reviewed every item, both figures, the quote and page behind each, the calculation and the recipient, "
                       "and approved sending"})
    if not str(inp["approved_by"]).strip():
        issues.append({"path": "approved_by", "message": "the full name of the person who approved sending is required"})
    if inp["from"]["organisation"].strip().lower() == inp["to"]["organisation"].strip().lower():
        issues.append({"path": "to.organisation", "message": "the counterparty must be a different organisation from the sender"})
    seen: set[str] = set()
    estoppel = inp["kind"] == "estoppel"
    rent_roll = inp["kind"] == "rent_roll"
    fact_sheet = inp["kind"] == "fact_sheet"
    if not estoppel and not rent_roll and not fact_sheet and inp.get("relying_parties") is not None:
        issues.append({"path": "relying_parties", "message": "relying parties are for kinds estoppel, rent_roll and fact_sheet only"})
    if not rent_roll and inp.get("estoppel_links") is not None:
        issues.append({"path": "estoppel_links", "message": "estoppel_links are for kind rent_roll only"})
    linked: list[dict[str, str]] = []
    for i, link in enumerate(inp.get("estoppel_links") or []):
        m = re.search(r"#/r/([0-9a-f-]{36})/([0-9a-zA-Z]+)/?$", link.strip())
        if not m:
            issues.append({"path": f"estoppel_links.{i}", "message": "not a status link from fact_package_send"})
        else:
            linked.append({"id": m.group(1), "token": m.group(2)})
    for i, it in enumerate(inp["items"]):
        if it["key"] in seen:
            issues.append({"path": f"items.{i}.key", "message": f"duplicate item key {it['key']}"})
        seen.add(it["key"])
        rr_only = any(k in it for k in ("grade", "grade_label", "differences", "estoppel_package_id", "estoppel_statements"))
        if rr_only and not rent_roll:
            issues.append({"path": f"items.{i}", "message":
                           "grade, grade_label, differences, estoppel_package_id and estoppel_statements are for kind rent_roll only"})
        if rent_roll:
            if it["position"] != "state_ours":
                issues.append({"path": f"items.{i}.position", "message":
                               "every rent roll line is state_ours: the sender asserts it and the lender or buyer relies on it"})
            if "grade" not in it:
                issues.append({"path": f"items.{i}.grade", "message": "give the line's grade from rent_roll_certify"})
            if len(it["fact_ids"]) == 0:
                issues.append({"path": f"items.{i}.fact_ids", "message": "give the roll and lease facts the line rests on"})
            if any(k in it for k in ("tenant_to_confirm", "needs_tenant_value", "text")):
                issues.append({"path": f"items.{i}", "message":
                               "text, tenant_to_confirm and needs_tenant_value are for kind estoppel only"})
            if it.get("grade") == "matches_lease_confirmed_by_tenant":
                if not it.get("estoppel_package_id") or not (it.get("estoppel_statements") or []):
                    issues.append({"path": f"items.{i}.estoppel_package_id", "message":
                                   "a line graded confirmed by tenant names the estoppel package and the statements the tenant agreed"})
                elif not any(x["id"] == it["estoppel_package_id"] for x in linked):
                    issues.append({"path": f"items.{i}.estoppel_package_id", "message":
                                   "give the status link of that estoppel in estoppel_links so the FactLot record can check the tenant's answers"})
            elif "estoppel_package_id" in it:
                issues.append({"path": f"items.{i}.estoppel_package_id", "message":
                               "only a line graded confirmed by tenant names an estoppel"})
        elif estoppel:
            if it["position"] != "state_ours":
                issues.append({"path": f"items.{i}.position", "message":
                               "every estoppel statement is state_ours: the tenant answers each one"})
            if it.get("tenant_to_confirm") is True and len(it["fact_ids"]) > 0:
                issues.append({"path": f"items.{i}.fact_ids", "message":
                               "a tenant_to_confirm statement has no lease source: leave fact_ids empty"})
            if it.get("tenant_to_confirm") is not True and len(it["fact_ids"]) == 0:
                issues.append({"path": f"items.{i}.fact_ids", "message":
                               "give the lease facts the statement rests on, or mark it tenant_to_confirm"})
        else:
            if fact_sheet and it["position"] != "state_ours":
                issues.append({"path": f"items.{i}.position", "message":
                               "every fact sheet item is state_ours: the sender states it and a relying party records reliance on it "
                               "(there is no figure to accept from the other side)"})
            if len(it["fact_ids"]) == 0:
                issues.append({"path": f"items.{i}.fact_ids", "message":
                               "give the facts the item rests on: each carries its source quote, page and document fingerprint"
                               if fact_sheet else "give at least one fact the item rests on"})
            if any(k in it for k in ("tenant_to_confirm", "needs_tenant_value", "number", "text")):
                issues.append({"path": f"items.{i}", "message":
                               "number, text, tenant_to_confirm and needs_tenant_value are for kind estoppel only"})
            if not fact_sheet and it["position"] == "state_ours" and "their_value" not in it:
                issues.append({"path": f"items.{i}.their_value", "message": "give the counterparty's figure for an item the sender states"})
    pkg = inp["package"]
    ids = {f.get("id") for f in pkg.get("facts", []) if isinstance(f, dict) and isinstance(f.get("id"), str)} \
        if isinstance(pkg.get("facts"), list) else set()
    for i, it in enumerate(inp["items"]):
        for j, fid in enumerate(it["fact_ids"]):
            if fid not in ids:
                issues.append({"path": f"items.{i}.fact_ids.{j}", "message": f"{fid} is not a fact in the package"})
    # Every fact an item rests on carries its proof, by the FactLot record's own rule (citation_problem).
    by_id = {f.get("id"): f for f in pkg.get("facts", []) if isinstance(f, dict)} if isinstance(pkg.get("facts"), list) else {}
    fingerprints = document_fingerprints(pkg)
    bad_captures = bad_capture_documents(pkg)
    for i, it in enumerate(inp["items"]):
        for j, fid in enumerate(it["fact_ids"]):
            f = by_id.get(fid)
            problem = citation_problem(f, fingerprints, fact_sheet, bad_captures) if f else None
            if problem:
                issues.append({"path": f"items.{i}.fact_ids.{j}", "message": f"{fid} {problem}"})
    if rent_roll and isinstance(pkg.get("facts"), list) and len(pkg["facts"]) > RENT_ROLL_PACKAGE_FACTS:
        issues.append({"path": "package.facts", "message":
                       f"a rent roll package holds at most {RENT_ROLL_PACKAGE_FACTS} facts (this one has {len(pkg['facts'])}): "
                       "send the roll in parts, by building or floor"})
    if issues:
        raise DocInputError(issues[:20])

    check = verify_fact_package({"package": pkg})
    if check.get("valid") is not True:
        problems = [{"path": "package", "message": m} for m in (check.get("integrity", {}).get("problems") or [])]
        problems += [{"path": f"package.facts.{x['fact']}",
                      "message": "the fact does not pass fact_validate (run fact_package_verify for details)"}
                     for x in check.get("facts", {}).get("invalid", [])]
        raise DocInputError(problems[:20] or [{"path": "package", "message": "the package does not pass fact_package_verify"}])

    subject = inp["subject"]
    ref = subject.get("record_id") or subject.get("urn")
    caller = current_exchange_caller() or {}
    account_id = caller.get("account_id")
    forward = bool(_token() and account_id)
    body: dict[str, Any] = {
        "action": "send", "package": pkg, "kind": inp["kind"], "title": inp["title"],
        "subject": {"label": subject["label"], **({"ref": ref} if ref else {})},
        "from": inp["from"], "to": inp["to"], "items": inp["items"],
        **({"calculation": inp["calculation"]} if inp.get("calculation") else {}),
        **({"relying_parties": inp["relying_parties"]} if (estoppel or rent_roll or fact_sheet) and inp.get("relying_parties") else {}),
        **({"linked_estoppels": linked} if rent_roll and linked else {}),
        **({"attestation": inp["attestation"]} if inp.get("attestation") else {}),
        "approved_by": inp["approved_by"], "approval_confirmed": True,
        **({"sender_account": account_id} if forward else {}),
    }
    sent = _call(body, forward)
    id_ = str(sent["id"])
    reliances = sent.get("reliances_recorded") or []
    sandbox = sent.get("sandbox") is True
    if not _token():
        reason = ("this FactLot is not connected to the hosted FactLot record as an accredited service (a local or self-hosted install, "
                  "or a service without the FactLot record's application token)")
    elif not account_id:
        reason = caller.get("test_reason") or (
            "no full FactLot account key came with the call, and a full FactLot account key (a paid fl_live_ key or an email-verified fl_free_ key) is needed to send for real")
    else:
        reason = str(sent.get("test_mode_reason") or "the FactLot record took it as a test")
    n = len(reliances)
    to_org = inp["to"]["organisation"]
    if sandbox:
        message = (f"TEST MODE: this package was sent in test mode. It does not count in the FactLot record's measure and records no real "
                   f"reliance, because {reason}. The counterparty can still open the link and {'read it' if rent_roll or fact_sheet else 'answer'}.")
    elif fact_sheet:
        message = (f"SENT FOR REAL: the fact sheet was sent to {to_org}. Nothing is recorded as relied on yet: a reliance is recorded for "
                   f"each item when a relying party, a different firm from the sender, records its own on its link. There is no answer "
                   f"step. FactLot checked only that each fact an item rests on gives, in each source, a quote and page (or, for a "
                   f"public-record fact, its row or line in the captured file) and a document whose SHA-256 fingerprint is in the "
                   f"package; it did not read the documents. The sender's statement of the items, not FactLot, is what a relying "
                   f"party relies on.")
    elif rent_roll:
        message = (f"SENT FOR REAL: the certified rent roll was sent to {to_org}. Nothing is recorded as relied on yet: a reliance "
                   f"is recorded for each line graded as matching when a lender or buyer, a different firm from the sender, "
                   f"records its own. A line that differs from its lease, has no lease or could not be checked is never recorded "
                   f"as relied on. The sender's certification, not FactLot, is what the lender or buyer relies on.")
    elif estoppel:
        message = (f"SENT FOR REAL: the estoppel statements were sent to {to_org}. Nothing is recorded as relied on yet: a reliance "
                   f"is recorded for each statement the tenant confirms when a lender or buyer, a different firm from the sender and "
                   f"the tenant, records its own. A disputed statement is never recorded as relied on.")
    else:
        if n:
            message = (f"SENT FOR REAL: the FactLot record recorded {n} reliance{'' if n == 1 else 's'} now, and each item {to_org} "
                       f"agrees to will be recorded as relied on by them. Each is tied to the sender's FactLot account.")
        else:
            message = (f"SENT FOR REAL: nothing is recorded as relied on yet ({sent.get('reliance_note') or 'the FactLot record records nothing at sending'}). "
                       f"Each item the sender states that {to_org} agrees to is recorded as relied on by them when they answer; an item "
                       f"the sender accepts (accept_theirs) needs no answer and is not recorded as a reliance. Each is tied to the "
                       f"sender's FactLot account.")
    att = sent.get("attestation") if isinstance(sent.get("attestation"), dict) else None
    att_note = (f" {'ATTESTED' if att.get('status') == 'attested' else 'NOT ATTESTED'}: {att.get('line')}" if att else "")
    # Per-item proof labels, where the record's answer carries them: passed through, never softened.
    sent_checks = proof_from_record_checks(sent.get("record_checks"))
    items_proof = [{"key": it.get("key"), **p} for it in (sent.get("items") if isinstance(sent.get("items"), list) else [])
                   if isinstance(it, dict) and (p := proof_with_checks(it, sent_checks))]
    items_proof += [{"key": k, **p} for k, p in sent_checks.items() if not any(x["key"] == k for x in items_proof)]
    sent_note = _proof_note(sum(1 for x in items_proof if x["proof_status"] != "proven_by_record"))
    relier_tokens = sent.get("relier_tokens") if isinstance(sent.get("relier_tokens"), list) else []
    return {
        "package_id": id_, "digest": sent.get("digest"), "package_root": sent.get("package_root"), "status": sent.get("status"),
        "recorded_as": "sandbox" if sandbox else "real", "test_mode": sandbox,
        "message": message + att_note + (f" {sent_note}" if sent_note else ""),
        **({"items_proof": items_proof} if items_proof else {}),
        **({"attestation": att} if att else {}),
        **({"package_signature": sent["package_signature"]} if isinstance(sent.get("package_signature"), dict) else {}),
        "link_for_counterparty": _link(id_, str(sent["counterparty_token"])),
        "status_link_for_sender": _link(id_, str(sent["owner_token"])),
        **({"links_for_relying_parties": [{"label": r.get("label"), "link": _link(id_, str(r["token"]))} for r in relier_tokens]}
           if estoppel or rent_roll or fact_sheet else {}),
        "recorded": {
            "reliances_recorded": n,
            "items_accepted": [r.get("item") for r in reliances],
            "items_awaiting_answer": [x["key"] for x in inp["items"] if not rent_roll and not fact_sheet and x["position"] == "state_ours"],
            "counts_in_the_measure": not sandbox,
        },
        "note": (f"Send link_for_counterparty to {to_org} (the first relying party); it needs no account and shows each item with its "
                 f"source quote and page and the document fingerprints, and lets that party record reliance on each item. Give any "
                 f"other relying party its own link from links_for_relying_parties. Nobody answers a fact sheet. Keep "
                 f"status_link_for_sender private: fact_package_status shows who has relied on which item.") if fact_sheet else
                (f"Send link_for_counterparty to {to_org} (the lender or buyer); it needs no account and shows each line with its "
                 f"grade, its quotes and pages, and the document fingerprints, and lets that party record reliance on the lines "
                 f"graded as matching. Give any other lender or buyer its own link from links_for_relying_parties. Keep "
                 f"status_link_for_sender private: it reads who has relied (fact_package_status).") if rent_roll else
                (f"Send link_for_counterparty to {to_org} (the tenant); it needs no account. Give each lender or buyer its own link "
                 f"from links_for_relying_parties only after the tenant has answered: it shows the statements, the tenant's answers "
                 f"and the document fingerprints, and lets that party record reliance. The tenant gives the signer's full name and title "
                 f"and signs electronically on the same page before the answers are accepted. Keep status_link_for_sender private: it reads "
                 f"the answers, the signer, who opened each lender or buyer link and who relied (fact_package_status).") if estoppel else
                (f"Send link_for_counterparty to {to_org}; it needs no account. Keep status_link_for_sender private: "
                 f"it reads the answers (fact_package_status)."),
    }


_PROOF_LABELS = {
    "proven_by_record": "Proven by the record",
    "not_checked_against_record": "Not checked against the record",
    "unknown": ("The record did not say whether this item was checked against it; "
                "read it as not checked against the record"),
}
# The names the record may use for an item's proof label (exchange.ts PROOF_FIELDS), read on the item, else on its facts.
# The record's own field is record_check (with record_check_label and record_check_note); the others are older fallbacks.
_PROOF_FIELDS = ("record_check", "proof_status", "proof", "checked_against_record")
_NOT_WORDS = re.compile(r"\b(not|no|never|without|unchecked|unproven|unverified|false|missing|absent|none|failed)\b")
_PROVEN_WORDS = re.compile(r"\b(proven|proved|checked|verified|confirmed)\b|^(held|ok|yes|true)$")


def _classify_proof(v: Any, depth: int = 0) -> str | None:
    if v is None:
        return None
    if isinstance(v, bool):
        return "proven" if v else "not"
    if isinstance(v, str):
        t = re.sub(r"[_\-\s]+", " ", v.strip().lower())
        if t == "":
            return None
        if _NOT_WORDS.search(t):
            return "not"
        return "proven" if _PROVEN_WORDS.search(t) else "unknown"
    if isinstance(v, dict) and depth < 1:
        for k in ("status", "state", "value", "result", "checked", "proven"):
            c = _classify_proof(v.get(k), depth + 1)
            if c is not None:
                return c
        return "unknown"
    return "unknown"


def _proof_text(v: Any, own: Any = None) -> str | None:
    # A bare code (not_checked) is not a label; only words with spaces, or an object's label, are the record's own.
    # record_check_label (own) is the record's label for record_check.
    if isinstance(own, str) and own.strip() != "":
        t: Any = own
    elif isinstance(v, str) and re.search(r"\s", v.strip()):
        t: Any = v
    elif isinstance(v, dict):
        t = next((v[k] for k in ("label", "text", "description") if v.get(k) is not None), None)
    else:
        t = None
    return t.strip()[:200] if isinstance(t, str) and t.strip() != "" else None


def proof_of(item: dict[str, Any]) -> dict[str, str] | None:
    """An item's proof label, normalised to proof_status (proven_by_record, not_checked_against_record or unknown) and
    proof_label, or None when the record sent none (exchange.ts proofOf; shared vectors spec/vectors/proof_status.json).
    Where several names disagree, or one fact of the item is not checked, the item is not checked."""
    rank = {"proven": 0, "unknown": 1, "not": 2}
    found: list[tuple[str, str | None, str | None]] = []

    def read(o: dict[str, Any]) -> None:
        for k in _PROOF_FIELDS:
            c = _classify_proof(o.get(k))
            if c is None:
                continue
            rec = k == "record_check"
            note = o.get("record_check_note") if rec else None
            found.append((c, _proof_text(o.get(k), o.get("record_check_label") if rec else None),
                          note.strip()[:300] if isinstance(note, str) and note.strip() != "" else None))

    read(item)
    if not found and isinstance(item.get("facts"), list):
        for f in item["facts"]:
            if isinstance(f, dict):
                read(f)
    if not found:
        return None
    worst = found[0]
    for x in found[1:]:
        if rank[x[0]] > rank[worst[0]]:
            worst = x
    status = {"proven": "proven_by_record", "not": "not_checked_against_record"}.get(worst[0], "unknown")
    own = worst[1]
    agrees = own is not None and (
        (status == "proven_by_record" and not _NOT_WORDS.search(own.lower()))
        or (status == "not_checked_against_record" and re.search(r"not checked|unchecked", own.lower()) is not None))
    out = {"proof_status": status, "proof_label": own if agrees and own else _PROOF_LABELS[status]}
    note = worst[2]
    if note is not None and status != "unknown" and (status == "proven_by_record") == (not _NOT_WORDS.search(note.lower())):
        out["proof_note"] = note
    return out


def proof_from_record_checks(rc: Any) -> dict[str, dict[str, str]]:
    """The per-item verdict in the record's record_checks ({proven_by_record: [keys], not_checked_against_record: [keys]}),
    one label per item key; a key listed as not checked wins over one listed as proven (exchange.ts proofFromRecordChecks)."""
    out: dict[str, dict[str, str]] = {}
    if not isinstance(rc, dict):
        return out
    for field, status in (("proven_by_record", "proven_by_record"), ("not_checked_against_record", "not_checked_against_record")):
        for k in rc.get(field) if isinstance(rc.get(field), list) else []:
            if isinstance(k, str) and (out.get(k) or {}).get("proof_status") != "not_checked_against_record":
                out[k] = {"proof_status": status, "proof_label": _PROOF_LABELS[status]}
    return out


def proof_with_checks(item: dict[str, Any], checks: dict[str, dict[str, str]]) -> dict[str, str] | None:
    """An item's label from its own fields, made no better than the record's record_checks list says."""
    own = proof_of(item)
    listed = checks.get(str(item.get("key")))
    if listed is None:
        return own
    if own is None:
        return listed
    if listed["proof_status"] == "not_checked_against_record" and own["proof_status"] != "not_checked_against_record":
        return listed
    return own


def not_checked_item_keys(view: dict[str, Any], wanted: list[str] | None = None) -> list[str]:
    """Keys of the items to be relied on that are not checked against the record, read from the page's answer (get or
    status): per-item record_check (or the older names) and the record's record_checks. `wanted` limits it to those keys."""
    checks = proof_from_record_checks(view.get("record_checks"))
    out = []
    for it in view.get("items") if isinstance(view.get("items"), list) else []:
        if not isinstance(it, dict) or (wanted is not None and str(it.get("key")) not in wanted):
            continue
        p = proof_with_checks(it, checks)
        if p and p["proof_status"] == "not_checked_against_record":
            out.append(str(it.get("key")))
    return out


def rely_request_body(view: dict[str, Any], body: dict[str, Any], acknowledged: bool | None = None) -> dict[str, Any]:
    """The request body for a reliance on a fact sheet, made from what the relying party has read. The acknowledgement is
    the relying party's own decision and is never added silently: acknowledged_not_checked: true goes out only when
    `acknowledged` is explicitly True and some item to be relied on is not checked. Otherwise, with items not checked,
    this raises an input error naming them and what to do (exchange.ts relyRequestBody)."""
    wanted = [str(x) for x in body["items"]] if isinstance(body.get("items"), list) else None
    rest = {k: v for k, v in body.items() if k != "acknowledged_not_checked"}
    keys = not_checked_item_keys(view, wanted)
    if not keys:
        return rest
    one = len(keys) == 1
    if acknowledged is not True:
        raise DocInputError([{"path": "acknowledged_not_checked", "message": (
            f"{'item' if one else 'items'} {', '.join(keys)} {'is' if one else 'are'} not checked against the record: the record does "
            f"not hold the capture and row {'it cites' if one else 'they cite'}. Read {'it' if one else 'them'} and decide: pass "
            f"acknowledged_not_checked: true to rely on {'it' if one else 'them'} anyway (the reliance is recorded but never counted), "
            f"or leave {'it' if one else 'them'} out of items. Nothing was recorded.")}])
    return {**rest, "acknowledged_not_checked": True}


def rely_on_fact_sheet(inp: dict[str, Any]) -> dict[str, Any]:
    """Record a relying party's reliance on a fact sheet's items: read the package (get) first to see which items are not
    checked against the record, then rely, sending the acknowledgement only as rely_request_body allows."""
    m = re.search(r"#/r/([0-9a-f-]{36})/([0-9a-zA-Z]+)/?$", str(inp.get("link", "")).strip())
    if not m:
        raise DocInputError([{"path": "link", "message": "not a package link from fact_package_send"}])
    id_, token = m.group(1), m.group(2)
    view = _call({"action": "get", "id": id_, "token": token}, False)
    body = rely_request_body(view, {"action": "rely", "id": id_, "token": token, "name": inp.get("name"), "firm": inp.get("firm"),
                                    "role": inp.get("role"), **({"items": inp["items"]} if inp.get("items") else {})},
                             inp.get("acknowledged_not_checked"))
    return _call(body, False)


def _proof_note(not_checked: int) -> str | None:
    if not_checked <= 0:
        return None
    return (f"{not_checked} item{'' if not_checked == 1 else 's'} cite{'s' if not_checked == 1 else ''} a public-record fact that was "
            "not checked against the record (proof_status not_checked_against_record, or unknown where the record did not say). "
            "Say so when you pass them on: they are carried with that label, and are not proven by the record.")


def _id_and_token(inp: dict[str, Any]) -> tuple[str, str]:
    if inp.get("status_link"):
        m = re.search(r"#/r/([0-9a-f-]{36})/([0-9a-zA-Z]+)/?$", inp["status_link"].strip())
        if not m:
            raise DocInputError([{"path": "status_link", "message": "not a status link from fact_package_send"}])
        return m.group(1), m.group(2)
    if inp.get("package_id") and inp.get("token"):
        return inp["package_id"], inp["token"]
    raise DocInputError([{"path": "", "message": "give status_link, or package_id with token"}])


def fact_package_status(args: dict[str, Any]) -> dict[str, Any]:
    id_, token = _id_and_token(args)
    s = _call({"action": "status", "id": id_, "token": token}, False)
    status_checks = proof_from_record_checks(s.get("record_checks"))
    items = []
    fact_sheet = s.get("kind") == "fact_sheet"
    for it in s["items"]:
        r = it.get("response")
        if r:
            answer: dict[str, Any] | None = {"decision": "agreed" if r.get("decision") == "confirm" else "disputed",
                                             "note": r.get("note"), "tenants_own_version": r.get("own_value"),
                                             "by": r.get("responded_by_name"), "at": r.get("responded_at")}
        elif it.get("position") == "accept_theirs":
            answer = {"decision": "accepted_by_sender"}
        elif it.get("grade") is not None or fact_sheet:
            answer = {"decision": "asserted_by_sender"}
        else:
            answer = None
        row: dict[str, Any] = {"key": it.get("key"), "label": it.get("label"), "position": it.get("position"), "value": it.get("value"),
                               "their_value": it.get("their_value")}
        if it.get("number") is not None:
            row["number"] = it["number"]
        if it.get("text") is not None:
            row["text"] = it["text"]
        if it.get("tenant_to_confirm") is True:
            row["tenant_to_confirm"] = True
        if it.get("grade") is not None:
            row["grade"] = it["grade"]
            row["grade_label"] = it.get("grade_label")
            if it.get("differences"):
                row["differences"] = it["differences"]
        row["answer"] = answer
        if fact_sheet:
            row["relied_by"] = _relied_by(s, str(it.get("key")))
        row.update(proof_with_checks(it, status_checks) or {})
        items.append(row)
    not_checked = sum(1 for x in items if x.get("proof_status") not in (None, "proven_by_record"))
    return {
        "package_id": s.get("id"), **({"kind": "fact_sheet"} if fact_sheet else {}),
        "title": s.get("title"), "status": s.get("status"), "sandbox": s.get("sandbox"),
        "test_mode": s.get("sandbox"), "to": (s.get("to") or {}).get("organisation"), "package_root": s.get("package_root"),
        "integrity": s.get("integrity"), "items": items,
        "awaiting_answer": sum(1 for x in items if x["position"] == "state_ours" and x["answer"] is None),
        "agreed": sum(1 for x in items if (x["answer"] or {}).get("decision") == "agreed"),
        "disputed": sum(1 for x in items if (x["answer"] or {}).get("decision") == "disputed"),
        **({"items_relied_on": sum(1 for x in items if x["relied_by"]),
            "items_not_yet_relied_on": sum(1 for x in items if not x["relied_by"])} if fact_sheet else {}),
        **({"items_not_checked_against_record": not_checked, "proof_note": _proof_note(not_checked)} if not_checked > 0 else {}),
        "reliances": s.get("reliances"),
        **({"attestation": s["attestation"]} if isinstance(s.get("attestation"), dict) else {}),
        **({"package_signature": s["package_signature"]} if isinstance(s.get("package_signature"), dict) else {}),
        **({"reliers": s["reliers"]} if isinstance(s.get("reliers"), list) else {}),
        **({"signature": _signature_out(s["signature"])} if isinstance(s.get("signature"), dict) else {}),
        **({"links": [{"link": l.get("link"), "label": l.get("label"), "first_opened_at": l.get("first_opened_at"),
                       "last_opened_at": l.get("last_opened_at"), "open_count": l.get("open_count") or 0,
                       "reliance": l.get("reliance") or []} for l in s["links"]]}
           if isinstance(s.get("links"), list) else {}),
        "responded_at": s.get("responded_at"),
    }


def _relied_by(s: dict[str, Any], key: str) -> list[dict[str, Any]]:
    """Fact sheet: who has relied on one item. From the reliances the Record lists (the firm and when; an item's reliance
    key is its key, then @ and a short code for the firm) and, where the sender's view lists each link's reliance, the
    name and role the relying party gave."""
    rows = s.get("reliances") if isinstance(s.get("reliances"), list) else []
    linked = [x for l in (s.get("links") if isinstance(s.get("links"), list) else [])
              for x in (l.get("reliance") if isinstance(l.get("reliance"), list) else [])]
    out = []
    for r in rows:
        if str(r.get("item_key") or "").split("@")[0] != key:
            continue
        who = next((x for x in linked if x.get("firm") == r.get("relied_by") and isinstance(x.get("statements"), list)
                    and key in x["statements"]), None)
        out.append({"firm": r.get("relied_by"), "name": (who or {}).get("name"), "role": (who or {}).get("role"),
                    "at": r.get("recorded_at") or (who or {}).get("at")})
    return out


def _signature_out(g: dict[str, Any]) -> dict[str, Any]:
    """The tenant's signature as the FactLot record holds it (name, title, UTC time, consent version and text, content hash)."""
    if g.get("signed") is not True:
        return {"signed": False, "answered_without_signature": g.get("answered_without_signature") is True,
                "signature_required": g.get("signature_required") is True}
    return {"signed": True, "signer_name": g.get("signer_name"), "signer_title": g.get("signer_title"),
            "signer_organisation": g.get("signer_organisation"), "signed_at": g.get("signed_at"), "signed_line": g.get("signed_line"),
            "consent_version": g.get("consent_version"), "consent_text": g.get("consent_text"),
            "content_sha256": g.get("content_sha256"), "content_check": g.get("content_check")}


def _dispute_note(note: str, own: Any) -> str:
    """The dispute's note as sent: the record keeps only the note for this kind, so the figure goes in it too."""
    return f"{note.strip()} Our figure: {_js_str(own)}."


def _js_str(v: Any) -> str:
    from ._core import js_number_str
    return js_number_str(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else str(v)


def _respond_id_and_token(inp: dict[str, Any]) -> tuple[str, str]:
    if inp.get("link"):
        m = re.search(r"#/r/([0-9a-f-]{36})/([0-9a-zA-Z]+)/?$", inp["link"].strip())
        if not m:
            raise DocInputError([{"path": "link", "message":
                                  "not a link from fact_package_send: give the link you were sent (it ends #/r/<package id>/<token>), "
                                  "or package_id with token"}])
        return m.group(1), m.group(2)
    if inp.get("package_id") and inp.get("token"):
        return inp["package_id"], inp["token"]
    raise DocInputError([{"path": "link", "message": "give link (the link you were sent), or package_id with token"}])


def respond_fact_package(inp: dict[str, Any]) -> dict[str, Any]:
    """The receiving party answers a package it was sent, item by item (mirror of respondFactPackage in exchange.ts)."""
    issues: list[dict[str, str]] = []
    if inp.get("approval_confirmed") is not True:
        issues.append({"path": "approval_confirmed", "message":
                       "refused: nothing is answered without approval_confirmed true, confirming that the person named in "
                       "responded_by_name reviewed every item, the sender's figure, the quote and page behind each, and each decision"})
    if inp.get("email") is not None and inp.get("code") is not None:
        issues.append({"path": "code", "message": "give email to be sent a code, or code to enter it, not both on one call"})
    id_, token = _respond_id_and_token(inp)
    seen: set[str] = set()
    for i, d in enumerate(inp["decisions"]):
        if d["key"] in seen:
            issues.append({"path": f"decisions.{i}.key", "message": f"two decisions for item {d['key']}: give one"})
        seen.add(d["key"])
        if d["decision"] == "agree":
            if "own_value" in d:
                issues.append({"path": f"decisions.{i}.own_value", "message":
                               "a figure that differs from the sender's is a dispute: set decision to dispute, or remove own_value"})
        else:
            if "own_value" not in d:
                issues.append({"path": f"decisions.{i}.own_value", "message":
                               f"give your own figure for item {d['key']} (the figure you say is right), or set decision to agree"})
            if not str(d.get("note") or "").strip():
                issues.append({"path": f"decisions.{i}.note", "message": f"say what is wrong with item {d['key']} in a sentence"})
            elif "own_value" in d and len(_dispute_note(d["note"], d["own_value"])) > 600:
                issues.append({"path": f"decisions.{i}.note", "message":
                               "the note and your figure together are over 600 characters: shorten the note"})
    if issues:
        raise DocInputError(issues[:20])

    pkg = _call({"action": "get", "id": id_, "token": token, "count": False}, False)
    kind = str(pkg.get("kind") or "")
    if pkg.get("role") != "counterparty":
        raise DocInputError([{"path": "link", "message":
                              "this link cannot answer the package: only the link sent to the receiving party (link_for_counterparty) can"}])
    if kind == "estoppel":
        raise DocInputError([{"path": "link", "message":
                              "an estoppel is answered and signed by the tenant's signer (full name, title and electronic signature) "
                              "on the package's web page: open the link in a browser; this tool does not sign for anyone"}])
    if kind in ("rent_roll", "fact_sheet"):
        raise DocInputError([{"path": "link", "message":
                              f"a {'rent roll' if kind == 'rent_roll' else 'fact sheet'} has no answer step: the sender states it and a "
                              "relying party records reliance on each item on the package's web page"}])
    if pkg.get("status") != "sent":
        raise DocInputError([{"path": "link", "message":
                              f"this package was already {pkg.get('status')}: it cannot be answered again; read it with "
                              "fact_package_status (the sender's link)"}])
    items = pkg.get("items") if isinstance(pkg.get("items"), list) else []
    stated = [x for x in items if x.get("position") == "state_ours"]
    by_key = {d["key"]: d for d in inp["decisions"]}
    known = [str(x["key"]) for x in stated]
    for i, d in enumerate(inp["decisions"]):
        if d["key"] not in known:
            issues.append({"path": f"decisions.{i}.key", "message":
                           f"{d['key']} is not an item that needs your answer; the items are: {', '.join(known)}"})
    for it in stated:
        if str(it["key"]) not in by_key:
            issues.append({"path": "decisions", "message":
                           f"no decision for item {it['key']} (\"{it.get('label')}\"): add {{ key: \"{it['key']}\", decision: \"agree\" }} "
                           "or a dispute with your own figure and a note"})
    if issues:
        raise DocInputError(issues[:20])

    sandbox = pkg.get("sandbox") is True
    caller = current_exchange_caller() or {}
    if not sandbox and not (_token() and caller.get("account_id")):
        raise DocInputError([{"path": "link", "message":
                              "this package was sent for real, and answering it records a reliance between the two firms, which needs a "
                              "full FactLot account key (a paid fl_live_ key or an email-verified fl_free_ key) on a connection to the "
                              "hosted FactLot service; none came with this call. Open the link in a browser to answer there"}])

    if inp.get("email") is not None:
        _call({"action": "request_code", "id": id_, "token": token, "email": inp["email"]}, False)
        return {"package_id": id_, "answered": False, "code_requested": True, "test_mode": sandbox,
                "message": "A one-time code was requested for the address you gave (valid 15 minutes). Nothing was answered.",
                "next": "Call fact_package_respond again with the same decisions and code set to the code that arrives at that address."}
    if inp.get("code") is not None:
        _call({"action": "verify_code", "id": id_, "token": token, "code": inp["code"]}, False)

    decisions = []
    for d in inp["decisions"]:
        row: dict[str, Any] = {"key": d["key"], "decision": d["decision"]}
        if d["decision"] == "dispute":
            # The record keeps own_value for an estoppel only, so the figure goes in the note and own_value is not sent.
            row["note"] = _dispute_note(d["note"], d["own_value"])
        elif d.get("note"):
            row["note"] = d["note"]
        decisions.append(row)
    try:
        done = _call({"action": "respond", "id": id_, "token": token, "responded_by_name": inp["responded_by_name"],
                      "responded_by_org": inp["responded_by_org"], "decisions": decisions}, False)
    except DocInputError as e:
        if re.search(r"confirm your email address", json.dumps(e.issues), re.I):
            raise DocInputError([{"path": "email", "message":
                                  "the record asks the answering party to confirm an email address first: give email (an address you "
                                  "control) to be sent a one-time code, then call again with the same decisions and code"}]) from None
        raise
    reliances = done.get("reliances_recorded") if isinstance(done.get("reliances_recorded"), list) else []
    note = done.get("reliance_note")
    agreed, disputes = done.get("agreed"), done.get("disputes")
    if sandbox:
        message = ("TEST MODE: the package was sent in test mode, so this answer records no real reliance and does not count in the "
                   "FactLot record's measure. The sender can read it with fact_package_status.")
    else:
        message = (f"ANSWERED FOR REAL: {agreed} item{'' if agreed == 1 else 's'} agreed and {disputes} disputed. A reliance is recorded "
                   f"for each agreed item ({len(reliances)} now). A disputed item is never recorded as relied on."
                   f"{(' ' + str(note)) if note else ''}")
    return {
        "package_id": id_, "answered": True, "status": done.get("status"), "agreed": agreed, "disputed": disputes,
        "recorded_as": "sandbox" if sandbox else "real", "test_mode": sandbox,
        "items": [{"key": d["key"], "decision": "agreed" if d["decision"] == "agree" else "disputed",
                   **({"own_value": d["own_value"]} if "own_value" in d else {})} for d in inp["decisions"]],
        "reliances_recorded": len(reliances), "message": message,
        "note": "The sender reads the answer with fact_package_status. The answer cannot be changed after it is sent.",
    }
