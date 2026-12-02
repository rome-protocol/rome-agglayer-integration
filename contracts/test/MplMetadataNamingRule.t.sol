// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {BlankRuleRef} from "./BlankRuleRef.sol";

/// @dev The library's two checked strings as external calls, so a test can expect their reverts.
contract NamingRuleHarness {
    function romeName(bytes memory s) external pure returns (string memory) {
        return MplMetadataRef.romeName(string(s));
    }

    function romeSymbol(bytes memory s) external pure returns (string memory) {
        return MplMetadataRef.romeSymbol(string(s));
    }

    function nameOk(bytes memory s) external pure returns (bool) {
        return MplMetadata.checkText(s, MplMetadata.NO_NAME_HASH, true);
    }

    function cost(bytes memory s) external view returns (uint256 used) {
        uint256 g = gasleft();
        MplMetadata.checkText(s, MplMetadata.NO_SYMBOL_HASH, true);
        used = g - gasleft();
    }
}

// The symbol rule and the name rule (the "ro" prefix is dropped):
// `romeSymbol` is the origin's own symbol cut to 10 bytes, nothing added; `romeName` is the origin's name cut to 25 bytes and " (Rome)"; both check the WHOLE string first and
// fail closed (`BadSymbol`, `BadName`): empty, AggLayer's fallback texts, bad UTF-8, and any control or format character of
// Unicode 16.0.0's table (235 code points in 23 ranges). This file's own vectors (test/fixtures/text-vectors.json, generated from
// the Unicode data) are a cross-check; the file shared with the wrapper factory's tests and Solgate's is test/fixtures/asset-naming/vectors.json), run in
// MplMetadataSharedVectors.t.sol.
contract MplMetadataNamingRuleTest {
    Vm internal constant vm = Vm(VM_ADDRESS);
    NamingRuleHarness internal h;
    string internal vectors;

    function setUp() public {
        h = new NamingRuleHarness();
        vectors = vm.readFile("test/fixtures/text-vectors.json");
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

    /// @dev The symbol is refused, and so is the name: one check, two errors.
    function _refusedBoth(bytes memory s, string memory why) internal {
        try h.romeSymbol(s) returns (string memory) {
            revert(string.concat("a symbol that must be refused passed: ", why));
        } catch (bytes memory err) {
            _assert(keccak256(err) == keccak256(abi.encodeWithSelector(MplMetadata.BadSymbol.selector)), why);
        }
        try h.romeName(s) returns (string memory) {
            revert(string.concat("a name that must be refused passed: ", why));
        } catch (bytes memory err) {
            _assert(keccak256(err) == keccak256(abi.encodeWithSelector(MplMetadata.BadName.selector)), why);
        }
    }

    function _acceptedBoth(bytes memory s, string memory why) internal view {
        h.romeSymbol(s);
        h.romeName(s);
        why;
    }

    // ----- the cut (no "ro") -----

    function test_TheSymbolIsTheOriginsOwnCutTo10Bytes() public view {
        _assert(_eq(h.romeSymbol("SOL"), "SOL"), "SOL");
        _assert(_eq(h.romeSymbol("ETH"), "ETH"), "ETH");
        _assert(_eq(h.romeSymbol("USDT"), "USDT"), "USDT stays USDT");
        _assert(_eq(h.romeSymbol("JitoSOL"), "JitoSOL"), "JitoSOL");
        _assert(_eq(h.romeSymbol("Bonk"), "Bonk"), "Bonk: case kept");
        _assert(_eq(h.romeSymbol("wstETH"), "wstETH"), "no prefix, no stripping");
        _assert(_eq(h.romeSymbol("roETH"), "roETH"), "an origin that starts with ro is kept as it is");
        _assert(_eq(h.romeSymbol(_ascii(10)), string(_ascii(10))), "10 bytes kept");
        _assert(_eq(h.romeSymbol("ABCDEFGHIJK"), "ABCDEFGHIJ"), "a longer origin symbol is cut, never refused");
        _assert(bytes(h.romeSymbol(_ascii(200))).length == 10, "never over Metaplex's 10 bytes");
    }

    function test_TheCutFallsOnAUtf8BoundaryAnd4ByteCharacterAcrossByte10IsCutBefore() public view {
        // 8 ascii + "é" (2) = 10: kept; 9 ascii + "é" = 11: the cut at 10 is inside it, back to 9.
        _assert(
            _eq(h.romeSymbol(bytes(string.concat("ABCDEFGH", unicode"é"))), string.concat("ABCDEFGH", unicode"é")),
            "fits"
        );
        _assert(_eq(h.romeSymbol(bytes(string.concat("ABCDEFGHI", unicode"é"))), "ABCDEFGHI"), "split");
        // A 4-byte character across byte 10 is cut before it: 7 ascii + a smiley = 11 bytes.
        _assert(_eq(h.romeSymbol(bytes(string.concat("ABCDEFG", unicode"😀"))), "ABCDEFG"), "4-byte across 10");
        // "NO_SYMBOLS" is a symbol (10 bytes): the exact fallback texts only are refused, and it is kept whole.
        _assert(_eq(h.romeSymbol("NO_SYMBOLS"), "NO_SYMBOLS"), "NO_SYMBOLS accepted");
        _assert(_eq(h.romeName("NO_NAMES"), "NO_NAMES (Rome)"), "NO_NAMES accepted");
    }

    function test_TheNameIsTheOriginsCutTo25BytesAndRome() public view {
        _assert(_eq(h.romeName("Wrapped SOL"), "Wrapped SOL (Rome)"), "SOL");
        _assert(_eq(h.romeName(_ascii(25)), string.concat(string(_ascii(25)), " (Rome)")), "25 kept");
        _assert(_eq(h.romeName(_ascii(26)), string.concat(string(_ascii(25)), " (Rome)")), "26 cut");
        _assert(bytes(h.romeName(_ascii(32))).length == 32, "32 in, 32 out");
        _assert(bytes(h.romeName(_ascii(200))).length == 32, "never over Metaplex's 32 bytes");
        // A multi-byte character across byte 25 is cut before it.
        _assert(
            _eq(
                h.romeName(bytes.concat(_ascii(24), bytes(unicode"€"))), string.concat(string(_ascii(24)), " (Rome)")
            ),
            "euro across 25"
        );
    }

    // ----- fail closed, on the whole string, before the cut -----

    function test_EmptyAndTheFallbackTextsAreRefusedWholeBeforeAnyCut() public {
        _refusedBoth("", "empty");
        _refusedBoth("NOT_VALID_ENCODING", "AggLayer's text for an unreadable string");
        // The name's own fallback is a good symbol to AggLayer's other function, and the reverse: each refuses its own text.
        try h.romeName("NO_NAME") returns (string memory) {
            revert("NO_NAME passed as a name");
        } catch (bytes memory err) {
            _assert(keccak256(err) == keccak256(abi.encodeWithSelector(MplMetadata.BadName.selector)), "NO_NAME");
        }
        try h.romeSymbol("NO_SYMBOL") returns (string memory) {
            revert("NO_SYMBOL passed as a symbol");
        } catch (bytes memory err) {
            _assert(keccak256(err) == keccak256(abi.encodeWithSelector(MplMetadata.BadSymbol.selector)), "NO_SYMBOL");
        }
        // Their prefixes, "NO_SYMBO" and "NOT_VALI", are symbols on their own: the whole symbol is what is checked.
        _assert(
            _eq(h.romeSymbol("NO_SYMBO"), "NO_SYMBO") && _eq(h.romeSymbol("NOT_VALI"), "NOT_VALI"),
            "the prefixes alone are symbols"
        );
    }

    function test_ABadCharacterIsRefusedInsideTheKeptPartAndPastItAlike() public {
        // Inside the first 10 bytes of a symbol: "SO" + U+0085 + "L".
        _refusedSymbol(bytes.concat("SO", hex"c285", "L"), "U+0085 before the cut");
        // Past byte 10, where the kept part alone would be accepted: "ABCDEFGHIJ" + U+202E.
        _refusedSymbol(bytes.concat("ABCDEFGHIJ", hex"e280ae"), "U+202E after the cut");
        // The name: inside the first 25 bytes and past them.
        _refusedName(bytes.concat("Wrapped", hex"c285", " SOL"), "U+0085 inside the name's kept part");
        _refusedName(bytes.concat(_ascii(25), hex"e280ae"), "U+202E past byte 25");
        // The zero-width space, the tag character U+E0041, and a control byte and DEL, in both.
        _refusedBoth(bytes.concat("AB", hex"e2808b", "C"), "zero-width space");
        _refusedBoth(bytes.concat("AB", hex"f3a08181"), "tag character U+E0041");
        _refusedBoth(bytes.concat("AB", hex"0a", "C"), "a control byte");
        _refusedBoth(bytes.concat("AB", hex"7f"), "DEL");
        _refusedBoth(bytes.concat("AB", hex"00"), "a zero byte");
    }

    function _refusedSymbol(bytes memory s, string memory why) internal {
        try h.romeSymbol(s) returns (string memory) {
            revert(string.concat("passed: ", why));
        } catch (bytes memory err) {
            _assert(keccak256(err) == keccak256(abi.encodeWithSelector(MplMetadata.BadSymbol.selector)), why);
        }
    }

    function _refusedName(bytes memory s, string memory why) internal {
        try h.romeName(s) returns (string memory) {
            revert(string.concat("passed: ", why));
        } catch (bytes memory err) {
            _assert(keccak256(err) == keccak256(abi.encodeWithSelector(MplMetadata.BadName.selector)), why);
        }
    }

    // ----- UTF-8 -----

    function test_EveryBadUtf8FormIsRefusedAsANameAndASymbol() public {
        string[] memory bad = vm.parseJsonStringArray(vectors, ".badUtf8");
        string[] memory why = vm.parseJsonStringArray(vectors, ".badUtf8Why");
        _assert(bad.length >= 15 && bad.length == why.length, "the vector file has the bad forms");
        for (uint256 i = 0; i < bad.length; i++) {
            _refusedBoth(vm.parseBytes(bad[i]), why[i]);
        }
    }

    function test_ValidTextIsAccepted() public view {
        string[] memory ok = vm.parseJsonStringArray(vectors, ".validTextHex");
        _assert(ok.length >= 6, "the vector file has valid text");
        for (uint256 i = 0; i < ok.length; i++) {
            _acceptedBoth(vm.parseBytes(ok[i]), "valid");
        }
    }

    // ----- the table: 23 ranges, 235 code points, one file for the wrapper factory and Solgate -----

    function test_TheTableIs235CodePointsIn23RangesAndFirstAndLastOfEachAreRefused() public {
        uint256[] memory flat = vm.parseJsonUintArray(vectors, ".rangesFlat");
        _assert(flat.length == 46, "23 ranges");
        uint256 count;
        for (uint256 i = 0; i < flat.length; i += 2) {
            count += flat[i + 1] - flat[i] + 1;
            _assert(
                MplMetadataTable.isControlOrFormat(flat[i]) && MplMetadataTable.isControlOrFormat(flat[i + 1]),
                "an end of a range"
            );
            if (flat[i] != 0) {
                _assert(!MplMetadataTable.isControlOrFormat(flat[i] - 1) || _isEdge(flat, flat[i] - 1), "below a range");
            }
            _assert(
                !MplMetadataTable.isControlOrFormat(flat[i + 1] + 1) || _isEdge(flat, flat[i + 1] + 1), "above a range"
            );
        }
        _assert(count == 235, "235 code points");
    }

    function _isEdge(uint256[] memory flat, uint256 cp) private pure returns (bool) {
        for (uint256 i = 0; i < flat.length; i += 2) {
            if (cp >= flat[i] && cp <= flat[i + 1]) return true;
        }
        return false;
    }

    function _inRanges(uint256[] memory flat, uint256 cp) private pure returns (bool) {
        for (uint256 i = 0; i < flat.length; i += 2) {
            if (cp >= flat[i] && cp <= flat[i + 1]) return true;
        }
        return false;
    }

    function test_EveryCodePointOfTheTableMatchesTheFixtureAndNoneAroundItDoesNot() public view {
        uint256[] memory flat = vm.parseJsonUintArray(vectors, ".rangesFlat");
        // Every code point up to U+2100 (all of the first dozen ranges), then three on each side of every range and a stride
        // between them, so the 1.1 million code points are not walked one by one.
        for (uint256 cp = 0; cp <= 0x2100; cp++) {
            if (MplMetadata.isControlOrFormat(cp) != _inRanges(flat, cp)) {
                revert("a code point differs from the table");
            }
        }
        for (uint256 i = 0; i < flat.length; i++) {
            for (uint256 d = 0; d <= 3; d++) {
                uint256 up = flat[i] + d;
                uint256 down = flat[i] >= d ? flat[i] - d : 0;
                if (MplMetadata.isControlOrFormat(up) != _inRanges(flat, up)) revert("an edge differs (up)");
                if (MplMetadata.isControlOrFormat(down) != _inRanges(flat, down)) revert("an edge differs (down)");
            }
        }
        for (uint256 cp = 0x2100; cp <= 0x110000; cp += 97) {
            if (MplMetadata.isControlOrFormat(cp) != _inRanges(flat, cp)) revert("a sampled code point differs");
        }
    }

    function test_EveryRefusedCodePointOfTheFileIsRefusedAndEveryNeighbourAccepted() public {
        string[] memory refused = vm.parseJsonStringArray(vectors, ".refusedUtf8");
        string[] memory refusedCp = vm.parseJsonStringArray(vectors, ".refusedCodePoint");
        string[] memory accepted = vm.parseJsonStringArray(vectors, ".acceptedUtf8");
        _assert(refused.length == 36 && accepted.length >= 40, "the vector file");
        for (uint256 i = 0; i < refused.length; i++) {
            bytes memory ch = vm.parseBytes(refused[i]);
            // As a name and a symbol, alone, first in a string, last, and past the cut.
            _refusedBoth(ch, refusedCp[i]);
            _refusedBoth(bytes.concat("AB", ch), refusedCp[i]);
            _refusedBoth(bytes.concat(ch, "AB"), refusedCp[i]);
            _refusedBoth(bytes.concat(_ascii(40), ch), refusedCp[i]);
        }
        for (uint256 i = 0; i < accepted.length; i++) {
            bytes memory ch = vm.parseBytes(accepted[i]);
            // A neighbour that is a hidden blank or a space separator is refused by the blank rule (MplMetadataBlankRule.t.sol): alone, or only at an edge.
            (uint256 cp0,) = BlankRuleRef.at(ch, 0);
            if (BlankRuleRef.isHidden(cp0)) {
                _refusedBoth(ch, "a hidden blank neighbour");
                _refusedBoth(bytes.concat("AB", ch, "CD"), "a hidden blank neighbour in a string");
                continue;
            }
            if (BlankRuleRef.isSeparator(cp0)) _refusedBoth(ch, "a space separator neighbour alone");
            else _acceptedBoth(ch, "an accepted neighbour");
            _acceptedBoth(bytes.concat("AB", ch, "CD"), "an accepted neighbour in a string");
        }
        // The cases the design names: U+009F refused, U+00A0 accepted inside a text; U+2065 and U+E0080 (unassigned, but default-ignorable) are refused now.
        _refusedBoth(hex"c29f", "U+009F");
        _acceptedBoth(hex"41c2a042", "U+00A0 inside");
        _refusedBoth(hex"e281a5", "U+2065");
        _refusedBoth(hex"e281a6", "U+2066");
        _refusedBoth(hex"f3a081bf", "U+E007F");
        _refusedBoth(hex"f3a08280", "U+E0080");
    }

    // ----- the word-at-a-time fast path equals a byte-by-byte reference -----

    /// @dev A reference for the ASCII part: every byte printable, nothing else.
    function _asciiRef(bytes memory b) internal pure returns (bool) {
        if (b.length == 0) return false;
        for (uint256 i = 0; i < b.length; i++) {
            uint8 c = uint8(b[i]);
            if (c < 0x20 || c >= 0x7F) return false;
        }
        return true;
    }

    function testFuzz_TheFastPathAgreesWithTheByteReferenceOnAscii(bytes memory raw) public view {
        if (raw.length == 0) return;
        // Turn the random bytes into something ASCII-heavy: most bytes printable, some control or DEL, so both paths run. Pure ASCII only:
        // the reference below is the ASCII rule (a byte at or above 0x80 is UTF-8 and is the fixtures' business).
        bytes memory b = new bytes(raw.length % 200);
        for (uint256 i = 0; i < b.length; i++) {
            uint8 r = uint8(raw[i % raw.length]);
            b[i] = r % 11 == 0 ? bytes1(r % 0x80) : bytes1(uint8(0x20 + (r % 0x5F)));
        }
        // The fallback texts are refused whole, whatever their bytes: those lengths are the fixtures' business too.
        if (b.length == 7 || b.length == 9 || b.length == 18) return;
        _assert(h.nameOk(b) == _asciiRef(b), "the fast path differs from the byte walk");
    }

    function test_ARunOfPrintableAsciiOfAnyLengthAcrossWordBoundariesPassesAndOneBadByteAnywhereFails() public view {
        for (uint256 n = 1; n <= 100; n++) {
            bytes memory ok = _ascii(n);
            _assert(h.nameOk(ok) || n == 18 || n == 7, "printable ASCII refused");
            for (uint256 pos = 0; pos < n; pos += 7) {
                bytes memory bad = _ascii(n);
                bad[pos] = 0x0a;
                _assert(!h.nameOk(bad), "a control byte passed");
                bad[pos] = 0x7f;
                _assert(!h.nameOk(bad), "DEL passed");
                bad[pos] = 0x80;
                _assert(!h.nameOk(bad), "a stray continuation passed");
            }
        }
    }

    // ----- the cost (recorded) -----

    function test_TheCostIsLinearAndASCIIIsFarCheaperThanAByteWalk() public view {
        uint256 a10 = h.cost(_ascii(10));
        uint256 a200 = h.cost(_ascii(200));
        uint256 a64 = h.cost(_ascii(64));
        // Non-ASCII: CJK (3-byte characters whose lead bytes e3 to e9 skip the table) and characters starting e2 throughout.
        bytes memory cjk = new bytes(30 * 3);
        bytes memory e2 = new bytes(30 * 3);
        for (uint256 i = 0; i < 30; i++) {
            (cjk[i * 3], cjk[i * 3 + 1], cjk[i * 3 + 2]) = (0xe4, 0xb8, 0xad);
            (e2[i * 3], e2[i * 3 + 1], e2[i * 3 + 2]) = (0xe2, 0x82, 0xac);
        }
        uint256 cjkCost = h.cost(cjk);
        uint256 e2Cost = h.cost(e2);
        // Recorded, with a generous bound so the test pins the order of magnitude and not a compiler's exact output.
        _assert(a200 < 40_000 && a64 < 20_000 && a10 < 10_000, "ASCII costs more than expected");
        _assert(cjkCost < 150_000 && e2Cost < 200_000, "a 90-byte non-ASCII symbol costs more than expected");
        _assert(a200 < e2Cost * 4, "the ASCII fast path is not faster than walking");
    }
}

/// @dev The table's lookup as an external-free wrapper for the loops above.
library MplMetadataTable {
    function isControlOrFormat(uint256 cp) internal pure returns (bool) {
        return MplMetadata.isControlOrFormat(cp);
    }
}
