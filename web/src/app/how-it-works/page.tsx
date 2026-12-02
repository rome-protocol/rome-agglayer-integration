import type { Metadata } from "next";
import { GuidePage } from "../../guide/GuidePage";

// The user guide: what happens underneath and bridging, one fixed text for every network. Linked from the header of every page of the app.
export const metadata: Metadata = { title: "How it works" };

export default function HowItWorks() {
  return <GuidePage />;
}
