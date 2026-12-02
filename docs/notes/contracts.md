# Contracts

## What it is

Solidity 0.8.28 (Shanghai, optimizer 200, via-IR) in `contracts/src`. They run on Rome Rubicon, where the EVM runs on Solana and a contract can call Solana programs through precompiles. Together they make a bridged ERC-20 appear on Rubicon as a real SPL token that only the bridge can mint, and take it back.

| File | Role |
|---|---|
| `SplAdapterFactory.sol` | Makes the adapter and SPL mint of a foreign token, the token's wrapper and its mapping. Holds the setup rules and fees |
| `SplAdapter.sol` | One per foreign token. The token the bridge maps the foreign ERC-20 to. Mints SPL on a claim, moves SPL into escrow on a send. The mint's only authority |
| `SplPassThrough.sol` | A keyless account the adapter creates once. It carries a claim into a contract recipient and is empty again after the call |
| `AssetBook.sol` | Holds the bridge-manager role. Routes, canonical forms, one Rome token per Solana mint, issuer routes, refusals |
| `MintReader.sol` | Reads a Solana mint's raw bytes through the CPI precompile and classes it. No owner, no state |
| `MplMetadata.sol` | Library: the name and symbol rule and the Metaplex metadata instruction data |
| `RomeGasPlaceholder.sol` | The ERC-20 that Rubicon declares as its gas token on Ethereum. Zero supply for ever |
| `interfaces/` | The bridge functions used (`IBridgeBook`), the book, the reader, Rome's precompiles and wrapper (`IRomeSpl`) |

The tests in `contracts/test` use mocks for the bridge, Rome's precompiles and the wrapper (`test/mocks`), and the compiled bridge from `lib/agglayer-contracts` for the bridge-facing tests. `test-steps/` counts EVM steps per call (Rome charges per step).

## How a bridged ERC-20 becomes an SPL token

```mermaid
flowchart TD
  A["begin or prepare<br/>deploy SplAdapter, create the SPL mint"] --> B["finish<br/>register the wrapper, bind it, map the token"]
  B --> C["metadata<br/>create the Metaplex metadata"]
  B --> D["token is canonical in the book<br/>bridge mints and burns through the adapter"]
```

1. **Adapter and mint.** The factory deploys a `SplAdapter` and calls `createMint`. The adapter creates an SPL mint through the Helper precompile with its own PDA as the only mint authority and no freeze authority. Its PDA is funded with lamports from the caller's gas (`swap_gas_to_lamports`).
2. **Wrapper.** `finish` registers the mint with Rome's wrapper factory (E1, in the public `rome-solidity` repository) through the adapter, which only lets an `add_spl_token_by_authority` call for its own mint pass. The wrapper is Rome's ERC-20 view of the SPL mint. A wrapper that already exists for the mint is refused, never adopted. The wrapper's name and symbol must equal the Metaplex name rule (the origin name cut to 25 bytes plus ` (Rome)`, the symbol cut to 10 bytes).
3. **Mapping.** The factory calls the book's `map`, and the book calls the bridge's `setMultipleSovereignTokenAddress` with `isNotMintable = false`. From then on the bridge calls the adapter's `mint` on a claim and `burn` on a send. For ETH the book calls `setSovereignWETHAddress` (`finishEth`), so the bridge's WETH is the ETH adapter.
4. **Metadata.** `metadata` makes the Metaplex metadata once, through the adapter, which only lets a `CreateMetadataAccountV3` call pass.

Two setup paths exist. The owner path is `prepare` (open to anyone, maps nothing) then the owner's `finish(..., adapter, ..., cutover)`. The open path is `begin` then `finish(originNetwork, originToken)`. It runs only while `openSetup` is true, and a non-owner's `begin` must carry the name, symbol and decimals that the origin attester (or the owner) confirmed with `verifyOrigin`. On Rubicon `openSetup` is false and no origin attester is set (read on chain 2026-12-01), so the owner path is the one in use. The setup fee settings are zero.

## Claim and send

- `mint(to, value)` (bridge only): a zero value does nothing. Otherwise the book route of the token must be open. The SPL amount is `value / scale`, where `scale = 10^(origin decimals - SPL decimals)`. A sub-unit amount mints nothing. The amount must fit in a u64. The adapter first pays from its escrow, then mints the rest. A recipient with code gets the shortfall through the pass-through account and the wrapper's `transferFrom`. A recipient without code gets it minted into its own token account.
- `burn(account, value)` (bridge only): `value` must be a multiple of `scale`. The adapter moves the SPL amount from `account` into its own escrow with the wrapper's `transferFrom`. It reads no book, so a send is never blocked by a route.
- Invariant stated in the adapter: `circulating() * scale` never exceeds what the bridge booked. `circulating() = wrapper.totalSupply() - escrow()`.

