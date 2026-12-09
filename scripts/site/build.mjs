#!/usr/bin/env node
// Builds factlot.com into one folder: copies site/ (without its notes and anything named _*) and renders
// the pages generated from the tool catalog and the shared vectors. Every number on a generated
// page is computed here by the built packages and checked against a vector case, and the build
// fails on a broken internal link, an external script or stylesheet, or JSON-LD that does not parse.
//
//   npm run build && node scripts/site/build.mjs [outDir]   (default deploy/cloudflare/public)
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { transformSync } from "esbuild";

import {
  countyBody,
  countyDescription,
  countyTitle,
  exampleBody,
  exampleDescription,
  exampleTitle,
  otherDistrictsTable,
  valueCountyCount,
  hubExampleLinks,
  countWord,
  hubHostedTable,
  hubRollSentence,
  hubCountyLinks,
  hubReadouts,
  countyReadouts,
  texasMap,
} from "./texas-pages.mjs";
import {
  paidToolsOf,
  restReference,
  restReferenceHtml,
  restReferenceJson,
  vectorInputs,
} from "./rest-reference.mjs";
import {
  connectBody,
  connectData,
  connectFigure,
  connectJson,
} from "./connect.mjs";
import {
  HOME_CONNECT,
  connectTile,
  coveragePreview,
  factCard,
  flowTall,
  flowWide,
  platSvg,
  texasSoftwareSentence,
} from "./home.mjs";
import {
  buildCoverageCatalog,
  loadSourceConfigs,
} from "./coverage-catalog.mjs";
import {
  hostedMarkets,
  marketBody,
  marketCard,
  marketDescription,
  marketLinks,
  marketTitle,
  sourceNotices,
} from "./market-pages.mjs";
import {
  fieldsLead,
  hostedFieldsTable,
  placeFieldsText,
  servedFields,
} from "./fields.mjs";
import {
  CONTACT,
  OPERATOR,
  headLinks,
  siteFooter,
  siteHeader,
} from "./shell.mjs";
import { siteProblems } from "./link-check.mjs";
import { published } from "./site-files.mjs";
import { INSETS, box, insetSvg, miniMapSvg } from "./coverage-maps.mjs";
import {
  indexBody,
  indexDescription,
  indexTitle,
  loadStories,
  storyBody,
  storyPath,
  storyTitle,
} from "./stories.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const out = path.resolve(
  process.argv[2] ?? path.join(root, "deploy/cloudflare/public"),
);
const SITE = "https://factlot.com";
const REPO = "https://github.com/factlot/factlot";
const TODAY = new Date().toISOString().slice(0, 10);

const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const readJson = (rel) => JSON.parse(read(rel));
const { runTool, tools: toolSpecs } = await import(
  pathToFileURL(path.join(root, "packages/tools/dist/index.js")).href
);
const { ReportRequest, reportRequestJsonSchema } = await import(
  pathToFileURL(path.join(root, "packages/reports/dist/index.js")).href
);

const VERSION = readJson("packages/mcp/package.json").version;
const catalog = readJson("spec/schemas/tools.json");
const tools = Array.isArray(catalog) ? catalog : catalog.tools;
const toolByName = new Map(tools.map((t) => [t.name, t]));
const calcTools = tools.filter((t) => t.name.startsWith("calc_"));

// Data stories (docs/data-stories.md): verified story files under site/_data/stories. With none, the
// /data/ section is not built and not linked. FACTLOT_STORIES_DIR points the build at another folder (tests).
const stories = loadStories(
  process.env.FACTLOT_STORIES_DIR
    ? path.resolve(process.env.FACTLOT_STORIES_DIR)
    : path.join(root, "site/_data/stories"),
);

const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** Last commit date of any of the files (YYYY-MM-DD), or today for uncommitted work. */
function lastmod(files) {
  const dirty = execFileSync("git", ["status", "--porcelain", "--", ...files], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  if (dirty) return TODAY;
  const d = execFileSync("git", ["log", "-1", "--format=%cs", "--", ...files], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  return d || TODAY;
}

// Plan facts from site/_data/plans.json (scripts/site/gen-plans.ts writes it from deploy/cloudflare/src/plans.ts):
// what needs a Pro or Team key, how a lookup is counted, prices and the checkout links /v1/plans gives. The
// pricing, home, MCP and Try pages state them through these {{PLAN_*}} placeholders, so none of them can drift.
const plansData = readJson("site/_data/plans.json");
/** Escaped text with each snake_case identifier (registry_get, as_of, registry_*) as code. */
const codeify = (text) =>
  esc(text).replace(
    /\bregistry_\*|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g,
    (m) => `<code>${m}</code>`,
  );
const proPlan = plansData.paid.find((p) => p.id === "pro");
const teamPlan = plansData.paid.find((p) => p.id === "team");
const grouped = (v) => v.toLocaleString("en-US");
// The paid-only entries as a list: the sentence's own opening, then one item per entry with what
// Free gets instead. The sentence must be exactly its entries, so the list cannot say otherwise.
const paidOnlyLead = plansData.paid_only_text.split(": ")[0];
{
  const whats = plansData.paid_only.map((f) => f.what);
  if (
    plansData.paid_only_text !==
    `${paidOnlyLead}: ${whats.slice(0, -1).join("; ")}; and ${whats.at(-1)}.`
  )
    throw new Error("plans.json: paid_only_text is not its paid_only entries");
}
const PLAN_VARS = {
  PLAN_PAID_ONLY_LEAD: esc(paidOnlyLead),
  PLAN_PAID_ONLY_LIST: `<ul class="paid-only">
${plansData.paid_only.map((f) => `<li>${codeify(f.what)}<br /><span class="small">Free: ${codeify(f.free)}</span></li>`).join("\n")}
</ul>`,
  PLAN_FREE_RPM: grouped(plansData.free.requests_per_minute),
  PLAN_FREE_LOOKUPS_DAY: grouped(plansData.free.registry_lookups_per_day),
  PLAN_FREE_REPORTS: grouped(plansData.free.reports_per_month),
  PLAN_PRO_KEYS: grouped(proPlan.keys),
  PLAN_PRO_RPM: grouped(proPlan.requests_per_minute),
  PLAN_PRO_LOOKUPS: grouped(proPlan.registry_lookups_per_month),
  PLAN_PRO_REPORTS: grouped(proPlan.reports_per_month),
  PLAN_TEAM_MONTHLY_USD: String(teamPlan.usd_per_month),
  PLAN_TEAM_KEYS: grouped(teamPlan.keys),
  PLAN_TEAM_RPM: grouped(teamPlan.requests_per_minute),
  PLAN_TEAM_LOOKUPS: grouped(teamPlan.registry_lookups_per_month),
  PLAN_TEAM_REPORTS: grouped(teamPlan.reports_per_month),
  PLAN_PAID_ONLY: codeify(plansData.paid_only_text),
  PLAN_LOOKUP_COUNTED: codeify(plansData.lookup_counted),
  PLAN_LOOKUP_RULE: codeify(plansData.lookup_rule),
  PLAN_FREE_KEY_NOTE: esc(plansData.free.free_key_note),
  PLAN_PRO_MONTHLY_USD: String(proPlan.usd_per_month),
  PLAN_PRO_YEARLY_USD: String(proPlan.usd_per_year),
  PLAN_CHECKOUT_PRO: esc(plansData.checkout.pro),
  PLAN_CHECKOUT_PRO_YEARLY: esc(plansData.checkout.pro_yearly),
  PLAN_CHECKOUT_TEAM: esc(plansData.checkout.team),
};

function fill(template, vars) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => {
    if (!(k in vars)) throw new Error(`no value for ${m}`);
    return vars[k];
  });
}

const text = (html) =>
  html
    .replace(/<[^>]+>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The body with an id on every h2 (a heading without one gets its words, lower-cased and
 * hyphenated), and the sections for the contents list: [id, text] of each h2 that is not a
 * card's or a boxed panel's heading.
 */
function sections(body) {
  const taken = new Set([...body.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const list = [];
  const out = body.replace(
    /<h2\b([^>]*)>([\s\S]*?)<\/h2>/g,
    (whole, attrs, inner, offset) => {
      const before = body.slice(0, offset).trimEnd();
      if (/<article class="[^"]*">$/.test(before)) return whole;
      let id = /\bid="([^"]+)"/.exec(attrs)?.[1];
      if (!id) {
        const base =
          text(inner)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "section";
        id = base;
        for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
        taken.add(id);
        attrs += ` id="${id}"`;
      }
      // A boxed section's heading: the contents list points at the box.
      const box = /<section class="[^"]*" id="([^"]+)"[^>]*>$/.exec(before);
      list.push([box ? box[1] : id, text(inner)]);
      return `<h2${attrs}>${inner}</h2>`;
    },
  );
  return { body: out, list };
}

/**
 * A table marked `stack` becomes one box per row on a phone, so each cell takes its column's
 * heading as `data-label` (the row's own heading is the first column).
 */
function labelCells(table) {
  const heads = [
    ...(/<thead>[\s\S]*?<\/thead>/.exec(table)?.[0] ?? "").matchAll(
      /<th\b[^>]*>([\s\S]*?)<\/th>/g,
    ),
  ].map((m) => text(m[1]));
  return table.replace(/<tr>([\s\S]*?)<\/tr>/g, (row, cells) => {
    let i = /<th\b/.test(cells) ? 1 : 0;
    return `<tr>${cells.replace(/<td\b/g, () => `<td data-label="${esc(heads[i++] ?? "")}"`)}</tr>`;
  });
}

/**
 * Every table in a box: one it can scroll in, so a wide table never widens the page, or, for a
 * table marked `stack`, one that lets its rows stand as boxes on a phone.
 */
const boxTables = (body) =>
  body.replace(/<table\b[\s\S]*?<\/table>/g, (table, offset) =>
    /<div class="(?:covscroll|tablewrap)[^"]*">$/.test(
      body.slice(0, offset).trimEnd(),
    )
      ? table
      : /^<table class="stack"/.test(table)
        ? `<div class="tablewrap stacks">${labelCells(table)}</div>`
        : `<div class="tablewrap">${table}</div>`,
  );

/**
 * A page. `lead`: HTML under the title (a page type's own figures). `figure`: HTML beside the
 * title on a wide screen and under it on a narrow one (a map, a fact card, a specification).
 * Both say only what the page's body says. `contents`: false leaves out the "On this page" list
 * (a page whose body needs the full width).
 */
function layout({
  urlPath,
  title,
  description,
  h1,
  body,
  crumbs,
  jsonld = [],
  scripts = [],
  lead = "",
  figure = "",
  contents = true,
}) {
  const url = SITE + urlPath;
  const breadcrumb = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [["/", "FactLot"], ...crumbs].map(([p, name], i) => ({
      "@type": "ListItem",
      position: i + 1,
      name,
      item: SITE + p,
    })),
  };
  const ld = [breadcrumb, ...jsonld]
    .map(
      (o) =>
        `<script type="application/ld+json">\n${JSON.stringify(o, null, 2)}\n</script>`,
    )
    .join("\n");
  const crumbHtml = [["/", "FactLot"], ...crumbs.slice(0, -1)]
    .map(([p, name]) => `<a href="${p}">${esc(name)}</a>`)
    .concat(esc(crumbs.at(-1)[1]))
    .join(" › ");
  const { body: withIds, list } = sections(body);
  const toc =
    contents && list.length >= 3
      ? `<nav class="toc" aria-label="On this page">
<p>On this page</p>
<ol>
${list.map(([id, label]) => `<li><a href="#${id}">${esc(label)}</a></li>`).join("\n")}
</ol>
</nav>
`
      : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light dark" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<link rel="canonical" href="${url}" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="icon" href="/icon-48.png" sizes="48x48" type="image/png" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="FactLot" />
<meta property="og:url" content="${url}" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:image" content="${SITE}/social-preview.png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="${esc(title)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${esc(title)}" />
<meta name="twitter:description" content="${esc(description)}" />
<meta name="twitter:image" content="${SITE}/social-preview.png" />
${headLinks()}
<link rel="stylesheet" href="/styles.css" />
${ld}
${[...new Set(["/try/telemetry.js", ...scripts])].map((src) => `<script src="${src}" defer></script>`).join("\n")}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${siteHeader({ current: urlPath })}
<main id="main">
<section aria-labelledby="page-title">
<div class="wrap doc${toc ? " has-toc" : ""}">
<header class="doc-head${figure ? " has-figure" : ""}">
<div class="doc-title">
<p class="small breadcrumbs">${crumbHtml}</p>
<h1 id="page-title">${esc(h1)}</h1>
${lead}
</div>
${figure ? `<div class="doc-figure">\n${figure}\n</div>` : ""}
</header>
<div class="doc-body">
${boxTables(withIds)}
</div>
${toc}</div>
</section>
</main>
${siteFooter({ stories: stories.length > 0 })}
</body>
</html>
`;
}

/** A specification plate: [label, html] rows, set like a title block on a drawing. */
const spec = (rows) => `<dl class="spec">
${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("\n")}
</dl>`;

const pages = []; // { urlPath, html, sources }
// The Worker strips trailing slashes and answers these paths itself on every host
// (deploy/cloudflare/src/router.ts), so a page there would never be served.
const WORKER_PATHS = [
  "/mcp",
  "/openapi.json",
  "/openapi-3.0.json",
  "/health",
  "/v1",
  "/billing",
  // The withdrawn website lookup: the Worker sends /try/ and /lookup/ to /coverage/.
  "/lookup",
  "/try",
];
const workerPath = (p) =>
  WORKER_PATHS.some((w) => p === w || p.startsWith(`${w}/`));
function addPage(page, sources) {
  const p = page.urlPath.replace(/\/+$/, "");
  if (workerPath(p))
    throw new Error(
      `${page.urlPath} is a path the Worker answers itself; pick another`,
    );
  pages.push({
    urlPath: page.urlPath,
    html: layout(page),
    sources,
    lastmod: page.lastmod,
  });
}

// --- values, steps and vector checks -------------------------------------------------------

function at(obj, dotted) {
  return dotted
    .split(".")
    .reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** A vector's expected number is rounded; accept anything within half a unit of its last digit. */
function matches(actual, expected) {
  if (typeof expected === "number") {
    if (typeof actual !== "number") return false;
    const decimals = (String(expected).split(".")[1] ?? "").length;
    return Math.abs(actual - expected) <= 0.5 * 10 ** -decimals + 1e-9;
  }
  if (expected === null) return actual == null;
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function run(toolName, input, expect, label) {
  const r = runTool(toolName, input);
  if (!r.ok)
    throw new Error(
      `${label}: ${toolName} failed: ${JSON.stringify(r).slice(0, 300)}`,
    );
  for (const [k, v] of Object.entries(expect ?? {})) {
    if (!matches(at(r.result, k), v))
      throw new Error(
        `${label}: ${k} = ${JSON.stringify(at(r.result, k))}, vector says ${JSON.stringify(v)}`,
      );
  }
  return r.result;
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const num = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

function fmt(value, unit) {
  if (typeof value === "number") {
    if (unit === "USD") return usd.format(value);
    if (unit === "%" || unit === "percent") return `${num.format(value)}%`;
    return unit ? `${num.format(value)} ${esc(unit)}` : num.format(value);
  }
  if (typeof value === "string") return esc(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  return `<code>${esc(JSON.stringify(value))}</code>`;
}

function valueTable(value) {
  const rows = Object.entries(value).filter(
    ([, v]) =>
      v === null ||
      typeof v !== "object" ||
      (Array.isArray(v) &&
        v.length <= 4 &&
        v.every((x) => typeof x !== "object")),
  );
  if (!rows.length) return "";
  return `<table>
