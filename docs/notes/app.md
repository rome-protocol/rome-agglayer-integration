# The app: backend, worker and web

## What it is

The app is what users see and what moves a transfer along. It has three parts, in `backend/` and `web/`:

- the **API** (`backend/src/server.ts`), which quotes, lists the steps to sign, and tracks transfers;
- the **worker** (`backend/src/worker/main.ts`), which records deposits, follows each transfer through its stages, and sends the claims on Rome that the app is allowed to send;
- the **web app** (`web/`), which asks the user's wallets to sign.

The app never holds user funds. The API signs and sends nothing for a user: it hands out transactions to sign. The contracts and the bridge decide what moves; the app does not.

## Where the code is

| Path | What |
|---|---|
| `backend/src/app.ts`, `server.ts`, `config.ts` | The Fastify app, the process entry, and every setting (all from the environment) |
| `backend/src/api/` | The routes and their logic: quotes, tokens, chains, transfers, messages, setup |
| `backend/src/routes/` | The step builders (`steps.ts`, `receive.ts`, `index.ts`), chain reads, token-account checks |
| `backend/src/transfers/`, `db/` | The transfer store (Postgres) and the cache (Redis), migrations |
| `backend/src/worker/` | The worker: `index.ts` (the stage loop), `claimer.ts` (the hot key), `recorder.ts`, `autoclaim.ts`, `messageclaims.ts`, `finisher.ts`, `attester.ts`, `rent.ts` |
| `backend/src/aggkit/client.ts` | The client of AggKit's bridge service |
| `web/src/` | The Next.js app: `newscreens/` (where the screens live), `app/` (the app shell, the switches, the forwarder), `wallet/`, `steps/`, `claim/`, `messages/`, `addtoken/`, `setup/`, `history/`, `status/`, `report/`, `bridge/`, `errors/`, `guide/`, `legal/`, `probe/` (a sign-only wallet probe page). `chains/` is empty |

Monitoring processes are not part of this repository.

## How it works

### API

