# backend/

The Solgate API (Fastify, Postgres, Redis) and the claim worker. What they do, their roles and what fails closed: [docs/notes/app.md](../docs/notes/app.md). The API contract: [docs/openapi](../docs/openapi) and the spec the server serves.

The API signs and sends nothing for a user: it quotes, lists the steps a wallet signs, and tracks transfers. The worker records deposits, follows each transfer through its stages, and sends the claims the app is allowed to send with a hot key that holds Rome gas only.

## Layout

| Directory | What |
| --- | --- |
| `src/api/` | The read API and its logic: tokens, chains, quotes, balances, transfers, messages, token setup, the OpenAPI spec (`openapi/`) |
| `src/aggkit/` | Client for AggKit's bridge service, with a timeout and a small retry |
| `src/routes/` | One step builder per direction (out, in, wrapper create, move to wallet), and the chain reads that decide which steps to skip |
| `src/transfers/` | The transfer record per send: the store (insert once per deposit, forward-only status, history, worker queue) and its Redis status copy |
| `src/db/` | Postgres pool, migrations, Redis cache helper, health check |
| `src/worker/` | The claim worker |
| `src/config.ts` | Every setting, read from the environment; the service refuses to start on a bad or missing required value |

## Settings

`.env.example` lists every setting by name, with a comment for each. Values come from the host's environment, never from the repository. Which Rome chain a deployment serves is a setting (`ROME_CHAIN_ID`, `AGGLAYER_ROME_NETWORK_ID`), and the chain's public facts are read from a registry (`REGISTRY_REF`, `REGISTRY_CHAIN_DIR` and credentials for it). The secrets and the per-chain switch are in `AGGLAYER_CHAINS_JSON`, one entry per network id. A chain with a registry record is listed only when its entry says `"enabled": true`.

Features are behind switches (`AGGLAYER_*`, default off, only the exact value `true` turns one on). The API publishes them at `GET /v1/switches`, and the web app reads them on every page load. They are listed in [docs/notes/app.md](../docs/notes/app.md).

## Data

The `transfers` table has a unique `(origin_network, deposit_count)`, so a replayed deposit is a no-op, and a status only moves forward: `sent`, `certified`, `settled`, `ready_to_claim`, `claimed`, `received`. The worker is the only writer of stages.

## Commands

```
pnpm --filter @solgate/backend typecheck
pnpm --filter @solgate/backend build
pnpm --filter @solgate/backend test
pnpm --filter @solgate/backend migrate [up|down]
pnpm --filter @solgate/backend start      # the API
pnpm --filter @solgate/backend worker     # the claim worker
```

The tests that use the data layer run only when `TEST_DATABASE_URL` (Postgres 17) and `TEST_REDIS_URL` (Redis 7) are set; otherwise they skip.

## Worker

A tick reads each open status through a partial index (a bounded batch, a deadline per tick), asks AggKit's bridge service and the destination chain, and moves the row forward. It exposes `/metrics`. The API's `/readyz` carries the readiness verdict.
