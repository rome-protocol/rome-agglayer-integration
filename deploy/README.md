# deploy/

TypeScript tooling that puts Solgate on a Rome EVM chain and checks the result. How the pieces fit: [docs/notes/agglayer-sovereign-chain.md](../docs/notes/agglayer-sovereign-chain.md) and [docs/notes/contracts.md](../docs/notes/contracts.md).

It deploys:

- Polygon's sovereign-chain contracts, `AgglayerBridgeL2` and `AgglayerGERL2`, unchanged. The script loads the compiled output that `agglayer-contracts` publishes at the pinned commit (`contracts/lib/agglayer-contracts/compiled-contracts`). Nothing is compiled or copied here. It deploys the ProxyAdmin, the bridge implementation, the bridge proxy, the GER implementation and the GER proxy, initialises the bridge, and reads every role back.
- The Solgate contracts: `SplAdapterFactory`, `AssetBook`, `MintReader` and the timelock (`src/foreign.ts`, `src/assetbook.ts`).
- The gas token placeholder on Ethereum (`src/placeholder.ts`).

What each tool does when it sends:

- `src/cli.ts` (the bridge and global exit root manager deploy) **sends unless `--dry-run` is given**, and in one run it sends the whole sequence: ProxyAdmin, both implementations, both proxies and the initialisation, then reads every role back. `--dry-run` runs the checks and sends nothing.
- `src/placeholder-cli.ts`, `src/foreign-cli.ts` (`deploy`, `rollback`, `set-uri-base`) and `src/assetbook-cli.ts` (`deploy` and the other commands that write) are dry runs until `--send` is given. A dry run runs every check a send would and prints the plan and the gas estimate. With `--send`, `foreign-cli.ts deploy` and `assetbook-cli.ts deploy` send one transaction per run, and several `assetbook-cli.ts` commands require `--expect-nonce`, the deployer's transaction count that the dry run printed. `verify` commands and `src/placeholder-readback-cli.ts` only read.

Keys are read from an env file outside the repo and never printed; RPC URLs are scrubbed from errors.

## Gas token

Rome's native coin is USDC, and it must never cross the AggLayer bridge. With ether as the gas token, the bridge would treat one wei of native USDC as one wei of ETH, pay out bridged ETH against it, and let anyone take other users' ETH on L1. A real USDC gas token does the same at the wrong scale (6 decimals against 18). So Rome declares a placeholder token on Ethereum, `RomeGasPlaceholder` (18 decimals, zero supply, no mint, no owner, no upgrade path), as its gas token with network 0. Then:

- ETH that comes in arrives as the bridge's own WETH (an ERC-20), never as native coin.
- A send of native USDC through `bridgeAsset` reverts (`LocalBalanceTreeUnderflow`) and the user keeps the funds.
- The bridge must never hold a native balance.
- `(0, placeholder)` must never be mapped with `setSovereignTokenAddress`, and `setLocalBalanceTree` must never be called on the placeholder key.

What the scripts enforce on a Rome chain (a Rome node is recognised by answering the Rome-only method `rome_emulateCallAccounts`; a node that cannot be told is treated as Rome wherever refusing is the safe side):

- The config is rejected if the gas token is zero, if `decimals` is not 18, if `network` is not 0, or if `sovereignWETH` is anything but the zero address with `isNotMintable` false.
- `l1.bridge` and `l1.aggchain` are required. Before any gas is spent, the script reads L1 and checks that the token has code, zero total supply and 18 decimals, that the L1 bridge's `getTokenMetadata` equals `abi.encode(name, symbol, uint8(18))` (the bytes the L2 bridge is initialised with), and that the token is not a wrapper of another token.
- After the deploy, the bridge's gas token address, network and metadata are read back on L1 and L2 and compared, WETH is read as ("Wrapped Ether", "WETH", 18), and the bridge's native balance must be 0.

The placeholder is deployed by `src/placeholder-cli.ts`. It deploys only the build whose runtime equals the pinned runtime in `contracts/pinned`, so both `forge build` and `FOUNDRY_PROFILE=rgp forge build --contracts src/RomeGasPlaceholder.sol` must have run in `contracts/`.

