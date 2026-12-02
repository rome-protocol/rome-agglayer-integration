import { describe, expect, it, vi } from "vitest";
import { loadMySetupsPage, loadRomeSetupSteps, readSetUpToken, uploadLogo, uploadLogoWhenKnown } from "./api";
import { ADAPTER, BORN, evmEligible, ROME_NET, ROME_TOKEN, TOKEN } from "./fixtures";

const json = (status: number, body: unknown) => vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body });
const q = { network: ROME_NET, token: ROME_TOKEN, wallet: "evm" as const };

describe("the steps answer, asked by a Rome chain and the token's address on it", () => {
  it("asks for the Rome chain's network id, the token's address on it and the wallet's kind, and is never kept by the browser", async () => {
    const f = json(200, evmEligible);
    expect(await loadRomeSetupSteps(q, f)).toEqual(evmEligible);
    expect(f.mock.calls[0]![0]).toBe(`/v1/setup/steps?romeNetwork=${ROME_NET}&romeToken=${ROME_TOKEN}&wallet=evm`);
    expect(f.mock.calls[0]![1]).toEqual({ cache: "no-store" });
  });
  it("names the requester when it has one (an EVM address, or a Solana wallet's public key), so the API can price each step from the proxy's estimate of its call from it", async () => {
    const wallet = `0x${"5a".repeat(20)}`;
    const f = json(200, evmEligible);
    await loadRomeSetupSteps({ ...q, from: wallet }, f);
    expect(f.mock.calls[0]![0]).toBe(`/v1/setup/steps?romeNetwork=${ROME_NET}&romeToken=${ROME_TOKEN}&wallet=evm&from=${wallet}`);
    const g = json(200, evmEligible);
    await loadRomeSetupSteps({ ...q }, g);
    expect(g.mock.calls[0]![0]).not.toContain("from=");
    const key = "11111111111111111111111111111112";
    const h = json(200, evmEligible);
    await loadRomeSetupSteps({ ...q, wallet: "solana", from: key }, h);
    expect(h.mock.calls[0]![0]).toBe(`/v1/setup/steps?romeNetwork=${ROME_NET}&romeToken=${ROME_TOKEN}&wallet=solana&from=${key}`);
  });
  it("asks by the Rome chain and the token's address unless the token's origin is given (a token with no copy on the Rome chain yet)", async () => {
    const f = json(200, evmEligible);
    await loadRomeSetupSteps({ ...q, wallet: "solana" }, f);
    expect(f.mock.calls[0]![0]).not.toContain("originNetwork");
    expect(f.mock.calls[0]![0]).toContain("wallet=solana");
  });
  it("asked by the token's origin, sends the origin and not the Rome token, and reads the API's new setup as eligible on the Rome chain asked about", async () => {
    const origin = BORN;
    const f = json(200, { ...evmEligible, state: "new", romeNetwork: undefined });
    const a = await loadRomeSetupSteps({ ...q, origin }, f);
    expect(f.mock.calls[0]![0]).toBe(`/v1/setup/steps?originNetwork=0&originToken=${BORN.token}&wallet=evm`);
    expect(a).toMatchObject({ open: true, state: "eligible", romeNetwork: ROME_NET });
    expect(await loadRomeSetupSteps(q, json(200, { ...evmEligible, state: "new" }))).toEqual({ open: false });
  });
  it("is closed, so the page says setup is not open, when the API says closed or sends no factory", async () => {
    expect(await loadRomeSetupSteps(q, json(200, { open: false, steps: [] }))).toEqual({ open: false });
    expect(await loadRomeSetupSteps(q, json(200, { ...evmEligible, factory: undefined }))).toEqual({ open: false });
    expect(await loadRomeSetupSteps(q, json(200, { ...evmEligible, state: undefined }))).toEqual({ open: false });
  });
  it("throws when the API cannot be asked (an error answer, or no answer), so the page can say it could not check", async () => {
    await expect(loadRomeSetupSteps(q, json(500, {}))).rejects.toThrow();
    await expect(loadRomeSetupSteps(q, json(400, { error: "unknown_chain" }))).rejects.toThrow();
    await expect(loadRomeSetupSteps(q, vi.fn().mockRejectedValue(new Error("down")))).rejects.toThrow();
  });
  it("tells too many requests from other errors, with the API's own wait when it names one", async () => {
    const said = (h: Record<string, string>) => vi.fn().mockResolvedValue({ ok: false, status: 429, headers: new Headers(h), json: async () => ({}) });
    await expect(loadRomeSetupSteps(q, said({ "retry-after": "7" }))).rejects.toMatchObject({ tooMany: true, waitMs: 7000 });
    await expect(loadRomeSetupSteps(q, said({}))).rejects.toMatchObject({ tooMany: true, waitMs: undefined });
    await expect(loadRomeSetupSteps(q, json(429, {}))).rejects.toMatchObject({ tooMany: true });
    await expect(loadRomeSetupSteps(q, json(500, {}))).rejects.not.toMatchObject({ tooMany: true });
  });
});

