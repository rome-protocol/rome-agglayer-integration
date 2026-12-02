// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

/// @dev Builds the raw bytes of a Solana mint account, for the tests of the MintReader and the asset book. The layouts
/// are the Token program's (an 82-byte mint) and Token-2022's (the mint padded to 165 bytes, an account type byte, then
/// entries of a u16 type, a u16 length and the value, little endian).
library MintBytes {
    bytes32 internal constant CLASSIC_PROGRAM = 0x06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9;
    bytes32 internal constant PROGRAM_2022 = 0x06ddf6e1ee758fde18425dbce46ccddab61afc4d83b90d27febdf928d8a18bfc;

    // Extension types of spl-token-2022.
    uint16 internal constant TRANSFER_FEE_CONFIG = 1;
    uint16 internal constant TRANSFER_FEE_AMOUNT = 2;
    uint16 internal constant MINT_CLOSE_AUTHORITY = 3;
    uint16 internal constant CONFIDENTIAL_TRANSFER_MINT = 4;
    uint16 internal constant DEFAULT_ACCOUNT_STATE = 6;
    uint16 internal constant MEMO_TRANSFER = 8;
    uint16 internal constant NON_TRANSFERABLE = 9;
    uint16 internal constant INTEREST_BEARING = 10;
    uint16 internal constant PERMANENT_DELEGATE = 12;
    uint16 internal constant TRANSFER_HOOK = 14;
    uint16 internal constant CONFIDENTIAL_TRANSFER_FEE_CONFIG = 16;
    uint16 internal constant METADATA_POINTER = 18;
    uint16 internal constant TOKEN_METADATA = 19;
    uint16 internal constant GROUP_POINTER = 20;
    uint16 internal constant TOKEN_GROUP = 21;
    uint16 internal constant GROUP_MEMBER_POINTER = 22;
    uint16 internal constant TOKEN_GROUP_MEMBER = 23;
    uint16 internal constant CONFIDENTIAL_MINT_BURN = 24;
    uint16 internal constant SCALED_UI_AMOUNT = 25;
    uint16 internal constant PAUSABLE_CONFIG = 26;
    uint16 internal constant PERMISSIONED_BURN = 28;

    function le(uint256 v, uint256 n) internal pure returns (bytes memory out) {
        out = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            out[i] = bytes1(uint8(v >> (8 * i)));
        }
    }

    function zeros(uint256 n) internal pure returns (bytes memory) {
        return new bytes(n);
    }

    /// @dev A COption<Pubkey>: a u32 tag then 32 bytes.
    function coption(bytes32 k) internal pure returns (bytes memory) {
        return k == bytes32(0) ? abi.encodePacked(le(0, 4), bytes32(0)) : abi.encodePacked(le(1, 4), k);
    }

    /// @dev The 82 bytes of a mint: authority, supply, decimals, initialised, freeze authority.
    function base(bytes32 mintAuthority, uint64 supply, uint8 decimals, bytes32 freezeAuthority)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodePacked(
            coption(mintAuthority), le(supply, 8), bytes1(decimals), bytes1(0x01), coption(freezeAuthority)
        );
    }

    /// @dev A Token-2022 mint with entries: the base, the zero padding to 165, the account type "mint", then `exts`.
    function t22(bytes memory base_, bytes memory exts) internal pure returns (bytes memory) {
        return abi.encodePacked(base_, zeros(165 - 82), bytes1(0x01), exts);
    }

    function ext(uint16 t, bytes memory value) internal pure returns (bytes memory) {
        return abi.encodePacked(le(t, 2), le(value.length, 2), value);
    }

    function key(string memory label) internal pure returns (bytes32) {
        return keccak256(bytes(label));
    }

    // ----- the entries -----

    function feeConfig(
        bytes32 authority,
        bytes32 withdraw,
        uint16 olderBps,
        uint64 olderMax,
        uint16 newerBps,
        uint64 newerMax
    ) internal pure returns (bytes memory) {
        return ext(
            TRANSFER_FEE_CONFIG,
            abi.encodePacked(
                authority,
                withdraw,
                le(0, 8), // withheld amount
                le(0, 8), // older: epoch
                le(olderMax, 8),
                le(olderBps, 2),
                le(0, 8), // newer: epoch
                le(newerMax, 8),
                le(newerBps, 2)
            )
        );
    }

    function hook(bytes32 authority, bytes32 program) internal pure returns (bytes memory) {
        return ext(TRANSFER_HOOK, abi.encodePacked(authority, program));
    }

    function metadataPointer(bytes32 authority, bytes32 where) internal pure returns (bytes memory) {
        return ext(METADATA_POINTER, abi.encodePacked(authority, where));
    }

    function tokenMetadata(
        bytes32 updateAuthority,
        bytes32 mint,
        string memory name,
        string memory symbol,
        string memory uri
    ) internal pure returns (bytes memory) {
        return ext(
            TOKEN_METADATA,
            abi.encodePacked(
                updateAuthority,
                mint,
                le(bytes(name).length, 4),
                name,
                le(bytes(symbol).length, 4),
                symbol,
                le(bytes(uri).length, 4),
                uri,
                le(0, 4) // no additional pairs
            )
        );
    }

    function pausable(bytes32 authority, bool paused) internal pure returns (bytes memory) {
        return ext(PAUSABLE_CONFIG, abi.encodePacked(authority, paused ? bytes1(0x01) : bytes1(0x00)));
    }

    function closeAuthority(bytes32 authority) internal pure returns (bytes memory) {
        return ext(MINT_CLOSE_AUTHORITY, abi.encodePacked(authority));
    }

    function permanentDelegate(bytes32 delegate) internal pure returns (bytes memory) {
        return ext(PERMANENT_DELEGATE, abi.encodePacked(delegate));
    }

    function defaultState(uint8 state) internal pure returns (bytes memory) {
        return ext(DEFAULT_ACCOUNT_STATE, abi.encodePacked(bytes1(state)));
    }

    /// @dev A Metaplex metadata account: the key (4), the update authority, the mint, then the name padded to 32 bytes.
    function metaplex(bytes32 updateAuthority, bytes32 mint, string memory name) internal pure returns (bytes memory) {
        bytes memory padded = new bytes(32);
        for (uint256 i = 0; i < bytes(name).length; i++) {
            padded[i] = bytes(name)[i];
        }
        return abi.encodePacked(bytes1(0x04), updateAuthority, mint, le(32, 4), padded, le(0, 4), le(0, 4));
    }

    /// @dev The same with a symbol, padded to 10 bytes as Metaplex pads it (the length prefix says 10), and an empty uri.
    function metaplex(bytes32 updateAuthority, bytes32 mint, string memory name, string memory symbol)
        internal
        pure
        returns (bytes memory)
    {
        bytes memory padded = new bytes(32);
        for (uint256 i = 0; i < bytes(name).length; i++) {
            padded[i] = bytes(name)[i];
        }
        bytes memory symPadded = new bytes(10);
        for (uint256 i = 0; i < bytes(symbol).length; i++) {
            symPadded[i] = bytes(symbol)[i];
        }
        return abi.encodePacked(bytes1(0x04), updateAuthority, mint, le(32, 4), padded, le(10, 4), symPadded, le(0, 4));
    }
}
