/**
 * Who is calling fact_package_send, for the Record. A package is real only when the caller has a
 * FactLot account key, so every real package traces to an accountable account. This gives the
 * Record a stable account id and never the key:
 *
 *   paid key (and a paid OAuth connection): a hash of the subscription, shared by its keys
 *   free key (email-confirmed): a hash of the address's salted email hash, kept across key rotation
 *   guest key (and a connection signed in with one): no account. A guest is someone outside the
 *     subscription (a reviewer), so nothing they send may count as the subscription's reliance.
 *   anything else (no key, a free OAuth connection that shares a meter by address): no account
 */
import {
  hashKey,
  isLiveKey,
  meterSubject,
  validActingFor,
  type KeyRecord,
} from "./keys.ts";
import type { KV } from "./types.ts";
import type { PaidCaller } from "./router.ts";

export async function exchangeAccountId(
  paid: PaidCaller | undefined,
  freeKey: { email_hash: string } | undefined,
): Promise<string | undefined> {
  if (paid?.record.guest) return undefined;
  if (paid?.active)
    return `acct_${(await hashKey(`exchange:${meterSubject(paid.record, paid.hash)}`)).slice(0, 32)}`;
  if (freeKey)
    return `acct_free_${(await hashKey(`exchange:${freeKey.email_hash}`)).slice(0, 32)}`;
  return undefined;
}

/** Why a call with this caller is sent in test mode, when the reason is the key itself. */
export function exchangeTestReason(
  paid: PaidCaller | undefined,
): string | undefined {
  return paid?.record.guest
    ? "the call came with a guest key (a key given to someone outside the subscription, such as a reviewer), and a full FactLot account key (a paid fl_live_ key or an email-verified fl_free_ key) is needed to send for real; a guest key sends test packages only"
    : undefined;
}

/**
 * Who the key acts for, when the key is marked (keys.ts acting_for): its organisation and role,
 * read from the key's own record, never from the request. A guest key and a key that is not active
 * give none; a key without the mark gives none.
 *
 * An OAuth connection (`oauth` given) stands for the subscription, and `paid` is then its newest
 * key, which may be a different key from the one the person signed in with. Such a connection
 * carries a mark only from the key the grant was signed in with (`oauth.signInKey`), while that key
 * is live (not rotated, not revoked), not a guest's, and still marked; never another key's mark.
 */
export function exchangeActingFor(
  paid: PaidCaller | undefined,
  oauth?: { signInKey?: { record: KeyRecord } },
): { organisation: string; role: string } | undefined {
  if (!paid?.active || paid.record.guest) return undefined;
  if (oauth !== undefined) {
    const signedIn = oauth.signInKey?.record;
    if (!signedIn || signedIn.guest || !isLiveKey(signedIn)) return undefined;
    return validActingFor(signedIn.acting_for);
  }
  return validActingFor(paid.record.acting_for);
}

/** Per package id, who the sending key acted for (KV `actingfor:<package id>`, no key and no private detail). */
export function actingForStore(kv: KV) {
  const k = (id: string) => `actingfor:${id}`;
  return {
    async put(id: string, v: { organisation: string; role: string }) {
      await kv.put(k(id), JSON.stringify(v));
    },
    async get(id: string) {
      if (!/^[0-9a-f-]{36}$/.test(id)) return undefined;
      const raw = await kv.get(k(id));
      if (!raw) return undefined;
      try {
        return validActingFor(JSON.parse(raw));
      } catch {
        return undefined;
      }
    },
  };
}
