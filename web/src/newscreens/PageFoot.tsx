/** The public docs page "Building on Solgate" (it links to "Solgate for agents"). */
export const BUILDERS_URL = "https://docs.rome.builders/apps-on-rome/solgate/builders";

/** The footer of every page: the guide, the Terms of Use and the Risk Notice, on every screen size, and For builders while the agentAccess switch is on. The guide's own page leaves its link out. */
export function PageFoot({ onGuide = false, builders = false }: { onGuide?: boolean; builders?: boolean }) {
  return (
    <footer className="sg-pagefoot">{!onGuide && <a href="/how-it-works">How it works</a>}<a href="/terms">Terms of Use</a><a href="/risk">Risk Notice</a>{builders && <a href={BUILDERS_URL} target="_blank" rel="noopener noreferrer">For builders<span aria-hidden="true"> ↗</span></a>}</footer>
  );
}
