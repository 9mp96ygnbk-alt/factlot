# The record bridge (edge function `registry`)

This is the record's side of the one-store link (docs/ONE-STORE-MAPPING.md). It runs on the record's Supabase
project as the edge function `registry` and exposes the record's `api.*` read functions over HTTPS to the registry
Worker (`deploy/registry/src/record.ts`).

- `registry/handler.ts` is the whole request handler: token check (only an agent of kind `factlot_registry`),
  a fixed list of operations, argument checks, and nothing that writes.
- The deployed function's `index.ts` imports `handler.ts` from this repository at a pinned commit, so what runs is
  exactly the reviewed file. To change the bridge: change `handler.ts` here, merge, then redeploy the function with
  the new commit in its import line.
- Deploy with JWT checking off: the application token is the credential, as for the `exchange` function.

The registry Worker reaches it through `RECORD_BRIDGE_URL` and the secret `RECORD_BRIDGE_TOKEN`
(`deploy/registry/wrangler.jsonc`).
