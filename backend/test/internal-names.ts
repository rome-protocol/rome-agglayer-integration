// What an outside reader must never see: a path of this repository, a document, a ruling, a setting name, a host or key. Shared by every test that holds served words to it.
export const INTERNAL: [string, RegExp][] = [
  ["a repository path", /\b(docs|backend|web|contracts|ops|deploy|e2e|probes|aggkit)\/[\w./-]+/],
  ["a file name", /\b(?!openapi\.)[\w-]+\.(md|ts|tsx|mjs|sol|yml|yaml|json)\b/], // the description's own two paths are routes, not files
  ["a ruling", /\b(rulings?|operator)\b/i],
  ["a build-plan id", /\bBM\d+[a-z]?\b/],
  ["a setting name", /\b(AGGLAYER|SETUP_BY|SOLGATE|REGISTRY|ROME)_[A-Z0-9_]+\b/],
  ["a session or lane", /\b(lane|session)\b/i],
  ["an internal host", /\.internal\b|\blocalhost\b/i],
  ["an address of a wallet or contract", /\b0x(?!0{30})[0-9a-fA-F]{40}\b/],
  ["an e-mail", /\b[\w.+-]+@[\w-]+\.[\w.]+\b/],
  ["a URL", /https?:\/\//],
];

export const strings = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out); }
  return out;
};