<caption class="visually-hidden">Result values</caption>
<thead><tr><th scope="col">Result</th><th scope="col">Value</th></tr></thead>
<tbody>
${rows.map(([k, v]) => `<tr><th scope="row"><code>${esc(k)}</code></th><td>${v === null ? "none" : fmt(v)}</td></tr>`).join("\n")}
</tbody>
</table>`;
}

const MAX_STEPS = 40;
function stepsTable(steps) {
  const shown = steps.slice(0, MAX_STEPS);
  return `<table>
<caption class="visually-hidden">Audit trail</caption>
<thead><tr><th scope="col">Step</th><th scope="col">Value</th><th scope="col">Formula</th></tr></thead>
<tbody>
${shown.map((s) => `<tr><th scope="row">${esc(s.label)}</th><td>${fmt(s.value, s.unit)}</td><td>${s.formula ? `<code>${esc(s.formula)}</code>` : ""}</td></tr>`).join("\n")}
</tbody>
</table>${steps.length > MAX_STEPS ? `\n<p class="small">First ${MAX_STEPS} of ${steps.length} steps shown; the tool returns all of them.</p>` : ""}`;
}

let txRule; // the verified Texas rule's metadata, set when its page is built

// --- /mcp-server/ ---------------------------------------------------------------------------------

addPage(
  {
    urlPath: "/mcp-server/",
    title: "Commercial real estate MCP server | FactLot",
    description:
      "FactLot's hosted MCP server gives AI agents CRE calculators with audit trails, lease document verification, property IDs and cited public-record facts. No API key.",
    h1: "Commercial real estate MCP server",
    crumbs: [["/mcp-server/", "MCP server"]],
    figure: `${spec([
      ["Remote URL", "<code>https://api.factlot.com/mcp</code>"],
      ["Transport", "Streamable HTTP, stateless"],
      ["Registry name", "<code>com.factlot/factlot</code>"],
    ])}
<ul class="families" aria-label="Tool families">
${["calc_*", "doc_*", "id_*", "fact_*", "rules_*", "registry_*", "report_create", "search", "fetch", "schema_get"].map((f) => `<li><code>${f}</code></li>`).join("\n")}
</ul>`,
    body: fill(read("site/_content/mcp.html"), { VERSION, ...PLAN_VARS }),
    scripts: ["/try/freekey.js"],
  },
  ["site/_content/mcp.html", "site/try/freekey.js", "site/_data/plans.json"],
);

// --- /connect/ and /connect.json ---------------------------------------------------------------
// Both come from site/_data/connect.json (scripts/site/connect.mjs), so they cannot drift.

const connectRaw = readJson("site/_data/connect.json");
// The REST reference on /connect/ and in /connect.json (scripts/site/rest-reference.mjs).
const restEntries = restReference(readJson("site/_data/rest-reference.json"), {
  catalog: tools,
  reportSchema: reportRequestJsonSchema(),
  vectors: (tool) => vectorInputs(root, tool),
  paidTools: paidToolsOf(readJson("site/_data/plans.json").paid_only),
  validate: (tool, body) => {
    const schema =
      tool === "report_create"
        ? ReportRequest
        : toolSpecs.find((t) => t.name === tool)?.input;
    const r = schema?.safeParse(body);
    return !r ? "no schema" : r.success ? undefined : r.error.message;
  },
});
addPage(
  {
    urlPath: "/connect/",
    title:
      "Connect FactLot to Claude, ChatGPT, Gemini, Copilot and other AI clients | FactLot",
    description:
      "How to connect FactLot's hosted MCP server to Claude, ChatGPT, Gemini, Microsoft Copilot Studio, Amazon Bedrock, Cursor, VS Code, Windsurf, Zed and agent frameworks: the URL, command or config to paste, and whether a key is needed.",
    h1: "Connect FactLot to your AI client",
    crumbs: [["/connect/", "Connect"]],
    figure: connectFigure(connectRaw, VERSION),
    body: connectBody(connectRaw, VERSION) + restReferenceHtml(restEntries),
  },
  [
    "site/_content/mcp.html",
    "site/_data/connect.json",
    "scripts/site/connect.mjs",
    "site/_data/rest-reference.json",
    "scripts/site/rest-reference.mjs",
    "spec/schemas/tools.json",
  ],
);

// --- /pricing/ ------------------------------------------------------------------------------------
// The plan numbers are written in the fragment; site.test.ts checks them against
// deploy/cloudflare/src/plans.ts, so the page cannot drift from what the Worker enforces.

addPage(
  {
    urlPath: "/pricing/",
    title: "Pricing: hosted plans and registry lookups | FactLot",
    description:
      "FactLot's hosted API: Free, Pro ($49 a month or $490 a year) and Team ($599 a month). What each plan includes, request rates, registry lookups, reports, what counts as a lookup, and how to cancel.",
    h1: "Pricing",
    crumbs: [["/pricing/", "Pricing"]],
    body: fill(read("site/_content/pricing.html"), {
      REPO,
      ...PLAN_VARS,
      // The hosted Texas counties, in words, from hosted.json (the pack's manifest).
      TX_COUNTY_COUNT_CAP: (() => {
        const w = countWord(
          readJson("site/_data/hosted.json").counties.filter(
            (c) => c.state === "TX",
          ).length,
        );
        return w.charAt(0).toUpperCase() + w.slice(1);
      })(),
    }),
    scripts: ["/try/freekey.js"],
  },
  [
    "site/_content/pricing.html",
    "deploy/cloudflare/src/plans.ts",
    "site/_data/plans.json",
    "site/_data/hosted.json",
    "site/try/freekey.js",
  ],
);

// --- calculators ---------------------------------------------------------------------------

const manifest = readJson("site/_content/calculators/manifest.json");
const bySlug = new Map(manifest.map((m) => [m.slug, m]));

for (const m of manifest) {
  const tool = toolByName.get(m.tool);
  if (!tool)
    throw new Error(`calculators/${m.slug}: no tool ${m.tool} in tools.json`);
  const vectorRel = `spec/vectors/calc/${m.vector_file}`;
  const vector = readJson(vectorRel);
  const kase = vector.cases.find((c) => c.name === m.example_case);
  if (!kase)
    throw new Error(
      `calculators/${m.slug}: no case "${m.example_case}" in ${vectorRel}`,
    );
  const result = run(m.tool, kase.input, kase.expect, `calculators/${m.slug}`);
  const fragmentRel = `site/_content/calculators/${m.slug}.html`;
  const formulaId = `${tool.formula.id}@${tool.formula.version}`;
  const body = JSON.stringify(kase.input);
  const curlBody = body.length <= 1200 ? `-d '${body}'` : "-d @input.json";
  const workbook = m.workbook
    ? `<h2 id="excel">Check it in Excel</h2>
<p>The <a href="${REPO}/blob/main/examples/reconciliation/${encodeURIComponent(m.workbook)}">${esc(m.workbook)}</a> workbook recomputes this calculator with live Excel formulas beside FactLot's numbers and a difference column. Its inputs are synthetic; the <a href="${REPO}/blob/main/examples/reconciliation/README.md">reconciliation guide</a> explains each sheet.</p>`
    : "";
  if (
    m.workbook &&
    !fs.existsSync(path.join(root, "examples/reconciliation", m.workbook))
  )
    throw new Error(`calculators/${m.slug}: workbook ${m.workbook} not found`);
  const related = m.related
    .map((s) => {
      const r = bySlug.get(s);
      if (!r)
        throw new Error(`calculators/${m.slug}: related ${s} is not a page`);
      return `<li><a href="/calculators/${s}/">${esc(r.h1)}</a></li>`;
    })
    .join("\n");
  const warnings = result.warnings?.length
    ? `<h3>Warnings</h3>\n<ul>\n${result.warnings.map((w) => `<li>${esc(typeof w === "string" ? w : (w.message ?? JSON.stringify(w)))}</li>`).join("\n")}\n</ul>`
    : "";
  addPage(
    {
      urlPath: `/calculators/${m.slug}/`,
      title: `${m.title} | FactLot`,
      description: m.description,
      h1: m.h1,
      crumbs: [
        ["/calculators/", "Calculators"],
        [`/calculators/${m.slug}/`, m.title],
      ],
      jsonld: [
        {
          "@context": "https://schema.org",
          "@type": "SoftwareApplication",
          name: `${m.h1} — FactLot`,
          description: m.description,
          url: `${SITE}/calculators/${m.slug}/`,
          applicationCategory: "FinanceApplication",
          operatingSystem: "Web, MCP, REST API, Python",
          isAccessibleForFree: true,
          provider: { "@id": `${SITE}/#organization` },
        },
        ...(m.slug === "texas-unequal-appraisal"
          ? [
              {
                "@context": "https://schema.org",
                "@type": "FAQPage",
                mainEntity: [
                  {
                    "@type": "Question",
                    name: "Is there a free online Houston (HCAD) unequal appraisal calculator for commercial property?",
                    acceptedAnswer: {
                      "@type": "Answer",
                      text: "Yes. FactLot provides a free, deterministic Texas Tax Code §41.43(b)(3) and §42.26(a)(3) unequal-appraisal calculator in the browser, via REST API, and via MCP. Enter your subject parcel's HCAD appraised value and improvement SF along with 5 or more adjusted comparable parcels to compute the statutory median $/SF, target equalized value, and a printable 1-page audit trail.",
                    },
                  },
                  {
                    "@type": "Question",
                    name: "How do you calculate unequal appraisal value under Texas Tax Code §42.26(a)(3)?",
                    acceptedAnswer: {
                      "@type": "Answer",
                      text: "Normalize comparable commercial properties to appraised value per square foot ($/SF) from the appraisal district roll (such as HCAD), apply documented percentage or dollar adjustments for material differences, take the median adjusted $/SF across the comparable set, and multiply that median $/SF by your subject building's square footage to compute the equalized target value.",
                    },
                  },
                  {
                    "@type": "Question",
                    name: "What is the Harris County (HCAD) commercial property tax protest deadline?",
                    acceptedAnswer: {
                      "@type": "Answer",
                      text: "Under Texas Tax Code §41.44, the standard protest deadline is May 15 or 30 days after the appraisal district mails your notice of appraised value, whichever is later (adjusted to the next business day if it falls on a weekend or legal holiday). Always check 'Value is unequal as compared to other properties' when filing via HCAD iFile or Form 50-132.",
                    },
                  },
                  {
                    "@type": "Question",
                    name: "Should I use HCAD gross building area or BOMA rentable SF in an unequal appraisal grid?",
                    acceptedAnswer: {
                      "@type": "Answer",
                      text: "Use a consistent area basis across the subject and every comparable. HCAD real_acct.txt reports tax-roll gross improvement area (which can include structured parking garages on major Houston towers). Mixing gross building area on one parcel with BOMA office RSF on another distorts per-SF equity comparisons.",
                    },
                  },
                ],
              },
            ]
          : []),
      ],
      figure: spec([
        ["Tool", `<code>${esc(m.tool)}</code>`],
        ["Formula", `<code>${esc(formulaId)}</code>`],
        ["REST", `<code>https://api.factlot.com${esc(tool.path)}</code>`],
        ["MCP", "<code>https://api.factlot.com/mcp</code>"],
      ]),
      scripts: ["/try/calculators.js"],
      body: `<p class="lede">${esc(m.description)}</p>
<section class="fl-tool-box" data-fl-calc="${esc(m.slug)}" data-fl-endpoint="${esc(tool.path)}" data-fl-example="${esc(JSON.stringify(kase.input))}"></section>
${read(fragmentRel)}
<h2 id="example">Worked example</h2>
<p>Inputs from FactLot's shared test case "${esc(m.example_case)}", which the TypeScript and Python libraries must both reproduce:</p>
<pre><code>${esc(JSON.stringify(kase.input, null, 2))}</code></pre>
<h3>Result</h3>
${valueTable(result.value)}
<h3>Audit trail</h3>
<p>Every intermediate value, in order, with the formula that produced it. Formula <code>${esc(formulaId)}</code>.</p>
${stepsTable(result.steps)}
${warnings}
${workbook}
<h2 id="use">Use it from an agent or your code</h2>
<ul class="plain">
<li><strong>MCP:</strong> tool <code>${esc(m.tool)}</code> on <code>https://api.factlot.com/mcp</code> (<a href="/mcp-server/">connect a client</a>).</li>
<li><strong>Python:</strong> <code>factlot.run_tool("${esc(m.tool)}", input)</code> runs the same calculation offline (<a href="${REPO}/blob/main/python/README.md">Python SDK</a>).</li>
<li><strong>Input schema:</strong> every field is described in <a href="${REPO}/blob/main/spec/schemas/tools.json">tools.json</a>.</li>
</ul>
<pre><code>curl -s https://api.factlot.com${esc(tool.path)} \\
  -H 'content-type: application/json' \\
  ${esc(curlBody)}</code></pre>
<h2 id="related">Related calculators</h2>
<ul>
${related}
<li><a href="/calculators/">All calculators</a></li>
</ul>`,
    },
    [fragmentRel, "site/_content/calculators/manifest.json", vectorRel],
  );
}

addPage(
  {
    urlPath: "/calculators/",
    title: "Commercial real estate calculators with audit trails | FactLot",
    description: `${calcTools.length} deterministic commercial real estate calculators: net effective rent, debt sizing, CAM, yield maintenance, ASC 842, WALT, cap rate, waterfalls. Every step shown.`,
    h1: "Commercial real estate calculators",
    crumbs: [["/calculators/", "Calculators"]],
    body: `<p class="lede">FactLot has ${calcTools.length} calculators for lease economics, debt, valuation and returns. Each returns the value, every intermediate step with its formula, warnings, and a versioned formula ID, so an analyst or an AI agent can show exactly how a number was made. The TypeScript and Python libraries produce identical results, checked by shared test cases.</p>
<div class="cards catalogue">
${manifest
  .map((m) => {
    const t = toolByName.get(m.tool);
    return `<article class="card"><h2><a href="/calculators/${m.slug}/">${esc(m.h1)}</a></h2><p>${esc(m.description)}</p><p class="card-ids"><code>${esc(m.tool)}</code> <code>${esc(`${t.formula.id}@${t.formula.version}`)}</code></p></article>`;
  })
  .join("\n")}
</div>
<h2 id="all">Every calculator</h2>
<p>All of them run on the hosted <a href="/mcp-server/">MCP server</a> and REST API, and offline in the SDKs.</p>
<table>
<caption class="visually-hidden">All calculators</caption>
<thead><tr><th scope="col">Calculator</th><th scope="col">Tool</th><th scope="col">Formula</th></tr></thead>
<tbody>
${calcTools.map((t) => `<tr><th scope="row">${esc(t.title)}</th><td><code>${esc(t.name)}</code></td><td><code>${esc(`${t.formula?.id}@${t.formula?.version}`)}</code></td></tr>`).join("\n")}
</tbody>
</table>`,
  },
  ["site/_content/calculators/manifest.json", "spec/schemas/tools.json"],
);

// --- Texas protest deadline ----------------------------------------------------------------

