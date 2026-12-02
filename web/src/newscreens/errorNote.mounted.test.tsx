// @vitest-environment jsdom
// The error note on screen: the line, Retry only where trying again can work, the countdown of an automatic retry, the collapsed Details with its copy icon, and the Report hook (the page's own button is in report/report.mounted.test.tsx).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildView } from "../errors/view";
import { ErrorNote } from "./ErrorNote";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const show = async (el: React.ReactElement) => { await act(async () => root.render(el)); };
const buttons = () => [...host.querySelectorAll("button")].map((b) => b.textContent?.trim() ?? b.getAttribute("aria-label"));

beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); vi.useFakeTimers(); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the error note", () => {
  it("draws the line, and a Retry for a cause where trying again can work", async () => {
    const onRetry = vi.fn();
    await show(<ErrorNote view={buildView("D1b", {})} onRetry={onRetry} />);
    expect(host.textContent).toContain("Solgate cannot get a quote right now. Try again in a minute.");
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "Try again")!;
    await act(async () => { retry.click(); });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("draws no Retry for a fixed refusal, even when the screen can retry", async () => {
    for (const row of ["B2a", "B14", "B21", "A40", "A37", "B17a", "C15b", "B25a"] as const) {
      await show(<ErrorNote view={buildView(row, { sym: "ABC", chain: "X" })} onRetry={() => {}} />);
      expect(buttons(), row).not.toContain("Try again");
      expect(buttons(), row).not.toContain("Try now");
    }
  });

  it("draws no Retry where the screen has no way to retry", async () => {
    await show(<ErrorNote view={buildView("D1b", {})} />);
    expect(buttons()).not.toContain("Try again");
  });

  it("counts a rate limit down by itself and asks again once, at zero", async () => {
    const onRetry = vi.fn();
    await show(<ErrorNote view={buildView("B1", {}, [], { seconds: 3 })} onRetry={onRetry} />);
    expect(host.textContent).toContain("Trying again in 3 s.");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(host.textContent).toContain("Trying again in 2 s.");
    expect(onRetry).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(onRetry).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(buttons()).toContain("Try now");
  });

  it("keeps the codes and the other party's words behind a collapsed Details line with a copy icon", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await show(<ErrorNote view={buildView("A8", { wallet: "MetaMask" }, ["code -32603", "nonce too low"])} />);
    expect(host.textContent).toContain("MetaMask could not complete this step. Try again.");
    expect(host.textContent).not.toContain("nonce too low");
    const toggle = host.querySelector<HTMLButtonElement>(".sg-err-toggle")!;
    expect(toggle.textContent).toBe("Details");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { toggle.click(); });
    expect(host.querySelector(".sg-err-code")?.textContent).toBe("code -32603 · nonce too low");
    const copy = host.querySelector<HTMLButtonElement>('button[aria-label="Copy details"]')!;
    expect(copy.querySelector("svg")).not.toBeNull();
    await act(async () => { copy.click(); });
    expect(writeText).toHaveBeenCalledWith("code -32603 · nonce too low");
  });

  it("shows no Details when there is nothing behind the line", async () => {
    await show(<ErrorNote view={buildView("B2a", { sym: "ABC" })} />);
    expect(host.querySelector(".sg-err-details")).toBeNull();
  });

  it("draws a given Report button only for the causes that carry it, and none without the switch", async () => {
    await show(<ErrorNote view={buildView("A46", {})} />);
    expect(buttons().filter((b) => /report/i.test(b ?? ""))).toEqual([]);
    const renderReport = vi.fn(() => <button type="button">Report</button>);
    await show(<ErrorNote view={buildView("A46", {})} renderReport={renderReport} />);
    expect(buttons()).toContain("Report");
    expect(renderReport).toHaveBeenCalledWith(expect.objectContaining({ row: "A46" }));
    await show(<ErrorNote view={buildView("B2a", { sym: "ABC" })} renderReport={renderReport} />);
    expect(buttons()).not.toContain("Report");
  });

  it("draws Reload always, and the other next steps only where the screen can do them", async () => {
    await show(<ErrorNote view={buildView("B11b", {})} />);
    expect(buttons()).toContain("Reload");
    const onAction = vi.fn();
    await show(<ErrorNote view={buildView("B34", {})} onAction={onAction} handles={["open-activity"]} />);
    const open = [...host.querySelectorAll("button")].find((b) => b.textContent === "Open Activity")!;
    await act(async () => { open.click(); });
    expect(onAction).toHaveBeenCalledWith("open-activity", expect.objectContaining({ row: "B34" }));
    await show(<ErrorNote view={buildView("B34", {})} />);
    expect(buttons()).not.toContain("Open Activity");
  });

  it("draws a next step only where the screen says it handles it, so no button does nothing; Reload always reloads", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { reload });
    const onAction = vi.fn();
    // A screen that handles only Open Activity: Choose wallet, Switch network and View in explorer are not drawn.
    for (const row of ["A34", "A6", "A14", "B6", "C19d"] as const) {
      await show(<ErrorNote view={buildView(row, { sym: "ABC", chain: "X" })} onAction={onAction} handles={["open-activity"]} />);
      expect(buttons(), row).not.toContain("Choose wallet");
      expect(buttons(), row).not.toContain("Switch to X");
      expect(buttons(), row).not.toContain("View in explorer");
      expect(buttons(), row).not.toContain("Use max");
    }
    // The wrapper factory carries Reload and Open Activity: Reload reloads the page, Open Activity goes to the screen's handler.
    await show(<ErrorNote view={buildView("E1", {})} onAction={onAction} handles={["open-activity"]} />);
    const find = (t: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === t)!;
    await act(async () => { find("Reload").click(); });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(onAction).not.toHaveBeenCalled();
    await act(async () => { find("Open Activity").click(); });
    expect(onAction).toHaveBeenCalledWith("open-activity", expect.objectContaining({ row: "E1" }));
    // A step the screen does not list is not drawn even with a handler.
    await show(<ErrorNote view={buildView("A34", { wallet: "W" })} onAction={onAction} />);
    expect(buttons()).not.toContain("Choose wallet");
  });

  it("draws nothing for a cause that says nothing", async () => {
    await show(<ErrorNote view={buildView("A26", {})} />);
    expect(host.textContent).toBe("");
  });
});

describe("the 'then Report' words follow the Report button", () => {
  it("says 'then Report' only where the Report button is drawn, and keeps a line a screen rewrote", async () => {
    const renderReport = () => <button type="button">Report</button>;
    await show(<ErrorNote view={buildView("A46", {})} renderReport={renderReport} />);
    expect(host.querySelector(".sg-err-line")?.textContent).toBe("Solgate could not prepare this step. Nothing was sent. Reload, then Report if it happens again.");
    await show(<ErrorNote view={buildView("A46", {})} />);
    expect(host.querySelector(".sg-err-line")?.textContent).toBe("Solgate could not prepare this step. Nothing was sent. Reload.");
    await show(<ErrorNote view={{ ...buildView("A46", {}), message: "A line the screen wrote." }} renderReport={renderReport} />);
    expect(host.querySelector(".sg-err-line")?.textContent).toBe("A line the screen wrote.");
  });
});
