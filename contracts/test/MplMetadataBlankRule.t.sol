// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {BlankRuleRef} from "./BlankRuleRef.sol";

/// @dev The library's checked names as external calls, so a test can read their reverts.
contract BlankRuleHarness {
    function romeName(bytes memory s) external pure returns (string memory) {
        return MplMetadataRef.romeName(string(s));
    }

    function romeSymbol(bytes memory s) external pure returns (string memory) {
        return MplMetadataRef.romeSymbol(string(s));
    }

    function requireName(bytes memory s) external pure {
        MplMetadata.requireName(string(s), true);
    }

    function requireSymbol(bytes memory s) external pure {
        MplMetadata.requireSymbol(string(s), true);
    }
}

// The blank-text rule of factory version 6: a name or symbol never contains U+2028, U+2029, U+2800, U+FFFC, U+1D159 or any Unicode 16.0.0
// Default_Ignorable_Code_Point (assigned or not: U+00AD, U+034F, U+061C, U+115F, U+1160, U+17B4 and U+17B5, U+180B to U+180F, U+200B to U+200F,
// U+202A to U+202E, U+2060 to U+206F, U+3164, U+FE00 to U+FE0F, U+FEFF, U+FFA0, U+FFF0 to U+FFF8, U+1BCA0 to U+1BCA3, U+1D173 to U+1D17A,
// U+E0000 to U+E0FFF), and never
// starts or ends, as a whole or as its cut to 25 bytes (a name) or 10 bytes (a symbol), with U+0020 or a Unicode space separator (U+00A0, U+1680,
// U+2000 to U+200A, U+202F, U+205F, U+3000). The differential against the earlier library and the plain reference is in MplMetadataLean.t.sol, the
// shared vectors' split in MplMetadataSharedVectors.t.sol; here are the named cases.
contract MplMetadataBlankRuleTest {
    BlankRuleHarness internal h;

    function setUp() public {
        h = new BlankRuleHarness();
    }

    function _assert(bool ok, string memory why) internal pure {
        require(ok, why);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    function _ascii(uint256 n) internal pure returns (bytes memory out) {
        out = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            out[i] = bytes1(uint8(65 + (i % 26)));
        }
    }

    function _nameRefused(bytes memory s) internal view returns (bool) {
        try h.romeName(s) returns (string memory) {
            return false;
        } catch (bytes memory err) {
            return keccak256(err) == keccak256(abi.encodeWithSelector(MplMetadata.BadName.selector));
        }
    }

    function _symbolRefused(bytes memory s) internal view returns (bool) {
        try h.romeSymbol(s) returns (string memory) {
            return false;
        } catch (bytes memory err) {
            return keccak256(err) == keccak256(abi.encodeWithSelector(MplMetadata.BadSymbol.selector));
        }
    }

    /// @dev `requireName` and `requireSymbol` (what the factory runs) give the same verdicts as `romeName` and `romeSymbol`.
    function _requireRefused(bytes memory s) internal view returns (bool nameRefused, bool symbolRefused) {
        try h.requireName(s) {}
        catch {
            nameRefused = true;
        }
        try h.requireSymbol(s) {}
        catch {
            symbolRefused = true;
        }
    }

    function _refusedBoth(bytes memory s, string memory why) internal view {
        _assert(_nameRefused(s) && _symbolRefused(s), string.concat("must be refused as a name and a symbol: ", why));
        (bool n, bool sy) = _requireRefused(s);
        _assert(n && sy, string.concat("requireName and requireSymbol must refuse: ", why));
    }

    function _acceptedBoth(bytes memory s, string memory why) internal view {
        _assert(!_nameRefused(s) && !_symbolRefused(s), string.concat("must be accepted as a name and a symbol: ", why));
        (bool n, bool sy) = _requireRefused(s);
        _assert(!n && !sy, string.concat("requireName and requireSymbol must accept: ", why));
    }

    function _hidden() internal pure returns (bytes[9] memory) {
        return [
            bytes(hex"e280a8"),
            hex"e280a9",
            hex"e1859f",
            hex"e185a0",
            hex"e385a4",
            hex"efbea0",
            hex"e2a080",
            hex"efbfbc", // U+FFFC
            hex"f09d8599" // U+1D159
        ];
    }

    /// @dev The first and the last code point of every default-ignorable range, and unassigned ones inside, as UTF-8.
    function _ignorable() internal pure returns (bytes[34] memory) {
        return [
            bytes(hex"c2ad"), // U+00AD
            hex"cd8f", // U+034F
            hex"d89c", // U+061C
            hex"e1859f", // U+115F
            hex"e185a0", // U+1160
            hex"e19eb4", // U+17B4
            hex"e19eb5", // U+17B5
            hex"e1a08b", // U+180B
            hex"e1a08c", // U+180C
            hex"e1a08d", // U+180D
            hex"e1a08e", // U+180E
            hex"e1a08f", // U+180F
            hex"e2808b", // U+200B
            hex"e2808d", // U+200D, the zero width joiner
            hex"e2808f", // U+200F
            hex"e280aa", // U+202A
            hex"e280ae", // U+202E
            hex"e281a0", // U+2060
            hex"e281a5", // U+2065, unassigned
            hex"e281af", // U+206F
            hex"e385a4", // U+3164
            hex"efb880", // U+FE00
            hex"efb88f", // U+FE0F, the emoji variation selector
            hex"efbbbf", // U+FEFF
            hex"efbea0", // U+FFA0
            hex"efbfb0", // U+FFF0, unassigned
            hex"efbfb8", // U+FFF8, unassigned
            hex"f09bb2a0", // U+1BCA0
            hex"f09bb2a3", // U+1BCA3
            hex"f09d85b3", // U+1D173
            hex"f09d85ba", // U+1D17A
            hex"f3a08080", // U+E0000, unassigned
            hex"f3a083bf", // U+E00FF, unassigned
            hex"f3a0bfbf" // U+E0FFF, unassigned
        ];
    }

    /// @dev The code point on each side of a default-ignorable range: not default-ignorable, not Cc or Cf, not a hidden blank.
    function _ignorableNeighbours() internal pure returns (bytes[16] memory) {
        return [
            bytes(hex"c2ac"), // U+00AC
            hex"c2ae", // U+00AE
            hex"cd8e", // U+034E
            hex"cd90", // U+0350
            hex"e19eb3", // U+17B3
            hex"e19eb6", // U+17B6
            hex"e1a08a", // U+180A
            hex"e1a090", // U+1810
            hex"e385a3", // U+3163
            hex"e385a5", // U+3165
            hex"efb890", // U+FE10
            hex"efbea1", // U+FFA1
            hex"efbfaf", // U+FFEF
            hex"efbfbd", // U+FFFD
            hex"f09bb2a4", // U+1BCA4
            hex"f3a18080" // U+E1000
        ];
    }

    function _separators() internal pure returns (bytes[17] memory) {
        return [
            bytes(hex"20"),
            hex"c2a0",
            hex"e19a80",
            hex"e28080",
            hex"e28081",
            hex"e28082",
            hex"e28083",
            hex"e28084",
            hex"e28085",
            hex"e28086",
            hex"e28087",
            hex"e28088",
            hex"e28089",
            hex"e2808a",
            hex"e280af",
            hex"e2819f",
            hex"e38080"
        ];
    }

    // ----- hidden blanks, anywhere -----

    function test_AHiddenBlankIsRefusedAloneAtEitherEdgeInsideAndPastTheCut() public view {
        bytes[9] memory hidden = _hidden();
        for (uint256 i = 0; i < hidden.length; i++) {
            bytes memory c = hidden[i];
            _refusedBoth(c, "alone");
            _refusedBoth(bytes.concat("AB", c), "last");
            _refusedBoth(bytes.concat(c, "AB"), "first");
            _refusedBoth(bytes.concat("AB", c, "CD"), "inside");
            _refusedBoth(bytes.concat(_ascii(40), c), "past the cut of the name");
            _refusedBoth(bytes.concat(_ascii(12), c, "Z"), "past the cut of the symbol");
        }
    }

    function test_AnyDefaultIgnorableCodePointIsRefusedAloneAtEitherEdgeInsideAndPastTheCut() public view {
        bytes[34] memory ignorable = _ignorable();
        for (uint256 i = 0; i < ignorable.length; i++) {
            bytes memory c = ignorable[i];
            _refusedBoth(c, "alone");
            _refusedBoth(bytes.concat("AB", c), "last");
            _refusedBoth(bytes.concat(c, "AB"), "first");
            _refusedBoth(bytes.concat("AB", c, "CD"), "inside");
            _refusedBoth(bytes.concat(_ascii(40), c), "past the cut of the name");
            _refusedBoth(bytes.concat(_ascii(12), c, "Z"), "past the cut of the symbol");
        }
    }

    function test_TheCodePointsNextToTheDefaultIgnorableRangesPass() public view {
        bytes[16] memory near = _ignorableNeighbours();
        for (uint256 i = 0; i < near.length; i++) {
            _acceptedBoth(bytes.concat("AB", near[i], "CD"), "a neighbour of a default-ignorable range");
        }
    }

    function test_EmojiThatNeedAVariationSelectorOrAJoinerAreRefused() public view {
        _refusedBoth(bytes.concat(hex"e29da4", hex"efb88f"), "a heart with the emoji variation selector");
        _refusedBoth(bytes.concat(hex"f09f91a8", hex"e2808d", hex"f09f92bb"), "a man technologist, joined");
        _refusedBoth(bytes.concat("AB", hex"f09f87ba", hex"f3a0818f"), "a tag character after a flag");
        _acceptedBoth(bytes.concat("AB", hex"f09f9880"), "an emoji that needs neither");
    }

    function _sameRange(uint256 from, uint256 to, uint256 step, string memory why) internal pure {
        for (uint256 cp = from; cp <= to; cp += step) {
            _assert(MplMetadata.isDefaultIgnorable(cp) == BlankRuleRef.isDefaultIgnorable(cp), why);
        }
    }

    function test_TheDefaultIgnorableSetMatchesTheReferenceAroundEveryRangeAndAcrossTheWholeSpace() public pure {
        _sameRange(0, 0x3200, 1, "a code point below U+3200 differs");
        _sameRange(0xF800, 0x10200, 1, "a code point near U+FFFF differs");
        _sameRange(0x1BC00, 0x1BD00, 1, "a code point near U+1BCA0 differs");
        _sameRange(0x1D100, 0x1D200, 1, "a code point near U+1D173 differs");
        _sameRange(0xDFF00, 0xE1100, 1, "a code point near U+E0000 differs");
        _sameRange(0x3200, 0x110000, 101, "a sampled code point differs");
    }

    function test_TheCodePointsNextToTheHiddenBlanksPass() public view {
        // U+2027, U+202A is a format character (refused by the older rule), so the neighbours that pass are the ones the table never named.
        bytes[11] memory near = [
            bytes(hex"e280a7"), // U+2027 hyphenation point
            hex"e1859e", // U+115E
            hex"e185a1", // U+1161
            hex"e385a3", // U+3163
            hex"e385a5", // U+3165
            hex"efbe9f", // U+FF9F
            hex"efbea1", // U+FFA1
            hex"e2a081", // U+2801
            hex"efbfbd", // U+FFFD
            hex"f09d8598", // U+1D158
            hex"f09d859a" // U+1D15A
        ];
        for (uint256 i = 0; i < near.length; i++) {
            _acceptedBoth(bytes.concat("AB", near[i], "CD"), "a neighbour of a hidden blank");
        }
    }

    // ----- space separators, only at the edges -----

    function test_ASpaceOrASeparatorStartingOrEndingTheWholeTextIsRefused() public view {
        bytes[17] memory seps = _separators();
        for (uint256 i = 0; i < seps.length; i++) {
            bytes memory c = seps[i];
            _refusedBoth(c, "alone");
            _refusedBoth(bytes.concat("AB", c), "last");
            _refusedBoth(bytes.concat(c, "AB"), "first");
            _refusedBoth(bytes.concat(c, "AB", c), "both edges");
            _acceptedBoth(bytes.concat("A", c, "B"), "inside");
            _acceptedBoth(bytes.concat("A", c, "B", c, "C"), "twice inside");
        }
    }

    function test_AnAsciiSpaceAtTheEdgesOfAFamiliarName() public view {
        _refusedBoth("USDT ", "a trailing space");
        _refusedBoth(" USDT", "a leading space");
        _refusedBoth(" ", "a space alone");
        _acceptedBoth("Tether USD", "a space inside");
        _acceptedBoth("USDT", "the symbol");
    }

    // ----- the cut, at 25 bytes for a name and 10 for a symbol -----

    function test_ANameWhoseCutAt25BytesEndsInASpaceIsRefusedAndASymbolOfTheSameTextIsNot() public view {
        // 24 letters, a space at byte 25, three more letters: the whole ends in a letter, the 25-byte cut ends in the space.
        bytes memory text = bytes.concat(_ascii(24), " ", "XYZ");
        _assert(_nameRefused(text), "the name's cut ends in a space");
        // As a symbol the cut is at 10 bytes, 10 letters: it passes.
        _assert(!_symbolRefused(text), "the symbol's cut is 10 letters");
        (bool n,) = _requireRefused(text);
        _assert(n, "requireName refuses it as well");
    }

    function test_ASymbolWhoseCutAt10BytesEndsInASpaceIsRefusedAndANameOfTheSameTextIsNot() public view {
        bytes memory text = bytes.concat("ABCDEFGHI", " ", "JK");
        _assert(_symbolRefused(text), "the symbol's cut ends in a space");
        _assert(!_nameRefused(text), "the name keeps all of it");
        (, bool sy) = _requireRefused(text);
        _assert(sy, "requireSymbol refuses it as well");
    }

    function test_AMultiByteSeparatorAtTheEndOfTheCutIsRefusedAndOneThatStraddlesItIsNot() public view {
        // U+3000 (3 bytes) on bytes 7 to 9: the 10-byte cut ends with it.
        _assert(_symbolRefused(bytes.concat("ABCDEFG", hex"e38080", "XY")), "U+3000 ends the cut");
        // On bytes 8 to 10 it does not fit: the cut falls back to byte 8, after a letter.
        _assert(!_symbolRefused(bytes.concat("ABCDEFGH", hex"e38080", "XY")), "U+3000 straddles the cut");
        // U+00A0 (2 bytes) on bytes 8 and 9.
        _assert(_symbolRefused(bytes.concat("ABCDEFGH", hex"c2a0", "X")), "U+00A0 ends the cut");
        _assert(!_symbolRefused(bytes.concat("ABCDEFGHI", hex"c2a0", "X")), "U+00A0 straddles the cut");
        // The same at 25 bytes in a name.
        _assert(_nameRefused(bytes.concat(_ascii(22), hex"e28083", "XY")), "U+2003 ends the name's cut");
        _assert(!_nameRefused(bytes.concat(_ascii(23), hex"e28083", "XY")), "U+2003 straddles the name's cut");
    }

    function test_ATextAtItsCutExactlyIsCheckedAsAWholeOnly() public view {
        // A 10-byte symbol ending in a space is refused as a whole; a 10-byte symbol is its own cut.
        _assert(_symbolRefused("ABCDEFGHI "), "the whole ends in a space");
        _acceptedBoth("ABCDEFGHIJ", "a plain 10-byte text");
    }

    // ----- what still passes -----

    function test_FamiliarNamesAndSymbolsPass() public view {
        _assert(_eq(h.romeName("Tether USD"), "Tether USD (Rome)"), "Tether USD");
        _assert(_eq(h.romeSymbol("USDT"), "USDT"), "USDT");
        _assert(
            _eq(h.romeName(_ascii(30)), string.concat(string(_ascii(25)), " (Rome)")), "a 30-byte name is cut at 25"
        );
        _assert(_eq(h.romeSymbol(_ascii(12)), string(_ascii(10))), "a 12-byte symbol is cut at 10");
        // A multi-byte name cut on a boundary: 23 letters and a 3-byte euro sign end at byte 26, so the cut keeps the 23.
        _assert(
            _eq(h.romeName(bytes.concat(_ascii(23), unicode"€", "Z")), string.concat(string(_ascii(23)), " (Rome)")),
            "cut on a boundary"
        );
    }

    function test_TheOlderRulesStillApplyNextToTheNewOne() public view {
        _assert(_nameRefused(""), "empty");
        _assert(_nameRefused("NO_NAME") && _symbolRefused("NO_SYMBOL"), "the fallback texts");
        _assert(_nameRefused(hex"e2808b") && _symbolRefused(hex"41e2808b"), "a format character");
        _assert(_nameRefused(hex"ff") && _symbolRefused(hex"c3"), "bad UTF-8");
    }

    // ----- cost -----

    function test_TheEdgeChecksAddLittle() public view {
        uint256 g0 = gasleft();
        MplMetadata.requireName("Tether USD (Bridged) token name", true);
        uint256 withEdges = g0 - gasleft();
        uint256 g1 = gasleft();
        MplMetadata.checkText(bytes("Tether USD (Bridged) token name"), MplMetadata.NO_NAME_HASH, true);
        uint256 without = g1 - gasleft();
        _assert(withEdges < without + 2_000, "the edge checks cost more than expected");
    }
}
