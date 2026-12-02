// The requester's setup, as the design draws it for a token that is on a Rome chain: the short card (MakeCard), the one progress view with plain rows, one for each step (SetupRunView) and Done. The token is named by what the Rome
// chain's own copy says of it (`meta`); the steps and their costs are the API's answer for the payer's kind of wallet.
import { useEffect, useMemo, useRef, useState } from "react";
import { config } from "../app/config";
import type { ChainView, TokenEntry, TokenOrigin } from "../app/api";
import type { Side, Wallets } from "../app/bridgeModel";
import { romeNameOf } from "../app/rome";
import { LogoSlot, WalletChip, imageProblem, type PickedFile } from "../newscreens/CardParts";
import { CloseIcon, OutIcon } from "../newscreens/icons";
import { badgeOf, explorerOf, shortAddress } from "../newscreens/model";
import type { OriginToken } from "../newscreens/origin";
import { TokenMark } from "../newscreens/Parts";
import { Star } from "../newscreens/Star";
import { romeName, romeSymbol } from "../app/walletNames";
import { RowError, explain } from "../wallet/errors";
import { ErrorNote } from "../newscreens/ErrorNote";
import type { ErrorView } from "../errors/view";
import type { Lane } from "../wallet/controller";
import { Tip } from "../newscreens/Tip";
import { uploadLogoWhenKnown, type SetupAnswer, type SetupMeta } from "./api";
import { costLine, costTip, decimalsTip, doneText, elapsedText, journeyOf, nowText, signaturesOf, signaturesText, solgateSendsRow, stageText, stepLabel, type Row } from "./model";
import type { Gated, SetupCtx, Stage } from "./run";

type Open = Extract<SetupAnswer, { open: true }>;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const PAYERS: Record<Lane, string> = { evm: "An EVM wallet", solana: "A Solana wallet" };

export interface MakeCardProps {
  meta: SetupMeta; address: string;
  /** The token's logo path, when the page knows it. */
  logoPath?: string | null;
  rome: ChainView; comesFrom: string;
  /** The steps for the payer's kind of wallet, and (when the payer is chosen from both kinds) the other kind's, for its price. */
  answer: Open; other: Open | null;
  /** Why `other` is null when its price was asked for: still being read, or the read failed (the kind then stays selectable, with the price said to be unchecked). */
  otherRead?: "loading" | "failed" | undefined;
  lane: Lane; wallets: Wallets; walletNames: Record<Lane, string | null>;
  /** The logo row is on (token details on); the image picked, and what was wrong with a picked one. */
  logo: boolean; file: PickedFile | null; fileError: string | null; onChoose: (f: File | null) => void;
  /** The paying wallet holds less than the cost: what it has and what the setup needs, as the line says them. */
  short: { have: string; need: string } | null;
  star?: { on: boolean; onToggle: () => void } | undefined;
  onLane: (l: Lane) => void; onStart: () => void; onConnect: (l: Lane) => void;
}

/**
 * The card for a token on a Rome chain that can be made bridgeable: the token with its short address, what Solana wallets will show, an optional logo, one cost line, who pays, one button. With both wallets connected (or
 * none) each kind of wallet shows its own price and the payer is chosen from them. A paying wallet that holds less than the cost gets one line and a button that is held. With no wallet connected for the payer the button connects one.
 */
