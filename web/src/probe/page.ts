// The probe page: connect a Solana wallet, build Solgate's one-signature send for a Rome chain with a harmless amount, ask the wallet to SIGN it (solana:signTransaction only),
// run the guard over what came back and offer the bytes for download. It never calls a send feature and never broadcasts: every request goes through net.ts, which refuses
// anything but listed reads, and the server it talks to forwards reads only.
import { getWallets } from "@wallet-standard/app";
import type { ChainView, QuoteView, StepView, TokenEntry } from "../app/api";
import { romeChainsOf, romeNodeOf } from "../app/rome";
import { walletChainOf } from "../app/network";
import type { StandardWalletLike } from "../wallet/signer";
import { makeBundle, toBase64 } from "./bundle";
import { formatReport, runGuard } from "./guard";
import { guardedFetch } from "./net";
import { signOnly } from "./sign";
import { buildProbeTransaction, type ProbeTransaction } from "./shape";

type Wallet = ReturnType<ReturnType<typeof getWallets>["get"]>[number];
interface Connected { wallet: Wallet; address: string }

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const api = guardedFetch((i, init) => fetch(i, init), { methods: [], allowGet: ["/v1/", "/probe/config"], where: "the probe server" });
const state: { connected: Connected | null; chains: ChainView[]; coins: TokenEntry[]; tx: ProbeTransaction | null; chain: string } = { connected: null, chains: [], coins: [], tx: null, chain: "" };

const say = (id: string, text: string, bad = false): void => { const el = $(id); el.textContent = text; el.className = bad ? "bad" : ""; };
const fail = (id: string, e: unknown): void => {
  console.error("sign-only probe:", e, e instanceof Error ? e.cause : "");
  say(id, e instanceof Error ? e.message : String(e), true);
};
const option = (value: string, label: string): HTMLOptionElement => { const o = document.createElement("option"); o.value = value; o.textContent = label; return o; };

