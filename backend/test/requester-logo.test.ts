// the token JSON the factory's uri points at  and the requester's signed logo.
import { sign } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import { keccak256, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it, vi } from "vitest";
import { LOGO_TYPES, logoMessage, logoTypedData, romeAddressOf, solanaSigner, type LogoClaim } from "../src/api/logosig.js";
import { REGISTRY_AGGLAYER, fakeRegistry } from "./api-helpers.js";
import { FACTORY, PUBLIC_URL, chainWith, type Chain, memoryRequesterLogos, setupRequester, tok, type Tok } from "./requester-helpers.js";
import { SOLANA_ROME_ADDRESS, SOLANA_WALLET } from "./routes-helpers.js";
import { GIF, JPEG, PNG, SVG, WEBP, gifOf, pngOf } from "./token-details-helpers.js";

const NOW = Date.parse("2026-11-03T12:00:00Z");
const evm = privateKeyToAccount(generatePrivateKey());
const sol = Keypair.generate();
const stranger = privateKeyToAccount(generatePrivateKey());
const SOL_ROME = romeAddressOf(sol.publicKey.toBytes());
const T1 = tok(1);
const T2 = tok(2, { state: "pending" });
const T3 = tok(3);
const OLD = tok(4, { state: "none" });
const chain = () => chainWith([T1, T2, T3, OLD], [
  { block: 100, tok: T1, caller: evm.address.toLowerCase() as Hex }, { block: 101, tok: T2, caller: SOL_ROME }, { block: 102, tok: T3, caller: stranger.address.toLowerCase() as Hex }, { block: 103, tok: OLD, caller: evm.address.toLowerCase() as Hex },
]);
const nonce = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;
const claimOf = (adapter: string, bytes: Uint8Array, n = 1, expiry = NOW / 1000 + 300): LogoClaim => ({ chainId: 200010, factory: FACTORY, adapter: adapter as Hex, imageHash: keccak256(bytes), nonce: nonce(n), expiry });
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/** The request body a page sends: the image, the signed claim and who signed it. */
async function evmBody(who: ReturnType<typeof privateKeyToAccount>, claim: LogoClaim, bytes: Uint8Array) {
  return { image: b64(bytes), nonce: claim.nonce, expiry: claim.expiry, signature: await who.signTypedData(logoTypedData(claim)) };
}
const solBody = (kp: Keypair, claim: LogoClaim, bytes: Uint8Array) => ({
  image: b64(bytes), nonce: claim.nonce, expiry: claim.expiry, solanaWallet: kp.publicKey.toBase58(),
  signature: sign(null, Buffer.from(logoMessage(claim)), { key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), kp.secretKey.subarray(0, 32)]), format: "der", type: "pkcs8" }).toString("base64"),
});
const url = (t: Tok) => `/v1/logos/requester/${t.adapter}`;

async function build(o: { env?: Record<string, string>; registry?: ReturnType<typeof fakeRegistry>; chain?: Chain } = {}) {
  const mem = memoryRequesterLogos();
  const api = setupRequester(o.chain ?? chain(), { ...o, requesterLogoStore: mem.store, now: () => NOW });
  await api.warm();
  return { ...api, mem };
}

describe("what a requester signs", () => {
  it("is the typed data (EVM) or the text (Solana) that names the chain, the factory, the adapter, the image's hash, a nonce and an expiry", () => {
    const claim = claimOf(T1.adapter, PNG);
    const typed = logoTypedData(claim);
    expect(typed.domain).toEqual({ name: "Solgate token logo", version: "1", chainId: 200010, verifyingContract: FACTORY });
    expect(LOGO_TYPES.Logo.map((f) => `${f.type} ${f.name}`)).toEqual(["address adapter", "bytes32 imageHash", "bytes32 nonce", "uint256 expiry"]);
    expect(logoMessage(claim)).toBe(["Solgate token logo", "chain: 200010", `factory: ${FACTORY}`, `adapter: ${T1.adapter}`, `image: ${keccak256(PNG)}`, `nonce: ${nonce(1)}`, `expiry: ${claim.expiry}`].join("\n"));
  });
  it("gives a Solana wallet's Rome address as keccak256 of its key, the last 20 bytes, and accepts only its own good signature", () => {
    expect(romeAddressOf(new Keypair().publicKey.toBytes())).toMatch(/^0x[0-9a-f]{40}$/);
    // The same derivation the transfer record uses for a Solana wallet.
    const claim = claimOf(T1.adapter, PNG);
    const body = solBody(sol, claim, PNG);
    expect(solanaSigner(claim, sol.publicKey.toBase58(), body.signature)).toBe(SOL_ROME);
    expect(solanaSigner({ ...claim, nonce: nonce(2) }, sol.publicKey.toBase58(), body.signature)).toBeNull();
    expect(solanaSigner(claim, SOLANA_WALLET, body.signature)).toBeNull();
    expect(solanaSigner(claim, "not a key", body.signature)).toBeNull();
    expect(solanaSigner(claim, sol.publicKey.toBase58(), "AAAA")).toBeNull();
    expect(romeAddressOf(new PublicKey(SOLANA_WALLET).toBytes())).toBe(SOLANA_ROME_ADDRESS);
  });
});

