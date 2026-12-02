// The shell of the Terms of Use (/terms) and the Risk Notice (/risk): the app's bar with the way back, one card of numbered sections, the other document's link, and the footer. A server component: no script, no
// wallet and no API read, so the page is the same text in the first HTML on every network. The words are in terms.ts and risk.ts .
import { PageFoot } from "../newscreens/PageFoot";
import "../newscreens/screens.css";
import "./legal.css";

/** One section: a heading, paragraphs, and an optional list under them. */
export interface LegalSection {
  title: string;
  paragraphs: readonly string[];
  items?: readonly string[];
}

export interface LegalDoc {
  title: string;
  /** The version date, as the page shows it. */
  version: string;
  /** What this page is, in one or two sentences. */
  intro: readonly string[];
  sections: readonly LegalSection[];
  /** The other document, linked at the end. */
  other: { href: string; label: string };
}

export const CONTACT = "rome@romeprotocol.com";

export function LegalPage({ doc }: { doc: LegalDoc }) {
  return (
    <div className="sg sgl">
      <nav className="sg-nav" aria-label="Solgate">
        <div className="sg-nav-in">
          <a href="/" className="sg-brand" aria-label="Solgate home">
            <img src="/brand/logomark-purple.svg" alt="Rome" width={35} height={20} />
            <span>Solgate</span>
          </a>
          <a className="sgl-back" href="/">Back to the bridge</a>
        </div>
      </nav>
      <main className="sgl-main">
        <article className="sg-card sgl-doc" aria-labelledby="legal-title">
          <header className="sg-phead sgl-head">
            <span className="sg-eyebrow">Solana ↔ AggLayer · Enabled by <b>Rome</b></span>
            <h1 className="sg-title" id="legal-title">{doc.title}</h1>
            <p className="sgl-version">{doc.version}</p>
            {doc.intro.map((p) => <p key={p} className="sgl-intro">{p}</p>)}
          </header>
          <ol className="sgl-sections">
            {doc.sections.map((s, i) => (
              <li key={s.title} className="sgl-sec">
                <h2 id={`s${i + 1}`}><span aria-hidden="true">{i + 1}</span>{s.title}</h2>
                {s.paragraphs.map((p) => <p key={p}>{p}</p>)}
                {s.items && <ul>{s.items.map((it) => <li key={it}>{it}</li>)}</ul>}
              </li>
            ))}
          </ol>
          <p className="sgl-other">Also read the <a href={doc.other.href}>{doc.other.label}</a>. Questions: <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.</p>
        </article>
      </main>
      <PageFoot />
    </div>
  );
}
