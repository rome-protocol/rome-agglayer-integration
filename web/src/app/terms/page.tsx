import type { Metadata } from "next";
import { LegalPage } from "../../legal/LegalPage";
import { TERMS } from "../../legal/terms";

// The Terms of Use, linked from the footer of every page.
export const metadata: Metadata = { title: "Terms of Use" };

export default function Terms() {
  return <LegalPage doc={TERMS} />;
}
