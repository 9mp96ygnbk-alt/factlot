"""Input errors an agent can act on (port of packages/tools/src/actionable.ts).

Every input error names its fields (``fields``) and says the fix (``fix``). ``issues`` stay as the check made them
(the shared vectors pin them); ``fields`` is inferred where an issue left its path empty.
"""

from __future__ import annotations

import re
from typing import Any

_FIELDS_KINDS = {"CalcInputError", "InputError", "FactLotIdError"}
_NAME_MAX = 64


def _camel_to_snake(s: str) -> str:
    return re.sub(r"([A-Z])", lambda m: "_" + m.group(1).lower(), s)


def _string_paths(args: Any) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []

    def walk(v: Any, p: str, depth: int) -> None:
        if isinstance(v, str):
            out.append((p, v))
        elif depth < 3 and isinstance(v, list):
            for i, x in enumerate(v[:50]):
                walk(x, f"{p}.{i}" if p else f"{i}", depth + 1)
        elif depth < 3 and isinstance(v, dict):
            for k, x in v.items():
                walk(x, f"{p}.{k}" if p else k, depth + 1)

    walk(args, "", 0)
    return out


def _field_for(message: str, args: Any, properties: list[str], required: list[str]) -> str:
    for p, v in _string_paths(args):
        if len(v) > 0 and f'"{v}"' in message:
            return p
    for w in re.findall(r"[A-Za-z_][A-Za-z0-9_]*", message):
        snake = _camel_to_snake(w)
        if w in properties:
            return w
        if snake in properties:
            return snake
    if required:
        return required[0]
    return properties[0] if properties else ""


REDACTED_NAME = "[a name that looks like a key or token, not shown]"
# Runs of text shaped like a key or token (actionable.ts SECRET_RUN): a known key prefix, a JWT, a bearer
# credential, or a run of 32 or more key characters mixing upper case, lower case and digits.
_SECRET_RUN = re.compile(
    r"\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]*|\bfl_(?:live|free|guest)_[A-Za-z0-9_-]*"
    r"|\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]*|\bxox[abprs]-[A-Za-z0-9-]*|\bAKIA[0-9A-Z]{12,}"
    r"|\beyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*)*|\b[Bb]earer\s+\S+|(?P<generic>[A-Za-z0-9_+/=-]{32,})", re.ASCII)


def _redact_run(m: re.Match[str]) -> str:
    run = m.group(0)
    if m.group("generic") is None:
        return REDACTED_NAME
    mixed = re.search(r"[A-Z]", run) and re.search(r"[a-z]", run) and re.search(r"[0-9]", run)
    return REDACTED_NAME if mixed else run


def redact_secrets(text: str) -> str:
    """The text with every run shaped like a key or token replaced (REDACTED_NAME)."""
    return _SECRET_RUN.sub(_redact_run, text)


def shown_name(name: str) -> str:
    """A caller's own name as echoed back: never key- or token-shaped, cut to 64 characters."""
    r = redact_secrets(name)
    return r[:_NAME_MAX] + "..." if len(r) > _NAME_MAX else r


_shown = shown_name


def _fix_for(issue: dict[str, str], kind: str) -> str:
    m = issue["message"]
    f = _shown(issue["path"] or "the input")
    r = re.search(r"expected (.+?), received undefined", m)
    if r:
        return f"add the required field {f} as {r.group(1)}"
    r = re.search(r"expected (.+?), received (\w+)", m)
    if r:
        return f"send {f} as {r.group(1)}, not {r.group(2)}"
    if "unknown field" in m:
        k = re.search(r"known fields here: (.*)$", m)
        return f"remove {f}, or use one of: {k.group(1)}" if k else f"remove {f}; it is not a field of this tool"
    if re.search(r"Too small|>=|at least", m, re.I):
        return f"send {f} at or above the minimum the message gives"
    if re.search(r"Too big|<=|at most|over", m, re.I):
        return f"send {f} at or below the maximum the message gives"
    if re.search(r"Invalid option|expected one of", m, re.I):
        return f"send {f} as one of the values the message lists"
    if re.search(r"not a FactLot URN|not a valid .* URN|is a \w+ URN", m):
        return f"send {f} as a FactLot URN of the right kind, for example fl:parcel:<id> as registry_resolve_parcel returns it"
    if "short ID" in m:
        return f"send {f} as a FactLot short ID (fl_<kind>_<id>) or a URN"
    if "empty after normalization" in m:
        return f"send {f} with at least one letter or digit"
    if re.search(r"digits|ZIP", m):
        return f"send {f} in the digit format the message gives"
    if kind == "FactLotIdError":
        return f"correct {f} as the message says and call again"
    return f"correct {f} as the message says and call again; an input error is never counted"


def actionable_outcome(outcome: dict[str, Any], args: Any, schema: dict[str, Any] | None) -> dict[str, Any]:
    """The same outcome with each input error's ``fields`` and a ``fix`` added; other outcomes unchanged."""
    if not isinstance(outcome, dict) or outcome.get("error") not in _FIELDS_KINDS:
        return outcome
    props = list(((schema or {}).get("properties") or {}).keys())
    required = list((schema or {}).get("required") or [])
    message = str(outcome.get("message", ""))
    issues = outcome.get("issues") or []
    given = issues if issues else [{"path": "", "message": re.sub(r"^invalid input: ", "", message)}]
    named = [i if i.get("path") else {"path": _field_for(i["message"], args, props, required), "message": i["message"]}
             for i in given]
    fields = list(dict.fromkeys(_shown(i["path"]) for i in named if i["path"]))
    fix = "; ".join(_fix_for(i, outcome["error"]) for i in named)
    for p in dict.fromkeys(i["path"] for i in named):
        if _shown(p) != p:
            message = message.replace(p, _shown(p))
    # A key- or token-shaped VALUE the message or an issue's message quotes is not shown either.
    out = {**outcome, "message": redact_secrets(message), "fields": fields, "fix": redact_secrets(fix)}
    if issues:
        out["issues"] = [{**i, "path": redact_secrets(str(i.get("path", ""))),
                          "message": redact_secrets(str(i.get("message", "")))} for i in issues]
    return out
