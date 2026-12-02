// @vitest-environment jsdom
// Motion and arrival: the direction button's turn and the boxes' fade, the step markers, the tab pill, Notify me when ready (and its toast), and the arrival's title and lit mark.
import { useState, type ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import { ClaimError } from "../claim/api";
import { followed } from "../status/fixtures";
import { Flight } from "./Flight";
import { forgetFees } from "./flightFacts";
import { NewScreens } from "./NewScreens";
import { useReadyNotice, type NotifyControl } from "./useReadyNotice";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const loadClaim = vi.hoisted(() => vi.fn());
vi.mock("../claim/api", async (orig) => ({ ...(await orig<typeof import("../claim/api")>()), loadClaim }));
vi.mock("../claim/receiver", () => ({ isReceiver: async () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains = [view({ networkId: 1, name: "Rome Hadrian", kind: "rome" }), view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", etaInSeconds: 360, etaOutSeconds: 900 })];
const SENT_AT = Date.parse("2026-10-30T08:00:00Z");
const deposit = { direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: true, recipient: "0xaa" };
const claims = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), toActivity: undefined, receive: true, ...over });
const notReady = () => Promise.reject(new ClaimError(409, "proof_not_ready", "The proof for this transfer is not ready yet. Try again shortly."));
const answer = { transfer: {}, steps: [{ id: "r", kind: "solana-receive", fee: null }] };

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); forgetFees(); loadClaim.mockReset(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const mount = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); };

describe("the steps", () => {
  it("shows a finished step as a check and an open one with its numeral", async () => {
    await mount(<Flight state={followed("certified", deposit)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims()} />);
    const marks = [...host.querySelectorAll(".sg-steps .n")];
    expect(marks.map((m) => m.classList.contains("ck"))).toEqual([true, false, false, false]);
    expect(marks[0]!.querySelector("svg")).not.toBeNull();
    expect(marks[1]!.textContent).toBe("II");
  });
  it("pops a marker when its stage lands while the view is open, and not at the first paint", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await mount(<Flight state={followed("settled", deposit)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims({ receive: false })} />);
    expect(host.querySelector(".sg-steps .n.pop")).toBeNull();
    await mount(<Flight state={followed("ready_to_claim", deposit)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims({ receive: false })} />);
    const popped = [...host.querySelectorAll(".sg-steps li")].map((li) => li.querySelector(".n")!.classList.contains("pop"));
    expect(popped.filter(Boolean).length).toBeGreaterThan(0);
    await act(async () => { vi.advanceTimersByTime(700); });
    expect(host.querySelector(".sg-steps .n.pop")).toBeNull();
  });
});

describe("the arrival", () => {
  const done = { ...deposit, toSolanaWallet: false };
  it("keeps the amount as it is, lights the token mark and switches the title when step IV lands", async () => {
    await mount(<Flight state={followed("ready_to_claim", done)} chains={chains} wallets={{ evm: "0xaa", solana: null }} claims={claims({ receive: false })} />);
    expect(host.querySelector(".sg-flight-head h2")?.className).toBe("");
    const amount = host.querySelector(".sg-flight-sum .amt")?.textContent;
    await mount(<Flight state={followed("claimed", done)} chains={chains} wallets={{ evm: "0xaa", solana: null }} claims={claims({ receive: false })} />);
    expect(host.querySelector(".sg-flight-head h2")?.textContent).toBe("Arrived.");
    expect(host.querySelector(".sg-flight-head h2")?.className).toMatch(/^sg-retitle-[12]$/);
    expect(host.querySelector(".sg-flight")?.className).toContain("is-arrived");
    expect(host.querySelector(".sg-flight")?.className).toContain("arrived-now");
    expect(host.querySelector(".sg-flight-sum .amt")?.textContent).toBe(amount);
  });
  it("plays no arrival for a transfer that had already arrived when the view opened", async () => {
    await mount(<Flight state={followed("received", done)} chains={chains} wallets={{ evm: "0xaa", solana: null }} claims={claims({ receive: false })} />);
    expect(host.querySelector(".sg-flight")?.className).toContain("is-arrived");
    expect(host.querySelector(".sg-flight")?.className).not.toContain("arrived-now");
    expect(host.querySelector(".sg-flight-head h2")?.className).toBe("");
  });
});