async function getJson<T>(path: string): Promise<T> {
  const res = await api(path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}

const usable = (w: Wallet): boolean => "solana:signTransaction" in w.features && w.chains.some((c) => c.startsWith("solana:"));

function renderWallets(): void {
  const list = $("wallets");
  list.replaceChildren();
  const found = getWallets().get().filter(usable);
  if (found.length === 0) { list.textContent = "No Solana wallet with signTransaction found yet. Open the page in a browser that has the wallet extension installed."; return; }
  for (const w of found) {
    const b = document.createElement("button");
    b.textContent = `Connect ${w.name}`;
    b.onclick = () => void connect(w);
    list.append(b);
  }
}

async function connect(wallet: Wallet): Promise<void> {
  try {
    const feature = wallet.features["standard:connect"] as { connect(): Promise<{ accounts: readonly { address: string }[] }> };
    const { accounts } = await feature.connect();
    const address = accounts[0]?.address ?? wallet.accounts[0]?.address;
    if (!address) throw new Error("The wallet gave no account.");
    state.connected = { wallet, address };
    say("connected", `Connected: ${wallet.name}, ${address}`);
    $("build").removeAttribute("disabled");
  } catch (e) { fail("connected", e); }
}

async function loadLists(): Promise<void> {
  state.chains = (await getJson<{ chains: ChainView[] }>("/v1/chains")).chains;
  const listed = await getJson<Record<"tokens", TokenEntry[]>>("/v1/tokens");
  state.coins = listed.tokens;
  const rome = $<HTMLSelectElement>("rome");
  rome.replaceChildren(...romeChainsOf(state.chains).map((c) => option(String(c.networkId), `${c.name} (network ${c.networkId}, ${c.solana?.cluster ?? "no cluster"})`)));
  $<HTMLSelectElement>("dest").replaceChildren(...state.chains.filter((c) => c.kind !== "rome").map((c) => option(String(c.networkId), `${c.name} (network ${c.networkId})`)));
  $<HTMLSelectElement>("token").replaceChildren(...state.coins.map((t) => option(t.address, `${t.symbol} (${t.decimals} places)`)));
}

interface Send { to: string; data: string; value: string; label: string; fee?: { lamports: string; recipient: string } }

function pickSend(quote: QuoteView): Send {
  const send = [...(quote.steps ?? [])].reverse().find((s: StepView) => s.kind === "rome-call-from-solana" && s.to && s.data);
  if (!send?.to || !send.data) throw new Error(`The quote has no Solana send step (${quote.why ?? quote.unavailable.steps ?? "no reason given"}). Pick another token, destination or amount, or give the call by hand.`);
  return { to: send.to, data: send.data, value: send.value, label: send.label, ...(send.fee ? { fee: send.fee } : {}) };
}

/** The call given by hand, checked the way a quote's step would have to be: hex address and data, whole numbers, a Solana address for the fee. */
function handCall(i: { to: string; data: string; value: string; lamports: string; recipient: string }): Send {
  if (!/^0x[0-9a-fA-F]{40}$/.test(i.to)) throw new Error("The call's address is not 0x and 40 hex digits.");
  if (!/^0x([0-9a-fA-F]{2})*$/.test(i.data)) throw new Error("The call's data is not 0x and whole bytes of hex.");
  if (!/^\d+$/.test(i.value)) throw new Error("The call's value is not a whole number.");
  if (i.lamports && (!/^\d+$/.test(i.lamports) || !i.recipient)) throw new Error("The flat fee needs whole lamports and a recipient.");
  return { to: i.to, data: i.data, value: i.value, label: "the call given by hand", ...(i.lamports ? { fee: { lamports: i.lamports, recipient: i.recipient } } : {}) };
}

async function build(): Promise<void> {
  const out = "buildStatus";
  say(out, "Building...");
  $("sign").setAttribute("disabled", "");
  state.tx = null;
  try {
    const c = state.connected;
    if (!c) throw new Error("Connect a wallet first.");
    // First, before any request: the funded address is required.
    const emulateFrom = $<HTMLInputElement>("emulate").value.trim();
    if (!emulateFrom) throw new Error("Paste the funded Rome address you were given: without it the call reverts and the transaction would not be the real send's.");
    const chain = state.chains.find((x) => String(x.networkId) === $<HTMLSelectElement>("rome").value);
    const node = romeNodeOf(chain);
    if (!chain || !node || chain.chainId == null || !chain.solana) throw new Error("That Rome chain's entry names no proxy, program, chain id or Solana cluster.");
    // The send is the quote's last Solana call step. When the quote is closed (the API's switch is off), the call can be given by hand: the same four fields a quote's step carries.
    const text = (id: string): string => $<HTMLInputElement>(id).value.trim();
    const step: Send = text("callTo") && text("callData")
      ? handCall({ to: text("callTo"), data: text("callData"), value: text("callValue") || "0", lamports: text("feeLamports"), recipient: text("feeRecipient") })
      : pickSend(await getJson<QuoteView>(`/v1/quote?${new URLSearchParams({
        direction: "out", amount: text("amount"), token: $<HTMLSelectElement>("token").value, destination: $<HTMLSelectElement>("dest").value,
        source: String(chain.networkId), solanaWallet: c.address, recipient: text("recipient"),
      }).toString()}`));
    const viaServer = (await getJson<{ rome: boolean }>("/probe/config")).rome;
    state.chain = walletChainOf(chain.solana.cluster);
    state.tx = await buildProbeTransaction({
      payer: c.address, programId: node.programId, chainId: chain.chainId, proxyUrl: viaServer ? `${location.origin}/rpc/rome` : node.proxyUrl, solanaUrl: `${location.origin}/rpc/solana`,
      call: { to: step.to, data: step.data, value: step.value }, ...(step.fee ? { fee: step.fee } : {}), emulateFrom, fetchImpl: (i, init) => fetch(i, init),
    });
    const s = state.tx.shape;
    say(out, [
      `Built for ${chain.name} (${state.chain}): ${s.wireBytes} bytes, ${s.addresses} addresses, ${s.instructions} instruction(s), compute-unit limit ${s.computeUnitLimit}, priority fee ${s.priorityFeeLamports} lamports.`,
      `Step: ${step.label}. The call carries an EVM nonce Rome refuses, so the transaction cannot change state; this page never sends it.`,
    ].join("\n"));
    $("sign").removeAttribute("disabled");
  } catch (e) { fail(out, e); }
}

function download(name: string, data: Blob): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(data);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

async function sign(): Promise<void> {
  const out = "signStatus";
  try {
    const c = state.connected;
    const tx = state.tx;
    if (!c || !tx) throw new Error("Build the transaction first.");
    say(out, "Waiting for the wallet. Review it and sign; nothing is sent.");
    const signed = await signOnly(c.wallet as unknown as StandardWalletLike, c.address, state.chain, tx.sentWire);
    const report = runGuard(tx.sentWire, signed);
    const text = formatReport(report, `${c.wallet.name} on ${state.chain}`);
    say(out, `Signed, nothing sent. ${signed.length} bytes returned.\n\n${text}\n\nSave the file below and hand it over; the guard is run offline.`);
    const { addresses, wireBytes, instructions, chainId, fundedAddress, computeUnitLimit, estimatedGas } = tx.shape;
    const bundle = makeBundle({ wallet: c.wallet.name, chain: state.chain, sent: tx.sentWire, signed, shape: { addresses, wireBytes, instructions, chainId, fundedAddress, computeUnitLimit, estimatedGas } });
    const stamp = bundle.createdAt.replace(/[:.]/g, "-");
    const slug = c.wallet.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const box = $("downloads");
    box.replaceChildren();
    const json = document.createElement("button");
    json.textContent = "Download probe file (JSON)";
    json.onclick = () => download(`solgate-sign-probe-${slug}-${stamp}.json`, new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" }));
    const bin = document.createElement("button");
    bin.textContent = "Download signed bytes (.bin)";
    bin.onclick = () => download(`solgate-sign-probe-${slug}-${stamp}.bin`, new Blob([signed.slice()], { type: "application/octet-stream" }));
    box.append(json, bin);
    $("b64").textContent = toBase64(signed);
  } catch (e) { fail(out, e); }
}

$("build").onclick = () => void build();
$("sign").onclick = () => void sign();
getWallets().on("register", renderWallets);
renderWallets();
loadLists().catch((e: unknown) => fail("buildStatus", e));
