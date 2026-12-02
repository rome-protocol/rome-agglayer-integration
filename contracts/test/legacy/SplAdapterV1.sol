// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {IBridgedAsset} from "../../src/interfaces/IBridgedAsset.sol";
import {
    HELPER_PROGRAM,
    SPL_CACHED,
    CPI_PROGRAM,
    IHelperProgram,
    IRomeSplFactoryE1,
    ISplCached,
    ISplWrapper
} from "../../src/interfaces/IRomeSpl.sol";
import {MplMetadata} from "../../src/MplMetadata.sol";

/// @title SplAdapterV1 (frozen: the adapter that the legacy factory v1 deploys; it has no book check)
/// @notice The token an AggLayer bridge on Rome maps a foreign ERC-20 to (shape
/// A). It is backed by a new SPL mint whose only mint authority is this contract, so a Solana user sees
/// the token in Phantom. The bridge claims into it with `mint` and sends out of it with `burn`; nobody
/// else can. It is not an ERC-20 itself: balances and transfers live in Rome's standard cached wrapper
/// of the mint (`wrapper`), which also keeps the user's one SPL delegate.
/// @dev Decimals: the origin token has `d`, the SPL mint has m <= min(d, 9): the factory's own setups use
/// m = min(d, 9), and only the owner picks a smaller m, for a token whose supply on Rome can pass u64
///. `name`, `symbol` and `decimals` answer with the origin's values
/// (d, never m), because the bridge puts them in every exit leaf (`abi.encode(name, symbol, d)`). The
/// bridge books the full claimed value; where m < d the remainder below 10^(d - m) is lost to the
/// recipient on a claim, and a send must be a whole multiple of it. `burn` moves the user's balance into
/// this contract's escrow in the wrapper (Rome has no SPL burn); `mint` pays a user (an account with no
/// code) from that escrow first and mints only the shortfall. So per token `circulating * scale` never
/// exceeds what the bridge has booked.
/// @dev A contract recipient is paid in one place only: `mint` skips the escrow for it and mints the whole
/// amount to the contract's own token account, which is where Rome keeps a contract's SPL when the
/// contract calls the SPL precompile itself. Rome's wrapper does not show that balance for a contract
/// (its `balanceOf` is the contract's escrow ledger in the wrapper), so a contract that receives a claim
/// reads `SplCached.account(to, mint)`, not the wrapper. The same holds for a contract that receives ETH
/// from `claimMessage` once the ETH adapter is the bridge's WETH.
/// @dev The name in a wallet. `createMetadata` makes the mint's Metaplex metadata, once, as the adapter's PDA
///. It is a step of its own, called alone after `finish` (the
/// factory's `metadata`), because Rome runs a raw CPI only in an atomic transaction, and an atomic transaction
/// may grow accounts by 10,240 bytes at most: the adapter's code and its jump table are allocated when `begin`
/// deploys it, so the more code the adapter holds the less room `begin` has. The adapter therefore keeps only
/// a thin create: the factory builds the name, the symbol and the borsh data (`MplMetadata`), and this contract
/// checks that the data is the create instruction, names the six accounts itself (the metadata account, the
/// mint, its PDA three times, the system program) and makes the one CPI. The adapter's own `name` and
/// `symbol` stay the origin's (the exit leaf carries them). The adapter has no function that updates the
/// metadata, so the name is final: the one CPI in this contract is the create in `createMetadata`.
contract SplAdapterV1 is IBridgedAsset {
    address public immutable bridge;
    address public immutable factory;
    /// @notice The origin token's decimals d (what the exit leaf carries).
    uint8 public immutable decimals;
    /// @notice The SPL mint's decimals m, at most min(d, 9).
    uint8 public immutable splDecimals;
    /// @notice 10^(d - m): origin units per SPL unit.
    uint256 public immutable scale;

    string private _name;
    string private _symbol;

    /// @notice The SPL mint; set once by `createMint`.
    bytes32 public mintId;
    /// @notice The salt of the mint account: the mint is `pda_with_salt(address(this), mintSalt)`. The
    /// caller of the factory's setup picks it per call, so a mint address that someone has funded on
    /// Solana beforehand (which makes the program refuse to create it) is retried with another salt.
    bytes32 public mintSalt;
    /// @notice Rome's wrapper of the mint; set once by `bind`.
    address public wrapper;
    /// @notice True once `createMetadata` has made the mint's Metaplex metadata (it can be made once).
    bool public metadataCreated;

    event MintCreated(bytes32 indexed mint, uint8 splDecimals);
    event Bound(address indexed wrapper);
    event Minted(address indexed to, uint256 value, uint256 splAmount);
    event Burned(address indexed account, uint256 value, uint256 splAmount);

    error OnlyBridge();
    error OnlyFactory();
    error AlreadySet();
    error NotSetUp();
    error MintNotCreated();
    error NotACreateInstruction();
    error NotTheOwnMintRegistration();
    error CpiUnavailable();
    error DecimalsTooLarge();
    error ScaleTooLarge(uint8 originDecimals, uint8 splDecimals);
    error SplDecimalsTooLarge(uint8 splDecimals, uint8 max);
    error NotAMultiple(uint256 value, uint256 scale);
    error AmountExceedsU64(uint256 splAmount);
    error TransferFailed();

    modifier onlyBridge() {
        _onlyBridge();
        _;
    }

    function _onlyBridge() private view {
        if (msg.sender != bridge) revert OnlyBridge();
    }

    modifier onlyFactory() {
        _onlyFactory();
        _;
    }

    function _onlyFactory() private view {
        if (msg.sender != factory) revert OnlyFactory();
    }

    /// @dev The deployer is the factory. 10^(d - m) must fit in 256 bits, so d is at most 86. `splDecimals_`
    /// is m, at most min(d, 9): an SPL mint above 9 decimals overflows u64 at a small supply.
    constructor(address bridge_, string memory name_, string memory symbol_, uint8 originDecimals, uint8 splDecimals_) {
        if (originDecimals > 86) revert DecimalsTooLarge();
        uint8 max = originDecimals < 9 ? originDecimals : 9;
        if (splDecimals_ > max) revert SplDecimalsTooLarge(splDecimals_, max);
        // 10^(d - m) must fit in 256 bits: at most 10^77. Only the owner can pick an m small enough to break it.
        if (originDecimals - splDecimals_ > 77) revert ScaleTooLarge(originDecimals, splDecimals_);
        bridge = bridge_;
        factory = msg.sender;
        _name = name_;
        _symbol = symbol_;
        decimals = originDecimals;
        splDecimals = splDecimals_;
        scale = 10 ** (originDecimals - splDecimals_);
    }

    function name() external view returns (string memory) {
        return _name;
    }

    function symbol() external view returns (string memory) {
        return _symbol;
    }

    // ----- setup, by the factory -----

    /// @notice Creates the SPL mint: splDecimals, this contract's PDA as the mint authority, no freeze
    /// authority. The adapter itself makes both calls as a plain CALL, so Rome's program sees the
    /// adapter as the caller: the mint is `pda_with_salt(adapter, salt)` (the stored `mintId`), its rent
    /// comes out of the adapter's PDA, and the mint authority is that PDA, which the adapter derives from
    /// its own address. It must not be a DELEGATECALL: the program would then take the outer caller as the
    /// creator, and the mint would sit at that caller's salted PDA, not at `mintId`.
    /// The PDA is first funded with `rentLamports`, through the sender's gas: the factory passes the
    /// rent-exempt minimum of an 82-byte mint account (its owner can change the value if the rent does).
    /// The mint's Metaplex metadata is not made here (`createMetadata` makes it, in a step of its own).
    /// @param salt The mint's salt, chosen per setup (see `mintSalt`).
    /// @param rentLamports What to fund the PDA with before the mint is created.
    function createMint(bytes32 salt, uint64 rentLamports) external onlyFactory {
        if (mintId != bytes32(0)) revert AlreadySet();
        bytes32 id = IHelperProgram(HELPER_PROGRAM).pda_with_salt(address(this), salt);
        bytes32 authority = _fundPda(rentLamports);
        IHelperProgram(HELPER_PROGRAM).create_and_init_mint(splDecimals, authority, false, bytes32(0), salt);
        mintId = id;
        mintSalt = salt;
        emit MintCreated(id, splDecimals);
    }

    /// @notice Registers this adapter's own mint in the wrapper factory: the wrapper factory's `add_spl_token_by_authority`, which only the mint's own
    /// authority may call, so this contract, a plain CALL, is the only one that can name its mint there, and the wrapper factory turns the origin's
    /// name into "<name> (Rome)" and its symbol into the origin's own symbol cut to 10 bytes itself. The factory builds the call data (the strings' encoding
    /// would not fit the adapter's size ceiling, as for `createMetadata`); this contract checks that it is that one call and that
    /// its mint is its own `mintId`, makes it, and returns the wrapper the wrapper factory made (a revert of the wrapper factory's is passed on as it came; a second
    /// registration reverts in the wrapper factory).
    function registerWrapper(address e1, bytes calldata data) external onlyFactory returns (address w) {
        bytes32 mint_ = mintId;
        bytes4 want = IRomeSplFactoryE1.add_spl_token_by_authority.selector;
        bool bad;
        assembly ("memory-safe") {
            bad := or(
                or(lt(data.length, 36), iszero(eq(shr(224, calldataload(data.offset)), shr(224, want)))),
                or(iszero(mint_), iszero(eq(calldataload(add(data.offset, 4)), mint_)))
            )
        }
        if (bad) revert NotTheOwnMintRegistration();
        bool ok;
        assembly ("memory-safe") {
            let m := mload(0x40)
            calldatacopy(m, data.offset, data.length)
            ok := call(gas(), e1, 0, m, data.length, 0, 32)
            w := mload(0)
        }
        if (!ok) _bubble();
    }

    /// @notice Binds Rome's wrapper of the mint. It must be the wrapper of this adapter's own mint.
    function bind(address wrapper_) external onlyFactory {
        if (wrapper != address(0)) revert AlreadySet();
        if (mintId == bytes32(0) || ISplWrapper(wrapper_).mint_id() != mintId) revert NotSetUp();
        wrapper = wrapper_;
        emit Bound(wrapper_);
    }

    /// @notice Makes the mint's Metaplex metadata, once: `CreateMetadataAccountV3` through the CPI precompile, as
    /// a plain CALL, so the precompile signs as this contract's own PDA, which the account list names as mint
    /// authority, payer and update authority. Never a DELEGATECALL: the precompile refuses the bare authority
    /// there. The PDA is first funded with `metadataRentLamports` through the sender's gas, like the mint's.
    /// The CPI is made here and nowhere else, and nothing in this contract updates the metadata afterwards.
    /// The factory calls it as a step of its own, after `createMint`, and builds `data` (name, symbol, uri,
    /// built in `MplMetadata`); `metadata` must be the metadata account of the mint, which Metaplex checks.
    /// Only the create instruction passes, and only once, so the factory cannot use this call for any other
    /// instruction signed by the PDA.
    /// @param metadataRentLamports All the program takes from the payer: rent(607) + 10,000,000 (the account's
    /// rent and the fixed create fee), exactly, since dust left in the PDA fails the call.
    /// @param metadata The metadata account of the mint (`MplMetadata.metadataPda`).
    /// @param data The borsh data of `CreateMetadataAccountV3` (`MplMetadata.createData`).
    function createMetadata(uint64 metadataRentLamports, bytes32 metadata, bytes calldata data) external onlyFactory {
        if (mintId == bytes32(0)) revert MintNotCreated();
        if (metadataCreated) revert AlreadySet();
        if (data.length == 0 || uint8(data[0]) != MplMetadata.CREATE_METADATA_ACCOUNT_V3) {
            revert NotACreateInstruction();
        }
        metadataCreated = true;
        bytes32 authority = _fundPda(metadataRentLamports);
        // A low-level call to an address with no code succeeds without doing anything; a high-level one would refuse.
        if (CPI_PROGRAM.code.length == 0) revert CpiUnavailable();
        (bool ok,) = CPI_PROGRAM.call(MplMetadata.invokeCalldata(metadata, mintId, authority, data));
        if (!ok) _bubble();
    }

    /// @dev The revert of the last call, as it came.
    function _bubble() private pure {
        assembly ("memory-safe") {
            let m := mload(0x40)
            returndatacopy(m, 0, returndatasize())
            revert(m, returndatasize())
        }
    }

    /// @dev This contract's PDA, after the sender's gas has paid `lamports` into it.
    function _fundPda(uint64 lamports) private returns (bytes32 authority) {
        authority = IHelperProgram(HELPER_PROGRAM).pda(address(this));
        IHelperProgram(HELPER_PROGRAM).swap_gas_to_lamports(lamports);
    }

    // ----- the bridge's two calls -----

    /// @notice A claim: gives `to` the SPL amount of `value`. For a user (no code) it pays from the escrow
    /// first, then creates the token account (the wrapper's public `ensure_token_account`) and mints the
    /// shortfall. For a contract it mints the whole amount to the contract's own token account, never from
    /// the escrow, so a contract's balance is in one place (see the contract's NatSpec).
    /// @dev A claim whose SPL amount is below one unit mints nothing and does not revert; the bridge
    /// has booked the full `value`. A claim above u64 reverts and waits for the owner to set the token
    /// up by hand with fewer SPL decimals (`SplAdapterFactory.ownerSetup`).
    function mint(address to, uint256 value) external onlyBridge {
        ISplWrapper w = _wrapper();
        uint256 amount = value / scale;
        if (amount == 0) {
            emit Minted(to, value, 0);
            return;
        }
        if (amount > type(uint64).max) revert AmountExceedsU64(amount);

        uint256 fromEscrow;
        if (to.code.length == 0) {
            uint256 held = w.balanceOf(address(this));
            fromEscrow = held < amount ? held : amount;
            if (fromEscrow != 0 && !w.transfer(to, fromEscrow)) revert TransferFailed();
        }

        uint256 shortfall = amount - fromEscrow;
        if (shortfall != 0) {
            w.ensure_token_account(to);
            ISplCached(SPL_CACHED).mint(to, shortfall, mintId);
        }
        emit Minted(to, value, amount);
    }

    /// @notice A send: moves the SPL amount of `value` from `account` into the escrow. `account` must
    /// have approved this adapter on the wrapper. `value` must be a whole multiple of `scale`.
    function burn(address account, uint256 value) external onlyBridge {
        ISplWrapper w = _wrapper();
        if (value % scale != 0) revert NotAMultiple(value, scale);
        uint256 amount = value / scale;
        if (amount != 0 && !w.transferFrom(account, address(this), amount)) revert TransferFailed();
        emit Burned(account, value, amount);
    }

    // ----- views for the invariant -----

    /// @notice SPL held in this adapter's escrow in the wrapper.
    function escrow() public view returns (uint256) {
        return _wrapper().balanceOf(address(this));
    }

    /// @notice SPL held outside the escrow: supply minus escrow. `circulating * scale` never exceeds
    /// the amount the bridge has booked for the token.
    function circulating() external view returns (uint256) {
        return _wrapper().totalSupply() - escrow();
    }

    function _wrapper() internal view returns (ISplWrapper) {
        address w = wrapper;
        if (w == address(0)) revert NotSetUp();
        return ISplWrapper(w);
    }
}