{
  const RULE_TOOL = "rules_tx_property_tax_protest_deadline";
  const vectorRel = "spec/vectors/rules/tx_property_tax_protest_deadline.json";
  const vector = readJson(vectorRel);
  const now = new Date();
  // After May the next season is next year's.
  const first = now.getUTCFullYear() + (now.getUTCMonth() >= 5 ? 1 : 0);
  const years = [first, first + 1, first + 2];
  const rows = years.map((y) => {
    const kase = vector.cases.find(
      (c) => c.input.tax_year === y && Object.keys(c.input).length === 1,
    );
    return run(RULE_TOOL, { tax_year: y }, kase?.expect, `texas ${y}`);
  });
  if (
    !vector.cases.some(
      (c) =>
        years.includes(c.input.tax_year) && Object.keys(c.input).length === 1,
    )
  )
    throw new Error(
      "texas: no vector case covers the years on the page; add one",
    );
  const rule = rows[0].value.rule;
  txRule = rule;
  const long = (iso) =>
    new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    });
  // Older builds of the rule call the conservative date recommended_file_by.
  const fileBy = (v) => v.conservative_file_by ?? v.recommended_file_by;
  const table = `<table>
<caption class="visually-hidden">Texas protest deadlines by tax year</caption>
<thead><tr><th scope="col">Tax year</th><th scope="col">Statutory deadline</th><th scope="col">Conservative file-by date</th><th scope="col">Why</th></tr></thead>
<tbody>
${rows
  .map((r, i) => {
    const v = r.value;
    const why = v.skipped_non_business_days.length
      ? `May 15 falls on a ${v.skipped_non_business_days[0].reason}; skipped ${v.skipped_non_business_days.map((s) => `${s.date} (${esc(s.reason)})`).join(", ")}`
      : "May 15 is a business day";
    return `<tr><th scope="row">${years[i]}</th><td>${long(v.deadline)}</td><td>${long(fileBy(v))}</td><td>${why}</td></tr>`;
  })
  .join("\n")}
</tbody>
</table>`;
  const sources = `<ul>\n${rule.citations.map((c) => `<li><a href="${esc(c.url)}">${esc(c.law)}</a></li>`).join("\n")}\n</ul>`;
  const next = rows[0].value;
  const nextSummary = next.skipped_non_business_days.length
    ? `For tax year ${years[0]}, May 15 falls on a ${esc(next.skipped_non_business_days[0].reason)}, so under §1.06 the general deadline is ${long(next.deadline)}. The conservative file-by date is ${long(fileBy(next))}.`
    : `For tax year ${years[0]}, May 15 is a business day, so the general deadline is ${long(next.deadline)}.`;
  addPage(
    {
      urlPath: "/texas/property-tax-protest-deadline/",
      title: `Texas property tax protest deadline ${years[0]} | FactLot`,
      description: `The ${years[0]} Texas property tax protest deadline is ${long(next.deadline)} under Tax Code §41.44 and §1.06, unless a later notice moves it. Statute citations included.`,
      h1: `Texas property tax protest deadline (${years[0]})`,
      crumbs: [
        ["/texas/", "Texas"],
        [
          "/texas/property-tax-protest-deadline/",
          "Texas property tax protest deadline",
        ],
      ],
      scripts: ["/try/calculators.js"],
      body: `<section class="fl-tool-box" data-fl-calc="texas-protest-deadline" data-fl-endpoint="/v1/rules/tx_property_tax_protest_deadline" data-fl-example="${esc(JSON.stringify({ tax_year: years[0], notice_delivered_date: `${years[0]}-04-10` }))}"></section>
${fill(read("site/_content/texas-protest-deadline.html"), {
  TX_RULE_ID: esc(`${rule.id}@${rule.version}`),
  TX_TABLE: table,
  TX_NEXT_YEAR: String(years[0]),
  TX_NEXT_SUMMARY: nextSummary,
  TX_SOURCES: sources,
  TX_CHECKED: long(rule.verification.verified_at),
})}`,
    },
    [
      "site/_content/texas-protest-deadline.html",
      vectorRel,
      "packages/calc/src/rules.ts",
    ],
  );
}

// The county boundaries the maps are drawn from (scripts/site/coverage-geometry.mjs wrote the file).
const geoRel = "site/_content/coverage-geometry.json";
const geo = readJson(geoRel);

let houstonSummaryJson;
let houstonSubmarketsCsv;
let houstonFlagshipCsv;
// --- /houston/ & /texas/ hubs -----------------------------------------------------------------------

