# Architecture

Solgate has three layers. Terms such as E1, the proxy and the Rome precompiles are defined in the [glossary](notes/glossary.md). The chain layer is Polygon's AggLayer contracts on Ethereum and on Rome Rubicon, plus Solgate's contracts on Rubicon. The AggKit layer is the off-chain software that builds and signs Rubicon's certificates and indexes the bridges. The app layer is the web app, the API and a worker.

## 1. The system

```mermaid
flowchart LR
  subgraph ETH["Ethereum"]
    RM["Rollup manager"]
    L1B["L1 bridge"]
    L1G["Global exit root manager"]
    RGP["RGP gas-token placeholder"]
  end

  AL["AggLayer<br/>certificates, pessimistic proofs"]

  subgraph ROME["Rome Rubicon (AggLayer network 31)"]
    RB["Sovereign bridge<br/>(Polygon, unchanged)"]
    RG["Global exit root manager<br/>(Polygon, unchanged)"]
    subgraph SG["Solgate contracts"]
      F["SplAdapterFactory"]
      BK["AssetBook<br/>(bridge manager)"]
      MR["MintReader"]
      AD["SplAdapter<br/>one per foreign token"]
      PT["SplPassThrough"]
    end
    TL["Timelock"]
  end

  subgraph SOL["Solana"]
    SPL["SPL mints and token accounts"]
    WAL["Wallet accounts"]
  end

  subgraph AK["AggKit (Polygon's, plus Rome's patch)"]
    AS["AggSender"]
    VAL["Two validators"]
    AO["AggOracle"]
    BS["Bridge service<br/>per chain"]
  end

  subgraph APP["Solgate app"]
    WEB["Web"]
    API["API"]
    WK["Worker<br/>claims, recorder"]
  end

  AS -->|certificate| AL
  VAL -.->|sign| AS
  AL -->|settles| RM
  RM --- L1B
  L1B --- L1G
  AO -->|reads| L1G
  AO -->|insertGlobalExitRoot| RG
  BS -->|reads| L1B
  BS -->|reads| RB
  AS -->|reads| RB

  BK -->|"map tokens<br/>(bridge manager)"| RB
  F -->|"setup, map"| BK
  BK --> MR
  RB -->|"mint, burn"| AD
  AD --> PT
  AD -->|"precompiles"| SPL
  MR -->|"reads mint bytes"| SPL
  TL -->|owns| F
  TL -->|owns| BK

  WEB --> API
  WEB -->|"signs in wallet"| WAL
  WAL -->|"v1 transactions"| RB
  API --> BS
  API --> RB
  WK --> API
  WK -->|"claims (Rome gas)"| RB
```

What the parts are:

- **Other chains.** X Layer and Katana connect to Rubicon through the same AggLayer. Solgate deploys nothing there; a bridge service per chain indexes its bridge for the API.
- **Ethereum.** Polygon's contracts. The rollup manager registers Rubicon as rollup 31 and verifies its certificates. The L1 bridge holds the tokens that were bridged to Rubicon. The global exit root manager records the global exit root that proves deposits and exits. RGP is the token that Rubicon declares to the bridge as its gas token; it has no supply (see [agglayer-sovereign-chain](notes/agglayer-sovereign-chain.md)).
- **AggLayer.** Receives Rubicon's certificates from the AggSender, checks them with a pessimistic proof, and settles them on Ethereum.
- **Rome Rubicon.** The sovereign bridge and the global exit root manager are Polygon's contracts, deployed unchanged. Solgate adds an asset book, an adapter factory, a mint reader, and one adapter per bridged token. The adapter is what the bridge calls to mint and burn. It makes and controls a real SPL mint on Solana through Rome's precompiles ([contracts](notes/contracts.md)).
- **Solana.** SPL mints and token accounts hold the balances. A Solana wallet has a Rome account derived from its public key and signs Rome transactions as Solana v1 transactions ([solana-wallet-path](notes/solana-wallet-path.md)).
- **AggKit.** AggSender builds the certificate, two validators co-sign it (2 of 3 signers, all keys held by Rome), AggOracle copies the Ethereum global exit root into Rubicon, and a bridge service indexes a chain's bridge for the API ([aggkit](notes/aggkit.md)).
- **Solgate app.** The web app shows the steps and asks wallets to sign. The API quotes, builds the steps, and tracks transfers. The worker records deposits and sends claims on Rome with a key that holds Rome gas only ([app](notes/app.md)).

## 2. Ethereum to a Solana wallet

The user deposits on Ethereum. The Solana wallet then claims on Rubicon and takes the tokens into its own token account, in one transaction when it fits (the Receive flow, switch `AGGLAYER_RECEIVE`).

```mermaid
sequenceDiagram
  autonumber
  actor U as User (EVM wallet)
  participant L1B as L1 bridge
  participant AO as AggOracle
  participant RG as Rome global exit root manager
  participant BS as Bridge service
  participant WK as Worker and API
  actor SW as Solana wallet
  participant RB as Rome bridge
  participant AD as SplAdapter
  participant SOL as Solana (SPL)

  U->>L1B: bridgeAsset(network 31, Rome address of the wallet, amount, token)
  Note over L1B: leaf added, L1 global exit root updated
  AO->>RG: insertGlobalExitRoot (from the L1 global exit root)
  WK->>BS: leaf and proof for the deposit
  Note over WK: sent, settled, ready to claim
  SW->>RB: one v1 transaction: claimAsset(proof) ...
  RB->>RB: check proof against the global exit root, mark claimed
  RB->>AD: mint(Rome address, amount)
  AD->>SOL: route open? pay from escrow, else mint SPL (SPL cached precompile)
  SW->>SOL: ... then transfer_spl_to_signer: tokens to the wallet's token account
```

