// Usage: node src/assetbook-cli.ts <deploy|verify|read-mint> --config <json> --env-file <path> --out <json>
// [--send --expect-nonce <n>] [--gas-limit <n>] [--legacy-tx] [--role-moved] [--mint <base58 or 0x hex>]
// [--predecessor <book address>]
// unblock-mint-check | schedule-unblock-mint --mint <base58 or 0x hex> [--log-window <blocks>] (the unblockMint guard, src/unblock-mint.ts; read only, the second plans the timelock steps only when the guard passes)
// prepare-erc20 | schedule-erc20 --tokens <json> --token <label> [--op finish|metadata] (an ERC-20 adapter: src/erc20-adapter.ts)
// ensure-escrow (--tokens <json> --token <label> | --eth | --wsol | --e1-mint <mint>) [--send --expect-escrow <account>] | escrow-check (a wrapper's escrow token account: src/escrow.ts; env switch ESCROW_ATA gates ensure-escrow only, escrow-check reads only)
// ensure-passthrough (--tokens <json> --token <label> | --eth) [--send --expect-nonce <n> [--expect-escrow <account>]] | passthrough-check (an adapter's pass-through account P: src/passthrough.ts; env switch PASS_THROUGH gates ensure-passthrough only, passthrough-check reads only)
// prepare-erc20 [--accept-headroom] (the u64 headroom check: src/headroom.ts; env switch HEADROOM_CHECK)
// prepare-erc20 and schedule-erc20 read decimals, name and symbol of the origin token (ORIGIN_RPC_URL_<network> in the env file) and refuse a mismatch with the tokens file; both also
// refuse a factory whose mint or metadata rent differs from the chain's. verify --tokens <json> adds the three origin rows per token; verify --sibling-rpc <url> [--sibling-rpc <url>...]
// reads no code at every adapter, wrapper, pass-through, book, timelock, MintReader and factory address of the output file on each sibling chain (src/sibling.ts).
// deploy: a DRY RUN until --send. It reads the chain, prints the next step with its decoded call, the deployer's nonce and balance and the
// gas estimate, and sends nothing (no key is read). `--send --expect-nonce <n>` sends exactly that one step (n is the deployer's transaction
// count the dry run printed) and reads its effect back; run it again for the next one. The steps: the MintReader, the TimelockController (its
// pinned artifact; the Admin Safe proposes and executes, the deployer is its temporary admin), the fast Safe as a canceller, the deployer's
// admin role renounced, the AssetBook (the fast Safe its refuser), factory version 2 (rents and uri base in its constructor) and the ETH
// adapter's `prepare` (a fresh random salt, kept in the output file). After the last one the Admin Safe's transactions are in the output
// file (safePlan) for a Safe executor. The book holds no role at deploy and open setup stays off:
// moving the bridge-manager role and switching on are separate steps.
// --predecessor <book>: a SUCCESSOR book (the new naming rule needs a new book; symbols and names are fixed in what a book records). The new book's `predecessor` is
// that book, so the old one can hand the role over; its timelock and MintReader are read off the old book and kept (no MintReader, no timelock, no role steps), and the run
// checks it is a book of the same bridge, home network, legacy factory and refuser. The steps: the book, the factory and the ETH `prepare`.
// move-bridge-manager [--to <book>] [--expect-code-hash <hash>] [--send --expect-nonce <n>]: the first book's `bridge.setBridgeManager(book)`, sent by the sovereign
// admin's key (DEPLOYER_PRIVATE_KEY in the env file; a dry run needs no key). It refuses before signing unless the target is the output file's book (--to must equal it), runs the pinned
// AssetBook code (immutable slots blanked; --expect-code-hash adds the hash the plan recorded, and is required on Rubicon, chain 7531), and reads owner = the timelock, refuser = the fast Safe, homeNetwork = the config's and
// the bridge's, predecessor none and isWriter(factory); and the signer must be the bridge's current manager. A dry run prints the exact call and sends nothing;
// after a send it reads bridgeManager back and runs verify --role-moved (green except the cutover's rows). A successor book never uses it (its predecessor hands the role over through the timelock).
// verify: read only, exits non-zero on any mismatch (--role-moved: the cutover has given the book the role). It also replays the timelock's RoleGranted and RoleRevoked
// events from its creation transaction (a first book's `txs.timelock`; a successor book's config field `timelockCreationTx`, since it keeps its predecessor's timelock) and
// requires the live holders of every role to be exactly: DEFAULT_ADMIN the timelock, PROPOSER and EXECUTOR the Admin Safe, CANCELLER the Admin Safe and the fast Safe, any other
// role id nobody. Each extra holder is a FAIL row naming the role and the account. During the executor key's window it reads FAIL by design: run it after the key
// renounces. The replay is only as complete as the chain's log index. It also requires the timelock to be the pinned TimelockController (its code is the artifact's runtime; a first book's creation input is the deploy data of the config, a successor's starts with the artifact's creation code), no factory but the configured one to be a book writer, every canonical adapter (the bridge's mapping of each origin the bridge's own SetSovereignTokenAddress and NewWrappedToken events and the books' Mapped events name, from the config's bridgeDeploymentBlock, and the WETH slot) to answer book equal to this book (a pre-v5 adapter is a FAIL row), and a predecessor's refuser to be this book's. The handover order: freeze the bridge, move the manager role to the successor, cut over every canonical adapter and the WETH slot, run verify --role-moved (all rows green), only then unfreeze. The config's `expect` block (minOpenSplDecimals, mintReader, originAttester, openSetup, olderFactories, openPathLegacy) states what a recut changes on purpose; deploy/README.md describes each key. read-mint: what the deployed MintReader says of a Solana mint. Addresses are recorded outside this repo.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createPublicClient, createWalletClient, defineChain, http, isAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadAssetBook, loadFactoryV2, loadMintReader, loadTimelock } from "./artifacts.ts";
import { base58ToBytes32, creationBlockOf, loadAssetBookOutput, parseAssetBookConfig, readMint, runAssetBook, verifyAssetBook, type AssetBookOptions } from "./assetbook.ts";
import { loadForeignEnv } from "./env.ts";
import { parseLogWindow } from "./log-window.ts";
import { planUnblockMint, readUnblockGuard } from "./unblock-mint.ts";
import { parseErc20Tokens, planErc20Operation, runErc20Prepare, type Erc20Op } from "./erc20-adapter.ts";
import {
  adapterTarget, checkChainEscrows, describeState, e1MintTarget, ensureEscrow, loadSolanaPayer, metadataEscrowGate, mintWrapperTarget, readChainProbes, recordEscrow, rpcSolanaReader, rpcSolanaSender, type EscrowTarget,
} from "./escrow.ts";
import { readMetadataRent, readMintRent, USER_AGENT } from "./foreign.ts";
import { ensurePassThrough, metadataPassThroughGate, readCanonicalPassThroughs, recordPassThrough, describePassThrough, wireVerifyRows } from "./passthrough.ts";
import { checkHeadroom, checkOriginMetadata, originMetadataReader, originMetadataRows, originSupplyReader, printOriginRows } from "./headroom.ts";
import { siblingRows, siblingTargets } from "./sibling.ts";
import { redact, secretsFor } from "./redact.ts";
import { runBridgeManagerMove } from "./bridge-manager.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string" },
    "env-file": { type: "string" },
    out: { type: "string" },
    "gas-limit": { type: "string" },
    "legacy-tx": { type: "boolean", default: false },
    send: { type: "boolean", default: false },
    "expect-nonce": { type: "string" },
    "role-moved": { type: "boolean", default: false },
    mint: { type: "string" },
    predecessor: { type: "string" },
    tokens: { type: "string" },
    token: { type: "string" },
    op: { type: "string" },
    eth: { type: "boolean", default: false },
    wsol: { type: "boolean", default: false },
    "e1-mint": { type: "string" },
    "expect-escrow": { type: "string" },
    "accept-headroom": { type: "boolean", default: false },
    "sibling-rpc": { type: "string", multiple: true },
    "log-window": { type: "string" },
    to: { type: "string" },
    "expect-code-hash": { type: "string" },
  },
});

