import { HELPER_ABI, PRECOMPILE_ADDRESSES } from "@rome-protocol/sdk";
import { parseAbi } from "viem";

// Interfaces written out for the calls the routes make, copied from the wrapper factory's published interface
// (erc20spl_factory.sol in the public rome-solidity repository). Function signatures only: the AGPL bridge contracts are never copied.
export const bridgeAbi = parseAbi([
  "function bridgeAsset(uint32 destinationNetwork, address destinationAddress, uint256 amount, address token, bool forceUpdateGlobalExitRoot, bytes permitData) payable",
  // The wrapped token a bridge made for a token born on another network (zero when none): the bridge burns it, so no approval is needed.
  "function getTokenWrappedAddress(uint32 originNetwork, address originTokenAddress) view returns (address)",
  // The raw mapping of an origin key (keccak of network and token): the setup preflight compares it with the default proxy and the book's canonical adapter.
  "function tokenInfoToWrappedToken(bytes32 key) view returns (address)",
  // Where a token this bridge made was born (zero when the bridge did not make it): the inbound quote maps a Rome token to its source-chain token with it.
  "function wrappedTokenToTokenInfo(address wrappedToken) view returns (uint32 originNetwork, address originTokenAddress)",
  // The token that stands for ETH on a chain whose gas token is not ETH (Rome's placeholder gas token): the balances read shows ETH there.
  "function WETHToken() view returns (address)",
  // The chain's own coin, as its bridge records it (zero and zero is ETH): read once for each chain (api/coins.ts), since none changes after init.
  "function gasTokenNetwork() view returns (uint32)",
  "function gasTokenAddress() view returns (address)",
  // The gas token's own abi.encode(name, symbol, decimals), the metadata every coin leaf carries: empty where the bridge was set up with none.
  "function gasTokenMetadata() view returns (bytes)",
  // Foreign tokens as SPL: the default ERC-20 the bridge built for a token claimed before its setup, and the move of its holders to the adapter.
  "function computeTokenProxyAddress(uint32 originNetwork, address originTokenAddress) view returns (address)",
  "function migrateLegacyToken(address legacyTokenAddress, uint256 amount, bytes permitData)",
  // The bridge-manager role (AgglayerBridge): in book mode it must be the asset book, or nothing is listed (the cutover moves it).
  "function bridgeManager() view returns (address)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 value) returns (bool)",
]);

/** The Rome Helper precompile (0xFF..09): approve_spl, allowance_of, transfer_spl_to_signer, create_pda; mint_info is the armed-hook read. */
export const helperAbi = parseAbi([...HELPER_ABI, "function mint_info(bytes32 mint) view returns (bytes32 tokenProgram, uint8 decimals, bytes32 hookProgram, uint16 feeBps, uint32 extensions)"]);
export const HELPER_ADDRESS = PRECOMPILE_ADDRESSES.helper;
export const MAX_U64 = 2n ** 64n - 1n;

export const factoryAbi = parseAbi([
  "function token_by_mint(bytes32 mint) view returns (address)",
  // The wrapper factory's wrapper kind of a mint: 0 none, 1 cached, 2 Token-2022 hooked (a hooked wrapper is pinned to its hook program).
  "function wrapper_kind_by_mint(bytes32 mint) view returns (uint8)",
  "function add_spl_token_with_metadata(bytes32 mint) returns (address)",
]);

/**
 * The wrapper factory: `preview(mint)` is the two strings `add_spl_token_with_metadata(mint)` would give, or the add's own revert, and writes nothing.
 * Add a token takes its verdict from it. The wrapper factory has no symbol getter and no add with a caller's name, so neither is here. The errors are the wrapper factory's, by name, so a revert can be read.
 */
export const e1Abi = parseAbi([
  "function preview(bytes32 mint) view returns (string name, string symbol)",
  "error AlreadyRegistered()",
  "error Grandfathered()",
  "error NoName()",
  "error BadName()",
  "error BadSymbol()",
  "error ExternalPointer()",
  // preview reads Metaplex through a CPI; when that read fails it reverts. A failed read is not a verdict on the mint: api/reverts.ts words it as a retry.
  "error MetaplexUnreadable()",
]);

/**
 * Rome's asset book (contracts/src/AssetBook.sol): what the app reads in book mode. `copiedOut(mint)` is the test for listing (never the class alone), `romeToken(mint)` the one Rome EVM token of a mint,
 * `canonical(key)` the current adapter of an origin key, `checkRoute(key)` reverts unless the route is open (and the key is not the gas key), `isWriter(factory)` says which factories may map. `record(mint)` is the step Add a token adds.
 */