describe("the logo's upload", () => {
  const body = { image: "AAAA", nonce: `0x${"1".repeat(64)}`, expiry: 1, signature: "0xsig" };
  it("posts the signed body to the token's adapter", async () => {
    const f = json(201, { logo: "x" });
    await uploadLogo(ADAPTER, body, f);
    expect(f.mock.calls[0]![0]).toBe(`/v1/logos/requester/${ADAPTER}`);
    expect(JSON.parse((f.mock.calls[0]![1] as { body: string }).body)).toEqual(body);
  });
  it("says the API's own plain line when it refuses (only the wallet that began the setup may add one)", async () => {
    await expect(uploadLogo(ADAPTER, body, json(403, { error: "not_the_requester", message: "Only the wallet that began this setup can give it a logo." }))).rejects.toThrow("Only the wallet that began this setup can give it a logo.");
    await expect(uploadLogo(ADAPTER, body, json(502, {}))).rejects.toThrow(/logo upload answered 502/);
    // A route this deployment does not serve (token details off, no logo store) is the framework's line, never shown: the page says logos are not taken here, never nothing.
    await expect(uploadLogo(ADAPTER, body, json(404, { message: `Route POST:/v1/logos/requester/${ADAPTER} not found`, error: "Not Found", statusCode: 404 }))).rejects.toMatchObject({ code: "uploads_off", status: 404 });
    await expect(uploadLogo(ADAPTER, body, json(404, "<html>not found</html>"))).rejects.toMatchObject({ code: "uploads_off" });
  });
});

describe("the token once set up", () => {
  const entry = { mint: "M", symbol: "USDT", originNetwork: 0, originToken: TOKEN.toUpperCase().replace("0X", "0x") };
  it("is read fresh, a few times, until the list has it by its home chain and address", async () => {
    const f = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ tokens: [] }) }).mockResolvedValueOnce({ ok: true, json: async () => ({ tokens: [entry] }) });
    expect(await readSetUpToken({ network: 0, token: TOKEN }, { f: f as never, waitMs: 0 })).toEqual(entry);
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[0]![1]).toEqual({ cache: "no-store" });
  });
  it("is null when it never shows, and never throws", async () => {
    expect(await readSetUpToken({ network: 0, token: TOKEN }, { f: vi.fn().mockRejectedValue(new Error("down")) as never, tries: 2, waitMs: 0 })).toBeNull();
  });
});

describe("the token once set up, named to the API", () => {
  const entry = { mint: "M", symbol: "USDT", address: `0x${"c0".repeat(20)}`, adapter: ADAPTER, originNetwork: 0, originToken: TOKEN };
  it("takes the setup by its adapter when it is known: another setup of the same origin is another token", async () => {
    const other = { mint: "OTHER", symbol: "USDT", address: `0x${"0b".repeat(20)}`, adapter: `0x${"0e".repeat(20)}`, originNetwork: 0, originToken: TOKEN };
    const f = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({}) }).mockResolvedValueOnce({ ok: true, json: async () => ({ tokens: [other, entry] }) });
    expect(await readSetUpToken({ network: 0, token: TOKEN, adapter: ADAPTER.toUpperCase().replace("0X", "0x") }, { f: f as never, waitMs: 0 })).toEqual(entry);
  });
  it("asks for the adapter's balance first, which makes the API read the factory's new events now, then reads the list", async () => {
    const f = vi.fn().mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: "unknown_token" }) }).mockResolvedValueOnce({ ok: true, json: async () => ({ tokens: [entry] }) });
    expect(await readSetUpToken({ network: 0, token: TOKEN, adapter: ADAPTER }, { f: f as never, waitMs: 0 })).toEqual(entry);
    expect(f.mock.calls[0]![0]).toBe(`/v1/balances?token=${ADAPTER}`);
    expect(f.mock.calls[1]![0]).toBe("/v1/tokens");
  });
});