## Solana-born tokens

The book's `record(mint)` (open to anyone) records the one Rome token of a Solana mint and its class. `MintReader.inspect` reads the mint and returns a class: `CopiedOut` (may be carried to other chains), `SolanaAndRomeOnly`, or `Refused`. Anything unknown fails closed: an unknown extension, a bad length or an unwalked byte gives `SolanaAndRomeOnly`. An unreadable account reverts `record`. A mint that an adapter made is never recorded as Solana-born (`evmBornKey`). A mint named by a refusal or an issuer route is blocked.

## Precompile calls

| Address | Used for |
|---|---|
| `0xff..09` Helper | `pda`, `pda_with_salt`, `create_and_init_mint`, `swap_gas_to_lamports` (adapter); `approve_spl`, `allowance_of`, `transfer_spl_to_signer` (the app's steps) |
| `0xff..05` SPL cached | `mint(to, amount, mint)` and `approve(spender, amount, mint)` (adapter, pass-through) |
| `0xff..08` CPI | `invoke` for Metaplex create and update metadata and a System Program transfer (the setup fee in lamports); `account_info` as a read in `MintReader` |
| `0xff..07` System program | PDA derivation in `MplMetadata` |

Every mutating call is a plain `CALL`, so the caller signs as its own PDA. The adapter and factory refuse to call a CPI address that has no code (a call to an empty address would succeed silently). `MintReader` returns "unreadable" in that case.

## Roles

| Who | Can |
|---|---|
| Bridge | Call `SplAdapter.mint` and `burn` |
| Timelock (owner of factory and book) | Every setter of the factory (fees, rents, `strictNames`, `uriBase`, `openSetup`, attester, expiry, `updateMetadata`, `finish`, `finishEth`, ownership); on the book `removeLegacy`, `setBridgeManager` (to a successor book only), `setWriter`, `setMintReader`, `setRouteSetter`, `setStrictNames` (on by default; with it on, a name with hidden blanks or edge spaces is refused), `setNamer`, `setRefuser`, `openOrigin`, `unblockMint`, `addIssuerRoute` |
| Route setter (none set on Rubicon: the book has no `RouteSetterSet` event) | `setIssuerRouteBy`: add an issuer route for an origin that has no canonical adapter and an open route, for a mint with no recorded wrapper, with its own nonces. The owner grants and revokes the role with `setRouteSetter` |
| Refuser (Fast Safe) | On the book, `refuseOrigin` and `refuseMint`. On the factory, switch `openSetup` off, clear the origin attester, `clearVerified`. It cannot open or set anything |
| Origin attester (none set) | `verifyOrigin` once per token |
| Issuer of a route | `revokeByIssuer` its own route |
| Anyone | `prepare`, `cancel` an expired pending setup, `metadata` (the caller pays rent; for a non-owner it needs a `uriBase`), `book.record`, `ensurePassThrough`, `sweepFees` (the coin goes only to the fee recipient) |

The book's owner is an immutable (the timelock). The factory's owner can move by a two-step transfer.

## Invariants and what fails closed

- Only the factory that made and finished an adapter can map it, and only for the key it was made for (`adapterInfo`). The book re-checks the adapter's own `origin()` immutables.
- The bridge's gas key is never mapped (`GasKey`). The factory acts only on the book's home network (`NotHome`).
- `map` retires the form it replaces (`isLegacy`, never canonical again). Replacing a form other than the bridge's default ERC-20 is refused while that form has supply, unless the owner passes `cutover`. An old WETH with supply blocks `setWeth`. `removeLegacy` works only at zero supply.
- `AssetBook.record` reverts on an unreadable read, and lowers a recorded mint to `Refused` on a wrong owner or an uninitialised mint. A class the book does not know becomes `SolanaAndRomeOnly`.
- `unblockMint` is the owner's call and does not check routes itself. The deploy tooling refuses to plan it while a closed route (an issuer route or a refusal) still names the mint, because unblocking would let anyone record that mint (`deploy/src/unblock-mint.ts`).
- The factory's setup checks the name and symbol (UTF-8, no control or format code points, and with `strictNames` no hidden blanks or edge spaces), the SPL decimals (on the open path, `min(d, minOpenSplDecimals) <= m <= min(d, 9)`; on the owner path, `prepare`, only `m <= min(d, 9)`, checked in the adapter's constructor), the origin decimals (at most 86), and that the token is unmapped or on the bridge's default ERC-20.
- A wrong setup fee reverts (`WrongSetupFee`); surplus value is refused.
- `SplAdapter.registerWrapper`, `createMetadata` and `updateMetadata` pass only the one call each is meant for, and never as a `DELEGATECALL`.
- `RomeGasPlaceholder` has no supply, no owner, no proxy and nothing to mint. `RomeGasPlaceholder.sol` must not change at all: any edit, even a comment, changes the runtime's metadata hash, and the on-chain runtime is pinned in `contracts/pinned`.

