// What the page reads and sends for the requester's setup:
// the steps with their costs, asked by a Rome chain and a token's address on it (GET /v1/setup/steps), and the logo's signed upload (POST /v1/logos/requester/:adapter). Costs and the factory come from the API, never from the page.
import { rememberToken, type TokenEntry } from "../app/api";
import { config } from "../app/config";
import { ApiFailure, bodyOf, readApiBody, retryAfterOf, RowError } from "../errors/classes";
import { wordsOf } from "../errors/explain";

/** `verify` (factory v8): Solgate's attester gives the factory the token's name, symbol and decimals from its own chain (`verifyOrigin`), which `begin` then needs; always `by: "solgate"`. It is not a row of the card. */
export type SetupStepId = "begin" | "metadata" | "finish" | "verify";
export interface SetupStep {
  id: SetupStepId;
  /** The Rome gas the wallet's Rome account pays for the step, in USDC (a decimal): the proxy's estimate of the call times the gas price now. "0" where the wallet pays none. Absent: the step cannot be priced yet (the API prices it as soon as the call can be estimated). */
  romeGasUsdc?: string | undefined;
  /** A Solana wallet's step: the SOL the call takes, in lamports, from the proxy's estimate of it. Absent: not priced yet. */
  sol?: { lamports: number; paidBy: "wallet" | "rome" } | undefined;
  /** The setup fee, on `begin` only: base units of its coin (18 places for USDC on Rome, 9 for SOL). */
  fee?: { coin: "USDC" | "SOL"; amount: string };
  /** Who sends the step: the paying wallet (the default), or Solgate's worker (the setup fee covers it). Absent: the wallet's own signature, for either wallet kind. */
  by?: "wallet" | "solgate";
}
/** The token's name, symbol and decimals as the Rome chain's own copy says them: what `begin` sends and `finish` checks (the API reads them; the page reads no node). */
export interface SetupMeta {
  name: string; symbol: string; decimals: number;
  /** Factory v6: the SPL decimals the API picked (from the origin's total supply); `begin` sends them. Absent: the earlier factory's `begin`, which has none. */
  splDecimals?: number | undefined;
}
/** What a token's setup is: `eligible` (begin, metadata and finish are to do), `pending` (a begin is in flight: what is left), `set_up`, `owner_only` (Rome's own help is needed) or `not_eligible`. */
export type SetupState = "eligible" | "pending" | "set_up" | "owner_only" | "not_eligible";
/** Why a token is `owner_only` or `not_eligible`, or why a `pending` setup has no steps (`pending_mismatch`); `evm_wallet`: a Solana wallet's answer for a setup that needs the finish, which only an EVM wallet sends (with the setup by Solgate off). */
export type SetupReason = "rome_native" | "other_wrapper" | "eth" | "solana_token" | "not_a_token" | "not_claimed" | "pending_mismatch" | "route" | "not_verified" | "not_attested" | "supply" | "evm_wallet";
/** The steps for a token on a Rome chain, by the Rome chain's network id and the token's address there. `open: false` is every other answer too: the factory's open setup off, or a read the API could not make. */
export type SetupAnswer =
  | { open: false }
  | {
    open: true; wallet: "evm" | "solana"; factory: string; state: SetupState; adapter?: string | undefined; steps: SetupStep[]; costsAre: string;
    /** The Rome chain asked about, and the token asked for. */
    romeNetwork: number; romeToken: string; reason?: SetupReason | undefined;
    /** Book mode, `not_eligible` with the reason `route`: what the book says of the token's origin (an issuer's own route, or a refusal with the refuser's reason), with its link. */
    route?: { reason: string; url: string | null; kind?: "issuer" | "refused" | undefined } | undefined;
    /** Where the token was born (absent for a token made on the Rome chain itself). */
    origin?: { network: number; token: string } | undefined;
    meta?: SetupMeta | undefined;
    /** The largest logo, in bytes, the API takes (its setting): a larger image is refused on the card before anything is signed. Absent: 256 KB. */
    logoMaxBytes?: number | undefined;
    /** Whether the API takes a requester's logo here. False: the page offers no logo field. Absent (an older API): the field is offered. */
    logoUpload?: boolean | undefined;
    /** Factory v6: the adapter's Metaplex metadata account (32 bytes) and bump, which `metadata` takes. Present while the name is a step. Absent: the earlier factory's `metadata`. */
    metadata?: { account: string; bump: number } | undefined;
  };
