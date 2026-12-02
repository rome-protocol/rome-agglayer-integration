// The theme choice on the page, with no React and no wallet code, so every rule is tested on its own.
// The choice (Light, System, Dark) is kept in the shape the other Rome apps use: in localStorage as {"state":{"preference":"dark"}}, "system" follows the computer, nothing saved (or a saved
// choice that is missing or unreadable) is Dark (Aurora), the default, and the page's root
// element carries the answer (data-theme and the dark class as they are set there; data-rome-theme is the hook theme.css reads). This only matters while the "theme" switch
// is on for this visitor (GET /v1/switches). With it off nothing here touches the page.

export const THEME_KEY = "rome-solgate-theme";
/** Set once the switch is known to be on, so the next page load can paint the right theme before the switch is fetched. */
export const THEME_ON_KEY = "rome-solgate-theme-on";
export const THEME_CHOICES = ["light", "system", "dark"] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];
export type ThemeName = "light" | "dark";
/** The choice when none is saved, or the saved one is missing or unreadable: Dark (Aurora). A saved choice, "system" included, is always respected. */
export const DEFAULT_CHOICE: ThemeChoice = "dark";

/** The stored choice. Anything missing or unreadable is the default, Dark. The JSON shape is {"state":{"preference":"dark"}}. */
export function parseChoice(raw: string | null | undefined): ThemeChoice {
  try {
    const p: unknown = (JSON.parse(raw ?? "null") as { state?: { preference?: unknown } } | null)?.state?.preference;
    return (THEME_CHOICES as readonly unknown[]).includes(p) ? (p as ThemeChoice) : DEFAULT_CHOICE;
  } catch { return DEFAULT_CHOICE; }
}

/** The theme that shows: the choice, or what the computer prefers when the choice is "system". */
export const resolveTheme = (choice: ThemeChoice, osPrefersDark: boolean): ThemeName => (choice === "system" ? (osPrefersDark ? "dark" : "light") : choice);

/** The text stored for a choice. */
export const serializeChoice = (choice: ThemeChoice): string => JSON.stringify({ state: { preference: choice }, version: 0 });

/** The phone browser bar colour: the page colour of each palette (theme.css --ground). With the switch off the page sets none, as it never did. */
export const THEME_COLOUR: Record<ThemeName, string> = { light: "#F0EEE9", dark: "#0A0421" };
const COLOUR_MARK = "data-rome-theme-colour";

/** Puts the resolved theme on the root element and sets the phone browser bar colour. */
export function applyTheme(root: HTMLElement, theme: ThemeName): void {
  root.setAttribute("data-rome-theme", theme);
  root.setAttribute("data-theme", theme);
  root.classList.toggle("dark", theme === "dark");
  root.style.colorScheme = theme;
  const doc = root.ownerDocument;
  let meta = doc.querySelector('meta[name="theme-color"]');
  if (!meta) {
    meta = doc.createElement("meta");
    meta.setAttribute("name", "theme-color");
    meta.setAttribute(COLOUR_MARK, "");
    doc.head.appendChild(meta);
  }
  meta.setAttribute("content", THEME_COLOUR[theme]);
}

/** Takes the theme off the root element again (the switch is off): the attributes, the dark class, the colour scheme and the bar colour this code set. */
export function clearTheme(root: HTMLElement): void {
  root.removeAttribute("data-rome-theme");
  root.removeAttribute("data-theme");
  root.classList.remove("dark");
  root.style.colorScheme = "";
  root.ownerDocument.querySelector(`meta[${COLOUR_MARK}]`)?.remove();
}

/**
 * Runs in the page head before the first paint. It applies the remembered theme only when an earlier visit saw the switch on, or when the server already
 * rendered the theme (the switch is on for everyone: themeServer.ts), so with the switch off (and on a first visit to a page the server did not theme) it does nothing. It must stay self-contained: it is written into the page as text.
 */
export const THEME_INIT = `(function(){try{
var r=document.documentElement;
if(localStorage.getItem(${JSON.stringify(THEME_ON_KEY)})!=="1"&&!(r.hasAttribute&&r.hasAttribute("data-rome-theme")))return;
var p=${JSON.stringify(DEFAULT_CHOICE)};try{var s=JSON.parse(localStorage.getItem(${JSON.stringify(THEME_KEY)})||"null");if(s&&s.state&&(s.state.preference==="light"||s.state.preference==="dark"||s.state.preference==="system"))p=s.state.preference}catch(e){}
var t=p==="system"?(window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):p;
r.setAttribute("data-rome-theme",t);r.setAttribute("data-theme",t);r.classList.toggle("dark",t==="dark");r.style.colorScheme=t;
var c=${JSON.stringify(THEME_COLOUR)}[t],m=document.querySelector('meta[name="theme-color"]');
if(m)m.setAttribute("content",c);else{m=document.createElement("meta");m.setAttribute("name","theme-color");m.setAttribute("content",c);m.setAttribute(${JSON.stringify(COLOUR_MARK)},"");document.head.appendChild(m)}
}catch(e){}})();`;