## What to look at first

1. `SplAdapter.mint` and `burn`: the scale arithmetic, the escrow-first rule, the pass-through path and the u64 limit.
2. `SplAdapterFactory._wrapperOf`, `_bindAndMap` and `AssetBook.map`, `setWeth`, `_requireMadeByCaller`: who can map what.
3. `AssetBook.record` and `MintReader.parse` and `classify`: the byte walk and the fail-closed rules.
4. `SplAdapterFactory._begin`, `_finish`, `_checkGuardState`: the open path and its guards.
5. `SplPassThrough`: its constructor leaves no code, so nothing can change its allowance.

## Deployed code matches this source

The runtime code on chain was compared with the build of these sources (solc 0.8.28, default profile, Foundry v1.5.1; immutable slots masked with the compiler's `immutableReferences`). Read on chain 2026-12-01; the factory, the book, the reader and both adapters were compared again on 2026-12-02 with the same result. With Foundry v1.5.1 the runtimes are equal byte for byte after the masking, the trailing metadata included. Masking means that the values of the immutables are not covered by the match: read them from the getters (for example `SplAdapter.origin()`, `mintId()` and the book and factory addresses).

| Contract | Address | Result |
|---|---|---|
| `SplAdapterFactory` | `0xcfb58a2050666871c3c279fc4e70c6f7c6cd4ce1` (Rubicon) | match, 33,424 bytes |
| `AssetBook` | `0x843be662ea2cd45455161d5fcdae43e048e7606a` (Rubicon) | match, 24,038 bytes |
| `MintReader` | `0xc938f8b9be3fb324249b39500d38dee71a764bcc` (Rubicon) | match, 7,501 bytes |
| `SplAdapter` (the USDT adapter) | `0x18d526d4dddb93dd275b9a099625fe605e541168` (Rubicon) | match, 8,104 bytes |
| `SplAdapter` (the ETH adapter) | `0xff69297bf25b6f58d1aeb76c397d0f82c60b1e7c` (Rubicon) | match, 8,104 bytes |
| `SplPassThrough` | `0xe075954b7c1bb9d90d7c3f83bca3faa57df212ee` (Rubicon) | no runtime to compare (empty by design). The address equals the CREATE2 address of the compiled creation code (keccak256 `0xd91080f1dbb7427f305bff8aec00bc348a5e8743b12a6f34eb07dfcd835081e8`), the adapter as deployer and salt `SplAdapter.passThrough` |
| `RomeGasPlaceholder` | `0x05df1e76d6b302b38ad70214133fe01061e81ae8` (Ethereum) | exact match, metadata included, with `contracts/pinned/RomeGasPlaceholder.runtime.hex` and with the `rgp` profile build (2,630 bytes) |
| Polygon's bridge implementation | `0xa9d88b67b978e99cb628bf8d3c5694e0dd8f3255` (Rubicon) | matches `compiled-contracts/AgglayerBridgeL2.json` of the pinned submodule, immutables masked (24,441 bytes, 7 regions) |
| Polygon's global exit root manager implementation | `0x871b6f85ab42d57ab003109c043e610b649e19a7` (Rubicon) | matches `compiled-contracts/AgglayerGERL2.json`, immutables masked (3,906 bytes, 2 regions) |

`MplMetadata` is an internal library compiled into the factory and the adapter, so those matches cover it.

To repeat a comparison: build in `contracts/` with Foundry v1.5.1, take `deployedBytecode.object` and `deployedBytecode.immutableReferences` from `out/<File>.sol/<Contract>.json`, zero the referenced byte ranges in both the artifact and `cast code <address>`, and compare.
