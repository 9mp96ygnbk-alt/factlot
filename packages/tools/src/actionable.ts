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

/** A field name as echoed back to the caller: cut to 64 characters (a caller's own key can be any length). */
function shown(name: string): string {
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX)}...` : name;
}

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
  // A long field name (the caller's own key) is echoed in the message in full too: cut it there as well.
  let message = e.message;
  for (const p of new Set(named.map((i) => i.path)))
    if (p.length > NAME_MAX) message = message.split(p).join(shown(p));
  return {
    ...outcome,
    error: { ...e, message, fields, fix },
  } as unknown as T;
}
