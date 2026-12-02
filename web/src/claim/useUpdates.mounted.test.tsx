// @vitest-environment jsdom
// The Update rows are read for the wallet and the token list, and again each time the Claim tab is opened, so one that became due during the visit shows.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TokenEntry } from "../app/api";

const found = vi.fn();
vi.mock("./update", () => ({ findUpdates: (...a: unknown[]) => found(...a) }));
vi.mock("../app/api", async (orig) => ({ ...(await orig<typeof import("../app/api")>()), loadWalletTransfers: vi.fn(), loadUpdateSteps: vi.fn() }));
const { useUpdates } = await import("./useUpdates");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => { found.mockReset(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const TOKENS = [{ address: "0xaa", symbol: "X" }] as unknown as TokenEntry[];
function Probe({ claimTab }: { claimTab: boolean }) {
  return <span>{useUpdates("0xwallet", TOKENS, 7, claimTab).length}</span>;
}
const draw = async (claimTab: boolean) => { await act(async () => root.render(<Probe claimTab={claimTab} />)); };

describe("useUpdates", () => {
  it("reads once on page load whatever the tab, and says what it read", async () => {
    found.mockResolvedValue([TOKENS[0]]);
    await draw(false);
    expect(found).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe("1");
  });
  it("reads again each time the Claim tab is opened, and keeps the last list while it reads", async () => {
    found.mockResolvedValue([]).mockResolvedValueOnce([TOKENS[0]]).mockImplementationOnce(() => new Promise(() => {}));
    await draw(false);
    await draw(true);
    expect(found).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe("1");
    await draw(false);
    expect(found).toHaveBeenCalledTimes(2);
    await draw(true);
    expect(found).toHaveBeenCalledTimes(3);
  });
  it("does not read twice when the page opens on the Claim tab", async () => {
    found.mockResolvedValue([]);
    await draw(true);
    expect(found).toHaveBeenCalledTimes(1);
  });
});