{
  const hubCounties = readJson("site/_data/texas-counties.json").counties;
  const hubExamples = readJson("site/_data/texas-examples.json").examples.map(
    (e) => e.county,
  );
  const hubTotal = hubCounties.reduce((a, c) => a + c.hosted_parcels, 0);
  const harrisCounty = hubCounties.find((c) => c.slug === "harris");
  const galvestonCounty = hubCounties.find((c) => c.slug === "galveston");
  const harrisCount = (harrisCounty?.hosted_parcels ?? 87717).toLocaleString(
    "en-US",
  );
  const galvestonCount = (
    galvestonCounty?.hosted_parcels ?? 10088
  ).toLocaleString("en-US");
  const houstonSubmarketsRel = "site/_data/houston-submarkets.json";
  const houstonSubmarkets = readJson(houstonSubmarketsRel);

  const COMPOSITE_TAX_RATE = 0.022;
  const medianOf = (arr) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  const taxBurdenFor = (s) => {
    const psfs = (s.flagshipParcels ?? []).map((p) => p.psf);
    const medPsf = medianOf(psfs);
    const minPsf = psfs.length ? Math.min(...psfs) : 0;
    const maxPsf = psfs.length ? Math.max(...psfs) : 0;
    const impliedTaxPsf = medPsf * COMPOSITE_TAX_RATE;
    const maxTaxPsf = maxPsf * COMPOSITE_TAX_RATE;
    const rent = s.benchmarks.medianRentPsfYr;
    return {
      medPsf,
      minPsf,
      maxPsf,
      impliedTaxPsf,
      maxTaxPsf,
      pctOfRent: rent > 0 ? (impliedTaxPsf / rent) * 100 : 0,
      maxPctOfRent: rent > 0 ? (maxTaxPsf / rent) * 100 : 0,
    };
  };

  const submarketBenchTable = `<h2 id="submarket-benchmarks">Greater Houston CRE submarket benchmarks (live asking rents, HCAD &amp; tax burden)</h2>
<p>Verified asking-rent medians across ${houstonSubmarkets.reduce((a, s) => a + (s.benchmarks?.observedSuites ?? 0), 0).toLocaleString("en-US")} observed commercial suites in FactLot &amp; Fact Lease's Greater Houston ledger, joined with 2026 Harris County (HCAD) flagship appraisals to show <strong>implied annual property tax as a % of asking rent</strong> (at an illustrative 2.20% Harris County composite commercial tax rate; MUD/TIRZ stacks can run 2.5%–3.4%). Read the full <a href="/houston/2026-hcad-commercial-valuations/"><strong>2026 Houston CRE Benchmark &amp; HCAD Valuation Report</strong></a>, grab a <a href="/houston/embed/">free brokerage embed</a>, or download <a href="/houston/submarkets.csv">submarkets CSV</a>, <a href="/houston/flagship-hcad-2026.csv">flagship HCAD CSV</a>, or <a href="/houston/summary.json">JSON</a>.</p>
<table>
  <thead>
    <tr>
      <th scope="col">Houston submarket</th>
      <th scope="col">Observed suites</th>
      <th scope="col">Median asking rent</th>
      <th scope="col">P25–P75 IQR</th>
      <th scope="col">Implied tax / rent @ 2.2%</th>
    </tr>
  </thead>
  <tbody>
${houstonSubmarkets
  .map((s) => {
    const b = s.benchmarks;
    const tb = taxBurdenFor(s);
    return `    <tr><th scope="row"><a href="/houston/${s.slug}/">${esc(s.shortName)}</a></th><td>${b.observedSuites.toLocaleString("en-US")} (n=${b.statedRentN} stated)</td><td><strong>$${b.medianRentPsfYr.toFixed(2)}/SF/yr</strong></td><td>$${b.p25RentPsfYr.toFixed(2)}–$${b.p75RentPsfYr.toFixed(2)}/SF</td><td><strong>${tb.pctOfRent.toFixed(1)}%</strong> ($${tb.impliedTaxPsf.toFixed(2)}/SF)</td></tr>`;
  })
  .join("\n")}
  </tbody>
</table>`;

  addPage(
    {
      urlPath: "/houston/",
      title: "Houston Commercial Real Estate (CRE) & HCAD Data | FactLot",
      description: `Greater Houston commercial real estate (CRE) intelligence on FactLot: ${harrisCount} Harris County (HCAD) commercial parcels, ${galvestonCount} Galveston parcels, 5-year tax rolls (2022–2026), 8 Houston submarket benchmarks, live HCAD lookup, and 26 deterministic CRE calculators (22 interactive in browser).`,
      h1: "Houston Commercial Real Estate (CRE): cited HCAD data, submarkets & calculators",
      crumbs: [
        ["/texas/", "Texas"],
        ["/houston/", "Houston CRE"],
      ],
      figure: texasMap(geo, hubCounties, "harris"),
      scripts: ["/try/hcad-lookup.js"],
      jsonld: [
        {
          "@context": "https://schema.org",
          "@type": "Dataset",
          name: "FactLot Greater Houston Commercial Real Estate (HCAD & Galveston) Registry",
          description: `Cited commercial real estate parcel registry for Greater Houston covering ${harrisCount} Harris County (HCAD) commercial parcels across 2022–2026 rolls and ${galvestonCount} Galveston County commercial parcels across 2023–2026 rolls, with submarket asking-rent benchmarks and canonical fl:parcel:* IDs.`,
          url: `${SITE}/houston/`,
          identifier: "https://doi.org/10.5281/zenodo.25018690",
          sameAs: [
            "https://doi.org/10.5281/zenodo.25018690",
            "https://zenodo.org/records/25018690",
          ],
          isAccessibleForFree: true,
          license: "https://www.apache.org/licenses/LICENSE-2.0",
          creator: { "@id": `${SITE}/#organization` },
          spatialCoverage: { "@type": "Place", name: "Greater Houston, Texas" },
          distribution: [
            {
              "@type": "DataDownload",
              encodingFormat: "application/json",
              contentUrl: `${SITE}/houston/summary.json`,
            },
            {
              "@type": "DataDownload",
              encodingFormat: "text/csv",
              contentUrl: `${SITE}/houston/submarkets.csv`,
            },
            {
              "@type": "DataDownload",
              encodingFormat: "text/csv",
              contentUrl: `${SITE}/houston/flagship-hcad-2026.csv`,
            },
          ],
        },
        {
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: [
            {
              "@type": "Question",
              name: "What Houston commercial real estate data does FactLot host?",
              acceptedAnswer: {
                "@type": "Answer",
                text: `FactLot hosts ${harrisCount} Harris County (HCAD) commercial parcels and ${galvestonCount} Galveston County commercial parcels with 2022–2026 annual roll values, improvement and land area, year built, legal entity ownership links and exact source citations — part of ${hubTotal.toLocaleString("en-US")} hosted Texas commercial parcels across 18 counties.`,
              },
            },
            {
              "@type": "Question",
              name: "When is the Houston (Harris County) commercial property tax protest deadline?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "Under Texas Tax Code §41.44(a)(1), the general protest deadline is May 15 or the 30th day after the appraisal district delivers the notice of appraised value, whichever is later (rolled forward for weekends and legal holidays under §1.06).",
              },
            },
            {
              "@type": "Question",
              name: "How do Houston CRE teams connect FactLot to AI assistants?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "Add the hosted MCP endpoint https://api.factlot.com/mcp in Claude, ChatGPT, Gemini or Cursor — no API key required for free lookups and all 26 calculators.",
              },
            },
            {
              "@type": "Question",
              name: "Where can I see live Greater Houston commercial asking rents?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "FactLot's companion asking-rent ledger, Fact Lease (https://factlease.com/houston), tracks dated public-web asking rents across 3,523 Greater Houston commercial suites by ZIP code and asset class (office, industrial, retail and flex).",
              },
            },
            {
              "@type": "Question",
              name: "How does FactLot calculate Texas §42.26(a)(3) unequal appraisal?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "The Texas unequal-appraisal calculator takes your subject parcel and selected comparable properties, normalizes per square foot when specified, applies documented percentage or dollar adjustments, and computes the statutory median adjusted value with a full step-by-step audit trail.",
              },
            },
          ],
        },
      ],
      body: `${fill(read("site/_content/houston.html"), {
        HARRIS_PARCELS: harrisCount,
        GALVESTON_PARCELS: galvestonCount,
        TX_TOTAL_PARCELS: hubTotal.toLocaleString("en-US"),
      }).replace(
        '<h2 id="snapshot">',
        `<section class="fl-tool-box" data-fl-hcad-lookup="1"></section>\n${submarketBenchTable}\n<h2 id="snapshot">`,
      )}`,
    },
    [
      "site/_content/houston.html",
      "site/_data/texas-counties.json",
      houstonSubmarketsRel,
      "scripts/site/texas-pages.mjs",
    ],
  );

  // Machine-readable Greater Houston CRE summary JSON + CSV for AI agents & Google Dataset Search.
  houstonSummaryJson = `${JSON.stringify(
    {
      name: "FactLot Greater Houston Commercial Real Estate Summary",
      url: `${SITE}/houston/`,
      report_url: `${SITE}/houston/2026-hcad-commercial-valuations/`,
      doi: "10.5281/zenodo.25018690",
      zenodo_url: "https://doi.org/10.5281/zenodo.25018690",
      csv_url: `${SITE}/houston/submarkets.csv`,
      flagship_hcad_csv_url: `${SITE}/houston/flagship-hcad-2026.csv`,
      embed_url: `${SITE}/houston/embed/`,
      generated_at: TODAY,
      harris_county_hcad: {
        hosted_parcels: harrisCounty?.hosted_parcels ?? 87717,
        neighborhood_code_parcels:
          harrisCounty?.neighborhood_code_parcels ?? 87713,
        roll_years: (harrisCounty?.rolls ?? []).map((r) => r.tax_year),
        data_as_of: harrisCounty?.data_as_of ?? "2026-11-01",
        page: `${SITE}/texas/harris/`,
      },
      galveston_county: {
        hosted_parcels: galvestonCounty?.hosted_parcels ?? 10088,
        roll_years: (galvestonCounty?.rolls ?? []).map((r) => r.tax_year),
        data_as_of: galvestonCounty?.data_as_of ?? "2026-11-01",
        page: `${SITE}/texas/galveston/`,
      },
      texas_total_hosted_parcels: hubTotal,
      companion_asking_rent_ledger: {
        name: "Fact Lease",
        url: "https://factlease.com/houston",
        mcp: "https://factlease.com/mcp",
      },
      mcp_endpoint: "https://api.factlot.com/mcp",
      mcp_packs: {
        houston: "https://api.factlot.com/mcp?pack=houston",
        core: "https://api.factlot.com/mcp?pack=core",
        all: "https://api.factlot.com/mcp",
      },
      submarkets: houstonSubmarkets.map((s) => {
        const tb = taxBurdenFor(s);
        return {
          slug: s.slug,
          name: s.name,
          url: `${SITE}/houston/${s.slug}/`,
          zip_codes: s.zipCodes,
          corridors: s.corridors,
          asking_rent_benchmarks: {
            observed_suites: s.benchmarks.observedSuites,
            stated_rent_n: s.benchmarks.statedRentN,
            median_rent_psf_yr: s.benchmarks.medianRentPsfYr,
            p25_rent_psf_yr: s.benchmarks.p25RentPsfYr,
            p75_rent_psf_yr: s.benchmarks.p75RentPsfYr,
            median_suite_sf: s.benchmarks.medianSuiteSf,
            by_use: s.benchmarks.byUse,
          },
          implied_tax_burden_at_2_20_pct: {
            composite_tax_rate: COMPOSITE_TAX_RATE,
            median_flagship_hcad_psf: Number(tb.medPsf.toFixed(2)),
            implied_annual_tax_psf: Number(tb.impliedTaxPsf.toFixed(2)),
            implied_tax_pct_of_median_rent: Number(tb.pctOfRent.toFixed(1)),
          },
          cited_hcad_flagship_parcels: s.flagshipParcels ?? [],
        };
      }),
    },
    null,
    2,
  )}\n`;

  const csvEsc = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  houstonSubmarketsCsv =
    [
      "slug,submarket,url,zip_codes,observed_suites,stated_rent_n,median_rent_psf_yr,p25_rent_psf_yr,p75_rent_psf_yr,median_suite_sf,median_flagship_hcad_psf,implied_tax_psf_at_2_20_pct,implied_tax_pct_of_rent,corridors",
      ...houstonSubmarkets.map((s) => {
        const tb = taxBurdenFor(s);
        return [
          s.slug,
          s.name,
          `${SITE}/houston/${s.slug}/`,
          s.zipCodes.join(" "),
          s.benchmarks.observedSuites,
          s.benchmarks.statedRentN,
          s.benchmarks.medianRentPsfYr.toFixed(2),
          s.benchmarks.p25RentPsfYr.toFixed(2),
          s.benchmarks.p75RentPsfYr.toFixed(2),
          s.benchmarks.medianSuiteSf,
          tb.medPsf.toFixed(2),
          tb.impliedTaxPsf.toFixed(2),
          tb.pctOfRent.toFixed(1),
          s.corridors,
        ]
          .map(csvEsc)
          .join(",");
      }),
    ].join("\n") + "\n";

  const propertySlug = (label) =>
    label
      .split(",")[0]
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");

  const allFlagships = houstonSubmarkets.flatMap((s) =>
    (s.flagshipParcels ?? []).map((p) => ({
      ...p,
      slug: propertySlug(p.label),
      street: p.label.split(",")[0].trim(),
      zip: (p.label.match(/\b(77\d{3})\b/) ?? [])[1] ?? s.zipCodes[0],
      submarketSlug: s.slug,
      submarketName: s.shortName,
      submarketFullName: s.name,
      submarketIndexableZips: s.indexableZips ?? [],
      medianRentPsfYr: s.benchmarks.medianRentPsfYr,
      p25RentPsfYr: s.benchmarks.p25RentPsfYr,
      p75RentPsfYr: s.benchmarks.p75RentPsfYr,
      observedSuites: s.benchmarks.observedSuites,
      statedRentN: s.benchmarks.statedRentN,
    })),
  );
  const flagshipsByPsf = [...allFlagships].sort((a, b) => b.psf - a.psf);
  const totalFlagshipVal = allFlagships.reduce(
    (sum, p) => sum + p.appraisedValue,
    0,
  );
  const totalFlagshipSf = allFlagships.reduce((sum, p) => sum + p.areaSf, 0);
  const totalObservedSuites = houstonSubmarkets.reduce(
    (sum, s) => sum + s.benchmarks.observedSuites,
    0,
  );
  const totalStatedRents = houstonSubmarkets.reduce(
    (sum, s) => sum + s.benchmarks.statedRentN,
    0,
  );

  houstonFlagshipCsv =
    [
      "submarket_slug,submarket,address,urn,hcad_account,appraised_value_usd,improvement_area_sf,assessed_psf,hcad_neighborhood,submarket_median_rent_psf_yr,implied_tax_psf_at_2_20_pct,implied_tax_pct_of_submarket_rent",
      ...flagshipsByPsf.map((p) => {
        const taxPsf = p.psf * COMPOSITE_TAX_RATE;
        const taxPct =
          p.medianRentPsfYr > 0 ? (taxPsf / p.medianRentPsfYr) * 100 : 0;
        return [
          p.submarketSlug,
          p.submarketName,
          p.label,
          p.urn,
          p.account,
          p.appraisedValue,
          p.areaSf,
          p.psf.toFixed(2),
          p.neighborhood,
          p.medianRentPsfYr.toFixed(2),
          taxPsf.toFixed(2),
          taxPct.toFixed(1),
        ]
          .map(csvEsc)
          .join(",");
      }),
    ].join("\n") + "\n";

  // Flagship citable Houston CRE Research Report (/houston/2026-hcad-commercial-valuations/).
  addPage(
    {
      urlPath: "/houston/2026-hcad-commercial-valuations/",
      title: "2026 Houston CRE Benchmarks & HCAD Valuations | FactLot",
      description: `Open 2026 Houston commercial real estate benchmark report: asking-rent medians across ${totalObservedSuites.toLocaleString("en-US")} suites in 8 submarkets and ${allFlagships.length} cited Harris County (HCAD) flagship commercial appraisals ($${(totalFlagshipVal / 1e9).toFixed(2)}B across ${(totalFlagshipSf / 1e6).toFixed(1)}M SF) with free CSV download.`,
      h1: "2026 Houston Commercial Real Estate Benchmark Report: Submarket Asking Rents & Cited HCAD Appraisals",
      crumbs: [
        ["/texas/", "Texas"],
        ["/houston/", "Houston CRE"],
        ["/houston/2026-hcad-commercial-valuations/", "2026 HCAD Benchmark Report"],
      ],
      figure: texasMap(geo, hubCounties, "harris"),
      scripts: ["/try/hcad-lookup.js"],
      jsonld: [
        {
          "@context": "https://schema.org",
          "@type": "Report",
          headline:
            "2026 Houston Commercial Real Estate Benchmark Report: Submarket Asking Rents & Cited HCAD Appraisals",
          description: `Primary-source 2026 Houston CRE benchmark study pairing ${totalObservedSuites.toLocaleString("en-US")} observed commercial suites (n=${totalStatedRents} stated rents) with ${allFlagships.length} cited Harris Central Appraisal District (HCAD) commercial assets totaling $${(totalFlagshipVal / 1e9).toFixed(2)}B across ${(totalFlagshipSf / 1e6).toFixed(1)}M SF.`,
          url: `${SITE}/houston/2026-hcad-commercial-valuations/`,
          identifier: "https://doi.org/10.5281/zenodo.25018690",
          sameAs: [
            "https://doi.org/10.5281/zenodo.25018690",
            "https://zenodo.org/records/25018690",
          ],
          datePublished: "2026-12-08",
          dateModified: TODAY,
          author: { "@id": `${SITE}/#organization` },
          publisher: { "@id": `${SITE}/#organization` },
          spatialCoverage: { "@type": "Place", name: "Greater Houston, Texas" },
          isAccessibleForFree: true,
        },
        {
          "@context": "https://schema.org",
          "@type": "Dataset",
          name: "2026 Houston Commercial Real Estate Flagship HCAD Valuations & Submarket Rents Dataset",
          description: `Downloadable CSV and JSON tables of all 8 Greater Houston commercial submarkets and ${allFlagships.length} verified 2026 Harris County (HCAD) flagship commercial parcels with canonical fl:parcel:us-48201:* identifiers.`,
          url: `${SITE}/houston/2026-hcad-commercial-valuations/`,
          identifier: "https://doi.org/10.5281/zenodo.25018690",
          sameAs: [
            "https://doi.org/10.5281/zenodo.25018690",
            "https://zenodo.org/records/25018690",
          ],
          isAccessibleForFree: true,
          license: "https://www.apache.org/licenses/LICENSE-2.0",
          creator: { "@id": `${SITE}/#organization` },
          spatialCoverage: { "@type": "Place", name: "Harris County, Houston, Texas" },
          distribution: [
            {
              "@type": "DataDownload",
              encodingFormat: "text/csv",
              contentUrl: `${SITE}/houston/flagship-hcad-2026.csv`,
            },
            {
              "@type": "DataDownload",
              encodingFormat: "text/csv",
              contentUrl: `${SITE}/houston/submarkets.csv`,
            },
            {
              "@type": "DataDownload",
              encodingFormat: "application/json",
              contentUrl: `${SITE}/houston/summary.json`,
            },
          ],
        },
        {
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: [
            {
              "@type": "Question",
              name: "Which Houston CRE submarket has the highest median commercial asking rent in 2026?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "Across FactLot and Fact Lease's observed Greater Houston ledger, Texas Medical Center leads at $24.90/SF/yr (n=16 stated suites), followed by Katy / West Houston ($24.00/SF/yr, n=101), Galleria / Uptown ($23.32/SF/yr, n=141), and Downtown Houston CBD ($21.52/SF/yr, n=66).",
              },
            },
            {
              "@type": "Question",
              name: "How wide is the 2026 HCAD commercial appraisal spread per square foot in Houston?",
              acceptedAnswer: {
                "@type": "Answer",
                text: `Across ${allFlagships.length} verified 2026 Harris County (HCAD) flagship commercial assets spanning all 8 submarkets, assessed values range from $${flagshipsByPsf.at(-1).psf.toFixed(2)}/SF (${flagshipsByPsf.at(-1).label}) to $${flagshipsByPsf[0].psf.toFixed(2)}/SF (${flagshipsByPsf[0].label}).`,
              },
            },
            {
              "@type": "Question",
              name: "What percentage of Houston commercial asking rent goes to property taxes in 2026?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "Joining FactLot's cited 2026 Harris County (HCAD) commercial appraisals with Fact Lease's office-weighted pooled asking rents at an illustrative 2.20% composite commercial tax rate shows implied annual property taxes ranging from 3.2% of pooled asking rent in North Houston / IAH ($0.54/SF) and 5.5% in Westchase ($0.98/SF) up to 16.5% median in Downtown Houston CBD ($3.55/SF). On trophy towers such as 609 Main St ($8.49/SF implied tax), that equals 39.4% of the pooled CBD median ($21.52/SF) or roughly 15%–19% of typical Class-A trophy gross rents ($45–$55/SF).",
              },
            },
            {
              "@type": "Question",
              name: "Can I download the 2026 Houston HCAD and asking-rent tables as CSV or query them via MCP?",
              acceptedAnswer: {
                "@type": "Answer",
                text: "Yes. Both CSV tables (/houston/flagship-hcad-2026.csv and /houston/submarkets.csv) and JSON summary (/houston/summary.json) are free under Apache 2.0, and AI agents can query live Harris County HCAD parcels directly via https://api.factlot.com/mcp?pack=houston.",
              },
            },
          ],
        },
      ],
      body: `<p class="lede">An open, primary-source Greater Houston commercial real estate benchmark combining dated public-web asking rents (${totalObservedSuites.toLocaleString("en-US")} suites across 8 submarkets; n=${totalStatedRents.toLocaleString("en-US")} stated quotes) with ${allFlagships.length} verified 2026 Harris Central Appraisal District (HCAD) flagship commercial parcels totaling $${(totalFlagshipVal / 1e9).toFixed(2)}B across ${(totalFlagshipSf / 1e6).toFixed(1)}M SF.</p>
<div class="fl-kpis">
  <div class="fl-kpi"><span class="fl-kpi-label">Houston Submarkets</span><strong class="fl-kpi-val">8 Covered</strong></div>
  <div class="fl-kpi"><span class="fl-kpi-label">Observed Suites</span><strong class="fl-kpi-val">${totalObservedSuites.toLocaleString("en-US")} (n=${totalStatedRents.toLocaleString("en-US")})</strong></div>
  <div class="fl-kpi"><span class="fl-kpi-label">Cited HCAD Flagships</span><strong class="fl-kpi-val">${allFlagships.length} Assets ($${(totalFlagshipVal / 1e9).toFixed(2)}B)</strong></div>
  <div class="fl-kpi"><span class="fl-kpi-label">HCAD Basis Spread</span><strong class="fl-kpi-val">$${flagshipsByPsf.at(-1).psf.toFixed(2)}–$${flagshipsByPsf[0].psf.toFixed(2)}/SF</strong></div>
</div>
<p class="actions">
  <a class="button primary" href="/houston/flagship-hcad-2026.csv">Download Flagship HCAD CSV</a>
  <a class="button" href="/houston/submarkets.csv">Download Submarkets CSV</a>
  <a class="button" href="/houston/summary.json">JSON Dataset</a>
  <a class="button" href="/calculators/texas-unequal-appraisal/">Run §42.26 Tax Calculator</a>
</p>

<h2 id="key-findings">Key 2026 Houston CRE Findings</h2>
<ul>
  <li><strong>Submarket asking-rent spread (office-weighted pooled ledger):</strong> Across ${totalObservedSuites.toLocaleString("en-US")} non-overlapping suites in 8 submarkets (mostly office &amp; flex; NNN and FSG quotes pooled), Texas Medical Center leads at <strong>$24.90/SF/yr</strong> (n=16), followed by Katy / West Houston (<strong>$24.00/SF/yr</strong>, n=59), Galleria / Uptown (<strong>$23.32/SF/yr</strong>, n=141), Downtown CBD (<strong>$21.52/SF/yr</strong>, n=66), Energy Corridor (<strong>$19.50/SF/yr</strong>, n=111), Westchase (<strong>$18.01/SF/yr</strong>, n=363), North Houston / IAH (<strong>$16.61/SF/yr</strong>, n=204, office-weighted), and Port / Ship Channel (<strong>$12.50/SF/yr</strong>, n=25, office/flex-weighted; pure bulk industrial NNN rents quote separately).</li>
  <li><strong>16.5× HCAD commercial assessment dispersion:</strong> Verified 2026 Harris County appraised values per HCAD gross building SF span <strong>$${flagshipsByPsf.at(-1).psf.toFixed(2)}/SF</strong> (${esc(flagshipsByPsf.at(-1).label)}, North Houston / IAH) and <strong>$26.14/SF</strong> (580 Westlake Park Blvd, Energy Corridor) up to <strong>$280.62/SF</strong> (6624 Fannin St, TMC) and <strong>$${flagshipsByPsf[0].psf.toFixed(2)}/SF</strong> (${esc(flagshipsByPsf[0].label)}, Downtown CBD). <em>Note:</em> HCAD improvement area is gross building area and on some high-rises (e.g. 2800 Post Oak Blvd / Williams Tower, 3.10M gross SF vs. ~1.48M office RSF) includes structured parking garages.</li>
  <li><strong>5.2× submarket spread in Implied Property Tax Burden (vs. Pooled Asking Rent @ 2.20%):</strong> Applying an illustrative <strong>2.20% Harris County composite commercial tax rate</strong> to cited 2026 HCAD flagship medians vs. each submarket's pooled asking rent yields <strong>3.2% in North Houston / IAH ($0.54/SF)</strong> and <strong>5.5% in Westchase ($0.98/SF)</strong> versus <strong>16.5% median in Downtown CBD ($3.55/SF)</strong>. On trophy 609 Main St ($8.49/SF implied tax), that equals <strong>39.4% of the pooled CBD median ($21.52/SF)</strong> — or roughly <strong>15%–19%</strong> against typical Class-A trophy gross asking rents ($45–$55/SF). (MUD/TIRZ tax stacks of 2.5%–3.4% raise effective tax burdens further.)</li>
  <li><strong>Sharp intra-submarket §42.26 tax equity gaps:</strong> Within the same or adjacent HCAD commercial neighborhood codes, 2026 appraisals diverge dramatically — Downtown CBD (<code>5900.00</code>/<code>5900.01</code>: <strong>$119.02 to $385.85/SF</strong>), Energy Corridor (<code>9650.20</code>: <strong>$26.14 to $68.20/SF</strong>), and Westchase (<code>9250.00</code> vs <code>5910.12</code>: <strong>$40.32 to $86.28/SF</strong>) — illustrating why Texas Tax Code §41.43(b)(3) and §42.26(a)(3) median-comp equity audits matter ahead of the statutory <a href="/texas/property-tax-protest-deadline/">May 15 (§41.44) protest deadline</a>.</li>
</ul>

<h2 id="submarket-summary">1. Greater Houston Submarket Asking Rents, HCAD Spread &amp; Implied Tax Burden</h2>
<p>Implied annual property tax per SF and tax burden (% of submarket median asking rent) are modeled at an illustrative 2.20% Harris County composite commercial tax rate applied to each submarket's cited flagship HCAD median $/SF (actual tax bills vary by ISD, City, MUD, and TIRZ jurisdictions).</p>
<table>
  <thead>
    <tr>
      <th scope="col">Submarket</th>
      <th scope="col">Observed suites</th>
      <th scope="col">Median asking rent</th>
      <th scope="col">Cited HCAD $/SF range</th>
      <th scope="col">Implied tax / SF @ 2.2%</th>
      <th scope="col">Tax % of asking rent</th>
    </tr>
  </thead>
  <tbody>
${houstonSubmarkets
  .map((s) => {
    const b = s.benchmarks;
    const tb = taxBurdenFor(s);
    const rangeStr =
      (s.flagshipParcels ?? []).length > 1
        ? `$${tb.minPsf.toFixed(2)}–$${tb.maxPsf.toFixed(2)}/SF`
        : `$${tb.minPsf.toFixed(2)}/SF`;
    return `    <tr><th scope="row"><a href="/houston/${s.slug}/">${esc(s.shortName)}</a></th><td>${b.observedSuites.toLocaleString("en-US")} (n=${b.statedRentN})</td><td><strong>$${b.medianRentPsfYr.toFixed(2)}/SF/yr</strong></td><td>${rangeStr}</td><td>$${tb.impliedTaxPsf.toFixed(2)}/SF/yr</td><td><strong>${tb.pctOfRent.toFixed(1)}%</strong></td></tr>`;
  })
  .join("\n")}
  </tbody>
</table>

<h2 id="flagship-table">2. All ${allFlagships.length} Cited 2026 Harris County (HCAD) Flagship Commercial Properties</h2>
<p>Every figure below is cited directly from the Harris Central Appraisal District (HCAD) certified 2026 roll (<code>real_acct.txt</code>, as of 2026-11-01). Click <em>Run §42.26 math</em> on any asset to open the interactive Texas unequal-appraisal calculator pre-populated with its HCAD value and SF.</p>
<table>
  <thead>
    <tr>
      <th scope="col">Property &amp; HCAD Account</th>
      <th scope="col">Submarket</th>
      <th scope="col">2026 HCAD Appraised</th>
      <th scope="col">HCAD Gross Area SF</th>
      <th scope="col">Assessed $/Gross SF</th>
      <th scope="col">Implied tax vs. pooled rent</th>
      <th scope="col">HCAD Nbhd</th>
      <th scope="col">Tax Equity Check</th>
    </tr>
  </thead>
  <tbody>
${flagshipsByPsf
  .map((p) => {
    const taxPsf = p.psf * COMPOSITE_TAX_RATE;
    const taxPct =
      p.medianRentPsfYr > 0 ? (taxPsf / p.medianRentPsfYr) * 100 : 0;
    const noteHtml = p.sfNote
      ? `<br /><span class="small">${esc(p.sfNote)}</span>`
      : "";
    return `    <tr><th scope="row"><a href="/houston/properties/${p.slug}/">${esc(p.label)}</a><br /><span class="small"><code>${esc(p.account)}</code></span>${noteHtml}</th><td><a href="/houston/${p.submarketSlug}/">${esc(p.submarketName)}</a></td><td>$${p.appraisedValue.toLocaleString("en-US")}</td><td>${p.areaSf.toLocaleString("en-US")} SF</td><td><strong>$${p.psf.toFixed(2)}/SF</strong></td><td>${taxPct.toFixed(1)}% ($${taxPsf.toFixed(2)}/SF)</td><td><code>${esc(p.neighborhood)}</code></td><td><a href="/calculators/texas-unequal-appraisal/?val=${p.appraisedValue}&amp;sf=${p.areaSf}&amp;label=${encodeURIComponent(p.label)}">Run §42.26 math →</a></td></tr>`;
  })
  .join("\n")}
  </tbody>
</table>

<section class="fl-tool-box" data-fl-hcad-lookup="1"></section>

<h2 id="methodology">3. Data Provenance, Open Citation &amp; AI Access</h2>
<ul>
  <li><strong>HCAD appraisal rolls:</strong> Harris Central Appraisal District (HCAD) 2022–2026 public rolls (${harrisCount} commercial parcels hosted on FactLot; canonical URN scheme <code>fl:parcel:us-48201:&lt;account&gt;</code>). Software and public-record data, not legal or tax advice.</li>
  <li><strong>Asking-rent benchmarks:</strong> Aggregated from dated public-web broker listings tracked by FactLot's companion ledger <a href="https://factlease.com/houston" rel="noopener">Fact Lease</a>.</li>
  <li><strong>Direct AI / MCP access:</strong> Connect Claude, ChatGPT, Gemini, or Cursor to <code>https://api.factlot.com/mcp?pack=houston</code> (13 Houston &amp; HCAD tools, zero API key required) or fetch <code>https://factlot.com/houston/summary.json</code>.</li>
  <li><strong>Permanent Zenodo DOI:</strong> <a href="https://doi.org/10.5281/zenodo.25018690" rel="noopener"><code>10.5281/zenodo.25018690</code></a> (<a href="https://zenodo.org/records/25018690" rel="noopener">Zenodo open-data archive</a>, CC BY 4.0).</li>
  <li><strong>How to cite this report:</strong> <code>Stovall, R. (2026). "2026 Greater Houston Commercial Real Estate Benchmarks &amp; Harris County (HCAD) Flagship Valuations" (Version 2026.12.09) [Dataset]. FactLot. https://doi.org/10.5281/zenodo.25018690</code></li>
</ul>`,
    },
    [houstonSubmarketsRel, "site/_data/texas-counties.json"],
  );

  // Free embeddable Houston CRE widget & attribution badge for Houston brokerages & newsletters (/houston/embed/).
  const embedSnippet = `<aside class="factlot-houston-card" aria-label="FactLot Houston CRE Tools">
  <h3>Free Houston CRE Tools &amp; HCAD Benchmarks</h3>
  <p>Cited 2022–2026 Harris County (HCAD) commercial rolls, 8 submarket benchmarks, and deterministic underwriting calculators.</p>
  <p>
    <a href="https://factlot.com/houston/" target="_blank" rel="noopener">Houston CRE Hub</a> &middot;
    <a href="https://factlot.com/houston/2026-hcad-commercial-valuations/" target="_blank" rel="noopener">2026 HCAD Report</a> &middot;
    <a href="https://factlot.com/calculators/texas-unequal-appraisal/" target="_blank" rel="noopener">§42.26 Tax Calculator</a> &middot;
    <a href="https://factlot.com/calculators/net-effective-rent/" target="_blank" rel="noopener">NER Calculator</a>
  </p>
  <p><small>Open CRE data by <a href="https://factlot.com/houston/" target="_blank" rel="noopener">FactLot</a></small></p>
</aside>`;

  addPage(
    {
      urlPath: "/houston/embed/",
      title: "Embed Free Houston CRE Tools & HCAD Data | FactLot",
      description:
        "Free, zero-script HTML embed snippets for Houston commercial real estate brokerages, property-tax consultants, and CRE newsletters linking to live HCAD lookups and calculators.",
      h1: "Embed free Houston CRE calculators & HCAD benchmarks",
      crumbs: [
        ["/texas/", "Texas"],
        ["/houston/", "Houston CRE"],
        ["/houston/embed/", "Embed"],
      ],
      body: `<p class="lede">Houston commercial brokerages, property-tax consultants, and CRE market newsletters can embed FactLot's free zero-script Houston CRE resource card or link directly to any interactive calculator with pre-filled deal parameters — no API key, no cookies, and no external JavaScript required.</p>
<h2 id="preview">Live preview</h2>
<div class="fl-tool-box">
  <p><strong>Free Houston CRE Tools &amp; HCAD Benchmarks</strong></p>
  <p class="small">Cited 2022–2026 Harris County (HCAD) commercial rolls, 8 submarket benchmarks, and deterministic underwriting calculators.</p>
  <p class="small"><a href="/houston/">Houston CRE Hub</a> &middot; <a href="/houston/2026-hcad-commercial-valuations/">2026 HCAD Report</a> &middot; <a href="/calculators/texas-unequal-appraisal/">§42.26 Tax Calculator</a> &middot; <a href="/calculators/net-effective-rent/">NER Calculator</a></p>
</div>
<h2 id="code">Copy-paste HTML snippet</h2>
<pre><code>${esc(embedSnippet)}</code></pre>
<h2 id="deep-links">Pre-filled Houston calculator links</h2>
<p>Link clients directly into any interactive calculator with deal parameters in the URL query string:</p>
<ul>
  <li><strong>Downtown Houston §42.26 Tax Check (609 Main St):</strong> <code>https://factlot.com/calculators/texas-unequal-appraisal/?val=510444156&amp;sf=1322904&amp;label=609+Main+St</code></li>
  <li><strong>2026 Houston CRE Benchmark Report:</strong> <code>https://factlot.com/houston/2026-hcad-commercial-valuations/</code></li>
  <li><strong>Open Houston Submarkets CSV:</strong> <code>https://factlot.com/houston/submarkets.csv</code></li>
  <li><strong>Open 2026 HCAD Flagships CSV:</strong> <code>https://factlot.com/houston/flagship-hcad-2026.csv</code></li>
</ul>`,
    },
    [houstonSubmarketsRel],
  );

  // 8 Greater Houston CRE submarket cluster pages (/houston/<slug>/).
  for (const s of houstonSubmarkets) {
    const b = s.benchmarks;
    const indexableSet = new Set(s.indexableZips ?? []);
    const zipLinks = s.zipCodes
      .map((z) =>
        indexableSet.has(z)
          ? `<a href="https://factlease.com/houston/zip/${z}" rel="noopener">${z}</a>`
          : `<code>${z}</code>`,
      )
      .join(" &middot; ");
    const calcLinks = s.relatedCalculators
      .map(([href, label]) => `<li><a href="${href}">${esc(label)}</a></li>`)
      .join("\n");
    const siblingLinks = houstonSubmarkets
      .filter((o) => o.slug !== s.slug)
      .map(
        (o) =>
          `<li><a href="/houston/${o.slug}/">${esc(o.shortName)} CRE ($${o.benchmarks.medianRentPsfYr.toFixed(2)}/SF)</a></li>`,
      )
      .join("\n");
    const useSummary = Object.entries(b.byUse)
      .sort((a, c) => c[1] - a[1])
      .map(([k, v]) => `${k}: ${v}`)
      .join(" · ");
    const flagshipHtml =
      s.flagshipParcels && s.flagshipParcels.length > 0
        ? `<h2 id="hcad-benchmarks">Cited 2026 HCAD flagship commercial properties in ${esc(s.shortName)}</h2>
<p>Verified Harris Central Appraisal District (HCAD) commercial parcel roll figures (as of 2026-11-01, <code>real_acct.txt</code>). Click any property to launch the interactive Texas §42.26 unequal-appraisal calculator pre-loaded with its HCAD value and SF.</p>
<table>
  <thead>
    <tr>
      <th scope="col">Property &amp; HCAD account</th>
      <th scope="col">2026 HCAD appraised</th>
      <th scope="col">Improvement SF</th>
      <th scope="col">Assessed $/SF</th>
      <th scope="col">HCAD nbhd</th>
      <th scope="col">Tax equity check</th>
    </tr>
  </thead>
  <tbody>
${s.flagshipParcels
  .map(
    (p) =>
      `    <tr><th scope="row"><a href="/houston/properties/${propertySlug(p.label)}/">${esc(p.label)}</a><br /><span class="small"><code>${esc(p.account)}</code></span></th><td>$${p.appraisedValue.toLocaleString("en-US")}</td><td>${p.areaSf.toLocaleString("en-US")} SF</td><td><strong>$${p.psf.toFixed(2)}/SF</strong></td><td><code>${esc(p.neighborhood)}</code></td><td><a href="/calculators/texas-unequal-appraisal/?val=${p.appraisedValue}&amp;sf=${p.areaSf}&amp;label=${encodeURIComponent(p.label)}">Run §42.26 math →</a></td></tr>`,
  )
  .join("\n")}
  </tbody>
</table>`
        : "";
    addPage(
      {
        urlPath: `/houston/${s.slug}/`,
        title: s.title,
        description: s.description,
        h1: `${s.name} commercial real estate: HCAD rolls & asking-rent benchmarks`,
        crumbs: [
          ["/texas/", "Texas"],
          ["/houston/", "Houston CRE"],
          [`/houston/${s.slug}/`, s.shortName],
        ],
        figure: texasMap(geo, hubCounties, "harris"),
        scripts: ["/try/hcad-lookup.js"],
        jsonld: [
          {
            "@context": "https://schema.org",
            "@type": "Dataset",
            name: `${s.name} Commercial Real Estate Benchmarks & HCAD Roll Dataset`,
            description: s.description,
            url: `${SITE}/houston/${s.slug}/`,
            isAccessibleForFree: true,
            license: "https://www.apache.org/licenses/LICENSE-2.0",
            creator: { "@id": `${SITE}/#organization` },
            spatialCoverage: {
              "@type": "Place",
              name: `${s.name}, Houston, Texas`,
            },
            distribution: [
              {
                "@type": "DataDownload",
                encodingFormat: "application/json",
                contentUrl: `${SITE}/houston/summary.json`,
              },
              {
                "@type": "DataDownload",
                encodingFormat: "text/csv",
                contentUrl: `${SITE}/houston/submarkets.csv`,
              },
            ],
          },
        ],
        body: `<p class="lede">${esc(s.description)}</p>
<div class="fl-kpis">
  <div class="fl-kpi"><span class="fl-kpi-label">Median Asking Rent</span><strong class="fl-kpi-val">$${b.medianRentPsfYr.toFixed(2)}/SF/yr</strong></div>
  <div class="fl-kpi"><span class="fl-kpi-label">P25–P75 Asking Range</span><strong class="fl-kpi-val">$${b.p25RentPsfYr.toFixed(2)}–$${b.p75RentPsfYr.toFixed(2)}</strong></div>
  <div class="fl-kpi"><span class="fl-kpi-label">Observed Suites</span><strong class="fl-kpi-val">${b.observedSuites.toLocaleString("en-US")} (n=${b.statedRentN} stated)</strong></div>
  <div class="fl-kpi"><span class="fl-kpi-label">Median Suite Size</span><strong class="fl-kpi-val">${b.medianSuiteSf.toLocaleString("en-US")} SF</strong></div>
</div>
<p class="actions">
  <a class="button primary" href="/calculators/texas-unequal-appraisal/">Run §42.26 tax calculator</a>
  <a class="button" href="/texas/harris/">Harris County (HCAD) roll</a>
  <a class="button" href="/houston/submarkets.csv">Download CSV</a>
  <a class="button" href="/connect/">Connect via MCP</a>
</p>
${flagshipHtml}
<section class="fl-tool-box" data-fl-hcad-lookup="1"></section>
<h2 id="profile">Submarket profile &amp; corridors</h2>
<table>
  <tbody>
    <tr><th scope="row">Submarket</th><td>${esc(s.name)}</td></tr>
    <tr><th scope="row">Key corridors</th><td>${esc(s.corridors)}</td></tr>
    <tr><th scope="row">Core ZIP codes (live asking rents)</th><td>${zipLinks}</td></tr>
    <tr><th scope="row">Observed inventory mix</th><td>${esc(useSummary)}${s.rentSampleNote ? `<br /><span class="small">${esc(s.rentSampleNote)}</span>` : ""}</td></tr>
    <tr><th scope="row">Primary asset classes</th><td>${esc(s.assetClasses)}</td></tr>
    <tr><th scope="row">Appraisal district coverage</th><td>${harrisCount} Harris County (HCAD) commercial parcels (2022–2026) &amp; ${galvestonCount} Galveston parcels</td></tr>
    <tr><th scope="row">Open data exports</th><td><a href="/houston/summary.json">JSON summary</a> &middot; <a href="/houston/submarkets.csv">CSV table</a> &middot; <code>https://api.factlot.com/mcp?pack=houston</code></td></tr>
  </tbody>
</table>
<h2 id="hcad">Cited HCAD public-record coverage</h2>
<p>${esc(s.hcadContext)}</p>
<h2 id="workflows">Broker &amp; owner underwriting workflows</h2>
<ul>
  <li><strong>For brokers &amp; tenant reps:</strong> ${esc(s.brokerWorkflow)}</li>
  <li><strong>For commercial owners &amp; asset managers:</strong> ${esc(s.ownerWorkflow)}</li>
</ul>
<h2 id="calculators">Interactive calculators for ${esc(s.shortName)}</h2>
<ul>
${calcLinks}
</ul>
<h2 id="other-submarkets">Other Greater Houston CRE submarkets</h2>
<ul>
${siblingLinks}
<li><a href="/houston/">Back to Greater Houston CRE hub</a></li>
</ul>`,
      },
      [houstonSubmarketsRel, "site/_data/texas-counties.json"],
    );
  }

  // 22 curated Greater Houston Flagship HCAD Commercial Property pages (/houston/properties/<slug>/).
  for (const p of allFlagships) {
    const valM = (p.appraisedValue / 1e6).toFixed(2);
    const impliedAnnualTax = Math.round(p.appraisedValue * COMPOSITE_TAX_RATE);
    const impliedTaxPsf = p.psf * COMPOSITE_TAX_RATE;
    const impliedTaxPct =
      p.medianRentPsfYr > 0 ? (impliedTaxPsf / p.medianRentPsfYr) * 100 : 0;
    const peers = allFlagships
      .filter((o) => o.submarketSlug === p.submarketSlug && o.slug !== p.slug)
      .sort((a, b) => b.psf - a.psf);
    const factLeaseZipHref = p.submarketIndexableZips.includes(p.zip)
      ? `https://factlease.com/houston/zip/${p.zip}`
      : "https://factlease.com/houston";
    const factLeaseZipLabel = p.submarketIndexableZips.includes(p.zip)
      ? `Fact Lease Houston ZIP ${p.zip} asking rents`
      : "Fact Lease Greater Houston asking rents";
    const sfCaveatHtml = p.sfNote
      ? `<p class="small"><strong>HCAD Area Note:</strong> ${esc(p.sfNote)}. Compare parcels on a consistent gross-area basis when building a Texas &sect;42.26 unequal-appraisal grid.</p>`
      : `<p class="small"><strong>HCAD Area Basis:</strong> <code>${p.areaSf.toLocaleString("en-US")} SF</code> reflects Harris Central Appraisal District (HCAD) tax-roll gross improvement area (<code>real_acct.txt</code>, as of 2026-11-01), which may exceed BOMA rentable office area (RSF) on structured-parking assets.</p>`;
    const trophyCaveatHtml =
      p.psf >= 200
        ? `<p class="small"><strong>Trophy / Class-A Context:</strong> Against the submarket's pooled median asking rent ($${p.medianRentPsfYr.toFixed(2)}/SF/yr across all building classes), $${impliedTaxPsf.toFixed(2)}/SF/yr represents ${impliedTaxPct.toFixed(1)}%; relative to Class-A trophy gross asking rents ($45–$55/SF/yr), the implied tax share is approximately ${((impliedTaxPsf / 55) * 100).toFixed(1)}%–${((impliedTaxPsf / 45) * 100).toFixed(1)}%.</p>`
        : "";
    const peersHtml =
      peers.length > 0
        ? `<h2 id="peers">Cited 2026 HCAD peers in ${esc(p.submarketName)}</h2>
<table>
  <thead>
    <tr>
      <th scope="col">Peer property &amp; HCAD account</th>
      <th scope="col">2026 HCAD appraised</th>
      <th scope="col">HCAD gross SF</th>
      <th scope="col">Assessed $/SF</th>
      <th scope="col">Diff vs. ${esc(p.street)}</th>
    </tr>
  </thead>
  <tbody>
${peers
  .map((o) => {
    const diff = o.psf - p.psf;
    const diffStr = `${diff >= 0 ? "+" : "-"}$${Math.abs(diff).toFixed(2)}/SF`;
    return `    <tr><th scope="row"><a href="/houston/properties/${o.slug}/">${esc(o.label)}</a><br /><span class="small"><code>${esc(o.account)}</code></span></th><td>$${o.appraisedValue.toLocaleString("en-US")}</td><td>${o.areaSf.toLocaleString("en-US")} SF</td><td><strong>$${o.psf.toFixed(2)}/SF</strong></td><td>${diffStr}</td></tr>`;
  })
  .join("\n")}
  </tbody>
</table>`
        : "";

    addPage(
      {
        urlPath: `/houston/properties/${p.slug}/`,
        title: `${p.street}, Houston TX ${p.zip} — 2026 HCAD Appraisal ($${valM}M) | FactLot`,
        description: `Verified 2026 Harris County (HCAD) commercial appraisal for ${p.label} (Account ${p.account}): $${p.appraisedValue.toLocaleString("en-US")} appraised value ($${p.psf.toFixed(2)}/SF across ${p.areaSf.toLocaleString("en-US")} gross SF), HCAD neighborhood ${p.neighborhood}, implied tax at 2.20%, and Texas §42.26 unequal-appraisal check.`,
        h1: `${p.label} — 2026 HCAD commercial appraisal & tax profile`,
        crumbs: [
          ["/houston/", "Houston CRE"],
          [`/houston/${p.submarketSlug}/`, p.submarketName],
          [`/houston/properties/${p.slug}/`, p.street],
        ],
        scripts: ["/try/hcad-lookup.js"],
        jsonld: [
          {
            "@context": "https://schema.org",
            "@type": "Place",
            name: p.label,
            address: {
              "@type": "PostalAddress",
              streetAddress: p.street,
              addressLocality: "Houston",
              addressRegion: "TX",
              postalCode: p.zip,
              addressCountry: "US",
            },
            identifier: [
              {
                "@type": "PropertyValue",
                name: "HCAD Account Number",
                value: p.account,
              },
              {
                "@type": "PropertyValue",
                name: "FactLot Parcel URN",
                value: p.urn,
              },
            ],
            url: `${SITE}/houston/properties/${p.slug}/`,
          },
          {
            "@context": "https://schema.org",
            "@type": "Dataset",
            name: `${p.label} — 2026 HCAD Commercial Appraisal Record`,
            description: `Cited 2026 Harris County (HCAD) commercial roll record for ${p.label} (Account ${p.account}, URN ${p.urn}).`,
            url: `${SITE}/houston/properties/${p.slug}/`,
            identifier: "https://doi.org/10.5281/zenodo.25018690",
            sameAs: [
              "https://doi.org/10.5281/zenodo.25018690",
              "https://zenodo.org/records/25018690",
            ],
            isAccessibleForFree: true,
            license: "https://www.apache.org/licenses/LICENSE-2.0",
            creator: { "@id": `${SITE}/#organization` },
          },
          {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: [
              {
                "@type": "Question",
                name: `What is the 2026 HCAD commercial appraised value of ${p.street} in Houston?`,
                acceptedAnswer: {
                  "@type": "Answer",
                  text: `According to the 2026 Harris Central Appraisal District (HCAD) commercial roll (account ${p.account}, data as of 2026-11-01), ${p.label} is appraised at $${p.appraisedValue.toLocaleString("en-US")} across ${p.areaSf.toLocaleString("en-US")} HCAD gross improvement square feet ($${p.psf.toFixed(2)}/SF, HCAD neighborhood ${p.neighborhood}).`,
                },
              },
              {
                "@type": "Question",
                name: `How do you check ${p.street} for Texas §42.26 unequal appraisal?`,
                acceptedAnswer: {
                  "@type": "Answer",
                  text: `Compare ${p.street}'s $${p.psf.toFixed(2)}/SF HCAD assessment against 5 or more comparable ${p.submarketName} commercial parcels on the same gross-SF basis using FactLot's deterministic Texas Tax Code §41.43/§42.26 unequal-appraisal calculator.`,
                },
              },
            ],
          },
        ],
        body: `<p class="lede">Verified 2026 Harris Central Appraisal District (HCAD) commercial roll profile for <strong>${esc(p.label)}</strong> (<code>${esc(p.account)}</code>) in <a href="/houston/${p.submarketSlug}/">${esc(p.submarketFullName)}</a>, paired with live submarket asking-rent benchmarks and a 1-click Texas &sect;42.26 unequal-appraisal calculator.</p>

<p class="cta-row">
  <a class="button primary" href="/calculators/texas-unequal-appraisal/?val=${p.appraisedValue}&amp;sf=${p.areaSf}&amp;label=${encodeURIComponent(p.label)}">Run &sect;42.26 Unequal Appraisal Check &rarr;</a>
  <a class="button" href="/texas/property-tax-protest-deadline/">Check HCAD Protest Deadline</a>
  <a class="button" href="/houston/2026-hcad-commercial-valuations/">Full 2026 Houston Report</a>
</p>

<h2 id="hcad-roll">2026 HCAD commercial appraisal facts</h2>
<table>
  <tbody>
    <tr><th scope="row">Property address</th><td>${esc(p.label)}</td></tr>
    <tr><th scope="row">HCAD account number</th><td><code>${esc(p.account)}</code></td></tr>
    <tr><th scope="row">Canonical FactLot URN</th><td><code>${esc(p.urn)}</code></td></tr>
    <tr><th scope="row">2026 HCAD appraised value</th><td><strong>$${p.appraisedValue.toLocaleString("en-US")}</strong> ($${valM}M)</td></tr>
    <tr><th scope="row">HCAD improvement area</th><td>${p.areaSf.toLocaleString("en-US")} gross SF</td></tr>
    <tr><th scope="row">2026 HCAD assessed $/SF</th><td><strong>$${p.psf.toFixed(2)}/SF</strong></td></tr>
    <tr><th scope="row">HCAD neighborhood code</th><td><code>${esc(p.neighborhood)}</code></td></tr>
    <tr><th scope="row">Greater Houston submarket</th><td><a href="/houston/${p.submarketSlug}/">${esc(p.submarketFullName)}</a> (ZIP ${esc(p.zip)})</td></tr>
    <tr><th scope="row">Illustrative annual tax @ 2.20%</th><td>~$${impliedAnnualTax.toLocaleString("en-US")}/yr ($${impliedTaxPsf.toFixed(2)}/SF/yr)</td></tr>
    <tr><th scope="row">Submarket pooled asking rent</th><td>$${p.medianRentPsfYr.toFixed(2)}/SF/yr median (P25 $${p.p25RentPsfYr.toFixed(2)} – P75 $${p.p75RentPsfYr.toFixed(2)}; n=${p.statedRentN} stated rents across ${p.observedSuites} suites) &middot; <a href="${factLeaseZipHref}" rel="noopener">${esc(factLeaseZipLabel)}</a></td></tr>
    <tr><th scope="row">Source &amp; DOI</th><td>HCAD 2026 roll (<code>real_acct.txt</code>, as of 2026-11-01) &middot; Zenodo DOI <a href="https://doi.org/10.5281/zenodo.25018690" rel="noopener"><code>10.5281/zenodo.25018690</code></a></td></tr>
  </tbody>
</table>
${sfCaveatHtml}
${trophyCaveatHtml}

${peersHtml}

<h2 id="lookup">Query 2022–2026 HCAD history or another Harris County parcel</h2>
<section class="fl-tool-box" data-fl-hcad-lookup="1"></section>

<h2 id="ai-access">Query this parcel from Claude, ChatGPT, or Cursor</h2>
<p>Connect your AI agent to FactLot's free Houston MCP pack (<code>https://api.factlot.com/mcp?pack=houston</code>) or run <code>npx -y @factlot/mcp</code>, then call <code>registry_get</code> with <code>{"urn": "${esc(p.urn)}"}</code> and <code>registry_tx_equity_candidates</code> to pull same-neighborhood Harris County equity candidates with formula citations.</p>
<p class="small">FactLot provides cited public-record data and deterministic arithmetic software. It is not a licensed appraisal, legal advice, or a registered Texas property tax consultant.</p>`,
      },
      [houstonSubmarketsRel, "site/_data/texas-counties.json"],
    );
  }

  addPage(
    {
      urlPath: "/texas/",
      title: "Texas Commercial Real Estate & Appraisal Data | FactLot",
      description: `Texas commercial real estate (CRE) data and property tax evidence on FactLot: ${hubTotal.toLocaleString("en-US")} commercial parcels across ${countWord(hubCounties.length)} Texas counties including Houston (Harris), Dallas, Austin (Travis) and Collin, with multi-year appraisal rolls, unequal-appraisal arithmetic, and statutory deadlines. Software, not advice.`,
      h1: "Texas commercial real estate (CRE) data and unequal-appraisal evidence, cited to the roll",
      crumbs: [["/texas/", "Texas"]],
      lead: hubReadouts(hubCounties),
      figure: texasMap(geo, hubCounties),
      jsonld: [
        {
          "@context": "https://schema.org",
          "@type": "Dataset",
          name: "FactLot 18-County Texas Commercial Real Estate Appraisal Registry",
          description: `Public-record commercial appraisal registry covering ${hubTotal.toLocaleString("en-US")} commercial parcels across ${countWord(hubCounties.length)} Texas counties including Harris (Houston), Dallas, Travis (Austin), Collin, Denton, Williamson, and Galveston.`,
          url: `${SITE}/texas/`,
          isAccessibleForFree: true,
          license: "https://www.apache.org/licenses/LICENSE-2.0",
          creator: { "@id": `${SITE}/#organization` },
          spatialCoverage: { "@type": "Place", name: "Texas, United States" },
          distribution: [
            {
              "@type": "DataDownload",
              encodingFormat: "application/json",
              contentUrl: `${SITE}/coverage.json`,
            },
            {
              "@type": "DataDownload",
              encodingFormat: "application/json",
              contentUrl: `${SITE}/houston/summary.json`,
            },
          ],
        },
      ],
      body: fill(read("site/_content/texas.html"), {
        COUNTY_COUNT: countWord(hubCounties.length),
        VALUE_COUNTY_COUNT: valueCountyCount(hubCounties),
        EXAMPLE_LINKS: hubExampleLinks(hubCounties, hubExamples),
        HOSTED_TABLE: hubHostedTable(hubCounties),
        ROLL_SENTENCE: hubRollSentence(hubCounties),
        COUNTY_LINKS: hubCountyLinks(hubCounties, hubExamples),
        OTHER_DISTRICTS: otherDistrictsTable(),
      }),
    },
    [
      "site/_content/texas.html",
      "site/_data/texas-counties.json",
      "scripts/site/texas-pages.mjs",
    ],
  );
}

