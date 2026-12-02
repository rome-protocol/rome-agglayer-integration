# Trust model

## What it is

Who can do what in Solgate, what Solgate never holds, and what it relies on. Roles are read on chain on 2026-12-01 unless a line says it comes from the code.

## The base: AggLayer, and what Solgate adds on Rubicon

**On the Ethereum side**, the bridge, global exit root manager and rollup manager are Polygon's, unchanged. Rubicon is a sovereign chain whose certificates are settled on Ethereum by AggLayer with a pessimistic proof: the proof checks Rubicon's claimed exits and imports against per-token balances, so Rubicon cannot take more of a token out through Ethereum's bridge than was bridged in. That bound is what protects the tokens that Ethereum's bridge holds. Within it, the state of Rubicon's own bridge depends on its certificate signers (2 of 3) and on the roles below.

**On Rubicon**, the bridge and the global exit root manager are Polygon's contracts, deployed unchanged, but Solgate adds code that holds roles in the bridge and that the bridge calls:

- The `AssetBook` is the bridge's `bridgeManager`. It maps tokens, can remap a token (`cutover`) and can hand the role to a successor book (`setBridgeManager`).
- The bridge mints and burns a bridged token through the adapter's code (`mint`, `burn` and the escrow). The `SplAdapterFactory` makes the adapters, and the book maps only what the factory made.
- These depend on the Rome EVM program on Solana, its precompiles and Rome's SPL wrapper factory (E1), which the adapter, factory and reader call.

So, on Rubicon, Solgate adds the adapter, the book and the factory to the trust a user places in the bridge. Their roles are listed below. A bug in them can affect what the bridge pays or burns on Rubicon; it cannot make Ethereum's bridge release more than the pessimistic proof allows.

Solgate's contracts change one thing about a token: the token that the Rubicon bridge mints and burns for a foreign ERC-20 is an adapter that controls a real SPL mint, instead of a bridge-made ERC-20.

**On X Layer and Katana**, Solgate deploys no contract and holds no role. The app reads those chains' bridges and bridge services and builds the user's own transactions; the user claims there with their own wallet.

## Who can do what

| Who | Can | Cannot |
|---|---|---|
| **User** | Sign their own deposits, sends and claims. Claim a deposit that is addressed to them | Move another user's tokens |
| **Timelock** (owner of `SplAdapterFactory` and `AssetBook`, owner of the bridge's and global exit root manager's `ProxyAdmin`). Minimum delay 3,600 s. The Admin Safe proposes and executes, and both Safes can cancel | Upgrade the bridge and global exit root manager, change every parameter of the factory and the book, move the bridge-manager role to a successor book, add a writer, add a route, change the reader | Act before the delay has passed. The book's owner is fixed (it is an immutable) |
| **Admin Safe** (3 of 5), directly, with no delay | Unpause the bridge. As the bridge's `globalExitRootRemover`: remove global exit roots; call `unsetMultipleClaims` and `setMultipleClaims` (reopen or close claimed leaves); call `forceEmitDetailedClaimEvent`; and, only while the bridge is in the emergency state (which the pauser switches on), call `backwardLET` and `forwardLET` (rewrite the local exit tree) and `setLocalBalanceTree`. Propose and execute through the timelock | |
| **Fast Safe** (2 of 3), directly | Pause the bridge, cancel a timelock operation, and on the book refuse an origin or a mint. On the factory: switch open setup off, clear the origin attester, clear the verified values of an unmapped token | Unpause, open, set, map or upgrade anything |
| **Aggchain manager** of Rubicon's L1 rollup contract (a Safe, 3 of 5, on Ethereum) | Change the signer set and threshold of the certificate signers | |
| **Certificate signers** (3, threshold 2): the AggSender's key and two validators' keys, all held by Rome | Sign Rubicon's certificates | Settle a certificate that the pessimistic proof rejects |
| **AggOracle key** (one account, held by Rome) | Insert global exit roots into Rubicon's global exit root manager | Remove one. A root that is not in the L1 info tree stops AggKit's L2 global-exit-root sync with an error (it does not skip the block), and the Admin Safe, as the remover, can remove it (`docs/remove_ger_runbook.md` in AggKit, which the patch edits) |
| **Claim worker hot key** | Send claims on Rome, and, when their switches are on, `finish`, `metadata` and `ensurePassThrough`, all with value 0 and Rome gas only | Hold any role in a contract, redirect a claim (the bridge pays the leaf's destination), sign anything else |
| **Route setter** (none set on Rubicon) | Add an issuer route for an origin that has no canonical adapter ([contracts](contracts.md)) | Map a token |
| **Origin attester** (none set on Rubicon) | Confirm a token's name, symbol and decimals, once | Replace a confirmation |
| **Anyone** | Prepare an adapter (maps nothing), cancel an expired pending setup, create a mint's metadata once, record a Solana mint in the book, make an adapter's pass-through, claim any message or deposit | Map a token, or mint |

Powers the timelock and the Safes hold are the sovereign chain's administrative powers. They can change the code that holds users' tokens on Rubicon. The delay and the cancellers are the check on the timelock's powers; the Admin Safe's direct powers (unpause, remove a global exit root, reopen or close claims, and in the emergency state rewrite the local exit tree) have no delay.

Rome holds all three certificate-signer keys (the AggSender's and both validators') and the AggOracle key. Two of three signatures are needed. The checks on a certificate are therefore AggLayer's pessimistic proof and the exit-root guard that each signer runs ([aggkit](aggkit.md)).

## What Solgate never holds

- **User funds in a key or a service account.** No Solgate key or service account holds user funds. The bridge on Ethereum holds the locked tokens. On Rubicon, an adapter's escrow (an account owned by the adapter's code) holds tokens that users sent out until they are claimed back; it is part of the adapter's accounting (`circulating() * scale` never exceeds what the bridge booked) and nobody can withdraw from it except through a claim.
- **Native USDC across the bridge.** Rome's native coin cannot cross. The gas token the bridge knows has zero supply ([agglayer-sovereign-chain](agglayer-sovereign-chain.md)), and the bridge's native balance is 0.
- **Any user key.** The app and the API sign nothing for a user. The hot key can only claim, and a claim pays the leaf's destination.
- **A role in the bridge for the worker.** The worker's keys hold Rome gas and no authority.

