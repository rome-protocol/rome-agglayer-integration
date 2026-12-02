# How Rome joins AggLayer

## What it is

Rome Rubicon is an AggLayer sovereign chain. It is registered on Ethereum as rollup 31 with the `AggchainECDSAMultisig` consensus (AggLayer network id 31). On Rubicon it runs Polygon's sovereign bridge (`AgglayerBridgeL2`) and global exit root manager (`AgglayerGERL2`), deployed unchanged. The code that does this is in `deploy/`. Solgate's own contracts sit on top ([contracts](contracts.md)).

## Where the code is

| Path | What |
|---|---|
| `deploy/src/deploy.ts`, `cli.ts` | Deploys `ProxyAdmin`, the bridge implementation and proxy, the global exit root manager implementation and proxy, initialises the bridge, hands the proxy admin to its owner, then reads every role back (`verifyDeployment`) |
| `deploy/src/artifacts.ts` | Loads Polygon's compiled output from `contracts/lib/agglayer-contracts/compiled-contracts` at the pinned commit. Nothing is compiled or copied |
| `deploy/src/config.ts` | Parses the config and enforces the Rome rules (`romeConfigErrors`) |
| `deploy/src/rome-chain.ts` | Decides whether a node is a Rome chain by asking it a Rome-only RPC method, not from a list of chain ids. A node that does not answer is treated as Rome |
| `deploy/src/placeholder.ts`, `placeholder-cli.ts`, `l1.ts`, `placeholder-readback*.ts` | Deploys RGP to Ethereum and checks that the L1 and L2 gas-token data agree |
| `deploy/src/assetbook.ts`, `assetbook-cli.ts`, `foreign.ts`, `foreign-cli.ts`, `bridge-manager.ts`, `erc20-adapter.ts` | Deploy and check the Solgate contracts, and move the bridge-manager role to the book |
| `deploy/src/escrow.ts`, `passthrough.ts`, `headroom.ts`, `unblock-mint.ts`, `sibling.ts` | Per-token and per-chain checks and plans |