State lives in Postgres (transfers, added tokens, logos, scan positions) and Redis (a read-through cache; a Redis failure never fails a request). The API reads facts about the chain and the token list from a registry that is configured by the deployment (the addresses of the bridge, the chain's node, the token catalog) and checks them at start. In book mode it lists and sends only tokens that the asset book records as copied out.

| Routes | What |
|---|---|
| `GET /healthz`, `/v1/ready`, `/readyz`, `/v1/switches` | Liveness, readiness, and the feature switches as a program may read them |
| `GET /v1/openapi.json`, `/v1/openapi.yaml`, `/v1/llms.txt`, `/llms.txt` | The API's own description and a short guide for programs (switch `AGGLAYER_AGENT_ACCESS`) |
| `GET /v1/tokens`, `/v1/tokens/mint`, `/origin`, `/info`, `POST /v1/tokens/added` | The token list and one token's facts |
| `GET /v1/chains`, `/v1/logos/...`, `/v1/token-json/:adapter` | Chains, logos, and the JSON that a token's Metaplex metadata uri points to |
| `GET /v1/setup/steps`, `/v1/setup/mine`, `/v1/rome/tokens`, `/v1/rome/copy` | Adding a token: the steps and the state of a setup |
| `GET /v1/quote`, `/v1/balances`, `/v1/route` | The exact steps to sign for a send or a claim, balances, and the single-purpose routes (wrapper create, move to wallet) |
| `POST /v1/transfers`, `GET /v1/transfers`, `/v1/transfers/:id`, `/:id/claim`, `POST /v1/receive/fallback` | Record a deposit by its transaction, list and follow transfers, and the claim step |
| `/v1/messages...` | Messages ([messages](messages.md)): record, list, one message, its proof and claim, `/v1/messages/claims`, `/v1/messages/send`, `/v1/messages/code` (what an address's code says) and `/v1/messages/openapi.yaml` |

The API also reads the bridge service's `/claim-fee-estimate` and `/bridge-fee-estimate` (`backend/src/aggkit/client.ts`) to price a claim and a send. The routes that record, read transfers or take messages are rate limited per client address. A record call reads the transaction's receipt from the chain and takes the amounts and destination from the bridge's own event, never from the request. A deposit that is already recorded is returned again (`created: false`).

### Worker

One tick loop is the only writer of a transfer's stage:

`sent -> certified -> settled -> ready_to_claim -> claimed -> received`

It asks AggKit's bridge service and the destination chain what happened and moves a row as far as the facts allow. The recorder reads the bridge events of Rome and the other chains in bounded steps, so a deposit the page never recorded still gets a row. A deposit to another chain is claimed there by the user.

**The hot key** (`claimer.ts`). The worker's key holds Rome gas and no authority. It is read from a file (`CLAIM_WORKER_KEY_PATH`). Its signing provider refuses everything except these calls, each with value 0 (the provider also has a filter for `ensurePassThrough()` to a canonical adapter, which the worker here never enables: the token-account repair that would enable it is not in this repository):

- `claimAsset` or `claimMessage` to the Rome bridge. The provider allows both, because a leaf is claimed by the function of its type, but the worker never sends a `claimMessage` from the hot key: a message is claimed only from a receiver's own claim key (below);
- `finish(uint32,address)` on the factory, when the setup-by-Solgate switch or the Solana setup relay is on;
- `metadata(...)` on the factory, when setup by Solgate is on;

Any `eth_sign*`, `personal_*` or `wallet_*` method is refused. A call is simulated first, so a stale proof costs no gas. Claims have an optional cap on gas and max fee. The bridge pays a claim only to the destination named in the leaf, so the key can only deliver what a user deposited. The key's gas is the only cost it can incur.

**Auto-claim of deposits** (`AGGLAYER_AUTOCLAIM_DEPOSITS`). With the switch on, the worker claims, from the hot key, a token deposit from Ethereum to an **EVM** wallet on Rome as soon as it is claimable, if the guards pass (a dust floor in dollars, per-hour, per-day and per-recipient caps, gas caps). A deposit it does not take waits for its owner. It never applies to a Solana wallet, and it never delivers into a Solana token account.

**Message auto-claim** (`AGGLAYER_MESSAGE_AUTOCLAIM`). The worker claims a message for a receiver the deployment lists, from that receiver's own claim key, which its owner funds. The worker never sends a `claimMessage` from the hot key. See [messages](messages.md).

**Other duties.** `finisher.ts` sends `metadata` and `finish` for a setup that a user began, and `attester.ts` sends `verifyOrigin` from its own key (the `factoryV6` switch; see the note on the factory's name below). Both are off unless their switches are set. `rent.ts` compares the mint and metadata rent the factory pays with Solana's current minimum and says so; it writes nothing.

### Switches

`config.ts` reads every switch from the environment. A switch is a boolean that is off unless it is set to exactly `true` (the flat fee is off when its amount is 0). Three take a value: `AGGLAYER_SOLANA_CALL_PATH` (`two-signature`, the default, or `one-signature`), `AGGLAYER_THEME`, and the list of networks that Messages offers. `AGGLAYER_SCREENS` is no longer read: `GET /v1/switches` always answers `"screens": "new"`. `GET /v1/switches` (public at `https://solgate.romeprotocol.xyz/v1/switches`) publishes the live values. A new switch deploys off and is turned on on its own.

**The security-relevant switches and their value on Rubicon** (read from `/v1/switches` on 2026-12-02):

| Switch (`/v1/switches` key; environment name) | Rubicon | What it does when on |
|---|---|---|
| `solanaCallPath` (`AGGLAYER_SOLANA_CALL_PATH`) | `one-signature` | A Solana wallet signs one v1 transaction instead of an authorization message and a transaction |
| `solanaWalletGuards` (`AGGLAYER_SOLANA_WALLET_GUARDS`) | ON | The page accepts a wallet's rewrite of the transaction only on the list in [solana-wallet-path](solana-wallet-path.md) |
| `solanaWalletFixes` (`AGGLAYER_SOLANA_WALLET_FIXES`) | ON | A fresh blockhash only after the first transaction was looked up and never seen; closes the wrapped-SOL account the action's own wrap emptied |
| `solanaFold` (`AGGLAYER_SOLANA_FOLD`) | ON | The steps that fit go into one Solana transaction |
| `receive` (`AGGLAYER_RECEIVE`) | ON | A Solana wallet claims on Rome itself and takes the tokens in one transaction |
| `autoClaimDeposits` (`AGGLAYER_AUTOCLAIM_DEPOSITS`) | ON | The worker claims, from the hot key, a deposit to an EVM wallet on Rome, within the guards |
| `messages` (`AGGLAYER_MESSAGES`), `messagesSolanaWallet` (`AGGLAYER_MESSAGES_SOLANA_WALLET`) | ON | Messages, and a Solana wallet's messages |
| `assetBook` (`AGGLAYER_ASSET_BOOK`) | ON | Book mode: the app lists and sends only what the book records as copied out |
| `factoryV6` (`AGGLAYER_FACTORY_V6`) | ON | The app calls the factory with the four-argument `metadata(originNetwork, originToken, metadataAccount, bump)` ABI and `begin` carrying the SPL decimals. The factory deployed on Rubicon is v8, which keeps this ABI; the switch's name is older than the factory |
| `claimGuards` (`AGGLAYER_CLAIM_GUARDS`) | ON | A token whose book route is not open is refused at the quote and gets no claim step (409 `token_stopped`) |
| `inbound`, `outbound` (`AGGLAYER_INBOUND_ENABLED`, `AGGLAYER_OUTBOUND_ENABLED`) | ON | The recorder and the routes of each direction |
| `foreignSpl` (`AGGLAYER_FOREIGN_SPL_ENABLED`) | ON | Foreign tokens as SPL: the state is reported so that it can be read live; the worker no longer sets tokens up |

**Off on Rubicon:**

| Switch | What it does when on |
|---|---|
| `AGGLAYER_OPEN_LISTING` | Drops the verified-token condition on what Solgate lists; the book still decides |
| `SETUP_BY_SOLGATE` | The worker names and finishes every setup a user began |
| `AGGLAYER_SOLANA_SETUP_RELAY` | The worker finishes a setup begun by a Solana wallet, paid from the setup fee in SOL |
| `AGGLAYER_BRIDGE_LINKS` (and `AGGLAYER_CLAIM_HASH_WINDOW_SECONDS`) | A link can fill the Bridge form; it sends nothing |
| `AGGLAYER_MESSAGE_AUTOCLAIM` | The worker claims messages for listed receivers |
| `AGGLAYER_TOKEN2022_OUT` | Token-2022 mints are carried, with account-level checks at the ends of a step |
| `AGGLAYER_ATA_REPAIR` | The service makes a token account that someone blocked by sending it lamports. The code that reads the paying key is not in this repository, so turning it on here repairs nothing |
| `AGGLAYER_FEE_LAMPORTS` | A flat SOL fee in a Solana wallet's send step |

The other switches (display and listing features such as the tokens page, the picker layout, list paging and activity filters, which are ON) are described in the comments of `Switches` in `config.ts`.

### Web

A Next.js app with one screen and tabs (Bridge, Claim, Activity, Add token, Tokens, Messages). It connects one EVM wallet and one Solana wallet at once. It asks the API for the steps and runs them in order through the stepper (`steps/run.ts`), checking each step's `skipIf` read first. It sets a Content-Security-Policy with a nonce per request (`middleware.ts`). A same-origin forwarder passes the page's Solana reads and `sendTransaction` to a keyed Solana endpoint, with limits per client. The user never gives the page a key.

## Roles and keys involved

| Key | Held by | Can sign |
|---|---|---|
| Hot key | Worker | The calls above, value 0, Rome gas only |
| Origin attester key | Worker (factory v6 only) | `verifyOrigin` and nothing else |
| Receiver claim keys | Their owners, used by the worker | `claimMessage` for that receiver |
| Solana service key | Token-account repair only (the code that reads it is not in this repository) | The Associated Token Account program's create, paid in SOL |
| User wallets | Users | Everything a user does |

## Invariants and what fails closed

- The API signs and sends nothing for a user.
- A claim cannot be redirected: it pays the leaf's destination.
- The hot key's provider throws on any other target, selector or value, and on any signing method.
- A key without a key file, or with missing settings, leaves the worker off and logs why.
- A step whose chain reads fail is a 503, never a quote that is cached as "not ready".
- A switch that is off leaves every answer as it was; the routes of a feature that is off are not served.

## What to look at first

1. `worker/claimer.ts`: the provider's filters (`assertClaim`, `assertFinish`, `assertName`, `assertPassThrough`) and the gas caps.
2. `worker/autoclaim.ts`: the scope checks and caps, and that a Solana wallet is out of scope.
3. `api/record.ts`: that amounts and destinations come from the receipt.
4. `routes/steps.ts` and `routes/receive.ts`: what each step can do ([solana-wallet-path](solana-wallet-path.md)).
5. `config.ts`: the switches and their defaults.
