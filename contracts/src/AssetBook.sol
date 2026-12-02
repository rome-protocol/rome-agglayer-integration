// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {IAssetBook} from "./interfaces/IAssetBook.sol";
import {IBridgeBook} from "./interfaces/IBridgeBook.sol";
import {IMintReader} from "./interfaces/IMintReader.sol";
import {IRomeSplFactory, IRomeSplFactoryE1, WRAPPER_KIND_CACHED} from "./interfaces/IRomeSpl.sol";
import {MplMetadata} from "./MplMetadata.sol";

/// @dev What the book reads of a writer factory: whether it made and finished `adapter`, and the origin key it made it for.
interface IFactoryOfAdapters {
    function adapterInfo(address adapter) external view returns (bool made, bytes32 key);
}

/// @dev What the book reads of an adapter: its maker, its bridge and its SPL mint in one call, and its supply.
interface IAdapterOrigin {
    function origin() external view returns (address factory, address bridge, bytes32 mintId);
    function circulating() external view returns (uint256);
}

/// @dev The reader's `inspect` with every enum as uint8: a class, reason or name source a later reader adds decodes
/// instead of reverting. The layout equals `IMintReader.inspect`.
interface IMintReaderRaw {
    struct Info {
        uint8 status;
        bool token2022;
        uint8 decimals;
        uint64 supply;
        bytes32 mintAuthority;
        bytes32 freezeAuthority;
        uint32 extensions;
        uint32 flags;
        bytes32 closeAuthority;
        bytes32 permanentDelegate;
        bytes32 hookProgram;
        bytes32 hookAuthority;
        bytes32 pauseAuthority;
        bool paused;
        uint8 defaultState;
        bytes32 metadataAddress;
        bytes32 feeAuthority;
        bytes32 feeWithdrawAuthority;
        uint16 feeBpsOlder;
        uint16 feeBpsNewer;
        uint64 feeMaxOlder;
        uint64 feeMaxNewer;
        uint32 metadataOffset;
        uint32 metadataLength;
    }

    struct Name {
        uint8 source;
        string name;
        string symbol;
        bytes32 updateAuthority;
    }

    function inspect(bytes32 mint) external view returns (Info memory info, uint8 cls, uint8 reason, Name memory name);
}

interface IErc20Supply {
    function totalSupply() external view returns (uint256);
}

