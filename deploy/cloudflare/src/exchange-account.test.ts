// Which callers may send a package for real: only a full FactLot account key (paid fl_live_ or
// email-verified fl_free_). A guest key, a connection without an account key and an anonymous
// caller send in test mode, and the answer's reason says a full account key is needed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  exchangeAccountId,
  exchangeActingFor,
  exchangeTestReason,
} from "./exchange-account.ts";
import { validActingFor } from "./keys.ts";
import type { PaidCaller } from "./router.ts";

const paid = (over: Record<string, unknown> = {}, active = true): PaidCaller =>
  ({
    hash: "a".repeat(64),
    active,
    record: { subscription: "sub_1", plan: "pro", ...over },
  }) as unknown as PaidCaller;

describe("exchange account: who can send for real", () => {
  it("a paid key is an account", async () => {
    assert.match((await exchangeAccountId(paid(), undefined))!, /^acct_/);
    assert.equal(exchangeTestReason(paid()), undefined);
  });

  it("an email-verified free key is an account", async () => {
    const id = await exchangeAccountId(undefined, {
      email_hash: "e".repeat(64),
    });
    assert.match(id!, /^acct_free_/);
  });

  it("a guest key is not, and the reason names the full account key", async () => {
    const guest = paid({ guest: true });
    assert.equal(await exchangeAccountId(guest, undefined), undefined);
    const reason = exchangeTestReason(guest)!;
    assert.match(reason, /guest key/);
    assert.match(reason, /full FactLot account key/);
  });

  it("a guest key does not become an account through a free key either", async () => {
    // A guest key is checked first: it never takes the free-key path.
    assert.equal(
      await exchangeAccountId(paid({ guest: true }), {
        email_hash: "e".repeat(64),
      }),
      undefined,
    );
  });

  it("an inactive paid key, no key, and a free OAuth connection (no key, no account) are not accounts", async () => {
    assert.equal(
      await exchangeAccountId(paid({}, false), undefined),
      undefined,
    );
    assert.equal(await exchangeAccountId(undefined, undefined), undefined);
    assert.equal(exchangeTestReason(undefined), undefined);
  });
});

describe("the acting_for mark: what a key record may hold", () => {
  it("refuses control, format and line or paragraph separator characters (Unicode Cc, Cf, Zl, Zp)", () => {
    for (const ch of [
      "\u0000",
      "\t",
      "\u007f",
      "\u0085",
      "\u009b",
      "\u200b",
      "\u200e",
      "\u202e",
      "\u2066",
      "\ufeff",
      "\u2028",
      "\u2029",
    ])
      assert.equal(
        validActingFor({ organisation: `Acme${ch}Corp`, role: "broker" }),
        undefined,
        `U+${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
      );
  });

  it("still accepts ordinary names, accented letters included", () => {
    for (const organisation of [
      "Agent Services Co",
      "Caf\u00e9 Holdings S.A.",
      "O'Neil & Sons, LLC",
    ])
      assert.deepEqual(validActingFor({ organisation, role: "broker" }), {
        organisation,
        role: "broker",
      });
  });

  it("an OAuth caller with no sign-in key gets no mark, even when the newest key is marked", () => {
    const MARK = { organisation: "Agent Services Co", role: "broker" };
    assert.deepEqual(exchangeActingFor(paid({ acting_for: MARK })), MARK);
    assert.equal(exchangeActingFor(paid({ acting_for: MARK }), {}), undefined);
    assert.deepEqual(
      exchangeActingFor(paid(), {
        signInKey: { record: { acting_for: MARK } as never },
      }),
      MARK,
    );
    assert.equal(
      exchangeActingFor(paid(), {
        signInKey: { record: { acting_for: MARK, revoked_at: "x" } as never },
      }),
      undefined,
    );
  });
});