The bridge and global exit root manager deploy (`cli.ts`) sends unless `--dry-run` is given, and in one run it sends the whole sequence (ProxyAdmin, both implementations, both proxies, the initialisation). The other commands that send (`placeholder-cli.ts`, `foreign-cli.ts`, `assetbook-cli.ts`) are dry runs until `--send` is given; `foreign-cli.ts deploy` and `assetbook-cli.ts deploy` send one transaction per run. Several require `--expect-nonce` (the deployer's transaction count that the dry run printed). The tooling never signs for a Safe: it writes the timelock `schedule` and `execute` calls for the Safe owners to sign. Keys come from an env file or the process environment and are never printed; RPC URLs are scrubbed from errors (`deploy/src/redact.ts`).

## How it works

### The gas token

Rome's native coin is USDC and must never cross the bridge. If Rubicon declared ether as its gas token, the bridge would treat one wei of native USDC as one wei of ETH, and a native send out would take other users' bridged ETH on Ethereum. A real token would do the same at the wrong scale (6 decimals against 18).

So Rubicon declares a placeholder, `RomeGasPlaceholder` (RGP, 18 decimals, on Ethereum), as the bridge's gas token with gas-token network 0. RGP has zero supply for ever and no owner or mint, so nobody can hold it, nobody can deposit it, and no exit of it can exist. On Rubicon:

- ETH that arrives is paid out as the bridge's own WETH (an ERC-20). With the book in place, that WETH is the ETH adapter.
- A native send through `bridgeAsset` reverts (`LocalBalanceTreeUnderflow`) and the user keeps the funds.
- The bridge must never hold a native balance. Its balance is 0 (read on chain 2026-12-01).
- The gas key `(0, RGP)` is never mapped (`AssetBook.GasKey`), and `setLocalBalanceTree` must never be called on it.

`deploy/src/config.ts` refuses a Rome config whose gas token is ether, whose decimals are not 18, whose gas-token network is not 0, whose `sovereignWETH` is set, or that lacks the L1 addresses for the readback. `deploy/src/l1.ts` checks that the L1 bridge reports the same metadata bytes and that the L1 rollup contract names the same gas token.

### Registration and roles

The L1 registration assigns the network id. The deploy config carries the roles; the bridge's initialiser takes them. On Rubicon, read on chain 2026-12-01:

| Item | Value |
|---|---|
| Bridge `networkID` | 31 |
| Bridge gas token | RGP, network 0 |
| `bridgeManager` | the `AssetBook` |
| Emergency pauser / unpauser | Fast Safe / Admin Safe |
| Proxied-tokens manager | `0xff..ff` (upgrades of wrapped-token proxies are off) |
| Bridge `ProxyAdmin` owner (also the global exit root manager's) | the timelock |
| Global exit root updater | one account with no code (a single key) |
| Global exit root remover | Admin Safe. The role gates, with no delay: removing global exit roots, `unsetMultipleClaims`, `setMultipleClaims`, `forceEmitDetailedClaimEvent` and, in the emergency state, `backwardLET`, `forwardLET` and `setLocalBalanceTree` |
| L1 rollup contract: signers / threshold | 3 / 2 |
| L1 rollup contract: admin | a 3-of-5 Safe on Ethereum |

The timelock (OpenZeppelin `TimelockController` 5.1.0) has a delay of 3,600 seconds. The Admin Safe is its proposer, executor and canceller. The Fast Safe is a canceller only. The timelock holds its own admin role; neither Safe holds it.

### Token mappings

Only the bridge manager can map a token, and the bridge manager is the `AssetBook`. The book maps only tokens that the `SplAdapterFactory` made and finished. The book calls `setMultipleSovereignTokenAddress` with `isNotMintable = false`, so the bridge mints and burns through the adapter. The book can hand the role only to a successor book that names it as predecessor. The bridge's `deployWrappedTokenAndRemap` is not in the interface the book and factory use, and a test checks that neither contract holds its selector.

### What deploy checks after the fact

`verifyDeployment` reads back: network id, the global exit root manager address, bridge manager, pausers, proxied-tokens manager, gas-token address, network and metadata, the updater and remover, the global exit root's bridge address, both implementations, both proxy admins, and the proxy admin's owner. On a Rome chain it also checks that the WETH exists with name `Wrapped Ether`, symbol `WETH` and 18 decimals, and that the bridge's native balance is 0. Any mismatch fails the run.

## Roles and keys involved

- The deployer key (a single account) deploys and initialises, then hands the proxy admin to the timelock. The bridge allows only the account that deployed its implementation to initialise it.
- The Admin Safe and the Fast Safe act through the timelock, except for the direct powers listed in the table above and in [trust-model](trust-model.md).
- The AggOracle key is the global exit root updater.

## Invariants and what fails closed

- The script checks each artifact against the EIP-170 runtime limit (24,576 bytes) and the EIP-3860 init-code limit (49,152 bytes). The bridge runtime is 24,441 bytes.
- The Rome rules above fail the deploy before any gas is spent, a dry run included.
- A Rome chain takes no `--gas-limit` for a contract creation, because Rome's `eth_call` of a creation answers ok even when it would revert. A node that cannot be classified is treated as Rome for this rule.
- `bridge-manager.ts` checks the target book, the chain, the config and a full verify before it signs the one-way move of the bridge-manager role.

## What to look at first

1. `romeConfigErrors` and `verifyDeployment`: do they cover every way native USDC could reach the bridge?
2. The role table above against `deploy/src/config.ts` and the bridge's initialiser in `contracts/lib/agglayer-contracts/contracts/sovereignChains/AgglayerBridgeL2.sol`.
3. `bridge-manager.ts`: the one-way hand-over.
4. That the deployed bridge and global exit root manager implementations equal Polygon's compiled output ([contracts](contracts.md#deployed-code-matches-this-source)).
