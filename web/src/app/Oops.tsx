import type { ReactNode } from "react";
import { PageFoot } from "../newscreens/PageFoot";
import "../newscreens/screens.css";

/** The page for a missing address or a failed one, in the app's look: the mark, one line, and one button (a link to the bridge, or a reload). */
export function Oops({ title, line, children }: { title: string; line: string; children: ReactNode }) {
  return (
    <div className="sg">
      <main className="sg-main">
        <section className="sg-card sg-oops" aria-labelledby="oops-title">
          <img src="/brand/logomark-purple.svg" alt="Rome" width={35} height={20} />
          <div className="sg-phead">
            <h1 className="sg-title" id="oops-title">{title}</h1>
            <p className="sg-lede">{line}</p>
          </div>
          {children}
        </section>
      </main>
      <PageFoot />
    </div>
  );
}