describe("the logo's upload while the API does not know the setup yet", () => {
  const body = { image: "AAAA", nonce: `0x${"1".repeat(64)}`, expiry: 1, signature: "0xsig" };
  const unknown = { ok: false, status: 404, json: async () => ({ error: "unknown_setup", message: "No setup of that token is known yet. Try again in a few minutes." }) };
  it("sends the same signed body again, so the wallet is asked once", async () => {
    const f = vi.fn().mockResolvedValueOnce(unknown).mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ logo: "x" }) });
    await uploadLogoWhenKnown(ADAPTER, body, { f: f as never, sleep: async () => {} });
    expect(f).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[1]![1]).toEqual(f.mock.calls[0]![1]);
  });
  it("tells the caller each time it waits, so the page can say so", async () => {
    const f = vi.fn().mockResolvedValueOnce(unknown).mockResolvedValueOnce(unknown).mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ logo: "x" }) });
    const onWait = vi.fn();
    await uploadLogoWhenKnown(ADAPTER, body, { f: f as never, sleep: async () => {}, onWait });
    expect(onWait).toHaveBeenCalledTimes(2);
  });
  it("stops with the API's line after its tries and never repeats another refusal", async () => {
    await expect(uploadLogoWhenKnown(ADAPTER, body, { f: vi.fn().mockResolvedValue(unknown) as never, sleep: async () => {}, tries: 3 })).rejects.toThrow("No setup of that token is known yet");
    const other = vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "not_the_requester", message: "Only the wallet that began this setup can give it a logo." }) });
    await expect(uploadLogoWhenKnown(ADAPTER, body, { f: other as never, sleep: async () => {} })).rejects.toThrow("Only the wallet");
    expect(other).toHaveBeenCalledTimes(1);
  });
  it("keeps waiting and completes when the setup view closes during the wait", async () => {
    let open = true;
    const f = vi.fn().mockResolvedValueOnce(unknown).mockResolvedValueOnce(unknown).mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    const onWait = vi.fn(() => { open = false; });
    await uploadLogoWhenKnown(ADAPTER, body, { f: f as never, sleep: async () => {}, onWait });
    expect(open).toBe(false);
    expect(f).toHaveBeenCalledTimes(3);
  });
});

describe("the setups a wallet began and did not finish", () => {
  const mine = { romeNetwork: ROME_NET, romeToken: ROME_TOKEN, origin: BORN, name: "Tether USD", symbol: "USDT", decimals: 6, state: "pending", left: ["metadata", "finish"] };
  it("asks by the wallet's address (an EVM address or a Solana public key) and is never kept by the browser", async () => {
    const f = json(200, { setups: [mine] });
    expect((await loadMySetupsPage("0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597", undefined, f)).setups).toEqual([mine]);
    expect(f.mock.calls[0]![0]).toBe("/v1/setup/mine?wallet=0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597");
    expect(f.mock.calls[0]![1]).toEqual({ cache: "no-store" });
  });
  it("is none when the API sends none or something else, and throws when it cannot be asked", async () => {
    expect((await loadMySetupsPage("w", undefined, json(200, { setups: [] }))).setups).toEqual([]);
    expect((await loadMySetupsPage("w", undefined, json(200, { nothing: 1 }))).setups).toEqual([]);
    expect((await loadMySetupsPage("w", undefined, json(200, { setups: [{ symbol: "X" }, mine] }))).setups).toEqual([mine]);
    expect((await loadMySetupsPage("w", undefined, json(200, { setups: [{ ...mine, origin: null }, mine] }))).setups).toEqual([mine]);
    await expect(loadMySetupsPage("w", undefined, json(500, {}))).rejects.toThrow("answered 500");
  });
  it("asks for a page by its position and returns the position of the next, or null at the end and for an answer without one (listPaging off)", async () => {
    const f = json(200, { setups: [mine], next: 20 });
    expect(await loadMySetupsPage("w", 10, f)).toEqual({ setups: [mine], next: 20 });
    expect(f.mock.calls[0]![0]).toBe("/v1/setup/mine?wallet=w&after=10");
    expect((await loadMySetupsPage("w", 0, json(200, { setups: [mine], next: null }))).next).toBeNull();
    expect((await loadMySetupsPage("w", undefined, json(200, { setups: [mine] }))).next).toBeNull();
    expect((await loadMySetupsPage("w", undefined, json(200, { setups: [mine], next: "x" }))).next).toBeNull();
    const first = json(200, { setups: [] });
    await loadMySetupsPage("w", undefined, first);
    expect(first.mock.calls[0]![0]).toBe("/v1/setup/mine?wallet=w");
  });
});
