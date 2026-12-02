// What the web server renders into <html> before any script runs: when the theme switch is on for everyone, a first visit paints Aurora with no cream frame. The server reads the switch from the
// API's /v1/switches on each request, through a short cache; a failure, a list of wallets (the server cannot know the visitor) and an unset address all render nothing new, as before. The head script
// (themeModel.ts THEME_INIT) still applies a saved Light or System before the first paint, and the page (Theme.tsx) still decides once the switches have answered in the browser.
import { THEME_COLOUR } from "./themeModel";

/** How long the server keeps the switch: a few seconds, so a flip shows on the next page load within moments and a busy page does not ask for every visitor. */
export const SERVER_CACHE_MS = 3000;
/** How long the server waits for the API before it renders without the theme. */
export const SERVER_TIMEOUT_MS = 1500;
const USER_AGENT = "solgate (rome@romeprotocol.com)";

export interface ThemeOnDeps {
  /** Where the server reaches the API (API_INTERNAL_URL, a server setting: the browser's own address is the page's origin, which the server cannot use). */
  base: string | undefined;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

/** A reader of "is the theme on for everyone": true only for "on". Anything else, and any failure, is false. */
export function createThemeOn(d: ThemeOnDeps): () => Promise<boolean> {
  let kept: { at: number; value: Promise<boolean> } | null = null;
  const now = d.now ?? Date.now;
  return () => {
    const base = d.base?.trim().replace(/\/+$/, "");
    if (!base) return Promise.resolve(false);
    const at = now();
    if (kept && at - kept.at < SERVER_CACHE_MS) return kept.value;
    const value = (async () => {
      try {
        const res = await (d.fetch ?? fetch)(`${base}/v1/switches`, { cache: "no-store", headers: { "user-agent": USER_AGENT, accept: "application/json" }, signal: AbortSignal.timeout(d.timeoutMs ?? SERVER_TIMEOUT_MS) });
        if (!res.ok) return false;
        return ((await res.json()) as { theme?: unknown } | null)?.theme === "on";
      } catch { return false; }
    })();
    kept = { at, value };
    return value;
  };
}

let reader: { base: string | undefined; read: () => Promise<boolean> } | null = null;
/** The server's one reader, kept across requests so its few-second cache holds. The address is read at each ask, so it is the server's environment at run, not at build; a changed address starts a new reader. */
export function serverThemeOn(): Promise<boolean> {
  const base = process.env["API_INTERNAL_URL"];
  if (!reader || reader.base !== base) reader = { base, read: createThemeOn({ base }) };
  return reader.read();
}

/** The attributes of <html> the server renders: the fonts' classes always, and Aurora (as themeModel.applyTheme sets it in the browser) when the switch is on. */
export function serverRoot(on: boolean, classes: string): { className: string; "data-rome-theme"?: "dark"; "data-theme"?: "dark"; style?: { colorScheme: "dark" } } {
  return on ? { className: `${classes} dark`, "data-rome-theme": "dark", "data-theme": "dark", style: { colorScheme: "dark" } } : { className: classes };
}

/** The phone browser bar colour of Aurora, for the head. */
export const SERVER_BAR_COLOUR = THEME_COLOUR.dark;
