// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {IBridgeBook} from "./interfaces/IBridgeBook.sol";
import {IAssetBook} from "./interfaces/IAssetBook.sol";
import {IRomeSplFactoryE1, ISplWrapper, ICpi, CPI_PROGRAM} from "./interfaces/IRomeSpl.sol";
import {SplAdapter} from "./SplAdapter.sol";
import {MplMetadata} from "./MplMetadata.sol";

/// @notice Makes a foreign token's adapter, SPL mint and wrapper and maps it via the asset book.
/// @dev `openSetup` starts false; the owner path is `prepare` (open to anyone) then the owner's `finish`.
contract SplAdapterFactory {
    IBridgeBook public immutable bridge;
    /// @notice E1: names every wrapper.
    IRomeSplFactoryE1 public immutable romeSplFactory;
    /// @notice Only checked against the book at construction.
    address public immutable legacySplFactory;
    IAssetBook public immutable book;
    /// @notice False off the book's home chain: every setup refuses.
    bool public immutable isHome;
    /// @notice Read once; an origin on this network is no foreign origin.
    uint32 public immutable localNetwork;

    address public owner;
    address public pendingOwner;

    /// @notice While false only the owner sets up.
    bool public openSetup;
    /// @notice Lamports funded to the adapter's PDA for the mint account.
    uint64 public mintRentLamports;
    /// @notice Lamports funded for the metadata account: rent plus create fee.
    uint64 public metadataRentLamports;
    /// @notice The metadata uri is this plus the adapter's address; empty means no uri.
    string public uriBase;
    uint256 public constant MAX_URI_BYTES = MplMetadata.MAX_URI_BYTES;
    uint256 internal constant URI_ADDRESS_BYTES = 42;
    uint8 internal constant MAX_SPL_DECIMALS = 9;
    uint8 internal constant MAX_ORIGIN_DECIMALS = 86;
    /// @notice The least `pendingExpiry`: a shorter one would let anyone cancel a paid setup at once.
    uint256 public constant MIN_PENDING_EXPIRY = 1 hours;

    /// @notice False skips the default-ignorable, hidden-blank and edge-space checks of a name; E1's floor stays.
    bool public strictNames = true;

    /// @notice The floor of the SPL decimals a requester may pick.
    uint8 public minOpenSplDecimals = 9;

    /// @notice Seconds before anyone may cancel a begun setup.
    uint256 public pendingExpiry = 1 days;

    /// @notice Fee in the native coin (wei) an EVM caller pays in `begin`, once per token.
    uint256 public setupFeeUsdc;
    /// @notice Fee in lamports a Solana caller pays in `beginFromSolana`, once per token.
    uint64 public setupFeeLamports;
    address public feeRecipient;
    /// @notice Must hold the rent-exempt minimum, or the System Program refuses the transfer.
    bytes32 public feeRecipientSolana;
    uint256 public bookedFees;
    /// @notice A token pays once; nothing resets it.
    mapping(bytes32 => bool) public setupFeePaid;

    /// @notice Confirms a token's (name, symbol, decimals) for open setup through `verifyOrigin`; unset at launch.
    address public originAttester;

    /// @notice What `clearVerified` stores: no values hash equals it, so `begin` reverts for everyone and the attester cannot verify.
    bytes32 public constant CLEARED = bytes32(uint256(1));

    /// @notice Hash of the token's (name, symbol, decimals) confirmed by `verifyOrigin`, or `CLEARED`.
    /// @dev While set, `begin` takes no other values for the token. The attester sets it once; the owner may replace or
    /// clear it while the token is unmapped.
    mapping(bytes32 => bytes32) public verifiedMetadata;

    mapping(bytes32 => address) public adapterOf;
    mapping(bytes32 => address) public pending;
    mapping(bytes32 => uint256) public pendingSince;
    /// @notice Set by `prepare` only: the owner finishes only such an adapter.
    mapping(address => bool) public prepared;
    mapping(address => bool) public finished;
    /// @notice Read by the book: an adapter this factory made and finished.
    mapping(address => bool) public isAdapter;
    /// @notice The origin key an adapter was made for; the book checks it on `map` and `setWeth`.
    mapping(address => bytes32) public adapterKey;

    bool public constant METADATA_IS_MUTABLE = true;

    event SetUp(uint32 indexed originNetwork, address indexed originToken, address adapter, address wrapper);
    event Prepared(address indexed adapter, address indexed caller);
    event Begun(uint32 indexed originNetwork, address indexed originToken, address adapter, address caller);
    event MetadataMade(address indexed adapter, string name, string symbol);
    event OriginAttesterSet(address indexed attester);
    event OriginVerified(uint32 indexed originNetwork, address indexed originToken, bytes32 metadataHash);
    event SetupFeeUsdcSet(uint256 wei_);
    event SetupFeeLamportsSet(uint64 lamports);
    event FeeRecipientSet(address indexed recipient);
    event FeeRecipientSolanaSet(bytes32 indexed recipient);
    event PendingExpirySet(uint256 seconds_);
    event MinOpenSplDecimalsSet(uint8 decimals);
    event MetadataUriUpdated(address indexed adapter, string uri);
    event MetadataUpdated(
        address indexed adapter, string name, string symbol, string uri, bytes32 newUpdateAuthority, bool locked
    );
    event StrictNamesSet(bool strict);
    event UriBaseSet(string base);
    event SetupFeeTaken(
        address indexed payer, uint32 indexed originNetwork, address indexed originToken, uint256 usdc, uint64 lamports
    );
    event FeesSwept(address indexed recipient, uint256 amount);
    event OpenSetupSet(bool open);
    event MintRentSet(uint64 lamports);
    event MetadataRentSet(uint64 lamports);
    event Cancelled(uint32 indexed originNetwork, address indexed originToken, address adapter);
    event OwnershipTransferStarted(address indexed owner, address indexed pendingOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error OnlyOwner();
    error SetupClosed();
    error ZeroAddress();
    error InvalidOrigin();
    error AlreadyMapped(address mapped);
    error MetadataMismatch();
    error SetupPending(address adapter);
    error NothingPending();
    error NotExpired(uint256 expiresAt);
    error WrongSetupFee(uint256 due, uint256 sent);
    error NotTheCaller();
    error FeeRecipientMissing();
    error UriTooLong();
    error NothingToSweep();
    error SweepFailed();
    error CpiUnavailable();
    error NotVerified();
    error ForeignWrapperRefused(address wrapper);
    error NotPrepared(address adapter);
    error AlreadyFinished(address adapter);
    error ValuesDiffer(address adapter);
    error NotHome();
    error BookMismatch();
    error NotMappedYet();
    error WrongMetadataAccount();
    error NamingMismatch();
    error SplDecimalsOutOfRange(uint8 splDecimals, uint8 min, uint8 max);
    error MinOpenSplDecimalsTooLarge(uint8 decimals);
    error AlreadyVerified();
    error DecimalsTooLarge();
    error PendingExpiryTooShort(uint256 seconds_, uint256 min);
    error RetiredForm();
    error UriBaseEmpty();

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    constructor(
        address bridge_,
        address romeSplFactory_,
        address legacySplFactory_,
        address owner_,
        address book_,
        uint64 mintRentLamports_,
        uint64 metadataRentLamports_,
        string memory uriBase_
    ) {
        if (
            bridge_ == address(0) || romeSplFactory_ == address(0) || legacySplFactory_ == address(0)
                || owner_ == address(0) || book_ == address(0)
        ) revert ZeroAddress();
        IAssetBook b = IAssetBook(book_);
        if (b.bridge() != bridge_ || b.romeSplFactory() != romeSplFactory_ || b.legacySplFactory() != legacySplFactory_)
        {
            revert BookMismatch();
        }
        if (bytes(uriBase_).length + URI_ADDRESS_BYTES > MAX_URI_BYTES) revert UriTooLong();
        bridge = IBridgeBook(bridge_);
        romeSplFactory = IRomeSplFactoryE1(romeSplFactory_);
        legacySplFactory = legacySplFactory_;
        book = b;
        owner = owner_;
        mintRentLamports = mintRentLamports_;
        metadataRentLamports = metadataRentLamports_;
        uriBase = uriBase_;
        uint32 network = IBridgeBook(bridge_).networkID();
        localNetwork = network;
        isHome = network == b.homeNetwork();
    }

    /// @notice First half of setup: the adapter, its SPL mint and the fee.
    /// @dev Checks the names, decimals and verified values; `finish` checks the guard state again.
    function begin(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        uint8 splDecimals,
        bytes32 mintSalt
    ) external payable returns (address adapter) {
        adapter = _begin(originNetwork, originToken, name_, symbol_, originDecimals, splDecimals, mintSalt);
        _takeEvmFee(originNetwork, originToken);
    }

    /// @notice `begin` for a Solana wallet that pays the fee in lamports, at most `maxFeeLamports`.
    /// @dev `solanaWallet`'s derived EVM address must be `msg.sender`: nobody names another payer.
    function beginFromSolana(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        uint8 splDecimals,
        bytes32 mintSalt,
        bytes32 solanaWallet,
        uint64 maxFeeLamports
    ) external returns (address adapter) {
        if (address(uint160(uint256(keccak256(abi.encodePacked(solanaWallet))))) != msg.sender) {
            revert NotTheCaller();
        }
        adapter = _begin(originNetwork, originToken, name_, symbol_, originDecimals, splDecimals, mintSalt);
        _takeSolanaFee(originNetwork, originToken, solanaWallet, maxFeeLamports);
    }

    /// @notice Second half of setup: wrapper, binding and mapping, for a setup `begin` left pending.
    function finish(uint32 originNetwork, address originToken) external returns (address adapter) {
        _requireHome();
        _checkOrigin(originNetwork, originToken);
        _requireOpen();
        return _finish(originNetwork, originToken);
    }

    /// @notice Makes the mint's Metaplex metadata once, after `finish`; anyone may call, the caller pays the rent.
    /// @dev A raw CPI needs an atomic transaction, so it fits neither `begin` nor `finish`. The content is fixed by the
    /// adapter's name, symbol and `uriBase`.
    function metadata(uint32 originNetwork, address originToken, bytes32 metadataAccount, uint8 bump)
        external
        returns (address adapter)
    {
        _requireHome();
        _checkOrigin(originNetwork, originToken);
        return _metadata(tokenKey(originNetwork, originToken), metadataAccount, bump);
    }

    /// @notice `metadata` for ETH's adapter.
    function metadataEth(bytes32 metadataAccount, uint8 bump) external returns (address adapter) {
        _requireHome();
        return _metadata(tokenKey(0, address(0)), metadataAccount, bump);
    }

    /// @notice Clears a pending setup: the owner any time, anyone once `pendingExpiry` has passed.
    function cancel(uint32 originNetwork, address originToken) external {
        bytes32 key = tokenKey(originNetwork, originToken);
        address adapter = pending[key];
        if (adapter == address(0)) revert NothingPending();
        if (msg.sender != owner && !_isStale(key)) revert NotExpired(_expiresAt(key));
        _clearPending(key);
        emit Cancelled(originNetwork, originToken, adapter);
    }

    /// @notice The owner or the attester confirms the token's values; drops a pending setup that differs.
    /// @dev Makes no CPI, so it runs iteratively. The attester confirms once; only the owner may replace the values,
    /// while the token is unmapped.
    function verifyOrigin(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 decimals_
    ) external {
        if (msg.sender != owner && msg.sender != originAttester) revert OnlyOwner();
        bytes32 key = _checkSetup(originNetwork, originToken);
        _checkNames(name_, symbol_);
        if (decimals_ > MAX_ORIGIN_DECIMALS) revert DecimalsTooLarge();
        bytes32 hash = keccak256(abi.encode(name_, symbol_, decimals_));
        bytes32 old = verifiedMetadata[key];
        if (old == hash) return;
        if (old != 0 && msg.sender != owner) revert AlreadyVerified();
        _requireUnmapped(originNetwork, originToken, key);
        verifiedMetadata[key] = hash;
        emit OriginVerified(originNetwork, originToken, hash);
        _dropPending(originNetwork, originToken, key, hash);
    }

    /// @notice The owner or the refuser closes the token's open path while it is unmapped; a pending setup is dropped.
    /// @dev Stores `CLEARED`: `begin` reverts `MetadataMismatch` for everyone and the attester reverts `AlreadyVerified`.
    /// The owner's `verifyOrigin` or `prepare` and `finish` still set the token up.
    function clearVerified(uint32 originNetwork, address originToken) external {
        if (msg.sender != owner && msg.sender != book.refuser()) revert OnlyOwner();
        bytes32 key = _checkSetup(originNetwork, originToken);
        _requireUnmapped(originNetwork, originToken, key);
        verifiedMetadata[key] = CLEARED;
        emit OriginVerified(originNetwork, originToken, CLEARED);
        _dropPending(originNetwork, originToken, key, CLEARED);
    }

    /// @dev Drops the pending setup unless it carries exactly the values of `hash`.
    function _dropPending(uint32 originNetwork, address originToken, bytes32 key, bytes32 hash) private {
        address stuck = pending[key];
        if (stuck == address(0)) return;
        (, string memory n, string memory sy, uint8 d,) = SplAdapter(stuck).values();
        if (keccak256(abi.encode(n, sy, d)) == hash) return;
        _clearPending(key);
        emit Cancelled(originNetwork, originToken, stuck);
    }

    function _requireUnmapped(uint32 originNetwork, address originToken, bytes32 key) private view {
        address made = adapterOf[key];
        if (made != address(0)) revert AlreadyMapped(made);
        _checkGuardState(originNetwork, originToken, key);
    }

    /// @notice Owner path, first half: the adapter and its mint; maps nothing. Open to anyone.
    /// @dev A pre-funded mint address fails the call; retry with a new salt.
    function prepare(
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        uint8 splDecimals,
        bytes32 mintSalt
    ) external returns (address adapter) {
        _requireHome();
        _checkNames(name_, symbol_);
        adapter = _deploy(name_, symbol_, originDecimals, splDecimals, mintSalt);
        prepared[adapter] = true;
        emit Prepared(adapter, msg.sender);
    }

    /// @notice Owner path, second half: finishes a prepared adapter carrying exactly these values.
    /// @dev `cutover` makes the old form legacy even with supply.
    function finish(
        uint32 originNetwork,
        address originToken,
        address adapter,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        uint8 splDecimals,
        bool cutover
    ) external onlyOwner {
        bytes32 key = _checkSetup(originNetwork, originToken);
        _requirePrepared(adapter, name_, symbol_, originDecimals, splDecimals);
        address open = pending[key];
        if (open != address(0)) {
            _clearPending(key);
            emit Cancelled(originNetwork, originToken, open);
        }
        _bindAndMap(originNetwork, originToken, key, adapter, cutover);
    }

    /// @notice Owner path for ETH: a prepared adapter becomes the bridge's WETH.
    /// @dev The book reverts `OldWethHasSupply` while the old WETH has supply.
    function finishEth(address adapter) external onlyOwner {
        _requireHome();
        bytes32 key = tokenKey(0, address(0));
        book.checkRoute(key);
        _requirePrepared(adapter, "Ether", "ETH", 18, 9);
        finished[adapter] = true;
        address wrapper = _wrapperOf(adapter, key);
        adapterOf[key] = adapter;
        adapterKey[adapter] = key;
        book.setWeth(adapter);
        emit SetUp(0, address(0), adapter, wrapper);
    }

    /// @notice The owner sets it either way; the refuser can only clear it.
    function setOriginAttester(address attester) external {
        if (msg.sender != owner && (attester != address(0) || msg.sender != book.refuser())) revert OnlyOwner();
        originAttester = attester;
        emit OriginAttesterSet(attester);
    }

    /// @notice The owner sets it either way; the refuser can only switch it off.
    function setOpenSetup(bool open) external {
        if (msg.sender != owner && (open || msg.sender != book.refuser())) revert OnlyOwner();
        openSetup = open;
        emit OpenSetupSet(open);
    }

    function setMintRentLamports(uint64 lamports) external onlyOwner {
        mintRentLamports = lamports;
        emit MintRentSet(lamports);
    }

    function setMetadataRentLamports(uint64 lamports) external onlyOwner {
        metadataRentLamports = lamports;
        emit MetadataRentSet(lamports);
    }

    function setSetupFeeUsdc(uint256 wei_) external onlyOwner {
        if (wei_ != 0 && feeRecipient == address(0)) revert FeeRecipientMissing();
        setupFeeUsdc = wei_;
        emit SetupFeeUsdcSet(wei_);
    }

    function setSetupFeeLamports(uint64 lamports) external onlyOwner {
        if (lamports != 0 && feeRecipientSolana == bytes32(0)) revert FeeRecipientMissing();
        setupFeeLamports = lamports;
        emit SetupFeeLamportsSet(lamports);
    }

    function setFeeRecipient(address recipient) external onlyOwner {
        if (recipient == address(0)) revert ZeroAddress();
        feeRecipient = recipient;
        emit FeeRecipientSet(recipient);
    }

    function setFeeRecipientSolana(bytes32 recipient) external onlyOwner {
        if (recipient == bytes32(0)) revert ZeroAddress();
        feeRecipientSolana = recipient;
        emit FeeRecipientSolanaSet(recipient);
    }

    function setPendingExpiry(uint256 seconds_) external onlyOwner {
        if (seconds_ < MIN_PENDING_EXPIRY) revert PendingExpiryTooShort(seconds_, MIN_PENDING_EXPIRY);
        pendingExpiry = seconds_;
        emit PendingExpirySet(seconds_);
    }

    function setStrictNames(bool strict) external onlyOwner {
        strictNames = strict;
        emit StrictNamesSet(strict);
    }

    function setMinOpenSplDecimals(uint8 decimals) external onlyOwner {
        if (decimals > MAX_SPL_DECIMALS) revert MinOpenSplDecimalsTooLarge(decimals);
        minOpenSplDecimals = decimals;
        emit MinOpenSplDecimalsSet(decimals);
    }

    /// @notice Changes only the uri of a mapped token's metadata: its name and symbol are rewritten from the adapter's origin values, so it undoes a rename.
    function updateMetadataUri(uint32 originNetwork, address originToken, string calldata uri) external onlyOwner {
        address adapter = _canonicalAdapter(originNetwork, originToken, uri);
        (, string memory name_, string memory symbol_,,) = SplAdapter(adapter).values();
        SplAdapter(adapter)
            .updateMetadata(
                MplMetadata.updateData(
                    MplMetadata.wrapName(name_), MplMetadata.wrapSymbol(symbol_), uri, bytes32(0), false
                )
            );
        emit MetadataUriUpdated(adapter, uri);
    }

    /// @notice Rewrites a mapped token's metadata: name and symbol from the origin's strings (the naming rule applies),
    /// the uri, and optionally a new update authority (a Solana key; zero keeps it) and `lock`, which makes it immutable.
    /// @dev Handing over the authority and locking cannot be undone.
    function updateMetadata(
        uint32 originNetwork,
        address originToken,
        string calldata originName,
        string calldata originSymbol,
        string calldata uri,
        bytes32 newUpdateAuthority,
        bool lock
    ) external onlyOwner {
        address adapter = _canonicalAdapter(originNetwork, originToken, uri);
        _checkNames(originName, originSymbol);
        string memory name_ = MplMetadata.wrapName(originName);
        string memory symbol_ = MplMetadata.wrapSymbol(originSymbol);
        SplAdapter(adapter).updateMetadata(MplMetadata.updateData(name_, symbol_, uri, newUpdateAuthority, lock));
        emit MetadataUpdated(adapter, name_, symbol_, uri, newUpdateAuthority, lock);
    }

    function _canonicalAdapter(uint32 originNetwork, address originToken, string calldata uri)
        private
        view
        returns (address adapter)
    {
        _requireHome();
        if (bytes(uri).length > MAX_URI_BYTES) revert UriTooLong();
        bytes32 key = tokenKey(originNetwork, originToken);
        adapter = adapterOf[key];
        if (adapter == address(0) || book.canonical(key) != adapter) revert NotMappedYet();
        if (!_isLiveForm(key, adapter)) revert RetiredForm();
    }

    /// @dev The adapter is still the bridge's wrapped form for its origin (ETH: the WETH token), not a retired one.
    function _isLiveForm(bytes32 key, address adapter) private view returns (bool) {
        return (key == tokenKey(0, address(0)) ? bridge.WETHToken() : bridge.tokenInfoToWrappedToken(key)) == adapter;
    }

    function setUriBase(string calldata base) external onlyOwner {
        if (bytes(base).length + URI_ADDRESS_BYTES > MAX_URI_BYTES) revert UriTooLong();
        uriBase = base;
        emit UriBaseSet(base);
    }

    /// @notice Anyone may call; the coin goes only to `feeRecipient`.
    function sweepFees() external {
        uint256 amount = bookedFees;
        if (amount == 0) revert NothingToSweep();
        address recipient = feeRecipient;
        if (recipient == address(0)) revert FeeRecipientMissing();
        bookedFees = 0;
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert SweepFailed();
        emit FeesSwept(recipient, amount);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert OnlyOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    /// @notice Read by the book on `map` and `setWeth`: whether this factory finished `adapter`, and for which key.
    function adapterInfo(address adapter) external view returns (bool made, bytes32 key) {
        return (isAdapter[adapter], adapterKey[adapter]);
    }

    function tokenKey(uint32 originNetwork, address originToken) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(originNetwork, originToken));
    }

    function _checkSetup(uint32 originNetwork, address originToken) internal view returns (bytes32 key) {
        _requireHome();
        _checkOrigin(originNetwork, originToken);
        key = tokenKey(originNetwork, originToken);
        book.checkRoute(key);
    }

    function _requireHome() internal view {
        if (!isHome) revert NotHome();
    }

    function _begin(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        uint8 splDecimals,
        bytes32 mintSalt
    ) internal returns (address adapter) {
        _requireHome();
        _requireOpen();
        _checkOrigin(originNetwork, originToken);
        bytes32 key = tokenKey(originNetwork, originToken);
        address made = book.openCanonical(key);
        _checkNames(name_, symbol_);
        _checkSplDecimals(originDecimals, splDecimals);
        if (made != address(0)) revert AlreadyMapped(made);
        bytes32 verified = verifiedMetadata[key];
        if (verified != 0) {
            if (keccak256(abi.encode(name_, symbol_, originDecimals)) != verified) revert MetadataMismatch();
        } else if (msg.sender != owner) {
            revert NotVerified();
        }
        _releaseStale(originNetwork, originToken, key);
        made = adapterOf[key];
        if (made != address(0)) revert AlreadyMapped(made);

        adapter = _deploy(name_, symbol_, originDecimals, splDecimals, mintSalt);
        pending[key] = adapter;
        pendingSince[key] = block.timestamp;
        emit Begun(originNetwork, originToken, adapter, msg.sender);
    }

    /// @dev Elapsed time against the expiry, never a sum, so no `pendingExpiry` overflows.
    function _isStale(bytes32 key) internal view returns (bool) {
        return block.timestamp - pendingSince[key] >= pendingExpiry;
    }

    /// @dev Saturates at the uint256 maximum.
    function _expiresAt(bytes32 key) internal view returns (uint256 at) {
        uint256 since = pendingSince[key];
        uint256 expiry = pendingExpiry;
        unchecked {
            at = since + expiry;
        }
        if (at < since) at = type(uint256).max;
    }

    /// @dev A stale pending setup is cleared here; any other reverts `SetupPending`.
    function _releaseStale(uint32 originNetwork, address originToken, bytes32 key) internal {
        address stuck = pending[key];
        if (stuck == address(0)) return;
        if (!_isStale(key)) revert SetupPending(stuck);
        _clearPending(key);
        emit Cancelled(originNetwork, originToken, stuck);
    }

    /// @dev Exactly the fee due; a token that has paid owes nothing, and surplus value is refused.
    function _takeEvmFee(uint32 originNetwork, address originToken) internal {
        bytes32 key = tokenKey(originNetwork, originToken);
        uint256 due = setupFeePaid[key] ? 0 : setupFeeUsdc;
        if (msg.value != due) revert WrongSetupFee(due, msg.value);
        if (due == 0) return;
        setupFeePaid[key] = true;
        bookedFees += due;
        emit SetupFeeTaken(msg.sender, originNetwork, originToken, due, 0);
    }

    /// @dev A reverting transfer (underfunded wallet or recipient) undoes the whole `begin`.
    function _takeSolanaFee(uint32 originNetwork, address originToken, bytes32 wallet, uint64 maxFeeLamports) internal {
        bytes32 key = tokenKey(originNetwork, originToken);
        uint64 lamports = setupFeeLamports;
        if (setupFeePaid[key] || lamports == 0) return;
        if (lamports > maxFeeLamports) revert WrongSetupFee(lamports, maxFeeLamports);
        setupFeePaid[key] = true;
        // A call to an address with no code succeeds silently: refuse it, or the fee is free.
        if (CPI_PROGRAM.code.length == 0) revert CpiUnavailable();
        (bool ok, bytes memory ret) = CPI_PROGRAM.call(_transferCall(wallet, lamports));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
        emit SetupFeeTaken(msg.sender, originNetwork, originToken, 0, lamports);
    }

    /// @dev System Transfer via `ICpi.invoke`, hand-encoded in the ABI layout (a test compares).
    function _transferCall(bytes32 wallet, uint64 lamports) private view returns (bytes memory) {
        bytes memory head =
            abi.encodePacked(ICpi.invoke.selector, bytes32(0), uint256(0x60), uint256(0x140), uint256(2));
        bytes memory accounts =
            abi.encodePacked(wallet, uint256(1), uint256(1), feeRecipientSolana, uint256(0), uint256(1));
        return bytes.concat(head, accounts, abi.encodePacked(uint256(12), SYSTEM_TRANSFER, _le64(lamports), bytes20(0)));
    }

    /// @dev System Program Transfer: instruction index 2 as a little-endian u32.
    bytes4 internal constant SYSTEM_TRANSFER = 0x02000000;

    function _le64(uint64 v) private pure returns (bytes8 out) {
        uint64 r;
        for (uint256 i; i < 8; ++i) {
            r = (r << 8) | ((v >> (8 * i)) & 0xff);
        }
        out = bytes8(r);
    }

    function _requireOpen() internal view {
        if (msg.sender == owner) return;
        if (!openSetup) revert SetupClosed();
    }

    function _finish(uint32 originNetwork, address originToken) internal returns (address adapter) {
        bytes32 key = tokenKey(originNetwork, originToken);
        book.checkRoute(key);
        adapter = pending[key];
        if (adapter == address(0)) revert NothingPending();
        _checkGuardState(originNetwork, originToken, key);
        if (verifiedMetadata[key] == 0 && msg.sender != owner) revert NotVerified();
        _clearPending(key);
        _bindAndMap(originNetwork, originToken, key, adapter, false);
    }

    function _metadata(bytes32 key, bytes32 metadataAccount, uint8 bump) internal returns (address adapter) {
        // A mint is named only once the book records its adapter as canonical.
        adapter = adapterOf[key];
        if (adapter == address(0) || book.canonical(key) != adapter) revert NotMappedYet();
        (bytes32 mint_, string memory name_, string memory symbol_,,) = SplAdapter(adapter).values();
        // Checked before the adapter is funded or called.
        if (!MplMetadata.isMetadataAccount(metadataAccount, mint_, bump)) revert WrongMetadataAccount();
        if (msg.sender != owner) {
            if (bytes(uriBase).length == 0) revert UriBaseEmpty();
            if (!_isLiveForm(key, adapter)) revert RetiredForm();
        }
        string memory metaName = MplMetadata.wrapName(name_);
        string memory metaSymbol = MplMetadata.wrapSymbol(symbol_);
        SplAdapter(adapter)
            .createMetadata(
                metadataRentLamports,
                metadataAccount,
                MplMetadata.createData(metaName, metaSymbol, _uri(adapter), METADATA_IS_MUTABLE)
            );
        emit MetadataMade(adapter, metaName, metaSymbol);
    }

    function _uri(address adapter) internal view returns (string memory) {
        if (bytes(uriBase).length == 0) return "";
        return string.concat(uriBase, "0x", MplMetadata.hexAddress(adapter));
    }

    function _clearPending(bytes32 key) internal {
        delete pendingSince[key];
        delete pending[key];
    }

    function _deploy(
        string memory name_,
        string memory symbol_,
        uint8 originDecimals,
        uint8 splDecimals,
        bytes32 mintSalt
    ) internal returns (address adapter) {
        SplAdapter a = new SplAdapter(
            address(bridge), address(book), name_, symbol_, originDecimals, splDecimals, mintSalt
        );
        a.createMint(mintRentLamports);
        adapter = address(a);
    }

    /// @dev A wrapper E1 already holds for the mint is refused, never adopted.
    function _wrapperOf(address adapter, bytes32 key) internal returns (address wrapper) {
        SplAdapter a = SplAdapter(adapter);
        (bytes32 mint_, string memory name_, string memory symbol_,,) = a.values();
        _checkNames(name_, symbol_);
        address held = romeSplFactory.token_by_mint(mint_);
        if (held != address(0)) revert ForeignWrapperRefused(held);
        wrapper = a.registerWrapper(
            address(romeSplFactory),
            abi.encodeCall(IRomeSplFactoryE1.add_spl_token_by_authority, (mint_, name_, symbol_))
        );
        // E1 cuts and suffixes as MplMetadata does: the wrapper must carry the Metaplex name and symbol.
        if (
            keccak256(bytes(ISplWrapper(wrapper).name())) != keccak256(bytes(MplMetadata.wrapName(name_)))
                || keccak256(bytes(ISplWrapper(wrapper).symbol())) != keccak256(bytes(MplMetadata.wrapSymbol(symbol_)))
        ) revert NamingMismatch();
        a.bind(wrapper, key);
        isAdapter[adapter] = true;
    }

    function _bindAndMap(uint32 originNetwork, address originToken, bytes32 key, address adapter, bool cutover)
        internal
    {
        finished[adapter] = true;
        address wrapper = _wrapperOf(adapter, key);
        adapterOf[key] = adapter;
        adapterKey[adapter] = key;
        book.map(originNetwork, originToken, adapter, cutover);
        emit SetUp(originNetwork, originToken, adapter, wrapper);
    }

    function _requirePrepared(
        address adapter,
        string memory name_,
        string memory symbol_,
        uint8 originDecimals,
        uint8 splDecimals
    ) internal view {
        if (!prepared[adapter]) revert NotPrepared(adapter);
        if (finished[adapter]) revert AlreadyFinished(adapter);
        (, string memory n, string memory sy, uint8 d, uint8 m) = SplAdapter(adapter).values();
        if (
            keccak256(bytes(n)) != keccak256(bytes(name_)) || keccak256(bytes(sy)) != keccak256(bytes(symbol_))
                || d != originDecimals || m != splDecimals
        ) revert ValuesDiffer(adapter);
    }

    /// @dev The only place the whole strings are checked; `_metadata` only cuts them.
    function _checkNames(string memory name_, string memory symbol_) internal view {
        bool strict = strictNames;
        MplMetadata.requireName(name_, strict);
        MplMetadata.requireSymbol(symbol_, strict);
    }

    /// @dev min(d, `minOpenSplDecimals`) <= m <= min(d, 9).
    function _checkSplDecimals(uint8 originDecimals, uint8 splDecimals) internal view {
        uint8 max = originDecimals < MAX_SPL_DECIMALS ? originDecimals : MAX_SPL_DECIMALS;
        uint8 floor = originDecimals < minOpenSplDecimals ? originDecimals : minOpenSplDecimals;
        if (splDecimals < floor || splDecimals > max) revert SplDecimalsOutOfRange(splDecimals, floor, max);
    }

    function _checkOrigin(uint32 originNetwork, address originToken) internal view {
        if (originToken == address(0)) revert ZeroAddress();
        if (originNetwork == localNetwork) revert InvalidOrigin();
    }

    /// @dev The token is unmapped on the bridge or on its default ERC-20.
    function _checkGuardState(uint32 originNetwork, address originToken, bytes32 key) internal view {
        address mapped = bridge.tokenInfoToWrappedToken(key);
        if (mapped != address(0) && mapped != bridge.computeTokenProxyAddress(originNetwork, originToken)) {
            revert AlreadyMapped(mapped);
        }
    }
}
