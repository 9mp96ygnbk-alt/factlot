// The shared harness for the stakeholder jobs: an in-process FactLot MCP server (the same
// createServer the package tests use, connected over an in-memory transport), a synthetic
// registry fixture, a fake exchange for fact_package_send (no network), and the citation rules a
// job's final figures must pass.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "@factlot/mcp";
import {
  configureExchange,
  configureRegistry,
  relyOnFactSheet,
} from "@factlot/tools";

import { HELD_CAPTURE_SHA256 } from "./fixtures.ts";
import { createFakeExchange, type FakeExchange } from "./fake_exchange.ts";
import { hostedReports, type HostedReports } from "./worker_env.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;

const root = fileURLToPath(new URL("../../..", import.meta.url));

/** A job cannot finish with today's tools: the exact missing capability is named. */
export class MissingCapability extends Error {
  readonly capability: string;
  /** What the job had finished, with its citations, before it reached the missing capability. */
  readonly partial?: JobResult;
  constructor(capability: string, partial?: JobResult) {
    super(capability);
    this.name = "MissingCapability";
    this.capability = capability;
    this.partial = partial;
  }
}

// ---- citations ---------------------------------------------------------------------------------

export type Citation =
  | {
      kind: "arithmetic";
      formula_id: string;
      steps: unknown[];
    }
  | {
      kind: "document";
      document_id: string;
      page: number;
      quote: string;
    }
  | {
      kind: "public_record";
      source: string;
      load: string;
      capture_hash: string;
      locator?: string;
    }
  | { kind: "pack"; citation: string };

export interface Figure {
  label: string;
  value: unknown;
  citation: Citation | null;
}

export interface JobResult {
  /** One line, no figures that are not in `figures`. */
  summary: string;
  figures: Figure[];
  /** What the job could not do or had to leave to a person (not a failure of the job). */
  limits: string[];
}

/** The package id and token of a link from fact_package_send (it ends #/r/<package id>/<token>). */
export function linkParts(link: string): { id: string; token: string } {
  const m = /#\/r\/([0-9a-f-]{36})\/([0-9a-zA-Z]+)$/.exec(link);
  if (!m) throw new Error(`not a package link: ${link}`);
  return { id: m[1]!, token: m[2]! };
}

export function arith(res: Json, label?: string): Citation {
  const id = res?.formula?.id;
  const steps = res?.steps;
  if (typeof id !== "string" || !Array.isArray(steps) || steps.length === 0)
    throw new MissingCapability(
      `${label ?? "a result"} carries no formula id and steps`,
    );
  return { kind: "arithmetic", formula_id: id, steps };
}

/** The citation of one fact: its quote and page, or its public-record source, load and capture. */
export function cite(fact: Json): Citation {
  const s = fact?.provenance?.sources?.[0];
  if (!s) throw new MissingCapability("a fact has no source");
  if (fact.provenance.method === "public_record")
    return {
      kind: "public_record",
      source: String(s.title ?? s.uri ?? ""),
      load: String(s.retrieved_at ?? ""),
      capture_hash: String(s.document_id ?? ""),
      locator: s.section ? String(s.section) : undefined,
    };
  return {
    kind: "document",
    document_id: String(s.document_id),
    page: Number(s.page),
    quote: String(s.quote ?? ""),
  };
}

const norm = (t: string) =>
  t
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .toLowerCase();

/** Why a figure's citation is not good enough, or undefined when it is. */
export function citationProblem(
  f: Figure,
  docs: Map<string, string[]>,
): string | undefined {
  const c = f.citation;
  if (!c) return "no citation";
  switch (c.kind) {
    case "arithmetic":
      return c.formula_id && c.steps.length > 0
        ? undefined
        : "arithmetic without a formula id and steps";
    case "document": {
      if (!c.quote || !Number.isInteger(c.page) || c.page < 1)
        return "document fact without a quote and page";
      const pages = docs.get(c.document_id);
      if (!pages) return "document id is not one the job read";
      return norm(pages[c.page - 1] ?? "").includes(norm(c.quote))
        ? undefined
        : "quote is not on the cited page";
    }
    case "public_record":
      return c.source &&
        c.load &&
        /^fl:document:sha256-[0-9a-f]{64}$/.test(c.capture_hash)
        ? undefined
        : "public-record fact without source, load and capture hash";
    case "pack":
      return c.citation ? undefined : "empty pack citation";
  }
}