## What fails closed

- A token that the book has not recorded as copied out is not listed or sent by the app in book mode.
- A route that the owner or the refuser sets to not carried stops new claims of that token (the adapter's `mint` checks the route). A send is not blocked (`burn` reads no book).
- A mint that the reader cannot read or fully walk is never "copied out".
- A setup is closed to everyone but the owner while `openSetup` is false (the Rubicon value).
- A certificate that Rubicon's bridge does not back is neither sent nor signed. The exit-root guard is on for the AggSender and for both validators on Rubicon ([aggkit](aggkit.md)).
- The bridge's `deployWrappedTokenAndRemap` is out of reach for the book and the factory, and wrapped-token upgrades are off (proxied-tokens manager `0xff..ff`).

## What Solgate relies on and does not contain

- Polygon's bridge, global exit root manager, rollup manager, and AggLayer's proofs.
- The Solana RPC providers and Rome's node that the signers' guard reads go through, by a vote ([aggkit](aggkit.md#what-a-signer-trusts-for-romes-bridge-state)).
- The Rome EVM program on Solana and its precompiles (Helper, SPL cached, CPI, System), which the adapter, factory and reader call. The tests here use mocks of them.
- Rome's SPL wrapper factory (E1) and its wrappers, in the public `rome-solidity` repository. The adapter lets only a registration of its own mint pass, and the book reads E1's wrapper kind.
- Solana's Token and Token-2022 programs and the Metaplex Token Metadata program.
- The Safe 1.4.1 contracts and OpenZeppelin `TimelockController` 5.1.0 (committed as compiled artifacts in `contracts/lib`).

## What to look at first

1. The role table above against the chain: `bridgeManager`, the `ProxyAdmin` owner, the timelock's roles, the pausers and the remover.
2. Whether the Admin Safe's direct powers are acceptable without a delay: unpause, remove roots, `unsetMultipleClaims` and `setMultipleClaims`, `forceEmitDetailedClaimEvent`, and in the emergency state `backwardLET`, `forwardLET` and `setLocalBalanceTree`.
3. `SplAdapter.mint` and `burn`: that the bridge is the only caller, and the escrow accounting.
4. `claimer.ts`: that the hot key's provider cannot sign anything else ([app](app.md)).
5. The single AggOracle key: what a wrong root can do, and who can remove it.
6. What each signer trusts for Rome's bridge state: the guard's reads are answered by a relay that takes a vote ([aggkit](aggkit.md#what-a-signer-trusts-for-romes-bridge-state)).
