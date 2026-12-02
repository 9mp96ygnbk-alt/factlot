// An in-memory stand-in for the hosted Worker's storage and meters, so a job can call the hosted
// report path (report_create, including the batch packet path with dry_run) with no network.
// It mirrors the fixtures deploy/cloudflare/src/reports.test.ts builds; nothing here is live.
import {
  RateLimiterObject,
  objectMeter,
  type CounterStore,
  type DurableObjectNamespaceLike,
} from "../../../deploy/cloudflare/src/limiter.ts";
import {
  runReport,
  type ReportCaller,
} from "../../../deploy/cloudflare/src/reports.ts";
import type {
  Env,
  KV,
  RateLimit,
} from "../../../deploy/cloudflare/src/types.ts";

class MemoryKV implements KV {
  readonly data = new Map<string, { value: string | ArrayBuffer }>();
  async get(k: string) {
    const v = this.data.get(k)?.value;
    return typeof v === "string" ? v : null;
  }
  async put(k: string, value: string | ArrayBuffer) {
    this.data.set(k, { value });
  }
  async delete(k: string) {
    this.data.delete(k);
  }
  async getWithMetadata(k: string) {
    const e = this.data.get(k);
    return {
      value: e && typeof e.value !== "string" ? e.value : null,
      metadata: null,
    };
  }
}

class OpenLimit implements RateLimit {
  async limit() {
    return { success: true };
  }
  async peek() {
    return { success: true };
  }
}

class MemoryStore implements CounterStore {
  readonly counts = new Map<string, number>();
  readonly claims = new Map<string, string>();
  readonly meta = new Map<string, string>();
  getCount(w: string) {
    return this.counts.get(w) ?? 0;
  }
  setCount(w: string, n: number) {
    this.counts.set(w, n);
  }
  pruneBefore() {}
  getClaim(n: string) {
    return this.claims.get(n);
  }
  setClaim(n: string, v: string) {
    if (!this.claims.has(n)) this.claims.set(n, v);
  }
  addUsage() {}
  readUsage() {
    return [];
  }
  pruneUsageBefore() {}
  getMeta(n: string) {
    return this.meta.get(n);
  }
  setMeta(n: string, v: string) {
    this.meta.set(n, v);
  }
  deleteMeta(n: string) {
    this.meta.delete(n);
  }
  size() {
    return this.counts.size + this.claims.size + this.meta.size;
  }
  clearClaims() {
    this.claims.clear();
  }
  reset() {}
}

export interface HostedReports {
  /** report_create on the hosted path, as a Pro caller in a fresh in-memory account. */
  report(request: unknown): Promise<{
    ok: boolean;
    status: number;
    body: Record<string, unknown>;
  }>;
}

const NOW = Date.UTC(2026, 10, 26, 12, 0, 0);

export function hostedReports(subject = "sub:stakeholder-job"): HostedReports {
  const objects = new Map<string, RateLimiterObject>();
  const ns: DurableObjectNamespaceLike = {
    idFromName: (n) => n,
    get: (id) => ({
      fetch: (input: string, init?: RequestInit) => {
        let o = objects.get(String(id));
        if (!o) {
          o = new RateLimiterObject(
            {
              storage: {
                sql: {
                  exec() {
                    throw new Error("memory store");
                  },
                },
                getAlarm: async () => null,
                setAlarm: async () => {},
                deleteAll: async () => {},
              },
            },
            {},
            { store: new MemoryStore(), now: () => NOW },
          );
          objects.set(String(id), o);
        }
        return o.fetch(new Request(input, init));
      },
    }),
  };
  const env = {
    KEYS: new MemoryKV(),
    REPORTS_ENABLED: "true",
    RL_ANON: new OpenLimit(),
    RL_CLAIM: new OpenLimit(),
    METER: objectMeter(ns),
  } as unknown as Env;
  const caller: ReportCaller = {
    tier: "pro",
    auditFull: true,
    subject: async () => subject,
  };
  return {
    async report(request) {
      const out = await runReport(env, caller, request, {
        apiBase: "https://api.factlot.test",
        now: () => NOW,
      });
      return {
        ok: out.ok,
        status: "status" in out ? Number(out.status) : 200,
        body: out.body as Record<string, unknown>,
      };
    },
  };
}
