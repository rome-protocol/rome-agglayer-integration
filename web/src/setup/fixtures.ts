import type { SetupAnswer } from "./api";

type Open = Extract<SetupAnswer, { open: true }>;
export const FACTORY = `0x${"f5".repeat(20)}`;
export const ADAPTER = `0x${"ad".repeat(20)}`;
/** The token's address where it was born (a chain that is not a Rome chain). */
export const TOKEN = `0x${"71".repeat(20)}`;
/** The bridge's copy of it on a Rome chain. */
export const ROME_TOKEN = `0x${"c0".repeat(20)}`;
/** The Rome chain's AggLayer network id in the tests: any number; nothing in the page is written for one. */
export const ROME_NET = 7;
const COSTS = "Measured on a Rome test chain at its prices; mainnet prices differ.";
const ORIGIN = { network: 0, token: TOKEN };
/** Where the fixtures' token was born, as the API names it. */
export const BORN = ORIGIN;
const META = { name: "Tether USD", symbol: "USDT", decimals: 6 };
/** What GET /v1/setup/steps?romeNetwork=&romeToken= says for a token whose copy on a Rome chain nothing has set up, for an EVM wallet: begin, metadata and finish, no first claim; the setup fee 0.01 USDC. Finish is the API's live quote (at 109 gwei: begin 5.49, metadata 1.52, finish 4.89 USDC). */
export const evmEligible: Open = {
  open: true, wallet: "evm", factory: FACTORY, state: "eligible", romeNetwork: ROME_NET, romeToken: ROME_TOKEN, origin: ORIGIN, meta: META, costsAre: COSTS,
  steps: [
    { id: "begin", romeGasUsdc: "5.493438", sol: { lamports: 50_398_522, paidBy: "rome" }, fee: { coin: "USDC", amount: "10000000000000000" } },
    { id: "metadata", romeGasUsdc: "1.516347", sol: { lamports: 13_911_442, paidBy: "rome" } },
    { id: "finish", romeGasUsdc: "4.888136", sol: { lamports: 41_700_850, paidBy: "rome" } },
  ],
};
/** For a Solana wallet begin and metadata are its own outlay in SOL (no Rome gas); the finish is Solgate's (the Solana relay or the setup by Solgate mark it `by: "solgate"`), and it comes before the name: book mode names only a token the factory has mapped. */
export const solanaEligible: Open = {
  ...evmEligible, wallet: "solana",
  steps: [
    { id: "begin", romeGasUsdc: "0", sol: { lamports: 51_277_360, paidBy: "wallet" }, fee: { coin: "SOL", amount: "10000" } },
    { id: "finish", romeGasUsdc: "0", sol: { lamports: 41_908_498, paidBy: "rome" }, by: "solgate" },
    { id: "metadata", romeGasUsdc: "0", sol: { lamports: 13_911_440, paidBy: "wallet" } },
  ],
};
/** Begun: the adapter is named and `begin` is behind; metadata and finish are left. */
export const evmPending: Open = { ...evmEligible, state: "pending", adapter: ADAPTER, steps: evmEligible.steps.filter((s) => s.id === "metadata" || s.id === "finish") };
/** The same answer with no setup fee (0, or already paid). */
export const withoutFee = (a: Open): Open => ({ ...a, steps: a.steps.map((s) => ({ id: s.id, romeGasUsdc: s.romeGasUsdc, ...(s.sol && { sol: s.sol }) })) });
/** An answer that has no steps and says why: the states of a token this page cannot set up. */
export const noSteps = (state: Open["state"], reason?: NonNullable<Open["reason"]>, more: Partial<Open> = {}): Open => ({ ...evmEligible, state, steps: [], ...(reason && { reason }), ...more });
/** A Solana wallet's setup begun: the adapter is named, and the finish and the name are left (the finish is Solgate's, the name the wallet's). */
export const solanaPending: Open = { ...solanaEligible, state: "pending", adapter: ADAPTER, steps: solanaEligible.steps.filter((s) => s.id === "metadata" || s.id === "finish") };
/** A Solana wallet's answer with the setup by Solgate off: the setup needs the finish, which only an EVM wallet sends, so the answer has no steps and says why. */
export const solanaNeedsEvm: Open = { ...solanaEligible, steps: [], reason: "evm_wallet" };
/** The same for a setup a Solana wallet began: an EVM wallet finishes it (the finish is open to anyone). */
export const solanaPendingNeedsEvm: Open = { ...solanaNeedsEvm, state: "pending", adapter: ADAPTER };
/** The figures the design's screens use (the live 0.08 SOL fee): begin 0.58, metadata 0.16 and finish 0.48 USDC with the 0.01 USDC setup fee; for a Solana wallet 0.0513 and 0.0139 SOL with the 0.08 SOL fee. */
export const evmShown: Open = {
  ...evmEligible,
  steps: [
    { id: "begin", romeGasUsdc: "0.576769", sol: { lamports: 50_398_522, paidBy: "rome" }, fee: { coin: "USDC", amount: "10000000000000000" } },
    { id: "metadata", romeGasUsdc: "0.159205", sol: { lamports: 13_911_442, paidBy: "rome" } },
    { id: "finish", romeGasUsdc: "0.477232", sol: { lamports: 41_700_850, paidBy: "rome" } },
  ],
};
export const solanaShown: Open = {
  ...solanaEligible,
  steps: [
    { id: "begin", romeGasUsdc: "0", sol: { lamports: 51_277_360, paidBy: "wallet" }, fee: { coin: "SOL", amount: "80000000" } },
    { id: "finish", romeGasUsdc: "0.479093", sol: { lamports: 41_908_498, paidBy: "rome" }, by: "solgate" },
    { id: "metadata", romeGasUsdc: "0", sol: { lamports: 13_911_440, paidBy: "wallet" } },
  ],
};
/** With SETUP_BY_SOLGATE on, the API marks the name and the finish `by: "solgate"` for either wallet: the wallet signs `begin` only. The figures are the design's (11 USDC and 0.12 SOL fees, begin's live Rome gas 6.50 USDC, 0.0513 SOL). */
export const evmBySolgate: Open = {
  ...evmEligible,
  steps: [
    { id: "begin", romeGasUsdc: "6.498785", sol: { lamports: 50_398_522, paidBy: "rome" }, fee: { coin: "USDC", amount: "11000000000000000000" } },
    { id: "metadata", romeGasUsdc: "0", sol: { lamports: 13_911_442, paidBy: "rome" }, by: "solgate" },
    { id: "finish", romeGasUsdc: "0", sol: { lamports: 44_880_316, paidBy: "rome" }, by: "solgate" },
  ],
};
export const solanaBySolgate: Open = {
  ...solanaEligible,
  steps: [
    { id: "begin", romeGasUsdc: "0", sol: { lamports: 51_277_360, paidBy: "wallet" }, fee: { coin: "SOL", amount: "120000000" } },
    { id: "metadata", romeGasUsdc: "0", sol: { lamports: 13_911_442, paidBy: "rome" }, by: "solgate" },
    { id: "finish", romeGasUsdc: "0", sol: { lamports: 44_880_316, paidBy: "rome" }, by: "solgate" },
  ],
};
/** Begun: the name and the finish are left, both Solgate's. */
export const evmBySolgatePending: Open = { ...evmBySolgate, state: "pending", adapter: ADAPTER, steps: evmBySolgate.steps.filter((s) => s.id !== "begin") };
export const solanaBySolgatePending: Open = { ...solanaBySolgate, state: "pending", adapter: ADAPTER, steps: solanaBySolgate.steps.filter((s) => s.id !== "begin") };
/** A Solana wallet's answer with the Solana setup relay on (book mode): the wallet signs `begin`, the relay sends the finish (marked `by: "solgate"`), and the name comes after it, the wallet's own. */
export const solanaRelay: Open = solanaShown;
/** The same once `begin` is behind: the finish is Solgate's, the name still the wallet's. */
export const solanaRelayPending: Open = { ...solanaRelay, state: "pending", adapter: ADAPTER, steps: solanaRelay.steps.filter((s) => s.id !== "begin") };
/** The finish is done: only the name is left, and it is the wallet's step. */
export const solanaRelayNamed: Open = { ...solanaRelay, state: "set_up", adapter: ADAPTER, steps: solanaRelay.steps.filter((s) => s.id === "metadata") };