export const assetBookAbi = parseAbi([
  "function copiedOut(bytes32 mint) view returns (bool)",
  "function romeToken(bytes32 mint) view returns (address)",
  "function canonical(bytes32 key) view returns (address)",
  "function checkRoute(bytes32 key) view",
  "function isWriter(address factory) view returns (bool)",
  "function record(bytes32 mint)",
  // Refusals and routes ("Moves by its issuer's own bridge" row): a Solana mint an issuer route or a refusal names, and an origin's route (kind 0 open, 1 issuer, 2 not carried) with its reason and url.
  "function mintBlocked(bytes32 mint) view returns (bool)",
  "function mintBlockReason(bytes32 mint) view returns (string)",
  "function routeOf(bytes32 key) view returns ((uint8 kind, uint8 transport, uint8 evidence, uint64 expiry, uint64 nonce, uint64 setAt, bytes32 solanaMint, bytes32 gatewaysHash, bytes32 evidenceHash, address evmSigner, bytes32 solanaSigner, string reason, string url))",
  // The events that carry the url of a refusal: the API reads them in the background for the link of the row.
  "event OriginRefused(uint32 indexed originNetwork, address indexed originToken, bytes32 solanaMint, string reason, string url)",
  "event MintRefused(bytes32 indexed mint, string reason, string url)",
  "event IssuerRouteSet(uint32 indexed originNetwork, address indexed originToken, bytes32 solanaMint, uint8 evidence, bytes32 evidenceHash)",
  "error RouteNotOpen(uint8 kind)",
  "error GasKey()",
]);

/** The probes of an EVM token (ERC-3643's `identityRegistry` and DS Token's `getDSService(uint256)`). An answer feeds a hint on the card and nothing more (the book entry is the guard). */
export const tokenProbeAbi = parseAbi(["function identityRegistry() view returns (address)", "function getDSService(uint256 serviceId) view returns (address)"]);
/** The EIP-1967 implementation slot: set on a proxy, so an upgradeable token. */
export const EIP1967_IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

/** What a wrapper says about itself (erc20spl.sol): the mint it wraps is public and immutable. */
export const wrapperAbi = parseAbi([
  "function mint_id() view returns (bytes32)", "function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)",
]);

/** Our SplAdapterFactory (contracts/src/SplAdapterFactory.sol): the adapter that stands for an origin token, and the event that lists the setups. */
export const splFactoryAbi = parseAbi([
  "function adapterOf(bytes32 key) view returns (address)",
  "function isAdapter(address adapter) view returns (bool)",
  // The bridge the factory holds the bridge-manager role of: the API lists and routes foreign tokens only when it is Rome's bridge.
  "function bridge() view returns (address)",
  "event SetUp(uint32 indexed originNetwork, address indexed originToken, address adapter, address wrapper)",
  // who began a setup (the event's caller), the factory's owner, the open setup and its fee, and the setup a token has pending.
  "event Begun(uint32 indexed originNetwork, address indexed originToken, address adapter, address caller)",
  "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  "function owner() view returns (address)",
  "function openSetup() view returns (bool)",
  "function setupFeeUsdc() view returns (uint256)",
  "function setupFeeLamports() view returns (uint64)",
  "function setupFeePaid(bytes32 key) view returns (bool)",
  "function pending(bytes32 key) view returns (address)",
  "function pendingOverride(bytes32 key) view returns (bool)",
  // When a begun setup started, and how long it waits before anyone may replace it: a stale one does not block the next begin (the index of tokens without a Solana path reads them).
  "function pendingSince(bytes32 key) view returns (uint256)",
  "function pendingExpiry() view returns (uint256)",
  // The last setup call, sent by the requester: the setup steps estimate it for the live quote of its cost.
  "function finish(uint32 originNetwork, address originToken) returns (address)",
  // Factory v8: the origin's name, symbol and decimals as the owner or the origin attester gave them (a hash; zero until then), and the attester. A non-owner's begin and finish revert `NotVerified` until the hash is set.
  "function verifiedMetadata(bytes32 key) view returns (bytes32)",
  "function originAttester() view returns (address)",
  "function verifyOrigin(uint32 originNetwork, address originToken, string name_, string symbol_, uint8 decimals_)",
  "error NotVerified()",
]);

/**
 * The bridge's own event, written out from agglayer-contracts at the pin (110bda5): AgglayerBridge.sol:147-152, emitted at:652 by claimAsset when a claim finds no wrapped token for an
 * origin token and deploys the default ERC-20 (AgglayerBridgeL2 inherits it and adds no other emit site). Nothing in it is indexed, so the one topic is the event's hash, and `metadata` is abi.encode(name, symbol, decimals)
 * of the origin token. A token the owner remaps (setSovereignTokenAddress, our factory's setup) emits SetSovereignTokenAddress instead: the index follows each candidate's mapping, not this event.
 */
export const bridgeEventsAbi = parseAbi([
  "event NewWrappedToken(uint32 originNetwork, address originTokenAddress, address wrappedTokenAddress, bytes metadata)",
]);

/** What an adapter says about itself (contracts/src/SplAdapter.sol): name, symbol and decimals are the origin's; splDecimals is the SPL mint's. */
export const splAdapterAbi = parseAbi([
  "function mintId() view returns (bytes32)", "function wrapper() view returns (address)", "function metadataCreated() view returns (bool)", "function name() view returns (string)",
  "function symbol() view returns (string)", "function decimals() view returns (uint8)", "function splDecimals() view returns (uint8)",
]);