describe("Notify me when ready", () => {
  const notify = (over: Partial<NotifyControl> = {}): NotifyControl => ({ on: false, toggle: vi.fn(), blocked: false, ready: vi.fn(), ...over });
  const flight = (n: NotifyControl | undefined) => <Flight state={followed("ready_to_claim", deposit)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims({ fee: true })} notify={n} />;
  const clock = () => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); vi.setSystemTime(SENT_AT + 61_000); };
  const bell = () => [...host.querySelectorAll("button")].find((b) => b.classList.contains("sg-notify"));

  it("shows the button under the bar while the proof is awaited, and nothing where the browser has no Notification API", async () => {
    clock();
    loadClaim.mockImplementation(notReady);
    const n = notify();
    await mount(flight(n));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(bell()?.textContent).toBe("Notify me when ready");
    expect(bell()?.getAttribute("aria-pressed")).toBe("false");
    act(() => { bell()!.click(); });
    expect(n.toggle).toHaveBeenCalledTimes(1);
    await mount(flight(undefined));
    expect(bell()).toBeUndefined();
  });
  it("says it is on, and that the person can switch tabs", async () => {
    clock();
    loadClaim.mockImplementation(notReady);
    await mount(flight(notify({ on: true })));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(bell()?.textContent).toBe("Notifying · keep Solgate open in a tab");
    expect(bell()?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector(".sg-leave")?.textContent).toContain("Switch tabs freely.");
  });
  it("says so when the browser has blocked notifications", async () => {
    clock();
    loadClaim.mockImplementation(notReady);
    await mount(flight(notify({ blocked: true })));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(host.textContent).toContain("Notifications are blocked for this site in your browser.");
  });
  it("tells when the wait ends, once, with the amount and the chain", async () => {
    clock();
    loadClaim.mockImplementationOnce(notReady).mockResolvedValue(answer);
    const n = notify({ on: true });
    await mount(flight(n));
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(n.ready).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(n.ready).toHaveBeenCalledTimes(1);
    expect(vi.mocked(n.ready).mock.calls[0]![0]).toEqual({ title: "Ready to claim", body: "1.5 wSOL is ready to claim on Solana. Open Solgate." });
  });
  it("tells nothing when the person did not ask", async () => {
    clock();
    loadClaim.mockImplementationOnce(notReady).mockResolvedValue(answer);
    const n = notify({ on: false });
    await mount(flight(n));
    await act(async () => { await vi.advanceTimersByTimeAsync(10010); });
    expect(n.ready).toHaveBeenCalledTimes(0);
  });
});