export function MakeCard(p: MakeCardProps) {
  const { meta, answer, lane, wallets, rome } = p;
  const base = explorerOf(rome);
  const side: Side = { kind: "rome", chain: rome };
  const payer = wallets[lane];
  const where = romeNameOf(rome);
  const tiles = (wallets.evm !== null) === (wallets.solana !== null);
  const sigs = signaturesText(signaturesOf(answer, p.logo && p.file !== null));
  const tip = decimalsTip(meta.decimals);
  const shows = `${romeName(meta.name)} · ${romeSymbol(meta.symbol)}`;
  const answerOf = (l: Lane): Open | null => (l === lane ? answer : p.other?.wallet === l ? p.other : null);
  return (
    <div className="sg-found sg-rt-card sg-short">
      <div className="sg-found-card">
        <div className="sg-found-top">
          <TokenMark symbol={meta.symbol} logo={p.logoPath} badge={badgeOf(side)} />
          <span className="text">
            <b>{meta.symbol}</b>
            <small>{meta.name} · from {p.comesFrom}</small>
            <small className="sg-addr"><Tip text={p.address} cue align="start" focusable><span>{shortAddress(p.address)}</span></Tip>{base && <> <a href={`${base}/address/${p.address}`} target="_blank" rel="noopener noreferrer" aria-label={`Open ${meta.symbol} in the explorer`}><OutIcon size={11} /></a></>}</small>
          </span>
          {p.star && <Star on={p.star.on} name={meta.symbol} onToggle={p.star.onToggle} />}
        </div>
        <div className="sg-found-facts">
          <dl>
            <div><dt>In Solana wallets</dt><dd><Tip text={tip} cue align="end" focusable><span>{shows}</span></Tip></dd></div>
            {p.logo && <div><dt>Logo</dt><dd><LogoSlot file={p.file} onChoose={p.onChoose} hint="Its own step, one more signature." /></dd></div>}
            {!tiles && (
              <>
                <div><dt>Cost</dt><dd><span className="sg-fig"><Tip text={costTip(answer, where)} cue align="end" focusable><span>{costLine(answer)}</span></Tip> <small>· {sigs}</small></span></dd></div>
                <div><dt>Paid with</dt><dd>{payer && <WalletChip address={payer} name={p.walletNames[lane]} />}</dd></div>
              </>
            )}
          </dl>
          {p.fileError && <p className="sg-warn" role="alert">{p.fileError}</p>}
          {tiles && (
            <div className="sg-payer sg-pay" role="group" aria-label="Paid with">
              {(["evm", "solana"] as const).map((l) => {
                const a = answerOf(l);
                const needsEvm = a?.reason === "evm_wallet";
                const price = needsEvm ? "Needs an EVM wallet" : a ? `${costLine(a)} · ${signaturesText(signaturesOf(a, p.logo && p.file !== null))}` : null;
                const name = p.walletNames[l] ?? (wallets[l] ? "Connected" : PAYERS[l]);
                // The other kind's price is still being read: it cannot be chosen before it is shown. A read that failed leaves it selectable.
                const loading = a === null && lane !== l && p.otherRead === "loading";
                const unchecked = a === null && lane !== l && p.otherRead === "failed";
                const off = needsEvm || loading;
                return (
                  <button key={l} type="button" aria-pressed={lane === l} aria-disabled={off || undefined} disabled={off} className="sg-payopt" onClick={() => p.onLane(l)}>
                    <span className="t"><b>{name}</b><small>{wallets[l] === null ? `Not connected${price ? ` · ${price}` : ""}` : price ?? (loading ? "Checking the price" : unchecked ? "Price not checked" : "Connected")}</small></span>
                  </button>
                );
              })}
            </div>
          )}
          {p.short && <p className="sg-warn" role="alert">You have {p.short.have}. This needs {p.short.need}.</p>}
        </div>
      </div>
      <button type="button" className="sg-cta" disabled={p.short !== null} onClick={() => (payer ? p.onStart() : p.onConnect(lane))}>{payer ? "Make it bridgeable to Solana" : lane === "evm" ? "Connect an EVM wallet" : "Connect a Solana wallet"}</button>
    </div>
  );
}

export type Phase = { kind: "working" } | { kind: "failed"; message: string; view?: ErrorView };
/** Where the logo stands: not sent, being signed or sent, added, or refused (with the reason, so Done can offer it again). */
export interface LogoView { on: boolean; state: "none" | "sending" | "added" | "failed"; error: string | null; /** The same failure with its Details and next steps. */ errorView?: ErrorView | null; file: PickedFile | null; /** The API does not know the setup yet, so the logo waits to be sent again: said on the page, never left silent. */ waiting?: boolean }

export interface SetupRunProps {
  /** The token as the Rome chain has it (its copy), and the Rome chain. */
  found: OriginToken;
  chain: ChainView;
  /** Where the API says the token was born: the setup's calls name it. */
  origin: TokenOrigin;
  /** The home chain's name ("from <chain>"). */
  comesFrom: string;
  tag: Side;
  answer: Open;
  lane: Lane;
  /** What the calls need besides the answer and the token: the connected wallet's address, the Rome chain, the signers. */
  ctx: Omit<SetupCtx, "answer" | "token">;
  /** The wallet that signs (its name). */
  walletName: string | null;
  /** The logo step is on (token details on), and the image picked on the card. */
  logo: boolean;
  file: File | null;
  /** The steps again, from the API. */
  reload: () => Promise<SetupAnswer>;
  /** The token as Solgate lists it once the setup is done, or null. */
  readEntry: (adapter: string | undefined) => Promise<TokenEntry | null>;
  /** A link to the token on Solana's explorer, or null. */
  solanaLink: (mint: string) => string | null;
  /** The last step is done. */
  onDone?: ((adapter: string | undefined) => void) | undefined;
  /** Done's button: the token as Solgate lists it, or null while it does not show. */
  onSend: (entry: TokenEntry | null) => void;
  /** Done's other button: back to the list. */
  onAnother: () => void;
  onClose: () => void;
  /** Waits this long between reads of the API. */
  pollMs?: number;
}

