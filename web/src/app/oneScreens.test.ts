import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// One set of screens. The old screens, their switch (AGGLAYER_SCREENS, `screens` in GET /v1/switches), the cover script that hid them and the machinery that chose between the two are gone:
// the app always shows the new screens and ignores the switch if it is still set. These checks keep them gone.
const SRC = join(import.meta.dirname, "..");
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : [p]; });
const code = files(SRC).filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\./.test(f));
const read = (f: string): string => readFileSync(f, "utf8");
const bare = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

describe("the old screens", () => {
  it("have no file left", () => {
    for (const f of ["app/BridgeScreen.tsx", "app/Picker.tsx", "app/pickerModel.ts", "app/pickerOptions.ts", "status/LivePanel.tsx", "status/scroll.ts", "history/Lists.tsx", "addtoken/AddToken.tsx", "addtoken/AboutToken.tsx", "claim/ClaimAction.tsx", "wallet/ConnectControl.tsx", "newscreens/screenChoice.ts", "newscreens/useScreenChoice.ts", "newscreens/cover.ts"]) expect(existsSync(join(SRC, f)), f).toBe(false);
  });
  it("are named by no source file: no screens switch, no cover, no remembered choice, no old-screen component", () => {
    const names = [/BridgeScreen/, /useScreenChoice/, /screenChoice/, /COVER_/, /data-screens-new/, /sg-screens/, /ScreensChoice/, /decideScreens/, /screensFor/, /SWITCH_WAIT_MS/, /\bAboutToken\b/, /\bLivePanel\b/, /\bTransferLists\b/, /\bConnectControl\b/, /\bWalletPills\b/];
    for (const f of code) for (const r of names) expect(bare(read(f)).match(r)?.[0], `${f} ${r}`).toBeUndefined();
  });
  it("leave the switches without a `screens` field", () => {
    expect(bare(read(join(SRC, "app", "api.ts")))).not.toMatch(/\bscreens\b/);
  });
  it("leave no old-screen rule in the page's own stylesheet", () => {
    const css = read(join(SRC, "app", "globals.css"));
    expect(css).not.toContain("data-screens-new");
    expect(css).not.toMatch(/(^|[\s,}])\.(nav|nav-link|seg-ctrl|seg|leg|leg-head|pick-pill|via-panel|mile|claim-row|act-[a-z]+)[\s.:,{[]/m);
  });
});
