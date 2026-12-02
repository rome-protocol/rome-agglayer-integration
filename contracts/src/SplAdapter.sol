// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {IBridgedAsset} from "./interfaces/IBridgedAsset.sol";
import {IAssetBook} from "./interfaces/IAssetBook.sol";
import {
    HELPER_PROGRAM,
    SPL_CACHED,
    CPI_PROGRAM,
    IHelperProgram,
    IRomeSplFactoryE1,
    ISplCached,
    ISplWrapper
} from "./interfaces/IRomeSpl.sol";
import {MplMetadata} from "./MplMetadata.sol";
import {SplPassThrough} from "./SplPassThrough.sol";

/// @notice The token the bridge maps a foreign ERC-20 to; an SPL mint only this contract mints.
/// @dev Not an ERC-20: balances live in Rome's wrapper of the mint.
/// `circulating() * scale` never exceeds what the bridge booked.
contract SplAdapter is IBridgedAsset {
    address public immutable bridge;
    address public immutable factory;
    address public immutable book;
    /// @notice The origin token's decimals d, what the exit leaf carries.
    uint8 public immutable decimals;
    /// @notice The SPL mint's decimals m, at most min(d, 9).
    uint8 public immutable splDecimals;
    /// @notice 10^(d - m): origin units per SPL unit.
    uint256 public immutable scale;
    /// @notice The pass-through account's address: known before `ensurePassThrough` makes it.
    address public immutable passThrough;
    /// @notice The SPL mint `createMint` makes: `pda_with_salt(this, salt)`.
    bytes32 public immutable mintId;
    /// @notice This contract's PDA: the mint's and the metadata's authority.
    bytes32 public immutable pdaAuthority;
    bytes32 internal immutable MINT_SALT;

    string private _name;
    string private _symbol;

    /// @notice Rome's wrapper of the mint, set once by `bind`.
    address public wrapper;
    bool public metadataCreated;
    bool public hasPassThrough;
    bool public mintCreated;
    /// @notice The origin key the book is asked about on every mint, set once by `bind`.
    bytes32 public originKey;

    event MintCreated(bytes32 indexed mint, uint8 splDecimals);
    event Bound(address indexed wrapper);
    event PassThroughMade(address indexed passThrough);
    event Minted(address indexed to, uint256 value, uint256 splAmount);
    event Burned(address indexed account, uint256 value, uint256 splAmount);

    error OnlyBridge();
    error OnlyFactory();
    error AlreadySet();
    error NotSetUp();
    error ZeroKey();
    error MintNotCreated();
    error NotACreateInstruction();
    error NotAnUpdateInstruction();
    error NotTheOwnMintRegistration();
    error CpiUnavailable();
    error DecimalsTooLarge();
    error ScaleTooLarge(uint8 originDecimals, uint8 splDecimals);
    error SplDecimalsTooLarge(uint8 splDecimals, uint8 max);
    error NotAMultiple(uint256 value, uint256 scale);
    error AmountExceedsU64(uint256 splAmount);
    error TransferFailed();
    error PassThroughMissing();
    error PassThroughMismatch(address made, address expected);
    error RecipientRefused(address to);
    error MetadataNotCreated();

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

    /// @dev m <= min(d, 9) and d - m <= 77, so `scale` = 10^(d - m) fits 256 bits.
    constructor(
        address bridge_,
        address book_,
        string memory name_,
        string memory symbol_,
        uint8 originDecimals,
        uint8 splDecimals_,
        bytes32 mintSalt_
    ) {
        if (originDecimals > 86) revert DecimalsTooLarge();
        uint8 max = originDecimals < 9 ? originDecimals : 9;
        if (splDecimals_ > max) revert SplDecimalsTooLarge(splDecimals_, max);
        if (originDecimals - splDecimals_ > 77) revert ScaleTooLarge(originDecimals, splDecimals_);
        bridge = bridge_;
        book = book_;
        factory = msg.sender;
        _name = name_;
        _symbol = symbol_;
        decimals = originDecimals;
        splDecimals = splDecimals_;
        scale = 10 ** (originDecimals - splDecimals_);
        MINT_SALT = mintSalt_;
        mintId = IHelperProgram(HELPER_PROGRAM).pda_with_salt(address(this), mintSalt_);
        pdaAuthority = IHelperProgram(HELPER_PROGRAM).pda(address(this));
        passThrough = address(
            uint160(
                uint256(
                    keccak256(
                        abi.encodePacked(
                            bytes1(0xff), address(this), PASS_THROUGH_SALT, keccak256(type(SplPassThrough).creationCode)
                        )
                    )
                )
            )
        );
    }

    bytes32 internal constant PASS_THROUGH_SALT = "SplAdapter.passThrough";

    function name() external view returns (string memory) {
        return _name;
    }

    function symbol() external view returns (string memory) {
        return _symbol;
    }

    /// @notice What the book reads on `map`: the maker, the bridge and the SPL mint.
    function origin() external view returns (address, address, bytes32) {
        return (factory, bridge, mintId);
    }

    /// @notice What the factory reads of the setup: mint, name, symbol, origin decimals and SPL decimals.
    function values() external view returns (bytes32, string memory, string memory, uint8, uint8) {
        return (mintId, _name, _symbol, decimals, splDecimals);
    }

    /// @notice Creates the SPL mint with this contract's PDA as its only authority.
    /// @dev A plain CALL, never DELEGATECALL: the mint is `pda_with_salt(address(this), salt)`.
    function createMint(uint64 rentLamports) external onlyFactory {
        if (mintCreated) revert AlreadySet();
        mintCreated = true;
        _fundPda(rentLamports);
        IHelperProgram(HELPER_PROGRAM).create_and_init_mint(splDecimals, pdaAuthority, false, bytes32(0), MINT_SALT);
        emit MintCreated(mintId, splDecimals);
    }

    /// @notice Registers this adapter's own mint in E1, which makes and names the wrapper.
    /// @dev Only an `add_spl_token_by_authority` call for this adapter's own `mintId` passes.
    function registerWrapper(address e1, bytes calldata data) external onlyFactory returns (address w) {
        bytes32 mint_ = mintId;
        bool created = mintCreated;
        bytes4 want = IRomeSplFactoryE1.add_spl_token_by_authority.selector;
        bool bad;
        assembly ("memory-safe") {
            bad := or(
                or(lt(data.length, 36), iszero(eq(shr(224, calldataload(data.offset)), shr(224, want)))),
                or(iszero(created), iszero(eq(calldataload(add(data.offset, 4)), mint_)))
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

    /// @notice Binds Rome's wrapper of the mint and the origin key, once.
    function bind(address wrapper_, bytes32 key_) external onlyFactory {
        if (wrapper != address(0)) revert AlreadySet();
        if (key_ == bytes32(0)) revert ZeroKey();
        if (!mintCreated || ISplWrapper(wrapper_).mint_id() != mintId) revert NotSetUp();
        wrapper = wrapper_;
        originKey = key_;
        emit Bound(wrapper_);
    }

    /// @notice Makes the mint's Metaplex metadata once, with the PDA as authority.
    /// @dev Only the create instruction passes, only once, and never by DELEGATECALL.
    function createMetadata(uint64 metadataRentLamports, bytes32 metadata, bytes calldata data) external onlyFactory {
        if (!mintCreated) revert MintNotCreated();
        if (metadataCreated) revert AlreadySet();
        if (data.length == 0 || uint8(data[0]) != MplMetadata.CREATE_METADATA_ACCOUNT_V3) {
            revert NotACreateInstruction();
        }
        metadataCreated = true;
        _fundPda(metadataRentLamports);
        _invoke(MplMetadata.invokeCalldata(metadata, mintId, pdaAuthority, data));
    }

    /// @notice Updates the metadata with an UpdateMetadataAccountV2 call the factory built; only that call passes.
    /// @dev The PDA is also the mint authority, so only the Metaplex program is invoked.
    function updateMetadata(bytes calldata data) external onlyFactory {
        if (!metadataCreated) revert MetadataNotCreated();
        if (data.length == 0 || uint8(data[0]) != MplMetadata.UPDATE_METADATA_ACCOUNT_V2) {
            revert NotAnUpdateInstruction();
        }
        _invoke(MplMetadata.updateInvokeCalldata(MplMetadata.adapterMetadataPda(mintId), pdaAuthority, data));
    }

    function _invoke(bytes memory callData) private {
        // A call to an address with no code succeeds silently: refuse it.
        if (CPI_PROGRAM.code.length == 0) revert CpiUnavailable();
        (bool ok,) = CPI_PROGRAM.call(callData);
        if (!ok) _bubble();
    }

    function _bubble() private pure {
        assembly ("memory-safe") {
            let m := mload(0x40)
            returndatacopy(m, 0, returndatasize())
            revert(m, returndatasize())
        }
    }

    /// @dev The sender's gas pays `lamports` into this contract's PDA.
    function _fundPda(uint64 lamports) private {
        IHelperProgram(HELPER_PROGRAM).swap_gas_to_lamports(lamports);
    }

    /// @notice A claim: pays `to` the SPL amount of `value`, from the escrow first, then mints.
    /// @dev A zero value returns before any book read. Otherwise the book route must be open (`checkRoute`),
    /// even for a sub-unit claim, which then mints nothing and does not revert.
    /// A contract's shortfall is minted into the pass-through account and moved on by the wrapper.
    function mint(address to, uint256 value) external onlyBridge {
        ISplWrapper w = _wrapper();
        if (value == 0) {
            emit Minted(to, 0, 0);
            return;
        }
        IAssetBook(book).checkRoute(originKey);
        if (to == address(0) || to == passThrough || to == address(this) || to == address(w)) {
            revert RecipientRefused(to);
        }
        uint256 amount = value / scale;
        if (amount == 0) {
            emit Minted(to, value, 0);
            return;
        }
        if (amount > type(uint64).max) revert AmountExceedsU64(amount);

        uint256 held = w.balanceOf(address(this));
        uint256 fromEscrow = held < amount ? held : amount;
        if (fromEscrow != 0 && !w.transfer(to, fromEscrow)) revert TransferFailed();

        uint256 shortfall = amount - fromEscrow;
        if (shortfall != 0) {
            if (to.code.length != 0) {
                if (!hasPassThrough) revert PassThroughMissing();
                ISplCached(SPL_CACHED).mint(passThrough, shortfall, mintId);
                if (!w.transferFrom(passThrough, to, shortfall)) revert TransferFailed();
            } else {
                // The escrow transfer already made the account.
                if (fromEscrow == 0) w.ensure_account(to);
                ISplCached(SPL_CACHED).mint(to, shortfall, mintId);
            }
        }
        emit Minted(to, value, amount);
    }

    /// @notice Makes the pass-through account once; open to anyone.
    function ensurePassThrough() external returns (address p) {
        _wrapper();
        p = passThrough;
        if (hasPassThrough) return p;
        hasPassThrough = true;
        address made = address(new SplPassThrough{salt: PASS_THROUGH_SALT}());
        if (made != p) revert PassThroughMismatch(made, p);
        emit PassThroughMade(p);
    }

    /// @notice A send: moves the SPL amount of `value` from `account` into the escrow.
    /// @dev Rome has no SPL burn. `value` must be a multiple of `scale`; reads no book.
    function burn(address account, uint256 value) external onlyBridge {
        ISplWrapper w = _wrapper();
        if (value % scale != 0) revert NotAMultiple(value, scale);
        uint256 amount = value / scale;
        if (amount != 0 && !w.transferFrom(account, address(this), amount)) revert TransferFailed();
        emit Burned(account, value, amount);
    }

    function escrow() public view returns (uint256) {
        return _wrapper().balanceOf(address(this));
    }

    /// @notice SPL held outside the escrow: supply minus escrow.
    function circulating() external view returns (uint256) {
        return _wrapper().totalSupply() - escrow();
    }

    function _wrapper() internal view returns (ISplWrapper) {
        address w = wrapper;
        if (w == address(0)) revert NotSetUp();
        return ISplWrapper(w);
    }
}
