import { readFileSync } from "node:fs";
import type { FastifyInstance, FastifyReply } from "fastify";
import { CHAINS_TTL_SECONDS } from "./chains.js";
import { ApiError, viaUpstream } from "./errors.js";
import { ROME_TOKENS_TTL_SECONDS } from "./rometokens.js";
import { isSolanaAddress } from "./solana.js";
import { LOGO_BROWSER_TTL_SECONDS } from "./logos.js";
import { REQUESTER_LOGO_BROWSER_TTL_SECONDS, TOKEN_JSON_TTL_SECONDS } from "./requester.js";
import type { ApiServices } from "./services.js";
import { TOKENS_LIST_TTL_SECONDS } from "./tokens.js";

/**
 * The read API. Every handler answers from the cache or Postgres; the quote and the claim steps are the only ones
 * that can reach a bridge service, and only on a miss. The registry is read by the background refresh, not by a request, except
 * on a cold start with no copy (performance rules).
 */
export function registerApiRoutes(app: FastifyInstance, api: ApiServices): void {
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ApiError) {
      if (err.status >= 500) app.log.error({ err, cause: err.cause }, err.code);
      return reply.code(err.status).send({ ...err.extra, error: err.code, message: err.message });
    }
    return reply.send(err);
  });

  // Solana Explorer reads the token JSON and its image from the viewer's browser: those two read routes (GET and HEAD only) are open to any origin, without credentials. No other route is.
  const openRead = (url: string): boolean => url.startsWith("/v1/token-json/") || url.startsWith("/v1/logos/");
  app.addHook("onSend", async (req, reply, payload) => {
    if ((req.method === "GET" || req.method === "HEAD") && openRead(req.url.split("?")[0] ?? "")) reply.header("access-control-allow-origin", "*");
    return payload;
  });
  const preflight = async (_req: unknown, reply: FastifyReply) => reply.code(204).header("access-control-allow-origin", "*").header("access-control-allow-methods", "GET, HEAD").header("access-control-allow-headers", "*").header("access-control-max-age", "86400").send();
  app.options("/v1/token-json/*", preflight);
  app.options("/v1/logos/*", preflight);
  // The list is Rome's registry plus the tokens people added, so a browser keeps it half a minute: an add shows at once.
  app.get("/v1/tokens", async (_req, reply) => reply.header("cache-control", `public, max-age=${TOKENS_LIST_TTL_SECONDS}`).send(await (api.presentation ?? api.logoPresentation ?? api.tokens).list()));
  // A pasted mint's facts, read from Solana and kept a minute (api/addtoken.ts). Facts move with the chain: never kept by a browser or a cache.
  app.get<{ Querystring: { mint?: string } }>("/v1/tokens/mint", async (req, reply) => {
    if (!api.addToken.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
    return reply.header("cache-control", "no-store").send(await api.addToken.facts(req.query.mint ?? ""));
  });
  const record = api.addToken.record;
  if (record) {
    // Records a token someone added, once the chain shows its wrapper. 201 for a new one, 200 when the list already had it.
    app.post("/v1/tokens/added", async (req, reply) => {
      if (!api.addToken.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const { created, token } = await record(req.body);
      return reply.header("cache-control", "no-store").code(created ? 201 : 200).send({ created, token });
    });
  }
  // Where a token pasted from an AggLayer chain was born, asked of that chain's bridge. Moves with the bridge's wrapping: never kept by a browser or a cache.
  app.get<{ Querystring: { network?: string; address?: string } }>("/v1/tokens/origin", async (req, reply) => {
    if (!api.origin.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
    return reply.header("cache-control", "no-store").send(await api.origin.originOf(req.query.network ?? "", req.query.address ?? ""));
  });
  // What a token pasted from an AggLayer chain says of itself (name, symbol, decimals), read through the backend's node for that chain and kept: the page needs no wallet to show it. The facts never change, so a browser keeps them five minutes too.
  app.get<{ Querystring: { network?: string; address?: string } }>("/v1/tokens/info", async (req, reply) => {
    if (!api.tokenInfo.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
    // The answer first, then its cache life: an error (a node that did not answer, no token there) is never kept by a browser or a cache.
    const info = await api.tokenInfo.infoOf(req.query.network ?? "", req.query.address ?? "");
    return reply.header("cache-control", "public, max-age=300").send(info);
  });
  app.get("/v1/chains", async (_req, reply) => reply.header("cache-control", `public, max-age=${CHAINS_TTL_SECONDS}`).send(await api.chains.list()));
  // A logo of the registry's asset catalog, as an image from this origin. The type comes from the bytes, never from the upstream, and an SVG is sent with a policy that lets nothing run or load.
  app.get<{ Params: { ref: string } }>("/v1/logos/:ref", async (req, reply) => {
    if (!api.logos.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
    const logo = await api.logos.get(req.params.ref);
    if (!logo) throw new ApiError(404, "no_logo", "There is no logo for that asset.");
    reply.header("content-type", logo.type).header("cache-control", `public, max-age=${LOGO_BROWSER_TTL_SECONDS}`).header("x-content-type-options", "nosniff");
    if (logo.type === "image/svg+xml") reply.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'");
    return reply.send(logo.body);
  });
  // The logo a mint declares for itself, kept when the mint was added or listed (whatever the token details switch says: a logo is part of a token's identity). Only the four image types are ever stored, so there is no SVG policy to send.
  const mintLogos = api.mintLogos;
  if (mintLogos) {
    app.get<{ Params: { mint: string } }>("/v1/logos/mint/:mint", async (req, reply) => {
      if (!api.logos.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const logo = isSolanaAddress(req.params.mint) ? await viaUpstream(mintLogos.get(req.params.mint)) : null;
      if (!logo) throw new ApiError(404, "no_logo", "There is no logo for that token.");
      return reply.header("content-type", logo.type).header("cache-control", `public, max-age=${LOGO_BROWSER_TTL_SECONDS}`).header("x-content-type-options", "nosniff").send(logo.body);
    });
  }
  // The requester's side of a token: the JSON the factory's uri points at, the logo a requester gave its token, and the signed upload of one.
  // The JSON and the logo GET are served whatever the token details switch says, because the JSON is part of the token's identity.
  // The uri is the owner's uriBase and the adapter's address, so the owner sets uriBase to <the API's public address>/v1/token-json/.
  const requester = api.requester;
  if (requester) {
    app.get<{ Params: { adapter: string } }>("/v1/token-json/:adapter", async (req, reply) => {
      if (!requester.allowJson(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const json = await requester.json(req.params.adapter);
      if (!json) throw new ApiError(404, "no_token", "There is no token at that address.");
      return reply.header("cache-control", `public, max-age=${TOKEN_JSON_TTL_SECONDS}`).send(json);
    });
    app.get<{ Params: { adapter: string } }>("/v1/logos/requester/:adapter", async (req, reply) => {
      if (!api.logos.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const logo = await viaUpstream(requester.logo(req.params.adapter));
      if (!logo) throw new ApiError(404, "no_logo", "There is no logo for that token.");
      return reply.header("content-type", logo.type).header("cache-control", `public, max-age=${REQUESTER_LOGO_BROWSER_TTL_SECONDS}`).header("x-content-type-options", "nosniff").send(logo.body);
    });
    // The signed upload of a logo is a token-details feature: it stays behind that switch (the presentation exists only with it).
    if (api.presentation && requester.canUpload) {
      app.post<{ Params: { adapter: string } }>("/v1/logos/requester/:adapter", async (req, reply) => {
        if (!requester.allowUpload(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
        return reply.header("cache-control", "no-store").code(201).send(await requester.upload(req.params.adapter, req.body));
      });
    }
  }
  // What the requester of a token's setup signs and pays, step by step: with the foreign-in app half on and the factory's open setup on. Moves with the chain: never kept by a browser.
  const setupSteps = api.setupSteps;
  if (setupSteps) app.get<{ Querystring: Record<string, string | undefined> }>("/v1/setup/steps", async (req, reply) => reply.header("cache-control", "no-store").send(await setupSteps.steps(req.ip, req.query)));
  // The tokens a wallet set up, unfinished (for the page to resume) and finished (My tokens), through the configured factory and the registry's earlier ones (it asks with the wallets connected on the bridge page). Moves with the chain: never kept by a browser.
  if (setupSteps) app.get<{ Querystring: Record<string, string | undefined> }>("/v1/setup/mine", async (req, reply) => reply.header("cache-control", "no-store").send(await setupSteps.mine(req.ip, req.query)));
  // The tokens on a Rome chain that are a bridge copy of a foreign token and have no path into Solana yet, with the foreign-in app half on and a factory set (the "token on Rome" tab of Add a token). Read from Postgres through a short cache: a request reads no chain.
  const rome = api.romeTokens;
  if (rome) {
    // `q` is a search: part of a token's symbol or name, or the first digits of its address. Like a cursor, it names a page the cache may not hold, so a client is limited in how many it asks for.
    app.get<{ Querystring: { network?: string; state?: string; limit?: string; cursor?: string; q?: string } }>("/v1/rome/tokens", async (req, reply) => {
      if ((req.query.cursor || (req.query.q ?? "").trim() !== "") && !rome.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const page = await rome.list(req.query);
      return reply.header("cache-control", `public, max-age=${ROME_TOKENS_TTL_SECONDS}`).send(page);
    });
    // Where the token born at an address on an AggLayer network has its copy on each Rome chain: the index for a token it has read, the Rome chain's own bridge for one claimed a moment ago. Kept for the list's own life.
    app.get<{ Querystring: { originNetwork?: string; originToken?: string } }>("/v1/rome/copy", async (req, reply) => {
      if (!rome.allowCopy(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const copies = await rome.copies(req.query);
      return reply.header("cache-control", `public, max-age=${ROME_TOKENS_TTL_SECONDS}`).send(copies);
    });
  }
  app.get<{ Querystring: Record<string, string | undefined> }>("/v1/quote", async (req, reply) => {
    // A client's uncached quotes are counted per window inside the service (api/quote.ts QUOTE_LIMIT): each asks the bridge services, so a loop is held before anything upstream is asked.
    const q = req.query;
    const quote = await api.quotes.quote({
      direction: q["direction"] ?? "", amount: q["amount"] ?? "", token: q["token"] ?? "",
      ...(q["destination"] !== undefined && { destination: q["destination"] }),
      ...(q["source"] !== undefined && { source: q["source"] }),
      ...(q["originNetwork"] !== undefined && { originNetwork: q["originNetwork"] }),
      ...(q["originToken"] !== undefined && { originToken: q["originToken"] }),
      ...(q["account"] !== undefined && { account: q["account"] }),
      ...(q["solanaWallet"] !== undefined && { solanaWallet: q["solanaWallet"] }),
      ...(q["recipient"] !== undefined && { recipient: q["recipient"] }),
    }, req.ip);
    // Quotes are a 30 s snapshot; a browser may reuse one for as long.
    return reply.header("cache-control", "private, max-age=30").send(quote);
  });
  // Balances move with every block: kept 10 s on the server (api/balances.ts), never by a browser or a cache.
  app.get<{ Querystring: { token?: string; evm?: string; solana?: string } }>("/v1/balances", async (req, reply) => {
    // Counted inside the service, on a miss only: an answer from the 10 s cache costs nothing upstream.
    return reply.header("cache-control", "no-store").send(await api.balances.balances(req.query, req.ip));
  });
  const transfers = api.transfers;
  if (transfers) {
    // Records change as the worker moves them: never kept by a browser or a cache.
    const fresh = (reply: FastifyReply) => reply.header("cache-control", "no-store");
    app.post("/v1/transfers", async (req, reply) => {
      if (!transfers.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const { created, transfer, transfers: all } = await transfers.create(req.body);
      return fresh(reply).code(created ? 201 : 200).send({ transfer, ...(all && { transfers: all }) });
    });
    app.get<{ Params: { id: string }; Querystring: { solanaWallet?: string } }>("/v1/transfers/:id", async (req, reply) => {
      if (!transfers.allowRead(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      return fresh(reply).send({ transfer: await transfers.get(req.params.id, req.query.solanaWallet) });
    });
    app.get<{ Params: { id: string }; Querystring: { solanaWallet?: string } }>("/v1/transfers/:id/claim", async (req, reply) => {
      if (!transfers.allowClaim(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      return fresh(reply).send(await transfers.claim(req.params.id, req.query.solanaWallet));
    });
    app.get<{ Querystring: { wallet?: string; limit?: string; status?: string; tx?: string; cursor?: string; from?: string; to?: string; token?: string } }>("/v1/transfers", async (req, reply) => {
      if (!transfers.allowRead(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const { items, next } = await transfers.list(req.query.wallet, req.query.limit, req.query.status, req.query.tx, req.query.cursor, req.query);
      // `items` and `next` are the paged answer; `transfers` (the same rows) stays for a page built before paging.
      return fresh(reply).send({ items, next, transfers: items });
    });
  }
  // The messages API (AGGLAYER_MESSAGES on, with the data layer): its own namespace, so /v1/transfers answers as it always did. With the switch off the routes are not registered, and each answers 404.
  const messages = api.messages;
  if (messages) {
    const fresh = (reply: FastifyReply) => reply.header("cache-control", "no-store");
    const tooMany = () => new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
    // The OpenAPI file of these routes (docs/openapi/messages.yaml; the api image carries it at /docs/openapi), read on the first call. It sits behind the same switch as the routes it describes.
    let openapi: string | undefined;
    app.get("/v1/messages/openapi.yaml", async (req, reply) => {
      if (!messages.allowRead(req.ip)) throw tooMany();
      openapi ??= readFileSync(new URL("../../../docs/openapi/messages.yaml", import.meta.url), "utf8");
      return fresh(reply).type("application/yaml; charset=utf-8").send(openapi);
    });
    app.post("/v1/messages", async (req, reply) => {
      if (!messages.allow(req.ip)) throw tooMany();
      const { created, messages: rows } = await messages.create(req.body);
      return fresh(reply).code(created ? 201 : 200).send({ created, messages: rows });
    });
    app.get<{ Querystring: Record<string, string | undefined> }>("/v1/messages", async (req, reply) => {
      if (!messages.allowRead(req.ip)) throw tooMany();
      return fresh(reply).send(await messages.list(req.query));
    });
    // The Look up card's code answer (messagesScreens): a path of its own, ahead of the id route. With the switch off it is not registered, and the path is read as a message id as before.
    const code = messages.code;
    if (code) {
      app.get<{ Querystring: Record<string, string | undefined> }>("/v1/messages/code", async (req, reply) => {
        if (!messages.allowRead(req.ip)) throw tooMany();
        return fresh(reply).send(await code(req.query));
      });
    }
    app.get<{ Params: { id: string } }>("/v1/messages/:id", async (req, reply) => {
      if (!messages.allowRead(req.ip)) throw tooMany();
      return fresh(reply).send(await messages.get(req.params.id));
    });
    app.get<{ Params: { id: string } }>("/v1/messages/:id/proof", async (req, reply) => {
      if (!messages.allowClaim(req.ip)) throw tooMany();
      return fresh(reply).send(await messages.proof(req.params.id));
    });
    app.get<{ Params: { id: string }; Querystring: { solanaWallet?: string } }>("/v1/messages/:id/claim", async (req, reply) => {
      if (!messages.allowClaim(req.ip)) throw tooMany();
      return fresh(reply).send(await messages.claim(req.params.id, req.query.solanaWallet));
    });
    app.post("/v1/messages/claims", async (req, reply) => {
      if (!messages.allowClaim(req.ip)) throw tooMany();
      return fresh(reply).send(await messages.claims(req.body));
    });
    app.post("/v1/messages/send", async (req, reply) => {
      if (!messages.allow(req.ip)) throw tooMany();
      return fresh(reply).send(await messages.send(req.body));
    });
  }
  // The page reports a Receive that went as two approvals (api/fallbacks.ts): a count per day and kind, nothing about the person. The route's own request log is off
  // (Fastify writes the client's address in every request line), so the address it is limited by is never written anywhere.
  const fallbacks = api.fallbacks;
  if (fallbacks) {
    app.post("/v1/receive/fallback", { logLevel: "warn" }, async (req, reply) => {
      if (!fallbacks.allow(req.ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      await fallbacks.record(req.body);
      return reply.header("cache-control", "no-store").code(204).send();
    });
  }
  // The single-purpose routes: kind=wrapper-create (mint, and account or solanaWallet) and kind=move-to-wallet (solanaWallet, token, amount).
  app.get<{ Querystring: Record<string, string | undefined> }>("/v1/route", async (req, reply) => {
    const route = await api.routes.route(req.query["kind"] ?? "", req.query, req.ip);
    return reply.header("cache-control", "private, max-age=30").send(route);
  });
}
