// @vitest-environment jsdom
// The logo picked on the card is its own step of the run: after begin (the adapter is known), before the name and the finish, signed only after its own press (the wallet's own signature, no network fee) and waited for, so the first token
// JSON carries the image where the wallet signs the name; where Solgate's worker sends the name it does not wait for this step, so the image lands first only if the step is signed first. A refused signature stops the run at that step, with a retry and the choice to go on without it; no image picked, no step (the logo is then added from Done).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { UserFacingError } from "../wallet/errors";
import { ADAPTER, evmPending, evmShown, ROME_TOKEN, TOKEN } from "./fixtures";
import type { RowDeps } from "./run";
import { SetupRun, type SetupRunProps } from "./SetupFlow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom's File has no arrayBuffer (every browser's has): read it the old way.
if (typeof File.prototype.arrayBuffer !== "function") {
  File.prototype.arrayBuffer = function (this: File) { return new Promise<ArrayBuffer>((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result as ArrayBuffer); r.readAsArrayBuffer(this); }); };
}

const order: string[] = [];
const signLogo = vi.fn(async (_c: unknown, adapter: string, image: Uint8Array) => { order.push(`sign:${adapter}:${image.length}`); return { image: "x", nonce: "n", expiry: 1, signature: "s" }; });
// The finish waits here while a test holds it, so the steps stay on the screen with the setup begun.
let hold: Promise<void> | null = null;
let holdBegin: Promise<void> | null = null;
const doRow = vi.fn(async (id: string, _d: RowDeps, a: typeof evmShown) => {
  order.push(`row:${id}`);
  if (id === "begin") { await holdBegin; return { ...a, state: "pending" as const, adapter: ADAPTER }; }
  if (id === "finish") { await hold; return { ...a, state: "set_up" as const, steps: [] }; }
  return a;
});
vi.mock("./run", () => ({ doRow: (id: string, d: RowDeps, a: typeof evmShown) => doRow(id, d, a), signLogo: (c: unknown, adapter: string, image: Uint8Array) => signLogo(c, adapter, image) }));

// A test can shorten the upload's waits (the real one waits 15 s between its tries).
let instantWaits = false;
vi.mock("./api", async (orig) => {
  const m = await orig<typeof import("./api")>();
  return { ...m, uploadLogoWhenKnown: (a: string, b: Parameters<typeof m.uploadLogoWhenKnown>[1], o: Parameters<typeof m.uploadLogoWhenKnown>[2] = {}) => m.uploadLogoWhenKnown(a, b, instantWaits ? { ...o, sleep: () => new Promise<void>((r) => setTimeout(r, 5)) } : o) };
});

const alpha: ChainView = { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, explorerUrl: "https://rome.example" };
let host: HTMLElement;
let root: Root;
let posts: string[];
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); expect(done()).toBe(true); };

