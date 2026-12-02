// @vitest-environment jsdom
// The read of the messages a wallet sent that are ready to claim, shared by the Sent tab and the Claim tab (messagesScreens).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessageView } from "./api";
import { message } from "./fixtures";
import { useClaimableMessages, type ClaimableMessages } from "./useClaimableMessages";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

let seen: ClaimableMessages = { kind: "idle" };
function Probe({ addresses, reload = 0, on = true }: { addresses: string[]; reload?: number; on?: boolean }) { seen = useClaimableMessages(addresses, reload, on); return null; }
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = async (props: Parameters<typeof Probe>[0]) => { await act(async () => root.render(<Probe {...props} />)); await flush(); };
const api = (by: Record<string, { items: MessageView[]; next?: string | null } | "fail">) => {
  const f = vi.fn(async (url: string) => {
    const q = new URL(url, "https://x.invalid").searchParams;
    const a = by[q.get("sender") ?? ""];
    if (a === "fail" || a === undefined) return new Response("{}", { status: 503 });
    return new Response(JSON.stringify({ items: a.items, next: a.next ?? null }));
  });
  vi.stubGlobal("fetch", f);
  return f;
};

describe("useClaimableMessages", () => {
  it("reads the claimable messages each connected wallet sent, newest first, each once", async () => {
    const f = api({ "0xaa": { items: [message({ id: "a", createdAt: "2026-11-01T00:00:00Z" }), message({ id: "both", createdAt: "2026-11-02T00:00:00Z" })] }, Sol1: { items: [message({ id: "both", createdAt: "2026-11-02T00:00:00Z" })] } });
    await render({ addresses: ["0xaa", "Sol1"] });
    expect(f.mock.calls.map((c) => String(c[0])).sort()).toEqual(["/v1/messages?sender=0xaa&limit=20&status=claimable", "/v1/messages?sender=Sol1&limit=20&status=claimable"]);
    expect(seen).toMatchObject({ kind: "ready", more: false });
    expect(seen.kind === "ready" && seen.items.map((m) => m.id)).toEqual(["both", "a"]);
  });
  it("says there is more when a read goes on past its page", async () => {
    api({ "0xaa": { items: [message()], next: "C" } });
    await render({ addresses: ["0xaa"] });
    expect(seen).toMatchObject({ kind: "ready", more: true });
  });
  it("reads nothing when it is off or there is no wallet", async () => {
    const f = api({});
    await render({ addresses: ["0xaa"], on: false });
    await render({ addresses: [], on: true });
    expect(f).not.toHaveBeenCalled();
    expect(seen).toEqual({ kind: "idle" });
  });
  it("reads again when reload goes up, and a failed read leaves what was shown as it was", async () => {
    const f = api({ "0xaa": { items: [message({ id: "keep" })] } });
    await render({ addresses: ["0xaa"], reload: 0 });
    expect(f).toHaveBeenCalledTimes(1);
    f.mockImplementation(async () => new Response("{}", { status: 503 }));
    await render({ addresses: ["0xaa"], reload: 1 });
    expect(f).toHaveBeenCalledTimes(2);
    expect(seen.kind === "ready" && seen.items.map((m) => m.id)).toEqual(["keep"]);
  });
  it("is failed when the first read fails", async () => {
    api({ "0xaa": "fail" });
    await render({ addresses: ["0xaa"] });
    expect(seen).toEqual({ kind: "failed" });
  });
});
