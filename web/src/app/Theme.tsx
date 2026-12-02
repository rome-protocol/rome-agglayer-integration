"use client";

// The Rome app look's Light / System / Dark choice, behind the "theme" switch (GET /v1/switches, themeModel.ts).
// Off: nothing is applied and no control is shown. On, for this visitor: the choice is kept in localStorage, applied to the root element, and the head script
// (themeModel.ts THEME_INIT) applies it before the first paint of the next visit. Pending (the switches or the wallets not known yet): nothing new is painted and nothing
// the head script painted is taken away.

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { MonitorIcon, MoonIcon, SunIcon } from "./themeIcons";
import { DEFAULT_CHOICE, THEME_KEY, THEME_ON_KEY, applyTheme, clearTheme, parseChoice, resolveTheme, serializeChoice, type ThemeChoice } from "./themeModel";
import { useThemeStatus } from "./useThemeStatus";

interface Ctx { on: boolean; choice: ThemeChoice; setChoice: (c: ThemeChoice) => void }
const ThemeCtx = createContext<Ctx>({ on: false, choice: DEFAULT_CHOICE, setChoice: () => undefined });
export const useTheme = (): Ctx => useContext(ThemeCtx);

const read = (key: string): string | null => { try { return window.localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null): void => { try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* storage blocked: the choice lasts until the page closes */ } };

export function ThemeProvider({ children }: { children: ReactNode }) {
  const status = useThemeStatus();
  const on = status === "on";
  const [choice, setChoiceState] = useState<ThemeChoice>(DEFAULT_CHOICE);
  const [loaded, setLoaded] = useState(false);

  // The remembered choice, read once on the client.
  useEffect(() => { setChoiceState(parseChoice(read(THEME_KEY))); setLoaded(true); }, []);

  // Apply while the switch is on (and follow the computer while the choice is "system"); take everything off once it is known to be off.
  useEffect(() => {
    const root = document.documentElement;
    if (status === "off") { clearTheme(root); write(THEME_ON_KEY, null); return; }
    if (!on || !loaded) return; // still waiting for the switch: keep whatever the head script painted
    write(THEME_ON_KEY, "1");
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyTheme(root, resolveTheme(choice, media.matches));
    apply();
    if (choice !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [status, on, loaded, choice]);

  const setChoice = useCallback((c: ThemeChoice) => { setChoiceState(c); write(THEME_KEY, serializeChoice(c)); }, []);
  return <ThemeCtx.Provider value={{ on, choice, setChoice }}>{children}</ThemeCtx.Provider>;
}

const OPTIONS: { id: ThemeChoice; label: string; icon: ReactNode }[] = [
  { id: "light", label: "Light", icon: <SunIcon /> },
  { id: "system", label: "System", icon: <MonitorIcon /> },
  { id: "dark", label: "Dark", icon: <MoonIcon /> },
];

/** The three-way choice, in the shape of the Rome app's account-menu Theme row. */
export function ThemeChoicePicker() {
  const { choice, setChoice } = useTheme();
  return (
    <div className="theme-choice" role="group" aria-label="Theme" data-testid="theme-choice">
      {OPTIONS.map((o) => (
        <button key={o.id} type="button" aria-pressed={choice === o.id} data-testid={`theme-${o.id}`} onClick={() => setChoice(o.id)}>
          {o.icon}{o.label}
        </button>
      ))}
    </div>
  );
}

/** The Theme block inside a menu: a small heading and the choice. Nothing while the switch is off. */
export function ThemeRow() {
  const { on } = useTheme();
  if (!on) return null;
  return (
    <div className="theme-row" data-testid="theme-row">
      <span className="theme-eyebrow">Theme</span>
      <ThemeChoicePicker />
    </div>
  );
}
