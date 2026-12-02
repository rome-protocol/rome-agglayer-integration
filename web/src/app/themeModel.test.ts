import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { DEFAULT_CHOICE, THEME_INIT, THEME_KEY, THEME_ON_KEY, parseChoice, resolveTheme, serializeChoice } from "./themeModel";

describe("the choice: Light, System, Dark, kept in the usual shape", () => {
  it("the default choice is Dark", () => {
    expect(DEFAULT_CHOICE).toBe("dark");
  });
  it("reads a stored choice, and anything missing or unreadable is Dark (Aurora)", () => {
    for (const c of ["light", "dark", "system"]) expect(parseChoice(JSON.stringify({ state: { preference: c }, version: 0 }))).toBe(c);
    for (const bad of [null, undefined, "", "dark", "{", "null", "[]", JSON.stringify({ state: { preference: "blue" } }), JSON.stringify({ state: {} }), JSON.stringify({ preference: "dark" })]) expect(parseChoice(bad)).toBe("dark");
  });
  it("writes {state:{preference}} and reads it back", () => {
    expect(JSON.parse(serializeChoice("dark"))).toEqual({ state: { preference: "dark" }, version: 0 });
    for (const c of ["light", "system", "dark"] as const) expect(parseChoice(serializeChoice(c))).toBe(c);
  });
  it("System follows the computer, Light and Dark do not", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");
  });
});

describe("THEME_INIT: the head script that paints before the first paint", () => {
  interface Box { attrs: Record<string, string>; classes: Set<string>; style: { colorScheme: string }; appended: Record<string, string>[] }
  /** Runs the script against a fake page: the stored values, and whether the computer prefers dark. */
  function run(store: Record<string, string> | "throws", dark = false, served = false): Box {
    const box: Box = { attrs: served ? { "data-rome-theme": "dark", "data-theme": "dark" } : {}, classes: new Set(), style: { colorScheme: "" }, appended: [] };
    const el = { hasAttribute: (k: string) => k in box.attrs, setAttribute: (k: string, v: string) => { box.attrs[k] = v; }, classList: { toggle: (c: string, on: boolean) => { if (on) box.classes.add(c); else box.classes.delete(c); } }, style: box.style };
    const document = { documentElement: el, head: { appendChild: (m: { attrs: Record<string, string> }) => box.appended.push(m.attrs) }, querySelector: () => null, createElement: () => { const attrs: Record<string, string> = {}; return { attrs, setAttribute: (k: string, v: string) => { attrs[k] = v; } }; } };
    const localStorage = { getItem: (k: string) => { if (store === "throws") throw new Error("blocked"); return store[k] ?? null; } };
    runInNewContext(THEME_INIT, { document, localStorage, window: { matchMedia: () => ({ matches: dark }) } });
    return box;
  }
  const on = { [THEME_ON_KEY]: "1" };

  it("does nothing on a first visit and with the switch off (no remembered flag)", () => {
    expect(run({}).attrs).toEqual({});
    expect(run({ [THEME_KEY]: serializeChoice("dark") }).attrs).toEqual({});
  });
  it("applies the remembered choice when an earlier visit saw the switch on", () => {
    const dark = run({ ...on, [THEME_KEY]: serializeChoice("dark") });
    expect(dark.attrs["data-rome-theme"]).toBe("dark");
    expect(dark.attrs["data-theme"]).toBe("dark");
    expect(dark.classes.has("dark")).toBe(true);
    expect(dark.style.colorScheme).toBe("dark");
    const light = run({ ...on, [THEME_KEY]: serializeChoice("light") }, true);
    expect(light.attrs["data-rome-theme"]).toBe("light");
    expect(light.classes.has("dark")).toBe(false);
  });
  it("a saved System follows the computer", () => {
    expect(run({ ...on, [THEME_KEY]: serializeChoice("system") }, true).attrs["data-rome-theme"]).toBe("dark");
    expect(run({ ...on, [THEME_KEY]: serializeChoice("system") }, false).attrs["data-rome-theme"]).toBe("light");
  });
  it("no saved choice, or one that is missing or unreadable, paints Dark (Aurora) whatever the computer prefers", () => {
    for (const dark of [true, false]) {
      for (const store of [{ ...on }, { ...on, [THEME_KEY]: "garbage" }, { ...on, [THEME_KEY]: "{" }, { ...on, [THEME_KEY]: JSON.stringify({ state: { preference: "blue" } }) }, { ...on, [THEME_KEY]: JSON.stringify({ state: {} }) }]) {
        const box = run(store, dark);
        expect(box.attrs["data-rome-theme"]).toBe("dark");
        expect(box.attrs["data-theme"]).toBe("dark");
        expect(box.classes.has("dark")).toBe(true);
        expect(box.style.colorScheme).toBe("dark");
        expect(box.appended[0]).toMatchObject({ name: "theme-color", content: "#0A0421" });
      }
    }
  });
  it("sets the phone browser bar colour to the page colour of the theme it paints", () => {
    expect(run({ ...on, [THEME_KEY]: serializeChoice("dark") }).appended[0]).toMatchObject({ name: "theme-color", content: "#0A0421" });
    expect(run({ ...on, [THEME_KEY]: serializeChoice("light") }).appended[0]).toMatchObject({ name: "theme-color", content: "#F0EEE9" });
  });
  it("when the server already rendered the theme (the switch is on for everyone), a saved Light or System is applied even with no remembered flag", () => {
    expect(run({ [THEME_KEY]: serializeChoice("light") }, true, true).attrs["data-rome-theme"]).toBe("light");
    expect(run({ [THEME_KEY]: serializeChoice("system") }, false, true).attrs["data-rome-theme"]).toBe("light");
    expect(run({ [THEME_KEY]: serializeChoice("system") }, true, true).attrs["data-rome-theme"]).toBe("dark");
  });
  it("when the server rendered the theme and nothing is saved, the first visit keeps Aurora", () => {
    const box = run({}, false, true);
    expect(box.attrs["data-rome-theme"]).toBe("dark");
    expect(box.classes.has("dark")).toBe(true);
  });
  it("never throws when storage is blocked: it paints nothing", () => {
    expect(run("throws").attrs).toEqual({});
  });
});