// --- /texas/<county>/ and /texas/<county>/example/ ----------------------------------------------
// Figures come from site/_data/texas-counties.json and texas-examples.json, which
// scripts/site/gen-texas-counties.ts and gen-texas-examples.ts write from a built registry file.

// What each hosted county has and lacks (site/_data/fields.json, scripts/site/gen-fields.ts), for the Texas county
// pages, the market pages and the coverage page.
const fieldsRel = "site/_data/fields.json";
// Only what the hosted API serves: the groups it withholds (fields.mjs NOT_SERVED) are dropped here.
const fieldsJson = servedFields(readJson(fieldsRel));
const fieldLabels = Object.fromEntries(
  fieldsJson.groups.map((g) => [g.key, g.label]),
);
const fieldsOf = (fips) => {
  const rows = fips.map((f) => fieldsJson.counties.find((c) => c.fips === f));
  if (rows.some((r) => !r))
    throw new Error(
      `${fieldsRel} has no row for a hosted county of ${fips.join(", ")}: run scripts/site/gen-fields.ts`,
    );
  return rows;
};

{
  const countiesRel = "site/_data/texas-counties.json";
  const examplesRel = "site/_data/texas-examples.json";
  const counties = readJson(countiesRel).counties;
  const examples = new Map(
    readJson(examplesRel).examples.map((e) => [e.county, e]),
  );
  const countyTpl = read("site/_content/texas-county.html");
  const exampleTpl = read("site/_content/texas-example.html");
  for (const c of counties) {
    const e = examples.get(c.slug);
    addPage(
      {
        urlPath: `/texas/${c.slug}/`,
        title: countyTitle(c),
        description: countyDescription(c),
        h1:
          c.slug === "harris"
            ? "Harris County (Houston / HCAD) commercial appraisal roll"
            : `${c.name} County, Texas`,
        crumbs: [
          ["/texas/", "Texas"],
          [`/texas/${c.slug}/`, `${c.name} County`],
        ],
        lead: countyReadouts(c),
        figure: texasMap(geo, counties, c.slug),
        scripts: c.slug === "harris" ? ["/try/hcad-lookup.js"] : [],
        body:
          (c.slug === "harris"
            ? '<section class="fl-tool-box" data-fl-hcad-lookup="1"></section>\n'
            : "") +
          countyBody(
            c,
            countyTpl,
            Boolean(e),
            placeFieldsText(
              `${c.name} County`,
              fieldsOf([`48${c.county_fips}`]),
              fieldLabels,
            ),
          ),
      },
      [
        fieldsRel,
        "scripts/site/fields.mjs",
        "site/_content/texas-county.html",
        countiesRel,
        "scripts/site/texas-pages.mjs",
      ],
    );
    if (e)
      addPage(
        {
          urlPath: `/texas/${c.slug}/example/`,
          title: exampleTitle(c),
          description: exampleDescription(c),
          h1: `${c.name} County worked example`,
          crumbs: [
            ["/texas/", "Texas"],
            [`/texas/${c.slug}/`, `${c.name} County`],
            [`/texas/${c.slug}/example/`, "Worked example"],
          ],
          body: exampleBody(c, e, exampleTpl),
        },
        [
          "site/_content/texas-example.html",
          examplesRel,
          "scripts/site/texas-pages.mjs",
        ],
      );
  }
}