## Config (`config.example.json`)

| Field | Role |
| --- | --- |
| `networkID` | The id the L1 assigns when the chain is registered. The bridge refuses to initialise without a non-zero one |
| `gasToken` | The placeholder: `address`, `network` 0 and `metadata` (`name`, `symbol`, `decimals` 18) |
| `sovereignWETH` | Zero address with `isNotMintable` false: the bridge creates the wrapped gas-token WETH itself |
| `l1` | `bridge` (the L1 bridge) and `aggchain` (the chain's L1 consensus contract), for the L1 checks and the readback |
| `bridgeManager` | Maps tokens, and moves the manager role onward |
| `gerUpdater` | The AggOracle key. The only account that inserts global exit roots |
| `gerRemover` | The account that removes global exit roots. It also gates the bridge's claim and exit-tree recovery tools (`unsetMultipleClaims`, `setMultipleClaims`, `forceEmitDetailedClaimEvent`, and in the emergency state `backwardLET`, `forwardLET` and `setLocalBalanceTree`), with no delay. The deploy-time value; on Rubicon it is the Admin Safe, and `bridgeManager` is the `AssetBook` |
| `emergencyManager` | The emergency pauser, and the unpauser unless `emergencyUnpauser` is set |
| `emergencyUnpauser` | Optional. The unpauser, when it is not the pauser. On Rubicon the pauser is the Fast Safe and the unpauser is the Admin Safe |
| `proxiedTokensAdmin` | Admin of every wrapped-token proxy. `0xff..ff` turns off wrapped-token upgrades |
| `proxyAdminOwner` | Owns the upgrade rights of the bridge and the GER (a multisig or the timelock) |

The deploy key must be the account that runs the whole script: the bridge lets only the account that deployed its implementation initialise it.

## Commands

Run from the repo root with Node 24 or later. `pnpm deploy` is pnpm's own command, not this script, so call the files directly.

```
node deploy/src/placeholder-cli.ts --env-file <path> [--send --out <file>]   # gas token placeholder on L1
node deploy/src/cli.ts --config <config.json> --env-file <path> --dry-run     # bridge and GER on Rome
node deploy/src/cli.ts --config <config.json> --env-file <path> --out <file>
node deploy/src/foreign-cli.ts ...                                            # SplAdapterFactory: deploy, verify, rollback
node deploy/src/assetbook-cli.ts ...                                          # AssetBook, MintReader, timelock: deploy, verify
node deploy/src/placeholder-readback-cli.ts ...                               # read the placeholder back
```

`foreign.example.json` and `assetbook.rubicon.example.json` show the inputs of the last two. Each CLI's `verify` is read only and prints one row per check, and exits non-zero on any failure.

## Rome notes

- Every EVM transaction reaches Solana through the Rome proxy as a v1 transaction. The bridge implementation is large (37.5 KB of init code, two contracts created in its constructor). On a Rome chain `--gas-limit` is refused for a creation, because Rome's `eth_call` of a creation answers ok even when it would revert, so only the node's estimate counts.
- Rome's SPL wrapper factory is read from the chain's registry file and compared with the configured `romeSplFactory` before `SplAdapterFactory` is deployed.
- `AssetBook.unblockMint(m)` must never run while a closed route still names `m`. `assetbook-cli.ts unblock-mint-check` reads the book's `OriginRefused` and `IssuerRouteSet` events and each origin's live `routeOf(key)`, and fails if a closed route names the mint. `schedule-unblock-mint` runs the check and only then writes the timelock `schedule` and `execute` of `unblockMint(m)`.
- The package builds timelock operations for the Safes and never signs for one.

## Tests

```
pnpm --filter @solgate/deploy typecheck
pnpm --filter @solgate/deploy test         # unit tests
pnpm --filter @solgate/deploy test:anvil   # needs anvil on PATH and contracts/out from forge build
```

The anvil tests run the real compiled bridge and the Solgate contracts against local doubles of the Rome precompiles. `test/anvil/gas-token.test.ts` checks the four gas-token behaviours: the readback, ETH in as WETH, WETH out as ETH, and a native send out that reverts.
