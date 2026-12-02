# AggKit

## What it is

AggKit is Polygon's off-chain software for an AggLayer chain. For Rubicon it does four jobs:

- **AggSender** builds a certificate of the chain's new bridge exits and claims, and sends it to AggLayer.
- **Validators** (two) check a certificate and sign it. Rubicon's L1 rollup contract has 3 signers and a threshold of 2: the AggSender's key and the two validators' keys (the signer set and threshold were read on chain on 2026-12-01).
- **AggOracle** copies the Ethereum global exit root into Rubicon's global exit root manager (`insertGlobalExitRoot`).
- **Bridge service** indexes a chain's bridge and answers the API with deposits, leaves and proofs.

Rubicon runs AggKit `v0.12.0-rc4` plus a Rome patch set. The bridge services for X Layer (network 3) and Katana (network 20) run AggKit `v0.11.1` from `config.chain.toml.tmpl`; they sign nothing. This repository holds the configuration templates and the patch. It does not hold AggKit's source, and it does not hold the tests of the renderer and templates.

## Where the code is

| Path | What |
|---|---|
| `aggkit/config.toml.tmpl` | Template of the configuration for the AggKit processes of Rubicon (AggSender, AggOracle, validator, committee member) |
| `aggkit/config.chain.toml.tmpl` | Template for a process that only runs the bridge service of another chain. It signs nothing |
| `aggkit/render.sh` | Renders a template: every `${NAME}` comes from the environment or a profile; `${NAME:-default}` is allowed; a line that starts with `#%if COND%` or `#%unless COND%` is kept or dropped as a whole; an unset variable stops the render and is named, never its value |
| `aggkit/profiles/*.env` | Public values per chain. `ethereum-mainnet.env` is the one for Rubicon and Ethereum; `xlayer.env` and `katana.env` are for the two other bridge services (AggKit `v0.11.1`, `config.chain.toml.tmpl`) |
| `aggkit/patches/rome-aggkit.patch`, `BASE` | The patch set and the commit it applies to |

The addresses, RPC URLs and keys are not in the repository. They come from the environment when the template is rendered.

## How it is configured

Which process the rendered file is for is chosen by variables: `AGGKIT_PROCESS` (the default signer process, `validator`, or `member`) and `AGGKIT_COMPONENTS`. The settings that matter for a review:

- **AggSender.** `Mode = "PessimisticProof"`, `TriggerCertMode = "ASAP"`, status check every 5 s, failed sends retried with a delay table. `RequireCommitteeMembershipCheck = true` in the mainnet profile.
- **Finality.** The L1 info tree is read at `LatestBlock/-6`. The AggSender proves against the L1 info tree at `LatestBlock/-14`, which is 8 blocks deeper (`BlockFinalityForL1InfoTree`). Every AggKit process polls Ethereum on its own clock, so a validator can hold a leaf up to 60 s after the AggSender does. The extra depth keeps every leaf the AggSender proves behind every validator's tree. AggKit refuses to start if this value is shallower than the info tree's. The Rubicon-side syncers use `FinalizedBlock`.
- **Rubicon's RPC.** `HashFromJSON = true` (the block hash is taken as the node reports it), and `SupportNonEthereumWithMaxGapsInBlocks = 64`, so a missing block below the head is replaced by the nearest earlier one.
- **Validator.** Its own signer key, `RequireCommitteeMembershipCheck = true` (a key outside the on-chain signer set stops the validator at start), its own L1 info tree finality, a gRPC server for the AggSender.
- **AggOracle.** `AGGORACLE_MODE` selects `off` (no AggOracle in this process), `kms` (one AggOracle account, which must be the global exit root manager's updater, or AggKit stops at start), `committee` (a member of an AggOracle committee contract), or, for any other value (`on` in `ethereum-mainnet.env`'s comments), the default keystore mode: the AggSender and the AggOracle sign with keystore files and `KEYSTORE_PASSWORD`. `ethereum-mainnet.env` sets `off` as its default and the environment overrides it. On Rubicon the global exit root updater is a single account with no code, so the injection is done by one key, not by a committee contract.
- **Signer method.** A signer that is a key in a key store (the validator's, and the AggOracle's in `kms` and `committee` mode) is rendered as an AggKit signer table, `{Method = "${AGGKIT_SIGNER_METHOD}", KeyName = ...}`. `AGGKIT_SIGNER_METHOD` is AggKit's signer method for the key store of the deployment. The profile in this repository leaves it unset, so a render of those lines stops and names it until the environment sets it.
- **Exit-root guard.** `AGGSENDER_VERIFY_EXIT_ROOT_ON_CHAIN=true` renders `VerifyExitRootOnChain = true` for the AggSender and for the validator. The profile in this repository does not set it (the environment does), but **on Rubicon it is on for the AggSender and for both validators.** It needs Rome's patched image: upstream's does not know the key.
- **Prometheus.** The AggSender process exposes metrics, including the guard's counters.

