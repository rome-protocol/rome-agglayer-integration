# web/

The Solgate app: a Next.js (App Router) site. It talks to `backend/` and to wallets. How it fits with the rest: [docs/notes/app.md](../docs/notes/app.md) and [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).

| Directory | What |
| --- | --- |
| `src/app/` | The app shell and the bridge form's logic, the feature switches, the token and chain lists, the Solana RPC forwarder (`/rpc/solana`) |
| `src/wallet/` | One EVM wallet and one Solana wallet at once, the signing code (through `rome-sdk-ts`) and balance reads |
| `src/steps/`, `src/claim/`, `src/status/` | The signature stepper, the user-paid claim on the destination chain, the status page |
| `src/newscreens/` | The screens of the app: the bridge form, Claim, Activity, Tokens, Messages, the pickers and dialogs |
| `src/addtoken/`, `src/setup/` | Adding a token, setting up a token's adapter |
| `src/bridge/`, `src/history/`, `src/guide/` | Amount and quote logic, the transfer history, the in-app guide |
| `src/chains/` | Empty (a placeholder file) |
| `src/messages/` | The messages screens |
| `src/errors/`, `src/report/` | The error table and the Report button |
| `src/middleware.ts`, `src/app/csp.ts` | The enforcing Content-Security-Policy, made per request with a nonce |
| `src/probe/` | A sign-only wallet probe page (it asks a wallet to sign, never send); `pnpm probe:build` bundles it |
| `src/legal/` | Terms and risk pages |

## Commands

```
pnpm --filter @solgate/web dev
pnpm --filter @solgate/web typecheck
pnpm --filter @solgate/web build
pnpm --filter @solgate/web test
pnpm --filter @solgate/web test:browser   # Playwright, needs a running app
```

`.env.example` lists the settings. `NEXT_PUBLIC_*` values are built into the page. The feature switches are served by the backend and read on every page load; they are listed in [docs/notes/app.md](../docs/notes/app.md). The first page carries no wallet or chain library: those are imported on demand after a wallet connects, and `src/app/bundle.test.ts` checks the static import graph.
