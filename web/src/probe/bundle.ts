// The file the page saves for review: what was handed the wallet and the bytes the wallet returned, base64, with the facts the guard needs. No key, no seed: the payer's public
// address is inside the transaction itself. The guard CLI (cli.ts) reads it offline.
export const BUNDLE_KIND = "solgate-sign-probe";

export interface ProbeBundle {
  kind: typeof BUNDLE_KIND;
  version: 1;
  createdAt: string;
  /** The wallet's own name (as Wallet Standard gives it). */
  wallet: string;
  /** The Wallet Standard chain the wallet was asked for, such as solana:mainnet. */
  chain: string;
  /** What was handed the wallet: the v1 message and one zero signature slot. */
  sent: string;
  /** What the wallet returned, byte for byte. */
  signed: string;
  /** The compute-unit limit our simulation says the call needs: absent, because the probe builds the flat limit (the guard's rule for a build without a simulation). */
  computeNeed?: number;
  /** The build's shape, to compare with the real send's (23 addresses were measured for bridgeAsset). Absent in a file saved before the field existed. */
  shape?: BundleShape;
  note: string;
}

export interface BundleShape { addresses: number; wireBytes: number; instructions: number; chainId: number; fundedAddress: boolean; computeUnitLimit: number | null; estimatedGas: string }

export const toBase64 = (b: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64 = (t: string): Uint8Array => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));

export function makeBundle(p: { wallet: string; chain: string; sent: Uint8Array; signed: Uint8Array; shape?: BundleShape; now?: Date }): ProbeBundle {
  return {
    kind: BUNDLE_KIND, version: 1, createdAt: (p.now ?? new Date()).toISOString(), wallet: p.wallet, chain: p.chain, sent: toBase64(p.sent), signed: toBase64(p.signed),
    ...(p.shape ? { shape: p.shape } : {}),
    note: "Sign-only capture. The transaction carries an EVM nonce Rome refuses and was never sent.",
  };
}

/** The bundle in a file's text, or an Error naming what is wrong. */
export function readBundle(text: string): { bundle: ProbeBundle; sent: Uint8Array; signed: Uint8Array } {
  let json: unknown;
  try { json = JSON.parse(text); } catch { throw new Error("not JSON"); }
  const b = json as Partial<ProbeBundle> | null;
  if (!b || b.kind !== BUNDLE_KIND || b.version !== 1) throw new Error("not a Solgate sign-probe file");
  if (typeof b.sent !== "string" || typeof b.signed !== "string") throw new Error("the file has no sent or signed bytes");
  try {
    return { bundle: b as ProbeBundle, sent: fromBase64(b.sent), signed: fromBase64(b.signed) };
  } catch {
    throw new Error("the bytes in the file are not base64");
  }
}
