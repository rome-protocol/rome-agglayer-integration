// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

import {ICpi, ISystemProgramPrecompile, SYSTEM_PROGRAM_PRECOMPILE} from "../../src/interfaces/IRomeSpl.sol";

// MplMetadataV2: the byte-by-byte library of factory versions 1 and 2, kept ONLY as the reference the lean version is tested against
// (differential fuzz, test/MplMetadataLean.t.sol). Verbatim from an earlier version of this repository (library renamed). Never imported by src.

/// @title MplMetadata (version 2, reference copy)
/// @notice What the adapter needs to give its SPL mint a Metaplex name:
/// the name and symbol the wallet shows, and the `CreateMetadataAccountV3` instruction that makes them. Written
/// fresh against the Metaplex Token Metadata program (mpl-token-metadata, the V3 create instruction and its
/// borsh layout); nothing is imported, because the wrapper factory's `MplTokenMetadataLib` only reads
/// metadata.
/// @dev Name and symbol (the ro rule). Metaplex limits a name to
/// 32 bytes, a symbol to 10 and a uri to 200. The Rome name is the origin's name cut to 25 bytes, then " (Rome)" (7 bytes), so it
/// is at most 32; the Rome symbol is "ro" and the origin's symbol cut to 8 bytes, so it is at most 10. Both cuts fall on a UTF-8
/// boundary: a cut never leaves half a character, so the string stays valid UTF-8, and a long name or symbol never makes the
/// metadata step revert (Metaplex refuses a name over 32 bytes and a symbol over 10). Both strings are checked WHOLE first, and
/// refused (`BadName`, `BadSymbol`) when empty, when equal to AggLayer's fallback texts, when not valid UTF-8, or when any code
/// point is a control or format character (`checkText`); only then are they cut. Wormhole cuts the name the same way with 21
/// bytes and " (Wormhole)".
library MplMetadataV2 {
    /// @dev The Token Metadata program, metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s.
    bytes32 internal constant PROGRAM = 0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946;
    /// @dev The Solana system program, 11111111111111111111111111111111.
    bytes32 internal constant SYSTEM_PROGRAM = bytes32(0);

    /// @dev Metaplex's limits (`MAX_NAME_LENGTH`, `MAX_SYMBOL_LENGTH`).
    uint256 internal constant MAX_NAME_BYTES = 32;
    uint256 internal constant MAX_SYMBOL_BYTES = 10;
    uint256 internal constant MAX_URI_BYTES = 200;
    /// @dev The origin's name is cut to this, so that the name and the suffix fit `MAX_NAME_BYTES`.
    uint256 internal constant ORIGIN_NAME_CUT = 25;
    string internal constant NAME_SUFFIX = " (Rome)";
    /// @dev "ro" goes in front of the origin's symbol, cut to this, so the Rome symbol is at most `MAX_SYMBOL_BYTES`.
    uint256 internal constant ORIGIN_SYMBOL_CUT = 8;
    string internal constant SYMBOL_PREFIX = "ro";

    /// @dev A name or a symbol `checkText` refuses: empty, AggLayer's fallback text, bad UTF-8, or a control or format
    /// character.
    error BadName();
    error BadSymbol();

    /// @dev `MetadataInstruction::CreateMetadataAccountV3`: the variant index of the instruction enum.
    uint8 internal constant CREATE_METADATA_ACCOUNT_V3 = 33;

    /// @dev The metadata account is allocated at its maximum size whatever the name is
    /// (`MAX_METADATA_LEN`, 607 since mpl-token-metadata 6b2e869d, 2024-08-28; it was 679). The program's
    /// `levy` takes from the payer the rent of this size plus a fixed create fee of `METADATA_CREATE_FEE`
    /// lamports (the Metaplex programs deployed on Solana devnet and mainnet charge it fixed; the rent-based
    /// `get_create_fee` of newer mpl-token-metadata source is not in them). The factory funds exactly that
    /// sum, `metadataRentLamports`: rent(607) + 10,000,000, where rent(n) is (128 + n) lamports per byte of
    /// the chain (13,733,800 at 5,080 lamports per byte).
    uint256 internal constant METADATA_ACCOUNT_BYTES = 607;
    uint256 internal constant METADATA_CREATE_FEE = 10_000_000;

    /// @notice `s` cut to at most `maxBytes` bytes, on a UTF-8 boundary: a cut that would fall inside a
    /// character falls before it. A string already within the limit is returned as it is.
    function cut(string memory s, uint256 maxBytes) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        if (b.length <= maxBytes) return s;
        uint256 end = maxBytes;
        // A continuation byte is 10xxxxxx: step back to the first byte of the character the cut is inside.
        while (end != 0 && (uint8(b[end]) & 0xC0) == 0x80) {
            end--;
        }
        bytes memory out = new bytes(end);
        for (uint256 i = 0; i < end; i++) {
            out[i] = b[i];
        }
        return string(out);
    }

    /// @notice The name a wallet shows: the origin's, checked whole (`BadName`), cut to 25 bytes, then " (Rome)".
    function romeName(string memory originName) internal pure returns (string memory) {
        if (!checkText(bytes(originName), NO_NAME_HASH)) revert BadName();
        string memory kept = cut(originName, ORIGIN_NAME_CUT);
        // After the checks the kept part cannot be empty (a character is at most 4 bytes): a guard, not a path.
        if (bytes(kept).length == 0) revert BadName();
        return string.concat(kept, NAME_SUFFIX);
    }

    /// @notice The symbol a wallet shows: "ro" and the origin's, checked whole (`BadSymbol`) and cut to 8 bytes.
    function romeSymbol(string memory originSymbol) internal pure returns (string memory) {
        if (!checkText(bytes(originSymbol), NO_SYMBOL_HASH)) revert BadSymbol();
        string memory kept = cut(originSymbol, ORIGIN_SYMBOL_CUT);
        if (bytes(kept).length == 0) revert BadSymbol();
        return string.concat(SYMBOL_PREFIX, kept);
    }

    /// @dev AggLayer's fallback texts for a name or a symbol it could not read (BridgeLib `safeName`, `safeSymbol`,
    /// `_returnDataToString`): the exact texts only are refused.
    bytes32 internal constant NO_NAME_HASH = keccak256("NO_NAME");
    bytes32 internal constant NO_SYMBOL_HASH = keccak256("NO_SYMBOL");
    bytes32 internal constant NOT_VALID_ENCODING_HASH = keccak256("NOT_VALID_ENCODING");

    /// @notice True when `b` may be a Rome name or symbol: not empty; not, byte for byte, `fallbackHash`'s
    /// text or "NOT_VALID_ENCODING"; valid UTF-8 (no stray continuation byte, no sequence cut short, no overlong form, no
    /// surrogate, nothing above U+10FFFF); and no code point of Unicode 16.0.0's general categories Cc and Cf (`isControlOrFormat`).
    /// One function for the name and the symbol, so the two cannot drift. Linear in `b`: a 32-byte word of printable ASCII
    /// is passed in one step and only a word that holds anything else is walked character by character.
    function checkText(bytes memory b, bytes32 fallbackHash) internal pure returns (bool) {
        uint256 n = b.length;
        if (n == 0) return false;
        if (n == 7 || n == 9 || n == 18) {
            bytes32 h = keccak256(b);
            if (h == fallbackHash || h == NOT_VALID_ENCODING_HASH) return false;
        }
        uint256 i = 0;
        while (i < n) {
            if (i + 32 <= n) {
                uint256 w;
                assembly ("memory-safe") {
                    w := mload(add(add(b, 32), i))
                }
                if (_printableAscii(w)) {
                    i += 32;
                    continue;
                }
            }
            uint256 c = uint8(b[i]);
            if (c < 0x80) {
                if (c < 0x20 || c == 0x7F) return false;
                i += 1;
                continue;
            }
            uint256 cp;
            if (c < 0xC2) {
                return false; // a stray continuation byte, or an overlong 2-byte form
            } else if (c < 0xE0) {
                if (i + 1 >= n) return false;
                uint256 b1 = uint8(b[i + 1]);
                if (b1 & 0xC0 != 0x80) return false;
                cp = ((c & 0x1F) << 6) | (b1 & 0x3F);
                i += 2;
            } else if (c < 0xF0) {
                if (i + 2 >= n) return false;
                uint256 b1 = uint8(b[i + 1]);
                uint256 b2 = uint8(b[i + 2]);
                if (b1 & 0xC0 != 0x80 || b2 & 0xC0 != 0x80) return false;
                if (c == 0xE0 && b1 < 0xA0) return false; // overlong
                if (c == 0xED && b1 >= 0xA0) return false; // a surrogate
                cp = ((c & 0x0F) << 12) | ((b1 & 0x3F) << 6) | (b2 & 0x3F);
                i += 3;
            } else if (c < 0xF5) {
                if (i + 3 >= n) return false;
                uint256 b1 = uint8(b[i + 1]);
                uint256 b2 = uint8(b[i + 2]);
                uint256 b3 = uint8(b[i + 3]);
                if (b1 & 0xC0 != 0x80 || b2 & 0xC0 != 0x80 || b3 & 0xC0 != 0x80) return false;
                if (c == 0xF0 && b1 < 0x90) return false; // overlong
                if (c == 0xF4 && b1 >= 0x90) return false; // above U+10FFFF
                cp = ((c & 0x07) << 18) | ((b1 & 0x3F) << 12) | ((b2 & 0x3F) << 6) | (b3 & 0x3F);
                i += 4;
            } else {
                return false; // F5 to FF never start a UTF-8 character
            }
            // A table character above U+007F starts with c2, d8, db, dc, e0, e1, e2, ef, f0 or f3: the others skip the lookup.
            if (
                (c == 0xC2
                        || c == 0xD8
                        || c == 0xDB
                        || c == 0xDC
                        || c == 0xE0
                        || c == 0xE1
                        || c == 0xE2
                        || c == 0xEF
                        || c == 0xF0
                        || c == 0xF3) && isControlOrFormat(cp)
            ) return false;
        }
        return true;
    }

    /// @dev True when all 32 bytes of `w` are printable ASCII: none has its top bit set, none is below 0x20, none is 0x7F.
    /// Word-at-a-time (SWAR) tests: "has a byte less than n" and "has a zero byte", valid because no top bit is set.
    function _printableAscii(uint256 w) private pure returns (bool) {
        unchecked {
            uint256 ones = 0x0101010101010101010101010101010101010101010101010101010101010101;
            uint256 high = ones << 7;
            if (w & high != 0) return false;
            if (((w - ones * 0x20) & ~w & high) != 0) return false;
            uint256 x = w ^ (ones * 0x7F);
            return ((x - ones) & ~x & high) == 0;
        }
    }

    /// @notice True when `c` is a code point of Unicode 16.0.0's general categories Cc (control) or Cf (format): 235 code points in 23
    /// ranges, fixed here: U+0000-001F, U+007F-009F; U+00AD, U+0600-0605, U+061C, U+06DD, U+070F, U+0890-0891,
    /// U+08E2, U+180E, U+200B-200F, U+202A-202E, U+2060-2064, U+2066-206F, U+FEFF, U+FFF9-FFFB, U+110BD, U+110CD, U+13430-1343F,
    /// U+1BCA0-1BCA3, U+1D173-1D17A, U+E0001, U+E0020-E007F. A character a later Unicode version adds passes.
    function isControlOrFormat(uint256 c) internal pure returns (bool) {
        if (c < 0x20) return true;
        if (c < 0x7F) return false;
        if (c <= 0x9F) return true;
        if (c < 0x600) return c == 0xAD;
        if (c <= 0x605) return true;
        if (c < 0x890) return c == 0x61C || c == 0x6DD || c == 0x70F;
        if (c <= 0x891) return true;
        if (c < 0x200B) return c == 0x8E2 || c == 0x180E;
        if (c <= 0x200F) return true;
        if (c < 0x202A) return false;
        if (c <= 0x202E) return true;
        if (c < 0x2060) return false;
        if (c <= 0x2064) return true;
        if (c < 0x2066) return false;
        if (c <= 0x206F) return true;
        if (c < 0xFEFF) return false;
        if (c == 0xFEFF) return true;
        if (c < 0xFFF9) return false;
        if (c <= 0xFFFB) return true;
        if (c < 0x110BD) return false;
        if (c == 0x110BD || c == 0x110CD) return true;
        if (c < 0x13430) return false;
        if (c <= 0x1343F) return true;
        if (c < 0x1BCA0) return false;
        if (c <= 0x1BCA3) return true;
        if (c < 0x1D173) return false;
        if (c <= 0x1D17A) return true;
        if (c < 0xE0001) return false;
        if (c == 0xE0001) return true;
        if (c < 0xE0020) return false;
        return c <= 0xE007F;
    }

    /// @notice `a` as 40 lowercase hex digits, no `0x`: the tail of the metadata `uri`. Built without a loop: a
    /// loop of 40 Solidity steps cost about 570,000 compute units on Rome and kept `metadata` with a `uri` over the
    /// atomic cap. The address is cut in two (its top 32 bits, its low 128), each cut's nibbles are spread one per
    /// byte of a word by five shift-and-mask steps, and each nibble byte then becomes its ASCII digit in one add
    /// (0-9 to 0x30-0x39, 10-15 to 0x61-0x66, a nibble above 9 being found by adding 6 and reading bit 4). The two
    /// words are written where the 40 bytes of the string go, and its length last. The result is byte for byte what
    /// the earlier loop (a table `"0123456789abcdef"` read nibble by nibble from the low end) built; a test compares
    /// the two for many addresses.
    function hexAddress(address a) internal pure returns (string memory out) {
        assembly ("memory-safe") {
            function spread(x) -> r {
                r := and(or(x, shl(64, x)), 0x0000000000000000ffffffffffffffff0000000000000000ffffffffffffffff)
                r := and(or(r, shl(32, r)), 0x00000000ffffffff00000000ffffffff00000000ffffffff00000000ffffffff)
                r := and(or(r, shl(16, r)), 0x0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff0000ffff)
                r := and(or(r, shl(8, r)), 0x00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff)
                r := and(or(r, shl(4, r)), 0x0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f)
                let m := add(r, 0x0606060606060606060606060606060606060606060606060606060606060606)
                m := and(shr(4, m), 0x0101010101010101010101010101010101010101010101010101010101010101)
                r := add(add(r, 0x3030303030303030303030303030303030303030303030303030303030303030), mul(m, 0x27))
            }
            let v := and(a, 0xffffffffffffffffffffffffffffffffffffffff)
            out := mload(0x40)
            mstore(0x40, add(out, 0x60))
            // The top 8 digits are the last 8 bytes of the first word: it goes 24 bytes early, over the length word,
            // which is written last. The next 32 digits are the whole second word.
            mstore(add(out, 8), spread(shr(128, v)))
            mstore(add(out, 40), spread(and(v, 0xffffffffffffffffffffffffffffffff)))
            mstore(out, 40)
        }
    }

    /// @notice The Metaplex metadata account of `mint`: the program's PDA for the seeds "metadata", the
    /// program id and the mint.
    function metadataPda(bytes32 mint) internal pure returns (bytes32 pda) {
        ISystemProgramPrecompile.Seed[] memory seeds = new ISystemProgramPrecompile.Seed[](3);
        seeds[0] = ISystemProgramPrecompile.Seed(bytes("metadata"));
        seeds[1] = ISystemProgramPrecompile.Seed(abi.encodePacked(PROGRAM));
        seeds[2] = ISystemProgramPrecompile.Seed(abi.encodePacked(mint));
        (pda,) = ISystemProgramPrecompile(SYSTEM_PROGRAM_PRECOMPILE).find_program_address(PROGRAM, seeds);
    }

    /// @notice The account metas of `CreateMetadataAccountV3`, in the program's order: the metadata account
    /// (writable), the mint, the mint authority (signer), the payer (signer, writable), the update authority
    /// (signer) and the system program. `authority` is the adapter's PDA in all three roles.
    function createAccounts(bytes32 metadata, bytes32 mint, bytes32 authority)
        internal
        pure
        returns (ICpi.AccountMeta[] memory m)
    {
        m = new ICpi.AccountMeta[](6);
        m[0] = ICpi.AccountMeta(metadata, false, true);
        m[1] = ICpi.AccountMeta(mint, false, false);
        m[2] = ICpi.AccountMeta(authority, true, false);
        m[3] = ICpi.AccountMeta(authority, true, true);
        m[4] = ICpi.AccountMeta(authority, true, false);
        m[5] = ICpi.AccountMeta(SYSTEM_PROGRAM, false, false);
    }

    /// @notice The call data of `ICpi.invoke(PROGRAM, createAccounts(metadata, mint, authority), data)`, written
    /// into memory by hand: byte for byte what `abi.encodeCall` would give (a test compares them). Solidity's
    /// own encoder for an array of structs is about a kilobyte of code, and the adapter, which makes this call,
    /// must stay small (`SplAdapter`: Rome allocates its code when `begin` deploys it). The layout is the ABI's:
    /// the selector; the program; the offset of the accounts (0x60) and of the data (0x2c0); the accounts, six
    /// of three words (pubkey, is_signer, is_writable), after their count; the data, after its length, padded
    /// to a whole word. The padding and every word that is zero are the zeros `new bytes` starts with.
    function invokeCalldata(bytes32 metadata, bytes32 mint, bytes32 authority, bytes calldata data)
        internal
        pure
        returns (bytes memory out)
    {
        uint256 n = data.length;
        out = new bytes(740 + ((n + 31) / 32) * 32);
        bytes4 selector = ICpi.invoke.selector;
        bytes32 program = PROGRAM;
        assembly ("memory-safe") {
            let p := add(out, 32)
            mstore(p, selector)
            // The head: program, offset of the accounts, offset of the data.
            mstore(add(p, 4), program)
            mstore(add(p, 36), 0x60)
            mstore(add(p, 68), 0x2c0)
            // The accounts, after their count (6): each is pubkey, is_signer, is_writable.
            mstore(add(p, 100), 6)
            // 0: the metadata account, writable.
            mstore(add(p, 132), metadata)
            mstore(add(p, 196), 1)
            // 1: the mint, read only.
            mstore(add(p, 228), mint)
            // 2: the mint authority signs.
            mstore(add(p, 324), authority)
            mstore(add(p, 356), 1)
            // 3: the payer signs, writable.
            mstore(add(p, 420), authority)
            mstore(add(p, 452), 1)
            mstore(add(p, 484), 1)
            // 4: the update authority signs.
            mstore(add(p, 516), authority)
            mstore(add(p, 548), 1)
            // 5: the system program, all zero. Then the data: its length and its bytes.
            mstore(add(p, 708), n)
            calldatacopy(add(p, 740), data.offset, n)
        }
    }

    /// @notice The borsh data of `CreateMetadataAccountV3`: the variant index, then `CreateMetadataAccountArgsV3`
    /// = `DataV2` (name, symbol, uri as u32-length strings, seller fee 0 as u16, no creators, no collection,
    /// no uses), `is_mutable`, and no collection details. All integers are little-endian. The factory keeps the
    /// uri within `MAX_URI_BYTES`; an empty one gives a token with no image.
    function createData(string memory name, string memory symbol, string memory uri, bool isMutable)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodePacked(
            CREATE_METADATA_ACCOUNT_V3,
            _borshString(name),
            _borshString(symbol),
            _borshString(uri),
            uint16(0), // seller_fee_basis_points
            uint8(0), // creators: None
            uint8(0), // collection: None
            uint8(0), // uses: None
            isMutable,
            uint8(0) // collection_details: None
        );
    }

    /// @dev A borsh string: its byte length as a little-endian u32, then the bytes. Each byte of the length is
    /// taken out of `n` on purpose, so the narrowing casts are the point; a string of 4 GiB cannot exist in
    /// memory, so `n` fits 32 bits.
    // forge-lint: disable-start(unsafe-typecast)
    function _borshString(string memory s) private pure returns (bytes memory) {
        uint256 n = bytes(s).length;
        return abi.encodePacked(uint8(n), uint8(n >> 8), uint8(n >> 16), uint8(n >> 24), s);
    }
    // forge-lint: disable-end(unsafe-typecast)
}
