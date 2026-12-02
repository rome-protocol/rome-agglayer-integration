import type { Metadata } from "next";
import { LegalPage } from "../../legal/LegalPage";
import { RISK } from "../../legal/risk";

// The Risk Notice, linked from the footer of every page.
export const metadata: Metadata = { title: "Risk Notice" };

export default function Risk() {
  return <LegalPage doc={RISK} />;
}
