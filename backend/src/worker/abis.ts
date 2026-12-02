import { parseAbi, type Hex } from "viem";

// The bridge calls the worker makes, signatures only (the AGPL contracts are deployed unchanged, never copied).
export const CLAIM_ASSET = "claimAsset(bytes32[32],bytes32[32],uint256,bytes32,bytes32,uint32,address,uint32,address,uint256,bytes)";
export const CLAIM_MESSAGE = "claimMessage(bytes32[32],bytes32[32],uint256,bytes32,bytes32,uint32,address,uint32,address,uint256,bytes)";

export const workerBridgeAbi = parseAbi([
  `function ${CLAIM_ASSET}`,
  `function ${CLAIM_MESSAGE}`,
  "function isClaimed(uint32 leafIndex, uint32 sourceBridgeNetwork) view returns (bool)",
  "function WETHToken() view returns (address)",
  "function getTokenWrappedAddress(uint32 originNetwork, address originTokenAddress) view returns (address)",
  "function computeTokenProxyAddress(uint32 originNetwork, address originTokenAddress) view returns (address)",
  "function gasTokenNetwork() view returns (uint32)",
  "function gasTokenAddress() view returns (address)",
  // EmergencyManager.sol: true while the bridge is paused; bridgeAsset, claimAsset and claimMessage then revert (ifNotEmergencyState).
  "function isEmergencyState() view returns (bool)",
]);

// The adapter views the worker reads to find where a set-up token's balance lives (contracts/src/SplAdapter.sol).
export const workerAdapterAbi = parseAbi(["function wrapper() view returns (address)", "function scale() view returns (uint256)", "function metadataCreated() view returns (bool)", "function mintId() view returns (bytes32)"]);

// Factory v6 (AGGLAYER_FACTORY_V6): the adapter's pass-through account (`ensurePassThrough` makes it, `passThrough` answers its address, the zero address while there is none) and the wrapper's mint.
export const workerPassThroughAbi = parseAbi(["function passThrough() view returns (address)", "function ensurePassThrough()"]);
export const workerWrapperAbi = parseAbi(["function mint_id() view returns (bytes32)"]);

// The asset book's events that name a new canonical adapter: a mapping, and the ETH slot.
export const workerBookAbi = parseAbi([
  "event Mapped(uint32 indexed originNetwork, address indexed originToken, address adapter, address previous, bool cutover)",
  "event WethSet(address indexed adapter, address indexed previous)",
]);

// The factory calls the worker makes (contracts/src/SplAdapterFactory.sol): which bridge it serves, the mint rent it funds a mint with (the rent check), and, for the setup finisher, the views that say whether a setup
// is pending, who began it (the Begun event, and the call that made it) and `finish`, the call it sends the factory, and, with the setup by Solgate on (SETUP_BY_SOLGATE), `metadata`, the name. It sends no other: no begin.
export const workerFactoryAbi = parseAbi([
  "function bridge() view returns (address)", "function mintRentLamports() view returns (uint64)", "function metadataRentLamports() view returns (uint64)",
  "function adapterOf(bytes32 key) view returns (address)", "function pending(bytes32 key) view returns (address)", "function pendingOverride(bytes32 key) view returns (bool)", "function openSetup() view returns (bool)",
  "function finish(uint32 originNetwork, address originToken) returns (address adapter)",
  "function metadata(uint32 originNetwork, address originToken) returns (address adapter)",
  "event Begun(uint32 indexed originNetwork, address indexed originToken, address adapter, address caller)",
  "event SetupFeeTaken(address indexed payer, uint32 indexed originNetwork, address indexed originToken, uint256 usdc, uint64 lamports)",
]);
// Factory v6 and v8 (AGGLAYER_FACTORY_V6): the name takes the mint's Metaplex metadata account and its bump. `verifyOrigin` is the owner's or the origin attester's, who give the origin chain's name, symbol and decimals; `verifiedMetadata` is the hash it stored,
// `originAttester` the one address besides the owner that may call it, and a begin or a finish of a non-owner reverts `NotVerified` before that.
export const workerFactoryV6Abi = parseAbi([
  "function metadata(uint32 originNetwork, address originToken, bytes32 metadataAccount, uint8 bump) returns (address adapter)",
  "function verifyOrigin(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 decimals_)",
  "function verifiedMetadata(bytes32 key) view returns (bytes32)",
  "function originAttester() view returns (address)",
  "function minOpenSplDecimals() view returns (uint8)",
  "error NotVerified()",
]);
// The origin token's own views, read on the origin chain for the attester (any ERC-20).
export const workerOriginTokenAbi = parseAbi(["function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)"]);
type Tuple<T, N extends number, R extends T[] = []> = R["length"] extends N ? R : Tuple<T, N, [T, ...R]>;
/** A Merkle proof: 32 hashes. */
export type Proof = Tuple<Hex, 32>;