1. The user calls `bridgeAsset` on the L1 bridge with Rubicon's network id (31) and the Rome address of the Solana wallet (the last 20 bytes of `keccak256(public key)`).
2. AggOracle reads the L1 global exit root and inserts it into Rubicon's global exit root manager.
3. The worker (and the page) record the deposit. The bridge service gives the leaf and its proof once the root is on Rubicon.
4. The wallet signs one v1 transaction made of two Rome calls: `claimAsset` on the Rome bridge, then the Helper's `transfer_spl_to_signer`. If the claim is too large for one transaction (4,096 bytes or 64 accounts), the steps become two approvals.
5. The bridge verifies the proof and calls the adapter's `mint`. The adapter requires its book route to be open, pays from the escrow first and mints only the rest.
6. The move sends the SPL tokens from the wallet's Rome account to the wallet's own token account.

With Receive off, the worker's hot key sends the claim, the tokens land in the wallet's Rome account, and the wallet signs the move later. In neither case does anything push tokens into a Solana wallet without the wallet signing.

## 3. A Solana wallet to Ethereum

```mermaid
sequenceDiagram
  autonumber
  actor SW as Solana wallet
  participant API as API
  participant RB as Rome bridge
  participant AD as SplAdapter
  participant AS as AggSender
  participant VAL as Validators
  participant AL as AggLayer
  participant RM as Rollup manager
  participant WK as Worker
  actor U as User (EVM wallet)
  participant L1B as L1 bridge

  SW->>API: quote: steps for the send
  API-->>SW: fund move, grants, send (only the ones still needed)
  SW->>RB: grants, then bridgeAsset(network 0, recipient, amount, adapter)
  RB->>AD: burn(wallet's Rome address, amount)
  Note over AD: SPL moves into the adapter's escrow
  Note over RB: leaf added to Rubicon's exit tree
  AS->>AS: exit-root guard: tree equals bridge's tree
  AS->>VAL: certificate
  VAL-->>AS: signatures (2 of 3)
  AS->>AL: certificate
  AL->>RM: settle (pessimistic proof)
  WK->>WK: row moves to ready to claim
  U->>L1B: claimAsset(proof from the bridge service)
  L1B-->>U: the original token, released from the bridge
```

1. The API lists the steps: move the wallet's SPL into its Rome account if short, two one-time grants (the Helper's `approve_spl` for the token's wrapper, then the wrapper's `approve` for the adapter), then `bridgeAsset`. Each step is one Solana v1 transaction that the wallet signs.
2. `bridgeAsset` names the adapter as the token. The bridge calls `burn` on it. Rome has no SPL burn, so the adapter moves the SPL into its own escrow in the wrapper.
3. AggSender builds the certificate for the new exits. With the exit-root guard on, it first compares its exit tree with the Rome bridge's tree. The validators check the same and sign. AggLayer verifies and settles on Ethereum.
4. The user claims on Ethereum with their own EVM wallet and pays Ethereum gas.

## 4. An EVM wallet on Rome to Ethereum

```mermaid
sequenceDiagram
  autonumber
  actor U as User (EVM wallet on Rome)
  participant WR as Token wrapper
  participant RB as Rome bridge
  participant AD as SplAdapter
  participant AK as AggKit and AggLayer
  participant L1B as L1 bridge

  U->>WR: one-time grants if short: Helper approve_spl, then approve(adapter)
  U->>RB: bridgeAsset(network 0, recipient, amount, adapter)
  RB->>AD: burn(user, amount)
  AD->>WR: transferFrom(user, adapter, SPL amount)
  Note over RB,AK: leaf, certificate, settlement as in flow 3
  U->>L1B: claimAsset(proof)
  L1B-->>U: the original token
```

The EVM wallet signs ordinary EVM transactions and pays Rome gas. The token the wallet holds is Rome's ERC-20 wrapper of the SPL mint. The steps are the ones of flow 3 without the Solana move: the two one-time grants if short, then `bridgeAsset`. The path from `bridgeAsset` on is the one of flow 3.

## 5. A message

```mermaid
sequenceDiagram
  autonumber
  participant S as Sender (contract or wallet) on the source chain
  participant SB as Source bridge
  participant AK as AggKit and AggLayer
  participant API as API and worker
  actor C as Claimer (anyone)
  participant DB as Destination bridge
  participant R as Receiver contract

  S->>SB: bridgeMessage(destination network, receiver, force, data)
  Note over SB: leaf holds keccak256(data), the data is in the event
  SB-->>AK: certificate or global exit root, as for tokens
  API->>API: record the message, follow it to ready to claim
  C->>DB: claimMessage(proof, data)
  DB->>R: onMessageReceived(origin address, origin network, data)
```

A message is a leaf in the bridge's exit tree, like a token. Anyone can claim it and pays the destination gas. The receiver must check that the caller is the bridge and that the origin is the sender it trusts. Solgate records the message, follows it and serves a ready-made claim step ([messages](notes/messages.md)).

## Where to read next

[Trust model](notes/trust-model.md), [contracts](notes/contracts.md), [app](notes/app.md).