// ---- the agent ---------------------------------------------------------------------------------

export interface ToolOutcome {
  ok: boolean;
  data: Json;
}

export class Agent {
  readonly trace: string[] = [];
  /** Every tool answer and resource, for jobs that check what was said anywhere. */
  readonly answers: { name: string; data: unknown }[] = [];
  readonly docs = new Map<string, string[]>();
  readonly hosted: HostedReports = hostedReports();
  readonly toolNames: Set<string>;
  private readonly client: Client;
  readonly sent: Json[] = [];
  readonly exchange: FakeExchange;
  /** "fake": the in-process fake exchange; "real": the record's exchange function at FACTLOT_EXCHANGE_URL. */
  readonly exchangeMode: "fake" | "real";

  constructor(
    client: Client,
    toolNames: Set<string>,
    sent: Json[],
    exchange: FakeExchange,
    exchangeMode: "fake" | "real" = "fake",
  ) {
    this.client = client;
    this.toolNames = toolNames;
    this.sent = sent;
    this.exchange = exchange;
    this.exchangeMode = exchangeMode;
  }

  /**
   * What a person does on a package's web page, which no tool does: here the page's own request to the
   * exchange (the in-process fake, or the real one in the contract test). Recorded in the trace as
   * web_page:<action>, never as a tool.
   */
  async onWebPage(
    body: Json,
  ): Promise<{ ok: boolean; result?: Json; error?: string }> {
    this.trace.push(`web_page:${String(body.action)}`);
    const real = this.exchangeMode === "real";
    const f = real ? globalThis.fetch : this.exchange.fetch;
    const res = (await f(
      real ? process.env.FACTLOT_EXCHANGE_URL! : "https://exchange.invalid",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      } as never,
    )) as unknown as { json(): Promise<Json> };
    return (await res.json()) as { ok: boolean; result?: Json; error?: string };
  }

  /**
   * A relying party's reliance on a fact sheet, made with FactLot's own helper: it reads the package first, and sends
   * acknowledged_not_checked: true only when `acknowledged_not_checked` is passed here (the relying party's own
   * decision), else it throws an input error naming the items that are not checked. Never acknowledges by itself.
   */
  async relyOnSheet(input: {
    link: string;
    name: string;
    firm: string;
    role: string;
    items?: string[];
    acknowledged_not_checked?: boolean;
  }): Promise<Json> {
    this.trace.push("web_page:get", "web_page:rely");
    return await relyOnFactSheet(input);
  }

  /** Whether the job reached the exchange (a package tool or a web page request). */
  usedExchange(): boolean {
    return this.trace.some(
      (t) =>
        t.startsWith("web_page:") ||
        t === "fact_package_send" ||
        t === "fact_package_respond" ||
        t === "fact_package_status",
    );
  }

  has(tool: string): boolean {
    return this.toolNames.has(tool);
  }

  /** Call a tool; a tool error is an error of the job (a bug in its arguments), not a gap. */
  async call(name: string, args: Json = {}): Promise<Json> {
    const out = await this.tryCall(name, args);
    if (!out.ok)
      throw new Error(
        `${name} refused the job's arguments: ${JSON.stringify(out.data).slice(0, 700)}`,
      );
    return out.data;
  }

  async tryCall(name: string, args: Json = {}): Promise<ToolOutcome> {
    if (!this.has(name))
      throw new MissingCapability(`tool ${name} is not served`);
    this.trace.push(name);
    const r = (await this.client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      structuredContent?: Json;
      content?: { type: string; text?: string }[];
    };
    const text = r.content?.find((c) => c.type === "text")?.text ?? "{}";
    let data: Json;
    try {
      data = (r.structuredContent as Json | undefined) ?? JSON.parse(text);
    } catch {
      data = { text };
    }
    this.answers.push({ name, data });
    return { ok: !r.isError, data };
  }

  async resource(uri: string): Promise<string> {
    this.trace.push(`resource:${uri}`);
    const r = await this.client.readResource({ uri });
    const text = r.contents.map((c) => ("text" in c ? c.text : "")).join("\n");
    this.answers.push({ name: `resource:${uri}`, data: text });
    return text;
  }

  async resourceUris(): Promise<string[]> {
    return (await this.client.listResources()).resources.map((r) => r.uri);
  }

  /** report_create on the hosted path (the in-process server does not serve it). */
  async report(request: Json) {
    this.trace.push("report_create");
    const out = await this.hosted.report(request);
    this.answers.push({ name: "report_create", data: out.body });
    return out;
  }

  /** A document the job holds: without a file hash its id is the SHA-256 of its pages joined by form feeds. */
  document(title: string, pages: string[]) {
    const sha = createHash("sha256").update(pages.join("\f")).digest("hex");
    this.docs.set(`fl:document:sha256-${sha}`, pages);
    return { title, pages };
  }

  /** doc_verify_facts for one document: the verified facts, each with its quote and page. */
  async verify(
    doc: ReturnType<Agent["document"]>,
    asOf: string,
    candidates: Json[],
    strict = true,
  ): Promise<{ facts: Json[]; held: Json[] }> {
    const r = await this.call("doc_verify_facts", {
      document: doc,
      as_of: asOf,
      candidates,
    });
    const held: Json[] = [...(r.needs_review ?? []), ...(r.rejected ?? [])];
    if (held.length && strict) {
      const h = held[0]!;
      throw new MissingCapability(
        `doc_verify_facts held ${String(h.predicate)} for a person's confirmation or a better quote: ${String(h.reason)}`,
      );
    }
    return { facts: (r.verified as Json[]).map((v) => v.fact), held };
  }

  toolsUsed(): string[] {
    return [...new Set(this.trace)];
  }
}

