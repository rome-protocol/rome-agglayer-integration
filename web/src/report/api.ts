// POST /v1/reports on the Solgate API (never a webhook address: the browser knows none).
import { config } from "../app/config";
import type { ReportBody } from "./model";

/** The build this page came from (the image build sets NEXT_PUBLIC_PAGE_VERSION from the commit): sent with a report so the team knows which page failed. Empty: "unknown". */
export const pageVersion = (): string => (process.env["NEXT_PUBLIC_PAGE_VERSION"] ?? "").trim() || "unknown";

/** "sent": the team has it. "saved": kept, and the team will see it. "limited": too many from this device. "failed": nothing was taken. */
export type ReportResult = "sent" | "saved" | "limited" | "failed";

export async function sendReport(body: ReportBody, f: typeof fetch = fetch): Promise<ReportResult> {
  try {
    const res = await f(`${config.apiBase}/v1/reports`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    if (res.status === 429) return "limited";
    if (!res.ok) return "failed";
    const said = (await res.json().catch(() => null)) as { status?: unknown } | null;
    return said?.status === "saved" ? "saved" : "sent";
  } catch {
    return "failed";
  }
}