describe("Notify me: told only when the claim is open", () => {
  const notify = (): NotifyControl => ({ on: true, toggle: vi.fn(), blocked: false, ready: vi.fn() });
  const clock = () => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); vi.setSystemTime(SENT_AT + 61_000); };
  const rec = (status: "certified" | "ready_to_claim", over: object = {}) => ({ ...followed(status, { id: "t-x", ...over }), id: "t-x" });
  const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const bad = () => Promise.reject(new ClaimError(500, "internal", "Something went wrong."));
  const toRome = { ...deposit, toSolanaWallet: false, recipient: "0xaa" };
  const own = (evm: string | null) => claims({ receive: true, evm, fee: true });
  const mine = (n: NotifyControl, state: ReturnType<typeof rec>, evm: string | null = "0xaa", extra: Partial<ClaimControl> = {}) => <Flight state={state} chains={chains} wallets={{ evm, solana: null }} claims={{ ...own(evm), ...extra }} notify={n} />;

  it("(a) is not told when the claim probe gets an answer that is not 'not ready' and not steps", async () => {
    clock();
    loadClaim.mockImplementationOnce(notReady).mockImplementationOnce(bad).mockImplementation(notReady);
    const n = notify();
    await mount(mine(n, rec("ready_to_claim", toRome)));
    await tick(10);
    expect(host.querySelector(".sg-wait")).not.toBeNull();
    await tick(5000);
    expect(host.querySelector(".sg-wait")).toBeNull();
    await tick(20000);
    expect(n.ready).not.toHaveBeenCalled();
  });
  it("(a) is not told when the Receive fee read fails, and is told once it reads", async () => {
    clock();
    loadClaim.mockImplementationOnce(notReady).mockImplementationOnce(bad).mockResolvedValue(answer);
    const n = notify();
    await mount(<Flight state={rec("ready_to_claim", deposit)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims({ fee: true })} notify={n} />);
    await tick(10);
    await tick(5000);
    expect(n.ready).not.toHaveBeenCalled();
    await tick(5000);
    expect(n.ready).toHaveBeenCalledTimes(1);
  });
  it("(b) is not told when the EVM wallet switches account during the wait", async () => {
    clock();
    loadClaim.mockImplementation(notReady);
    const n = notify();
    await mount(mine(n, rec("ready_to_claim", toRome)));
    await tick(10);
    expect(host.querySelector(".sg-wait")).not.toBeNull();
    await mount(mine(n, rec("ready_to_claim", toRome), "0xbb"));
    await tick(10);
    expect(host.querySelector(".sg-wait")).toBeNull();
    await tick(20000);
    expect(n.ready).not.toHaveBeenCalled();
  });
  it("(b) is not told when the Solana wallet disconnects during a Receive wait", async () => {
    clock();
    loadClaim.mockImplementation(notReady);
    const n = notify();
    await mount(<Flight state={rec("ready_to_claim", deposit)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims({ fee: true })} notify={n} />);
    await tick(10);
    await mount(<Flight state={rec("ready_to_claim", deposit)} chains={chains} wallets={{ evm: null, solana: null }} claims={claims({ fee: true })} notify={n} />);
    await tick(20000);
    expect(n.ready).not.toHaveBeenCalled();
  });
  it("(c) is not told when the transfer is stopped during the wait", async () => {
    clock();
    loadClaim.mockImplementation(notReady);
    const n = notify();
    await mount(mine(n, rec("ready_to_claim", toRome)));
    await tick(10);
    await mount(mine(n, rec("ready_to_claim", { ...toRome, stopped: true })));
    await tick(20000);
    expect(n.ready).not.toHaveBeenCalled();
  });
  it("(d) is not told when the record turns ready and the API then says the proof is not ready; it is told once the steps come", async () => {
    clock();
    loadClaim.mockImplementationOnce(notReady).mockImplementationOnce(notReady).mockResolvedValue(answer);
    const n = notify();
    await mount(<Flight state={rec("certified", deposit)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims({ fee: true })} notify={n} />);
    await tick(10);
    expect(host.querySelector(".sg-wait")).not.toBeNull();
    await mount(<Flight state={rec("ready_to_claim", deposit)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims({ fee: true })} notify={n} />);
    await tick(10);
    expect(n.ready).not.toHaveBeenCalled();
    expect(host.querySelector(".sg-wait")).not.toBeNull();
    await tick(5000);
    expect(n.ready).not.toHaveBeenCalled();
    await tick(5000);
    expect(n.ready).toHaveBeenCalledTimes(1);
  });
  it("does not light an enabled Claim while the own-claim probe has not answered at the flip", async () => {
    clock();
    loadClaim.mockImplementation(() => new Promise(() => { /* never answers */ }));
    await mount(mine(notify(), rec("certified", toRome)));
    await tick(10);
    await mount(mine(notify(), rec("ready_to_claim", toRome)));
    await tick(10);
    expect(host.querySelector(".sg-cta.lit")).toBeNull();
    expect(host.querySelector(".sg-cta:not([disabled])")).toBeNull();
  });
  it("does not light the button when the probe fails", async () => {
    clock();
    loadClaim.mockImplementationOnce(notReady).mockImplementation(bad);
    await mount(mine(notify(), rec("certified", toRome)));
    await tick(10);
    await mount(mine(notify(), rec("ready_to_claim", toRome)));
    await tick(6000);
    expect(host.querySelector(".sg-cta.lit")).toBeNull();
  });
  it("lights the button once it is ready while the view is open, and not at the first paint", async () => {
    clock();
    loadClaim.mockImplementationOnce(notReady).mockResolvedValue(answer);
    await mount(<Flight state={rec("ready_to_claim", deposit)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims({ fee: true })} />);
    await tick(10);
    expect(host.querySelector(".sg-cta.lit")).toBeNull();
    await tick(5000);
    expect(host.querySelector(".sg-cta:not([disabled])")).not.toBeNull();
    expect(host.querySelector(".sg-cta.lit")).not.toBeNull();
  });
});

