/** An error the API answers with a status and a stable code. */
export class ApiError extends Error {
  /** `extra` fields are sent in the body beside the code and the message (a frozen account names its issuer). */
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
  }
}

/** The Rome account holds none of the token: there is nothing left to move. Answers like any other not_in_account; the claim service tells it apart, because after a Receive it means the move has already happened. */
export class AccountEmpty extends ApiError {
  constructor(message: string, extra: Record<string, unknown> = {}) {
    super(409, "not_in_account", message, extra);
  }
}

/** An upstream (the registry, a bridge service) failed and nothing earlier was cached to serve. */
export class UpstreamError extends ApiError {
  constructor(cause: unknown) {
    super(503, "upstream_unavailable", "We could not load this right now. Try again shortly.");
    this.cause = cause;
  }
}

/** Runs a cached load; a failure becomes a 503 the app can show. */
export async function viaUpstream<T>(job: Promise<T>): Promise<T> {
  try {
    return await job;
  } catch (e) {
    throw e instanceof ApiError ? e : new UpstreamError(e);
  }
}

const MAX_UINT256 = 2n ** 256n - 1n;
/** A Solana token account holds a u64. */
const MAX_SPL_AMOUNT = 2n ** 64n - 1n;

/** An amount the chains cannot carry is refused before anything is signed: above uint256 for every token, above a u64 for one backed by an SPL mint. */
export function assertAmountFits(amount: bigint, splBacked: boolean): void {
  if (amount > MAX_UINT256 || (splBacked && amount > MAX_SPL_AMOUNT)) {
    throw new ApiError(400, "bad_amount", splBacked ? "amount is more than a Solana token account can hold." : "amount is more than the chain can carry.", { reason: "too_large" });
  }
}
