import type { ReactNode } from "react";
import { isForeign, type ChainView, type TokenEntry } from "../app/api";
import { sideName, type Side } from "../app/bridgeModel";
import type { SolanaNetwork } from "../app/network";
import { useMintFacts, type FactsState } from "../addtoken/useMintFacts";
import { FREEZE_TEXT, feeRows } from "../addtoken/model";
import { ChainMark, type ChainRef } from "./Marks";
import { TokenMark } from "./Parts";
import { NATIVE_SOL_MINT } from "../app/balances";
import { Dialog } from "./Dialog";
import { CheckIcon } from "./icons";
import { AddToWallet, placesOf } from "./AddToWallet";
import { chainRefOf, explorerOf, roLine, shortAddress, solanaAddressUrl, nameOn, symbolOn } from "./model";
import { romeChainOf, romeNameOf } from "../app/rome";
import { isChainCoin } from "./lookalike";

/** The mark on a token of Rome's verified list (the canvas's Verified chip). */
export const VerifiedMark = () => <span className="sg-ver"><CheckIcon /><span className="word">Verified</span></span>;

export interface AboutProps {
  token: TokenEntry;
  /** The side the token is shown on: "on Solana". */
  side: Side;
  chains: ChainView[] | null;
  /** The Rome chain chosen (the first on the list while none is). */
  romeId?: number | null | undefined;
  solana: SolanaNetwork | null;
  /** What the token's mint says (who can create more, who can freeze), for a token born on Solana. Idle for one born elsewhere. */
  facts: FactsState;
  onUse: () => void;
  onClose: () => void;
  /** The connected EVM wallet, if any: the card then offers to add the token to it. */
  wallet?: string | null | undefined;
  /** The Messages redesign's switch (messagesScreens): a chain's own coin (the zero address) reads "Native coin" in Address there. Off: the row is as it was. */
  screens?: boolean | undefined;
}

const Fact = ({ k, txt = true, children }: { k: string; txt?: boolean; children: ReactNode }) => <div><dt>{k}</dt><dd className={txt ? "txt" : "mono"}>{children}</dd></div>;

/** "About this token" (the canvas's board XIV): where the token was born, its addresses, who can create more and freeze it, how it came, and a link to it on each chain. */
export function AboutPanelView({ token, side, chains, romeId, solana, facts, onUse, onClose, wallet = null, screens = false }: AboutProps) {
  const foreign = isForeign(token);
  const rome = romeChainOf(chains, romeId);
  const others = (chains ?? []).filter((c) => c.kind !== "rome");
  const home = foreign ? chains?.find((c) => c.networkId === token.originNetwork)?.name ?? null : "Solana";
  const symbol = symbolOn(token, side);
  const f = facts.kind === "ready" ? facts.facts : null;
  // Born elsewhere, the token's mint is made only by the bridge; born on Solana, its own mint says (wrapped SOL is made whenever anyone wraps SOL, so it says nothing).
  const create = foreign ? (home ? `Created only when tokens arrive from ${home}` : null) : token.mint === NATIVE_SOL_MINT ? null : f ? (f.mintAuthority === null ? "Nobody can create more" : "Its issuer can create more") : null;
  const freeze = foreign ? "Nobody can freeze balances" : f ? (f.freezeAuthority === null ? "Nobody can freeze balances" : "Its issuer can freeze balances") : null;
  // Its address on each chain: its own where it was born, its copy elsewhere (null: not there yet); the API has not read a chain it leaves out.
  const at = (c: ChainView): string | null | undefined => (token.evm && String(c.networkId) in token.evm ? token.evm[String(c.networkId)] : c.networkId === token.originNetwork ? token.originToken : undefined);
  const pills: { chain: ChainRef; label: string; href: string }[] = [];
  const baseRome = explorerOf(rome);
  if (solana) pills.push({ chain: { kind: "solana", name: "Solana" }, label: "Solana", href: solanaAddressUrl(token.mint, solana) });
  if (rome && baseRome) pills.push({ chain: { kind: "rome", name: romeNameOf(rome) }, label: romeNameOf(rome), href: `${baseRome}/address/${token.address}` });
  const missing: string[] = [];
  for (const c of others) {
    const a = at(c);
    const base = explorerOf(c);
    if (a === null) missing.push(c.name);
    else if (a && base && !/^0x0{40}$/.test(a)) pills.push({ chain: chainRefOf(c), label: c.name, href: `${base}/address/${a}` });
  }
  return (
    <Dialog title="About this token." label="About this token" onClose={onClose}>
        <div className="sg-about">
          <div className="sg-fcard">
            <div className="sg-fhead">
              <TokenMark symbol={symbol} logo={token.logo} size={40} />
              <span className="sg-fnames">
                <b>{symbol}{token.verified === true ? <VerifiedMark /> : token.provenance && <span className="sg-new">{token.provenance}</span>}</b>
                <small>{nameOn(token, side)} · on {sideName(side)}</small>
              </span>
              <AddToWallet wallet={wallet} places={placesOf(token, chains)} logo={token.logo} />
            </div>
            {roLine(token, home, romeNameOf(rome)) && <p className="sg-hint">{roLine(token, home, romeNameOf(rome))}</p>}
            <dl className="sg-frows">
              {home && <Fact k="Home chain">{home}</Fact>}
              {screens && foreign && isChainCoin(token.originToken) ? <Fact k="Address there">Native coin</Fact> : <Fact k="Address there" txt={false}>{shortAddress(foreign ? token.originToken ?? token.mint : token.mint)}</Fact>}
              {foreign && <Fact k="Its Solana token" txt={false}>{shortAddress(token.mint)}</Fact>}
              {create && <Fact k="Who can create more">{create}</Fact>}
              {freeze && <Fact k="Can anyone freeze it">{freeze}</Fact>}
              {/* The cards as the API sends them for the mint: the freeze text, and the fee card with AGGLAYER_TOKEN2022_OUT on. */}
              {f?.cards?.freeze && <Fact k="Freeze">{FREEZE_TEXT}</Fact>}
              {f?.cards?.fee && feeRows(f.cards.fee, token.decimals, symbol).map((r) => <Fact key={r.label} k={r.label} txt={!r.address}>{r.address ? shortAddress(r.value) : r.value}</Fact>)}
              {(token.verified === true || token.provenance) && <Fact k="How it came">{token.verified === true ? <VerifiedMark /> : token.provenance}</Fact>}
            </dl>
            <div className="sg-links">
              <div className="sg-mono-label">Open in the explorer</div>
              <div className="pills">
                {pills.map((p) => <a key={p.label} className="sg-pilla" href={p.href} target="_blank" rel="noopener noreferrer"><ChainMark chain={p.chain} size={16} />{p.label} ↗</a>)}
              </div>
              {missing.map((name) => <p key={name} className="sg-hint">Not on {name} yet: the first claim there creates it.</p>)}
            </div>
          </div>
          <button type="button" className="sg-cta" onClick={onUse}>Use {symbol}</button>
        </div>
    </Dialog>
  );
}

/** The panel with what the token's mint says, read once for a token born on Solana (the free mint read the Add a token page uses). */
export function AboutPanel(p: Omit<AboutProps, "facts">) {
  return <AboutPanelView {...p} facts={useMintFacts(isForeign(p.token) ? null : p.token.mint)} />;
}
