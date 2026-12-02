# How Rome's setup differs from a standard AggLayer chain

Rubicon is an AggLayer sovereign chain, registered on Ethereum with Polygon's contracts, certified by AggKit, settled by AggLayer. This page lists where it departs from a standard chain, so that a reviewer can spend time where the departures are. Each item says what is different, why, and where it is in this repository. The last section lists what is the same.

Paths are relative to the repository root. The longer descriptions are in [ARCHITECTURE.md](ARCHITECTURE.md) and the notes under [notes/](notes/).

| # | Difference | Where |
|---|---|---|
| 1 | Polygon's contracts, unchanged, as a sovereign chain | `deploy/`, `contracts/lib/agglayer-contracts` |
| 2 | The gas token is a placeholder on Ethereum | `contracts/src/RomeGasPlaceholder.sol`, `deploy/src/placeholder*.ts`, `deploy/src/config.ts` |
| 3 | A bridged ERC-20 is a real SPL token on Solana | `contracts/src/SplAdapter*.sol`, `contracts/src/AssetBook.sol` |
| 4 | Solana-born tokens go out through an asset book and a mint reader | `contracts/src/AssetBook.sol`, `MintReader.sol`, `MplMetadata.sol` |
| 5 | The EVM runs on Solana | `aggkit/config.toml.tmpl`, `backend/src/routes/`, `web/src/wallet/` |
| 6 | A patch set on AggKit | `aggkit/patches/` |
| 7 | AggSender finality and the L1 read depth | `aggkit/config.toml.tmpl`, `aggkit/profiles/ethereum-mainnet.env` |
| 8 | AggOracle | `aggkit/config.toml.tmpl` |
| 9 | Messages through Rome | `backend/src/api/messages*.ts`, `docs/notes/messages.md` |
| 10 | What is the same | |

## 1. Polygon's contracts, deployed unchanged

**What.** The sovereign-chain bridge (`AgglayerBridgeL2`) and global exit root manager (`AgglayerGERL2`) on Rubicon are the compiled output of Polygon's `agglayer-contracts` at tag `v12.2.3` (commit `110bda5a03e70ee7331bc06407a8e79226d3e520`). Nothing is edited, compiled again or copied into Solgate's sources. The bridge and global exit root manager run behind proxies owned by a timelock.

