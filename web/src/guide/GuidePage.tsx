"use client";

// "How it works": the in-app guide (route /how-it-works). Three sections: what happens underneath, bridging (with the real screens), and one generic section on messages.
// One fixed text, true on every network and never built from the switches: it says what works today. Making a token bridgeable is left out until it is final.
// The words follow the copy rules: terse, facts only, every action named with its destination, no technical names, no "through Rome". Chain names come from the chain list.

import { useEffect, useState, type ReactNode } from "react";
import { loadChains, type ChainView } from "../app/api";
import { BridgeStateProvider, useBridgeState } from "../app/BridgeState";
import { agentAccessOn, messagesOn, TAB_LINKS, tokensOn } from "../app/tabUrl";
import { ThemeProvider } from "../app/Theme";
import { ChainMark } from "../newscreens/Marks";
import { chainRefOf, networkLabel } from "../newscreens/model";
import { MessageIcon, PlusIcon, TokensIcon } from "../newscreens/icons";
import { MoreMenu, type MoreItem } from "../newscreens/MoreMenu";
import { PageFoot } from "../newscreens/PageFoot";
import "../newscreens/screens.css";
import "./guide.css";
import { guideSetOf, type GuideShot, type GuideShotId } from "./facts";

/** A screenshot of a real screen, with its size so the page does not jump and a short caption. */
function Shot({ s, caption }: { s: GuideShot; caption: string }) {
  return (
    <figure className="sgg-fig">
      <img src={`/guide/${s.file}`} width={s.width} height={s.height} alt={s.alt} loading="lazy" decoding="async" />
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

/** The top bar: the same bar as the app's, with the way back to it. */
function GuideBar({ chains }: { chains: ChainView[] | null }) {
  // The Tokens link is there only with the tokensPage switch on (read from the API like every page of the app).
  const bridge = useBridgeState();
  const tokens = tokensOn(bridge);
  // The Messages link, likewise, only with the messages switch on.
  const messages = messagesOn(bridge);
  // The network, as the app's own bar says it: a testnet only.
  const label = networkLabel(chains);
  const more: MoreItem[] = [
    ...(tokens ? [{ key: "tokens", label: "Tokens", icon: <TokensIcon />, href: TAB_LINKS.tokens }] : []),
    ...(messages ? [{ key: "messages", label: "Messages", icon: <MessageIcon />, href: TAB_LINKS.messages }] : []),
    { key: "add", label: "Add a token", icon: <PlusIcon />, href: TAB_LINKS.add },
  ];
  return (
    <nav className="sg-nav" aria-label="Sections">
      <div className="sg-nav-in">
        <a href="/" className="sg-brand" aria-label="Solgate home">
          <img src="/brand/logomark-purple.svg" alt="Rome" width={35} height={20} />
          <span>Solgate</span>
        </a>
        <div className="sg-tabs">
          <a className="sg-tab" href={TAB_LINKS.bridge}>Bridge</a>
          <a className="sg-tab" href={TAB_LINKS.claim}>Claim</a>
          <a className="sg-tab" href={TAB_LINKS.activity}>Activity</a>
          <MoreMenu items={more} current={null} />
        </div>
        {label === "TESTNET" && <span className="sg-net"><i aria-hidden="true" />{label}</span>}
      </div>
    </nav>
  );
}

function SectionHead({ n, id, title, lede }: { n: number; id: string; title: string; lede?: string }) {
  return (
    <header className="sgg-head">
      <span className="sgg-num" aria-hidden="true">{n}</span>
      <div>
        <h2 id={id}>{title}</h2>
        {lede ? <p className="sgg-lede">{lede}</p> : null}
      </div>
    </header>
  );
}

/** One block: the words, and the screen they are about beside them (below them on a phone). */
function Row({ n, title, children, fig }: { n?: number; title: string; children: ReactNode; fig?: ReactNode }) {
  return (
    <li className={`sgg-row${fig ? "" : " solo"}`}>
      <div className="sgg-text">
        <h3>{n !== undefined && <span className="sgg-step" aria-hidden="true">{n}</span>}{title}</h3>
        {children}
      </div>
      {fig}
    </li>
  );
}

/** A narrower block for the three phone screens, side by side: the words, then the screen. */
function Tile({ title, children, fig }: { title: string; children: ReactNode; fig: ReactNode }) {
  return (
    <li className="sgg-tile">
      <h3>{title}</h3>
      {children}
      {fig}
    </li>
  );
}

/** What happens underneath: one fixed list, true on every network. */
const UNDER: { title: string; body: string }[] = [
  { title: "Either wallet", body: "A Solana wallet and an EVM wallet both work. Each signs in its own wallet." },
  { title: "Whole Solana units", body: "Amounts move in whole Solana units. What is below one Solana unit stays with the bridge." },
  { title: "Settles on the AggLayer", body: "Transfers settle on the AggLayer." },
  { title: "Claiming", body: "Some tokens are claimed for you when they arrive. The rest wait under Claim, and you claim them. A transfer claimed for you shows as Arrived." },
  { title: "ETH is Ether", body: "ETH moves to Solana as “Ether” (ETH)." },
];

/** Messages: three short rows, one fixed text (the chains line below them comes from the chain list). */
const MESSAGES: { title: string; body: string }[] = [
  { title: "Send", body: "Under More, Messages. Pick the chain it leaves and the one it goes to, give the receiving contract, write the message. You sign in your own wallet." },
  { title: "Claim", body: "A message is claimed on the chain it goes to. It waits under Claim until someone claims it, and it shows as Arrived after. Whoever claims pays the network fee on that chain." },
  { title: "Look up", body: "Look up a contract to see the messages sent from it and to it." },
];

/** Which chains messages go between, with the Rome chain's name from the chain list. */
export const messageChains = (romes: ChainView[]): string => `Messages go between ${romes.map((c) => c.name).join(" or ")} and the chains the Messages page offers.`;

/** The page itself, from the chain list (null while it is not read, or when it cannot be: no chain is then named). */
export function GuidePageView({ chains }: { chains: ChainView[] | null }) {
  const others = (chains ?? []).filter((c) => c.kind !== "rome");
  const romes = (chains ?? []).filter((c) => c.kind === "rome");
  // The screenshots are those of the cluster the Rome chains settle on; with no set for it (or while the list is not read) the words stand alone.
  const set = guideSetOf(chains);
  const builders = agentAccessOn(useBridgeState());
  const pic = (id: GuideShotId, caption: string): ReactNode => (set ? <Shot s={set.shots[id]} caption={caption} /> : undefined);
  return (
    <div className="sg sgg">
      <GuideBar chains={chains} />
      <main className="sgg-main">
        <header className="sg-phead sgg-hero">
          <span className="sg-eyebrow">Solana ↔ AggLayer · Enabled by <b>Rome</b></span>
          <h1 className="sg-title">How it works.</h1>
          <p className="sg-lede">Bridge tokens between Solana and any connected chain, both ways.</p>
          <nav className="sgg-jump" aria-label="On this page">
            <a href="#under"><span>1</span>What happens underneath</a>
            <a href="#bridge"><span>2</span>Bridge a token</a>
            <a href="#messages"><span>3</span>Send a message</a>
          </nav>
        </header>

        <section className="sg-card sgg-sec" aria-labelledby="under">
          <SectionHead n={1} id="under" title="What happens underneath." />
          <ol className="sgg-under">
            {UNDER.map((u, i) => (
              <li key={u.title}>
                <span className="sgg-step" aria-hidden="true">{i + 1}</span>
                <div><b>{u.title}</b><p>{u.body}</p></div>
              </li>
            ))}
          </ol>
        </section>

        <section className="sg-card sgg-sec" aria-labelledby="bridge">
          <SectionHead n={2} id="bridge" title="Bridge a token." lede="Bridge it between Solana and any connected chain, in either direction." />
          <ul className="sgg-rows">
            <Row title="Bridge" fig={pic("bridge", "The bridge form")}>
              <p>Pick the chain. Pick the token, or paste its mint. Enter an amount. The arrow flips the direction.</p>
              <p>Star a token to keep it in Favorites. Recent holds the last five you picked, with Clear.</p>
              {others.length > 0 && (
                <p className="sgg-chains">
                  <span className="sg-mono-label">Connected</span>
                  {others.map((c) => <span key={c.networkId} className="sgg-chain"><ChainMark chain={chainRefOf(c)} size={16} />{c.name}</span>)}
                </p>
              )}
            </Row>
          </ul>
          <ul className="sgg-trio">
            <Tile title="Claim on Solana" fig={pic("receive", "Claim")}>
              <p>Sent from an EVM chain to a Solana wallet, a transfer settles on the AggLayer, then waits under Claim. Claim puts it in your Solana wallet, usually with one approval.</p>
              <p>SOL that comes back to a Solana wallet arrives as wrapped SOL, the token form of SOL. To get SOL, unwrap it: a Solana wallet can close the wrapped-SOL account, which pays the SOL back.</p>
            </Tile>
            <Tile title="Claim on an EVM chain" fig={pic("claim", "Claim")}>
              <p>Sent from Solana to an EVM chain, a transfer settles, then waits under Claim. Claim on the chain in your EVM wallet.</p>
            </Tile>
            <Tile title="Claim and Activity" fig={pic("activity", "Activity")}>
              <p>Claim (2) counts the transfers waiting for you. Activity (3) counts the transfers not finished, newest first. A transfer that is ready counts in both. No number at zero. Both refresh every 10 seconds while something is in flight.</p>
            </Tile>
          </ul>
        </section>

        <section className="sg-card sgg-sec" aria-labelledby="messages">
          <SectionHead n={3} id="messages" title="Send a message." lede="A contract on one chain can call a contract on another." />
          <ul className="sgg-rows">
            {MESSAGES.map((m) => <Row key={m.title} title={m.title}><p>{m.body}</p></Row>)}
          </ul>
          {romes.length > 0 && <p className="sgg-lede">{messageChains(romes)}</p>}
        </section>

        <p className="sgg-sign">Enabled by Rome</p>
      </main>
      <PageFoot onGuide builders={builders} />

    </div>
  );
}

/** The route's page: reads the chain list. */
export function GuidePage() {
  const [chains, setChains] = useState<ChainView[] | null>(null);
  useEffect(() => { let live = true; void loadChains().then((c) => { if (live) setChains(c); }, () => undefined); return () => { live = false; }; }, []);
  return <BridgeStateProvider><ThemeProvider><GuidePageView chains={chains} /></ThemeProvider></BridgeStateProvider>;
}
