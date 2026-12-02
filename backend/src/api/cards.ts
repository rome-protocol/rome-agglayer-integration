// The cards shown with AGGLAYER_TOKEN2022_OUT on: the freeze card (an issuer that can freeze an account) and the fee card (a Token-2022 transfer fee: the rate, the cap, who can change them, the
// 100% ceiling and what is left of a sample after the fee on the way in and again on the way out). Plain functions of a mint's facts; the API sends the numbers and the page words them.

/** A transfer fee's most: 100% of each move (Token-2022 keeps the rate in basis points, at most 10,000). */
export const FEE_CEILING_BPS = 10_000;
/** The net is shown for a sample of this many whole tokens. */
const SAMPLE_TOKENS = 100n;

/** One fee setting of a mint's transfer-fee extension: the rate in basis points and the most one move pays, in base units. */
export interface FeeSetting { basisPoints: number; maximumFee: bigint }

/** The transfer-fee extension of a mint, as the cards read it: who may change it (null: nobody) and its two settings, the older and the newer (a change takes effect two epochs after it is made). */
export interface FeeFacts { authority: string | null; older: FeeSetting; newer: FeeSetting }

export interface FeeCard {
  basisPoints: number;
  /** The cap on one move, base units. */
  maximumFee: string;
  /** Who can change the fee; null: nobody (the authority is renounced, so the fee is fixed). */
  authority: string | null;
  ceilingBps: typeof FEE_CEILING_BPS;
  /** 100 whole tokens, and what is left of them after the fee on the way in and after it again on the way out, base units. */
  net: { sample: string; afterEntry: string; afterExit: string };
}

export interface MintCards {
  /** The issuer's freeze authority; null: the mint has none. */
  freeze: { authority: string } | null;
  /** The transfer fee; null: the mint has none. */
  fee: FeeCard | null;
}

/** The fee Token-2022 takes of `amount`: the rate times the amount, rounded up, and never above the cap. */
export function feeOf(amount: bigint, basisPoints: number, maximumFee: bigint): bigint {
  if (basisPoints <= 0) return 0n;
  const fee = (amount * BigInt(basisPoints) + 9_999n) / 10_000n;
  return fee > maximumFee ? maximumFee : fee;
}

/** The setting the card shows: the higher rate of the two (an announced change counts before it takes effect, so the card never shows a fee lower than one that is coming). Equal rates: the higher cap. */
const worstOf = ({ older, newer }: FeeFacts): FeeSetting =>
  older.basisPoints > newer.basisPoints || (older.basisPoints === newer.basisPoints && older.maximumFee > newer.maximumFee) ? older : newer;

export function cardsOf(m: { decimals: number; freezeAuthority: string | null; fee: FeeFacts | null }): MintCards {
  let fee: FeeCard | null = null;
  if (m.fee) {
    const s = worstOf(m.fee);
    const sample = SAMPLE_TOKENS * 10n ** BigInt(m.decimals);
    const afterEntry = sample - feeOf(sample, s.basisPoints, s.maximumFee);
    const afterExit = afterEntry - feeOf(afterEntry, s.basisPoints, s.maximumFee);
    fee = { basisPoints: s.basisPoints, maximumFee: s.maximumFee.toString(), authority: m.fee.authority, ceilingBps: FEE_CEILING_BPS, net: { sample: sample.toString(), afterEntry: afterEntry.toString(), afterExit: afterExit.toString() } };
  }
  return { freeze: m.freezeAuthority ? { authority: m.freezeAuthority } : null, fee };
}