// --- Market pages: /new-york-city/, /los-angeles/, ... ------------------------------------------------
// One page per hosted place beyond Texas. Counts and dates come from site/_data/hosted.json (the pack's
// manifest), the sources' terms and the worked example from site/_data/markets.json (scripts/site/gen-markets.ts);
// a place the hosted pack does not serve gets no page.

const hostedJson = readJson("site/_data/hosted.json");
{
  const marketsRel = "site/_data/markets.json";
  const byslug = new Map(readJson(marketsRel).markets.map((m) => [m.slug, m]));
  const tpl = read("site/_content/market.html");
  for (const m of hostedMarkets(hostedJson)) {
    const d = byslug.get(m.slug);
    if (!d)
      throw new Error(
        `${m.slug} is hosted but ${marketsRel} has no entry: run scripts/site/gen-markets.ts`,
      );
    addPage(
      {
        urlPath: `/${m.slug}/`,
        title: marketTitle(m),
        description: marketDescription(m, hostedJson),
        h1: m.title.split(": ")[0],
        crumbs: [
          ["/coverage/", "Coverage"],
          [`/${m.slug}/`, m.title.split(": ")[0]],
        ],
        figure: marketCard(d),
        body: marketBody(
          m,
          d,
          hostedJson,
          tpl,
          placeFieldsText(
            m.name[0].toUpperCase() + m.name.slice(1),
            fieldsOf(hostedJson.places.find((p) => p.key === m.place).counties),
            fieldLabels,
          ),
        ),
      },
      [
        fieldsRel,
        "scripts/site/fields.mjs",
        "site/_content/market.html",
        marketsRel,
        "site/_data/hosted.json",
        "scripts/site/market-pages.mjs",
      ],
    );
  }
}

