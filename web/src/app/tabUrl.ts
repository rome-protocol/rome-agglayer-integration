// The tabs as addresses: ?tab=claim, ?tab=activity, ?tab=add, ?tab=tokens (with the tokensPage switch on), ?tab=messages (with the messages switch on); the Bridge is the page with no ?tab. A reload keeps the tab, Back goes to the tab before, and a link can name one.
import type { BridgeStateValue } from "./BridgeState";
import type { Tab } from "./screenProps";
import { FILTER_PARAMS } from "./filterUrl";

export const TAB_PARAM = "tab";
const TABS: readonly Tab[] = ["bridge", "claim", "activity", "add", "tokens", "messages"];

/** The tab an address names (its ?tab=), the Bridge when it names none or one that is not a tab. */
export function tabOf(search: string): Tab {
  const v = new URLSearchParams(search).get(TAB_PARAM);
  return TABS.find((t) => t === v) ?? "bridge";
}

/** The address for a tab, keeping every other part of `href` (a ?transfer= stays), except the Activity filter (?from=, ?to=, ?token=), which only Activity keeps, and a link's ?amount= and ?to_address=. The Bridge has no ?tab. */
export function tabHref(tab: Tab, href: string): string {
  const url = new URL(href, "https://solgate.invalid");
  if (tab !== "activity") for (const k of FILTER_PARAMS) url.searchParams.delete(k);
  // A link's amount and recipient belong to the Bridge form's first read; no tab carries them on (no page reads them otherwise, so this changes nothing a person sees).
  for (const k of ["amount", "to_address"]) url.searchParams.delete(k);
  if (tab === "bridge") url.searchParams.delete(TAB_PARAM);
  else url.searchParams.set(TAB_PARAM, tab);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The links other pages use to open a tab of the app. */
const link = (tab: Tab): string => `/?${TAB_PARAM}=${tab}`;
export const TAB_LINKS: Record<Tab, string> = { bridge: "/", claim: link("claim"), activity: link("activity"), add: link("add"), tokens: link("tokens"), messages: link("messages") };

/** The page title of a tab. The Bridge keeps the title the page was opened with. */
const titled = (name: string): string => `${name} · Solgate`;
export const TAB_TITLES: Record<Exclude<Tab, "bridge">, string> = { claim: titled("Claim"), activity: titled("Activity"), add: titled("Add a token"), tokens: titled("Tokens"), messages: titled("Messages") };

/** Whether the Tokens tab is on: the switches are read and the tokensPage switch is true. */
export const tokensOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.tokensPage === true;

/** Whether the API describes itself for programs (the agentAccess switch): the footer then links For builders. */
export const agentAccessOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.agentAccess === true;

/** Whether the Bridge tab fills its form from a link (the bridgeLinks switch): read from the API, true only when it says so. */
export const bridgeLinksOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.bridgeLinks === true;

/** Whether the Messages tab is on: the switches are read and the messages switch is true. */
export const messagesOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.messages === true;

/** Whether the Messages page redesign is on (the tabs, the chain pickers, the plain-text field and the messages in the Claim tab): the messages switch and the messagesScreens switch are both true. */
export const messagesScreensOn = (bridge: BridgeStateValue): boolean => messagesOn(bridge) && bridge.kind === "ready" && bridge.switches.messagesScreens === true;

/** Whether the Messages page offers a Solana wallet its message send and claim: the messages switch and the messagesSolanaWallet switch are both true. */
export const messagesSolanaOn = (bridge: BridgeStateValue): boolean => messagesOn(bridge) && bridge.kind === "ready" && bridge.switches.messagesSolanaWallet === true;

/** The network ids the Messages page's send form may offer besides Rome: those the switches name, and none unless the messages switch is on. */
export const messagesNetworksOf = (bridge: BridgeStateValue): number[] => (messagesOn(bridge) && bridge.kind === "ready" ? bridge.switches.messagesNetworks ?? [] : []);

/**
 * The tab the page shows for the tab the address names. ?tab=tokens and ?tab=messages are those tabs only with their switch on: while the switches are being read they wait (the tab says Loading), and with the switch off,
 * or the switches not readable, it is the Bridge. Every other tab is itself.
 */
export const shownTab = (tab: Tab, bridge: BridgeStateValue): Tab => {
  if (bridge.kind === "loading") return tab;
  return (tab === "tokens" && !tokensOn(bridge)) || (tab === "messages" && !messagesOn(bridge)) ? "bridge" : tab;
};

/** Puts the tab in the address bar as a new history entry (not when the address already names it). An address bar that cannot be changed is not a failure of the page. */
export function pushTab(tab: Tab): void {
  try {
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const next = tabHref(tab, here);
    if (next !== here) window.history.pushState(null, "", next);
  } catch { /* nothing to do */ }
}

/** Puts the tab in the address bar in place of the entry now there (an address that named a tab the page does not have). */
export function replaceTab(tab: Tab): void {
  try {
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const next = tabHref(tab, here);
    if (next !== here) window.history.replaceState(null, "", next);
  } catch { /* nothing to do */ }
}