export const CLOSED: SetupAnswer = { open: false };
const STATES: readonly string[] = ["eligible", "pending", "set_up", "owner_only", "not_eligible"];

/** The steps for the token at `token` on the Rome chain with network id `network`, for the connected wallet's kind (GET /v1/setup/steps). Throws when the API cannot be asked, so the page can say so; `open: false` is the API's own answer. */
export async function loadRomeSetupSteps(q: { network: number; token: string; wallet: "evm" | "solana"; /** The wallet that would sign (an EVM address, or a Solana wallet's public key): the API prices each step from the proxy's estimate of its call from it when it can. */ from?: string | null | undefined; /** Ask by the token's origin (a token with no copy on the Rome chain yet, factory v8): `network` is the Rome chain and `token` is not sent. */ origin?: { network: number; token: string } | undefined }, f: typeof fetch = fetch): Promise<SetupAnswer> {
  const who = q.origin ? { originNetwork: String(q.origin.network), originToken: q.origin.token } : { romeNetwork: String(q.network), romeToken: q.token };
  const res = await f(`${config.apiBase}/v1/setup/steps?${new URLSearchParams({ ...who, wallet: q.wallet, ...(q.from && { from: q.from }) })}`, { cache: "no-store" });
  if (res.status === 429) {
    const secs = retryAfterOf(res);
    // Solgate's own limit, not Solana's: the page waits and asks again, and says so only when it gives up.
    throw Object.assign(new ApiFailure(429, "rate_limited", "The setup steps answered 429."), { tooMany: true, waitMs: secs !== undefined ? secs * 1000 : undefined });
  }
  if (!res.ok) {
    const said = readApiBody(await bodyOf(res));
    throw new ApiFailure(res.status, said.code, said.message || `The setup steps answered ${res.status}.`, said.fields);
  }
  const body = (await res.json()) as Partial<Extract<SetupAnswer, { open: true }>> & { open?: unknown };
  // Asked by the origin, a setup not begun is "new" (the same as "eligible" here), and the answer names the Rome chain asked about.
  const state = q.origin && (body.state as string | undefined) === "new" ? "eligible" : body.state;
  return body.open === true && typeof body.factory === "string" && typeof state === "string" && STATES.includes(state) && Array.isArray(body.steps) ? ({ ...body, state, ...(q.origin && { romeNetwork: body.romeNetwork ?? q.network }) } as SetupAnswer) : CLOSED;
}

/**
 * A token the wallet set up (GET /v1/setup/mine): the token on the Rome chain, where it was born, its adapter, and what is left. `set_up` with nothing left is a finished setup; a `pending` one with nothing left
 * carries the reason `evm_wallet` (only an EVM wallet can carry it on).
 */
export interface MySetup {
  romeNetwork: number; romeToken: string; /** The token the setup made (absent from an older API). */ adapter?: string | undefined; origin: NonNullable<Extract<SetupAnswer, { open: true }>["origin"]>;
  name: string; symbol: string; decimals: number; state: "pending" | "set_up"; left: SetupStepId[]; reason?: SetupReason | undefined;
  /** The Rome chain has no copy of the token yet (the setup was begun from the origin): its steps are asked for by the origin. */
  noCopy?: boolean | undefined;
}

/** One page of a wallet's setups (listPaging on): `next` is the position to ask for the page after it, or null at the end. */
export interface MySetupsPage { setups: MySetup[]; next: number | null }