describe("Notify keeps the view across tabs", () => {
  const rec = (status: "certified" | "ready_to_claim") => ({ ...followed(status, { id: "t-x", ...deposit, destination: { networkId: 7, name: "Rome Test Chain" } }), id: "t-x" });
  it("keeps the watched transfer for Bridge after the notice has fired, until the person leaves it", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 61_000);
    const N = function () { /* none */ } as unknown as { permission: string; requestPermission: () => Promise<string> };
    N.permission = "granted";
    N.requestPermission = async () => "granted";
    vi.stubGlobal("Notification", N);
    loadClaim.mockImplementationOnce(notReady).mockResolvedValue(answer);
    const closed = vi.fn();
    function App() {
      const [tab, setTab] = useState("bridge");
      const [open, setOpen] = useState(true);
      const [status, setStatus] = useState<"certified" | "ready_to_claim">("certified");
      return (
        <>
          <button id="flip" onClick={() => setStatus("ready_to_claim")} />
          <NewScreens {...props(tab, { wallets: { evm: null, solana: "S0" }, claims: claims({ fee: true }), panel: open ? rec(status) : null, onTab: setTab, onCloseTransfer: () => { closed(); setOpen(false); } })} />
        </>
      );
    }
    await mount(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await act(async () => { host.querySelector<HTMLButtonElement>(".sg-notify")!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const tabs = [...host.querySelectorAll<HTMLButtonElement>(".sg-tab")];
    await act(async () => { tabs.find((b) => b.textContent?.startsWith("Activity"))!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>("#flip")!.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(host.querySelector(".sg-toast")).not.toBeNull();
    await act(async () => { [...host.querySelectorAll<HTMLButtonElement>(".sg-tab")].find((b) => b.textContent?.startsWith("Bridge"))!.click(); });
    expect(closed).not.toHaveBeenCalled();
    expect(host.querySelector(".sg-flight")).not.toBeNull();
    await act(async () => { host.querySelector<HTMLButtonElement>(".sg-flight .sg-ghost")!.click(); });
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe("the notice's own state", () => {
  function Probe({ id }: { id: string | null }) {
    const notice = useReadyNotice(id);
    const c = notice.control?.("a");
    return <div><span id="has">{String(notice.control !== null)}</span><span id="on">{String(c?.on)}</span><span id="blocked">{String(c?.blocked)}</span><span id="toast">{notice.toast?.title ?? ""}</span><button id="go" onClick={() => c?.toggle()} /><button id="say" onClick={() => c?.ready({ title: "Ready to claim", body: "x" })} /><span id="watch">{String(notice.watching)}</span></div>;
  }
  const text = (id: string) => host.querySelector(`#${id}`)!.textContent;
  const click = async (id: string) => { await act(async () => { host.querySelector<HTMLButtonElement>(`#${id}`)!.click(); }); };
  const stub = (permission: NotificationPermission, asked: NotificationPermission = permission) => {
    const request = vi.fn(async () => { (Notification as unknown as { permission: string }).permission = asked; return asked; });
    const made: { title: string }[] = [];
    function N(this: { title: string }, title: string) { this.title = title; made.push(this); }
    (N as unknown as { permission: string }).permission = permission;
    (N as unknown as { requestPermission: unknown }).requestPermission = request;
    vi.stubGlobal("Notification", N);
    return { request, made };
  };

  it("has no control where the browser has no Notification API", async () => {
    await mount(<Probe id="a" />);
    expect(text("has")).toBe("false");
  });
  it("asks on the click, turns on when granted, and shows a toast when told", async () => {
    const s = stub("default", "granted");
    await mount(<Probe id="a" />);
    expect(text("has")).toBe("true");
    await click("go");
    expect(s.request).toHaveBeenCalledTimes(1);
    expect(text("on")).toBe("true");
    expect(text("watch")).toBe("true");
    await click("say");
    expect(text("on")).toBe("false");
    expect(text("toast")).toBe("Ready to claim");
    expect(s.made).toHaveLength(0);
  });
  it("tells the browser too when the page is in the background", async () => {
    const s = stub("granted");
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await mount(<Probe id="a" />);
    await click("go");
    await click("say");
    expect(s.made.map((m) => m.title)).toEqual(["Ready to claim"]);
  });
  it("stays off and says blocked when the permission is denied, and a second click turns it off", async () => {
    stub("denied");
    await mount(<Probe id="a" />);
    await click("go");
    expect(text("on")).toBe("false");
    expect(text("blocked")).toBe("true");
    stub("granted");
    await mount(<Probe id="a" />);
    await click("go");
    expect(text("on")).toBe("true");
    await click("go");
    expect(text("on")).toBe("false");
  });
  it("drops the ask when another transfer is opened", async () => {
    stub("granted");
    await mount(<Probe id="a" />);
    await click("go");
    expect(text("on")).toBe("true");
    await mount(<Probe id="b" />);
    expect(text("watch")).toBe("false");
    await mount(<Probe id="a" />);
    expect(text("on")).toBe("false");
  });
});

const none: never[] = [];
const bridgeChains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const props = (tab: string, over: object = {}) => ({
  tab, chains: bridgeChains, ...Object.fromEntries([["tokens", none]]), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: "", amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false, onTab: vi.fn(), onDirection: vi.fn(), onRomeSide: vi.fn(), onOther: vi.fn(), onMint: vi.fn(), onAmount: vi.fn(), onAction: vi.fn(), ...over,
}) as unknown as ComponentProps<typeof NewScreens>;

describe("the direction button", () => {
  it("turns half a turn for each switch while the boxes cross-fade, one motion started again by each switch", async () => {
    const p = props("bridge");
    await mount(<NewScreens {...p} />);
    const btn = () => host.querySelector<HTMLButtonElement>(".sg-flip button")!;
    const boxes = () => [...host.querySelectorAll(".sg-box")].map((b) => b.className);
    expect(btn().style.getPropertyValue("--turn")).toBe("0deg");
    expect(boxes().every((c) => !c.includes("swap-"))).toBe(true);
    await act(async () => { btn().click(); });
    expect(btn().style.getPropertyValue("--turn")).toBe("180deg");
    expect(boxes().every((c) => c.includes("swap-1"))).toBe(true);
    await act(async () => { btn().click(); });
    expect(btn().style.getPropertyValue("--turn")).toBe("360deg");
    expect(boxes().every((c) => c.includes("swap-2"))).toBe(true);
    expect(p.onDirection).toHaveBeenCalledTimes(2);
  });
});

describe("the tab pill", () => {
  it("is one element under the open tab, measured from it, and takes its first place without sliding", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockReturnValue(120);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(80);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(2);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(34);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    await mount(<NewScreens {...props("add")} />);
    expect(host.querySelector(".sg-toast-live")?.getAttribute("role")).toBe("status");
    expect(host.querySelector(".sg-toast")).toBeNull();
    const pill = host.querySelector<HTMLElement>(".sg-pill-bg")!;
    expect(pill).not.toBeNull();
    expect(host.querySelectorAll(".sg-pill-bg")).toHaveLength(1);
    expect([pill.style.left, pill.style.right, pill.style.top, pill.style.height]).toEqual(["120px", "200px", "2px", "34px"]);
    expect(host.querySelector(".sg-tabs")?.className).toContain("has-pill");
  });
});

describe("reduced motion", () => {
  const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
  it("keeps every animation and transition of this stage inside no-preference, so reduced motion shows the end states at once", () => {
    const at = css.indexOf("/* Motion and arrival:");
    const block = css.slice(at);
    const open = block.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(open).toBeGreaterThan(0);
    const outside = block.slice(0, open);
    expect(outside).not.toMatch(/animation:|transition:/);
    const inside = block.slice(open);
    for (const name of ["sg-swap-a", "sg-pop", "sg-ring", "sg-rise", "sg-retitle-a", "sg-toast-in"]) expect(inside).toContain(`animation: ${name}`);
    expect(inside).toContain(".sg-pill-bg.slides { transition:");
    expect(inside).toContain(".sg-cta.lit { animation: sg-lit");
    expect(inside).toContain(".sg-pill-bg.slides.to-r { transition: right 160ms ease, left 160ms ease 60ms");
    expect(inside).toContain(".sg-pill-bg.slides.to-l { transition: left 160ms ease, right 160ms ease 60ms");
    expect(css).toContain('.sg-tabs.has-pill .sg-tab[aria-current="page"] { background: transparent; }');
    expect(inside).toContain(".sg-flip button { transform: rotate(var(--turn, 0deg)); transition:");
  });
});
