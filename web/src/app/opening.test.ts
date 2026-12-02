import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startDirection } from "./bridgeModel";

describe("the direction the page opens on", () => {
  it("is out of the home side when only the out switch is on", () => expect(startDirection({ inbound: false, outbound: true })).toBe("fromRome"));
  it("is into the home side only when just the in switch is on; out of it when both are on and when none is", () => {
    expect(startDirection({ inbound: true, outbound: false })).toBe("toRome");
    expect(startDirection({ inbound: true, outbound: true })).toBe("fromRome");
    expect(startDirection({ inbound: false, outbound: false })).toBe("fromRome");
  });
  it("is asked of the app: the page uses it until the visitor picks a direction", () => {
    const src = readFileSync(join(import.meta.dirname, "BridgeApp.tsx"), "utf8");
    expect(src).toMatch(/directionChoice \?\? \(bridge\.kind === "ready" \? startDirection\(bridge\.switches\) : "fromRome"\)/);
    expect(src).toContain("onDirection={setDirectionChoice}");
  });
});
