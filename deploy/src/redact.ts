// A client error can quote the RPC URL, which may carry a provider token, and viem prints the URL
// after its own normalisation (`new URL(url).toString`, e.g. `https://host?key=T` becomes
// `https://host/?key=T`). Scrub both spellings, and the key, before anything is printed.
export function secretsFor(rpcUrl: string, privateKey: string): string[] {
  const secrets = [rpcUrl, privateKey, privateKey.slice(2)];
  try {
    secrets.push(new URL(rpcUrl).toString());
  } catch {
    // Not a parseable URL: the raw string above is all there is to scrub.
  }
  return secrets.filter((s) => s.length > 0);
}

export function redact(message: string, secrets: string[]): string {
  return secrets.reduce((m, s) => m.split(s).join("<redacted>"), message);
}