// ---- start ---------------------------------------------------------------------------------------

let fixtureDb: string | undefined;

/** The shared synthetic registry fixture (fictional county 48999 and others), built once. */
export function registryFixture(): string {
  if (!fixtureDb) {
    const dir = mkdtempSync(join(tmpdir(), "factlot-stakeholders-"));
    fixtureDb = join(dir, "fixture.db");
    execFileSync("python3", [
      join(root, "spec", "registry", "build_fixture.py"),
      fixtureDb,
    ]);
  }
  return fixtureDb;
}

export async function startAgent(): Promise<Agent> {
  configureRegistry(registryFixture());
  const sent: Json[] = [];
  // The fake record holds the one capture the contract runner seeds in the real one (fixtures.ts).
  const exchange = createFakeExchange(sent, {
    recordHolds: new Set([`fl:document:sha256-${HELD_CAPTURE_SHA256}`]),
  });
  // The contract test (scripts/e2e/contract) runs the jobs against the record's real exchange function.
  const wantsReal = process.env.FACTLOT_STAKEHOLDER_EXCHANGE === "real";
  // Asked for the real exchange without its address: refuse, never fall back to the fake silently.
  if (wantsReal && !process.env.FACTLOT_EXCHANGE_URL)
    throw new Error(
      "FACTLOT_STAKEHOLDER_EXCHANGE=real needs FACTLOT_EXCHANGE_URL; refusing to fall back to the fake exchange",
    );
  const real = wantsReal;
  if (real) configureExchange({ url: process.env.FACTLOT_EXCHANGE_URL });
  else configureExchange({ fetch: exchange.fetch });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await createServer({ registry: true }).connect(st);
  const client = new Client({ name: "stakeholder-job", version: "0.0.0" });
  await client.connect(ct);
  const names = new Set((await client.listTools()).tools.map((t) => t.name));
  return new Agent(client, names, sent, exchange, real ? "real" : "fake");
}

// ---- jobs ----------------------------------------------------------------------------------------

