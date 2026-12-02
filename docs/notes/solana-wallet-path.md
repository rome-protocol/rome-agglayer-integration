# The Solana wallet path

## What it is

A Solana wallet can use Solgate without an EVM wallet. It sends a token out of Rome to Ethereum, and it takes a deposit that arrived on Rome into its own SPL token account. Everything the wallet signs is a Solana v1 transaction (SIMD-0385). The wallet pays Solana fees, never Rome gas. The only things the wallet can sign are the steps that the API lists.

## Where the code is

| Path | What |
|---|---|
| `backend/src/routes/steps.ts` | The step types and the builders: `outSteps`, `inSteps`, `moveToWalletSteps`, `migrateStep`, `wrapperCreateSteps` |
| `backend/src/routes/receive.ts` | The Receive step: the claim and the move to the wallet as one transaction, and its account list |
| `backend/src/routes/index.ts` | The route service that picks the steps for a quote (`out`, `into`, `receive`, `moveToWallet`) |
| `backend/src/routes/accounts.ts` | Reads the token accounts at both ends of a step and stops a step that cannot work (Token-2022 states, with its switch) |
| `web/src/wallet/` | `solanaLane.ts` (through the Rome SDK), `signer.ts` (Wallet Standard), `oneSignature.ts` (the one-signature transaction), `receive.ts`, `fold.ts`, `walletRewrite.ts` (what the page accepts back from a wallet) |
| `web/src/steps/` | The stepper that runs the steps in order and checks `skipIf` before each |
| `web/src/app/rpc/solana/` | A same-origin forwarder to Solana's RPC for the page's reads and its `sendTransaction` |

## How it works

### The Rome address

A Solana wallet has an EVM address on Rome: the last 20 bytes of `keccak256(public key)`. The contracts use this rule (`AssetBook._derived`, `SplAdapterFactory.beginFromSolana`), and the Rome program derives the wallet's Rome account (a PDA) from the same key. When a Solana wallet is the receiver of a deposit on Ethereum, the depositor names this address as the destination.

### What the API builds

The API does not build or sign a Solana transaction. It returns **steps**. Each has a kind (`evm-tx`, `rome-call-from-solana`, `solana-instructions`, `solana-receive`), the call data, a plain label, a `oneTime` flag and a `skipIf` read that lets the page skip a step that is already done. A Solana wallet's steps are all one v1 transaction each, atomic, never relayed and never a Rome gas step. The page composes the transaction.

**Sending out** (`outSteps`), only the steps still needed:

1. `fund-move` (Solana instructions): move the SPL from the wallet's token account into its Rome account. For wrapped SOL the wallet first wraps the shortfall.
2. `grant-token`: the Helper's `approve_spl` for the token's wrapper (one time).
3. `grant-bridge`: the wrapper's `approve(adapter, max)` (one time).
4. `send`: `bridgeAsset(destination, recipient, amount, adapter, false, "0x")` on the Rome bridge. For a token that is set up as SPL the token argument is the adapter, and the amount is in the origin token's units (a whole number of SPL units, or the adapter refuses it).

**Taking a deposit.** Two ways, chosen by the switch `AGGLAYER_RECEIVE`:

