// @vitest-environment jsdom
// A logo for a token that is already set up: offered only while the token has no logo and the API takes one; signed once after the press; a refused signature says so in a plain line.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddLogo, readHasLogo, WALLET_DID_NOT_SIGN } from "./AddLogo";
import { ADAPTER, noSteps } from "./fixtures";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof File.prototype.arrayBuffer !== "function") {
  File.prototype.arrayBuffer = function (this: File) { return new Promise<ArrayBuffer>((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result as ArrayBuffer); r.readAsArrayBuffer(this); }); };
}

const signLogo = vi.fn<(c: unknown, adapter: string, image: Uint8Array) => Promise<{ image: string; nonce: string; expiry: number; signature: string }>>().mockResolvedValue({ image: "x", nonce: "n", expiry: 1, signature: "s" });
vi.mock("./run", () => ({ signLogo: (c: unknown, a: string, i: Uint8Array) => signLogo(c, a, i) }));

const answer = { ...noSteps("set_up"), logoUpload: true };
const rome = { networkId: 7, name: "Rome Alpha", chainId: 107 };
let host: HTMLElement;
let root: Root;
let posts: string[];
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const png = () => new File([new Uint8Array(6).fill(7)], "mark.png", { type: "image/png" });
const mount = async (over: Partial<Parameters<typeof AddLogo>[0]> = {}) => {
  await act(async () => root.render(<AddLogo adapter={ADAPTER} answer={answer} wallet="0x5667" rome={rome} read={async () => false} {...over} />));
  await flush();
};
const button = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Add logo") as HTMLButtonElement | undefined;
const pick = async () => {
  const input = host.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [png()], configurable: true });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
};

beforeEach(() => {
  vi.clearAllMocks();
  posts = [];
  vi.stubGlobal("fetch", vi.fn(async (u: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(String(u)); return { ok: true, status: 201, json: async () => ({}) }; }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("the logo of a token that is set up", () => {
  it("is offered while the token has no logo: picking sends nothing, Add logo signs once and posts to the adapter, then the logo shows", async () => {
    await mount();
    expect(host.textContent).toContain("Pick the image, then press Add logo.");
    expect(button()).toBeUndefined();
    await pick();
    expect(signLogo).not.toHaveBeenCalled();
    await act(async () => { button()!.click(); });
    await flush();
    expect(signLogo).toHaveBeenCalledTimes(1);
    expect(posts).toEqual([expect.stringContaining(`/v1/logos/requester/${ADAPTER}`)]);
    expect(host.querySelector(`img[src$="/v1/logos/requester/${ADAPTER}"]`)).not.toBeNull();
  });

  it("is not offered when the token has a logo, when it cannot be told, or when the API takes none", async () => {
    await mount({ read: async () => true });
    expect(host.textContent).toBe("");
    await mount({ read: async () => null });
    expect(host.textContent).toBe("");
    await mount({ read: async () => false, answer: { ...answer, logoUpload: false } });
    expect(host.textContent).toBe("");
    await mount({ read: async () => false, answer: { ...answer, logoUpload: undefined } });
    expect(host.textContent).toBe("");
  });

  it("says in one plain line that the wallet did not sign, keeps the image, and asks again on the next press", async () => {
    signLogo.mockRejectedValueOnce(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    await mount();
    await pick();
    await act(async () => { button()!.click(); });
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(WALLET_DID_NOT_SIGN);
    expect(host.textContent).toContain("mark.png");
    expect(posts).toEqual([]);
    await act(async () => { button()!.click(); });
    await flush();
    expect(signLogo).toHaveBeenCalledTimes(2);
    expect(posts).toHaveLength(1);
  });

  it("says why when the upload is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => (init?.method === "POST" ? { ok: false, status: 403, json: async () => ({ error: "not_requester", message: "Only the wallet that began the setup can add a logo." }) } : { ok: false, status: 404, json: async () => ({}) })));
    await mount();
    await pick();
    await act(async () => { button()!.click(); });
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Solgate could not prepare this step. Nothing was sent. Reload.");
  });
});

describe("reading whether a logo is stored", () => {
  it("is false on the API's 404, true on a logo, and null when it cannot be told", async () => {
    expect(await readHasLogo(ADAPTER, (async () => ({ ok: false, status: 404 })) as never)).toBe(false);
    expect(await readHasLogo(ADAPTER, (async () => ({ ok: true, status: 200 })) as never)).toBe(true);
    expect(await readHasLogo(ADAPTER, (async () => ({ ok: false, status: 503 })) as never)).toBeNull();
    expect(await readHasLogo(ADAPTER, (async () => { throw new Error("offline"); }) as never)).toBeNull();
  });
});