// A client error can quote an RPC URL, which may carry a provider credential, so scrub it before printing.
let toScrub: string[] = [];

async function main(): Promise<void> {
  const command = positionals[0];
  if (!["deploy", "verify", "read-mint", "prepare-erc20", "schedule-erc20", "ensure-escrow", "escrow-check", "ensure-passthrough", "passthrough-check", "unblock-mint-check", "schedule-unblock-mint", "move-bridge-manager"].includes(command ?? "") || !values.config || !values["env-file"] || !values.out) {
    throw new Error("usage: <deploy|verify|read-mint|prepare-erc20|schedule-erc20|ensure-escrow|escrow-check|ensure-passthrough|passthrough-check|unblock-mint-check|schedule-unblock-mint|move-bridge-manager> --config <json> --env-file <path> --out <json>");
  }
  const given = JSON.parse(readFileSync(values.config, "utf8")) as Record<string, unknown>;
  // --predecessor makes a SUCCESSOR book: it keeps the predecessor's timelock and MintReader (nothing is deployed for them) and the old book can hand the role over.
  if (values.predecessor !== undefined && values.predecessor.trim() === "") {
    throw new Error("--predecessor is empty: give the predecessor book's address, or leave the flag out for a first book");
  }
  // The config's own "predecessor" counts only when it is set: "" and null mean none (as `parseAssetBookConfig` reads them), so --predecessor may fill them in.
  const configured = given["predecessor"];
  const configSetsOne = configured !== undefined && configured !== null && configured !== "";
  if (values.predecessor !== undefined && configSetsOne && String(configured).toLowerCase() !== values.predecessor.toLowerCase()) {
    throw new Error("--predecessor and the config's predecessor differ: give one");
  }
  const cfg = parseAssetBookConfig(values.predecessor !== undefined ? { ...given, predecessor: values.predecessor } : given);
  const send = values.send === true;
  const env = loadForeignEnv(values["env-file"], (command === "deploy" || command === "prepare-erc20" || command === "ensure-passthrough" || command === "move-bridge-manager") && send);
  const key = env.privateKey ?? "";
  toScrub = [...secretsFor(env.rpcUrl, key), ...secretsFor(env.solanaRpcUrl, key), ...Object.values(env.originRpcUrls).flatMap((u) => secretsFor(u, key))];
  const arts = { mintReader: loadMintReader(), timelock: loadTimelock(), book: loadAssetBook(), factory: loadFactoryV2() };

  const probe = createPublicClient({ transport: http(env.rpcUrl) });
  const chain = defineChain({
    id: await probe.getChainId(),
    name: "target",
    nativeCurrency: { name: "gas", symbol: "GAS", decimals: 18 },
    rpcUrls: { default: { http: [env.rpcUrl] } },
  });
  const pub = createPublicClient({ chain, transport: http(env.rpcUrl) });
  const wallet = env.privateKey ? createWalletClient({ account: privateKeyToAccount(env.privateKey), chain, transport: http(env.rpcUrl) }) : undefined;
  const o: AssetBookOptions = {
    log: (l) => console.log(l),
    outPath: values.out,
    legacyTx: values["legacy-tx"] === true,
    readRent: () => readMintRent(env.solanaRpcUrl),
    readMetadataRent: () => readMetadataRent(env.solanaRpcUrl, fetch, env.metadataCreateFee),
    ...(values["gas-limit"] ? { gasLimit: BigInt(values["gas-limit"]) } : {}),
    ...(values["log-window"] ? { logWindow: parseLogWindow(values["log-window"]) } : {}),
  };
  console.log(`${command} on chain ${chain.id}${wallet ? ` as ${wallet.account.address}` : ""}`);

  const solana = rpcSolanaReader(env.solanaRpcUrl);
  const needEscrowSwitch = (what: string) => {
    if (!env.escrowAta) throw new Error(`${what} is off: set ESCROW_ATA=on in the env file`);
  };
  const needPassThroughSwitch = (what: string) => {
    if (!env.passThrough) throw new Error(`${what} is off: set PASS_THROUGH=on in the env file`);
  };
  wireVerifyRows(o, pub, solana, cfg);

  if (command === "escrow-check") {
    const found = await checkChainEscrows(pub, solana, cfg, loadAssetBookOutput(values.out), o);
    for (const f of found) console.log(f.facts ? `${f.facts.state.kind === "exists" ? "ok     " : "MISSING"} ${f.label}: wrapper ${f.facts.wrapper}, escrow account ${f.facts.ata}: ${describeState(f.facts.state)}` : `FAIL    ${f.label}: ${f.problem ?? "not read"}`);
    console.log(`escrow-check: ${found.length} wrapper(s) read, ${found.filter((f) => f.facts?.state.kind === "exists").length} with an escrow account`);
    if (found.some((f) => f.facts?.state.kind !== "exists")) throw new Error("escrow-check: some wrappers have no escrow account (see the lines above)");
    return;
  }
  if (command === "passthrough-check") {
    const probes = await readChainProbes(pub, cfg, loadAssetBookOutput(values.out), o);
    const found = await readCanonicalPassThroughs(pub, solana, probes);
    for (const f of found) console.log(f.facts ? `${f.facts.state.kind === "ready" ? "ok     " : "MISSING"} ${f.label}: P ${f.facts.pAddress}, token account ${f.facts.ata}: ${describePassThrough(f.facts.state)}` : `FAIL    ${f.label}: ${f.problem ?? "not read"}`);
    console.log(`passthrough-check: ${found.length} adapter(s) read, ${found.filter((f) => f.facts?.state.kind === "ready").length} with a ready pass-through account`);
    if (found.some((f) => f.facts?.state.kind !== "ready")) throw new Error("passthrough-check: some adapters have no ready pass-through account (see the lines above)");
    return;
  }
  if (command === "ensure-passthrough") {
    needPassThroughSwitch("ensure-passthrough");
    const out = loadAssetBookOutput(values.out);
    const chosen = [values.token !== undefined, values.eth === true].filter(Boolean).length;
    if (chosen !== 1) throw new Error("ensure-passthrough needs exactly one of --token <label> (with --tokens <json>) or --eth");
    let label: string;
    let adapter: Address | undefined;
    if (values.eth === true) {
      label = "ETH";
      adapter = out.ethPrepare?.adapter;
      if (!adapter) throw new Error("the output file has no ETH adapter: run deploy first");
    } else {
      if (!values.tokens) throw new Error("--token needs --tokens <json>");
      label = values.token ?? "";
      if (!parseErc20Tokens(JSON.parse(readFileSync(values.tokens, "utf8")))[label]) throw new Error(`the tokens file has no token "${label}"`);
      adapter = out.erc20?.[label]?.adapter;
      if (!adapter) throw new Error(`no adapter of ${label} is recorded in the output file: run prepare-erc20 first`);
    }
    const target = await adapterTarget(pub, label, adapter);
    if (typeof target === "string") throw new Error(`there is no wrapper to make a pass-through account for yet: ${target}`);
    const expectPassThrough = values["expect-nonce"];
    if (expectPassThrough !== undefined && !/^\d+$/.test(expectPassThrough)) throw new Error(`--expect-nonce must be the deployer's transaction count as a whole number (the dry run prints it), got "${expectPassThrough}"`);
    // The Solana payer is read only when it is set: a blocked token address needs it for the adoption, anything else does not.
    let sender;
    if (send && (process.env["SOLANA_PAYER_KEYPAIR"] ?? "").trim() !== "") {
      const payer = loadSolanaPayer(process.env);
      toScrub.push(...payer.redactions);
      sender = rpcSolanaSender(env.solanaRpcUrl, payer.keypair);
    }
    const r = await ensurePassThrough(pub, solana, wallet, cfg, o, { send, expectNonce: expectPassThrough === undefined ? undefined : BigInt(expectPassThrough), expectEscrow: values["expect-escrow"] }, { ...target, adapter }, sender);
    recordPassThrough(out, o, r);
    return;
  }
  if (command === "ensure-escrow") {
    needEscrowSwitch("ensure-escrow");
    const out = loadAssetBookOutput(values.out);
    const chosen = [values.token !== undefined, values.eth === true, values.wsol === true, values["e1-mint"] !== undefined].filter(Boolean).length;
    if (chosen !== 1) throw new Error("ensure-escrow needs exactly one of --token <label> (with --tokens <json>), --eth, --wsol, --e1-mint <mint>");
    let target: EscrowTarget | string;
    if (values["e1-mint"] !== undefined) {
      target = await e1MintTarget(pub, cfg.romeSplFactory, values["e1-mint"]);
    } else if (values.wsol === true) {
      if (!cfg.wsolMint) throw new Error("--wsol needs wsolMint in the config");
      target = await mintWrapperTarget(pub, "wSOL", cfg.romeSplFactory, cfg.legacySplFactory, cfg.wsolMint);
    } else if (values.eth === true) {
      if (!out.ethPrepare?.adapter) throw new Error("the output file has no ETH adapter: run deploy first");
      target = await adapterTarget(pub, "ETH", out.ethPrepare.adapter);
    } else {
      if (!values.tokens) throw new Error("--token needs --tokens <json>");
      if (!parseErc20Tokens(JSON.parse(readFileSync(values.tokens, "utf8")))[values.token ?? ""]) throw new Error(`the tokens file has no token "${values.token}"`);
      const adapter = out.erc20?.[values.token ?? ""]?.adapter;
      if (!adapter) throw new Error(`no adapter of ${values.token} is recorded in the output file: run prepare-erc20 first`);
      target = await adapterTarget(pub, values.token ?? "", adapter);
    }
    if (typeof target === "string") throw new Error(`there is no wrapper to give an escrow account yet: ${target}`);
    let sender;
    if (send) {
      const payer = loadSolanaPayer(process.env);
      toScrub.push(...payer.redactions);
      sender = rpcSolanaSender(env.solanaRpcUrl, payer.keypair);
      console.log(`Solana payer ${payer.keypair.publicKey.toBase58()}`);
    }
    const r = await ensureEscrow(pub, solana, sender, o, { send, expectEscrow: values["expect-escrow"] }, target);
    recordEscrow(out, o, r);
    return;
  }
  if (command === "move-bridge-manager") {
    // The sovereign admin's key (DEPLOYER_PRIVATE_KEY in the env file) calls bridge.setBridgeManager(book). Every check runs first; see src/bridge-manager.ts.
    const out = loadAssetBookOutput(values.out);
    const expectMove = values["expect-nonce"];
    if (expectMove !== undefined && !/^\d+$/.test(expectMove)) throw new Error(`--expect-nonce must be the signer's transaction count as a whole number (the dry run prints it), got "${expectMove}"`);
    if (values.to !== undefined && !isAddress(values.to, { strict: false })) throw new Error("--to must be an address");
    if (values["expect-code-hash"] !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(values["expect-code-hash"] ?? "")) throw new Error("--expect-code-hash must be 0x and 64 hex digits");
    const code = await runBridgeManagerMove(pub, wallet, cfg, out, arts, o, {
      send, expectNonce: expectMove === undefined ? undefined : BigInt(expectMove), named: values.to as Address | undefined, expectCodeHash: values["expect-code-hash"] as Hex | undefined,
    }, {
      before: () => verifyAssetBook(pub, cfg, out, arts, { ...o, log: () => undefined }, false),
      after: () => verifyAssetBook(pub, cfg, loadAssetBookOutput(values.out as string), arts, { ...o, log: () => undefined }, true),
    });
    if (code !== 0) throw new Error("move-bridge-manager: refused or not confirmed: see the lines above");
    return;
  }
  if (command === "verify") {
    const out = loadAssetBookOutput(values.out);
    const rows = await verifyAssetBook(pub, cfg, out, arts, o, values["role-moved"] === true);
    // With --tokens, each listed asset's origin contract reads as the file says (decimals, name, symbol).
    if (values.tokens) {
      const read = originMetadataReader(env.originRpcUrls);
      for (const [label, spec] of Object.entries(parseErc20Tokens(JSON.parse(readFileSync(values.tokens, "utf8"))))) {
        const origin = originMetadataRows(await read(spec.originNetwork, spec.originToken), spec, label);
        printOriginRows(origin, o.log);
        rows.push(...origin);
      }
    }
    // --sibling-rpc: no code at any adapter, wrapper, pass-through, book, timelock, MintReader or factory address of the output file on a sibling chain.
    const siblingUrls = values["sibling-rpc"] ?? [];
    if (siblingUrls.length > 0) {
      toScrub.push(...siblingUrls.flatMap((u) => secretsFor(u, key)));
      const siblings = [];
      for (const [i, url] of siblingUrls.entries()) {
        const client = createPublicClient({ transport: http(url, { fetchOptions: { headers: { "user-agent": USER_AGENT } } }) });
        siblings.push({ name: `sibling chain ${i + 1}`, chainId: await client.getChainId(), getCode: (address: Address) => client.getCode({ address }) });
      }
      const sib = await siblingRows(await siblingTargets(pub, out), siblings, chain.id);
      o.log(sib.map((r) => `${r.ok ? "ok  " : "FAIL"} ${r.check}: ${r.got}${r.ok ? "" : ` (want ${r.want})`}`).join("\n"));
      rows.push(...sib);
    }
    if (rows.some((r) => !r.ok)) throw new Error("verify failed: see the FAIL rows above");
    console.log("verify: every check matches");
    return;
  }
  if (command === "unblock-mint-check" || command === "schedule-unblock-mint") {
    // The guard reads the book's route events and live routes; schedule-unblock-mint plans the timelock's schedule and execute only when every row passes.
    if (!values.mint) throw new Error(`${command} needs --mint <base58 or 0x hex>`);
    const mint = (/^0x[0-9a-fA-F]{64}$/.test(values.mint) ? values.mint.toLowerCase() : base58ToBytes32(values.mint)) as Hex;
    const out = loadAssetBookOutput(values.out);
    if (out.chainId !== chain.id) throw new Error(`${values.out} belongs to chain ${out.chainId}, not ${chain.id}`);
    for (const k of ["book", "timelock"] as const) if (!out[k]) throw new Error(`the output file has no ${k}: run deploy first`);
    const bookTx = out.txs["book"] as Hex | undefined;
    if (!bookTx) throw new Error("the output file records no creation transaction of the book: the guard cannot read the book's events");
    const from = await creationBlockOf(pub, bookTx, out.book as Address, "book");
    if (command === "schedule-unblock-mint") {
      await planUnblockMint(pub, cfg, arts, o, out as typeof out & { book: Address; timelock: Address }, mint, from);
      return;
    }
    const { rows, head } = await readUnblockGuard(pub, out.book as Address, mint, from, o.logWindow ?? 5_000n);
    for (const r of rows) console.log(`${r.ok ? "ok  " : "FAIL"} ${r.check}: ${r.got}${r.ok ? "" : ` (want ${r.want})`}`);
    if (rows.some((r) => !r.ok)) throw new Error(`the guard refuses unblockMint(${mint}) (events from block ${from} to ${head}): see the FAIL rows above`);
    console.log(`unblock-mint-check: unblockMint(${mint}) passes the guard (events from block ${from} to ${head})`);
    return;
  }
  if (command === "read-mint") {
    if (!values.mint) throw new Error("read-mint needs --mint <base58 or 0x hex>");
    const mint = (/^0x[0-9a-fA-F]{64}$/.test(values.mint) ? values.mint : base58ToBytes32(values.mint)) as Hex;
    const r = await readMint(pub, loadAssetBookOutput(values.out), arts, mint);
    console.log(
      [
        `mint        ${mint}`,
        `class       ${r.class}`,
        `reason      ${r.reason}`,
        `token2022   ${r.token2022}`,
        `decimals    ${r.decimals}`,
        `freeze      ${r.freezeAuthority}`,
        `name        ${r.name} (from ${r.nameSource})`,
        `gas mint    ${r.gas.ok ? "passes" : `refused: ${r.gas.refusal}`} (stop-only powers: ${r.gas.stopOnly})`,
        `record      ${r.record}`,
      ].join("\n"),
    );
    return;
  }
  const expect = values["expect-nonce"];
  if (command === "prepare-erc20" || command === "schedule-erc20") {
    if (!values.tokens || !values.token) throw new Error(`${command} needs --tokens <json> and --token <label>`);
    const spec = parseErc20Tokens(JSON.parse(readFileSync(values.tokens, "utf8")))[values.token];
    if (!spec) throw new Error(`the tokens file has no token "${values.token}"`);
    // The origin chain's decimals, name and symbol must equal the tokens file's before anything is planned or sent.
    await checkOriginMetadata(originMetadataReader(env.originRpcUrls), spec, values.token, o.log);
    if (command === "schedule-erc20") {
      if (values.op !== "finish" && values.op !== "metadata") throw new Error("schedule-erc20 needs --op finish|metadata");
      // A metadata operation is planned ahead of the finish: with no wrapper yet it is planned, and verify and escrow-check gate the unfreeze.
      if (env.escrowAta && values.op === "metadata") await metadataEscrowGate(pub, solana, values.token, loadAssetBookOutput(values.out).erc20?.[values.token]?.adapter, console.log);
      await planErc20Operation(pub, cfg, arts, o, values.token, spec, values.op as Erc20Op);
      if (env.passThrough && values.op === "metadata") await metadataPassThroughGate(pub, solana, values.token, loadAssetBookOutput(values.out).erc20?.[values.token]?.adapter, console.log);
      if (env.passThrough && values.op === "finish") console.log(`after the finish has executed: ensure-passthrough --token ${values.token} (dry run, then --send --expect-nonce <the deployer's nonce it prints>), before the unfreeze`);
      if (env.escrowAta && values.op === "finish") console.log(`after the finish has executed: ensure-escrow --token ${values.token} (dry run, then --send --expect-escrow <account>), then the metadata operation`);
      return;
    }
    if (expect !== undefined && !/^\d+$/.test(expect)) throw new Error(`--expect-nonce must be the deployer's transaction count as a whole number (the dry run prints it), got "${expect}"`);
    if (env.headroomDivisor !== undefined) await checkHeadroom(originSupplyReader(env.originRpcUrls), spec, values.token, env.headroomDivisor, values["accept-headroom"] === true, o.log);
    const r = await runErc20Prepare(pub, wallet, cfg, arts, o, { send, expectNonce: expect === undefined ? undefined : BigInt(expect) }, values.token, spec);
    if (r.sent) console.log(`sent the prepare of ${values.token}. Record the addresses in the registry repository, never in this repo.`);
    return;
  }
  if (expect !== undefined && !/^\d+$/.test(expect)) throw new Error(`--expect-nonce must be the deployer's transaction count as a whole number (the dry run prints it), got "${expect}"`);
  const r = await runAssetBook(pub, wallet, cfg, arts, o, { send, expectNonce: expect === undefined ? undefined : BigInt(expect) });
  if (r.sent) console.log(`sent ${r.step?.name}. Run the dry run again for the next step. Record the addresses in the registry repository, never in this repo.`);
}

main().catch((e: unknown) => {
  console.error(redact(e instanceof Error ? e.message : "failed", toScrub));
  process.exit(1);
});