/** The tokens a connected wallet (an EVM address or a Solana public key) set up, unfinished and finished, newest first; with `after` (listPaging on) the page that starts at that position. Throws when the API cannot be asked; a page that cannot read it shows none. */
export async function loadMySetupsPage(wallet: string, after?: number, f: typeof fetch = fetch): Promise<MySetupsPage> {
  const res = await f(`${config.apiBase}/v1/setup/mine?${new URLSearchParams({ wallet, ...(after !== undefined && after > 0 && { after: String(after) }) })}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`The setups answered ${res.status}.`);
  const body = (await res.json()) as { setups?: unknown; next?: unknown };
  const setups = Array.isArray(body.setups) ? (body.setups as MySetup[]).filter((x) => typeof x.romeToken === "string" && typeof x.romeNetwork === "number" && typeof x.origin === "object" && x.origin !== null && typeof x.symbol === "string") : [];
  return { setups, next: typeof body.next === "number" && Number.isSafeInteger(body.next) && body.next > 0 ? body.next : null };
}

export interface LogoUpload { image: string; nonce: string; expiry: number; signature: string; solanaWallet?: string }

/** Sends the logo with the wallet's signature. Throws an ApiFailure with the API's code when it refuses (only the wallet that began the setup may add one); a read that did not answer is a generic failure. */
export async function uploadLogo(adapter: string, body: LogoUpload, f: typeof fetch = fetch): Promise<void> {
  const res = await f(`${config.apiBase}/v1/logos/requester/${adapter}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch((e: unknown) => {
    throw new RowError("D22", { variant: typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "online" }, wordsOf(e));
  });
  if (res.ok) return;
  const raw = (await res.json().catch(() => null)) as { statusCode?: unknown } | null;
  const said = readApiBody(raw);
  // The API's own refusals carry a code; anything else (a route this deployment does not serve, a proxy's error page) has none.
  const plain = said.code !== null && said.message !== "" && raw?.statusCode === undefined;
  // The framework's own 404 is a route this deployment does not serve: logos are not taken here.
  if (res.status === 404 && !plain) throw new ApiFailure(404, "uploads_off", "the logo route is not served", said.fields);
  throw new ApiFailure(res.status, plain ? said.code : null, plain ? said.message : `logo upload answered ${res.status}`, plain ? said.fields : {}, retryAfterOf(res));
}

/**
 * The token once the setup is done, as Solgate lists it: read fresh (the page's own copy of the list is older), for up to about 200 s, since the API adds a new setup on its refresh every 150 s. It is then
 * added to the page's list, so it can be sent at once. Null when it does not show.
 */
export async function readSetUpToken(origin: { network: number; token: string; adapter?: string | undefined }, o: { f?: typeof fetch; tries?: number; waitMs?: number } = {}): Promise<TokenEntry | null> {
  const f = o.f ?? fetch;
  // The list follows the factory's events through the API's refresh, every 150 s; a balance read for the token's address on Rome makes the API read the new events now (its catch-up), and its answer is not needed.
  if (origin.adapter) await f(`${config.apiBase}/v1/balances?token=${origin.adapter}`, { cache: "no-store" }).catch(() => undefined);
  for (let i = 0; i < (o.tries ?? 40); i++) {
    try {
      const res = await f(`${config.apiBase}/v1/tokens`, { cache: "no-store" });
      const list = res.ok ? (((await res.json()) as { tokens?: TokenEntry[] }).tokens ?? []) : [];
      // The setup is named by its adapter (the token the factory made) when it is known: another Rome chain's setup of the same origin is another token. The entry's `address` is the Rome wrapper, never the adapter.
      const found = list.find((t) => (origin.adapter ? t.adapter?.toLowerCase() === origin.adapter.toLowerCase() : true) && t.originNetwork === origin.network && t.originToken?.toLowerCase() === origin.token.toLowerCase());
      if (found) { rememberToken(found); return found; }
    } catch { /* read again */ }
    if (i + 1 < (o.tries ?? 40)) await new Promise((r) => setTimeout(r, o.waitMs ?? 5000));
  }
  return null;
}

/**
 * The logo's upload, sent again while the API does not know the setup yet: it learns of a setup on its refresh (every 150 s), and that answer leaves the nonce unused and the signature is good for nine minutes,
 * so the same body is sent again and the wallet is asked once. It goes on after the setup view closes, and stops only on its tries or on another refusal.
 */
export async function uploadLogoWhenKnown(adapter: string, body: LogoUpload, o: { f?: typeof fetch; sleep?: (ms: number) => Promise<void>; tries?: number; waitMs?: number; /** Called each time the API does not know the setup yet and the upload waits to be sent again. */ onWait?: () => void } = {}): Promise<void> {
  for (let i = 0; ; i++) {
    try { return await uploadLogo(adapter, body, o.f); } catch (e) {
      if ((e as { code?: string }).code !== "unknown_setup" || i + 1 >= (o.tries ?? 30)) throw e;
      o.onWait?.();
      await (o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(o.waitMs ?? 15_000);
    }
  }
}
