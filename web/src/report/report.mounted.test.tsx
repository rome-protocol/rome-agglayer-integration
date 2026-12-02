// @vitest-environment jsdom
// The Report button on screen: drawn only for a row that offers Report and only with the reports switch on; the sheet shows what will be sent; Send posts exactly that; the answer is "sent" or "saved".
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeStateProvider } from "../app/BridgeState";
import { buildView } from "../errors/view";
import { ErrorNote } from "../newscreens/ErrorNote";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const posts: { url: string; body: unknown }[] = [];
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const buttons = () => [...document.body.querySelectorAll("button")].map((b) => b.textContent?.trim());
const click = async (label: string) => { await act(async () => { [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!.click(); }); await flush(); };

async function mount(view: ReturnType<typeof buildView>, o: { reports: boolean; report?: Response | Error } = { reports: true }) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/v1/switches")) return new Response(JSON.stringify({ outbound: true, inbound: true, ...(o.reports ? { reports: true } : {}) }), { status: 200 });
    posts.push({ url, body: JSON.parse(String(init?.body)) });
    if (o.report instanceof Error) throw o.report;
    return o.report ?? new Response(JSON.stringify({ status: "sent", id: "id1", seen: 1 }), { status: 200 });
  }));
  await act(async () => { root.render(<BridgeStateProvider><ErrorNote view={view} /></BridgeStateProvider>); });
  await flush();
}

beforeEach(() => { posts.length = 0; host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

describe("the Report button", () => {
  it("is drawn for a row that offers Report when the switch is on", async () => {
    await mount(buildView("E4", {}));
    expect(buttons()).toContain("Report");
  });

  it("is not drawn with the switch off, and not for a row that does not offer it", async () => {
    await mount(buildView("E4", {}), { reports: false });
    expect(buttons()).not.toContain("Report");
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(buildView("B2a", { sym: "ABC" }));
    expect(buttons()).not.toContain("Report");
  });

  it("opens a sheet that shows what will be sent, sends exactly that with the note, and says Report sent", async () => {
    await mount({ ...buildView("E4", {}), causeId: "upstream_unavailable" });
    await click("Report");
    const sheet = document.body.querySelector('[role="dialog"]')!;
    expect(sheet.textContent).toContain("This is exactly what will be sent");
    const rows = [...sheet.querySelectorAll("dl > div")].map((r) => r.textContent);
    expect(rows).toEqual(["ProblemE4", "Causeupstream_unavailable", "Pageunknown", "TimeAdded when it arrives"]);
    expect(posts).toEqual([]);
    const note = sheet.querySelector("textarea")!;
    expect(note.maxLength).toBe(280);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "it broke at the last step"); note.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(sheet.querySelector("dl")!.textContent).toContain("it broke at the last step");
    await click("Send report");
    expect(posts).toEqual([{ url: "/v1/reports", body: { code: "E4", cause: "upstream_unavailable", page: "unknown", note: "it broke at the last step" } }]);
    expect(document.body.textContent).toContain("Report sent. Thank you.");
    await click("Close");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(buttons()).toContain("Reported");
  });

  it("says Report saved when the API saved it, and offers another try when nothing was taken", async () => {
    await mount(buildView("E4", {}), { reports: true, report: new Response(JSON.stringify({ status: "saved" }), { status: 200 }) });
    await click("Report");
    await click("Send report");
    expect(document.body.textContent).toContain("Report saved. Thank you.");
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
    await mount(buildView("E4", {}), { reports: true, report: new Error("offline") });
    await click("Report");
    await click("Send report");
    expect(document.body.textContent).toContain("The report could not be sent. Try again in a minute.");
    expect(buttons()).toContain("Try again");
    expect(buttons()).not.toContain("Reported");
  });

  it("closes with Cancel and sends nothing", async () => {
    await mount(buildView("E4", {}));
    await click("Report");
    await click("Cancel");
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(posts).toEqual([]);
  });
});
