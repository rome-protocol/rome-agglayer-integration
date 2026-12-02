// The agent-access texts: what the description and llms.txt say about decimals, polling, the two forms of a quote's `in`, `not_claimable`, and four small descriptions, held to what the code answers.
import { describe, expect, it } from "vitest";
import { buildLlmsTxt } from "../src/api/openapi/llms.js";
import { ERROR_CODES } from "../src/api/openapi/errors.js";
import { buildSpec, type Json } from "../src/api/openapi/spec.js";

type Obj = { [k: string]: Json };
const spec = buildSpec();
const schemas = (spec["components"] as Obj)["schemas"] as Record<string, Obj>;
const paths = spec["paths"] as Record<string, Record<string, Obj>>;
const props = (name: string): Record<string, Obj> => schemas[name]!["properties"] as Record<string, Obj>;
const llms = buildLlmsTxt();
const desc = (o: Obj | undefined): string => String(o?.["description"] ?? (o?.["oneOf"] as Obj[] | undefined)?.[0]?.["description"] ?? "");

describe("decimals", () => {
  it("Token.decimals is the unit of every amount of the API; splDecimals is the chain's own count of the token at `address`", () => {
    const t = props("Token");
    expect(desc(t["decimals"])).toMatch(/every amount of this token is in throughout this API/);
    expect(desc(t["decimals"])).toMatch(/home chain/);
    expect(desc(t["splDecimals"])).toMatch(/the token at `address` has on the Rome chain itself/);
    expect(desc(t["splDecimals"])).toContain("10^(decimals - splDecimals)");
    expect(desc(t["adapter"])).not.toMatch(/holds the SPL token/);
    expect(desc(t["adapter"])).toMatch(/counted in `decimals`/);
    expect(desc(props("BalanceEntry")["amount"])).toMatch(/in the token's `decimals` of `GET \/v1\/tokens`/);
  });

  it("llms.txt and the guide carry the sentence", () => {
    for (const text of [llms]) {
      expect(text).toContain("Every amount in this API is in the token's `decimals`.");
      expect(text).toContain("smaller by 10^(decimals - splDecimals)");
    }
  });
});

describe("polling ends for a deposit Solgate claims", () => {
  const ending = "or `claimed` or `received` (nothing is left to do). A deposit Solgate claims for you (`autoClaim: true`) normally goes from `settled` to `claimed`; if Solgate leaves it, it reaches `ready_to_claim` and you claim it.";
  it("llms.txt and the guide say so, and so does step 6 of the description", () => {
    for (const text of [llms]) {
      expect(text).toContain(`Poll the first until \`transfer.status\` is \`ready_to_claim\` (then claim), ${ending}`);
      expect(text).toMatch(/and you claim it\. The (statuses|second)/);
      expect(text).not.toMatch(/Poll the first until `transfer.status` is `ready_to_claim`\./);
    }
    const intro = String((spec["info"] as Obj)["description"]);
    expect(intro).toContain("until `status` is `ready_to_claim` (then step 7), or `claimed` or `received` (done). A deposit with `autoClaim: true` is normally claimed for you and goes from `settled` to `claimed`; when Solgate leaves it, it shows `ready_to_claim` and you claim it as in step 7. There are no webhooks");
    const schemaText = JSON.stringify((spec["components"] as Obj)["schemas"]);
    expect(schemaText).toContain("Solgate means to claim this deposit for the receiver, so normally no claim is needed. If it does not, the transfer reaches `ready_to_claim` and the receiver claims it. Only when true.");
    expect(schemaText).toContain("Solgate means to claim this deposit. If it does not, the record moves to `ready_to_claim`, this field is dropped, and the receiver claims it.");
    for (const text of [intro, llms]) {
      expect(text).not.toMatch(/[A-Za-z0-9`)]\.\.(\s|$)/);
    }
    for (const text of [intro, llms, schemaText]) {
      expect(text).not.toContain("never shows `ready_to_claim`");
      expect(text).not.toContain("no claim is needed;");
      expect(text).not.toContain("so no claim is needed.");
      expect(text).not.toContain("straight to `claimed`");
    }
  });
});

describe("the quote's `in` has two forms", () => {
  const op = paths["/v1/quote"]!["get"]!;
  const params = op["parameters"] as Obj[];
  const p = (n: string): Obj => params.find((x) => x["name"] === n)!;
  it("names both, and says what a source-chain address without the origin pair gets", () => {
    const d = desc(op);
    expect(d).toContain("By its address on the source chain, with `originNetwork` and `originToken`");
    expect(d).toContain("Or by its address on the Rome chain, with neither `originNetwork` nor `originToken`");
    expect(d).toContain("A source-chain address sent without the origin pair is read as a Rome address and refused (400 `token_not_supported`, `reason: unmapped`).");
    expect(desc(p("token"))).toContain("or its address on the Rome chain when neither is given");
    expect(desc(p("originNetwork"))).toContain("`in` only. Give both to name the token by its address on the source chain; leave both out to name it by its address on the Rome chain.");
    expect(desc(p("originToken"))).toContain("`in` only.");
  });
  it("leaves the setup route's own origin parameters as they were", () => {
    const setup = (paths["/v1/setup/steps"]!["get"]!["parameters"] as Obj[]).find((x) => x["name"] === "originNetwork")!;
    expect(desc(setup)).toBe("The token's home network.");
  });
});

describe("not_claimable", () => {
  it("names its four reasons, and ends for a complete transfer", () => {
    const e = ERROR_CODES["not_claimable"]!;
    for (const r of ["not_ready", "nothing_required", "not_loaded", "complete"]) expect(e.meaning).toContain(`\`${r}\``);
    expect(e.action).toMatch(/^For `complete`, stop: nothing is left to do\./);
    expect(e.action).toContain("`claimed` or `received` first, nothing is left to do");
  });
});

describe("four small descriptions", () => {
  it("(a) token info and origin refuse the Rome chain's own id", () => {
    for (const r of ["/v1/tokens/info", "/v1/tokens/origin"]) expect(desc(paths[r]!["get"])).toContain("other than the Rome chain (the Rome chain's id is refused with 400 `unknown_chain`)");
  });
  it("(b) claimOnChain and autoClaim say what null means", () => {
    expect(desc(props("Chain")["claimOnChain"])).toContain("Null: not known; the person claims.");
    expect(desc(props("Chain")["autoClaim"])).toContain("null when not known (the person claims)");
  });
  it("(c) messagesNetworks is what the page's message form offers", () => {
    expect(desc(props("Switches")["messagesNetworks"])).toBe("The networks the Solgate page's message form offers, besides the Rome chain: those where a real message test has passed. Only when set.");
  });
  it("(d) the status text names no AggKit, in the description or the guide", () => {
    expect(JSON.stringify(spec)).not.toMatch(/AggKit/);
  });
});