## The patch set

`BASE` names the upstream tag (`v0.12.0-rc4`, commit `5453f356cacbb84a4cf48d6cdd30555fc9ba02d7`) that the patch applies to. The patch leaves out the fork's `.github` changes (CI only) and its `GUARD.md` notes file, and shortens one test comment that pointed to it; none of them is code. To rebuild:

```
git clone https://github.com/agglayer/aggkit && cd aggkit
git checkout 5453f356cacbb84a4cf48d6cdd30555fc9ba02d7
git apply /path/to/aggkit/patches/rome-aggkit.patch
```

The patch is 54 files. It changes behaviour in these places:

| Change | Files | What it does |
|---|---|---|
| Exit-root guard | `aggsender/exitrootguard/`, `aggsender/aggsender.go`, `aggsender/validator/`, `cmd/run.go`, `aggsender/config`, `config/default.go` | Before the AggSender sends a certificate with bridge exits, and before a validator signs one, compares the certificate with the Rome bridge contract (see below). Off by default in the code; on for Rubicon's AggSender and both validators |
| Validator calls | `aggsender/validator/validator_client.go`, `aggsender/validator_poller.go`, `config/default.go` | Each validator request is bounded by `RequestTimeout` (default raised from 30 s to 2 m 30 s so it is longer than the guard's 2 m wait), including the lazy dial. A response without a signature, or with a signature of the wrong length, is an error. A panic in one validator's call becomes an error for that validator and no longer ends the process |
| Appender tree cache | `tree/appendonlytree.go` | The cached left-hand nodes are updated on a copy, so a failure before the leaf is stored leaves the tree as it was. A rollback or a failed cache rebuild discards the cache, which is rebuilt from the database on the next leaf |
| Retry and logging | `multidownloader/`, `sync/`, `common/retry_log.go`, `l2gersync/` | The multidownloader backs off between retries of a failing step (delays 1 s to 5 m, never gives up), where it paused 1 ms. Repeated retry errors in the sync driver are logged at error level for the first five attempts and then every hundredth. The multidownloader logs a persistent error on the first failure, at each power of two of consecutive failures, and on every 20th. `l2gersync` says whether a global exit root that is missing from the L1 info tree exists in the L1 contract (log level only; the skip decision is unchanged) |
| Log redaction | `common/redact.go` and the callers | RPC URLs are logged as scheme and host only, because providers put keys in the path or query |
| Build | `Dockerfile` | Go 1.27.4 |

### The exit-root guard

Before a certificate that has bridge exits is sent (or signed), the guard reads the Rome bridge's `depositCount()` (D) and `getRoot()` (R) at the latest block, re-reading `depositCount()` after the root and repeating up to five times until the pair is consistent. Then:

1. Every exit in the certificate must have a deposit index below D. If not: refuse (`ErrDepositBeyondBridge`).
2. AggKit's own local exit tree, at exactly D leaves, must have root R. If it has fewer than D leaves, the guard waits up to `VerifyExitRootMaxWait` (default 2 m, 2 s between reads) and then returns `ErrLocalTreeBehind`, which is a retry, not a refusal. If the roots differ: refuse (`ErrExitRootMismatch`).
3. Before it refuses, the guard waits 2 s and reads the bridge again, and refuses only if the second read refuses too. A load-balanced node can answer one read from a replica that is behind the previous one.
4. A refusal stops the send or the signature, logs D, R and the local root, and counts `aggsender_exit_root_guard_refused_total`.

A certificate with no bridge exits is not checked. A failed read of the bridge is an error, never a pass. A validator that runs the check refuses to sign even if the AggSender does not. `VerifyExitRootMaxWait` must be longer than the bridge syncer's lag behind the latest block. On another L2 whose `FinalizedBlock` trails the latest block by many minutes, the 2 m default would end every check in `ErrLocalTreeBehind`. On Rome the finalized block equals the latest, so the default is fine.

The settings are in `[AggSender]` (before sending) and `[Validator]` (before signing); the `[Validator]` defaults copy the `[AggSender]` values.

| Key | Default | Meaning |
|---|---|---|
| `VerifyExitRootOnChain` | `false` | Turns the check on. It needs `AgglayerBridgeL2Addr` (start fails if it is the zero address while the check is on) and the component's L2 RPC |
| `VerifyExitRootMaxWait` | `"2m"` | How long to wait for the local tree to reach D leaves |

The check adds three `eth_call`s per certificate (`depositCount`, `getRoot`, `depositCount`). A validator that runs the check refuses to sign even when the AggSender does not. The tests in the patch (`aggsender/exitrootguard/*_test.go`, `aggsender/validator/exit_root_checker_test.go`) use a mock bridge and a mock local tree: an honest certificate passes; a forged extra leaf beyond D and a forged leaf replacing a real one are refused; a lagging tree waits and then passes or gives up; a moving `depositCount` is re-read; an inconsistent (D, R) pair that is answered once is not a refusal (confirm-before-refuse) while a real forged leaf still is; an error or a context cancel on the second read is not a refusal; an RPC that alternates between a lagging and a current node for the whole check is refused (fail closed, clears when the RPC is consistent); a failed bridge read is an error. A validator test checks that a refusal stops the validator before it builds or signs.

### What a signer trusts for Rome's bridge state

On Rubicon the guard does not read Rome's node directly. Each signer host (the AggSender's and both validators') points AggKit's Rome RPC at a small relay that it runs. The relay forwards every JSON-RPC request to Rome's node unchanged, except these:

- an `eth_getLogs` over a wide range is split into windows and the results are merged in order (Rome's blocks are Solana slots, and Rome's node refuses a very wide range);
- an `eth_call` to the bridge whose data is exactly `depositCount()` or `getRoot()`, with a `latest`, `safe`, `finalized` or missing block tag, is answered by a **vote** instead of being forwarded. A call to the bridge that starts with either selector but is not that exact shape (another block tag, an extra field, trailing data) is refused, never forwarded.

The vote counts Rome's own node (the answer its proxy gives to the two calls) and the Solana RPC providers that the signer is configured with (one to four; on Rubicon, three independent providers). Each provider is asked for the bridge's storage account straight from Solana, at finalized commitment, and the relay decodes `depositCount` and the frontier (`_branch`) from it and recomputes the root, so `(depositCount, root)` is always the pair of one node's one state. The account must be owned by the Rome EVM program. A node that gives no answer, a malformed answer, or an answer that fails these checks is counted as down. The table over the valid answers:

| Valid answers | Result |
|---|---|
| none | stop: a JSON-RPC error to the guard (an error, never a pass) |
| one | that answer |
| two | they agree: that answer. They differ: read every node once more (a node that is down on the retry keeps its first answer); if they still differ, stop |
| three or more | the value that at least two nodes give, if no other value ties it; otherwise stop |

A verdict is reused for 1 s per block tag. A stop is a JSON-RPC error. The relay's code is not in this repository.

What each signer therefore trusts: that a majority of the readers it asks (Rome's node and the Solana providers) give the true state of the Rome bridge, or, if only one reader answers, that one. A single working reader is accepted. The relay protects the guard against one faulty or lagging node; it does not protect against a majority of the readers being wrong. The relay runs on the signer's own host, so the guard's input is under the same operator as the signer.

## Roles and keys involved

Rome holds all of these keys.

| Key | Where it signs |
|---|---|
| AggSender key | The certificate it sends |
| Validator keys (2) | Their signature on a certificate they accept |
| AggOracle key | `insertGlobalExitRoot` on Rubicon (Rome gas) |

Each validator has its own key. The aggchain manager of Rubicon's rollup contract (a Safe on Ethereum) can change the signer set and threshold (`updateSignersAndThreshold` is `onlyAggchainManager`).

## Invariants and what fails closed

- A certificate is valid for AggLayer only with 2 of 3 signatures, and AggLayer checks it with a pessimistic proof ([trust-model](trust-model.md)).
- A validator whose key is not in the on-chain signer set stops at start.
- With the guard on (it is, on Rubicon's AggSender and both validators), a certificate that the Rome bridge's own tree does not back is neither sent nor signed. A failed read, and a vote that stops, is an error, never a pass.
- A render that lacks a variable stops and names it.

## What to look at first

1. `aggsender/exitrootguard/guard.go`: `Check`, `compare`, `readBridgeState`, and the confirm-before-refuse loop.
2. The hook in `aggsender/validator/validate_certificate.go`: the check runs on the bridges the validator built from its own syncers.
3. `config.toml.tmpl`: the two finality settings, and the validator and AggOracle sections.
4. The `appendonlytree.go` change, as it touches the exit tree the certificate is built from.
