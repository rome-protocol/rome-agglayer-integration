// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

/// @dev The blank-text rule of factory version 6 as a plain reference, by decoded code points, for valid UTF-8 only: no hidden blank and no Unicode
/// Default_Ignorable_Code_Point (DerivedCoreProperties, 16.0.0, as ranges) anywhere,
/// no space separator at the start, the end or the end of the cut. The library under test matches bytes instead, so the two do not share a path.
/// It allocates nothing, so the long loops of the tests keep their memory.
library BlankRuleRef {
    function isSeparator(uint256 c) internal pure returns (bool) {
        return c == 0x20 || c == 0xA0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200A) || c == 0x202F || c == 0x205F
            || c == 0x3000;
    }

    /// @dev DerivedCoreProperties' Default_Ignorable_Code_Point ranges, Unicode 16.0.0, assigned and unassigned.
    function isDefaultIgnorable(uint256 c) internal pure returns (bool) {
        if (c < 0xAD) return false;
        return _in(c, 0xAD, 0xAD) || _in(c, 0x34F, 0x34F) || _in(c, 0x61C, 0x61C) || _in(c, 0x115F, 0x1160)
            || _in(c, 0x17B4, 0x17B5) || _in(c, 0x180B, 0x180F) || _in(c, 0x200B, 0x200F) || _in(c, 0x202A, 0x202E)
            || _in(c, 0x2060, 0x206F) || _in(c, 0x3164, 0x3164) || _in(c, 0xFE00, 0xFE0F) || _in(c, 0xFEFF, 0xFEFF)
            || _in(c, 0xFFA0, 0xFFA0) || _in(c, 0xFFF0, 0xFFF8) || _in(c, 0x1BCA0, 0x1BCA3) || _in(c, 0x1D173, 0x1D17A)
            || _in(c, 0xE0000, 0xE0FFF);
    }

    function _in(uint256 c, uint256 lo, uint256 hi) private pure returns (bool) {
        return c >= lo && c <= hi;
    }

    function isHidden(uint256 c) internal pure returns (bool) {
        return c == 0x2028 || c == 0x2029 || c == 0x2800 || c == 0xFFFC || c == 0x1D159 || isDefaultIgnorable(c);
    }

    /// @dev The code point that starts at byte `i` of valid UTF-8, and its length in bytes.
    function at(bytes memory b, uint256 i) internal pure returns (uint256 cp, uint256 len) {
        uint256 c = uint8(b[i]);
        len = c < 0x80 ? 1 : c < 0xE0 ? 2 : c < 0xF0 ? 3 : 4;
        cp = len == 1 ? c : c & (0xFF >> (len + 1));
        for (uint256 j = 1; j < len; j++) {
            cp = (cp << 6) | (uint8(b[i + j]) & 0x3F);
        }
    }

    function hasHidden(bytes memory b) internal pure returns (bool) {
        uint256 i;
        while (i < b.length) {
            (uint256 cp, uint256 len) = at(b, i);
            if (isHidden(cp)) return true;
            i += len;
        }
        return false;
    }

    function hasDefaultIgnorable(bytes memory b) internal pure returns (bool) {
        uint256 i;
        while (i < b.length) {
            (uint256 cp, uint256 len) = at(b, i);
            if (isDefaultIgnorable(cp)) return true;
            i += len;
        }
        return false;
    }

    /// @dev True when a space separator starts `b`, ends it, or ends its cut to `cutBytes` bytes.
    function hasEdgeSpace(bytes memory b, uint256 cutBytes) internal pure returns (bool) {
        uint256 i;
        uint256 first;
        uint256 last;
        uint256 atCut;
        while (i < b.length) {
            (uint256 cp, uint256 len) = at(b, i);
            if (i == 0) first = cp;
            i += len;
            last = cp;
            if (i <= cutBytes) atCut = cp;
        }
        return isSeparator(first) || isSeparator(last) || (b.length > cutBytes && isSeparator(atCut));
    }

    /// @dev What the rule adds to the old one, for valid UTF-8 the old rule accepted: false when it now refuses.
    function accepts(bytes memory b, uint256 cutBytes) internal pure returns (bool) {
        return !hasHidden(b) && !hasEdgeSpace(b, cutBytes);
    }
}