beforeEach(() => {
  hold = null;
  holdBegin = null;
  instantWaits = false;
  order.length = 0;
  posts = [];
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(String(u)); order.push("post"); return { ok: true, status: 201, json: async () => ({}) }; }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const png = (n = 6) => new File([new Uint8Array(n).fill(7)], "link.png", { type: "image/png" });
const props = (over: Partial<SetupRunProps> = {}): SetupRunProps => ({
  found: { address: ROME_TOKEN, name: "Chainlink", symbol: "LINK", decimals: 18, balance: null }, chain: alpha, origin: { network: 0, token: TOKEN }, comesFrom: "Ethereum Sepolia", tag: { kind: "rome", chain: alpha }, answer: evmShown, lane: "evm",
  ctx: { wallet: "0x5667", rome: { networkId: 7, name: "Rome Alpha", chainId: 107 }, signers: { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() } }, walletName: "MetaMask", logo: true, file: png(), reload: async () => evmShown,
  readEntry: async () => null, solanaLink: () => null, onSend: () => {}, onAnother: () => {}, onClose: () => {}, pollMs: 1, ...over,
});
const mount = async (p: SetupRunProps) => { await act(async () => root.render(<SetupRun {...p} />)); await flush(); };
const text = () => host.textContent ?? "";

const addLogoButton = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Add logo") as HTMLButtonElement | undefined;
/** The logo step's own button (the next steps show a disabled copy of their wording, never this one enabled). */
const signButton = () => [...host.querySelectorAll("button.sg-cta")].find((b) => b.textContent === "Sign to add the logo") as HTMLButtonElement | undefined;
const linkButton = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
const press = async (b: HTMLButtonElement | undefined) => { expect(b).toBeTruthy(); await act(async () => { b!.click(); }); };

describe("the logo picked on the card is its own step", () => {
  it("is signed after its own press, uploaded to the adapter the setup made BEFORE the name and the finish are started, and Done shows it as the token's mark", async () => {
    let release: () => void = () => {};
    hold = new Promise<void>((r) => { release = r; });
    await mount(props());
    await until(() => signButton() !== undefined);
    // The step is listed between Begin and Name it, and nothing is signed or sent by itself; the name and the finish have not started.
    expect(text()).toContain("Step 2 of 4: Logo");
    expect(signLogo).not.toHaveBeenCalled();
    expect(posts).toEqual([]);
    expect(order).toEqual(["row:begin"]);
    await press(signButton());
    await until(() => order.includes("row:finish"));
    expect(signLogo).toHaveBeenCalledTimes(1);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain(`/v1/logos/requester/${ADAPTER}`);
    // The order of the run: begin, the logo signed and uploaded, then the name, then the finish.
    expect(order).toEqual(["row:begin", `sign:${ADAPTER}:6`, "post", "row:name", "row:finish"]);
    release();
    await until(() => text().includes("is on Solana."));
    await until(() => !!host.querySelector(`img[src$="/v1/logos/requester/${ADAPTER}"]`));
    expect(signLogo).toHaveBeenCalledTimes(1);
    expect(addLogoButton()).toBeUndefined();
  });
  it("is not offered before the setup is begun (the adapter is not known yet): the step list is there, with the first step current", async () => {
    holdBegin = new Promise<void>(() => {});
    await mount(props());
    expect(signButton()).toBeUndefined();
    expect(text()).toContain("Step 1 of 4: Begin");
    expect(text()).toContain("Step 2 of 4: Logo");
  });
  it("is no step when none was picked, or when the logo is off: the run is the three steps, and nothing is signed", async () => {
    await mount(props({ file: null }));
    await until(() => text().includes("is on Solana."));
    expect(signLogo).not.toHaveBeenCalled();
    expect(order).toEqual(["row:begin", "row:name", "row:finish"]);
    await act(async () => root.unmount());
    root = createRoot(host);
    order.length = 0;
    await mount(props({ logo: false }));
    await until(() => text().includes("is on Solana."));
    expect(signLogo).not.toHaveBeenCalled();
    expect(order).toEqual(["row:begin", "row:name", "row:finish"]);
    expect(text()).not.toContain("Logo");
  });
  it("stops the run at the step when the wallet refuses the signature, says so, and Try again asks the wallet once more and goes on", async () => {
    signLogo.mockRejectedValueOnce(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    await mount(props());
    await until(() => signButton() !== undefined);
    await press(signButton());
    await until(() => !!host.querySelector('[role="alert"]'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("You cancelled in your wallet. Nothing was sent.");
    expect(posts).toEqual([]);
    // The name and the finish wait: the run is stopped at the logo.
    expect(order).toEqual(["row:begin"]);
    await press(linkButton("Try again"));
    await until(() => signButton() !== undefined);
    await press(signButton());
    await until(() => order.includes("row:finish"));
    expect(signLogo).toHaveBeenCalledTimes(2);
    expect(order).toEqual(["row:begin", `sign:${ADAPTER}:6`, "post", "row:name", "row:finish"]);
  });
  it("lets the person go on without the logo after a refusal: the name and the finish run, nothing is sent, and Done offers Add logo", async () => {
    signLogo.mockRejectedValueOnce(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    await mount(props());
    await until(() => signButton() !== undefined);
    await press(signButton());
    await until(() => !!host.querySelector('[role="alert"]'));
    await press(linkButton("Continue without the logo"));
    await until(() => text().includes("is on Solana."));
    expect(order).toEqual(["row:begin", "row:name", "row:finish"]);
    expect(posts).toEqual([]);
    expect(addLogoButton()).toBeTruthy();
  });
  it("says in plain words why a logo could not be sent, and stops the run there", async () => {
    signLogo.mockRejectedValueOnce(new UserFacingError("Switch your wallet to Rome Alpha and try again."));
    await mount(props());
    await until(() => signButton() !== undefined);
    await press(signButton());
    await until(() => !!host.querySelector('[role="alert"]'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Switch your wallet to Rome Alpha and try again.");
    expect(order).toEqual(["row:begin"]);
  });
  it("says only that the wallet confirms while the logo is signed (it is not a call on chain)", async () => {
    let release: (v: { image: string; nonce: string; expiry: number; signature: string }) => void = () => {};
    signLogo.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    await mount(props());
    await until(() => signButton() !== undefined);
    await press(signButton());
    await until(() => text().includes("Confirm in MetaMask."));
    expect(text()).not.toContain("goes on chain");
    await until(() => signLogo.mock.calls.length === 1);
    release({ image: "x", nonce: "n", expiry: 1, signature: "s" });
    await until(() => order.includes("row:finish"));
  });
  it("counts a logo the API already has as the step done, and goes on to the name and the finish", async () => {
    vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(String(u)); return { ok: false, status: 409, json: async () => ({ error: "logo_exists", message: "This token has a logo already. Rome replaces one through curation." }) }; }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    await mount(props());
    await until(() => signButton() !== undefined);
    await press(signButton());
    await until(() => order.includes("row:finish"));
    expect(text()).not.toContain("This token has a logo already");
  });
  it("says it is waiting while the API does not know the setup yet, never leaving the person with nothing on the screen, and the name and the finish wait for it", async () => {
    vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(String(u)); return { ok: false, status: 404, json: async () => ({ error: "unknown_setup", message: "No setup of that token is known yet. Try again in a few minutes." }) }; }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    await mount(props());
    await until(() => signButton() !== undefined);
    await press(signButton());
    await until(() => text().includes("Waiting for Solgate to see the setup."));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(order).not.toContain("row:name");
  });
  it("goes on waiting after the setup view is closed, and sends the logo when the API knows the setup", async () => {
    instantWaits = true;
    let known = false;
    vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(String(u));
        return known ? { ok: true, status: 201, json: async () => ({}) } : { ok: false, status: 404, json: async () => ({ error: "unknown_setup", message: "No setup of that token is known yet. Try again in a few minutes." }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    await mount(props());
    await until(() => signButton() !== undefined);
    await press(signButton());
    await until(() => posts.length >= 1);
    await act(async () => root.unmount());
    const before = posts.length;
    known = true;
    await until(() => posts.length > before);
    const last = posts.length;
    await flush();
    expect(posts.length).toBe(last);
  });
  it("shows the refusal when the API takes no logo here (its route is not served): the framework's own 404 becomes a plain line", async () => {
    vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
      if (init?.method === "POST") { posts.push(String(u)); return { ok: false, status: 404, json: async () => ({ message: "Route POST:/v1/logos/requester/x not found", error: "Not Found", statusCode: 404 }) }; }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    await mount(props());
    await until(() => signButton() !== undefined);
    await press(signButton());
    await until(() => !!host.querySelector('[role="alert"]'));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("cannot take a logo here.");
  });
  it("of a setup already begun is the first step (its adapter is known), signed only after the press, and before the name and the finish", async () => {
    hold = new Promise<void>(() => {});
    await mount(props({ answer: evmPending }));
    await until(() => signButton() !== undefined);
    expect(text()).toContain("Step 2 of 4: Logo");
    expect(signLogo).not.toHaveBeenCalled();
    await press(signButton());
    await until(() => order.includes("row:finish"));
    expect(order).toEqual([`sign:${ADAPTER}:6`, "post", "row:name", "row:finish"]);
  });
  it("can be added from Done when it was not picked on the card: choose the image, then Add logo, and the wallet signs it once", async () => {
    await mount(props({ file: null }));
    await until(() => text().includes("is on Solana."));
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => { Object.defineProperty(input, "files", { value: [png(9)], configurable: true }); input.dispatchEvent(new Event("change", { bubbles: true })); });
    const add = [...host.querySelectorAll("button")].find((b) => b.textContent === "Add logo") as HTMLButtonElement;
    expect(add).toBeTruthy();
    await act(async () => { add.click(); });
    await until(() => posts.length === 1);
    expect(signLogo).toHaveBeenCalledTimes(1);
    expect(order).toContain(`sign:${ADAPTER}:9`);
  });
  it("refuses an image that is not a PNG, JPEG, WebP or GIF, or is over 256 KB, in plain words, and signs nothing", async () => {
    await mount(props({ file: null }));
    await until(() => text().includes("is on Solana."));
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => { Object.defineProperty(input, "files", { value: [new File(["x"], "a.txt", { type: "text/plain" })], configurable: true }); input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(text()).toContain("Use a PNG, JPEG, WebP or GIF image.");
    await act(async () => { Object.defineProperty(input, "files", { value: [new File([new Uint8Array(256 * 1024 + 1)], "big.png", { type: "image/png" })], configurable: true }); input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(text()).toContain("The image is larger than 256 KB.");
    expect(signLogo).not.toHaveBeenCalled();
  });
  it("refuses an image over the limit the API's answer names, before anything is signed or uploaded, and says that limit", async () => {
    await mount(props({ file: null, answer: { ...evmShown, logoMaxBytes: 64 * 1024 } }));
    await until(() => text().includes("is on Solana."));
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => { Object.defineProperty(input, "files", { value: [new File([new Uint8Array(64 * 1024 + 1)], "big.png", { type: "image/png" })], configurable: true }); input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(text()).toContain("The image is larger than 64 KB.");
    expect(signLogo).not.toHaveBeenCalled();
  });
});
