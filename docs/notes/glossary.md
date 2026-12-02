# Glossary

The Rome terms the other notes use, for a reader who does not know Rome. Each entry says what the term is and where it matters in this repository.

**Rome EVM program.** The Solana program (`RomePq9X3iAoTr813HR7uRarafFDUJty6GdiEceYpzX`) that runs EVM transactions. Rubicon's contracts and state live in accounts owned by this program. A contract on Rubicon can call Solana programs through the precompiles below.

**Proxy, and `rome_emulateCallAccounts`.** The proxy is Rome's JSON-RPC node. It takes an EVM transaction and sends it to Solana as a Solana transaction. `rome_emulateCallAccounts` is a Rome-only method: it emulates a call and returns the Solana accounts the call touches, which the page needs to build a Solana transaction's account list. `deploy/src/rome-chain.ts` recognises a Rome node by asking it this method.

**Rome account (PDA).** Every EVM address has a Rome account on Solana: a program derived address (PDA) of the Rome EVM program, derived from the chain id and the address. A Solana wallet has an EVM address on Rome too: the last 20 bytes of `keccak256(public key)`. Its Rome account is derived from the same key, and the wallet signs Rome transactions with its Solana key ([solana-wallet-path](solana-wallet-path.md)).

**Rome gas, and SOL fees.** Rome's native coin is USDC, and EVM transactions pay Rome gas in it (the worker's keys hold Rome gas). A Solana wallet signs a Solana transaction and pays Solana fees in SOL; it never pays Rome gas. The native coin never crosses the bridge ([agglayer-sovereign-chain](agglayer-sovereign-chain.md)). The Helper precompile can convert gas into lamports (`swap_gas_to_lamports`), which the adapter uses to fund its own account.

**Precompiles.** Addresses that a Rubicon contract calls to reach Solana. The adapter, factory and reader use four:

| Address | Name | Used for |
|---|---|---|
| `0xff..09` | Helper | PDA derivation, creating a mint, converting gas to lamports, SPL approvals and transfers from a Rome account |
| `0xff..05` | SPL cached | Minting an SPL token and approving a spender |
| `0xff..08` | CPI | Invoking another Solana program (Metaplex metadata, a System Program transfer) and reading an account |
| `0xff..07` | System program | PDA derivation |

**E1, the wrapper factory, and wrappers.** E1 is Rome's SPL wrapper factory (in the public `rome-solidity` repository). A wrapper is Rome's ERC-20 view of an SPL mint: the token an EVM wallet on Rome holds and approves. E1 makes a wrapper for a mint and names it. Solgate's adapter registers its own mint with E1. `E1'` and `E1''` are later versions of the factory, and `legacy` factories are earlier ones.

**Grandfathered mints.** Mints that already had a wrapper from an earlier wrapper factory when E1 was made. E1 refuses to make a second wrapper for one (`Grandfathered`). The asset book keeps the hash of the grandfather list it was deployed with and reads the earlier factory only for these mints.

**Treasure wallet (the proxy's treasure account).** A per-chain Solana account that the Rome SDK derives (`treasureWallet`). The page adds it to the account list of the one-signature transaction and of a move to a Solana wallet.

**Iterative and atomic transactions.** An atomic Rome transaction runs to completion inside one Solana transaction. An iterative one is spread over several Solana transactions, which Rome does for a call that is too large for one. Solgate's Solana-wallet steps are atomic: a step that does not fit one Solana transaction (4,096 bytes, 64 accounts) is refused, not split. The adapter is also kept small enough that its deployment by `begin` stays atomic ([contracts](contracts.md)).

**Book mode.** The state of the `assetBook` switch. With it on, the app reads Rome's `AssetBook` and lists and sends only a token that the book records as copied out as the one Rome token of its mint.

**Canonical and legacy forms.** A token can have several forms on Rubicon: an adapter, a wrapper made by an earlier factory, or the bridge's own default ERC-20. The form that the bridge maps for an origin token, and that the book records, is canonical. When the book maps a new form, the form it replaces becomes legacy (`isLegacy`) and is never canonical again.

**Cutover.** The owner's remap of a token that already has supply, passed as the `cutover` flag to `finish` and `map`. Without it the book refuses to replace a form other than the bridge's default ERC-20 while that form has supply.

**Leaf, certificate, global exit root.** Polygon's terms. A leaf is one bridge exit or deposit in an exit tree. A certificate is what the AggSender sends AggLayer to settle Rubicon's new exits. The global exit root is the root over all chains' exit roots that a claim is proved against.