// --- /data/ and /data/<slug>/ (only when verified story files exist) ----------------------------

if (stories.length) {
  const hosted = new Map(
    readJson("site/_data/texas-counties.json").counties.map((c) => [
      `48${c.county_fips}`,
      c.slug,
    ]),
  );
  for (const { story, stamp } of stories)
    addPage(
      {
        urlPath: storyPath(story),
        title: storyTitle(story),
        description: story.description,
        h1: story.title,
        crumbs: [
          ["/data/", "Data stories"],
          [storyPath(story), story.county.name],
        ],
        body: storyBody(story, stamp, hosted.get(story.county.fips) ?? null),
        lastmod: stamp.verified_on,
      },
      [],
    );
  addPage(
    {
      urlPath: "/data/",
      title: indexTitle,
      description: indexDescription,
      h1: "Data stories",
      crumbs: [["/data/", "Data stories"]],
      body: indexBody(stories),
      lastmod: stories
        .map((x) => x.stamp.verified_on)
        .sort()
        .at(-1),
    },
    [],
  );
}

// --- County coverage map -------------------------------------------------------------------

let coverageJson;
let coverageMini;
let homeCoverage;
{
  const covRel = "docs/registry/coverage-counties.json";
  const cov = readJson(covRel);
  const CLASSES = ["hosted", "audited_load", "cited_load"];
  const LABEL = {
    hosted: "Hosted lookups",
    audited_load: "Open-source pipeline only, audited",
    cited_load: "Open-source pipeline only, not audited",
  };
  const fmtN = (n) => Number(n).toLocaleString("en-US");
  const entries = Object.entries(cov.counties);
  for (const [fips, c] of entries) {
    if (!/^\d{5}$/.test(fips)) throw new Error(`coverage: bad FIPS ${fips}`);
    if (!CLASSES.includes(c.class))
      throw new Error(`coverage: ${fips} class ${c.class}`);
    if (!geo.counties[fips])
      throw new Error(`coverage: ${fips} has no boundary`);
  }
  // Tiny counties (DC, Manhattan) get a dot so they can be seen and tapped.
  const ordered = entries.sort(
    (a, b) => CLASSES.indexOf(b[1].class) - CLASSES.indexOf(a[1].class),
  );
  const titleOf = (c) =>
    `${c.name}, ${c.state}: ${LABEL[c.class]}${c.area ? ` for ${c.area} only` : ""}${c.withheld ? ` (${c.withheld})` : ""}. ${fmtN(c.commercial_parcels)} commercial parcels, data as of ${c.data_as_of}.`;
  const shapes = ordered
    .map(([fips, c]) => {
      const t = `<title>${esc(titleOf(c))}</title>`;
      const b = box(geo.counties[fips].d);
      const dot =
        Math.max(b.x1 - b.x0, b.y1 - b.y0) < 6
          ? `<circle cx="${((b.x0 + b.x1) / 2).toFixed(1)}" cy="${((b.y0 + b.y1) / 2).toFixed(1)}" r="4.5" class="dot"/>`
          : "";
      return `<g class="cty cov-${c.class}" data-fips="${fips}" tabindex="0">${t}<path id="p${fips}" d="${geo.counties[fips].d}"/>${dot}</g>`;
    })
    .join("\n");
  const n = Object.fromEntries(
    CLASSES.map((k) => [k, entries.filter(([, c]) => c.class === k).length]),
  );
  // One hosted count: the map's hosted counties are the pack's (hosted.json, the source of registry_coverage).
  const hostedFips = entries
    .filter(([, c]) => c.class === "hosted")
    .map(([f]) => f)
    .sort();
  const packFips = hostedJson.counties.map((c) => c.fips).sort();
  if (JSON.stringify(hostedFips) !== JSON.stringify(packFips))
    throw new Error(
      `coverage: the map's hosted counties differ from site/_data/hosted.json; run scripts/registry/gen_coverage_map.py`,
    );
  const total = 3142; // counties and county equivalents drawn on this map (50 states and DC)
  if (Object.keys(geo.counties).length !== total)
    throw new Error("coverage: geometry county count changed");
  const svg = `<svg class="covsvg" viewBox="${geo.viewBox}" role="img" aria-labelledby="covsvg-t covsvg-d" xmlns="http://www.w3.org/2000/svg">
<title id="covsvg-t">FactLot commercial property data coverage by US county</title>
<desc id="covsvg-d">${n.hosted} counties with hosted lookups; ${n.audited_load + n.cited_load} counties built in the open-source pipeline only, not on the hosted API (${n.audited_load} audited, ${n.cited_load} not audited); the other ${total - entries.length} counties are grey. The lists are below the map.</desc>
<path class="nation" id="cov-nation" d="${geo.nation}"/>
${shapes}
<path class="cmesh" id="cov-cmesh" d="${geo.countyMesh}"/>
<path class="smesh" id="cov-smesh" d="${geo.stateMesh}"/>
</svg>`;
  // The insets: the same counties and classes, where the hosted ones are large enough to read.
  const classed = ordered.map(([fips, c]) => ({
    fips,
    cls: c.class,
    title: titleOf(c),
  }));
  const insets = `<div class="insets">
${INSETS.map((i) => `<div class="insetfig">\n${insetSvg(geo, i, classed, { idPrefix: "cov", refs: true })}\n<p>${esc(i.name)}</p>\n</div>`).join("\n")}
</div>`;
  coverageMini = miniMapSvg(geo, hostedFips);
  homeCoverage = coveragePreview(
    geo,
    classed.filter((c) => c.cls === "hosted"),
  );
  // The hosted counties are the field table's rows; this list is the counties the hosted API does not serve.
  const byState = {};
  for (const [fips, c] of entries)
    if (c.class !== "hosted") (byState[c.state] ??= []).push([fips, c]);
  const table = `<table class="covtable">
<caption class="visually-hidden">Counties built in the open-source pipeline, not on the hosted API</caption>
<thead><tr><th scope="col">County</th><th scope="col">FIPS</th><th scope="col">Status</th><th scope="col">Commercial parcels</th><th scope="col">Data as of</th></tr></thead>
<tbody>
${Object.keys(byState)
  .sort()
  .map((st) =>
    byState[st]
      .sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(
        ([fips, c]) =>
          `<tr><th scope="row">${esc(c.name)}, ${esc(c.state)}</th><td>${fips}</td><td><span class="sw sm cov-${c.class}" aria-hidden="true"></span>${LABEL[c.class]}${c.withheld ? `: ${esc(c.withheld)}` : ""}</td><td>${fmtN(c.commercial_parcels)}</td><td>${c.data_as_of}</td></tr>`,
      )
      .join("\n"),
  )
  .join("\n")}
</tbody>
</table>`;
  const long = new Date(`${cov.reference_date}T12:00:00Z`).toLocaleDateString(
    "en-US",
    { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" },
  );
  coverageJson = JSON.stringify(
    {
      about:
        "FactLot registry coverage by US county (5-digit Census FIPS). Counties not listed are grey (not usable yet). Generated from the registry's review records; see the methodology on https://factlot.com/coverage/.",
      reference_date: cov.reference_date,
      max_age_days: cov.max_age_days,
      classes: cov.classes,
      counts: { ...cov.counts, grey: total - entries.length, drawn: total },
      counties: Object.fromEntries(
        Object.entries(cov.counties).map(([f, c]) => [
          f,
          {
            name: c.name,
            state: c.state,
            class: c.class,
            commercial_parcels: c.commercial_parcels,
            data_as_of: c.data_as_of,
            source_id: c.source_id,
            owner_names: c.owner_names,
            hosted: c.hosted,
            ...(c.area ? { area: c.area } : {}),
            ...(c.withheld ? { withheld: c.withheld } : {}),
          },
        ]),
      ),
      sources: cov.sources,
    },
    null,
    1,
  );
  addPage(
    {
      urlPath: "/coverage/",
      contents: false,
      title: "County coverage map: commercial property data | FactLot",
      description: `Which US counties FactLot serves on its hosted API (${n.hosted}) and which are built in its open-source pipeline only (${n.audited_load + n.cited_load}), as of ${long}, with the facts each hosted county holds. Everything else is grey.`,
      h1: "County coverage",
      crumbs: [["/coverage/", "County coverage"]],
      jsonld: [
        {
          "@context": "https://schema.org",
          "@type": "Dataset",
          name: "FactLot registry coverage by US county",
          description:
            "Per-county status of FactLot's commercial property registry data, keyed by 5-digit FIPS.",
          url: `${SITE}/coverage/`,
          dateModified: cov.reference_date,
          license: "https://www.apache.org/licenses/LICENSE-2.0",
          isAccessibleForFree: true,
          distribution: [
            {
              "@type": "DataDownload",
              encodingFormat: "application/json",
              contentUrl: `${SITE}/coverage/counties.json`,
            },
            {
              "@type": "DataDownload",
              encodingFormat: "application/json",
              contentUrl: `${SITE}/coverage.json`,
            },
          ],
        },
      ],
      body: fill(read("site/_content/coverage.html"), {
        COV_SVG: svg,
        COV_INSETS: insets,
        COV_N_HOSTED: String(n.hosted),
        COV_N_AUDITED: String(n.audited_load),
        COV_N_CITED: String(n.cited_load),
        COV_N_GREY: fmtN(total - entries.length),
        COV_N_COLORED: String(entries.length),
        COV_ASOF: long,
        COV_MAX_AGE: String(cov.max_age_days),
        COV_TABLE: table,
        COV_N_PIPELINE: String(n.audited_load + n.cited_load),
        COV_FIELDS_LEAD: esc(fieldsLead(fieldsJson, hostedJson)),
        COV_FIELDS_TABLE: hostedFieldsTable(fieldsJson),
        COV_REPO: REPO,
        COV_MARKETS: marketLinks(hostedJson),
        COV_NOTICES: sourceNotices(hostedJson),
      }),
    },
    [
      "site/_content/coverage.html",
      "scripts/site/coverage-maps.mjs",
      covRel,
      geoRel,
      fieldsRel,
      "scripts/site/fields.mjs",
      "site/_data/hosted.json",
      "scripts/site/market-pages.mjs",
    ],
  );
}

// --- /about/ ---------------------------------------------------------------------------------
// Who runs FactLot and how to check it. The operator is named in the words of the terms and the
// privacy notice, the postal address is read from those two pages (they must give the same one),
// and the MCP Registry name is server.json's, so this page cannot say something they do not.

{
  const postalIn = (rel) => [
    ...new Set(
      [...text(read(rel)).matchAll(/Postal address: ([^.]+)\./g)].map(
        (m) => m[1],
      ),
    ),
  ];
  const postal = postalIn("site/privacy.html");
  if (
    postal.length !== 1 ||
    JSON.stringify(postalIn("site/terms.html")) !== JSON.stringify(postal)
  )
    throw new Error(
      "about: the privacy notice and the terms do not give one postal address",
    );
  for (const rel of ["site/privacy.html", "site/terms.html"])
    if (!text(read(rel)).includes(OPERATOR))
      throw new Error(`about: ${rel} names the operator in other words`);
  const box = /^PO Box (\d+), ([^,]+), ([A-Z]{2}) (\d{5})$/.exec(postal[0]);
  if (!box) throw new Error(`about: cannot read the address ${postal[0]}`);
  const registryName = readJson("server.json").name;
  const description =
    "Who runs FactLot (Robert Stovall, a sole proprietor in Texas, USA, doing business as FactLot), what it is not (not a brokerage, not licensed to broker real estate), how to check its numbers, corrections and contact.";
  addPage(
    {
      urlPath: "/about/",
      title: "About FactLot | FactLot",
      description,
      h1: "About FactLot",
      crumbs: [["/about/", "About FactLot"]],
      // The record: the contact section's own lines, and where the code and the listing are.
      figure: spec([
        ["Operator", "Robert Stovall, doing business as FactLot, Texas, USA"],
        ["Email", `<a href="mailto:${CONTACT}">${CONTACT}</a>`],
        ["Postal address", esc(postal[0])],
        ["Code", `<a href="${REPO}">${esc(REPO.replace("https://", ""))}</a>`],
        ["MCP Registry", `<code>${esc(registryName)}</code>`],
      ]),
      body: fill(read("site/_content/about.html"), {
        OPERATOR: esc(OPERATOR),
        POSTAL_ADDRESS: esc(postal[0]),
        MCP_REGISTRY_NAME: esc(registryName),
        REPO,
      }),
      jsonld: [
        {
          "@context": "https://schema.org",
          "@type": "AboutPage",
          name: "About FactLot",
          url: `${SITE}/about/`,
          description,
          mainEntity: {
            "@type": "Organization",
            "@id": `${SITE}/#organization`,
            name: "FactLot",
            alternateName: "FactLot.com",
            url: `${SITE}/`,
            logo: `${SITE}/icon-512.png`,
            email: CONTACT,
            areaServed: ["Houston, TX", "Texas", "United States"],
            subOrganization: {
              "@type": "Organization",
              "@id": "https://factlease.com/#organization",
              name: "Fact Lease",
              url: "https://factlease.com/",
            },
            sameAs: [
              REPO,
              "https://github.com/factlot/factlot-core",
              "https://github.com/factlot/factlot-os",
              "https://record.factlot.com",
            ],
            address: {
              "@type": "PostalAddress",
              postOfficeBoxNumber: box[1],
              addressLocality: box[2],
              addressRegion: box[3],
              postalCode: box[4],
              addressCountry: "US",
            },
          },
        },
      ],
    },
    [
      "site/_content/about.html",
      "site/privacy.html",
      "site/terms.html",
      "server.json",
    ],
  );
}

// --- Trust package: /status/, /security/, /sla/, /assurance/ ----------------------------------
// The first three are prose. The assurance page quotes sizes (vectors, workbooks, tools, the
// verified rule), and every one of them is counted here from the repository, so the page cannot
// say a number the repository does not back. Run-time figures (differential cases, test counts,
// the live suite) are dated on the page, because they come from running something.

{
  const trustCrumb = (slug, name) => [[`/${slug}/`, name]];
  // `head`: a page's own figures beside or under its title ({ lead, figure }), from the same
  // values its text is filled with; a page with nothing to count has none.
  const trustPage = (
    slug,
    title,
    description,
    h1,
    fragment,
    vars = {},
    head = {},
  ) =>
    addPage(
      {
        urlPath: `/${slug}/`,
        title: `${title} | FactLot`,
        description,
        h1,
        ...head,
        crumbs: trustCrumb(slug, title),
        body: fill(read(`site/_content/${fragment}`), {
          VERSION,
          REPO,
          ...vars,
        }),
      },
      [`site/_content/${fragment}`],
    );

  trustPage(
    "status",
    "Service status",
    "How FactLot's hosted service is checked, the live health endpoint, the incident history and how to report a problem. No uptime percentage is shown because none is measured.",
    "Service status",
    "status.html",
    {},
    {
      // The check the page gives: the health endpoint and its answer for this version.
      figure: spec([
        ["Check", "<code>curl -s https://api.factlot.com/health</code>"],
        [
          "Answer",
          `<code>${esc(JSON.stringify({ ok: true, version: VERSION }))}</code>`,
        ],
      ]),
    },
  );
  trustPage(
    "security",
    "Security",
    "How FactLot's hosted service is run: where it runs, what it stores and does not store, how keys and secrets are handled, dependencies, disclosure, and what is not in place yet (no SOC 2).",
    "Security",
    "security.html",
  );
  trustPage(
    "sla",
    "Service levels",
    "What FactLot promises today (no service-level agreement), the draft service-level terms for paid plans, support targets, versioning and deprecation, and data refresh.",
    "Service levels",
    "sla.html",
  );

  // Conformance vectors: every JSON file under spec/vectors with a list of cases.
  const vectorsDir = path.join(root, "spec/vectors");
  let vectorFiles = 0;
  let vectorCases = 0;
  const calcVectorFiles = new Set();
  for (const rel of fs.readdirSync(vectorsDir, { recursive: true })) {
    if (!String(rel).endsWith(".json")) continue;
    const v = JSON.parse(fs.readFileSync(path.join(vectorsDir, rel), "utf8"));
    const cases = Array.isArray(v) ? v : v?.cases;
    if (!Array.isArray(cases)) continue; // lookup tables, not cases
    vectorFiles += 1;
    vectorCases += cases.length;
    if (String(rel).startsWith("calc/")) calcVectorFiles.add(String(rel));
  }
  for (const t of calcTools) {
    const f = `calc/${t.formula.id.replace(/^calc\./, "")}.json`;
    if (!calcVectorFiles.has(f))
      throw new Error(`assurance: ${t.name} has no vector file ${f}`);
  }

  // Excel reconciliation workbooks and the rows each one reconciles (from its README table).
  const reconDir = "examples/reconciliation";
  const workbooks = fs
    .readdirSync(path.join(root, reconDir))
    .filter((f) => f.endsWith(".xlsx"));
  const reconRows = [
    ...read(`${reconDir}/README.md`).matchAll(
      /^\| \[[^\]]+\.xlsx\]\([^)]*\)[^\n]*\| (\d+) +\|$/gm,
    ),
  ].map((m) => Number(m[1]));
  if (reconRows.length !== workbooks.length)
    throw new Error(
      `assurance: ${workbooks.length} workbooks but ${reconRows.length} rows in the reconciliation README`,
    );

  const draftPacks = fs
    .readdirSync(path.join(vectorsDir, "rules/drafts"))
    .filter((f) => f.endsWith(".json") && !f.endsWith(".tables.json")).length;
  const revised = tools.filter((t) => t.formula && t.formula.version > 1);
  if (txRule?.verification?.status !== "verified")
    throw new Error("assurance: the Texas rule is not verified");

  trustPage(
    "assurance",
    "How the numbers are proven",
    "How FactLot's numbers are checked: shared test vectors, a TypeScript and Python differential test, Excel reconciliation workbooks, a live suite against the hosted API, and what is not proven.",
    "How the numbers are proven",
    "assurance.html",
    {
      VECTOR_FILES: String(vectorFiles),
      VECTOR_CASES: String(vectorCases),
      CALC_COUNT: String(calcTools.length),
      TOOL_COUNT: String(tools.length),
      WORKBOOKS: String(workbooks.length),
      WORKBOOK_ROWS: String(reconRows.reduce((a, b) => a + b, 0)),
      RULE_ID: esc(`${txRule.id}@${txRule.version}`),
      RULE_VERIFIED: esc(txRule.verification.verified_at),
      RULE_LAWS: txRule.citations.map((c) => esc(c.law)).join("; "),
      DRAFT_PACKS: String(draftPacks),
      REVISED_COUNT: String(revised.length),
      REVISED_LIST: revised
        .map(
          (t) => `<code>${esc(`${t.formula.id}@${t.formula.version}`)}</code>`,
        )
        .join(", "),
    },
    {
      // The sizes the page says are counted at build, as it counts them.
      lead: `<dl class="stats">
<div><dt>Shared test cases</dt><dd>${vectorCases}</dd></div>
<div><dt>Vector files</dt><dd>${vectorFiles}</dd></div>
<div><dt>Calculators</dt><dd>${calcTools.length}</dd></div>
</dl>`,
    },
  );
}

