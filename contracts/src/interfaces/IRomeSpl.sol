// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

// The Rome precompile and SPL wrapper surface the Solgate contracts use, in Rome's snake case.
// forge-lint: disable-start(mixed-case-function)

/// @dev The Helper program precompile. A plain CALL makes the calling contract the creator and
/// payer of what `create_and_init_mint` makes; under DELEGATECALL the outer caller would be.
address constant HELPER_PROGRAM = 0xff00000000000000000000000000000000000009;

/// @dev The cached SPL precompile: it reverts with the EVM transaction.
address constant SPL_CACHED = 0xff00000000000000000000000000000000000005;

/// @dev The system program precompile.
address constant SYSTEM_PROGRAM_PRECOMPILE = 0xfF00000000000000000000000000000000000007;

/// @dev The cross-program-invocation precompile. A plain CALL signs as the caller's own PDA,
/// `HelperProgram.pda(address(this))`, when an account meta lists it with `is_signer`; DELEGATECALL
/// and CALLCODE are refused.
address constant CPI_PROGRAM = 0xFF00000000000000000000000000000000000008;

interface ISystemProgramPrecompile {
    struct Seed {
        bytes item;
    }

    /// @dev The PDA of `program` for `seeds`, and its bump.
    function find_program_address(bytes32 program, Seed[] memory seeds) external pure returns (bytes32, uint8);

    /// @dev The PDA of `program` for `seeds` and a given `bump` (the last seed): no search.
    /// Fails when the point is on the curve.
    function create_program_address(bytes32 program, Seed[] memory seeds, uint8 bump) external pure returns (bytes32);
}

interface ICpi {
    struct AccountMeta {
        bytes32 pubkey;
        bool is_signer;
        bool is_writable;
    }

    /// @dev Invokes a Solana program, the calling contract signing as itself.
    function invoke(bytes32 program_id, AccountMeta[] memory accounts, bytes memory data) external;
}

/// @dev The read side of the CPI precompile: lamports, owner program, signer, writable, executable
/// and data of a Solana account. A read, never a CPI.
interface ICpiAccounts {
    function account_info(bytes32 pubkey) external view returns (uint64, bytes32, bool, bool, bool, bytes memory);
}

interface IHelperProgram {
    /// @dev The PDA of `user`: what a contract's SPL mint authority is set to.
    function pda(address user) external view returns (bytes32);

    /// @dev The address of the mint `create_and_init_mint` creates for `user` and `salt`.
    function pda_with_salt(address user, bytes32 salt) external view returns (bytes32);

    /// @dev CreateAccount plus InitializeMint2. The caller is the creator: the mint is
    /// `pda_with_salt(caller, salt)`, its rent paid from `pda(caller)`. Fails when the mint's
    /// account already holds lamports, so the salt is chosen per setup. Plain CALL.
    function create_and_init_mint(
        uint8 decimals,
        bytes32 mint_authority,
        bool has_freeze_authority,
        bytes32 freeze_authority,
        bytes32 salt
    ) external;

    /// @dev Credits `pda(caller)` with `lamports`, paid by the sender's gas, so a PDA can pay rent.
    function swap_gas_to_lamports(uint64 lamports) external;
}

interface ISplCached {
    /// @dev The caller's PDA signs as the mint authority. The destination token account must exist.
    function mint(address to, uint256 amount, bytes32 mint) external;

    /// @dev The caller's token account of `mint` makes `spender`'s PDA its SPL delegate for `amount`.
    function approve(address spender, uint256 amount, bytes32 mint) external;
}

/// @dev `wrapper_kind_by_mint` of a cached wrapper.
uint8 constant WRAPPER_KIND_CACHED = 1;

/// @dev Rome's legacy wrapper factory. Its registration call has no caller check, so anyone can
/// register a wrapper for any mint. The book reads it only for grandfathered mints.
interface IRomeSplFactory {
    function add_spl_token_no_metadata(bytes32 mint, string memory name, string memory symbol)
        external
        returns (address);

    function token_by_symbol_hash(bytes32 symbolHash) external view returns (address);

    /// @dev The wrapper already registered for `mint`, or zero.
    function token_by_mint(bytes32 mint) external view returns (address);

    function wrapper_kind_by_mint(bytes32 mint) external view returns (uint8);
}

/// @dev E1, the named wrapper factory: name = origin name cut to 25 bytes + " (Rome)", symbol cut to 10; only a mint's own authority may supply the origin strings.
interface IRomeSplFactoryE1 {
    /// @dev Anyone: the name and symbol come from the mint's own metadata.
    function add_spl_token_with_metadata(bytes32 mint) external returns (address);

    /// @dev Only the mint's own authority (`HelperProgram.pda(msg.sender)`) may register it.
    function add_spl_token_by_authority(bytes32 mint, string memory originName, string memory originSymbol)
        external
        returns (address);

    /// @dev What `add_spl_token_with_metadata(mint)` would name, or its revert; writes nothing.
    function preview(bytes32 mint) external view returns (string memory name, string memory symbol);

    /// @dev The wrapper already registered for `mint`, or zero.
    function token_by_mint(bytes32 mint) external view returns (address);

    function wrapper_kind_by_mint(bytes32 mint) external view returns (uint8);

    /// @dev keccak256 of the grandfather list E1 was made with: it must equal the book's.
    function grandfatherHash() external view returns (bytes32);
}

/// @dev Rome's cached wrapper of an SPL mint.
interface ISplWrapper {
    function mint_id() external view returns (bytes32);
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function totalSupply() external view returns (uint256);
    /// @dev For a contract this is its escrow ledger in the wrapper.
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 value) external returns (bool);
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    /// @dev Public and idempotent: creates the token account of `user`.
    function ensure_token_account(address user) external returns (bytes32);
    /// @dev `ensure_token_account` without deriving or returning the account's address.
    function ensure_account(address user) external;
    /// @dev Public: creates the token account of `user` at once.
    function create_token_account(address user) external returns (bytes32);
}
// forge-lint: disable-end(mixed-case-function)