- **Receive on** (Rubicon's setting). The wallet claims on Rome itself. The `solana-receive` step holds, in order: create the wallet's token account if missing, the Rome call `claimAsset` (the proof from the bridge service), and the Rome call `transfer_spl_to_signer` on the Helper (from the wallet's Rome account to its token account), plus the flat fee transfer if one is set. The claim's account list comes from the proxy (`rome_emulateCallAccounts`). The move's list is built in `moveAccounts`, because the proxy cannot list it before the claim has landed. The worst case measured fits 4,056 of 4,096 bytes and 34 of 64 accounts. If the claim is too big for one transaction (`wireBytesBound`), the steps are two approvals: the claim, then the account, the move and the fee. If preparing the one transaction fails, each call is its own approval (`fallback`).
- **Receive off** (the code's default). The worker's hot key claims into the wallet's Rome account. The wallet then signs `move-to-wallet` (`transfer_spl_to_signer`, with a `create-token-account` before it if needed). Nothing moves tokens into the Solana wallet without the wallet signing.

There is no automatic delivery into a Solana wallet in either mode. The optional auto-claim of deposits (`AGGLAYER_AUTOCLAIM_DEPOSITS`) applies only to deposits from Ethereum to an EVM wallet on Rome, and it claims on Rome only.

### How the wallet signs

`AGGLAYER_SOLANA_CALL_PATH` selects the path. The code's default is `two-signature`; `one-signature` must be set. **Rubicon runs `one-signature`**, with `AGGLAYER_SOLANA_WALLET_GUARDS` and `AGGLAYER_SOLANA_FOLD` on (`GET /v1/switches`).

- **Two signatures.** The Rome SDK asks the wallet to sign an authorization message (`solana:signMessage`) and then the transaction (`solana:signTransaction`). The SDK checks the signature against its own message and broadcasts its own message.
- **One signature.** The page builds a v1 transaction with one `DoTxUnsigned` instruction (tag 17) whose payload is an unsigned EIP-1559 call. It names no sender: Rome takes the sender from the Solana signer. The wallet signs the transaction only. The accounts come from `rome_emulateCallAccounts`, with the chain's treasure wallet added. The flat SOL fee (`AGGLAYER_FEE_LAMPORTS`, off when 0) can be one System Program transfer after the step's calls, so a failed call takes no fee. The two-signature path cannot carry it.

Wallets may rewrite a transaction before signing (they add Lighthouse assertions, reorder addresses, change the compute limit or fee). With `AGGLAYER_SOLANA_WALLET_GUARDS` off (it is on for Rubicon), the page accepts only the wallet's return that equals its own message. With it on, `walletRewrite.ts` accepts a return only when all of the following hold: the page's instructions are all there, unchanged, in order and together; every added instruction is a Lighthouse assertion (instruction 2 to 17) over accounts already in the message; Lighthouse is the only new address and is read-only; signer and writable flags are unchanged; the compute-unit limit is at most 1,400,000; the priority fee rose by at most 1,000,000 lamports; the wire is at most 4,096 bytes and 64 addresses; and there is exactly one signature, the payer's, that verifies over the returned message. The page then broadcasts the wallet's signed bytes. The Rome call hash is `keccak256(signature || index)`, where `index` is the instruction index of the call.

`AGGLAYER_SOLANA_FOLD` (one-signature path only, off by default, on for Rubicon) puts the steps that fit into one transaction (the top-up, the grants of a mint, a Move's token account). A fold that is refused before the wallet is asked falls back to the steps one by one.

## Roles and keys involved

- The user's Solana wallet: the only signer. Its key never leaves the wallet.
- The worker's hot key: sends the claim when Receive is off or for an EVM wallet's auto-claim; it holds Rome gas only ([app](app.md)).
- The API and the page hold no key of the user's wallet.

## Invariants and what fails closed

- A Solana step is atomic. If it does not fit one transaction the step is refused, not relayed or split silently.
- The page rebuilds nothing the wallet did not sign: with the guards on it broadcasts the signed bytes after the checks above; with them off it requires byte equality.
- The adapter's `burn` needs a whole number of SPL units; the API refuses an amount that is not a multiple of the token's scale.
- The Rome bridge pays a claim only to the destination address named in the leaf, which for a Solana wallet is its derived Rome address.
- The forwarder passes only the read methods and `sendTransaction` that the page needs, with limits per client.

## What to look at first

1. `walletRewrite.ts`: the list of accepted rewrites against what a hostile wallet or extension could add.
2. `receive.ts` `moveAccounts` and `receiveSteps`: the move's account list is built by us, and the fee transfer comes after the calls.
3. `oneSignature.ts`: the message layout, the compute limit and the hash index.
4. `outSteps`: that no step can pay a recipient or spender the user did not choose.