/// @notice The home chain's asset book: routes, canonical forms, one Rome token per Solana mint.
/// @dev Holds the bridge-manager role; the timelock owns it, the refuser can only refuse or revoke.
contract AssetBook is IAssetBook {
    address public immutable bridge;
    /// @notice The reader of a Solana mint's bytes; the owner may replace it.
    IMintReader public mintReader;
    /// @notice E1: the first namer, and the factory every writer factory is bound to.
    address public immutable romeSplFactory;
    /// @notice Rome's earlier wrapper factory: read only for grandfathered mints.
    address public immutable legacySplFactory;
    /// @notice The AggLayer network id of the home Rome chain.
    uint32 public immutable homeNetwork;
    address public immutable owner;
    /// @notice The book this one succeeds; the role may move only to a book naming this one.
    address public immutable predecessor;
    /// @notice The bridge's gas key (network, token): never mapped.
    uint32 public immutable gasNetwork;
    address public immutable gasToken;
    /// @notice keccak256 of the grandfather list given at deploy.
    bytes32 public immutable grandfatherHash;
    bytes32 internal immutable GAS_KEY;
    uint256 public constant MAX_NAMERS = 4;

    address public refuser;
    /// @notice The factories that may call `map` and `setWeth`.
    mapping(address => bool) public isWriter;

    mapping(bytes32 => Route) internal _routes;
    /// @notice A Solana mint an issuer route or a refusal names: `record` refuses it.
    mapping(bytes32 => bool) public mintBlocked;
    mapping(bytes32 => string) public mintBlockReason;
    mapping(bytes32 => bool) public usedNonce;
    /// @notice statement hash => Solana key that attested it; one entry per key.
    mapping(bytes32 => mapping(bytes32 => bool)) public solanaAttested;

    mapping(bytes32 => address) public canonical;
    /// @notice An earlier form of an origin; never canonical again.
    mapping(address => bool) public isLegacy;

    mapping(bytes32 => Recorded) internal _recorded;
    mapping(bytes32 => address) public grandfathered;
    /// @notice The origin key of the EVM token whose adapter made this mint; `record` refuses it.
    mapping(bytes32 => bytes32) public evmBornKey;

    /// @notice The contracts that may set an issuer route for an origin with no canonical adapter.
    mapping(address => bool) public isRouteSetter;
    /// @notice False skips the default-ignorable, hidden-blank and edge-space checks of a name; E1's floor stays.
    bool public strictNames = true;
    /// @notice The wrapper factories `record` takes a wrapper from, in order; E1 first. At most `MAX_NAMERS`.
    address[] public namers;
    /// @notice The wrapper kinds (bit k = kind k) a namer's wrapper may carry out; zero for a factory not listed.
    mapping(address => uint32) public namerKinds;

    bytes32 internal constant EVM_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant STATEMENT_TYPEHASH = keccak256(
        "IssuerRoute(uint32 originNetwork,uint256 originChainId,address originToken,bytes32 solanaMint,uint8 transport,bytes32 gatewaysHash,uint64 nonce,uint64 expiry)"
    );
    bytes32 internal constant NAME_HASH = keccak256("Solgate issuer route");
    bytes32 internal constant VERSION_HASH = keccak256("1");
    bytes4 internal constant ERC1271_MAGIC = 0x1626ba7e;
    uint8 internal constant CLASS_REFUSED = uint8(IMintReader.MintClass.Refused);
    uint8 internal constant CLASS_ROME_ONLY = uint8(IMintReader.MintClass.SolanaAndRomeOnly);
    uint8 internal constant REASON_UNREADABLE = uint8(IMintReader.Reason.Unreadable);
    uint8 internal constant REASON_WRONG_OWNER = uint8(IMintReader.Reason.WrongOwner);
    uint8 internal constant REASON_NOT_INITIALIZED = uint8(IMintReader.Reason.NotInitialized);
    uint8 internal constant SOURCE_NONE = uint8(IMintReader.NameSource.None);
    uint8 internal constant SOURCE_EXTERNAL = uint8(IMintReader.NameSource.ExternalPointer);
    bytes4 internal constant NAME_SELECTOR = 0x06fdde03;
    bytes4 internal constant SYMBOL_SELECTOR = 0x95d89b41;
    /// @dev Half of secp256k1's order: a larger `s` is the malleable twin and is refused.
    uint256 internal constant HALF_ORDER = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    event Mapped(
        uint32 indexed originNetwork, address indexed originToken, address adapter, address previous, bool cutover
    );
    event LegacyMarked(bytes32 indexed key, address indexed token);
    event WethSet(address indexed adapter, address indexed previous);
    event LegacyRemoved(address indexed token);
    event BridgeManagerMoved(address indexed successor);
    event WriterSet(address indexed factory, bool allowed);
    event RouteSetterSet(address indexed setter, bool allowed);
    event NamerSet(address indexed factory, uint32 kinds);
    event StrictNamesSet(bool strict);
    event RefuserSet(address indexed refuser);
    event MintReaderSet(address indexed reader);
    event Grandfather(uint32 network, bytes32 indexed mint, address indexed wrapper);
    event OriginRefused(
        uint32 indexed originNetwork, address indexed originToken, bytes32 solanaMint, string reason, string url
    );
    event MintRefused(bytes32 indexed mint, string reason, string url);
    event IssuerRouteSet(
        uint32 indexed originNetwork,
        address indexed originToken,
        bytes32 solanaMint,
        EvidenceKind evidence,
        bytes32 evidenceHash
    );
    event RouteRevoked(uint32 indexed originNetwork, address indexed originToken, address by);
    event OriginOpened(uint32 indexed originNetwork, address indexed originToken);
    event MintUnblocked(bytes32 indexed mint);
    event SolanaAttested(bytes32 indexed statementHash, bytes32 indexed solanaSigner);
    event EvmBornMint(bytes32 indexed mint, bytes32 indexed originKey);
    event MintRecorded(bytes32 indexed mint, address indexed wrapper, IMintReader.MintClass cls, uint32 flags);

    error OnlyOwner();
    error OnlyRefuser();
    error ZeroAddress();
    error NotHome();
    error NotWriter();
    error GasKey();
    error RouteNotOpen(RouteKind kind);
    error NotMadeByFactory();
    error LegacyNeverCanonical(address token);
    error RemapWithSupply(address token, uint256 supply);
    error SupplyUnreadable(address token);
    error OldWethHasSupply(address weth, uint256 supply);
    error NotSuccessor();
    error BadGrandfatherList();
    error MintIsBlocked();
    error NoWrapper();
    error WrapperChanged(address recorded, address now_);
    error NotAContract();
    error MintRefusedByClass(uint8 reason);
    error NameUnavailable(uint8 source);
    error TooManyNamers();
    error NotRouteSetter();
    error HasCanonical(address adapter);
    error MintHasWrapper(address wrapper);
    error MintIsEvmBorn(bytes32 originKey);
    error StatementExpired();
    error NonceUsed();
    error BadEvidence();
    error NotAuthority();
    error NotAttested();
    error NotTheIssuer();
    error NothingToRevoke();

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    modifier ownerOrRefuser() {
        if (msg.sender != owner && msg.sender != refuser) revert OnlyRefuser();
        _;
    }

    modifier onlyWriter() {
        if (!isWriter[msg.sender]) revert NotWriter();
        if (IBridgeBook(bridge).networkID() != homeNetwork) revert NotHome();
        _;
    }

    constructor(Config memory c, address[] memory writers, Grandfathered[] memory list) {
        if (
            c.bridge == address(0) || c.mintReader == address(0) || c.romeSplFactory == address(0)
                || c.legacySplFactory == address(0) || c.timelock == address(0) || c.refuser == address(0)
                || c.gasToken == address(0)
        ) revert ZeroAddress();
        if (
            c.bridge.code.length == 0 || c.mintReader.code.length == 0 || c.romeSplFactory.code.length == 0
                || c.legacySplFactory.code.length == 0
        ) revert NotAContract();
        bridge = c.bridge;
        mintReader = IMintReader(c.mintReader);
        emit MintReaderSet(c.mintReader);
        romeSplFactory = c.romeSplFactory;
        legacySplFactory = c.legacySplFactory;
        homeNetwork = c.homeNetwork;
        owner = c.timelock;
        predecessor = c.predecessor;
        gasNetwork = c.gasNetwork;
        gasToken = c.gasToken;
        refuser = c.refuser;
        emit RefuserSet(c.refuser);
        GAS_KEY = tokenKey(c.gasNetwork, c.gasToken);
        namers.push(c.romeSplFactory);
        namerKinds[c.romeSplFactory] = uint32(1) << WRAPPER_KIND_CACHED;
        emit NamerSet(c.romeSplFactory, uint32(1) << WRAPPER_KIND_CACHED);
        for (uint256 i = 0; i < writers.length; i++) {
            if (writers[i] == address(0)) revert ZeroAddress();
            isWriter[writers[i]] = true;
            emit WriterSet(writers[i], true);
        }
        for (uint256 i = 0; i < list.length; i++) {
            Grandfathered memory g = list[i];
            if (
                g.network != c.homeNetwork || g.mint == bytes32(0) || g.wrapper == address(0)
                    || grandfathered[g.mint] != address(0)
            ) {
                revert BadGrandfatherList();
            }
            if (IRomeSplFactory(c.legacySplFactory).token_by_mint(g.mint) != g.wrapper) revert BadGrandfatherList();
            grandfathered[g.mint] = g.wrapper;
            emit Grandfather(g.network, g.mint, g.wrapper);
        }
        bytes32 listHash = keccak256(abi.encode(list));
        if (IRomeSplFactoryE1(c.romeSplFactory).grandfatherHash() != listHash) revert BadGrandfatherList();
        grandfatherHash = listHash;
    }

    function isHomeChain() public view returns (bool) {
        return IBridgeBook(bridge).networkID() == homeNetwork;
    }

    function tokenKey(uint32 originNetwork, address originToken) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(originNetwork, originToken));
    }

    function routeOf(bytes32 key) external view returns (Route memory) {
        return _routes[key];
    }

    /// @notice Zero for a mint never recorded: list by `copiedOut(mint)`, never by `cls` alone.
    function recorded(bytes32 mint) external view returns (Recorded memory) {
        return _recorded[mint];
    }

    function romeToken(bytes32 mint) external view returns (address) {
        return _recorded[mint].wrapper;
    }

    /// @notice True when recorded as "copied out", the mint is not blocked, no adapter made it, and its namer is listed (or the mint is grandfathered).
    function copiedOut(bytes32 mint) external view returns (bool) {
        Recorded storage r = _recorded[mint];
        return r.wrapper != address(0) && r.cls == IMintReader.MintClass.CopiedOut && !mintBlocked[mint]
            && evmBornKey[mint] == bytes32(0) && (r.grandfathered || namerKinds[r.namer] != 0);
    }

    function checkRoute(bytes32 key) public view {
        if (key == GAS_KEY) revert GasKey();
        RouteKind kind = _routes[key].kind;
        if (kind != RouteKind.Open) revert RouteNotOpen(kind);
    }

    function openCanonical(bytes32 key) external view returns (address) {
        checkRoute(key);
        return canonical[key];
    }

    function map(uint32 originNetwork, address originToken, address adapter, bool cutover) external onlyWriter {
        if (originToken == address(0)) revert ZeroAddress();
        bytes32 key = tokenKey(originNetwork, originToken);
        checkRoute(key);
        bytes32 mint = _requireMadeByCaller(adapter, key);
        if (isLegacy[adapter]) revert LegacyNeverCanonical(adapter);

        address old = IBridgeBook(bridge).tokenInfoToWrappedToken(key);
        // The default ERC-20 turns legacy whatever it holds; others only at zero supply or cutover.
        if (old != address(0) && old != adapter) {
            if (old != IBridgeBook(bridge).computeTokenProxyAddress(originNetwork, originToken) && !cutover) {
                _requireNoSupply(old, false);
            }
            isLegacy[old] = true;
            emit LegacyMarked(key, old);
        }

        _markEvmBorn(mint, key);
        uint32[] memory networks = new uint32[](1);
        address[] memory originTokens = new address[](1);
        address[] memory adapters = new address[](1);
        bool[] memory notMintable = new bool[](1);
        networks[0] = originNetwork;
        originTokens[0] = originToken;
        adapters[0] = adapter;
        IBridgeBook(bridge).setMultipleSovereignTokenAddress(networks, originTokens, adapters, notMintable);
        canonical[key] = adapter;
        emit Mapped(originNetwork, originToken, adapter, old, cutover);
    }

    function setWeth(address adapter) external onlyWriter {
        bytes32 key = tokenKey(0, address(0));
        checkRoute(key);
        bytes32 mint = _requireMadeByCaller(adapter, key);
        address old = IBridgeBook(bridge).WETHToken();
        // WETH keeps no legacy form: the slot moves only while the old WETH has no supply.
        if (old != address(0) && old != adapter) _requireNoSupply(old, true);
        _markEvmBorn(mint, key);
        IBridgeBook(bridge).setSovereignWETHAddress(adapter, false);
        canonical[key] = adapter;
        emit WethSet(adapter, old);
    }

    /// @dev The adapter must be one the calling writer made for this key, on this bridge; returns its SPL mint.
    function _requireMadeByCaller(address adapter, bytes32 key) private view returns (bytes32 mint) {
        if (adapter == address(0)) revert NotMadeByFactory();
        (bool made, bytes32 madeFor) = IFactoryOfAdapters(msg.sender).adapterInfo(adapter);
        if (!made || madeFor != key) revert NotMadeByFactory();
        // The adapter's own immutables are the last word: a non-adapter has no answer.
        (bool ok, address madeBy, address onBridge, bytes32 id) = _originOf(adapter);
        if (!ok || madeBy != msg.sender || onBridge != bridge || id == bytes32(0)) revert NotMadeByFactory();
        return id;
    }

    /// @dev The adapter's mint is an EVM-born token's: `record` never takes it, even after a remap.
    function _markEvmBorn(bytes32 mint, bytes32 key) private {
        if (evmBornKey[mint] == bytes32(0)) {
            evmBornKey[mint] = key;
            delete _recorded[mint];
            emit EvmBornMint(mint, key);
        }
    }

    function _originOf(address adapter) private view returns (bool ok, address madeBy, address onBridge, bytes32 mint) {
        if (adapter.code.length == 0) return (false, address(0), address(0), bytes32(0));
        (bool success, bytes memory ret) = adapter.staticcall(abi.encodeCall(IAdapterOrigin.origin, ()));
        if (!success || ret.length != 96) return (false, address(0), address(0), bytes32(0));
        (madeBy, onBridge, mint) = abi.decode(ret, (address, address, bytes32));
        ok = true;
    }

    /// @dev Supply is a non-zero `circulating()` or `totalSupply()`; answering neither reverts.
    function _requireNoSupply(address token, bool weth) private view {
        if (token.code.length == 0) return;
        (bool okC, uint256 circulating) = _readUint(token, IAdapterOrigin.circulating.selector);
        (bool okT, uint256 total) = _readUint(token, IErc20Supply.totalSupply.selector);
        if (!okC && !okT) revert SupplyUnreadable(token);
        uint256 supply = circulating != 0 ? circulating : total;
        if (supply != 0) {
            if (weth) revert OldWethHasSupply(token, supply);
            revert RemapWithSupply(token, supply);
        }
    }

    function _readUint(address target, bytes4 selector) private view returns (bool ok, uint256 value) {
        bytes memory ret;
        (ok, ret) = target.staticcall(abi.encodeWithSelector(selector));
        if (!ok || ret.length != 32) return (false, 0);
        value = abi.decode(ret, (uint256));
    }

    /// @notice Removes a legacy form from the bridge, only at zero supply.
    function removeLegacy(address legacyToken) external onlyOwner {
        _requireNoSupply(legacyToken, false);
        IBridgeBook(bridge).removeLegacySovereignTokenAddress(legacyToken);
        emit LegacyRemoved(legacyToken);
    }

    /// @notice Hands the role to a successor book only; the bridge has no accept step.
    function setBridgeManager(address successor) external onlyOwner {
        (bool ok, bytes memory ret) = successor.staticcall(abi.encodeCall(IAssetBook.predecessor, ()));
        if (!ok || ret.length != 32 || abi.decode(ret, (address)) != address(this)) revert NotSuccessor();
        IBridgeBook(bridge).setBridgeManager(successor);
        emit BridgeManagerMoved(successor);
    }

    function setWriter(address factory, bool allowed) external onlyOwner {
        if (factory == address(0)) revert ZeroAddress();
        isWriter[factory] = allowed;
        emit WriterSet(factory, allowed);
    }

    function setMintReader(address reader) external onlyOwner {
        if (reader == address(0)) revert ZeroAddress();
        if (reader.code.length == 0) revert NotAContract();
        mintReader = IMintReader(reader);
        emit MintReaderSet(reader);
    }

    function setRouteSetter(address setter, bool allowed) external onlyOwner {
        if (setter == address(0)) revert ZeroAddress();
        isRouteSetter[setter] = allowed;
        emit RouteSetterSet(setter, allowed);
    }

    function setStrictNames(bool strict) external onlyOwner {
        strictNames = strict;
        emit StrictNamesSet(strict);
    }

    /// @notice Lists a wrapper factory with the wrapper kinds it may carry out, or, with zero kinds, unlists it.
    /// @dev A new namer goes last. An unlisted namer lowers its recorded mints to "Solana and Rome only" on refresh.
    function setNamer(address factory, uint32 kinds) external onlyOwner {
        if (factory == address(0)) revert ZeroAddress();
        bool listed = namerKinds[factory] != 0;
        if (kinds == 0) {
            if (!listed) return;
            uint256 n = namers.length;
            uint256 i;
            while (namers[i] != factory) i++;
            for (; i + 1 < n; i++) {
                namers[i] = namers[i + 1];
            }
            namers.pop();
        } else if (!listed) {
            if (factory.code.length == 0) revert NotAContract();
            if (namers.length == MAX_NAMERS) revert TooManyNamers();
            namers.push(factory);
        }
        namerKinds[factory] = kinds;
        emit NamerSet(factory, kinds);
    }

    function setRefuser(address newRefuser) external onlyOwner {
        if (newRefuser == address(0)) revert ZeroAddress();
        refuser = newRefuser;
        emit RefuserSet(newRefuser);
    }

    /// @notice Lifts a refusal or route; its Solana mint stays blocked until `unblockMint`.
    function openOrigin(uint32 originNetwork, address originToken) external onlyOwner {
        delete _routes[tokenKey(originNetwork, originToken)];
        emit OriginOpened(originNetwork, originToken);
    }

    function unblockMint(bytes32 mint) external onlyOwner {
        delete mintBlocked[mint];
        delete mintBlockReason[mint];
        emit MintUnblocked(mint);
    }

    /// @notice Refuses an origin and its Solana mint; also how a route is revoked.
    function refuseOrigin(
        uint32 originNetwork,
        address originToken,
        bytes32 solanaMint,
        string calldata reason,
        string calldata url
    ) external ownerOrRefuser {
        Route storage r = _routes[tokenKey(originNetwork, originToken)];
        r.kind = RouteKind.NotCarried;
        r.setAt = uint64(block.timestamp);
        r.reason = reason;
        r.url = url;
        if (solanaMint != bytes32(0)) {
            r.solanaMint = solanaMint;
            _block(solanaMint, reason);
        }
        emit OriginRefused(originNetwork, originToken, solanaMint, reason, url);
    }

    /// @notice Blocks a Solana mint: `record` refuses it and a recorded token stops being listed.
    function refuseMint(bytes32 mint, string calldata reason, string calldata url) external ownerOrRefuser {
        if (mint == bytes32(0)) revert ZeroAddress();
        _block(mint, reason);
        emit MintRefused(mint, reason, url);
    }

    function _block(bytes32 mint, string calldata reason) private {
        mintBlocked[mint] = true;
        mintBlockReason[mint] = reason;
    }

    /// @notice The issuer revokes its own route at once, by its EVM signer or its Solana key.
    function revokeByIssuer(uint32 originNetwork, address originToken) external {
        Route storage r = _routes[tokenKey(originNetwork, originToken)];
        if (r.kind != RouteKind.Issuer) revert NothingToRevoke();
        bool evm = r.evmSigner != address(0) && msg.sender == r.evmSigner;
        bool sol = r.solanaSigner != bytes32(0) && msg.sender == _derived(r.solanaSigner);
        if (!evm && !sol) revert NotTheIssuer();
        r.kind = RouteKind.NotCarried;
        r.setAt = uint64(block.timestamp);
        r.reason = "revoked by the issuer";
        emit RouteRevoked(originNetwork, originToken, msg.sender);
    }

    /// @notice The EIP-712 struct hash of a statement, the value a Solana key attests.
    function statementHash(IssuerStatement memory s) public pure returns (bytes32) {
        return keccak256(abi.encode(STATEMENT_TYPEHASH, s));
    }

    /// @notice What an EVM signer signs: domain "Solgate issuer route", version "1", this book.
    function statementDigest(IssuerStatement memory s) public view returns (bytes32) {
        bytes32 domain =
            keccak256(abi.encode(EVM_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, s.originChainId, address(this)));
        return keccak256(abi.encodePacked("\x19\x01", domain, statementHash(s)));
    }

    /// @notice A Solana key attests a statement by calling through Rome's Solana path.
    function attestSolana(bytes32 solanaSigner, bytes32 hash) external {
        if (solanaSigner == bytes32(0) || _derived(solanaSigner) != msg.sender) revert BadEvidence();
        solanaAttested[hash][solanaSigner] = true;
        emit SolanaAttested(hash, solanaSigner);
    }

    /// @notice Adds an issuer route once its evidence is proved; later setups of the origin refuse.
    function addIssuerRoute(
        IssuerStatement calldata s,
        Evidence calldata ev,
        string calldata reason,
        string calldata url
    ) external onlyOwner {
        bytes32 key = _routeKey(s);
        bytes32 hash = statementHash(s);
        bytes32 signerId = _prove(s, ev, hash);
        _setRoute(
            key,
            s,
            ev.kind,
            signerId,
            ev.kind == EvidenceKind.Ed25519Hash ? ev.evidenceHash : hash,
            ev.kind == EvidenceKind.EvmSignature ? ev.evmSigner : address(0),
            ev.kind == EvidenceKind.SolanaCaller ? ev.solanaSigner : bytes32(0),
            reason,
            url
        );
    }

    /// @notice A route setter adds an issuer route for an origin with no canonical adapter and an open route, for a mint with
    /// no recorded wrapper; its nonces are its own.
    function setIssuerRouteBy(
        IssuerStatement calldata s,
        bytes32 evidenceHash,
        string calldata reason,
        string calldata url
    ) external {
        if (!isRouteSetter[msg.sender]) revert NotRouteSetter();
        bytes32 key = _routeKey(s);
        address made = canonical[key];
        if (made != address(0)) revert HasCanonical(made);
        checkRoute(key);
        address wrapper = _recorded[s.solanaMint].wrapper;
        if (wrapper != address(0)) revert MintHasWrapper(wrapper);
        _setRoute(
            key,
            s,
            EvidenceKind.Delegated,
            bytes32(uint256(uint160(msg.sender))),
            evidenceHash,
            address(0),
            bytes32(0),
            reason,
            url
        );
    }

    function _routeKey(IssuerStatement calldata s) private view returns (bytes32 key) {
        if (s.originToken == address(0) || s.solanaMint == bytes32(0)) revert ZeroAddress();
        if (s.expiry < block.timestamp) revert StatementExpired();
        key = tokenKey(s.originNetwork, s.originToken);
        if (key == GAS_KEY) revert GasKey();
    }

    function _setRoute(
        bytes32 key,
        IssuerStatement calldata s,
        EvidenceKind kind,
        bytes32 signerId,
        bytes32 evidenceHash,
        address evmSigner,
        bytes32 solanaSigner,
        string calldata reason,
        string calldata url
    ) private {
        bytes32 nonceKey = keccak256(abi.encode(kind, signerId, s.nonce));
        if (usedNonce[nonceKey]) revert NonceUsed();
        usedNonce[nonceKey] = true;

        Route storage r = _routes[key];
        r.kind = RouteKind.Issuer;
        r.transport = s.transport;
        r.evidence = kind;
        r.expiry = s.expiry;
        r.nonce = s.nonce;
        r.setAt = uint64(block.timestamp);
        r.solanaMint = s.solanaMint;
        r.gatewaysHash = s.gatewaysHash;
        r.evidenceHash = evidenceHash;
        r.evmSigner = evmSigner;
        r.solanaSigner = solanaSigner;
        r.reason = reason;
        r.url = url;
        _block(s.solanaMint, reason);
        emit IssuerRouteSet(s.originNetwork, s.originToken, s.solanaMint, kind, evidenceHash);
    }

    /// @dev Returns the id the nonce is kept under; an ed25519 statement is only hashed.
    function _prove(IssuerStatement calldata s, Evidence calldata ev, bytes32 hash)
        private
        view
        returns (bytes32 signerId)
    {
        if (ev.kind == EvidenceKind.EvmSignature) {
            if (ev.evmSigner == address(0) || !_validEvm(ev.evmSigner, statementDigest(s), ev.signature)) {
                revert BadEvidence();
            }
            return bytes32(uint256(uint160(ev.evmSigner)));
        }
        if (ev.kind == EvidenceKind.SolanaCaller) {
            if (ev.solanaSigner == bytes32(0) || !solanaAttested[hash][ev.solanaSigner]) revert NotAttested();
            (IMintReaderRaw.Info memory info,,, IMintReaderRaw.Name memory nm) =
                IMintReaderRaw(address(mintReader)).inspect(s.solanaMint);
            bool authority = info.mintAuthority == ev.solanaSigner || info.freezeAuthority == ev.solanaSigner
                || nm.updateAuthority == ev.solanaSigner;
            if (!authority) revert NotAuthority();
            return ev.solanaSigner;
        }
        if (ev.kind == EvidenceKind.Ed25519Hash) {
            if (ev.evidenceHash == bytes32(0)) revert BadEvidence();
            return s.solanaMint;
        }
        revert BadEvidence();
    }

    function _validEvm(address signer, bytes32 digest, bytes calldata sig) private view returns (bool) {
        if (signer.code.length == 0) {
            if (sig.length != 65) return false;
            bytes32 r = bytes32(sig[0:32]);
            bytes32 s = bytes32(sig[32:64]);
            uint8 v = uint8(sig[64]);
            if (uint256(s) > HALF_ORDER || (v != 27 && v != 28)) return false;
            return ecrecover(digest, v, r, s) == signer;
        }
        (bool ok, bytes memory ret) = signer.staticcall(abi.encodeWithSelector(ERC1271_MAGIC, digest, sig));
        return ok && ret.length == 32 && bytes4(abi.decode(ret, (bytes32))) == ERC1271_MAGIC;
    }

    /// @dev The EVM account Rome derives from a Solana key: the last 20 bytes of its keccak256.
    function _derived(bytes32 solanaKey) private pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(solanaKey)))));
    }

    /// @notice Records the one Rome token of a Solana mint and its class. Open to anyone.
    /// @dev A later call may change the class (raise or lower) and never the wrapper.
    function record(bytes32 mint) external {
        // An adapter's own mint is never a Solana-born one: checked first.
        if (evmBornKey[mint] != bytes32(0)) revert MintIsEvmBorn(evmBornKey[mint]);
        if (mintBlocked[mint]) revert MintIsBlocked();
        Recorded storage prior = _recorded[mint];
        address wrapper = grandfathered[mint];
        bool isGf = wrapper != address(0);
        bool first = prior.wrapper == address(0);
        address namer = prior.namer;
        if (!isGf) {
            if (first) {
                (wrapper, namer) = _findWrapper(mint);
            } else if (namerKinds[namer] == 0) {
                wrapper = prior.wrapper;
            } else {
                wrapper = IRomeSplFactoryE1(namer).token_by_mint(mint);
                if (wrapper == address(0)) revert NoWrapper();
                if (wrapper != prior.wrapper) revert WrapperChanged(prior.wrapper, wrapper);
            }
        }

        (IMintReaderRaw.Info memory info, uint8 cls, uint8 reason, IMintReaderRaw.Name memory nm) =
            IMintReaderRaw(address(mintReader)).inspect(mint);
        // A class this book does not know fails closed.
        if (cls > CLASS_REFUSED) cls = CLASS_ROME_ONLY;
        // A wrapper of a kind its namer may not carry out (a hooked one, or a namer taken off the list) cannot carry the mint.
        if (cls == uint8(IMintReader.MintClass.CopiedOut) && !_carriesKind(isGf, namer, mint)) cls = CLASS_ROME_ONLY;
        // A failed read is no evidence: it reverts for every record. A refused class, a wrong owner or an uninitialised
        // account is: a first record reverts, a recorded mint is lowered to refused.
        if (reason == REASON_UNREADABLE) revert MintRefusedByClass(reason);
        if (cls == CLASS_REFUSED || reason == REASON_WRONG_OWNER || reason == REASON_NOT_INITIALIZED) {
            if (first) revert MintRefusedByClass(reason);
            cls = CLASS_REFUSED;
        }

        if (!isGf) {
            bool strict = strictNames;
            if (first) {
                // A non-grandfathered first record needs the mint's own readable name; a mint the wrapper does not name
                // is recorded as "Solana and Rome only".
                if (nm.source == SOURCE_NONE || nm.source == SOURCE_EXTERNAL) revert NameUnavailable(nm.source);
                MplMetadata.requireName(nm.name, strict);
                MplMetadata.requireSymbol(nm.symbol, strict);
                if (cls == uint8(IMintReader.MintClass.CopiedOut) && !_wrapperNamed(wrapper, nm.name, nm.symbol)) {
                    cls = CLASS_ROME_ONLY;
                }
            } else if (cls == uint8(IMintReader.MintClass.CopiedOut)) {
                // A refresh lowers a mint whose name drifted and raises it back; an unread name changes nothing.
                if (nm.source == SOURCE_NONE) revert NameUnavailable(nm.source);
                if (
                    nm.source == SOURCE_EXTERNAL || !MplMetadata.checkName(bytes(nm.name), strict)
                        || !MplMetadata.checkSymbol(bytes(nm.symbol), strict)
                        || !_wrapperNamed(wrapper, nm.name, nm.symbol)
                ) cls = CLASS_ROME_ONLY;
            }
        }

        IMintReader.MintClass recordedClass = IMintReader.MintClass(cls);
        prior.wrapper = wrapper;
        prior.cls = recordedClass;
        prior.flags = info.flags;
        prior.recordedAt = uint64(block.timestamp);
        prior.grandfathered = isGf;
        prior.namer = namer;
        emit MintRecorded(mint, wrapper, recordedClass, info.flags);
    }

    /// @dev The first listed namer that holds a wrapper for the mint.
    function _findWrapper(bytes32 mint) private view returns (address wrapper, address namer) {
        uint256 n = namers.length;
        for (uint256 i; i < n; i++) {
            namer = namers[i];
            wrapper = IRomeSplFactoryE1(namer).token_by_mint(mint);
            if (wrapper != address(0)) return (wrapper, namer);
        }
        revert NoWrapper();
    }

    /// @dev A grandfathered wrapper must be the cached kind; another wrapper, a kind its namer is listed for.
    function _carriesKind(bool isGf, address namer, bytes32 mint) private view returns (bool) {
        if (isGf) return IRomeSplFactory(legacySplFactory).wrapper_kind_by_mint(mint) == WRAPPER_KIND_CACHED;
        uint32 mask = namerKinds[namer];
        if (mask == 0) return false;
        uint8 kind = IRomeSplFactoryE1(namer).wrapper_kind_by_mint(mint);
        return kind < 32 && (mask >> kind) & 1 != 0;
    }

    /// @dev The wrapper carries exactly the Rome name and symbol of the mint's own strings (already checked).
    function _wrapperNamed(address wrapper, string memory name_, string memory symbol_) private view returns (bool) {
        return keccak256(bytes(_wrapperText(wrapper, NAME_SELECTOR))) == keccak256(bytes(MplMetadata.wrapName(name_)))
            && keccak256(bytes(_wrapperText(wrapper, SYMBOL_SELECTOR)))
                == keccak256(bytes(MplMetadata.wrapSymbol(symbol_)));
    }

    function _wrapperText(address wrapper, bytes4 selector) private view returns (string memory) {
        (bool ok, bytes memory ret) = wrapper.staticcall(abi.encodeWithSelector(selector));
        if (!ok || ret.length < 64) revert NoWrapper();
        return abi.decode(ret, (string));
    }
}