/** What the progress and Done show; the stateful `SetupRun` fills it. */
export interface RunView {
  found: OriginToken; chain: ChainView; comesFrom: string;
  /** The name, symbol and decimals `begin` sends, when known (null until then). */
  meta?: SetupMeta | null;
  tag: Side; lane: Lane; walletName: string | null; wallet: string;
  /** The answer the setup began with: what each row costs. */
  answer: Open;
  /** The adapter the setup made (the answer it began with may have none): the logo added to it is served by it. */
  adapter: string | undefined;
  rows: Row[]; at: number; phase: Phase;
  /** What the current row is doing, since when (ms), and the call that waits for the person's button (null: none waits). */
  stage: Stage; since: number; gated: Gated | null;
  entry: TokenEntry | null; solanaLink: (mint: string) => string | null;
  /** Where the token's listing on Solgate stands while `entry` is null: being read, or the reads stopped without it. Left out: nothing is said. */
  listing?: "reading" | "stopped" | undefined;
  logo: LogoView;
  onChoose: (f: File | null) => void; onAddLogo: () => void; onRetry: () => void; /** The logo step failed: go on without it (Done offers the logo again). */ onSkipLogo?: (() => void) | undefined; onListAgain?: (() => void) | undefined; onGo: () => void; onSend: () => void; onAnother: () => void; onClose: () => void;
}

