// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {ICpi, ISystemProgramPrecompile, SYSTEM_PROGRAM_PRECOMPILE} from "./interfaces/IRomeSpl.sol";

/// @notice The name and symbol a wallet shows, and the `CreateMetadataAccountV3` call data.
/// @dev Name: the origin's cut to 25 bytes + " (Rome)"; symbol: the origin's cut to 10. Cuts fall
/// on a UTF-8 boundary, after `checkText` and `checkEdges` have accepted the whole string.
library MplMetadata {
    /// @dev The Token Metadata program, metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s.
    bytes32 internal constant PROGRAM = 0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946;

    /// @dev Metaplex's limits: name 32 bytes, symbol 10, uri 200.
    uint256 internal constant MAX_SYMBOL_BYTES = 10;
    uint256 internal constant MAX_URI_BYTES = 200;
    uint256 internal constant ORIGIN_NAME_CUT = 25;
    string internal constant NAME_SUFFIX = " (Rome)";
    /// @dev The suffix as a word; a test checks it agrees with `NAME_SUFFIX`.
    bytes32 internal constant NAME_SUFFIX_WORD = " (Rome)";
    uint256 internal constant ORIGIN_SYMBOL_CUT = MAX_SYMBOL_BYTES;

    /// @dev A name or symbol `checkText` or `checkEdges` refuses.
    error BadName();
    error BadSymbol();
    /// @dev The system program precompile refused the derivation.
    error PdaUnavailable();

    uint8 internal constant CREATE_METADATA_ACCOUNT_V3 = 33;
    uint8 internal constant UPDATE_METADATA_ACCOUNT_V2 = 15;

    function _boundary(bytes memory b, uint256 maxBytes) private pure returns (uint256 end) {
        end = maxBytes;
        while (end != 0 && (uint8(b[end]) & 0xC0) == 0x80) {
            end--;
        }
    }

    function _head(bytes memory b, uint256 end) private pure returns (bytes memory out) {
        assembly ("memory-safe") {
            out := mload(0x40)
            mstore(out, end)
            for { let i := 0 } lt(i, end) { i := add(i, 32) } {
                mstore(add(add(out, 32), i), mload(add(add(b, 32), i)))
            }
            mstore(add(add(out, 32), end), 0)
            mstore(0x40, and(add(add(out, add(end, 64)), 31), not(31)))
        }
    }

    function requireName(string memory originName, bool strict) internal pure {
        if (!checkName(bytes(originName), strict)) revert BadName();
    }

    function requireSymbol(string memory originSymbol, bool strict) internal pure {
        if (!checkSymbol(bytes(originSymbol), strict)) revert BadSymbol();
    }

    /// @dev Not strict keeps only E1's floor: valid UTF-8, no Cc or Cf code point, no fallback text.
    function checkName(bytes memory b, bool strict) internal pure returns (bool) {
        return checkText(b, NO_NAME_HASH, strict) && (!strict || checkEdges(b, ORIGIN_NAME_CUT));
    }

    function checkSymbol(bytes memory b, bool strict) internal pure returns (bool) {
        return checkText(b, NO_SYMBOL_HASH, strict) && (!strict || checkEdges(b, ORIGIN_SYMBOL_CUT));
    }

    /// @dev The wallet name: the origin's cut to 25 bytes, then " (Rome)"; for a string that already passed `requireName`.
    function wrapName(string memory originName) internal pure returns (string memory) {
        bytes memory b = bytes(originName);
        uint256 end = b.length <= ORIGIN_NAME_CUT ? b.length : _boundary(b, ORIGIN_NAME_CUT);
        // A guard, not a path: after the check the kept part is never empty.
        if (end == 0) revert BadName();
        return _wrap(b, end, NAME_SUFFIX_WORD, bytes(NAME_SUFFIX).length);
    }

    function wrapSymbol(string memory originSymbol) internal pure returns (string memory) {
        bytes memory b = bytes(originSymbol);
        uint256 end = b.length <= ORIGIN_SYMBOL_CUT ? b.length : _boundary(b, ORIGIN_SYMBOL_CUT);
        if (end == 0) revert BadSymbol();
        return string(_head(b, end));
    }

    /// @dev `string.concat(cut(b), suffix)` in one allocation; the bytes after it are zero.
    function _wrap(bytes memory b, uint256 end, bytes32 suffix, uint256 suffixLen)
        private
        pure
        returns (string memory out)
    {
        assembly ("memory-safe") {
            out := mload(0x40)
            let total := add(end, suffixLen)
            mstore(out, total)
            let p := add(out, 32)
            for { let i := 0 } lt(i, end) { i := add(i, 32) } { mstore(add(p, i), mload(add(add(b, 32), i))) }
            p := add(p, end)
            mstore(p, suffix)
            p := add(p, suffixLen)
            mstore(p, 0)
            mstore(0x40, and(add(add(out, add(total, 64)), 31), not(31)))
        }
    }

    /// @dev AggLayer's fallback texts for an unreadable name or symbol: refused.
    bytes32 internal constant NO_NAME_HASH = keccak256("NO_NAME");
    bytes32 internal constant NO_SYMBOL_HASH = keccak256("NO_SYMBOL");
    bytes32 internal constant NOT_VALID_ENCODING_HASH = keccak256("NOT_VALID_ENCODING");

    /// @notice True when `b` may be a Rome name or symbol.
    /// @dev Not empty, not a fallback text, valid UTF-8, no Cc or Cf code point (Unicode 16.0.0), and when `strict` no
    /// `isDefaultIgnorable` or `isHiddenBlank` code point. Linear: a word of printable ASCII passes in one step.
    function checkText(bytes memory b, bytes32 fallbackHash, bool strict) internal pure returns (bool) {
        uint256 n = b.length;
        if (n == 0) return false;
        if (n == 7 || n == 9 || n == 18) {
            bytes32 h = keccak256(b);
            if (h == fallbackHash || h == NOT_VALID_ENCODING_HASH) return false;
        }
        uint256 i = 0;
        while (i < n) {
            // The last word may reach past `b`: its tail is replaced by printable "A".
            uint256 w;
            assembly ("memory-safe") {
                w := mload(add(add(b, 32), i))
            }
            if (n - i < 32) w = _padPrintable(w, n - i);
            if (_printableAscii(w)) {
                i += 32;
                continue;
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
            // Only these lead bytes can start a table character; others skip the lookup.
            if (
                (c == 0xC2
                        || c == 0xCD
                        || c == 0xD8
                        || c == 0xDB
                        || c == 0xDC
                        || c == 0xE0
                        || c == 0xE1
                        || c == 0xE2
                        || c == 0xE3
                        || c == 0xEF
                        || c == 0xF0
                        || c == 0xF3)
                    && (isControlOrFormat(cp) || (strict && (isDefaultIgnorable(cp) || isHiddenBlank(cp))))
            ) return false;
        }
        return true;
    }

    function _padPrintable(uint256 w, uint256 keep) private pure returns (uint256) {
        unchecked {
            uint256 low = type(uint256).max >> (keep * 8);
            return (w & ~low) | (0x4141414141414141414141414141414141414141414141414141414141414141 & low);
        }
    }

    /// @dev SWAR test: no byte has its top bit set, is below 0x20, or is 0x7F.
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

    /// @notice True for a Unicode 16.0.0 Cc or Cf code point (235 in 23 ranges); later ones pass.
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

    /// @notice True for a Unicode 16.0.0 Default_Ignorable_Code_Point, assigned or not (DerivedCoreProperties).
    function isDefaultIgnorable(uint256 c) internal pure returns (bool) {
        if (c < 0xAD) return false;
        if (c < 0x1000) return c == 0xAD || c == 0x34F || c == 0x61C;
        if (c < 0x2000) {
            return c == 0x115F || c == 0x1160 || c == 0x17B4 || c == 0x17B5 || (c >= 0x180B && c <= 0x180F);
        }
        if (c < 0x3000) {
            return (c >= 0x200B && c <= 0x200F) || (c >= 0x202A && c <= 0x202E) || (c >= 0x2060 && c <= 0x206F);
        }
        if (c < 0xFE00) return c == 0x3164;
        if (c < 0x10000) return c <= 0xFE0F || c == 0xFEFF || c == 0xFFA0 || (c >= 0xFFF0 && c <= 0xFFF8);
        if (c < 0x1BCA0) return false;
        if (c <= 0x1BCA3) return true;
        if (c < 0x1D173) return false;
        if (c <= 0x1D17A) return true;
        return c >= 0xE0000 && c <= 0xE0FFF;
    }

    /// @notice True for a code point that draws nothing and is neither Cc, Cf nor default-ignorable: the line and
    /// paragraph separators, the Braille blank, the object replacement character and the musical null notehead.
    function isHiddenBlank(uint256 c) internal pure returns (bool) {
        return c == 0x2028 || c == 0x2029 || c == 0x2800 || c == 0xFFFC || c == 0x1D159;
    }

    /// @notice False when a space or a Unicode space separator starts `b`, ends `b`, or ends its cut to `cut` bytes.
    /// @dev For text `checkText` accepted. Separators: U+0020, U+00A0, U+1680, U+2000 to U+200A, U+202F, U+205F, U+3000.
    function checkEdges(bytes memory b, uint256 cut) internal pure returns (bool) {
        uint256 n = b.length;
        uint256 head;
        assembly ("memory-safe") {
            head := shr(232, mload(add(b, 32)))
        }
        uint256 first = head >> 16;
        // An ASCII character is a space only as U+0020; anything else is looked up in the list.
        if (first < 0x80 ? first == 0x20 : (head >> 8 == 0xC2A0 || _isSpace3(head))) return false;
        if (_endsInSpace(b, n)) return false;
        return n <= cut || !_endsInSpace(b, _boundary(b, cut));
    }

    /// @dev A space separator is the last character of `b[0:end]`.
    function _endsInSpace(bytes memory b, uint256 end) private pure returns (bool) {
        uint256 tail;
        assembly ("memory-safe") {
            tail := shr(232, mload(add(add(b, 29), end)))
        }
        uint256 last = tail & 0xff;
        return last < 0x80 ? last == 0x20 : (tail & 0xffff == 0xC2A0 || _isSpace3(tail));
    }

    /// @dev The 3-byte space separators: U+1680, U+2000 to U+200A, U+202F, U+205F and U+3000.
    function _isSpace3(uint256 t) private pure returns (bool r) {
        assembly ("memory-safe") {
            r := or(
                or(or(eq(t, 0xE19A80), eq(t, 0xE280AF)), or(eq(t, 0xE2819F), eq(t, 0xE38080))),
                and(gt(t, 0xE2807F), lt(t, 0xE2808B))
            )
        }
    }

    /// @notice `a` as 40 lowercase hex digits, no `0x`; loop-free to stay under the atomic cap.
    /// @dev A test compares it with the plain loop.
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
            mstore(add(out, 8), spread(shr(128, v)))
            mstore(add(out, 40), spread(and(v, 0xffffffffffffffffffffffffffffffff)))
            mstore(out, 40)
        }
    }

    /// @notice The metadata account of `mint` (the program's PDA for "metadata", program, mint), with hand-written call data; reverts `PdaUnavailable` unless the precompile answers two words.
    function adapterMetadataPda(bytes32 mint) internal view returns (bytes32 pda) {
        bytes4 selector = ISystemProgramPrecompile.find_program_address.selector;
        bytes32 program = PROGRAM;
        bool good;
        assembly ("memory-safe") {
            let m := mload(0x40)
            // 484 bytes of call data, rounded up to 512: memory this block owns.
            mstore(0x40, add(m, 512))
            mstore(m, selector)
            let a := add(m, 4)
            mstore(a, program)
            mstore(add(a, 0x20), 0x40)
            mstore(add(a, 0x40), 3)
            mstore(add(a, 0x60), 0x60)
            mstore(add(a, 0x80), 0xc0)
            mstore(add(a, 0xa0), 0x120)
            mstore(add(a, 0xc0), 0x20)
            mstore(add(a, 0xe0), 8)
            mstore(add(a, 0x100), "metadata")
            mstore(add(a, 0x120), 0x20)
            mstore(add(a, 0x140), 32)
            mstore(add(a, 0x160), program)
            mstore(add(a, 0x180), 0x20)
            mstore(add(a, 0x1a0), 32)
            mstore(add(a, 0x1c0), mint)
            let ok := staticcall(gas(), SYSTEM_PROGRAM_PRECOMPILE, m, 484, m, 64)
            good := and(ok, eq(returndatasize(), 64))
            pda := mload(m)
        }
        if (!good) revert PdaUnavailable();
    }

    /// @notice True when `account` is the metadata PDA of `mint` for `bump` (one derivation).
    /// @dev False when the precompile refuses or answers other than one word. The bump need not
    /// be canonical: Metaplex refuses any other key in the same transaction. The call data is
    /// written by hand, equal to `abi.encodeCall` (a test compares).
    function isMetadataAccount(bytes32 account, bytes32 mint, uint8 bump) internal view returns (bool good) {
        bytes4 selector = ISystemProgramPrecompile.create_program_address.selector;
        bytes32 program = PROGRAM;
        assembly ("memory-safe") {
            let m := mload(0x40)
            // 516 bytes of call data, rounded up to 544: memory this block owns.
            mstore(0x40, add(m, 544))
            mstore(m, selector)
            let a := add(m, 4)
            mstore(a, program)
            mstore(add(a, 0x20), 0x60)
            mstore(add(a, 0x40), and(bump, 0xff))
            mstore(add(a, 0x60), 3)
            mstore(add(a, 0x80), 0x60)
            mstore(add(a, 0xa0), 0xc0)
            mstore(add(a, 0xc0), 0x120)
            mstore(add(a, 0xe0), 0x20)
            mstore(add(a, 0x100), 8)
            mstore(add(a, 0x120), "metadata")
            mstore(add(a, 0x140), 0x20)
            mstore(add(a, 0x160), 32)
            mstore(add(a, 0x180), program)
            mstore(add(a, 0x1a0), 0x20)
            mstore(add(a, 0x1c0), 32)
            mstore(add(a, 0x1e0), mint)
            // The answer overwrites the call data: true only for one word equal to `account`.
            let ok := staticcall(gas(), SYSTEM_PROGRAM_PRECOMPILE, m, 516, m, 32)
            good := and(ok, and(eq(returndatasize(), 32), eq(mload(m), account)))
        }
    }

    /// @notice The call data of `ICpi.invoke(PROGRAM, accounts, data)` for CreateMetadataAccountV3.
    /// @dev Hand-written, equal to `abi.encodeCall` (a test compares): the encoder would bloat the
    /// size-bound adapter. Accounts: metadata (w), mint, authority (signer), authority (signer, w),
    /// authority (signer), system program.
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
            mstore(add(p, 4), program)
            mstore(add(p, 36), 0x60)
            mstore(add(p, 68), 0x2c0)
            mstore(add(p, 100), 6)
            mstore(add(p, 132), metadata)
            mstore(add(p, 196), 1)
            mstore(add(p, 228), mint)
            mstore(add(p, 324), authority)
            mstore(add(p, 356), 1)
            mstore(add(p, 420), authority)
            mstore(add(p, 452), 1)
            mstore(add(p, 484), 1)
            mstore(add(p, 516), authority)
            mstore(add(p, 548), 1)
            mstore(add(p, 708), n)
            calldatacopy(add(p, 740), data.offset, n)
        }
    }

    /// @notice The borsh data of `CreateMetadataAccountV3`: name, symbol, uri and `isMutable`; nothing else set.
    /// @dev One allocation, equal to the `abi.encodePacked` form (a test compares).
    function createData(string memory name, string memory symbol, string memory uri, bool isMutable)
        internal
        pure
        returns (bytes memory out)
    {
        uint256 nl = bytes(name).length;
        uint256 sl = bytes(symbol).length;
        uint256 ul = bytes(uri).length;
        uint256 variant = CREATE_METADATA_ACCOUNT_V3;
        assembly ("memory-safe") {
            function le32(n) -> v {
                v := shl(
                    224,
                    or(
                        or(shl(24, and(n, 0xff)), shl(8, and(n, 0xff00))),
                        or(and(shr(8, n), 0xff00), and(shr(24, n), 0xff))
                    )
                )
            }
            out := mload(0x40)
            mstore(out, add(20, add(add(nl, sl), ul)))
            let p := add(out, 32)
            mstore(p, or(shl(248, variant), shr(8, le32(nl))))
            p := add(p, 5)
            for { let i := 0 } lt(i, nl) { i := add(i, 32) } { mstore(add(p, i), mload(add(add(name, 32), i))) }
            p := add(p, nl)
            mstore(p, le32(sl))
            p := add(p, 4)
            for { let i := 0 } lt(i, sl) { i := add(i, 32) } { mstore(add(p, i), mload(add(add(symbol, 32), i))) }
            p := add(p, sl)
            mstore(p, le32(ul))
            p := add(p, 4)
            for { let i := 0 } lt(i, ul) { i := add(i, 32) } { mstore(add(p, i), mload(add(add(uri, 32), i))) }
            p := add(p, ul)
            mstore(p, shl(208, iszero(iszero(isMutable))))
            mstore(0x40, and(add(p, 63), not(31)))
        }
    }

    /// @notice The call data of `ICpi.invoke(PROGRAM, accounts, data)` for UpdateMetadataAccountV2.
    /// @dev Accounts: metadata (w), update authority (signer).
    function updateInvokeCalldata(bytes32 metadata, bytes32 authority, bytes memory data)
        internal
        pure
        returns (bytes memory)
    {
        ICpi.AccountMeta[] memory accounts = new ICpi.AccountMeta[](2);
        accounts[0] = ICpi.AccountMeta(metadata, false, true);
        accounts[1] = ICpi.AccountMeta(authority, true, false);
        return abi.encodeCall(ICpi.invoke, (PROGRAM, accounts, data));
    }

    /// @notice The borsh data of `UpdateMetadataAccountV2`: name, symbol and uri set; the update authority changes only
    /// when `newAuthority` is set, and `lock` makes the metadata immutable. Nothing else changes.
    function updateData(string memory name, string memory symbol, string memory uri, bytes32 newAuthority, bool lock)
        internal
        pure
        returns (bytes memory)
    {
        return bytes.concat(
            bytes2(uint16(UPDATE_METADATA_ACCOUNT_V2) << 8 | 1),
            _le32(bytes(name).length),
            bytes(name),
            _le32(bytes(symbol).length),
            bytes(symbol),
            _le32(bytes(uri).length),
            bytes(uri),
            bytes5(0),
            newAuthority == bytes32(0) ? abi.encodePacked(bytes1(0)) : abi.encodePacked(bytes1(0x01), newAuthority),
            bytes1(0),
            lock ? abi.encodePacked(bytes2(0x0100)) : abi.encodePacked(bytes1(0))
        );
    }

    function _le32(uint256 n) private pure returns (bytes4) {
        return bytes4(uint32(((n & 0xff) << 24) | ((n & 0xff00) << 8) | ((n >> 8) & 0xff00) | ((n >> 24) & 0xff)));
    }
}
