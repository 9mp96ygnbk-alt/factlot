/**
 * Input errors an agent can act on: every one names the field (issues[].path), the rule broken
 * (the message) and the fix (`fix`). Errors that arrive without a field (an ID that does not
 * parse, a rule across several fields) get their field named here, from the input and the tool's
 * own schema. An input error is never counted by the hosted meter; this adds words, nothing else.
 */
import type { ToolError } from "./catalog.ts";

type Issue = { path: string; message: string };

const FIELDS_KINDS = new Set([
  "CalcInputError",
  "InputError",
  "FactLotIdError",
]);

function camelToSnake(s: string): string {
  return s.replace(/([A-Z])/g, (m) => `_${m.toLowerCase()}`);
}

/** Paths of the string values in `args` (top level, then one array/object level down). */
function stringPaths(args: unknown): [string, string][] {
  const out: [string, string][] = [];
  const walk = (v: unknown, p: string, depth: number) => {
    if (typeof v === "string") out.push([p, v]);
    else if (depth < 3 && Array.isArray(v))
      v.slice(0, 50).forEach((x, i) =>
        walk(x, p ? `${p}.${i}` : `${i}`, depth + 1),
      );
    else if (depth < 3 && v && typeof v === "object")
      for (const [k, x] of Object.entries(v))
        walk(x, p ? `${p}.${k}` : k, depth + 1);
  };
  walk(args, "", 0);
  return out;
}

/** The field an input error is about, when its issue left the path empty. */
function fieldFor(
  message: string,
  args: unknown,
  properties: string[],
  required: string[],
): string {
  // The value the message quotes ("nonsense" is not a FactLot URN).
  for (const [p, v] of stringPaths(args)) {
    if (v.length > 0 && message.includes(`"${v}"`)) return p;
  }
  // A field the message names (including a camelCase name from the ID library).
  const words = message.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  for (const w of words) {
    const snake = camelToSnake(w);
    if (properties.includes(w)) return w;
    if (properties.includes(snake)) return snake;
  }
  if (required.length) return required[0]!;
  return properties[0] ?? "";
}

const NAME_MAX = 64;

/** What an echoed name that looks like a key or token is shown as. */
export const REDACTED_NAME =
  "[a name that looks like a key or token, not shown]";

/**
 * Runs of text shaped like a key or token: a known key prefix (Stripe, FactLot, GitHub, Slack, AWS), a JWT,
 * a bearer credential, or a run of 32 or more key characters mixing upper case, lower case and digits.
 * Must match _SECRET_RUN in python/src/factlot/actionable.py.
 */
const SECRET_RUN =
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]*|\bfl_(?:live|free|guest)_[A-Za-z0-9_-]*|\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]*|\bxox[abprs]-[A-Za-z0-9-]*|\bAKIA[0-9A-Z]{12,}|\beyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]*)*|\b[Bb]earer\s+\S+|(?<generic>[A-Za-z0-9_+/=-]{32,})/g;

/** A generic run counts only when it mixes upper case, lower case and digits (a long field name does not). */
function secretShaped(run: string, generic: string | undefined): boolean {
  if (generic === undefined) return true;
  return /[A-Z]/.test(run) && /[a-z]/.test(run) && /[0-9]/.test(run);
}

/** The text with every run shaped like a key or token replaced (REDACTED_NAME). */
export function redactSecrets(text: string): string {
  return text.replace(SECRET_RUN, (run: string, ...rest: unknown[]) => {
    const groups = rest.at(-1) as { generic?: string };
    return secretShaped(run, groups.generic) ? REDACTED_NAME : run;
  });
}

/**
 * A caller's own name (a field name, a tool name) as echoed back: a key- or token-shaped part is never shown,
 * and the rest is cut to 64 characters (a caller's own key can be any length).
 */
export function shownName(name: string): string {
  const r = redactSecrets(name);
  return r.length > NAME_MAX ? `${r.slice(0, NAME_MAX)}...` : r;
}

const shown = shownName;

/** The fix for one issue, in words a caller can act on. */
function fixFor(i: Issue, kind: string): string {
  const m = i.message;
  const f = shown(i.path || "the input");
  let r = /expected (.+?), received undefined/.exec(m);
  if (r) return `add the required field ${f} as ${r[1]}`;
  r = /expected (.+?), received (\w+)/.exec(m);
  if (r) return `send ${f} as ${r[1]}, not ${r[2]}`;
  if (/unknown field/.test(m)) {
    const k = /known fields here: (.*)$/.exec(m);
    return k
      ? `remove ${f}, or use one of: ${k[1]}`
      : `remove ${f}; it is not a field of this tool`;
  }
  if (/Too small|>=|at least/i.test(m))
    return `send ${f} at or above the minimum the message gives`;
  if (/Too big|<=|at most|over/i.test(m))
    return `send ${f} at or below the maximum the message gives`;
  if (/Invalid option|expected one of/i.test(m))
    return `send ${f} as one of the values the message lists`;
  if (/not a FactLot URN|not a valid .* URN|is a \w+ URN/.test(m))
    return `send ${f} as a FactLot URN of the right kind, for example fl:parcel:<id> as registry_resolve_parcel returns it`;
  if (/short ID/.test(m))
    return `send ${f} as a FactLot short ID (fl_<kind>_<id>) or a URN`;
  if (/empty after normalization/.test(m))
    return `send ${f} with at least one letter or digit`;
  if (/digits|ZIP/.test(m))
    return `send ${f} in the digit format the message gives`;
  if (kind === "FactLotIdError")
    return `correct ${f} as the message says and call again`;
  return `correct ${f} as the message says and call again; an input error is never counted`;
}

/**
 * The same outcome with each input error's fields named (`fields`) and a `fix` added. Other outcomes, and
 * errors that are not about input (the registry down, a package not found), are returned as they came.
 */
export function actionableOutcome<T extends { ok: boolean }>(
  outcome: T,
  args: unknown,
  schema: Record<string, unknown> | undefined,
): T {
  const o = outcome as unknown as { ok: boolean; error?: ToolError };
  if (o.ok || !o.error || !FIELDS_KINDS.has(o.error.error)) return outcome;
  const e = o.error;
  const props = Object.keys(
    ((schema as { properties?: object } | undefined)?.properties ??
      {}) as object,
  );
  const required = ((schema as { required?: unknown } | undefined)?.required ??
    []) as string[];
  const given: Issue[] = e.issues.length
    ? e.issues
    : [{ path: "", message: e.message.replace(/^invalid input: /, "") }];
  // The issues stay as the check made them (the vectors shared with the Python twin pin them);
  // `fields` names the field of each, inferred where the check left the path empty.
  const named = given.map((i) =>
    i.path
      ? i
      : {
          path: fieldFor(i.message, args, props, required),
          message: i.message,
        },
  );
  const fields = [...new Set(named.map((i) => shown(i.path)).filter(Boolean))];
  const fix = named.map((i) => fixFor(i, e.error)).join("; ");
  // A long field name (the caller's own key) is echoed in the message in full too: cut it there as well, and a
  // key- or token-shaped one is not shown anywhere, its issue's path included.
  let message = e.message;
  for (const p of new Set(named.map((i) => i.path)))
    if (shown(p) !== p) message = message.split(p).join(shown(p));
  // A key- or token-shaped VALUE the message or an issue's message quotes is not shown either.
  message = redactSecrets(message);
  const issues = e.issues.map((i) => ({
    ...i,
    path: redactSecrets(i.path),
    message: redactSecrets(i.message),
  }));
  return {
    ...outcome,
    error: { ...e, message, issues, fields, fix: redactSecrets(fix) },
  } as unknown as T;
}