**Where.**
- `contracts/lib/agglayer-contracts`: the submodule, pinned to that commit.
- `deploy/src/artifacts.ts` loads Polygon's compiled output from `compiled-contracts` at the pin. `deploy/src/deploy.ts` and `deploy/src/cli.ts` deploy the ProxyAdmin, both implementations and both proxies, initialise the bridge, hand the proxy admin to its owner, and read every role back (`verifyDeployment`).
- [notes/contracts.md](notes/contracts.md#deployed-code-matches-this-source) compares the deployed runtime code with the build of the pinned sources.
- Rubicon is rollup 31 on Ethereum with the `AggchainECDSAMultisig` consensus ([notes/agglayer-sovereign-chain.md](notes/agglayer-sovereign-chain.md)).

**What Rome adds around them, not in them.** The Rome-specific rules of the deploy tooling (`romeConfigErrors` in `deploy/src/config.ts`); the asset book as the bridge's `bridgeManager` (item 3); the timelock and the two Safes that hold the admin roles ([notes/trust-model.md](notes/trust-model.md)).

## 2. The gas token is a placeholder on Ethereum

**What.** Rome's native coin is USDC. A sovereign chain declares a gas token (an Ethereum address and network) when its bridge is initialised. If Rubicon declared ether, the bridge would treat one wei of native USDC as one wei of ETH and pay out bridged ETH against it. A real USDC gas token would do the same at the wrong scale (6 decimals against 18). So Rubicon declares `RomeGasPlaceholder` (RGP): an 18-decimal token on Ethereum with zero supply for ever, no owner, no mint and no upgrade path, with gas-token network 0. Nobody can hold, deposit or exit it, so native USDC cannot cross the bridge.

On Rubicon, ETH that arrives is paid out as the bridge's own WETH, which is the ETH adapter (item 3); a native send through `bridgeAsset` reverts (`LocalBalanceTreeUnderflow`) and the user keeps the funds.

**Where.**
- `contracts/src/RomeGasPlaceholder.sol`, and the pinned runtime in `contracts/pinned/`. The file must not change at all, even in a comment, because the deployed runtime embeds its metadata hash.
- `deploy/src/placeholder.ts`, `placeholder-cli.ts` (deploys it to Ethereum), `l1.ts` (checks that the L1 bridge reports the same gas-token metadata bytes as the L2 bridge was initialised with), `placeholder-readback*.ts` (reads the gas-token slot, the bridge's native balance and the gas key's local balance and mapping back).
- `deploy/src/config.ts`, `romeConfigErrors`: a Rome config is refused if the gas token is ether or zero, its decimals are not 18, its network is not 0, `sovereignWETH` is set, or the L1 addresses for the readback are missing.
- `AssetBook.GasKey` refuses to map the gas key `(0, RGP)`.

## 3. A bridged ERC-20 is a real SPL token

**What.** On a standard chain the bridge makes a wrapped ERC-20 of its own for each foreign token. On Rubicon the foreign token is mapped, with `setMultipleSovereignTokenAddress` (`isNotMintable = false`), to a `SplAdapter`: a contract that controls a real SPL mint on Solana as its only mint authority. A claim makes the bridge call the adapter's `mint`, which pays from escrow first and then mints SPL; a send makes the bridge call `burn`, which moves SPL into escrow. The user holds the token as an SPL token in an SPL token account, visible to Solana wallets and programs, and as an ERC-20 through Rome's SPL wrapper (E1) for an EVM wallet. For ETH, `setSovereignWETHAddress` makes the bridge's WETH the ETH adapter.

The contracts that do this are Solgate's own, and they hold roles in Polygon's bridge:

| Contract | Role | Where |
|---|---|---|
| `SplAdapterFactory` | Makes an adapter and its SPL mint, registers the wrapper, binds it and maps the token. Owner path (`prepare`, then the owner's `finish`) and an open path that is off on Rubicon | `contracts/src/SplAdapterFactory.sol` |
| `SplAdapter` | One per foreign token. `mint` and `burn` are bridge-only; scale arithmetic between origin and SPL decimals; u64 limit; escrow | `contracts/src/SplAdapter.sol` |
| `SplPassThrough` | A keyless account that carries a claim into a contract recipient | `contracts/src/SplPassThrough.sol` |
| `AssetBook` | The bridge's `bridgeManager`. Only a factory that made and finished an adapter can map it | `contracts/src/AssetBook.sol` |

The adapter and the factory reach Solana through four precompiles (Helper `0xff..09`, SPL cached `0xff..05`, CPI `0xff..08`, System program `0xff..07`), listed in [notes/contracts.md](notes/contracts.md#precompile-calls).

**Solana-born tokens going out** are item 4.

**Why this is different in kind.** The trust a user places in the bridge on Rubicon includes the adapter, the book and the factory. A bug in them can affect what the bridge pays or burns on Rubicon; it cannot make Ethereum's bridge release more than AggLayer's pessimistic proof allows ([notes/trust-model.md](notes/trust-model.md)).

**Where else.** `deploy/src/foreign.ts` and `foreign-cli.ts` (deploy the factory), `assetbook.ts` and `assetbook-cli.ts` (the book, the reader, the timelock and the Safes; the verify rows), `bridge-manager.ts` (the one-way move of the bridge-manager role), `erc20-adapter.ts`, `escrow.ts`, `passthrough.ts`, `headroom.ts` (per-token setup and checks).

## 4. The asset book and the mint reader

**What.** Rome's SPL token model lets a Solana-born token appear on Rome as an ERC-20 and then be sent out through the bridge. Two contracts decide which Solana-born tokens may be carried out, and which origin tokens may be mapped.

- `MintReader` reads a Solana mint's raw account bytes through the CPI precompile and returns a class: `CopiedOut` (may be carried to other chains), `SolanaAndRomeOnly`, or `Refused`. It has no owner and no state. Anything it does not understand fails closed: an unknown Token-2022 extension, a bad length or an unwalked byte gives `SolanaAndRomeOnly`; an unreadable account reverts the book's `record`.
- `AssetBook.record(mint)` (open to anyone) records the one Rome token of a Solana mint and its class. A mint that an adapter made is never recorded as Solana-born (`evmBornKey`). A mint named by a refusal or an issuer route is blocked. A refresh lowers the class when the name drifts, or when the mint's reader verdict worsens; a failed read changes nothing.
- The book also holds, per origin token, a route (`Open`, `Issuer` or `NotCarried`), the canonical adapter, and the form a token had before (`isLegacy`). `map` retires the form it replaces; replacing a form with supply needs the owner's `cutover`.
- `MplMetadata` is the name and symbol rule (UTF-8; no control or format code points; with `strictNames`, no hidden blanks or edge spaces; the origin name cut to 25 bytes plus ` (Rome)`, the symbol cut to 10 bytes) and the Metaplex metadata instruction data.
- Issuer routes let a token's issuer prove, with an EVM signature or a Solana key that the reader identifies as an authority of the mint, that it controls a route. The issuer can revoke its own route. The Fast Safe can refuse an origin or a mint directly.

**Where.** `contracts/src/AssetBook.sol`, `MintReader.sol`, `MplMetadata.sol`, `interfaces/`; the rules and roles in [notes/contracts.md](notes/contracts.md); the tests `contracts/test/AssetBook*.t.sol`, `MintReader*.t.sol`, `MplMetadata*.t.sol`. `deploy/src/unblock-mint.ts` is the tooling guard for `unblockMint`.

## 5. Rome's EVM runs on Solana

**Blocks and finality.** Rubicon's EVM is a Solana program (the Rome EVM program), and an EVM block number is a Solana slot. Two consequences for AggKit:
- A skipped slot has no block: `eth_getBlockByNumber` returns `null` for it. AggKit's L2 RPC settings carry `SupportNonEthereumWithMaxGapsInBlocks = 64` (runs of skipped slots measured up to 16; mostly 4) and `HashFromJSON = true`. The multidownloader does not support the gap setting, and it stays off for Rubicon's L2.
- Rome's node answers the `latest`, `safe` and `finalized` tags with the same block, so the L2 syncers (`[ReorgDetectorL2]`, `[BridgeL2Sync]`, `[L2GERSync]`) run on `FinalizedBlock` and do not trail the head.

Where: `aggkit/config.toml.tmpl` (the comments there give the measurements), [notes/aggkit.md](notes/aggkit.md).

**Gas and compute.** A contract on Rome pays per EVM step in Rome gas, and a Solana transaction has compute and account limits, so the contracts are written and measured for step counts (`contracts/test-steps/`, `FOUNDRY_PROFILE=steps`) and the deploy tooling refuses `--gas-limit` for a contract creation on a Rome chain (`deploy/src/rome-chain.ts`: a node is recognised as Rome by answering the Rome-only method `rome_emulateCallAccounts`, and a node that cannot be told is treated as Rome).

**Solana wallets are users.** A Solana wallet has an EVM address on Rome, the last 20 bytes of `keccak256(public key)`. It can send out of Rome and take a deposit with only a Solana transaction (a Solana v1 transaction that carries a Rome call, signed once by the wallet), paying Solana fees and never Rome gas. The contracts use the derived address (`AssetBook._derived`, `SplAdapterFactory.beginFromSolana`); the API returns steps that the page composes into a transaction.

**The Solana-wallet Claim.** A deposit to a Solana wallet is claimed on Rome by the wallet itself, in one atomic Solana transaction: create the wallet's token account if missing, call `claimAsset` on Rome's bridge with the proof from the bridge service, and move the SPL token from the wallet's Rome account to its token account (`transfer_spl_to_signer`). The bridge pays only the destination named in the leaf. Nothing moves tokens into a Solana wallet without the wallet signing.

Where: `backend/src/routes/steps.ts`, `receive.ts`, `accounts.ts`; `web/src/wallet/` (`oneSignature.ts`, `walletRewrite.ts`, `receive.ts`, `fold.ts`); [notes/solana-wallet-path.md](notes/solana-wallet-path.md).

## 6. The AggKit patch set

Rome runs AggKit `v0.12.0-rc4` plus `aggkit/patches/rome-aggkit.patch` (54 files, applied to the commit in `aggkit/patches/BASE`). It is not vendored. The bridge services of X Layer and Katana run upstream `v0.11.1`, unpatched. The patch makes these changes:

1. **Exit-root guard** (`aggsender/exitrootguard/`, hooks in `aggsender/aggsender.go`, `aggsender/aggsender_validator.go`, `aggsender/validator/validate_certificate.go`, `aggsender/validator/config.go`, `aggsender/config/config.go`, `cmd/run.go`, `config/default.go`, `aggsender/metrics/metrics.go`). Before the AggSender sends a certificate that has bridge exits, and before a validator signs one, the certificate is compared with the Rome bridge contract: every exit's deposit index must be below the bridge's `depositCount()`, and AggKit's own local exit tree at exactly that many leaves must have the root `getRoot()` returns. A refusal stops the send or the signature and counts `aggsender_exit_root_guard_refused_total`. Settings `VerifyExitRootOnChain` (default false) and `VerifyExitRootMaxWait` (default 2 m). A failed read is an error, never a pass. The full description, and what a signer trusts for the bridge state, are in [notes/aggkit.md](notes/aggkit.md).
2. **Validator calls** (`aggsender/validator/validator_client.go`, `aggsender/validator_poller.go`). Each validator request is bounded by `RequestTimeout` (default raised from 30 s to 2 m 30 s, so it is longer than the guard's wait), including the lazy dial. A response without a signature, or with a signature of the wrong length, is an error. A panic in one validator's call becomes an error for that validator instead of ending the process.
3. **Append-only tree cache** (`tree/appendonlytree.go`). The cached left-hand nodes are updated on a copy, so a failure before the leaf is stored leaves the tree as it was; a rollback or a failed cache rebuild discards the cache, which is rebuilt from the database on the next leaf.
4. **Retry and logging** (`multidownloader/`, `sync/`, `multidownloader/sync/`, `common/retry_log.go`, `l2gersync/`). The multidownloader backs off between retries of a failing step (delays from 1 s to 5 m, never gives up), where it paused 1 ms. Repeated retry errors in the sync driver are logged at error level for the first five attempts and then every hundredth. `l2gersync` says whether a global exit root that is missing from the L1 info tree exists in the L1 contract (log level only; the skip decision is unchanged).
5. **Log redaction** (`common/redact.go` and its callers in `etherman/`, `proxy/cmd/run.go`, `tools/exit_certificate_claimer/`). RPC URLs are logged as scheme and host only, and the original error is dropped from a failed dial, because providers put keys in the path or query.
6. **Documentation and build** (`docs/`, `etherman/config/network.go`, `Dockerfile`). The documentation of `SupportNonEthereumWithMaxGapsInBlocks`, the new keys and the global-exit-root removal runbook is updated; the build image moves from Go 1.27.3 to 1.27.4. No behaviour change.

The patch's tests are in the patch (`*_test.go`). Only the guard (1) adds a check on certificates, and it is off unless set. Changes (2) to (5) are about error handling, retries, caching and logging; they do not change what a valid certificate contains.

## 7. AggSender finality and the L1 read depth

AggLayer settles a certificate against an Ethereum L1 info tree root. Rome reads Ethereum at `LatestBlock/-6` (`[L1InfoTreeSync] BlockFinality`) instead of AggKit's default `FinalizedBlock` (about 13 to 19 minutes), and the AggSender proves each certificate against the L1 info tree at `LatestBlock/-14` (`BlockFinalityForL1InfoTree`), 8 blocks deeper than the tree is read. Every AggKit process polls Ethereum on its own clock, so a validator can hold a leaf up to 60 s after the AggSender does; the extra 8 blocks (96 s) keep every leaf the AggSender proves behind every validator's tree. AggKit refuses to start if the proving depth is shallower than the tree's. A fresh inbound claim holds the sends after it for at most 96 s more. Going back to `FinalizedBlock` is one setting and a restart.

The Rome-side syncers use `FinalizedBlock` (item 5). Mainnet's Ethereum settings are in `aggkit/profiles/ethereum-mainnet.env`; the template is `aggkit/config.toml.tmpl` (`[AggSender]`, `[L1InfoTreeSync]`). `RequireCommitteeMembershipCheck = true` in the mainnet profile: a validator whose key is not in the on-chain signer set stops at start.

## 8. AggOracle

The AggOracle copies the Ethereum global exit root into Rubicon's global exit root manager (`insertGlobalExitRoot`). The template supports four modes (`AGGORACLE_MODE`): `off`, `kms` (one AggOracle account), `committee` (a member of an AggOracle committee contract) and the default keystore mode. Rubicon's global exit root updater is a single account with no code, so the injection is done by one key, not by a committee contract, so that key can insert a wrong root. It cannot remove one; the Admin Safe, as the global exit root remover, can. See [notes/trust-model.md](notes/trust-model.md) and `docs/remove_ger_runbook.md` as edited in the patch. A root that is not in the L1 info tree stops AggKit's L2 global-exit-root sync with an error; it does not skip the block.

Where: `aggkit/config.toml.tmpl` (`[AggOracle]`), `aggkit/profiles/ethereum-mainnet.env`.

## 9. Messages through Rome

AggLayer messages (`bridgeMessage`, `claimMessage`) are Polygon's bridge functions and work unchanged on Rubicon. What differs on Rome:

- `bridgeMessage` must carry no value on Rome, because the gas token is the placeholder and native value cannot move. To carry value out, `bridgeMessageWETH` makes the bridge call the ETH adapter's `burn`, so the value is parked in the adapter's escrow in whole SPL units of nine places (a multiple of 10^9 wei). The API's steps include the one-time grants that the adapter needs first (the Helper's `approve_spl`, then the wrapper's `approve`).
- Every message claim on Rome first calls the ETH adapter's `mint` (a value of 0 does nothing), so a value arrives as the adapter's token, never as native coin.
- A Solana wallet that sends through Rome's Solana path appears as its derived Rome address.
- Solgate adds only a record of each message, tracking through the same stages as a token transfer, and a ready-made claim step. It does not stand in the path. Auto-claim for a listed receiver is off on Rubicon.

Where: `backend/src/api/messages.ts`, `messagesteps.ts`, `record.ts`; `backend/src/worker/messageclaims.ts`; `docs/openapi/messages.yaml`; [notes/messages.md](notes/messages.md).

## 10. What is the same as a standard chain

- **Polygon's contracts.** The Ethereum-side rollup manager, bridge and global exit root manager are Polygon's, unchanged. On Rubicon the bridge and global exit root manager are Polygon's compiled `v12.2.3` contracts, unchanged.
- **Certification and settlement.** AggKit builds a certificate of the chain's new exits and claims; a certificate is valid for AggLayer with 2 of 3 signatures (the AggSender and two validators) under the `AggchainECDSAMultisig` consensus; AggLayer checks it with a pessimistic proof, which bounds what Rubicon can take out of Ethereum's bridge to what was bridged in.
- **Leaves, proofs and claims.** Deposits and exits are Polygon's bridge leaves, claimed with Polygon's `claimAsset` and `claimMessage` and a proof from AggKit's bridge service. The bridge pays a claim only to the destination address named in the leaf.
- **AggKit.** Upstream `v0.12.0-rc4` with the patch of item 6; the configuration keys are AggKit's own, and the Rome settings are those listed in items 5, 7 and 8.
- **Other connected chains.** On X Layer and Katana, Solgate deploys no contract and holds no role. Their bridges are Polygon's, and their bridge services run upstream AggKit `v0.11.1`, unpatched, and sign nothing. A user claims there with their own wallet.
- **Roles.** The bridge's pausers, emergency state, global exit root remover and proxy admin are Polygon's own roles, held by Rome's timelock and Safes ([notes/trust-model.md](notes/trust-model.md)).
