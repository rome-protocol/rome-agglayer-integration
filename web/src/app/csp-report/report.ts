// What the report endpoint (route.ts) keeps of a browser's Content-Security-Policy violation report: the directive, the kind of thing blocked and its origin, and the page's path. Never a query string, a fragment, a
// sample of the blocked script, or anything that could carry a person's data: the line goes to the server's log, and a wallet address can sit in a page's address.

const MAX_FIELD = 200;
const short = (v: unknown): string => (typeof v === "string" ? v.slice(0, MAX_FIELD) : "");

/** A URL reduced to its origin (the path and query of a blocked resource are not kept), or its scheme alone (inline, eval, data, blob, chrome-extension). */
export function originOnly(raw: unknown): string {
  const s = short(raw);
  if (!s) return "";
  try {
    const u = new URL(s);
    return u.origin === "null" ? u.protocol : u.origin;
  } catch {
    return /^[a-z-]+$/i.test(s) ? s : "";
  }
}

/** A page address reduced to its path. */
export function pathOnly(raw: unknown): string {
  const s = short(raw);
  if (!s) return "";
  try { return new URL(s).pathname; } catch { return ""; }
}

export interface Violation {
  directive: string;
  blocked: string;
  page: string;
  disposition: string;
}

/** The violations in a report body, in either format: the older `{"csp-report": {...}}` (report-uri) or the Reporting API's `[{type: "csp-violation", body: {...}}]` (report-to). Anything else gives none. */
export function violationsOf(body: unknown): Violation[] {
  const items: unknown[] = Array.isArray(body) ? body : [body];
  const out: Violation[] = [];
  for (const item of items.slice(0, 10)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    let b: Record<string, unknown> | null = null;
    if (o["csp-report"] && typeof o["csp-report"] === "object") b = o["csp-report"] as Record<string, unknown>;
    else if (o["type"] === "csp-violation" && o["body"] && typeof o["body"] === "object") b = o["body"] as Record<string, unknown>;
    if (!b) continue;
    out.push({
      directive: short(b["effectiveDirective"] ?? b["effective-directive"] ?? b["violatedDirective"] ?? b["violated-directive"]).split(" ")[0] ?? "",
      blocked: originOnly(b["blockedURL"] ?? b["blocked-uri"]),
      page: pathOnly(b["documentURL"] ?? b["document-uri"]),
      disposition: short(b["disposition"]),
    });
  }
  return out;
}
