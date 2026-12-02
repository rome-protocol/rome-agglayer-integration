// The page's part of AGGLAYER_ARRIVED_ACTIONS: the switch counts only when the answer says exactly true, and the card reads it once the switches are known.
import { describe, expect, it } from "vitest";
import { loadSwitches } from "../app/api";
import { arrivedActionsOn } from "./details";

const fetchJson = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;

describe("arrivedActions", () => {
  it("is read only when it is exactly true", async () => {
    expect((await loadSwitches(fetchJson({ outbound: true, inbound: true, arrivedActions: true }))).arrivedActions).toBe(true);
    for (const v of [false, "true", 1, null]) expect((await loadSwitches(fetchJson({ outbound: true, inbound: true, arrivedActions: v }))).arrivedActions, String(v)).toBeUndefined();
    expect((await loadSwitches(fetchJson({ outbound: true, inbound: true }))).arrivedActions).toBeUndefined();
  });
  it("is on only for switches that were read and say true: loading, failed and off are the card as it was", () => {
    expect(arrivedActionsOn({ kind: "ready", switches: { outbound: true, inbound: true, arrivedActions: true } } as never)).toBe(true);
    expect(arrivedActionsOn({ kind: "ready", switches: { outbound: true, inbound: true } } as never)).toBe(false);
    expect(arrivedActionsOn({ kind: "loading" } as never)).toBe(false);
    expect(arrivedActionsOn({ kind: "failed" } as never)).toBe(false);
  });
});