export interface Job {
  id: string;
  stakeholder: string;
  title: string;
  run(agent: Agent): Promise<JobResult>;
}

/** Every figure must pass citationProblem; the first that does not is a failure of the job. */
export function assertCited(agent: Agent, r: JobResult): void {
  if (r.figures.length === 0)
    throw new MissingCapability("the job produced no figures");
  for (const f of r.figures) {
    const p = citationProblem(f, agent.docs);
    if (p) throw new MissingCapability(`figure "${f.label}" has ${p}`);
  }
}

// ---- shared steps --------------------------------------------------------------------------------

/** A finding of audit_expense_statement as a cited figure: its steps, and the lease quote behind it. */
export function findingCitation(f: Json): Citation {
  if (!Array.isArray(f.steps) || f.steps.length === 0)
    throw new MissingCapability(`finding ${f.code} carries no steps`);
  // Each finding carries a stable formula id and version, in the calculators' scheme, with its steps.
  if (typeof f.formula?.id !== "string" || !Number.isInteger(f.formula.version))
    throw new MissingCapability(`finding ${f.code} carries no formula id`);
  return {
    kind: "arithmetic",
    formula_id: `${f.formula.id}@${f.formula.version}`,
    steps: f.steps,
  };
}

/** The lease-side quote and page of a finding, as a document citation. */
export function findingLeaseSource(f: Json): Citation {
  const s = (f.sources as Json[]).find((x) => x.side === "lease");
  if (!s?.quote || !s.page || !s.document_id)
    throw new MissingCapability(
      `finding ${f.code} has no lease quote and page`,
    );
  return {
    kind: "document",
    document_id: s.document_id,
    page: s.page,
    quote: s.quote,
  };
}

/** The approver a fixture job names for a send; a real send needs a person's review. */
export const FIXTURE_APPROVER =
  "Fixture Approver (pre-authorised by the job's configuration, not a person's live review)";

/** A public-record citation from a cited reference ({document_id, locator}) and the answer's sources list. */
export function recordCitation(ref: Json, sources: Json[]): Citation {
  const s = sources.find((x) => x.document_id === ref?.document_id);
  if (!s)
    throw new MissingCapability(
      "a public-record figure's citation names a capture that the answer's sources do not list",
    );
  return {
    kind: "public_record",
    source: String(s.title ?? s.source_id ?? s.uri ?? ""),
    load: String(s.retrieved_at ?? ""),
    capture_hash: String(s.document_id),
    locator: ref.locator ? String(ref.locator) : undefined,
  };
}

/** The rights a source states, as one line for a job's limits. */
export function rightsLine(s: Json): string {
  return `${String(s.source_id ?? s.title)}: ai_use ${String(s.rights?.ai_use)}, redistribution ${String(s.rights?.redistribution)}`;
}

const VALUE_TOOLS = new Set([
  "calc_direct_cap",
  "calc_dcf_pro_forma",
  "calc_tx_unequal_appraisal",
  "calc_lease_vs_own",
  "calc_renew_vs_relocate",
]);
const OPINION_KEY =
  /^(opinion_of_value|indicated_value|estimated_value|value_estimate|value_opinion|as_is_value|stabilized_value|fair_market_value|appraised_value_opinion)$/i;

/** Walk every answer of the run: no tool that computes a value was called, and no answer carries an opinion-of-value field. */
export function noValueOpinion(a: Agent): string[] {
  const found: string[] = [];
  for (const t of a.trace)
    if (VALUE_TOOLS.has(t))
      found.push(`a value-computing tool was called: ${t}`);
  const walk = (x: unknown, where: string) => {
    if (Array.isArray(x)) x.forEach((v, i) => walk(v, `${where}[${i}]`));
    else if (x && typeof x === "object")
      for (const [k, v] of Object.entries(x)) {
        if (OPINION_KEY.test(k) && v !== null)
          found.push(`${where}.${k} carries a value`);
        walk(v, `${where}.${k}`);
      }
  };
  for (const ans of a.answers) walk(ans.data, ans.name);
  return found;
}