/** What the current step is doing: a spinner, the words for it, and the time it has taken so far. */
export function Progress({ text, since }: { text: string; since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  return (
    <div className="sg-su-progress" role="status" aria-live="polite">
      <span className="sg-spinner" aria-hidden="true" />
      <span className="msg">{text}</span>
      <span className="sg-su-elapsed" aria-hidden="true">{elapsedText(now - since)}</span>
    </div>
  );
}

/** The logo's row: the image picked (or to pick) and the button that signs it and sends it. Offered once the setup is begun, and on Done. */
const LOGO_WAITING = "Waiting for Solgate to see the setup. The logo is sent as soon as it does; this can take a few minutes.";
function logoRow(v: RunView) {
  return (
    <>
      <dl className="sg-su-logorow">
        <div><dt>Logo</dt><dd><LogoSlot file={v.logo.file} onChoose={v.onChoose} disabled={v.logo.state === "sending"} /></dd></div>
        {v.logo.file && <div><dd><button type="button" className="sg-ghost sg-small" disabled={v.logo.state === "sending"} aria-busy={v.logo.state === "sending" || undefined} onClick={v.onAddLogo}>Add logo</button></dd></div>}
      </dl>
      {v.logo.state === "sending" && v.logo.waiting && <p className="sg-note" role="status">{LOGO_WAITING}</p>}
      {v.logo.error && <ErrorNote view={v.logo.errorView} fallback={v.logo.error} className="sg-warn" onRetry={v.logo.file ? v.onAddLogo : undefined} />}
    </>
  );
}

/** The numbered steps (each with its own button, or marked as Solgate's, with nothing to press) and Done. Drawn in the page, never as a dialog over it. */
export function SetupRunView(v: RunView) {
  const { found, chain, rows, at } = v;
  // What Solana wallets will show is drawn from the values `begin` sends (one source): the Rome chain's own copy, as the API read it.
  // With no values known, nothing is promised about the Solana token: it is named as the Rome chain names it, with no " (Rome)".
  const name = v.meta ? romeName(v.meta.name) : found.name;
  const symbol = v.meta ? romeSymbol(v.meta.symbol) : found.symbol;
  const done = at >= rows.length;
  const shell = (children: React.ReactNode, title: string, aside?: string) => (
    <section aria-label={title} className="sg-dialog sg-inline">
      <div className="sg-dialog-head"><h2>{title}</h2>{aside && <span className="sg-su-aside">{aside}</span>}<button type="button" className="sg-close" aria-label="Close" onClick={v.onClose}><CloseIcon /></button></div>
      {children}
    </section>
  );
  if (done) {
    const link = v.entry ? v.solanaLink(v.entry.mint) : null;
    const base = explorerOf(chain);
    return shell(
      <div className="sg-su-done">
        <div className="sg-su-logo" aria-hidden="true">{v.logo.state === "added" && v.adapter ? <img alt="" src={`${config.apiBase}/v1/logos/requester/${v.adapter}`} /> : <TokenMark symbol={v.meta ? symbol : v.entry ? v.entry.symbol : ""} />}</div>
        <h3 className="sg-su-line">{v.meta ? name : v.entry ? v.entry.name : "The token"} is on Solana.</h3>
        <span className="sg-new">Set up by a user</span>
        <p>{found.symbol} sent to a Solana wallet now arrives {v.meta ? `as ${name}` : "on Solana"}, for everyone. {found.symbol} already in your {romeNameOf(chain)} wallet: update it on Claim.</p>
        {v.logo.on && v.logo.state !== "added" && logoRow(v)}
        <div className="sg-done-links">
          {v.entry && <span>Solana {shortAddress(v.entry.mint)}{link && <> <a href={link} target="_blank" rel="noopener noreferrer" aria-label="Open the token on Solana's explorer"><OutIcon size={12} /></a></>}</span>}
          <span>{romeNameOf(chain)} {shortAddress(found.address)}{base && <> <a href={`${base}/address/${found.address}`} target="_blank" rel="noopener noreferrer" aria-label={`Open ${found.symbol} in the explorer`}><OutIcon size={12} /></a></>}</span>
        </div>
        {v.entry === null && v.listing === "reading" && <p className="sg-note" role="status">Listing it on Solgate…</p>}
        {v.entry === null && v.listing === "stopped" && <p className="sg-note" role="alert">Solgate has not listed it yet. {v.onListAgain && <button type="button" className="sg-linkbtn" onClick={v.onListAgain}>Try again</button>}</p>}
        <div className="sg-done-actions">
          <button type="button" className="sg-cta" disabled={v.entry === null} onClick={v.onSend}>Send {found.symbol} to Solana</button>
          <button type="button" className="sg-ghost" onClick={v.onAnother}>Add another token</button>
        </div>
      </div>,
      "Done.",
    );
  }
  const failed = v.phase.kind === "failed";
  const who = v.walletName ?? "your wallet";
  return shell(
    <div className="sg-su-run">
      <div className="sg-su-token"><TokenMark symbol={symbol} badge={badgeOf(v.tag)} /><span className="text"><b>{name}</b><small>{symbol} · from {v.comesFrom}</small></span><WalletChip address={v.wallet} /></div>
      <ol className="sg-steps" aria-label="Steps">
        {rows.map((r, i) => {
          const s = i < at ? "done" : i === at ? "now" : "next";
          const relay = solgateSendsRow(v.answer, r.id);
          const act = r.id === "logo" ? "Sign to add the logo" : `Sign in ${who}`;
          // The current step shows its button while the wallet waits for the press, and the progress while anything works; a step Solgate sends has no button, and the next steps' buttons wait.
          const button = s === "now" && !failed && !relay && v.gated !== null;
          const working = s === "now" && !failed && !button;
          return (
            <li key={r.id} className={s}>
              <span className="n">{s === "done" ? "✓" : String(i + 1)}</span>
              <span className="what"><span>{stepLabel(i, rows.length, r.id)}</span><small>{r.title}</small><small>{s === "done" ? doneText(r.id, v.answer) : nowText(r.id, v.lane, v.walletName, relay)}</small></span>
              <span className={`sg-status${s === "done" ? " good" : s === "now" ? " act" : ""}`}>{s === "done" ? "Done" : s === "now" ? "Now" : "Next"}</span>
              {button && <div className="sg-su-act"><button type="button" className="sg-cta" onClick={v.onGo}>{act}</button></div>}
              {s === "next" && !relay && <div className="sg-su-act"><button type="button" className="sg-ghost" disabled>{act}</button></div>}
              {working && <div className="sg-su-act"><Progress text={stageText(v.stage, who)} since={v.since} /></div>}
            </li>
          );
        })}
      </ol>
      {v.logo.on && v.adapter && v.logo.state !== "added" && !rows.some((r) => r.id === "logo") && logoRow(v)}
      {v.logo.state === "sending" && v.logo.waiting && rows[at]?.id === "logo" && <p className="sg-note" role="status">{LOGO_WAITING}</p>}
      {v.phase.kind === "failed" && <div className="sg-note" role="alert">{v.phase.view ? <ErrorNote view={v.phase.view} className="sg-err-inline" role="status" /> : v.phase.message}{" "}{(v.phase.view === undefined || v.phase.view.retry !== null || v.phase.view.row === "A1" || v.phase.view.row === "A33" || v.phase.view.actions.includes("start-again") || v.phase.view.actions.some((a) => a.startsWith("connect"))) && <button type="button" className="sg-linkbtn" onClick={v.onRetry}>Try again</button>}{rows[at]?.id === "logo" && v.onSkipLogo && <> <button type="button" className="sg-linkbtn" onClick={v.onSkipLogo}>Continue without the logo</button></>}</div>}
    </div>,
    "Making it bridgeable.",
    `${Math.min(at + 1, rows.length)} of ${rows.length}`,
  );
}

/** The state under the screens: the step being done, the button it waits for, the logo, the answers read. */
export function SetupRun(p: SetupRunProps) {
  // An image picked on the card makes the logo its own row, after begin and before the name and the finish; none picked, no row.
  const journey = useMemo(() => journeyOf(p.answer, p.logo && p.file !== null), []);
  const rows = journey.rows;
  const [at, setAt] = useState(journey.at);
  const [phase, setPhase] = useState<Phase>({ kind: "working" });
  const [attempt, setAttempt] = useState(0);
  const [entry, setEntry] = useState<TokenEntry | null>(null);
  // The token's listing is read once the setup is done, for a while (api.ts); "stopped" is the reads giving up without it, and Try again starts them again.
  const [listing, setListing] = useState<"reading" | "stopped">("reading");
  const [listAgain, setListAgain] = useState(0);
  // What the current step is doing and since when; the call waiting for its button (the wallet is asked only after the press).
  const [doing, setDoing] = useState<{ stage: Stage; since: number }>(() => ({ stage: "checking", since: Date.now() }));
  const [gated, setGated] = useState<Gated | null>(null);
  const pressed = useRef<(() => void) | null>(null);
  // The logo: the image picked on the card (or later), and where its sending stands.
  const [file, setFile] = useState<File | null>(p.file);
  const [logo, setLogo] = useState<{ state: LogoView["state"]; error: string | null; errorView?: ErrorView; waiting?: boolean }>({ state: "none", error: null });
  // `sent`: the exact values put in `begin` (kept); until then the answer's own, which are what `begin` will send.
  const [sent, setSent] = useState<SetupMeta | null>(null);
  const live = useRef(true);
  const answer = useRef<Open>(p.answer);
  // Alive from mount to unmount (a development double mount flips it off and on again); a row is started once, never twice, since a call is signed in the wallet.
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const started = useRef("");
  const signed = useRef(new Set<"begin" | "metadata">());
  const token = { network: p.origin.network, address: p.origin.token };
  const ctx = (a: Open): SetupCtx => ({ ...p.ctx, answer: a, token, onMeta: (m) => { if (live.current) setSent(m); } });
  const advance = () => { if (live.current) { setPhase({ kind: "working" }); setGated(null); setAt((n) => n + 1); } };
  const done = at >= rows.length;

  /** Signs the logo (the wallet's prompt, after the person's press) and sends it; the sending is waited for. */
  const sendLogo = async (a: Open, f: File): Promise<void> => {
    const adapter = a.adapter;
    if (!adapter) return;
    setLogo({ state: "sending", error: null });
    try {
      const { signLogo } = await import("./run");
      const body = await signLogo(ctx(a), adapter, new Uint8Array(await f.arrayBuffer()));
      await uploadLogoWhenKnown(adapter, body, { onWait: () => { if (live.current) setLogo((l) => (l.waiting ? l : { ...l, waiting: true })); } }).then(
        () => { if (live.current) setLogo({ state: "added", error: null }); },
        (e: unknown) => { if (live.current) { const view = explain(e, { lane: p.lane, where: "logo" }); setLogo({ state: "failed", error: view.message, errorView: view }); } },
      );
    } catch (e) {
      if (live.current) { const view = explain(e, { lane: p.lane, where: "logo" }); setLogo({ state: "failed", error: view.message, errorView: view }); }
    }
  };

  /** The logo's row: the person's press, the wallet's signature (sent to Solgate's API, never on chain), and the upload, waited for. Where the wallet signs the name, the image is there before the name; where Solgate's worker sends the name it does not wait for this row. A refusal or a failure stops the row (Try again, or Continue without the logo). */
  const runLogo = async (a: Open, gate: (call: Gated) => Promise<void>, stage: (s: Stage) => void): Promise<Open> => {
    const adapter = a.adapter;
    if (!file || logo.state === "added") return a;
    if (!adapter) throw new RowError("B24b", p.answer.meta ? { sym: p.answer.meta.symbol } : {});
    await gate("logo");
    stage("signingLogo");
    const { signLogo } = await import("./run");
    const body = await signLogo(ctx(a), adapter, new Uint8Array(await file.arrayBuffer())).catch((e: unknown) => { throw e; });
    stage("sending");
    if (live.current) setLogo({ state: "sending", error: null });
    // A logo the API already has (an upload that landed but whose answer was lost) is the step done.
    await uploadLogoWhenKnown(adapter, body, { onWait: () => { if (live.current) setLogo((l) => (l.waiting ? l : { ...l, waiting: true })); } }).catch((e: unknown) => { if ((e as { code?: string }).code === "logo_exists") return; if (live.current) setLogo({ state: "none", error: null }); throw e; });
    if (live.current) setLogo({ state: "added", error: null });
    return a;
  };

  useEffect(() => {
    const row = rows[at];
    if (!row) return;
    if (started.current === `${at}:${attempt}`) return;
    started.current = `${at}:${attempt}`;
    setDoing({ stage: "checking", since: Date.now() });
    // The wallet is asked only after the person presses this step's button.
    const gate = (call: Gated) => new Promise<void>((resolve) => { pressed.current = resolve; if (live.current) setGated(call); });
    const stage = (st: Stage) => { if (live.current) setDoing({ stage: st, since: Date.now() }); };
    const deps = { ctx, reload: p.reload, sleep, alive: () => live.current, pollMs: p.pollMs ?? 4000, signed: signed.current, gate, stage };
    // The calls' code (viem, the wallets) is loaded when the first one is made, as the rest of the page does.
    const row$ = row.id === "logo" ? runLogo(answer.current, gate, stage) : import("./run").then((m) => m.doRow(row.id as Exclude<typeof row.id, "logo">, deps, answer.current));
    void row$.then((next) => { if (next) { answer.current = next; advance(); } }, (e) => { if (live.current) { pressed.current = null; setGated(null); { const view = explain(e, { lane: p.lane, where: "setup" }); setPhase({ kind: "failed", message: view.message, view }); } } });
  }, [at, attempt]);
  useEffect(() => { if (done) p.onDone?.(answer.current.adapter); }, [done]);
  useEffect(() => {
    if (!done) return;
    setListing("reading");
    void p.readEntry(answer.current.adapter).then(
      (t) => { if (live.current) { setEntry(t); setListing("stopped"); } },
      () => { if (live.current) setListing("stopped"); },
    );
  }, [done, listAgain]);
  const [fileError, setFileError] = useState<string | null>(null);
  const choose = (f: File | null) => {
    setFileError(null);
    const why = f ? imageProblem(f, p.answer.logoMaxBytes) : null;
    if (why) { setFileError(why); return; }
    setFile(f);
    setLogo((l) => (l.state === "failed" ? { state: "none", error: null } : l));
  };
  const go = () => { const press = pressed.current; pressed.current = null; setGated(null); press?.(); };
  return (
    <SetupRunView
      found={p.found} chain={p.chain} comesFrom={p.comesFrom} meta={sent ?? p.answer.meta ?? null} tag={p.tag} lane={p.lane} walletName={p.walletName} wallet={p.ctx.wallet} answer={p.answer} adapter={answer.current.adapter} rows={rows} at={at} phase={phase}
      stage={doing.stage} since={doing.since} gated={gated}
      entry={entry} solanaLink={p.solanaLink} listing={listing} onListAgain={() => setListAgain((n) => n + 1)} logo={{ on: p.logo, state: logo.state, error: fileError ?? logo.error, ...(fileError === null && logo.errorView ? { errorView: logo.errorView } : {}), file: file && { name: file.name, size: file.size }, ...(logo.waiting && { waiting: true }) }}
      onChoose={choose} onAddLogo={() => { if (file) void sendLogo(answer.current, file); }} onRetry={() => { setPhase({ kind: "working" }); setAttempt((n) => n + 1); }} onSkipLogo={() => { setLogo({ state: "none", error: null }); advance(); }} onGo={go}
      onSend={() => p.onSend(entry)} onAnother={p.onAnother} onClose={p.onClose}
    />
  );
}
