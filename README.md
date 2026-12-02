# rome-agglayer-integration

Solgate moves tokens and messages between Rome Rubicon and Ethereum, X Layer and Katana through AggLayer, and on to Solana. Rubicon is an AggLayer sovereign chain whose EVM runs on Solana. A token bridged from Ethereum arrives on Rubicon as a real SPL token, held by an EVM wallet or by a Solana wallet, and can be sent back the same way. Solgate's contracts are on Rubicon only; the bridges on the other chains are Polygon's.

This repository holds the code of that integration: the smart contracts, the deploy tooling, the backend, the web app, the AggKit configuration and the AggKit patch set, with their tests and notes.

## How this repository relates to the deployed system

- **Contracts.** Rubicon runs these contracts. `contracts/src` is byte for byte the source of the contracts deployed on Rubicon, so the deployed-code comparison in [docs/notes/contracts.md](docs/notes/contracts.md#deployed-code-matches-this-source) holds for it. Its comments were not touched.
- **App.** The backend, the web app and the deploy tooling are the code of the deployed app. They differ from it only in the ways listed in [Differences from the deployed code](#differences-from-the-deployed-code): a few operations modules are left out, comments and the text of some strings and test fixtures are rewritten, and nothing else.
- **AggKit.** `aggkit/` holds the configuration templates, the renderer, the profiles and the patch set. AggKit itself is Polygon's and is not vendored. `aggkit/profiles/ethereum-mainnet.env` carries the finality setting that Rubicon's AggSender runs on mainnet now, `LatestBlock/-14` for the AggSender's `BlockFinalityForL1InfoTree`. Two lines of this tree come from a source revision later than the one the rest was taken from: that profile value, which had `LatestBlock/-6` there, and the validator line of `aggkit/config.toml.tmpl` (`BlockFinalityForL1InfoTree` under `AGGKIT_PROCESS=validator`), which reads `L1_INFO_TREE_BLOCK_FINALITY` (the info tree's `LatestBlock/-6` in the profile) and read `AGGSENDER_BLOCK_FINALITY_FOR_L1_INFO_TREE` there. These are settings, not comments: with the earlier template and this profile the validators would check certificates at `-14`; with the template here they use the info tree's `-6`.
- **Token registry.** The backend (`REGISTRY_RAW_BASE` in `backend/src/api/registry.ts`) and the deploy tooling (`INTERNAL_REGISTRY_RAW_BASE` in `deploy/src/foreign.ts`) read Rome's token registry from `https://raw.githubusercontent.com/rome-protocol/registry`, with a GitHub App credential (`backend/src/api/registry-auth.ts`). The registry itself is not public. Both URLs are constants in code (the ref is the setting `REGISTRY_REF`), so a build that reads another registry changes them.

## What is live

- Rome Rubicon (EVM chain id 7531, AggLayer network 31), connected to Ethereum mainnet (network 0), X Layer (network 3, chain 196) and Katana (network 20, chain 747474). The app lists them at `GET https://solgate.romeprotocol.xyz/v1/chains`.
- The app at `solgate.romeprotocol.xyz`. The state of every feature switch is public at `https://solgate.romeprotocol.xyz/v1/switches`.
- X Layer and Katana: Solgate deploys nothing there. Their bridge services (AggKit `v0.11.1`, rendered from `aggkit/config.chain.toml.tmpl` with `aggkit/profiles/xlayer.env` and `katana.env`) index those chains' bridges for the API. They sign nothing. A user claims on those chains with their own wallet.
- Rubicon runs the security-relevant switches below. The full list is in [docs/notes/app.md](docs/notes/app.md#switches).

| Switch | Rubicon |
|---|---|
| `solanaCallPath` | `one-signature` |
| `solanaWalletGuards`, `solanaFold`, `claimGuards` | ON |
| `receive`, `autoClaimDeposits` | ON |
| `messages`, `messagesSolanaWallet` | ON |
| `assetBook`, `factoryV6` | ON |
| `inbound`, `outbound`, `reports` | ON |
| `setupBySolgate`, `solanaSetupRelay`, `openListing`, `token2022Out`, `messageAutoClaim`, `bridgeLinks`, `ataRepair`, `fee` | OFF |

The service behind `reports` is one of the left-out modules (below), so a build of this repository publishes `reports: false`.

- The exit-root guard (AggKit patch) is ON for the AggSender and both validators ([docs/notes/aggkit.md](docs/notes/aggkit.md)).

## Differences from the deployed code

Every file under `contracts/`, `deploy/`, `aggkit/` (the templates, the profiles and `render.sh`), `backend/`, `web/` and the root build files is the file of the deployed code, except for the differences listed here. Nothing else was changed: no logic, no setting, no file that is not listed.

**1. Operations modules that are left out.** They exist for Rome's own operations and cannot be published without changing what they do. Each is left out whole:

- the Report service, `backend/src/reports/` (8 files), which stores a report and posts it to a team channel through a webhook, with its test `backend/test/reports.test.ts`;
- the token-account repair's key loading and assembly, `backend/src/routes/repairkey.ts` (it reads the paying Solana key from the host's secret store) and `backend/src/routes/repairconfig.ts`, and the worker half that makes a new adapter's accounts ready, `backend/src/worker/adapterready.ts`, with its test `backend/test/adapter-ready.test.ts`. The repair logic that takes its key as an argument, `backend/src/routes/atarepair.ts`, stays.

On Rubicon the `ataRepair` switch is OFF, and the `reports` switch only draws the page's Report button; neither is on a bridge path. Without these modules a build of this repository answers 404 on `POST /v1/reports`, publishes `reports: false`, and, with `AGGLAYER_ATA_REPAIR` on, repairs no token account.

**2. Edits that the left-out modules force.** Each is a removal. The only tokens added are `false` in `app.ts` and `const` in `services.ts`.
- `backend/src/app.ts`: the Report service's import, its dependency and its route registration are removed; `GET /v1/switches` publishes `reports: false`.
- `backend/src/server.ts`: the Report service's imports and wiring are removed.
- `backend/src/api/openapi/paths.ts`: the `POST /v1/reports` entry is removed, so the description matches the routes.
- `backend/src/api/openapi/errors.ts`: the four error codes that only the Report route answered (`unsupported_media_type`, `forbidden`, `bad_report`, `report_failed`) are removed from the table; `schemas.ts` rewords the description of the error object's `field` property (a string).
- `backend/src/api/services.ts`: the import of the repair assembly and the one line that built the repair from the settings are removed; `let ataRepair` becomes `const`, because it is no longer reassigned.
- `backend/src/worker/main.ts`: the adapter-ready wiring (its imports, its construction, its metrics and its start) and the hot key's pass-through option are removed.
- `backend/src/config.ts`: the settings that only the left-out modules read are removed (the report settings, and the token-account repair's key name and limits). The switches `AGGLAYER_REPORTS` and `AGGLAYER_ATA_REPAIR` stay.
- Tests: `backend/test/ata-repair.test.ts` loses its block on the paying key (and two imports); `backend/test/claim-guards.test.ts` loses the test of the removed repair settings and the test that the API refuses to start without a key; `backend/test/openapi.test.ts` no longer passes a Report service and no longer reads `backend/src/reports/` in its two scans of the error texts; `web/src/report/report.test.ts` loses its check of the code list that `backend/src/reports/codes.ts` copied.
- `backend/.env.example`, `backend/README.md` and `docs/notes/app.md` no longer list the removed settings and files.

**3. What this packaging also leaves out.** This repository holds the parts that concern the bridge. It does not hold: the services that watch the chain, with their tests; a helper contract that is not one of the Solgate contracts, with two tests; the AggKit run files and their tests (container run files, key and keystore scripts, log and rate scripts, the profiles of other chains, and the 20 renderer, template and run tests); the operations and end-to-end tooling and the scripts that rehearse a bridge freeze; the design and planning documents, runbooks and user guide of the deployed code's own repository (this repository's `docs/` replaces them; `docs/openapi/messages.yaml` is the backend's file); `web/src/guide/guide.test.tsx`, which reads the user guide; the continuous-integration workflows; and files of tooling configuration. Because of this:
- `pnpm-workspace.yaml`, `pnpm-lock.yaml` and `.gitignore` lose the entries of the packages and folders that are not here (the end-to-end and operations workspace packages, the lock entries only they needed, one SDK build approval, the ignore entries for their run folders, and an editor-tool folder entry). Nothing is added.
- `eslint.config.js` loses its one block that gave Node globals to `.mjs` files of folders that are not here (`docker/`, `probes/`, `scripts/` and `aggkit/*.mjs`); its ignore list and the two shared rule sets are unchanged.
- Seven test files read or import something that is not here and each loses only that part: `backend/test/examples-check.test.ts` (a block that reads the agent guide, and the four imports only it used), `backend/test/messages-example.test.ts` (one test that reads a document that is not here), `backend/test/served-words.test.ts` and `backend/test/openapi-texts.test.ts` (the guide is taken out of their loops, with its constant and one import, and the second also loses two assertions and one test about the guide's own text), `backend/test/no-symbol-index.test.ts` (it no longer scans the end-to-end folder), `deploy/test/unit/unblock-mint.test.ts` (it no longer imports a step planner of the operations tooling; the test that used it asserts `expect(out.unblockPlan).toBeDefined()`), and `web/src/app/network.test.tsx` (it drops its check of a container environment file).

**4. The clock fix.** `web/src/newscreens/pages.test.tsx` pins a fake clock (`vi.useFakeTimers({ toFake: ["Date"] })`, `vi.setSystemTime(new Date("2026-10-30T12:00:00Z"))` and `vi.useRealTimers()`): its fixtures are dated 2026-10-30, and the page shows a date once a row is over 30 days old, so the test fails after that. The code under test is not changed.

**5. Fonts.** The app's brand sans and serif are proprietary fonts of a third party and are not redistributed here. Proprietary fonts are not included; the app falls back to system fonts. The files `web/src/app/fonts/UntitledSans-*.woff2` and `UntitledSerif-*.woff2` are removed, and with them:
- `web/src/app/layout.tsx` no longer builds the `sans` and `serif` font loaders (its `localFont` calls for them) and puts only the mono font's class on the root element;
- `web/src/app/globals.css` defines `--font-sans: system-ui` and `--font-serif: Georgia`, the two custom properties that the loaders defined, so the stacks `--sans` and `--serif` (and their later entries, `"DM Sans"`, `Literata`, `Georgia`) are used as written;
- `web/src/app/fonts.test.ts` now expects the two IBM Plex Mono files and their licence text, one font loader, and the two system definitions;
- the three `@font-face` lines of `web/card/solgate-card.html` that named the removed files are removed. `web/public/solgate-card.png` and the screenshots in `web/public/guide/` were rendered with those fonts and are kept as images.

IBM Plex Mono (SIL Open Font License 1.1) stays, with its licence text next to the two files, `web/src/app/fonts/IBMPlexMono-OFL.txt`. The two files `IBMPlexMono-Regular.woff2` and `IBMPlexMono-Medium.woff2` are replaced by IBM's own release files, unmodified (`fonts/complete/woff2` of `@ibm/plex-mono` 2.5.0; hashes in `NOTICE`), because the files of the deployed code were a subset cut for the web build, which is not IBM's release. `web/src/app/fonts.test.ts` replaces its "under 20 kB" check with a check of the two sha256 hashes, and its comment and the comment in `web/src/app/layout.tsx` no longer say the font is cut to Latin. Every other image in `web/` is Rome's own mark, icon or screenshot of the app.

**6. The AggKit signer method.** `aggkit/config.toml.tmpl` named one cloud key store's signer method in two places, the validator's `Signer` and the AggOracle's `PrivateKeys` entry in `kms` and `committee` mode. Both now read `Method = "${AGGKIT_SIGNER_METHOD}"`. `aggkit/render.sh` is unchanged: like every other variable, one that a kept line names and that is unset stops the render and is named. `aggkit/profiles/ethereum-mainnet.env` leaves it unset, with a one-line comment that it is AggKit's signer method for the deployment's key store, and [docs/notes/aggkit.md](docs/notes/aggkit.md) describes it. A deployment sets it in the environment to the method that AggKit has for its key store.

**7. Comments, strings, fixtures and names rewritten for publication.**
- Comments: in every code, test, template, profile and configuration file, comments were reworded or removed to drop internal names, labels and references. The comments of `contracts/src` were not touched.
- Strings that a program prints or a test asserts, and test titles: reworded only to drop internal content (references to design notes, review and planning labels, and host and tool names). Where a test asserts such a string, the assertion was changed with it (the regular expressions are listed below). The user-agent string that the app sends now starts with `solgate`. A few messages that named the registry repository now say "the registry repository" (`deploy/src/foreign.ts`, `deploy/src/assetbook-cli.ts`, `deploy/src/foreign-cli.ts`, `backend/src/api/registry.ts`); the registry URL constants are unchanged, and the tests that check the registry URLs hold the URL as a literal.
- Test fixtures: the Solana wallet address used as an example in the web tests (and the short form of it that those tests assert), and the destination address and the transaction hash in `backend/test/fixtures/claim-asset-2026-10-30.json`, are freshly generated test values (each test still checks the same thing; the calldata fixture carries the new destination). The symbol and mint of one legacy test token in `web/src/newscreens/activityFilters.mounted.test.tsx` and `backend/test/token-keys.test.ts` are renamed. The symbol and name of the test token that `backend/test/foreign-list-fresh-start.test.ts` and `web/src/newscreens/claimRowLogo.test.tsx` use only as a label (`SGS2`, with its name) are now `STK` and "Sample Token" ("Sample token" in the web test). Fixture host names are placeholders (`*.example`, `*.example.test`). One token symbol and one hash seed in Solidity test fixtures changed text, and the `source` note in `contracts/test/fixtures/text-vectors.json` and its generator no longer cites a design document.
- Names: the workspace packages are `@solgate/backend`, `@solgate/deploy`, `@solgate/web` and the root `rome-agglayer-integration`. Ten test files with review or planning labels in their names were renamed (the test contract inside each of the five Solidity ones with them): `backend/test/bounded-logo-reads.test.ts`, `backend/test/messages-guards.test.ts`, `backend/test/openapi-texts.test.ts`, `deploy/test/unit/verify-v8.test.ts`, `web/src/newscreens/unverifiedMarks.test.tsx`, and in `contracts/test/` `AssetBookFailClosed`, `MintReaderNames`, `BridgeClaimVector` (with `fixtures/bridge-claim.json`), `SplAdapterFactoryBegin` and `SplAdapterFactoryVerifyOrigin`. The renames change only names and text: the test titles in `messages-guards`, `verify-v8` and `unverifiedMarks` were reworded to drop their labels, `BridgeClaimVector`'s `VECTOR` path constant points at the renamed fixture file, and its interfaces `IR7Ger`, `IR7Bridge` and `IR7Errors` are now `IClaimGer`, `IClaimBridge` and `IClaimErrors`, with the salt text `keccak256("eth adapter salt")`. Six Solidity test functions with review, planning or decision labels in their names were renamed, and one comment and one local variable with them: `test_RoundNinesConstructionIsRefused_TheLeafTreesRootInjectedAsG` in `BridgeClaimVector` is now `test_TheTreesOwnRootInjectedAsTheGerIsRefused`; `test_EveryMintVectorIsReadAsLane1aSaysAndGivesTheSameVerdict` in `MintReaderSharedVectors` is now `test_EveryMintVectorIsReadAsTheSharedFileSaysAndGivesTheSameVerdict`; `test_EveryTextVectorOfLane1aGivesTheSameOutputOrTheSameRefusal` and `test_TheControlAndFormatTableOfLane1aMatchesIsControlOrFormat` in `MplMetadataSharedVectors` are now `test_EveryTextVectorOfTheSharedFileGivesTheSameOutputOrTheSameRefusal` and `test_TheControlAndFormatTableOfTheSharedFileMatchesIsControlOrFormat`; `test_RecordKeepsOneRomeTokenPerMintWhoseNameFollowsTheD1Rule` and `test_RecordKeepsAWrapperWhoseNameIsNotTheD1NameOffTheListUnlessItIsGrandfathered` in `AssetBook` are now `test_RecordKeepsOneRomeTokenPerMintWhoseNameFollowsTheNamingRule` and `test_RecordKeepsAWrapperWhoseNameIsNotTheRomeNameOffTheListUnlessItIsGrandfathered`, the local variable `d1` in `AssetBook.t.sol` is now `expectedName`, and the comment of the second begins "The first record" (it began with a finding label). No other test body changed.
- In the test files, `backend/test/token-keys.test.ts` renames the constant `H12` to `LEGACY`.
- Documentation: `README.md`, `docs/` (except `docs/openapi/messages.yaml`, which is the backend's file), `audits/` and `aggkit/patches/` are written for this repository. The READMEs of `backend/`, `contracts/`, `contracts/pinned/`, `deploy/` and `web/`, `contracts/test/fixtures/asset-naming/SOURCE.md` and `NOTICE` are rewritten documentation. `aggkit/patches/rome-aggkit.patch` is Rome's AggKit change set against the upstream commit in `aggkit/patches/BASE`, without the fork's CI files and its notes file. `aggkit/patches/LICENSE-MIT` and `aggkit/patches/LICENSE-APACHE` are AggKit's two licence texts, unchanged from that commit, added beside the patch because it carries AggKit's own lines; `NOTICE` says that Rome's changes in the patch are offered under AggKit's licence (`MIT OR Apache-2.0`). `contracts/lib/openzeppelin-timelock-5.1.0/LICENSE` (the MIT text) is added, and the line of `contracts/lib/openzeppelin-timelock-5.1.0/README.md` that pointed to `docs/VERSIONS.md` is replaced by a line about that `LICENSE`.

**How the differences were checked.** Each TypeScript, TSX and JavaScript file of this tree (449 files that differ in bytes from the deployed code's file, with the renames above) was compared with the file of the deployed code by its syntax tokens, with comments ignored and the contents of string literals ignored (regular expressions, identifiers, numbers and operators compared exactly), and then every string that changed was read one by one. The Solidity files outside `contracts/src` were compared the same way. 419 of the 449 pairs have identical tokens. The 30 that do not are all listed above and here, and no other token differs:
- the left-out modules and their wiring (item 2): `backend/src/app.ts`, `backend/src/server.ts`, `backend/src/api/services.ts`, `backend/src/api/openapi/errors.ts`, `backend/src/api/openapi/paths.ts`, `backend/src/worker/main.ts`, `backend/src/config.ts`, `backend/test/ata-repair.test.ts`, `backend/test/claim-guards.test.ts`, `backend/test/openapi.test.ts` and `web/src/report/report.test.ts`;
- what the packaging leaves out (item 3): `backend/test/examples-check.test.ts`, `backend/test/messages-example.test.ts`, `backend/test/served-words.test.ts`, `backend/test/openapi-texts.test.ts`, `backend/test/no-symbol-index.test.ts`, `deploy/test/unit/unblock-mint.test.ts`, `web/src/app/network.test.tsx` and `eslint.config.js`;
- the clock fix (item 4): `web/src/newscreens/pages.test.tsx`;
- the fonts (item 5): `web/src/app/layout.tsx` (a comment and the loaders) and `web/src/app/fonts.test.ts`;
- regular-expression literals and identifiers of tests, changed to drop internal text and the wallet address of a real account: `backend/test/internal-names.ts` (the "a session or lane" entry is now `/\b(lane|session)\b/i`, and two entries that named internal repositories and tools are removed; its "a ruling" entry is as before), `web/src/app/csp.test.ts` (two provider names left a negative pattern), `web/src/newscreens/icons.test.tsx` and `web/src/newscreens/shellA11y.test.tsx` (the short form of the test wallet address), `deploy/test/anvil/assetbook.test.ts` (the gate's label and a check name left two patterns), `deploy/test/unit/assetbook.test.ts` (four expected messages, reworded with the program's own messages), `deploy/test/unit/foreign.test.ts` (the pattern of the message "REGISTRY_AUTH_TOKEN is required to read ...", which now says "the registry repository") and `backend/test/token-keys.test.ts` (the identifier `H12`, now `LEGACY`, twice).

The same comparison was made for `contracts/test`: the only token changes are the renamed test contracts, interfaces, functions and local variable of item 7. The non-code files of the deployed code (templates, profiles, environment examples, stylesheets, the probe page, package manifests, `.gitignore`, `pnpm-workspace.yaml`, fixtures and generators) were compared line by line: they differ only in comments, the package names, the lines named in items 2, 3, 5, 6 and 7 (`backend/.env.example` also no longer lists the settings of the left-out report, repair and watcher modules), and the two finality lines described above (the AggKit profile's value and the template's validator line). `contracts/src` is identical byte for byte.

## Terms

[docs/notes/glossary.md](docs/notes/glossary.md) defines the Rome terms the notes use. One is used throughout: **E1** is Rome's SPL wrapper factory (in the public `rome-solidity` repository). It makes and names an ERC-20 wrapper for an SPL mint. `E1'` and `E1''` are its later versions, and `legacy` factories are the earlier ones.

## Layout

| Folder | What it holds |
|---|---|
| `contracts/` | Solidity: `SplAdapterFactory`, `SplAdapter`, `SplPassThrough`, `AssetBook`, `MintReader`, `MplMetadata`, `RomeGasPlaceholder`, with Foundry tests. `lib/` holds Polygon's `agglayer-contracts` (a submodule, pinned) and two committed third-party artifacts (OpenZeppelin `TimelockController` 5.1.0, Safe 1.4.1) |
| `deploy/` | TypeScript tooling that deploys Polygon's sovereign-chain bridge and global exit root manager on Rome unchanged, the Solgate contracts, and checks every role afterwards |
| `backend/` | The API (Fastify, Postgres, Redis), the transfer recorder and the claim worker |
| `web/` | The app (Next.js) |
| `aggkit/` | AggKit configuration templates, a renderer, per-chain profiles, and `patches/` with Rome's patch set on AggKit |
| `docs/` | Architecture, [how Rome's setup differs from a standard AggLayer chain](docs/MAJOR-DIFFS.md), technical notes, and the OpenAPI description of the messages routes that the backend serves |
| `audits/` | A link to the published audit reports of Rome's EVM ([audits/README.md](audits/README.md)) |

## Build and test

Contracts need Foundry **v1.5.1** and the submodule. The first build with solc 0.8.28 (optimizer 200, via-IR, Shanghai) takes about ten minutes.

```
git submodule update --init
cd contracts
forge fmt --check
forge build
forge test                                   # 766 tests in 35 suites
FOUNDRY_PROFILE=steps forge test             # 5 step-count tests
FOUNDRY_PROFILE=rgp forge build --contracts src/RomeGasPlaceholder.sol   # rebuilds the RGP runtime
```

TypeScript needs Node 24 or later and pnpm 12.9.1. The Rome SDK (`@rome-protocol/sdk`) is a GitHub dependency, so the install needs network access to GitHub. `backend/` and `deploy/` pin the tag object `b9767610` (v0.4.0), which resolves to the commit `45193d84` that `web/` pins.

```
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm build
pnpm test                                    # backend, deploy (unit) and web
pnpm --filter @solgate/deploy test:anvil     # needs `anvil` on PATH and contracts/out from forge build
```

The backend tests that use the data layer run only when `TEST_DATABASE_URL` (Postgres 17) and `TEST_REDIS_URL` (Redis 7) are set; otherwise they skip. The Playwright tests in `web/browser` are not part of `pnpm test`.

Counts from the full run of this tree on 2026-12-02, on a Linux build machine, from a fresh copy of the files of the commit, with Foundry v1.5.1, Node 24.14.1, pnpm 12.9.1, and Postgres 17 and Redis 7 for the backend (`TEST_DATABASE_URL` and `TEST_REDIS_URL` set). In the order run: `forge fmt --check`, `forge build`, `forge test` (766 passed in 35 suites) and `FOUNDRY_PROFILE=steps forge test` (5 step-count tests) pass, and the `rgp` build succeeds; `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint` and `pnpm build` pass; backend 2,419 passed (18 skipped) in 145 files; deploy unit 451 passed in 23 files, run after `forge build` (so the tests that need `contracts/out` ran); anvil 65 passed in 5 files; web 3,367 passed in 256 files, run as `pnpm exec vitest run --maxWorkers=4` in `web/`. `pnpm test -- --maxWorkers=N` passes the flag to vitest as a file filter, not as a setting. With every core busy, the 2,000-row test in `web/src/newscreens/listPaging.mounted.test.tsx`, which renders its rows after a fixed wait, can time out, so the web suite is run on its own. `gitleaks` (8.30.1, default rules, `gitleaks dir` on the files of this tree, the pinned submodule excluded) scanned 10.25 MB and found no leak. The submodule was at `110bda5a`.

AggKit is not built here, and the tests of its renderer and templates are not in this repository. To rebuild Rome's AggKit, check out `agglayer/aggkit` at the commit in `aggkit/patches/BASE` and run `git apply aggkit/patches/rome-aggkit.patch` ([docs/notes/aggkit.md](docs/notes/aggkit.md)).

## Deployed addresses

Read on chain on 2026-12-01. Rubicon is read at `https://rubicon.mainnet.romeprotocol.xyz`.

**Rome Rubicon (chain id 7531, AggLayer network 31)**

| Contract | Address |
|---|---|
| Bridge (proxy) | `0x9ec403b8c82d93ffb05bc42e7d6f1a11ac06d4c3` |
| Bridge implementation | `0xa9d88b67b978e99cb628bf8d3c5694e0dd8f3255` |
| Global exit root manager (proxy) | `0x483507f1739afdb47f504e86f9f9db70fb1d2336` |
| Global exit root manager implementation | `0x871b6f85ab42d57ab003109c043e610b649e19a7` |
| Proxy admin (owner: the timelock) | `0x8e1801cc63a850b8424316949e2deb4dd48c04e0` |
| Wrapped-token implementation (bridge) | `0xe1cb899102e97dce3684d61cea0762f11cc33481` |
| Bridge library | `0x307aae49e696365acc223033dc005aa0365ac5c5` |
| `SplAdapterFactory` (v8) | `0xcfb58a2050666871c3c279fc4e70c6f7c6cd4ce1` |
| `AssetBook` (the bridge manager) | `0x843be662ea2cd45455161d5fcdae43e048e7606a` |
| `MintReader` | `0xc938f8b9be3fb324249b39500d38dee71a764bcc` |
| Timelock (OpenZeppelin `TimelockController` 5.1.0, min delay 3600 s) | `0x5564ebe51008a020a5172ce6d7660726d32e705e` |
| Admin Safe (1.4.1, 3 of 5) | `0xc1cf17c0e91effe28b0d70dba118d5d8a5ae6cf4` |
| Fast Safe (1.4.1, 2 of 3) | `0x5d54cad482f0497b6154ff99bbbd037408459d7f` |
| ETH adapter (`SplAdapter`; the bridge's `WETHToken`) | `0xff69297bf25b6f58d1aeb76c397d0f82c60b1e7c` |
| Example adapter, USDT (`SplAdapter`) | `0x18d526d4dddb93dd275b9a099625fe605e541168` |
| Its pass-through (`SplPassThrough`, empty code by design) | `0xe075954b7c1bb9d90d7c3f83bca3faa57df212ee` |
| Rome's SPL wrapper factory (E1) | `0x7de9f216f0ce5a2966e827abe823b1f245c143b7` |
| Rome's earlier SPL wrapper factory (read only, for grandfathered mints) | `0x4068aa7482dc15e9f78e22fbe0f884531c83ae6e` |
| WETH token the bridge made at deploy (supply 0, no longer the bridge's WETH) | `0xab91f501ee865dc887055cf2178e7f4a11d2d93f` |
| Safe 1.4.1 singleton / proxy factory / fallback handler | `0x409c2b5685e3c15e01c0e61d1d533b1810a801f7` / `0xc15d6c55842ade240181f279bebecc4abf8f30d8` / `0xfef32b11a6d95b80048785f95438a946e9968134` |

`SplAdapterFactory` is version 8 of the factory. The `factoryV6` switch selects its four-argument `metadata(originNetwork, originToken, metadataAccount, bump)` ABI, which v8 keeps.

**Ethereum mainnet (Polygon's contracts, unchanged)**

| Contract | Address |
|---|---|
| Rollup manager | `0x5132a183e9f3cb7c848b0aac5ae0c4f0491b7ab2` |
| Bridge | `0x2a3dd3eb832af982ec71669e178424b10dca2ede` |
| Global exit root manager | `0x580bda1e7a0cfae92fa7f6c20a3794f169ce3cfb` |
| Rubicon's rollup contract (rollup id 31; `AggchainECDSAMultisig`) | `0xe5e3cfa12615547d465d9ec67c41e5d5e3375d1c` |
| Rome Gas Placeholder, RGP (Rubicon's gas token, network 0) | `0x05df1e76d6b302b38ad70214133fe01061e81ae8` |
| POL token | `0x455e53cbb86018ac2b8092fdcd39d8444affc3f6` |
| Admin of the rollup contract (Safe, 3 of 5) | `0x8aafbcafb915989f8e46942778c40e367bed22bb` |

**Solana mainnet**

| Program | Address |
|---|---|
| Rome EVM program | `RomePq9X3iAoTr813HR7uRarafFDUJty6GdiEceYpzX` |

The deployed code of the Solgate contracts and of Polygon's bridge and global exit root manager was compared with the sources here: see [docs/notes/contracts.md](docs/notes/contracts.md#deployed-code-matches-this-source).

## Read next

- [docs/MAJOR-DIFFS.md](docs/MAJOR-DIFFS.md): how Rome's setup differs from a standard AggLayer chain, with where each difference is in the code.
- [audits/README.md](audits/README.md): a link to the published audit reports of Rome's EVM.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): the system and the four main flows, with diagrams.
- [docs/notes/trust-model.md](docs/notes/trust-model.md): who can do what, and what Solgate never holds.
- [docs/notes/contracts.md](docs/notes/contracts.md): each contract, its roles and what fails closed.
- [docs/notes/agglayer-sovereign-chain.md](docs/notes/agglayer-sovereign-chain.md): how Rome joins AggLayer, and `deploy/`.
- [docs/notes/aggkit.md](docs/notes/aggkit.md): the AggKit configuration and the patch set.
- [docs/notes/solana-wallet-path.md](docs/notes/solana-wallet-path.md): how a Solana wallet sends out of Rome and takes a deposit.
- [docs/notes/app.md](docs/notes/app.md): backend, worker and web.
- [docs/notes/messages.md](docs/notes/messages.md): AggLayer messages through Solgate.
- [docs/notes/glossary.md](docs/notes/glossary.md): the Rome terms.

## Licence

See `LICENSE` and `NOTICE`.