describe("the requester's logo upload", () => {
  it("takes a valid upload from an EVM wallet that called begin, stores it, and serves it at the adapter's path", async () => {
    const api = await build();
    const res = await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, PNG), PNG));
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ logo: url(T1) });
    expect(api.mem.logos.get(T1.adapter)).toMatchObject({ type: "image/png", signer: evm.address.toLowerCase(), origin: { network: 0, token: T1.origin } });
    const img = await api.raw(url(T1));
    expect(img.statusCode).toBe(200);
    expect(img.headers["content-type"]).toBe("image/png");
    expect(img.headers["x-content-type-options"]).toBe("nosniff");
    expect(Buffer.from(img.rawPayload)).toEqual(Buffer.from(PNG));
  });

  it("takes a valid upload from a Solana wallet whose Rome address is the Begun caller, for a setup still pending", async () => {
    const api = await build();
    const res = await api.post(url(T2), solBody(sol, claimOf(T2.adapter, JPEG), JPEG));
    expect(res.status).toBe(201);
    expect(api.mem.logos.get(T2.adapter)).toMatchObject({ type: "image/jpeg", signer: SOL_ROME });
  });

  it("takes PNG, JPEG, WebP and GIF", async () => {
    for (const [i, img] of [PNG, JPEG, WEBP, GIF].entries()) {
      const api = await build();
      expect((await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, img, i + 1), img))).status).toBe(201);
    }
  });

  it("refuses a replayed signature: the nonce was used up", async () => {
    const api = await build();
    const body = await evmBody(evm, claimOf(T1.adapter, PNG), PNG);
    expect((await api.post(url(T1), body)).status).toBe(201);
    const again = await api.post(url(T1), body);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("nonce_used");
    // Another token's adapter gets nothing from the replay either.
    expect((await api.post(url(T3), body)).status).toBe(403);
  });

  it("refuses a signature for another image, for another token, and for another chain or factory", async () => {
    const api = await build();
    const signed = await evmBody(evm, claimOf(T1.adapter, PNG), PNG);
    // Another image under the same signature: the signature names the first image's hash, so the signer is not the one it claims to be.
    expect((await api.post(url(T1), { ...signed, image: b64(JPEG) })).status).toBe(403);
    // The signature for the first adapter, posted for the second adapter (the same wallet began neither of the third's, and the second's caller is another wallet).
    expect((await api.post(url(T2), signed)).status).toBe(403);
    const solSigned = solBody(sol, claimOf(T2.adapter, PNG), PNG);
    expect((await api.post(url(T2), { ...solSigned, image: b64(JPEG) })).body.error).toBe("bad_signature");
    expect((await api.post(url(T1), solSigned)).status).toBe(401);
    for (const claim of [{ ...claimOf(T1.adapter, PNG), chainId: 1 }, { ...claimOf(T1.adapter, PNG), factory: "0x00000000000000000000000000000000000000f6" as Hex }]) {
      expect((await api.post(url(T1), { ...signed, ...(await evmBody(evm, claim, PNG)) })).status).toBe(403);
    }
    expect(api.mem.logos.size).toBe(0);
    expect(api.mem.nonces.size).toBe(0);
  });

  it("refuses an expired signature, and one that expires further ahead than ten minutes", async () => {
    const api = await build();
    const late = await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, PNG, 1, NOW / 1000 - 1), PNG));
    expect([late.status, late.body.error]).toEqual([400, "expired"]);
    const far = await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, PNG, 2, NOW / 1000 + 601), PNG));
    expect([far.status, far.body.error]).toEqual([400, "bad_expiry"]);
    expect((await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, PNG, 3, NOW / 1000 + 600), PNG))).status).toBe(201);
  });

  it("refuses a wallet that is not the Begun caller, a valid signature or not", async () => {
    const api = await build();
    const res = await api.post(url(T1), await evmBody(stranger, claimOf(T1.adapter, PNG), PNG));
    expect([res.status, res.body.error]).toEqual([403, "not_the_requester"]);
    const other = Keypair.generate();
    expect((await api.post(url(T2), solBody(other, claimOf(T2.adapter, PNG), PNG))).status).toBe(403);
    expect(api.mem.logos.size).toBe(0);
  });

  it("refuses an SVG, an image over 256 KB and a file that is no image, by the bytes and never by what the request says, and uses no nonce for them", async () => {
    const api = await build();
    for (const bytes of [SVG, new Uint8Array(256 * 1024 + 1).fill(1), new TextEncoder().encode("hello")]) {
      const res = await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, bytes), bytes));
      expect(res.status).toBe(400);
    }
    const png = new Uint8Array(256 * 1024); png.set(PNG);
    expect((await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, png), png))).status).toBe(201);
    const svg = await build();
    expect((await svg.post(url(T1), await evmBody(evm, claimOf(T1.adapter, SVG), SVG))).body.error).toBe("bad_image");
    expect(svg.mem.nonces.size).toBe(0);
  });

  it("refuses an image over 2048 px on a side or a GIF of more than 300 frames with a plain 400 and no nonce used; one at the caps goes through", async () => {
    const api = await build();
    for (const bytes of [pngOf(2049, 16), pngOf(16, 60_000), gifOf(16, 4000, 2), gifOf(8, 8, 301)]) {
      const res = await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, bytes), bytes));
      expect([res.status, res.body.error]).toEqual([400, "bad_image"]);
      expect(res.body.message).toMatch(/^The image (is larger than 2048 px on a side|has more than 300 frames)\.$/);
    }
    expect(api.mem.nonces.size).toBe(0);
    const edge = pngOf(2048, 2048);
    expect((await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, edge), edge))).status).toBe(201);
    const frames = await build();
    const loop = gifOf(8, 8, 300);
    expect((await frames.post(url(T1), await evmBody(evm, claimOf(T1.adapter, loop), loop))).status).toBe(201);
  });

  it("takes the limit from the setting AGGLAYER_LOGO_MAX_BYTES (default 256 KiB): a larger image is 400 logo_too_large with the limit in its words, before any signature is checked, and an image at the limit goes through", async () => {
    const api = await build({ env: { AGGLAYER_LOGO_MAX_BYTES: String(64 * 1024) } });
    const over = new Uint8Array(64 * 1024 + 1); over.set(PNG);
    const res = await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, over), over));
    expect([res.status, res.body.error, res.body.message]).toEqual([400, "logo_too_large", "The image is larger than 64 KB."]);
    expect(api.mem.nonces.size).toBe(0);
    const edge = new Uint8Array(64 * 1024); edge.set(PNG);
    expect((await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, edge), edge))).status).toBe(201);
    const standard = await build();
    const mid = new Uint8Array(100 * 1024); mid.set(PNG);
    expect((await standard.post(url(T1), await evmBody(evm, claimOf(T1.adapter, mid), mid))).status).toBe(201);
  });

  it("keeps one image per token: a second upload for the same adapter is refused and the first stays; its nonce is not used up", async () => {
    const api = await build();
    expect((await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, PNG, 1), PNG))).status).toBe(201);
    const second = await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, GIF, 2), GIF));
    expect([second.status, second.body.error]).toEqual([409, "logo_exists"]);
    expect(api.mem.logos.get(T1.adapter)?.type).toBe("image/png");
    expect(api.mem.nonces.size).toBe(1);
  });

  it("takes a logo only for the adapter the token is mapped to or pending, not for an old setup that was cancelled", async () => {
    const api = await build();
    const res = await api.post(`/v1/logos/requester/${OLD.adapter}`, await evmBody(evm, claimOf(OLD.adapter, PNG), PNG));
    expect([res.status, res.body.error]).toEqual([409, "not_current"]);
    const unknown = "0x00000000000000000000000000000000000000dd";
    expect((await api.post(`/v1/logos/requester/${unknown}`, await evmBody(evm, claimOf(unknown, PNG), PNG))).status).toBe(404);
    expect((await api.post("/v1/logos/requester/nope", await evmBody(evm, claimOf(T1.adapter, PNG), PNG))).status).toBe(400);
  });

  it("refuses a malformed request", async () => {
    const api = await build();
    const good = await evmBody(evm, claimOf(T1.adapter, PNG), PNG);
    for (const bad of [{ ...good, image: "" }, { ...good, nonce: "0x12" }, { ...good, expiry: "soon" }, { ...good, signature: "0x12" }, { ...good, solanaWallet: 7 }, {}]) {
      expect((await api.post(url(T1), bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
  });

  it("refuses more than ten uploads a minute from one client", async () => {
    const api = await build();
    const body = await evmBody(stranger, claimOf(T1.adapter, PNG), PNG);
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await api.post(url(T1), body)).status);
    expect(codes.slice(10)).toEqual([429, 429]);
  });

  it("counts the upload limit by the client's /64 for an IPv6 address, like the other limits", async () => {
    const api = await build();
    const body = await evmBody(stranger, claimOf(T1.adapter, PNG), PNG);
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await api.app.inject({ method: "POST", url: url(T1), payload: body, remoteAddress: `2001:db8:1:2::${i + 1}` })).statusCode);
    expect(codes.slice(10)).toEqual([429, 429]);
  });

  it("reads no chain events on any request but a signed upload: the token JSON and the logo read answer from the saved copy (404 for an adapter newer than the last refresh)", async () => {
    const c = chain();
    const api = await build({ chain: c });
    const late = tok(8, { state: "pending" });
    c.tokens.push(late);
    c.begun.push({ block: 25_020, tok: late, caller: evm.address.toLowerCase() as Hex });
    c.head = 25_050;
    const calls = [c.logCalls, c.blockCalls];
    expect((await api.get(`/v1/token-json/${late.adapter}`)).status).toBe(404);
    expect((await api.raw(url(late))).statusCode).toBe(404);
    expect([c.logCalls, c.blockCalls]).toEqual(calls);
  });

  it("takes an upload for a setup begun since the last refresh at once: a good signature makes the API read the new Begun events, so the requester does not wait for the timer", async () => {
    const c = chain();
    const api = await build({ chain: c });
    const late = tok(8, { state: "pending" });
    c.tokens.push(late);
    c.begun.push({ block: 25_020, tok: late, caller: evm.address.toLowerCase() as Hex });
    c.head = 25_050;
    const before = c.logCalls;
    expect((await api.post(url(late), await evmBody(evm, claimOf(late.adapter, PNG), PNG))).status).toBe(201);
    expect(c.logCalls).toBeGreaterThan(before);
  });

  it("answers 404 unknown_setup when the fresh read still does not know the setup, or fails", async () => {
    const c = chain();
    const api = await build({ chain: c });
    const late = tok(8, { state: "pending" });
    c.tokens.push(late);
    const res = await api.post(url(late), await evmBody(evm, claimOf(late.adapter, PNG, 2), PNG));
    expect([res.status, res.body.error]).toEqual([404, "unknown_setup"]);
    c.failEvent = "Begun";
    c.begun.push({ block: 25_020, tok: late, caller: evm.address.toLowerCase() as Hex });
    const failed = await api.post(url(late), await evmBody(evm, claimOf(late.adapter, PNG, 3), PNG));
    expect([failed.status, failed.body.error]).toEqual([404, "unknown_setup"]);
  });

  it("serves the token JSON with token details off (it is part of the token's identity), and only the upload stays behind the switch", async () => {
    const mem = memoryRequesterLogos();
    const api = setupRequester(chain(), { env: { AGGLAYER_TOKEN_DETAILS: "false" }, requesterLogoStore: mem.store, now: () => NOW });
    await api.warm();
    expect((await api.get("/v1/switches")).body.tokenDetails).toBe(false);
    const res = await api.get(`/v1/token-json/${T1.adapter}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ name: "Token 1 (Rome)", symbol: "TK1", description: "Token 1 on Solana, bridged by Solgate from Ethereum Sepolia.", external_url: PUBLIC_URL });
    expect((await api.get(`/v1/token-json/${T2.adapter}`)).body).toMatchObject({ name: "Token 2 (Rome)", symbol: "TK2" });
    expect((await api.raw(`/v1/token-json/${tok(9).adapter}`)).statusCode).toBe(404);
    // The upload is a token-details feature: no route, nothing stored.
    expect((await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, PNG), PNG))).status).toBe(404);
    expect((await api.raw(url(T1))).statusCode).toBe(404);
    expect(mem.logos.size).toBe(0);
    // The requester's presentation adds no details to the page: no verified, provenance or evm fields (no mint logo store is wired here, so no mint logo route).
    const list = (await api.get("/v1/tokens")).body.tokens as Record<string, unknown>[];
    for (const t of list) for (const key of ["verified", "provenance", "evm"]) expect(t, key).not.toHaveProperty(key);
    expect((await api.raw(`/v1/logos/mint/${"So11111111111111111111111111111111111111112"}`)).statusCode).toBe(404);
  });

  it("names a curated token's registry logo in the JSON with token details off, and serves that logo", async () => {
    const curated = fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, verifiedTokens: [{ originNetwork: 0, originToken: T1.origin, assetRef: "tk1" }] }, assets: { tk1: { logoURI: "assets/tk1.png" } }, files: { "assets/tk1.png": PNG } });
    const api = await build({ env: { AGGLAYER_TOKEN_DETAILS: "false" }, registry: curated });
    expect((await api.get(`/v1/token-json/${T1.adapter}`)).body.image).toBe(`${PUBLIC_URL}/v1/logos/tk1`);
    expect((await api.raw("/v1/logos/tk1")).statusCode).toBe(200);
  });

  it("is unchanged with token details on: the JSON, the logo and the upload are all served", async () => {
    const api = await build({ env: { AGGLAYER_TOKEN_DETAILS: "true" } });
    expect((await api.get(`/v1/token-json/${T1.adapter}`)).status).toBe(200);
    expect((await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, PNG), PNG))).status).toBe(201);
    expect((await api.raw(url(T1))).statusCode).toBe(200);
  });
});

describe("a removed logo", () => {
  const removed = (entries: unknown) => fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, removedLogos: entries } });
  it("is never served, in the token JSON or at its own path, and the token takes no new one", async () => {
    for (const entry of [{ adapter: T1.adapter }, { originNetwork: 0, originToken: T1.origin }]) {
      const api = await build({ registry: removed([entry]) });
      api.mem.seed(T1, PNG);
      const json = await api.get(`/v1/token-json/${T1.adapter}`);
      expect(json.status).toBe(200);
      expect(json.body.image).toBeUndefined();
      expect((await api.raw(url(T1))).statusCode).toBe(404);
      const res = await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, PNG), PNG));
      expect([res.status, res.body.error]).toEqual([403, "logo_removed"]);
    }
  });
  it("holds when the Begun copy does not name the adapter (an owner setup emits none, or the copy is lost): the removal and the curation go by the origin stored with the logo", async () => {
    const only = () => chainWith([T1], []);
    const gone = await build({ chain: only(), registry: removed([{ originNetwork: 0, originToken: T1.origin }]) });
    gone.mem.seed(T1, PNG);
    expect((await gone.raw(url(T1))).statusCode).toBe(404);
    expect((await gone.get(`/v1/token-json/${T1.adapter}`)).body.image).toBeUndefined();
    const curated = fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, verifiedTokens: [{ originNetwork: 0, originToken: T1.origin, assetRef: "tk1" }] }, assets: { tk1: { logoURI: "assets/tk1.png" } }, files: { "assets/tk1.png": PNG } });
    const api = await build({ chain: only(), registry: curated });
    api.mem.seed(T1, JPEG);
    expect((await api.get(`/v1/token-json/${T1.adapter}`)).body.image).toBe(`${PUBLIC_URL}/v1/logos/tk1`);
    // A token with no stored logo and no Begun event still finds its curation by the token list's own origin for the adapter.
    const bare = await build({ chain: only(), registry: curated });
    expect((await bare.get(`/v1/token-json/${T1.adapter}`)).body.image).toBe(`${PUBLIC_URL}/v1/logos/tk1`);
  });
  it("leaves the other tokens' logos, and with no such field, with it malformed, removes nothing", async () => {
    for (const field of [undefined, "nope", [{ adapter: 7 }, null]]) {
      const api = await build({ registry: removed(field) });
      api.mem.seed(T1, PNG);
      expect((await api.raw(url(T1))).statusCode).toBe(200);
    }
    const api = await build({ registry: removed([{ adapter: T3.adapter }]) });
    api.mem.seed(T1, PNG);
    expect((await api.raw(url(T1))).statusCode).toBe(200);
  });
  it("is not guessed when the record cannot be read and has no copy: nothing is served", async () => {
    const registry = fakeRegistry();
    registry.state.failAgglayer = true;
    const mem = memoryRequesterLogos();
    const api = setupRequester(chain(), { registry, requesterLogoStore: mem.store, now: () => NOW });
    await api.api.routes.refresh().catch(() => undefined);
    mem.seed(T1, PNG);
    expect((await api.raw(url(T1))).statusCode).toBe(404);
  });
});

describe("the token JSON", () => {
  const json = (a: Tok) => `/v1/token-json/${a.adapter}`;
  const curated = (over: Record<string, unknown> = {}) => fakeRegistry({
    agglayer: { ...REGISTRY_AGGLAYER, verifiedTokens: [{ originNetwork: 0, originToken: T1.origin, assetRef: "tk1", ...over }] }, assets: { tk1: { logoURI: "assets/tk1.png" } }, files: { "assets/tk1.png": PNG },
  });

  it("is the Metaplex JSON at the path the factory's uri points to: the name and symbol as on chain, with no image for a token with no logo", async () => {
    const api = await build();
    const res = await api.get(json(T1));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ name: "Token 1 (Rome)", symbol: "TK1", description: "Token 1 on Solana, bridged by Solgate from Ethereum Sepolia.", external_url: PUBLIC_URL });
    // The uri is uriBase + "0x" + the adapter's 40 hex digits: so the JSON answers at <base><adapter>, for a pending setup too.
    expect((await api.get(json(T2))).body).toMatchObject({ name: "Token 2 (Rome)", symbol: "TK2" });
    const raw = await api.raw(json(T1));
    expect(raw.headers["content-type"]).toMatch(/^application\/json/);
    expect(raw.headers["cache-control"]).toBe("public, max-age=300");
  });

  it("cuts the name to 25 bytes and the symbol to 10 bytes on a character boundary, as the factory does", async () => {
    const long = tok(5, { name: "A".repeat(24) + "é" + "tail", symbol: "ABCDEFGHIéX" });
    const mem = memoryRequesterLogos();
    const api = setupRequester(chainWith([long], []), { requesterLogoStore: mem.store, now: () => NOW });
    await api.warm();
    expect((await api.get(json(long))).body).toMatchObject({ name: `${"A".repeat(24)} (Rome)`, symbol: "ABCDEFGHI" });
  });

  it("carries the requester's logo, as an address on this API, once one is stored", async () => {
    const api = await build();
    await api.post(url(T1), await evmBody(evm, claimOf(T1.adapter, PNG), PNG));
    expect((await api.get(json(T1))).body).toMatchObject({ name: "Token 1 (Rome)", symbol: "TK1", image: `${PUBLIC_URL}${url(T1)}`, properties: { files: [{ uri: `${PUBLIC_URL}${url(T1)}`, type: "image/png" }] } });
  });

  it("reads only the image type of a stored logo for the token JSON, never the image", async () => {
    const mem = memoryRequesterLogos();
    mem.seed(T1, PNG);
    const get = vi.spyOn(mem.store, "get");
    const api = setupRequester(chain(), { requesterLogoStore: mem.store, now: () => NOW });
    await api.warm();
    expect((await api.get(json(T1))).body.properties).toEqual({ files: [{ uri: `${PUBLIC_URL}${url(T1)}`, type: "image/png" }] });
    expect(get).not.toHaveBeenCalled();
  });

  it("carries the registry logo for a curated token with an asset entry, over a requester's", async () => {
    const api = await build({ registry: curated() });
    api.mem.seed(T1, JPEG);
    const body = (await api.get(json(T1))).body;
    expect(body.image).toBe(`${PUBLIC_URL}/v1/logos/tk1`);
    expect(body.properties).toEqual({ files: [{ uri: `${PUBLIC_URL}/v1/logos/tk1`, type: "image/png" }] });
    expect((await api.raw("/v1/logos/tk1")).statusCode).toBe(200);
  });

  it("falls back to the requester's logo for a curated token whose asset has no logo yet, and to none without one", async () => {
    const noLogo = fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, verifiedTokens: [{ originNetwork: 0, originToken: T1.origin, assetRef: "tk1" }] }, assets: { tk1: {} } });
    const api = await build({ registry: noLogo });
    expect((await api.get(json(T1))).body.image).toBeUndefined();
    api.mem.seed(T1, PNG);
    expect((await api.get(json(T1))).body.image).toBe(`${PUBLIC_URL}${url(T1)}`);
  });

  it("is served for an adapter the factory marked (an owner's setup has no Begun event), a pending one and a cancelled one that the Begun copy names; 404 for one that is neither", async () => {
    const owned = tok(6);
    const stray = tok(7, { state: "pending" });
    const api = await build({ chain: chainWith([T1, T2, OLD, owned, stray], [{ block: 100, tok: T1, caller: evm.address.toLowerCase() as Hex }, { block: 101, tok: T2, caller: SOL_ROME }, { block: 103, tok: OLD, caller: evm.address.toLowerCase() as Hex }]) });
    for (const t of [owned, T2, OLD]) expect((await api.raw(json(t))).statusCode, t.symbol).toBe(200);
    expect((await api.raw(json(stray))).statusCode).toBe(404);
  });

  it("fails soft when the logo store, or the token list for the origin, does not answer: the name and symbol, no image", async () => {
    const mem = memoryRequesterLogos();
    const api = setupRequester(chain(), { requesterLogoStore: { ...mem.store, originOf: async () => { throw new Error("database down"); } }, now: () => NOW });
    await api.warm();
    const res = await api.get(json(T1));
    expect([res.status, res.body.name, res.body.image, res.body.properties]).toEqual([200, "Token 1 (Rome)", undefined, undefined]);
    // No stored logo and no Begun entry for the token, and the registry cannot be read: the origin only chooses a curated image, so the JSON still answers.
    const registry = fakeRegistry();
    const owned = tok(6);
    const cold = setupRequester(chainWith([owned], []), { registry, requesterLogoStore: memoryRequesterLogos().store, now: () => NOW });
    await cold.api.routes.refresh();
    registry.state.fail = true;
    const answer = await cold.get(json(owned));
    expect([answer.status, answer.body.name, answer.body.image]).toEqual([200, "Token 6 (Rome)", undefined]);
  });

  it("is served for an old adapter too (a cancelled setup's address is final), and answers 404 for an address that is no adapter of the configured factory, or is not an address", async () => {
    const api = await build();
    expect((await api.raw(json(OLD))).statusCode).toBe(200);
    for (const path of ["/v1/token-json/0x00000000000000000000000000000000000000dd", "/v1/token-json/nope"]) expect((await api.raw(path)).statusCode, path).toBe(404);
  });

  it("names no image when the API's public address is not set, and answers 503 when the factory does not answer", async () => {
    const mem = memoryRequesterLogos();
    const c = chain();
    const api = setupRequester(c, { env: { AGGLAYER_PUBLIC_API_URL: "" }, requesterLogoStore: mem.store, now: () => NOW });
    await api.warm();
    mem.seed(T1, PNG);
    const body = (await api.get(json(T1))).body;
    expect([body.name, body.image, body.external_url, body.properties]).toEqual(["Token 1 (Rome)", undefined, undefined, undefined]);
    c.factoryDown = true;
    expect((await api.get(json(T3))).status).toBe(503);
  });
});

describe("limits and caches", () => {
  const json = (a: Tok) => `/v1/token-json/${a.adapter}`;
  const from = (api: Awaited<ReturnType<typeof build>>, path: string, remoteAddress: string) => api.app.inject({ method: "GET", url: path, remoteAddress });

  it("counts the token JSON apart from the logos: a client that used up the logo limit still gets the JSON, and the JSON does not use up the logo limit", async () => {
    const api = await build();
    const small = setupRequester(chain(), { requesterLogoStore: memoryRequesterLogos().store, now: () => NOW, logoLimit: { max: 2, windowMs: 60_000 } });
    await small.warm();
    expect([(await small.raw("/v1/logos/nothing-1")).statusCode, (await small.raw("/v1/logos/nothing-2")).statusCode, (await small.raw("/v1/logos/nothing-3")).statusCode]).toEqual([404, 404, 429]);
    expect((await small.raw(json(T1))).statusCode).toBe(200);
    expect((await small.raw(json(T1))).statusCode).toBe(200);
    expect((await small.raw("/v1/logos/nothing-4")).statusCode).toBe(429);
    // The other way round: 300 JSON answers (the old shared limit) leave the whole logo limit to the logos.
    for (let i = 0; i < 301; i++) expect((await api.raw(json(T1))).statusCode).toBe(200);
    api.mem.seed(T1, PNG);
    expect((await api.raw(url(T1))).statusCode).toBe(200);
  });

  it("gives the token JSON 1,200 a minute per client, then 429 rate_limited", async () => {
    const api = await build();
    let last = 0;
    for (let i = 0; i < 1200; i++) last = (await api.raw(json(T1))).statusCode;
    expect(last).toBe(200);
    const over = await api.raw(json(T1));
    expect(over.statusCode).toBe(429);
    expect(over.json().error).toBe("rate_limited");
  });

  it("counts the token JSON limit by the client's /64 for an IPv6 address, like the other limits", async () => {
    const api = await build();
    for (let i = 0; i < 1200; i++) expect((await from(api, json(T1), `2001:db8:1:2::${(i + 1).toString(16)}`)).statusCode).toBe(200);
    expect((await from(api, json(T1), "2001:db8:1:2:aaaa::9")).statusCode).toBe(429);
    expect((await from(api, json(T1), "2001:db8:1:3::1")).statusCode).toBe(200);
  });

  it("keeps the requester logo's own upload limit at ten a minute, and the requester image on the logo limit", async () => {
    const small = setupRequester(chain(), { requesterLogoStore: memoryRequesterLogos().store, now: () => NOW, logoLimit: { max: 2, windowMs: 60_000 } });
    await small.warm();
    expect([(await small.raw(url(T1))).statusCode, (await small.raw(url(T1))).statusCode, (await small.raw(url(T1))).statusCode]).toEqual([404, 404, 429]);
    // With the logo limit used up, the upload still counts on its own ten a minute.
    const body = await evmBody(stranger, claimOf(T1.adapter, PNG), PNG);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await small.post(url(T1), body)).status);
    expect(codes).toEqual([...Array<number>(10).fill(403), 429]);
  });

  it("keeps a requester's logo 5 minutes in a browser, and a registry logo and the logo of a curated token still one hour", async () => {
    const curated = fakeRegistry({
      agglayer: { ...REGISTRY_AGGLAYER, verifiedTokens: [{ originNetwork: 0, originToken: T1.origin, assetRef: "tk1" }] }, assets: { tk1: { logoURI: "assets/tk1.png" } }, files: { "assets/tk1.png": PNG },
    });
    const api = await build({ registry: curated });
    api.mem.seed(T3, JPEG);
    const mine = await api.raw(url(T3));
    expect(mine.statusCode).toBe(200);
    expect(mine.headers["cache-control"]).toBe("public, max-age=300");
    expect(mine.headers["x-content-type-options"]).toBe("nosniff");
    const registry = await api.raw("/v1/logos/tk1");
    expect(registry.statusCode).toBe(200);
    expect(registry.headers["cache-control"]).toBe("public, max-age=3600");
  });
});

describe("cross-origin reads (Solana Explorer reads the JSON and image in the browser)", () => {
  it("opens GET of the token JSON and the logos to any origin, answers their preflight, and leaves every other route closed", async () => {
    const api = await build({ registry: fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, verifiedTokens: [{ originNetwork: 0, originToken: T1.origin, assetRef: "tk1" }] }, assets: { tk1: { logoURI: "assets/tk1.png" } }, files: { "assets/tk1.png": PNG } }) });
    const origin = (path: string, method: "GET" | "HEAD" = "GET") => api.app.inject({ method, url: path, headers: { origin: "https://explorer.example" } });
    for (const path of [`/v1/token-json/${T1.adapter}`, "/v1/logos/tk1", `/v1/logos/requester/${T1.adapter}`]) {
      expect((await origin(path)).headers["access-control-allow-origin"], path).toBe("*");
    }
    // An error answer carries it too, so the browser reads the 404 instead of a CORS failure.
    expect((await origin("/v1/logos/nope")).headers["access-control-allow-origin"]).toBe("*");
    expect((await origin(`/v1/token-json/${T1.adapter}`, "HEAD")).headers["access-control-allow-origin"]).toBe("*");
    for (const path of ["/v1/token-json/x", "/v1/logos/tk1", `/v1/logos/requester/${T1.adapter}`]) {
      const pre = await api.app.inject({ method: "OPTIONS", url: path, headers: { origin: "https://explorer.example", "access-control-request-method": "GET" } });
      expect([pre.statusCode, pre.headers["access-control-allow-origin"], pre.headers["access-control-allow-methods"], pre.headers["access-control-allow-credentials"]], path).toEqual([204, "*", "GET, HEAD", undefined]);
    }
    for (const path of ["/v1/tokens", "/v1/chains", "/v1/balances"]) {
      expect((await origin(path)).headers["access-control-allow-origin"], path).toBeUndefined();
    }
    // The signed upload is not an open read.
    const up = await api.app.inject({ method: "POST", url: url(T1), payload: {}, headers: { origin: "https://explorer.example" } });
    expect(up.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