// --- write, sitemap, checks ----------------------------------------------------------------

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, "site"), out, {
  recursive: true,
  filter: (src) => published(path.relative(path.join(root, "site"), src)),
});
// The hand-written pages name the shell where it goes; the same header, footer and head links as
// every generated page are put there. Nothing else in them is touched.
for (const [file, urlPath] of [
  ["privacy.html", "/privacy"],
  ["terms.html", "/terms"],
  ["404.html", ""],
]) {
  const at = path.join(out, file);
  fs.writeFileSync(
    at,
    fill(fs.readFileSync(at, "utf8"), {
      HEAD_LINKS: headLinks(),
      SITE_HEADER: siteHeader({ current: urlPath }),
      SITE_FOOTER: siteFooter({ stories: stories.length > 0 }),
    }),
  );
}

// The stylesheet is served without its comments and the white space between rules. esbuild parses
// it, so a comment marker inside a string or a url() is left alone; only white space is minified,
// and no rule or value is rewritten for an older browser.
{
  const file = path.join(out, "styles.css");
  const { code, warnings } = transformSync(fs.readFileSync(file, "utf8"), {
    loader: "css",
    minifyWhitespace: true,
    legalComments: "none",
  });
  if (warnings.length > 0)
    throw new Error(`styles.css: ${warnings.map((w) => w.text).join("; ")}`);
  const bytes = Buffer.byteLength(code);
  if (bytes > 60_000)
    throw new Error(
      `styles.css is ${bytes} bytes as served; the limit is 60,000`,
    );
  fs.writeFileSync(file, code);
}
// The home page states plan facts through the same placeholders as the generated pages, takes the
// shared shell, and its figures are drawn here from the data other pages are built from: the
// Harris County worked example, the coverage geometry, connect.json and plans.json.
{
  const harris = readJson("site/_data/texas-examples.json").examples.find(
    (e) => e.county === "harris",
  );
  if (!harris) throw new Error("home: no Harris County worked example");
  const connect = connectData(connectRaw, VERSION);
  fs.writeFileSync(
    path.join(out, "index.html"),
    fill(read("site/index.html"), {
      ...PLAN_VARS,
      HEAD_LINKS: headLinks(),
      SITE_HEADER: siteHeader({ current: "/", brandHref: "#top" }),
      SITE_FOOTER: siteFooter({ stories: stories.length > 0 }),
      PLAT: platSvg(),
      FACT_CARD: factCard(harris, "/texas/harris/example/"),
      FLOW: `${flowWide(harris)}\n${flowTall(harris)}`,
      COVERAGE_PREVIEW: homeCoverage,
      CALC_COUNT: String(calcTools.length),
      TEXAS_SOFTWARE_SENTENCE: esc(
        texasSoftwareSentence(read("site/_content/texas.html")),
      ),
      CONNECT_CLAUDE: connectTile(connect, HOME_CONNECT.claude),
      CONNECT_CHATGPT: connectTile(connect, HOME_CONNECT.chatgpt),
      CONNECT_GEMINI: connectTile(connect, HOME_CONNECT.gemini),
      CONNECT_MICROSOFT: connectTile(connect, HOME_CONNECT.microsoft),
      CONNECT_AMAZON: connectTile(connect, HOME_CONNECT.amazon),
      CONNECT_OTHERS: connectTile(connect, HOME_CONNECT.others),
    }),
  );
}
for (const p of pages) {
  const file = path.join(out, p.urlPath, "index.html");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, p.html);
}
fs.writeFileSync(path.join(out, "coverage", "counties.json"), coverageJson);
fs.writeFileSync(path.join(out, "coverage", "map-mini.svg"), coverageMini);
fs.writeFileSync(
  path.join(out, "connect.json"),
  connectJson(connectRaw, VERSION, restReferenceJson(restEntries)),
);
fs.writeFileSync(path.join(out, "houston", "summary.json"), houstonSummaryJson);
fs.writeFileSync(
  path.join(out, "houston", "submarkets.csv"),
  houstonSubmarketsCsv,
);
fs.writeFileSync(
  path.join(out, "houston", "flagship-hcad-2026.csv"),
  houstonFlagshipCsv,
);

// The catalog agents read: /coverage.json, from hosted.json, the source configs and the tool catalog.
fs.writeFileSync(
  path.join(out, "coverage.json"),
  `${JSON.stringify(
    buildCoverageCatalog({
      hosted: hostedJson,
      fields: fieldsJson,
      configs: loadSourceConfigs(root),
      toolNames: tools.map((t) => t.name),
      version: VERSION,
      idExampleUrn: (e) => {
        const r = runTool("id_parcel", {
          state_fips: e.state_fips,
          county_fips: e.county_fips,
          apn: e.apn,
        });
        if (!r.ok)
          throw new Error(`coverage.json: id_parcel failed for ${e.apn}`);
        return r.result.urn;
      },
    }),
    null,
    2,
  )}\n`,
);

const staticPages = [
  ["/", ["site/index.html", "site/_data/plans.json"]],
  ["/privacy", ["site/privacy.html"]],
  ["/terms", ["site/terms.html"]],
];
const entries = [
  ...staticPages,
  ...pages.map((p) => [p.urlPath, p.sources, p.lastmod]),
];
fs.writeFileSync(
  path.join(out, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map(([u, src, lm]) => `  <url><loc>${SITE}${u}</loc><lastmod>${lm ?? lastmod(src)}</lastmod></url>`).join("\n")}
</urlset>
`,
);

// Every internal link resolves, nothing loads from another origin, JSON-LD parses (link-check.mjs).
const problems = siteProblems(out);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(
  `site: ${pages.length} generated pages, ${entries.length} sitemap entries -> ${path.relative(root, out) || out}`,
);
