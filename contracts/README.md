# contracts/

A Foundry project: the Solgate contracts and their tests. What each contract does, its roles and what fails closed: [docs/notes/contracts.md](../docs/notes/contracts.md).

## Sources (`src/`)

- `RomeGasPlaceholder.sol`: the gas token declared to the AggLayer bridge. An 18-decimal ERC-20 with zero supply, no mint, no owner and no upgrade path, written without imports.
- `SplAdapterFactory.sol`, `SplAdapter.sol`, `SplPassThrough.sol`: the factory that sets up an SPL-backed ERC-20 adapter for a bridged token, the adapter itself, and its pass-through account.
- `AssetBook.sol`: the bridge manager. It records which mints and routes are allowed.
- `MintReader.sol`, `MplMetadata.sol`: read an SPL mint through Rome's precompiles, and build Metaplex metadata.
- `interfaces/`: the interfaces the contracts use.

## Build and test

```
forge fmt --check
forge build
forge test
FOUNDRY_PROFILE=steps forge test     # test-steps/: EVM step counts, needs a large memory limit
```

Settings are in `foundry.toml`: Solidity 0.8.28, EVM target Shanghai, optimizer on (200 runs) with via-IR. `lib/` holds Polygon's `agglayer-contracts` (a pinned submodule; run `git submodule update --init`) and the committed OpenZeppelin `TimelockController` 5.1.0 and Safe 1.4.1 artifacts.

## Tests (`test/`)

One file per contract or behaviour, `*.t.sol`, with no test library. `mocks/` holds doubles for the bridge and the Rome precompiles; `fixtures/` holds shared byte vectors. `SplAdapterCompiledBridge*.t.sol` run the adapter against Polygon's compiled bridge. `NoAgplImport.t.sol` scans `src/` for AGPL imports.

## Pinned runtime

`pinned/` holds the runtime code of `RomeGasPlaceholder` as deployed on Ethereum mainnet, and `FOUNDRY_PROFILE=rgp forge build --contracts src/RomeGasPlaceholder.sol` rebuilds it byte for byte (optimizer and via-IR off). Any edit to `RomeGasPlaceholder.sol`, comments included, changes the metadata hash at the end of the runtime.
