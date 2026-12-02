// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {IBridgeL2, ITotalSupply} from "./IBridgeL2.sol";
import {IRomeSplFactory, ISplWrapper, WRAPPER_KIND_CACHED, ICpi, CPI_PROGRAM} from "../../src/interfaces/IRomeSpl.sol";
import {SplAdapterV1 as SplAdapter} from "./SplAdapterV1.sol";
import {MplMetadata} from "../../src/MplMetadata.sol";
import {MplMetadataRef} from "../MplMetadataRef.sol";
import {RoSymbol} from "./RoSymbol.sol";

/// @dev The wrapper's `decimals`, read only by this legacy factory.
interface IWrapperDecimals {
    function decimals() external view returns (uint8);
}

/// @title SplAdapterFactoryV1
/// @notice FROZEN: the first factory version, kept as it is. The asset model v3
/// replaces it with `SplAdapterFactory` (v2), which reads the asset book; this copy stays so that `deploy/src/foreign.ts`, its tests,
/// a probe and a cutover can still build it. Do not change it.
///
/// Holds the bridge-manager role of the AggLayer bridge on Rome and sets a foreign token up as
/// SPL (shape A): a new `SplAdapter` with its SPL mint, Rome's standard wrapper
/// of the mint, and the bridge's mapping of the token to the adapter as mintable.
/// @dev Who may set up, and who pays ("Setting up a token Rome has not curated: the
/// requester pays"). `setup`, `begin`, `beginFromSolana`, `metadata` and `finish` are open to ANY caller once `openSetup` is on
/// (it ships OFF), within a guard: a token is set up only if it is unmapped or still on the bridge's default
/// ERC-20, always to an adapter this factory deploys itself. A caller who is not the owner may begin a token
/// only once a first claim has happened (`NotClaimedYet`, one read of the bridge's mapping), and `finish` then checks
/// the name, symbol and decimals against the default ERC-20 that claim built from the verified leaf (the full check is
/// `finish`'s, as it does not fit one atomic transaction with `begin`'s adapter and mint); before a first claim nothing
/// can check what the caller says, and a wrong decimals would lose the funds of later claims. Nobody has a special role but the owner: the worker role and its
/// daily cap are gone (the requester pays, so Rome sets nothing up). The rent of a setup is paid through the
/// sender's gas (the adapter's `createMint` swaps gas token for the rent). The owner has an override of the guard
/// (`ownerSetup`, or `ownerBegin` then `finish`) and a pass-through for every bridge-manager call, so the role can
/// go back in one call (`setBridgeManager`).
/// @dev The setup fee. `begin` (and `setup`, which includes it) takes a fee once per token, in the step the
/// requester signs as its own transaction and never in the relayed `finish`. An EVM caller pays `setupFeeUsdc` in Rome's
/// native coin with the call (`msg.value`, exactly; 18 decimals), booked here and swept to `feeRecipient`. A Solana
/// caller calls `beginFromSolana` with its Solana public key: the contract checks that the EVM address Rome
/// derives from that key is `msg.sender`, then moves exactly `setupFeeLamports` from that wallet to
/// `feeRecipientSolana` with a System Program transfer through the CPI precompile, the wallet as the signer
/// (proven on the Rome test chain). Both fees start at 0, are set by the owner and are capped in code. A
/// begin that does not pay the set fee reverts, and a fee of 0 takes nothing. A token pays once: after a fee has been
/// taken for it, a later `begin` of the same token (after a stale setup is cancelled) pays nothing. The
/// owner's own paths (`ownerSetup`, `ownerBegin`, `setupEth`, `ownerBeginEth`) take no fee. The caller picks the path:
/// the factory cannot tell a Solana wallet's Rome address from an EVM wallet's, so a Solana wallet may also call `begin`
/// and pay `setupFeeUsdc`. Set both fees together, each at the same value in its own coin: a fee set in one coin only can
/// be skipped through the other path.
/// @dev The two-transaction split (`begin` and `finish`) is for the one chain where the mint and the wrapper
/// cannot share a transaction . Because the steps are open, a stranger can begin a
/// token and leave a pending record that blocks it, with values `finish` may refuse (`begin` does not check them):
/// anyone may `finish` a begun setup, anyone may `cancel` one after `pendingExpiry`, and the next `begin` replaces one
/// older than `pendingExpiry` that the owner did not begin. Rome's wrapper factory has no caller check, so a third party can register a wrapper for
/// the adapter's mint (or take the wrapper symbol) before `finish`. A wrapper that is already there carries a name
/// and symbol nobody here chose, and they are immutable, so `finish` adopts it only if it is of the cached kind with
/// the adapter's decimals (`ForeignWrapperRefused` otherwise, and the owner decides).
/// The wrapper symbol tries a few suffixes, then the owner can name one. Each setup takes a mint salt from its
/// caller: the mint is a PDA of the adapter's address and the salt, and anyone can fund a predictable address on
/// Solana, which makes the program refuse to create the mint there; a refused salt is retried with another instead
/// of blocking the factory. The owner clears a pending record that cannot finish at any time with `cancel`.
/// @dev The name in a wallet is a third step, `metadata` (`metadataEth` for ETH): the mint's Metaplex metadata,
/// made by the adapter as a raw CPI, called alone between `begin` and `finish`, or after any setup. It is not part
/// of either half: a raw CPI runs only in an atomic transaction on Rome, which may allocate 10,240 bytes at most,
/// and `begin` deploys the adapter (its code and jump table are that allocation) while `finish` is iterative (the
/// wrapper's deploy). A setup that skips the step still works; the token has no name in a wallet. The metadata's
/// `uri` is the owner's `uriBase` and the adapter's address (within Metaplex's 200 bytes); with no base set it is empty.
/// ETH has the same two halves for the owner (`ownerBeginEth`, `finishEth`, or `setupEth` in one), with
/// the owner's choice of wrapper symbol. A second ETH setup needs `replace`, and `replace=true` goes through only
/// once the first ETH adapter's circulating supply is zero (it is no longer the bridge's WETH afterwards, so its
/// holders could neither send nor migrate). Whatever the bridge's current WETH is, `finishEth` (and so `setupEth`)
/// refuses with `OldWethHasSupply` while it has supply, in the same transaction as the replacement: no ETH claim can
/// slip in between a check and the swap. `setSovereignWETH` by hand is the owner's only override of that; this
/// narrows the owner override (no stranding).
/// The SPL decimals of a token are min(d, 9) in every setup but the owner's, which may pick fewer for a
/// token whose supply can pass u64.
contract SplAdapterFactoryV1 {
    IBridgeL2 public immutable bridge;
    IRomeSplFactory public immutable romeSplFactory;

    address public owner;
    address public pendingOwner;

    /// @notice While false only the owner may set up. Ships off: the owner switches it on as its own step.
    bool public openSetup;
    /// @notice The lamports a setup funds the adapter's PDA with for the mint account: the rent-exempt
    /// minimum of an 82-byte mint, (128 + 82) * 3480 * 2 today. The owner changes it if Solana's rent does.
    uint64 public mintRentLamports = 1_461_600;
    /// @notice The lamports `metadata` funds the adapter's PDA with for the Metaplex metadata account: all that
    /// `CreateMetadataAccountV3` takes from the payer (`levy` in the program), and no more, because lamports
    /// left in the PDA below an empty account's minimum fail the call with InsufficientFundsForRent. It is
    /// the rent-exempt minimum of a 607-byte account (`MAX_METADATA_LEN`) plus the create fee, which is the
    /// fixed 10,000,000 lamports the deployed Metaplex programs charge: at devnet's 5,080 lamports per byte,
    /// 3,733,800 + 10,000,000 = 13,733,800. Like `mintRentLamports` it is read from the chain at deploy
    /// (rent(607) + 10,000,000); the built-in value is only a start, and the owner changes it if
    /// Solana's rent does.
    uint64 public metadataRentLamports = 13_733_800;
    /// @notice The base of the metadata `uri`, set by the owner: the `uri` is this and the adapter's address as
    /// `0x` and 40 lowercase hex digits. Empty (the start): the `uri` is empty and the token has no image.
    string public uriBase;
    /// @notice The most a `uri` may be (Metaplex's `MAX_URI_LENGTH`).
    uint256 public constant MAX_URI_BYTES = MplMetadata.MAX_URI_BYTES;
    /// @notice The length of the address part of the `uri`: "0x" and 40 hex digits.
    uint256 internal constant URI_ADDRESS_BYTES = 42;

    /// @notice How long a begun setup waits before anyone may cancel it. 1 day to start, set by the owner, at most
    /// `MAX_PENDING_EXPIRY`.
    uint256 public pendingExpiry = 1 days;
    uint256 public constant MAX_PENDING_EXPIRY = 7 days;

    /// @notice What an EVM caller pays in `begin`, once per token, in Rome's native coin (18 decimals; the native
    /// coin is USDC). Set by the owner; 0 takes nothing; at most `MAX_SETUP_FEE_USDC`.
    uint256 public setupFeeUsdc;
    uint256 public constant MAX_SETUP_FEE_USDC = 100e18;
    /// @notice What a Solana caller pays in `beginFromSolana`, once per token, in lamports. Set by the owner; 0
    /// takes nothing; at most `MAX_SETUP_FEE_LAMPORTS` (1 SOL).
    uint64 public setupFeeLamports;
    uint64 public constant MAX_SETUP_FEE_LAMPORTS = 1e9;
    /// @notice Where `sweepFees` sends the native coin the factory has booked. Must be set before `setupFeeUsdc`.
    address public feeRecipient;
    /// @notice The Solana account that receives `setupFeeLamports`, a Solana public key. Must be set before
    /// `setupFeeLamports`. It must hold the rent-exempt minimum, or the System Program refuses the transfer.
    bytes32 public feeRecipientSolana;
    /// @notice The native coin taken as setup fees and not yet swept.
    uint256 public bookedFees;
    /// @notice True once a setup fee has been taken for a token: it pays once.
    mapping(bytes32 => bool) public setupFeePaid;

    /// @notice The latest adapter for an origin token, keyed by `tokenKey`.
    mapping(bytes32 => address) public adapterOf;
    /// @notice An adapter whose mint exists but whose wrapper and mapping are not done yet (`begin`).
    mapping(bytes32 => address) public pending;
    /// @notice When a begun setup started, for `pendingExpiry`.
    mapping(bytes32 => uint256) public pendingSince;
    /// @notice A pending setup the owner began with `ownerBegin`: `finish` skips the guard for it, as
    /// `ownerSetup` does.
    mapping(bytes32 => bool) public pendingOverride;
    /// @notice The wrapper symbol the owner chose for a pending setup, or empty (an automatic one).
    mapping(bytes32 => string) public pendingWrapperSymbol;
    mapping(address => bool) public isAdapter;
    uint256 public adapterCount;

    /// @notice How many suffixes `_wrapperSymbol` tries before it refuses and leaves the choice to the
    /// owner.
    uint256 public constant MAX_SYMBOL_TRIES = 8;

    /// @notice `is_mutable` of the Metaplex metadata, as Wormhole sets it. It changes nothing here: the
    /// update authority is the adapter's PDA and the adapter has no update path.
    bool public constant METADATA_IS_MUTABLE = true;

    event SetUp(uint32 indexed originNetwork, address indexed originToken, address adapter, address wrapper);
    event WrapperAdopted(address indexed adapter, address indexed wrapper);
    /// @dev `caller` is who began it (the requester): its logo is taken only from that wallet.
    event Begun(uint32 indexed originNetwork, address indexed originToken, address adapter, address caller);
    event MetadataMade(address indexed adapter, string name, string symbol);
    event SetupFeeUsdcSet(uint256 wei_);
    event SetupFeeLamportsSet(uint64 lamports);
    event FeeRecipientSet(address indexed recipient);
    event FeeRecipientSolanaSet(bytes32 indexed recipient);
    event PendingExpirySet(uint256 seconds_);
    event UriBaseSet(string base);
    /// @dev A fee taken for one token, `usdc` in wei from an EVM caller, or `lamports` from a Solana caller.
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
    /// @dev The call did not carry exactly the fee due: `sent` is `msg.value`.
    error WrongSetupFee(uint256 due, uint256 sent);
    /// @dev The Solana key given is not the caller's: its derived EVM address is not `msg.sender`.
    error NotTheCaller();
    error AboveCap();
    /// @dev A fee needs its recipient first, and a recipient cannot be zero.
    error FeeRecipientMissing();
    error UriTooLong();
    error NothingToSweep();
    error SweepFailed();
    error CpiUnavailable();
    error NotClaimedYet();
    error ForeignWrapperRefused(address wrapper);
    error SymbolsTaken();
    error EthAlreadySetUp(address adapter);
    /// @dev The bridge's current WETH has supply: replacing it would strand its holders (old WETH cannot migrate).
    error OldWethHasSupply(address weth, uint256 supply);
    error WethSupplyUnreadable(address weth);

    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    constructor(address bridge_, address romeSplFactory_, address owner_) {
        if (bridge_ == address(0) || romeSplFactory_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        bridge = IBridgeL2(bridge_);
        romeSplFactory = IRomeSplFactory(romeSplFactory_);
        owner = owner_;
    }

    // ----- setup, open to any caller -----

    /// @notice Sets a foreign token up in one transaction: adapter, SPL mint, wrapper, mapping. The setup fee is
    /// taken as in `begin` (an EVM caller sends it with the call).
    /// @param originNetwork The network the token is native to (never this chain's own).
    /// @param originToken The token's address there.
    /// @param name_ The origin's name, as the origin's metadata has it.
    /// @param symbol_ The origin's symbol.
    /// @param originDecimals The origin's decimals d.
    /// @param mintSalt The salt of the SPL mint (see the contract's NatSpec): any value, a fresh random
    /// one per call; a call that reverts because the mint address is taken is retried with another.
    function setup(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        bytes32 mintSalt
    ) external payable returns (address adapter) {
        adapter = _begin(originNetwork, originToken, name_, symbol_, originDecimals, mintSalt);
        _takeEvmFee(originNetwork, originToken);
        _finish(originNetwork, originToken);
    }

    /// @notice The first half of `setup`: the first-claim check (the full guard is `finish`'s), the adapter and
    /// its SPL mint, and the setup fee. A pending setup older than `pendingExpiry` that the owner did not begin is
    /// replaced in the same call (`Cancelled`); any other pending setup reverts with `SetupPending`, and a token this
    /// factory already set up with `AlreadyMapped`. For a chain where the mint and the wrapper cannot share one
    /// transaction . Open to anyone while `openSetup` is on, and only after a first claim
    /// (the bridge maps the token; the owner is exempt from both). An EVM caller sends exactly `setupFeeUsdc` in `msg.value` (nothing when the
    /// fee is 0 or has been paid for this token); a Solana caller uses `beginFromSolana`.
    function begin(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        bytes32 mintSalt
    ) external payable returns (address adapter) {
        adapter = _begin(originNetwork, originToken, name_, symbol_, originDecimals, mintSalt);
        _takeEvmFee(originNetwork, originToken);
    }

    /// @notice `begin` for a caller that is a Solana wallet, which pays the fee in SOL. `solanaWallet` is the
    /// caller's Solana public key: the EVM address Rome derives from it (the last 20 bytes of its keccak256) must be
    /// `msg.sender`, so nobody can name another wallet as the payer (`NotTheCaller`). The check is made even when
    /// the fee is 0, so an EVM caller cannot use this path to skip `setupFeeUsdc`. Not payable: a Solana caller
    /// pays in SOL, never in the native coin.
    function beginFromSolana(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        bytes32 mintSalt,
        bytes32 solanaWallet
    ) external returns (address adapter) {
        if (address(uint160(uint256(keccak256(abi.encodePacked(solanaWallet))))) != msg.sender) {
            revert NotTheCaller();
        }
        adapter = _begin(originNetwork, originToken, name_, symbol_, originDecimals, mintSalt);
        _takeSolanaFee(originNetwork, originToken, solanaWallet);
    }

    /// @notice The second half: the wrapper, the binding and the mapping. Open to anyone while `openSetup` is on
    /// (anyone may finish a begun setup); the values were fixed by `begin` and are checked here: the token is unmapped or on
    /// the bridge's own default ERC-20, with that ERC-20's name, symbol and decimals (`begin` checks only that a first
    /// claim happened). It
    /// takes no fee and makes no metadata: that is the step `metadata`, called alone between `begin` and `finish`.
    /// A setup the owner began with `ownerBegin` is finished by the owner only. A wrapper already registered
    /// for the mint is adopted when it is of the cached kind with the adapter's decimals.
    function finish(uint32 originNetwork, address originToken) external returns (address adapter) {
        // Never the pending ETH adapter, which `finishEth` completes.
        _checkOrigin(originNetwork, originToken);
        _requireOpen(tokenKey(originNetwork, originToken));
        return _finish(originNetwork, originToken);
    }

    /// @notice The mint's Metaplex metadata (its name in a wallet), made once, as a step of its own: called
    /// alone between `begin` and `finish`. It cannot be part of either. A raw CPI runs only in an atomic
    /// transaction on Rome, so it cannot sit in `finish`, whose wrapper deploy is iterative; and an atomic
    /// transaction may allocate 10,240 bytes at most, so it cannot sit in `begin`, which already allocates
    /// the adapter's code. The one-transaction paths (`setup`, `ownerSetup`, `setupEth`) make none; this step
    /// also names an adapter that is already set up and has no metadata yet. A repeat reverts (`AlreadySet`).
    /// It makes the name here, in the factory, and hands the adapter the data: the name is the origin's cut to 25
    /// bytes and " (Rome)", the symbol the origin's cut to 10 bytes, the uri `uriBase` and the adapter's address
    /// (empty with no base). Open to anyone while `openSetup` is on; the pending adapter is named first, else the one
    /// the token is mapped to.
    function metadata(uint32 originNetwork, address originToken) external returns (address adapter) {
        _checkOrigin(originNetwork, originToken);
        bytes32 key = tokenKey(originNetwork, originToken);
        _requireOpen(key);
        return _metadata(key);
    }

    /// @notice `metadata` for ETH's adapter (the key of origin network 0 and token address zero).
    function metadataEth() external onlyOwner returns (address adapter) {
        return _metadata(tokenKey(0, address(0)));
    }

    /// @notice Clears a pending setup, so that `begin` can start again. The owner may at any time; anyone else only
    /// once the setup is older than `pendingExpiry` (`NotExpired`), so a stranger's stuck record never blocks a token
    /// for long. Only the owner clears one begun with `ownerBegin`, or the pending ETH setup (origin network 0,
    /// token address zero). The orphaned adapter's mint stays on Solana and is never used. A setup that cannot
    /// finish (`finish` reverted with `MetadataMismatch`, `AlreadyMapped`, `SymbolsTaken` or `ForeignWrapperRefused`)
    /// is cleared here. The setup fee is not refunded, and the token pays it once: its next `begin` pays nothing.
    function cancel(uint32 originNetwork, address originToken) external {
        bytes32 key = tokenKey(originNetwork, originToken);
        address adapter = pending[key];
        if (adapter == address(0)) revert NothingPending();
        if (msg.sender != owner) {
            if (pendingOverride[key]) revert OnlyOwner();
            uint256 expiresAt = pendingSince[key] + pendingExpiry;
            if (block.timestamp < expiresAt) revert NotExpired(expiresAt);
        }
        _clearPending(key);
        emit Cancelled(originNetwork, originToken, adapter);
    }

    // ----- the owner -----

    /// @notice The override of the guard: a fresh adapter for a token that is already mapped (a bad
    /// setup, or a token to move to a new adapter), with no cap and no metadata check. The old adapter
    /// stays known; retire it with `removeLegacySovereignToken` once holders have moved.
    /// @param originDecimals The origin's decimals d (what the exit leaf carries).
    /// @param splDecimals The SPL mint's decimals m, at most min(d, 9). The owner picks less than
    /// min(d, 9) for a token whose supply on Rome can pass u64; the adapter refuses more.
    /// @param wrapperSymbol The symbol of Rome's wrapper, or empty for the automatic one (a taken
    /// symbol is how a third party can block the automatic ones).
    /// @param mintSalt The salt of the SPL mint, as in `setup`.
    function ownerSetup(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        uint8 splDecimals,
        string calldata wrapperSymbol,
        bytes32 mintSalt
    ) external onlyOwner returns (address adapter) {
        _checkOrigin(originNetwork, originToken);
        bytes32 key = tokenKey(originNetwork, originToken);
        _clearPending(key);
        adapter = _deploy(name_, symbol_, originDecimals, splDecimals, mintSalt);
        _bindAndMap(originNetwork, originToken, key, adapter, wrapperSymbol);
    }

    /// @notice The first half of `ownerSetup`, for the chain where the mint and the wrapper cannot share
    /// a transaction . It skips the guard, the cap and the metadata
    /// check; the existing `finish` completes it and skips the guard for it too, so a token that is
    /// already mapped (or a pending setup a third party has blocked) is replaced in two transactions.
    /// A stale pending record is replaced. `splDecimals` is as in `ownerSetup`.
    function ownerBegin(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        uint8 splDecimals,
        string calldata wrapperSymbol,
        bytes32 mintSalt
    ) external onlyOwner returns (address adapter) {
        _checkOrigin(originNetwork, originToken);
        bytes32 key = tokenKey(originNetwork, originToken);
        _clearPending(key);
        adapter = _deploy(name_, symbol_, originDecimals, splDecimals, mintSalt);
        pending[key] = adapter;
        pendingOverride[key] = true;
        pendingWrapperSymbol[key] = wrapperSymbol;
        emit Begun(originNetwork, originToken, adapter, msg.sender);
    }

    /// @notice Sets ETH up as SPL in one transaction: an 18-decimal adapter (9 SPL
    /// decimals) the bridge uses as its WETH. Old WETH cannot migrate, so on a chain with WETH holders
    /// return them first: while the current WETH has supply this reverts (`OldWethHasSupply`). A pending ETH setup is replaced. A second ETH setup is refused
    /// (`EthAlreadySetUp`) unless `replace` is true, and `replace=true` goes through only once the first ETH
    /// adapter's circulating supply is zero (`OldWethHasSupply` otherwise): no stranding.
    /// @param wrapperSymbol The symbol of Rome's wrapper, or empty for the automatic one.
    /// @param mintSalt The salt of the SPL mint, as in `setup`.
    /// @param replace Set up ETH again although an ETH adapter is already set up.
    function setupEth(string calldata wrapperSymbol, bytes32 mintSalt, bool replace)
        external
        onlyOwner
        returns (address adapter)
    {
        adapter = _beginEth(wrapperSymbol, mintSalt, replace);
        _finishEth();
    }

    /// @notice The first half of `setupEth`, for the chain where the mint and the wrapper cannot share a
    /// transaction . Leaves a pending ETH adapter (under the key of
    /// origin network 0 and token address zero); `finishEth` completes it. A stale one is replaced.
    function ownerBeginEth(string calldata wrapperSymbol, bytes32 mintSalt, bool replace)
        external
        onlyOwner
        returns (address adapter)
    {
        return _beginEth(wrapperSymbol, mintSalt, replace);
    }

    /// @notice The second half: Rome's wrapper, the binding, and the bridge's WETH set to the adapter
    /// (mintable). Reverts with `OldWethHasSupply` while the bridge's current WETH has supply, checked here and
    /// not only before `ownerBeginEth`, as a claim may land in between.
    function finishEth() external onlyOwner returns (address adapter) {
        return _finishEth();
    }

    function setOpenSetup(bool open) external onlyOwner {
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

    /// @notice The fee an EVM caller pays in `begin`, in Rome's native coin (wei, 18 decimals). At most
    /// `MAX_SETUP_FEE_USDC`; above 0 needs `feeRecipient`. The caller picks the path (a Solana wallet may also call
    /// `begin` and pay this): set both fees together, each at the same value in its own coin, or a fee set in one coin
    /// only can be skipped through the other path.
    function setSetupFeeUsdc(uint256 wei_) external onlyOwner {
        if (wei_ > MAX_SETUP_FEE_USDC) revert AboveCap();
        if (wei_ != 0 && feeRecipient == address(0)) revert FeeRecipientMissing();
        setupFeeUsdc = wei_;
        emit SetupFeeUsdcSet(wei_);
    }

    /// @notice The fee a Solana caller pays in `beginFromSolana`, in lamports. At most `MAX_SETUP_FEE_LAMPORTS`;
    /// above 0 needs `feeRecipientSolana`. The caller picks the path: set both fees together, each at the same value in
    /// its own coin, or a fee set in one coin only can be skipped through the other path.
    function setSetupFeeLamports(uint64 lamports) external onlyOwner {
        if (lamports > MAX_SETUP_FEE_LAMPORTS) revert AboveCap();
        if (lamports != 0 && feeRecipientSolana == bytes32(0)) revert FeeRecipientMissing();
        setupFeeLamports = lamports;
        emit SetupFeeLamportsSet(lamports);
    }

    function setFeeRecipient(address recipient) external onlyOwner {
        if (recipient == address(0)) revert ZeroAddress();
        feeRecipient = recipient;
        emit FeeRecipientSet(recipient);
    }

    /// @notice The Solana account of the SOL fee. Not zero (the zero key is the System Program).
    function setFeeRecipientSolana(bytes32 recipient) external onlyOwner {
        if (recipient == bytes32(0)) revert ZeroAddress();
        feeRecipientSolana = recipient;
        emit FeeRecipientSolanaSet(recipient);
    }

    /// @notice How long a begun setup waits before anyone may cancel it, at most `MAX_PENDING_EXPIRY`.
    function setPendingExpiry(uint256 seconds_) external onlyOwner {
        if (seconds_ > MAX_PENDING_EXPIRY) revert AboveCap();
        pendingExpiry = seconds_;
        emit PendingExpirySet(seconds_);
    }

    /// @notice The base of the metadata `uri`. With the adapter's address (42 bytes) it must fit 200 bytes.
    /// Empty: no `uri`. Tokens already named keep the `uri` they were made with.
    function setUriBase(string calldata base) external onlyOwner {
        if (bytes(base).length + URI_ADDRESS_BYTES > MAX_URI_BYTES) revert UriTooLong();
        uriBase = base;
        emit UriBaseSet(base);
    }

    /// @notice Sends the native coin booked as setup fees to `feeRecipient`. Anyone may call it: the coin goes only
    /// to the owner's recipient.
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

    // ----- pass-throughs for the bridge-manager role, owner only -----

    /// @notice A hand mapping, with no guard.
    function setSovereignTokens(
        uint32[] calldata originNetworks,
        address[] calldata originTokens,
        address[] calldata sovereignTokens,
        bool[] calldata isNotMintable
    ) external onlyOwner {
        bridge.setMultipleSovereignTokenAddress(originNetworks, originTokens, sovereignTokens, isNotMintable);
    }

    function removeLegacySovereignToken(address legacySovereignToken) external onlyOwner {
        bridge.removeLegacySovereignTokenAddress(legacySovereignToken);
    }

    function setSovereignWETH(address sovereignWETH, bool isNotMintable) external onlyOwner {
        bridge.setSovereignWETHAddress(sovereignWETH, isNotMintable);
    }

    function deployWrappedTokenAndRemap(uint32 originNetwork, address originToken, bool isNotMintable)
        external
        onlyOwner
    {
        bridge.deployWrappedTokenAndRemap(originNetwork, originToken, isNotMintable);
    }

    /// @notice Hands the role to `newManager` (no accept step on the bridge): the role goes back in one
    /// call. After it this factory can no longer map anything.
    function setBridgeManager(address newManager) external onlyOwner {
        bridge.setBridgeManager(newManager);
    }

    // ----- views -----

    function tokenKey(uint32 originNetwork, address originToken) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(originNetwork, originToken));
    }

    // ----- internals -----

    function _begin(
        uint32 originNetwork,
        address originToken,
        string calldata name_,
        string calldata symbol_,
        uint8 originDecimals,
        bytes32 mintSalt
    ) internal returns (address adapter) {
        if (!openSetup && msg.sender != owner) revert SetupClosed();
        _checkOrigin(originNetwork, originToken);
        bytes32 key = tokenKey(originNetwork, originToken);
        _releaseStale(originNetwork, originToken, key);
        // Only the cheap check is made here: that a first claim has happened, one read of the bridge's mapping
        // of the token (the default ERC-20 is mapped by the claim that builds it). The full guard (the mapping is
        // the bridge's own default ERC-20, and its name, symbol and decimals are the ones given) costs about 1.1M
        // compute units on Rome, which with the adapter and the mint does not fit one atomic transaction, so it runs
        // in `finish`, which is iterative and repeats it for every setup it did not begin as the owner. A begin that
        // would fail it is not refused here: it pays the setup fee, its `finish` reverts, and anyone may `cancel` it
        // once it is older than `pendingExpiry`.
        if (msg.sender != owner && bridge.tokenInfoToWrappedToken(key) == address(0)) revert NotClaimedYet();
        // A token this factory has already set up is refused here too, from its own storage (no bridge read).
        if (adapterOf[key] != address(0)) revert AlreadyMapped(adapterOf[key]);

        adapter = _deploy(name_, symbol_, originDecimals, originDecimals < 9 ? originDecimals : 9, mintSalt);
        pending[key] = adapter;
        pendingSince[key] = block.timestamp;
        emit Begun(originNetwork, originToken, adapter, msg.sender);
    }

    /// @dev A pending setup does not stop a new `begin` of the same token once it is stale: older than `pendingExpiry`
    /// and not begun by the owner, it is cleared here, as `cancel` would, and the new one goes ahead, so nobody has to
    /// win a race between `cancel` and `begin`. A setup that is not stale, or the owner's, reverts with `SetupPending`. The stale setup's fee, if one was taken, stays booked and the token stays paid: the new `begin` pays nothing, as after `cancel`.
    function _releaseStale(uint32 originNetwork, address originToken, bytes32 key) internal {
        address stuck = pending[key];
        if (stuck == address(0)) return;
        if (pendingOverride[key] || block.timestamp < pendingSince[key] + pendingExpiry) revert SetupPending(stuck);
        _clearPending(key);
        emit Cancelled(originNetwork, originToken, stuck);
    }

    /// @dev The setup fee of an EVM caller: exactly what is due, in `msg.value`. A token that has paid owes nothing,
    /// and a value sent with nothing due is refused, so no coin is stranded here by mistake.
    function _takeEvmFee(uint32 originNetwork, address originToken) internal {
        bytes32 key = tokenKey(originNetwork, originToken);
        uint256 due = setupFeePaid[key] ? 0 : setupFeeUsdc;
        if (msg.value != due) revert WrongSetupFee(due, msg.value);
        if (due == 0) return;
        setupFeePaid[key] = true;
        bookedFees += due;
        emit SetupFeeTaken(msg.sender, originNetwork, originToken, due, 0);
    }

    /// @dev The setup fee of a Solana caller: `setupFeeLamports` from the wallet to `feeRecipientSolana`, a System
    /// Program transfer through the CPI precompile with the wallet as the signer and the payer (the same call
    /// a probe proved). The caller is the wallet's owner (checked by the caller of this function).
    /// A plain CALL; a revert of the precompile (an underfunded wallet, a recipient below the rent-exempt
    /// minimum) is passed on and undoes the whole `begin`.
    function _takeSolanaFee(uint32 originNetwork, address originToken, bytes32 wallet) internal {
        bytes32 key = tokenKey(originNetwork, originToken);
        uint64 lamports = setupFeeLamports;
        if (setupFeePaid[key] || lamports == 0) return;
        setupFeePaid[key] = true;
        // A low-level call to an address with no code succeeds without doing anything: refuse it, or the fee is free.
        if (CPI_PROGRAM.code.length == 0) revert CpiUnavailable();
        (bool ok, bytes memory ret) = CPI_PROGRAM.call(_transferCall(wallet, lamports));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
        emit SetupFeeTaken(msg.sender, originNetwork, originToken, 0, lamports);
    }

    /// @dev The call data of `ICpi.invoke(System Program, [wallet (signer, writable), feeRecipientSolana (writable)],
    /// Transfer(lamports))`, written out by hand in the ABI's layout (a test compares it with the ABI encoder's, which
    /// for an array of structs is about a kilobyte of code): the selector; the program, the zero key; the offset of the
    /// accounts (0x60) and of the data (0x140); the accounts, two of three words (pubkey, is_signer, is_writable), after
    /// their count; the data, after its length (12), padded to a whole word.
    function _transferCall(bytes32 wallet, uint64 lamports) private view returns (bytes memory) {
        bytes memory head =
            abi.encodePacked(ICpi.invoke.selector, bytes32(0), uint256(0x60), uint256(0x140), uint256(2));
        bytes memory accounts =
            abi.encodePacked(wallet, uint256(1), uint256(1), feeRecipientSolana, uint256(0), uint256(1));
        return bytes.concat(head, accounts, abi.encodePacked(uint256(12), SYSTEM_TRANSFER, _le64(lamports), bytes20(0)));
    }

    /// @dev The System Program's Transfer instruction: index 2 as a u32 little endian, then the lamports as a u64
    /// little endian.
    bytes4 internal constant SYSTEM_TRANSFER = 0x02000000;

    function _le64(uint64 v) private pure returns (bytes8 out) {
        uint64 r;
        for (uint256 i; i < 8; ++i) {
            r = (r << 8) | ((v >> (8 * i)) & 0xff);
        }
        out = bytes8(r);
    }

    /// @dev A step open to anyone while `openSetup` is on; the owner always. A pending setup the owner began with
    /// `ownerBegin` is the owner's to finish and name.
    function _requireOpen(bytes32 key) internal view {
        if (msg.sender == owner) return;
        if (!openSetup) revert SetupClosed();
        if (pendingOverride[key]) revert OnlyOwner();
    }

    function _beginEth(string calldata wrapperSymbol, bytes32 mintSalt, bool replace)
        internal
        returns (address adapter)
    {
        bytes32 key = tokenKey(0, address(0));
        if (!replace && adapterOf[key] != address(0)) revert EthAlreadySetUp(adapterOf[key]);
        _clearPending(key);
        adapter = _deploy("Ether", "ETH", 18, 9, mintSalt);
        pending[key] = adapter;
        pendingOverride[key] = true;
        pendingWrapperSymbol[key] = wrapperSymbol;
        emit Begun(0, address(0), adapter, msg.sender);
    }

    function _finishEth() internal returns (address adapter) {
        bytes32 key = tokenKey(0, address(0));
        adapter = pending[key];
        if (adapter == address(0)) revert NothingPending();
        // The condition `deploy --eth` checks early, enforced here in the same transaction as the replacement: an
        // ETH claim that lands between that check and this call cannot strand the old WETH's holders.
        _requireNoWethSupply();
        string memory wrapperSymbol = pendingWrapperSymbol[key];
        _clearPending(key);
        address wrapper = _wrapperOf(adapter, wrapperSymbol);
        adapterOf[key] = adapter;
        bridge.setSovereignWETHAddress(adapter, false);
        emit SetUp(0, address(0), adapter, wrapper);
    }

    /// @dev Reverts when the bridge's current WETH token has supply: the new ETH adapter cannot serve it (no ETH
    /// redemption path, no legacy migration), so replacing the token would strand its holders. No WETH set, or one
    /// with no code, has no supply. Both reads are made, `circulating` (an ETH adapter has no `totalSupply`, and
    /// one made by an earlier factory is not in this factory's `isAdapter`) and `totalSupply` (a plain ERC-20):
    /// a token that answers one of them with a non-zero number has supply whatever the other says (a custom WETH
    /// can answer `circulating == 0` and `totalSupply > 0`), and the `circulating` number is the one reported
    /// when both are non-zero. A token that answers neither is not guessed at: this reverts, and the owner decides
    /// by hand (`setSovereignWETH`).
    function _requireNoWethSupply() internal view {
        address weth = bridge.WETHToken();
        if (weth == address(0) || weth.code.length == 0) return;
        (bool okCirculating, uint256 circulating) = _readUint(weth, SplAdapter.circulating.selector);
        (bool okTotal, uint256 total) = _readUint(weth, ITotalSupply.totalSupply.selector);
        if (!okCirculating && !okTotal) revert WethSupplyUnreadable(weth);
        if (circulating != 0) revert OldWethHasSupply(weth, circulating);
        if (total != 0) revert OldWethHasSupply(weth, total);
    }

    /// @dev A no-argument uint256 view as a low-level staticcall: `ok` only when the call succeeds and returns
    /// exactly 32 bytes.
    function _readUint(address target, bytes4 selector) private view returns (bool ok, uint256 value) {
        bytes memory ret;
        (ok, ret) = target.staticcall(abi.encodeWithSelector(selector));
        if (!ok || ret.length != 32) return (false, 0);
        value = abi.decode(ret, (uint256));
    }

    function _finish(uint32 originNetwork, address originToken) internal returns (address adapter) {
        bytes32 key = tokenKey(originNetwork, originToken);
        adapter = pending[key];
        if (adapter == address(0)) revert NothingPending();
        if (!pendingOverride[key]) {
            SplAdapter a = SplAdapter(adapter);
            _checkGuard(originNetwork, originToken, key, a.name(), a.symbol(), a.decimals());
        }
        string memory wrapperSymbol = pendingWrapperSymbol[key];
        _clearPending(key);
        _bindAndMap(originNetwork, originToken, key, adapter, wrapperSymbol);
    }

    function _metadata(bytes32 key) internal returns (address adapter) {
        adapter = pending[key];
        if (adapter == address(0)) adapter = adapterOf[key];
        if (adapter == address(0)) revert NothingPending();
        SplAdapter a = SplAdapter(adapter);
        string memory metaName = MplMetadataRef.romeName(a.name());
        string memory metaSymbol = RoSymbol.romeSymbol(a.symbol());
        a.createMetadata(
            metadataRentLamports,
            MplMetadataRef.metadataPda(a.mintId()),
            MplMetadata.createData(metaName, metaSymbol, _uri(adapter), METADATA_IS_MUTABLE)
        );
        emit MetadataMade(adapter, metaName, metaSymbol);
    }

    /// @dev The metadata `uri`: the owner's base and the adapter's address, or empty with no base.
    function _uri(address adapter) internal view returns (string memory) {
        if (bytes(uriBase).length == 0) return "";
        return string.concat(uriBase, "0x", MplMetadata.hexAddress(adapter));
    }

    function _clearPending(bytes32 key) internal {
        delete pendingSince[key];
        delete pending[key];
        delete pendingOverride[key];
        delete pendingWrapperSymbol[key];
    }

    /// @dev The adapter and its SPL mint. Set up in one transaction, `begin` leaves the pending record.
    function _deploy(
        string memory name_,
        string memory symbol_,
        uint8 originDecimals,
        uint8 splDecimals,
        bytes32 mintSalt
    ) internal returns (address adapter) {
        SplAdapter a = new SplAdapter(address(bridge), name_, symbol_, originDecimals, splDecimals);
        a.createMint(mintSalt, mintRentLamports);
        adapter = address(a);
    }

    /// @dev Rome's wrapper of the adapter's mint, bound to the adapter, and the adapter registered. Rome's
    /// factory has no caller check and the adapter's `mintId` is public, so a third party may already
    /// have registered a wrapper for the mint, with a name and symbol of its own choosing, which are
    /// immutable. Every path adopts it if it is of the cached kind and has the mint's decimals (`bind` checks its
    /// `mint_id`); one of another kind or decimals is refused with `ForeignWrapperRefused`, and the owner decides
    /// (a pending setup is cleared with `cancel`).
    function _wrapperOf(address adapter, string memory wrapperSymbol) internal returns (address wrapper) {
        SplAdapter a = SplAdapter(adapter);
        bytes32 mint_ = a.mintId();
        wrapper = romeSplFactory.token_by_mint(mint_);
        if (wrapper != address(0)) {
            if (
                romeSplFactory.wrapper_kind_by_mint(mint_) != WRAPPER_KIND_CACHED
                    || IWrapperDecimals(wrapper).decimals() != a.splDecimals()
            ) revert ForeignWrapperRefused(wrapper);
            emit WrapperAdopted(adapter, wrapper);
        } else {
            string memory sym = bytes(wrapperSymbol).length != 0 ? wrapperSymbol : _wrapperSymbol(a.symbol());
            wrapper = romeSplFactory.add_spl_token_no_metadata(mint_, a.name(), sym);
        }
        a.bind(wrapper);
        isAdapter[adapter] = true;
        adapterCount += 1;
    }

    function _bindAndMap(
        uint32 originNetwork,
        address originToken,
        bytes32 key,
        address adapter,
        string memory wrapperSymbol
    ) internal {
        address wrapper = _wrapperOf(adapter, wrapperSymbol);
        adapterOf[key] = adapter;

        uint32[] memory networks = new uint32[](1);
        address[] memory originTokens = new address[](1);
        address[] memory adapters = new address[](1);
        bool[] memory notMintable = new bool[](1);
        networks[0] = originNetwork;
        originTokens[0] = originToken;
        adapters[0] = adapter;
        bridge.setMultipleSovereignTokenAddress(networks, originTokens, adapters, notMintable);
        emit SetUp(originNetwork, originToken, adapter, wrapper);
    }

    /// @dev [open: the suffix] Rome's factory refuses a symbol it
    /// already has, and anyone can take one through it. The wrapper's symbol is not the one in the exit
    /// leaf (that is the adapter's), so a taken symbol gets "-<n>", n counting up from the number of
    /// adapters set up before, for at most `MAX_SYMBOL_TRIES` suffixes; the name is unchanged. If all are
    /// taken the setup reverts with `SymbolsTaken` and the owner names one (`ownerSetup`, `ownerBegin`, `setupEth`, `ownerBeginEth`).
    function _wrapperSymbol(string memory symbol_) internal view returns (string memory) {
        if (_symbolFree(symbol_)) return symbol_;
        for (uint256 i = 0; i < MAX_SYMBOL_TRIES; i++) {
            string memory candidate = string.concat(symbol_, "-", _toString(adapterCount + i));
            if (_symbolFree(candidate)) return candidate;
        }
        revert SymbolsTaken();
    }

    function _symbolFree(string memory symbol_) private view returns (bool) {
        return romeSplFactory.token_by_symbol_hash(keccak256(bytes(symbol_))) == address(0);
    }

    function _checkOrigin(uint32 originNetwork, address originToken) internal view {
        if (originToken == address(0)) revert ZeroAddress();
        if (originNetwork == bridge.networkID()) revert InvalidOrigin();
    }

    /// @dev The setup guard: the token is unmapped, or on the bridge's default ERC-20; and where that
    /// ERC-20 exists the values given are its own. Returns what the bridge maps the token to now (zero,
    /// or the default ERC-20).
    function _checkGuard(
        uint32 originNetwork,
        address originToken,
        bytes32 key,
        string memory name_,
        string memory symbol_,
        uint8 originDecimals
    ) internal view returns (address mapped) {
        mapped = _checkGuardState(originNetwork, originToken, key);
        if (mapped != address(0) && mapped.code.length != 0) {
            if (
                keccak256(bytes(_readString(mapped, "name()"))) != keccak256(bytes(name_))
                    || keccak256(bytes(_readString(mapped, "symbol()"))) != keccak256(bytes(symbol_))
                    || _readUint8(mapped) != originDecimals
            ) revert MetadataMismatch();
        }
    }

    function _checkGuardState(uint32 originNetwork, address originToken, bytes32 key)
        internal
        view
        returns (address mapped)
    {
        mapped = bridge.tokenInfoToWrappedToken(key);
        if (mapped != address(0) && mapped != bridge.computeTokenProxyAddress(originNetwork, originToken)) {
            revert AlreadyMapped(mapped);
        }
    }

    function _readString(address token, string memory sig) private view returns (string memory) {
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSignature(sig));
        if (!ok || ret.length < 64) revert MetadataMismatch();
        return abi.decode(ret, (string));
    }

    function _readUint8(address token) private view returns (uint8) {
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSignature("decimals()"));
        if (!ok || ret.length != 32) revert MetadataMismatch();
        return abi.decode(ret, (uint8));
    }

    function _toString(uint256 value) private pure returns (string memory) {
        if (value == 0) return "0";
        uint256 digits;
        for (uint256 v = value; v != 0; v /= 10) {
            digits++;
        }
        bytes memory out = new bytes(digits);
        for (uint256 v = value; v != 0; v /= 10) {
            out[--digits] = bytes1(uint8(48 + (v % 10)));
        }
        return string(out);
    }
}
