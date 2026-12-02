// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {ISystemProgramPrecompile, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {MplMetadataV2} from "./legacy/MplMetadataV2.sol";
import {MplMetadataCut} from "./legacy/MplMetadataCut.sol";
import {BlankRuleRef} from "./BlankRuleRef.sol";

// The lean MplMetadata (word-at-a-time name checks, one-allocation borsh, the metadata account checked by one
// `create_program_address`) against the byte-by-byte library factory versions 1 and 2 shipped (test/legacy/MplMetadataV2.sol,
// verbatim): the same verdict and the same bytes on every input. Differential fuzz over raw bytes and over structured UTF-8
// (every sequence shape, the Cc/Cf table's edges, every length around the word boundary), plus fixed vectors. The rule of
// factory version 6 (hidden blanks anywhere, space separators at the edges) is checked against a plain code-point reference built on the old verdict.

/// @dev Both libraries' functions as external calls, so a revert can be compared as a value.
contract LeanHarness {
    function checkText(bytes memory b, bytes32 h) external pure returns (bool) {
        return MplMetadata.checkText(b, h, true);
    }

    function checkTextLoose(bytes memory b, bytes32 h) external pure returns (bool) {
        return MplMetadata.checkText(b, h, false);
    }

    function looseName(string memory s) external pure returns (string memory) {
        MplMetadata.requireName(s, false);
        return MplMetadata.wrapName(s);
    }

    function looseSymbol(string memory s) external pure returns (string memory) {
        MplMetadata.requireSymbol(s, false);
        return MplMetadata.wrapSymbol(s);
    }

    function romeName(string memory s) external pure returns (string memory) {
        return MplMetadataRef.romeName(s);
    }

    function romeSymbol(string memory s) external pure returns (string memory) {
        return MplMetadataRef.romeSymbol(s);
    }

    function cut(string memory s, uint256 m) external pure returns (string memory) {
        return MplMetadataCut.cut(s, m);
    }

    function wrapName(string memory s) external pure returns (string memory) {
        return MplMetadata.wrapName(s);
    }

    function wrapSymbol(string memory s) external pure returns (string memory) {
        return MplMetadata.wrapSymbol(s);
    }

    function requireName(string memory s) external pure {
        MplMetadata.requireName(s, true);
    }

    function requireSymbol(string memory s) external pure {
        MplMetadata.requireSymbol(s, true);
    }

    function createData(string memory n, string memory s, string memory u, bool m)
        external
        pure
        returns (bytes memory)
    {
        return MplMetadata.createData(n, s, u, m);
    }

    function isMetadataAccount(bytes32 account, bytes32 mint, uint8 bump) external view returns (bool) {
        return MplMetadata.isMetadataAccount(account, mint, bump);
    }

    /// @dev True when the word right after the end of each returned string and of the borsh data is zero.
    function tailsAreZero(string memory name, string memory symbol) external pure returns (bool z) {
        string memory a = MplMetadataRef.romeName(name);
        string memory b = MplMetadataRef.romeSymbol(symbol);
        string memory c = MplMetadataCut.cut(name, 5);
        bytes memory d = MplMetadata.createData(a, b, name, true);
        z = true;
        assembly ("memory-safe") {
            z := and(z, iszero(mload(add(add(a, 32), mload(a)))))
            z := and(z, iszero(mload(add(add(b, 32), mload(b)))))
            z := and(z, iszero(mload(add(add(c, 32), mload(c)))))
            z := and(z, iszero(mload(add(add(d, 32), mload(d)))))
        }
    }
}

contract OldHarness {
    function checkText(bytes memory b, bytes32 h) external pure returns (bool) {
        return MplMetadataV2.checkText(b, h);
    }

    function romeName(string memory s) external pure returns (string memory) {
        return MplMetadataV2.romeName(s);
    }

    /// @dev The reference for the symbol rule built from the old library's primitives, byte by byte: V2's own `romeSymbol` is the "ro" rule
    /// of factory versions 1 and 2, which a later rule replaced: the same whole-text check, then the
    /// origin's symbol cut to 10 bytes on a UTF-8 boundary, and nothing added.
    function romeSymbol(string memory s) external pure returns (string memory) {
        if (!MplMetadataV2.checkText(bytes(s), MplMetadataV2.NO_SYMBOL_HASH)) revert MplMetadataV2.BadSymbol();
        string memory kept = MplMetadataV2.cut(s, MplMetadataV2.MAX_SYMBOL_BYTES);
        if (bytes(kept).length == 0) revert MplMetadataV2.BadSymbol();
        return kept;
    }

    function cut(string memory s, uint256 m) external pure returns (string memory) {
        return MplMetadataV2.cut(s, m);
    }

    function createData(string memory n, string memory s, string memory u, bool m)
        external
        pure
        returns (bytes memory)
    {
        return MplMetadataV2.createData(n, s, u, m);
    }
}

/// @dev Etched at the System precompile address: answers `create_program_address` with the hash of the call data it got, so a
/// caller that sends exactly the ABI encoder's bytes gets back the hash of those bytes.
contract EchoSystem {
    fallback() external {
        bytes32 h = keccak256(msg.data);
        assembly ("memory-safe") {
            mstore(0, h)
            return(0, 32)
        }
    }
}

/// @dev Etched at the System precompile address: answers with two words (not one).
contract TwoWordsSystem {
    fallback() external {
        assembly ("memory-safe") {
            mstore(0, 1)
            mstore(32, 1)
            return(0, 64)
        }
    }
}

/// @dev Etched at the System precompile address: always reverts.
contract RevertingSystem {
    fallback() external {
        revert("on the curve");
    }
}

contract MplMetadataLeanTest {
    Vm internal constant vm = Vm(VM_ADDRESS);

    LeanHarness internal lean;
    OldHarness internal old;

    bytes32 internal constant NO_NAME_HASH = keccak256("NO_NAME");
    bytes32 internal constant NO_SYMBOL_HASH = keccak256("NO_SYMBOL");

    function setUp() public {
        lean = new LeanHarness();
        old = new OldHarness();
    }

    // ----- helpers -----

    function _eq(bytes memory a, bytes memory b) internal pure returns (bool) {
        return keccak256(a) == keccak256(b);
    }

    /// @dev No hidden blank code point, given text the old rule accepted.
    function _noHidden(bytes memory b, bool oldOk) internal pure returns (bool) {
        return oldOk && !BlankRuleRef.hasHidden(b);
    }

    /// @dev The version 6 verdict: the old one, no hidden blank, no space separator at the start, the end or the end of the cut.
    function _newOk(bytes memory b, bool oldOk, uint256 cutBytes) internal pure returns (bool) {
        return oldOk && BlankRuleRef.accepts(b, cutBytes);
    }

    function _sameCheck(bytes memory b) internal view {
        for (uint256 k = 0; k < 3; k++) {
            bytes32 h = k == 0 ? NO_NAME_HASH : k == 1 ? NO_SYMBOL_HASH : keccak256(b);
            require(
                lean.checkText(b, h) == _noHidden(b, old.checkText(b, h)),
                string.concat("checkText differs on ", vm.toString(b))
            );
        }
    }

    /// @dev Version 6's verdict: the old output when the new rule accepts, `BadName` or `BadSymbol` when it refuses.
    function _sameName(bytes memory b) internal view {
        (bool ok1, bytes memory r1) = address(lean).staticcall(abi.encodeCall(LeanHarness.romeName, (string(b))));
        (bool ok2, bytes memory r2) = address(old).staticcall(abi.encodeCall(OldHarness.romeName, (string(b))));
        bool want = _newOk(b, ok2, 25);
        require(ok1 == want, string.concat("romeName's verdict differs on ", vm.toString(b)));
        require(
            _eq(r1, want ? r2 : abi.encodeWithSelector(MplMetadata.BadName.selector)),
            string.concat("romeName differs on ", vm.toString(b))
        );
        (ok1, r1) = address(lean).staticcall(abi.encodeCall(LeanHarness.romeSymbol, (string(b))));
        (ok2, r2) = address(old).staticcall(abi.encodeCall(OldHarness.romeSymbol, (string(b))));
        want = _newOk(b, ok2, 10);
        require(ok1 == want, string.concat("romeSymbol's verdict differs on ", vm.toString(b)));
        require(
            _eq(r1, want ? r2 : abi.encodeWithSelector(MplMetadata.BadSymbol.selector)),
            string.concat("romeSymbol differs on ", vm.toString(b))
        );
    }

    /// @dev `requireName` + `wrapName` (what the factory runs, one in `prepare`, the other in `metadata`) is `romeName`: the same
    /// revert, or the same string. Likewise the symbol.
    function _sameSplit(bytes memory b) internal view {
        string memory s = string(b);
        (bool okOld, bytes memory rOld) = address(old).staticcall(abi.encodeCall(OldHarness.romeName, (s)));
        bool want = _newOk(b, okOld, 25);
        (bool okReq,) = address(lean).staticcall(abi.encodeCall(LeanHarness.requireName, (s)));
        require(okReq == want, "requireName differs from romeName's check");
        if (want) {
            (bool okWrap, bytes memory rWrap) = address(lean).staticcall(abi.encodeCall(LeanHarness.wrapName, (s)));
            require(okWrap && _eq(rWrap, rOld), "wrapName differs from romeName");
        }
        (okOld, rOld) = address(old).staticcall(abi.encodeCall(OldHarness.romeSymbol, (s)));
        want = _newOk(b, okOld, 10);
        (okReq,) = address(lean).staticcall(abi.encodeCall(LeanHarness.requireSymbol, (s)));
        require(okReq == want, "requireSymbol differs from romeSymbol's check");
        if (want) {
            (bool okWrap, bytes memory rWrap) = address(lean).staticcall(abi.encodeCall(LeanHarness.wrapSymbol, (s)));
            require(okWrap && _eq(rWrap, rOld), "wrapSymbol differs from romeSymbol");
        }
    }

    /// @dev Strict names OFF is exactly the wrapper factory's floor: `checkText` is `MplMetadataV2.checkText`, and the name and symbol are `romeName` and `romeSymbol` of V2.
    function _sameLoose(bytes memory b) internal view {
        for (uint256 k = 0; k < 3; k++) {
            bytes32 h = k == 0 ? NO_NAME_HASH : k == 1 ? NO_SYMBOL_HASH : keccak256(b);
            require(
                lean.checkTextLoose(b, h) == old.checkText(b, h),
                string.concat("loose checkText differs from V2 on ", vm.toString(b))
            );
        }
        string memory s = string(b);
        (bool okA, bytes memory rA) = address(lean).staticcall(abi.encodeCall(LeanHarness.looseName, (s)));
        (bool okB, bytes memory rB) = address(old).staticcall(abi.encodeCall(OldHarness.romeName, (s)));
        require(okA == okB, string.concat("loose name verdict differs on ", vm.toString(b)));
        require(!okA || _eq(rA, rB), string.concat("loose name differs on ", vm.toString(b)));
        (okA, rA) = address(lean).staticcall(abi.encodeCall(LeanHarness.looseSymbol, (s)));
        (okB, rB) = address(old).staticcall(abi.encodeCall(OldHarness.romeSymbol, (s)));
        require(okA == okB, string.concat("loose symbol verdict differs on ", vm.toString(b)));
        require(!okA || _eq(rA, rB), string.concat("loose symbol differs on ", vm.toString(b)));
    }

    function _all(bytes memory b) internal view {
        _sameSplit(b);
        _sameCheck(b);
        _sameName(b);
    }

    /// @dev `_all` plus the strict-names-OFF check; the exhaustive piece-by-position tests keep to `_all`, the gas of one transaction.
    function _allLoose(bytes memory b) internal view {
        _sameLoose(b);
        _all(b);
    }

    // ----- raw bytes -----

    /// forge-config: default.fuzz.runs = 5000
    function testFuzz_RawBytesGiveTheSameVerdictAndTheSameName(bytes memory b) public view {
        _allLoose(b);
    }

    /// @dev Raw bytes made mostly printable, so the long fast path and the tail run: a fuzz byte string is rarely ASCII.
    /// forge-config: default.fuzz.runs = 5000
    function testFuzz_MostlyAsciiWithOneOddByte(uint256 seed, uint8 len, uint8 pos, uint8 odd) public view {
        bytes memory b = new bytes(uint256(len) % 130);
        for (uint256 i = 0; i < b.length; i++) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            b[i] = bytes1(uint8(0x20 + (seed % 0x5F)));
        }
        _allLoose(b);
        if (b.length != 0) {
            b[uint256(pos) % b.length] = bytes1(odd);
            _allLoose(b);
        }
    }

    // ----- structured UTF-8 -----

    /// @dev Code points and byte strings at the edges of every rule of `checkText`: each row is a complete UTF-8 sequence, valid or not.
    function _piece(uint256 r) internal pure returns (bytes memory) {
        uint256 k = r % 106;
        if (k == 0) return hex"41";
        if (k == 1) return hex"7e";
        if (k == 2) return hex"20";
        if (k == 3) return hex"7f"; // DEL
        if (k == 4) return hex"1f"; // control
        if (k == 5) return hex"00";
        if (k == 6) return hex"c2a0"; // NBSP: a letter-like, allowed
        if (k == 7) return hex"c2ad"; // U+00AD, format
        if (k == 8) return hex"c280"; // U+0080 control
        if (k == 9) return hex"c29f"; // U+009F control
        if (k == 10) return hex"c2a1";
        if (k == 11) return hex"c1bf"; // overlong
        if (k == 12) return hex"c080"; // overlong
        if (k == 13) return hex"80"; // stray continuation
        if (k == 14) return hex"bf";
        if (k == 15) return hex"c3a9"; // e acute
        if (k == 16) return hex"d880"; // U+0600 format
        if (k == 17) return hex"d89c"; // U+061C format
        if (k == 18) return hex"db9d"; // U+06DD format
        if (k == 19) return hex"dc8f"; // U+070F format
        if (k == 20) return hex"e0a080"; // U+0800: first 3-byte
        if (k == 21) return hex"e09fbf"; // overlong 3-byte
        if (k == 22) return hex"e18080";
        if (k == 23) return hex"e282ac"; // euro
        if (k == 24) return hex"e2808b"; // U+200B format
        if (k == 25) return hex"e2808f"; // U+200F format
        if (k == 26) return hex"e28090"; // U+2010 hyphen, allowed
        if (k == 27) return hex"e280a8"; // U+2028
        if (k == 28) return hex"e280ae"; // U+202E format
        if (k == 29) return hex"e281a0"; // U+2060 format
        if (k == 30) return hex"e281a5"; // U+2065 unassigned, default-ignorable
        if (k == 31) return hex"e281af"; // U+206F format
        if (k == 32) return hex"e281b0"; // U+2070 allowed
        if (k == 33) return hex"e1a08e"; // U+180E format
        if (k == 34) return hex"eda080"; // surrogate
        if (k == 35) return hex"edbfbf"; // surrogate
        if (k == 36) return hex"ed9fbf"; // U+D7FF allowed
        if (k == 37) return hex"eebfbf"; // U+EFFF
        if (k == 38) return hex"efbbbf"; // U+FEFF format
        if (k == 39) return hex"efbfb9"; // U+FFF9 format
        if (k == 40) return hex"efbfbb"; // U+FFFB format
        if (k == 41) return hex"efbfbc"; // U+FFFC hidden blank
        if (k == 42) return hex"f0908080"; // U+10000
        if (k == 43) return hex"f08fbfbf"; // overlong 4-byte
        if (k == 44) return hex"f09f9880"; // emoji
        if (k == 45) return hex"f09bb2a0"; // U+1BCA0 format
        if (k == 46) return hex"f09bb2a3"; // U+1BCA3 format
        if (k == 47) return hex"f09bb2a4"; // U+1BCA4 allowed
        if (k == 48) return hex"f09d85b3"; // U+1D173 format
        if (k == 49) return hex"f09d85ba"; // U+1D17A format
        if (k == 50) return hex"f09d85bb"; // U+1D17B allowed
        if (k == 51) return hex"f3a08081"; // U+E0001 format
        if (k == 52) return hex"f3a080a0"; // U+E0020 format
        if (k == 53) return hex"f3a081bf"; // U+E007F format
        if (k == 54) return hex"f3a08280"; // U+E0080 unassigned, default-ignorable
        if (k == 55) return hex"f48fbfbf"; // U+10FFFF
        if (k == 56) return hex"f4908080"; // above U+10FFFF
        if (k == 57) return hex"f5808080"; // never a start
        if (k == 58) return hex"ff";
        if (k == 59) return hex"c3"; // cut short at the end
        if (k == 60) return hex"e282"; // cut short
        if (k == 61) return hex"f09f98"; // cut short
        if (k == 62) return hex"f0908080f0"; // a 4-byte and a lone start
        // The blank rule of version 6: the hidden blanks, the space separators and their neighbours.
        if (k == 64) return hex"e280a9"; // U+2029
        if (k == 65) return hex"e1859f"; // U+115F
        if (k == 66) return hex"e185a0"; // U+1160
        if (k == 67) return hex"e385a4"; // U+3164
        if (k == 68) return hex"efbea0"; // U+FFA0
        if (k == 69) return hex"e2a080"; // U+2800
        if (k == 70) return hex"e19a80"; // U+1680 separator
        if (k == 71) return hex"e28080"; // U+2000 separator
        if (k == 72) return hex"e2808a"; // U+200A separator
        if (k == 73) return hex"e280af"; // U+202F separator
        if (k == 74) return hex"e2819f"; // U+205F separator
        if (k == 75) return hex"e38080"; // U+3000 separator
        if (k == 76) return hex"e19a81"; // U+1681, not a separator
        if (k == 77) return hex"e38081"; // U+3001, not a separator
        if (k == 78) return hex"efbe9f"; // U+FF9F, not hidden
        if (k == 79) return hex"e2a081"; // U+2801, not hidden
        // Default_Ignorable_Code_Point: its edges and neighbours.
        if (k == 80) return hex"cd8f"; // U+034F
        if (k == 81) return hex"cd8e"; // U+034E allowed
        if (k == 82) return hex"cd90"; // U+0350 allowed
        if (k == 83) return hex"e19eb4"; // U+17B4
        if (k == 84) return hex"e19eb5"; // U+17B5
        if (k == 85) return hex"e19eb3"; // U+17B3 allowed
        if (k == 86) return hex"e19eb6"; // U+17B6 allowed
        if (k == 87) return hex"e1a08b"; // U+180B
        if (k == 88) return hex"e1a08f"; // U+180F
        if (k == 89) return hex"e1a08a"; // U+180A allowed
        if (k == 90) return hex"e1a090"; // U+1810 allowed
        if (k == 91) return hex"efb880"; // U+FE00
        if (k == 92) return hex"efb88f"; // U+FE0F
        if (k == 93) return hex"efb890"; // U+FE10 allowed
        if (k == 94) return hex"efbfb0"; // U+FFF0
        if (k == 95) return hex"efbfb8"; // U+FFF8
        if (k == 96) return hex"efbfaf"; // U+FFEF allowed
        if (k == 97) return hex"f3a08080"; // U+E0000
        if (k == 98) return hex"f3a083bf"; // U+E00FF
        if (k == 99) return hex"f3a08480"; // U+E0100
        if (k == 100) return hex"f3a087af"; // U+E01EF
        if (k == 101) return hex"f3a087b0"; // U+E01F0
        if (k == 102) return hex"f3a0bfbf"; // U+E0FFF
        if (k == 103) return hex"f3a18080"; // U+E1000 allowed
        if (k == 104) return hex"e385a3"; // U+3163 allowed
        if (k == 105) return hex"e385a5"; // U+3165 allowed
        return hex"e2";
    }

    function _structured(uint256 seed, uint256 count) internal pure returns (bytes memory out) {
        for (uint256 i = 0; i < count; i++) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            // Mostly printable ASCII between the odd pieces, so a name reaches the fast path before and after them.
            if (seed % 4 != 0) {
                uint256 n = (seed >> 8) % 40;
                bytes memory run = new bytes(n);
                for (uint256 j = 0; j < n; j++) {
                    run[j] = bytes1(uint8(0x20 + ((seed >> (16 + j)) % 0x5F)));
                }
                out = bytes.concat(out, run);
            } else {
                out = bytes.concat(out, _piece(seed >> 4));
            }
        }
    }

    /// forge-config: default.fuzz.runs = 5000
    function testFuzz_StructuredUtf8GivesTheSameVerdictAndTheSameName(uint256 seed, uint8 count) public view {
        _allLoose(_structured(seed, uint256(count) % 12));
    }

    /// @dev One odd piece at every position of an ASCII name of one length (the lengths run in tests of their own: each builds a lot of
    /// memory).
    function _edgeLen(uint256 n) internal view {
        bytes memory base = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            base[i] = bytes1(uint8(0x41 + (i % 26)));
        }
        _all(base);
        for (uint256 p = 0; p <= n; p++) {
            for (uint256 k = 0; k < 80; k += 3) {
                _all(bytes.concat(_slice(base, 0, p), _piece(k), _slice(base, p, n)));
            }
        }
    }

    /// @dev Each default-ignorable edge and neighbour at every position of an ASCII text of one length.
    function _edgeLenDefaultIgnorable(uint256 n) internal view {
        bytes memory base = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            base[i] = bytes1(uint8(0x41 + (i % 26)));
        }
        for (uint256 p = 0; p <= n; p++) {
            for (uint256 k = 80; k < 106; k++) {
                _all(bytes.concat(_slice(base, 0, p), _piece(k), _slice(base, p, n)));
            }
        }
    }

    function test_EveryDefaultIgnorablePieceAtEveryPositionLen12() public view {
        _edgeLenDefaultIgnorable(12);
    }

    function test_EveryDefaultIgnorablePieceAtEveryPositionLen33() public view {
        _edgeLenDefaultIgnorable(33);
    }

    function test_EveryPieceAtEveryPositionLen1() public view {
        _edgeLen(1);
    }

    function test_EveryPieceAtEveryPositionLen7() public view {
        _edgeLen(7);
    }

    function test_EveryPieceAtEveryPositionLen9() public view {
        _edgeLen(9);
    }

    function test_EveryPieceAtEveryPositionLen18() public view {
        _edgeLen(18);
    }

    function test_EveryPieceAtEveryPositionLen31() public view {
        _edgeLen(31);
    }

    function test_EveryPieceAtEveryPositionLen32() public view {
        _edgeLen(32);
    }

    function test_EveryPieceAtEveryPositionLen33() public view {
        _edgeLen(33);
    }

    function test_EveryPieceAtEveryPositionLen63() public view {
        _edgeLen(63);
    }

    function test_EveryPieceAtEveryPositionLen65() public view {
        _edgeLen(65);
    }

    function _slice(bytes memory b, uint256 from, uint256 to) internal pure returns (bytes memory out) {
        out = new bytes(to - from);
        for (uint256 i = from; i < to; i++) {
            out[i - from] = b[i];
        }
    }

    // ----- fixed vectors -----

    function test_FallbackTextsAndTheEmptyStringAreRefusedAsBefore() public view {
        _all("");
        _all("NO_NAME");
        _all("NO_SYMBOL");
        _all("NOT_VALID_ENCODING");
        _all("NO_NAMF");
        _all("NO_SYMBOM");
        _all("NOT_VALID_ENCODINH");
        _all("NO_NAME ");
        _all(" NO_NAME");
        _all("no_name");
    }

    function test_LongNamesAndTheCutAtEveryLengthAndBoundary() public view {
        // A 4-byte character straddling every cut position, in names and in symbols.
        bytes memory emoji = hex"f09f9880";
        for (uint256 pre = 0; pre < 40; pre++) {
            bytes memory p = new bytes(pre);
            for (uint256 i = 0; i < pre; i++) {
                p[i] = "a";
            }
            _all(bytes.concat(p, emoji, p));
            _all(bytes.concat(p, hex"e282ac", emoji, "z"));
            _all(bytes.concat(p, hex"c3a9", hex"c3a9", hex"c3a9"));
        }
        // Long ASCII, up to several words.
        for (uint256 n = 1; n < 200; n += 7) {
            bytes memory b = new bytes(n);
            for (uint256 i = 0; i < n; i++) {
                b[i] = bytes1(uint8(0x21 + (i % 90)));
            }
            _all(b);
        }
    }

    /// forge-config: default.fuzz.runs = 5000
    function testFuzz_CutGivesTheSameBytes(bytes memory b, uint8 max) public view {
        string memory s = string(b);
        // The old `cut` indexes past the end of a string only for a limit at or above its length, which it never takes; the
        // callers keep that.
        (bool ok1, bytes memory r1) = address(lean).staticcall(abi.encodeCall(LeanHarness.cut, (s, max)));
        (bool ok2, bytes memory r2) = address(old).staticcall(abi.encodeCall(OldHarness.cut, (s, max)));
        require(ok1 == ok2 && _eq(r1, r2), "cut differs");
    }

    /// forge-config: default.fuzz.runs = 5000
    function testFuzz_CreateDataGivesTheSameBytes(bytes memory n, bytes memory s, bytes memory u, bool m) public view {
        bytes memory a = lean.createData(string(n), string(s), string(u), m);
        bytes memory b = old.createData(string(n), string(s), string(u), m);
        require(_eq(a, b), "createData differs");
    }

    function test_CreateDataAtTheLimitsAndAroundTheWordBoundary() public view {
        uint8[12] memory lens = [0, 1, 7, 8, 10, 25, 31, 32, 33, 64, 200, 201];
        for (uint256 i = 0; i < lens.length; i++) {
            for (uint256 j = 0; j < lens.length; j++) {
                for (uint256 k = 0; k < lens.length; k += 3) {
                    bytes memory n = _fill(lens[i], "n");
                    bytes memory s = _fill(lens[j], "s");
                    bytes memory u = _fill(lens[k], "u");
                    require(
                        _eq(
                            lean.createData(string(n), string(s), string(u), true),
                            old.createData(string(n), string(s), string(u), true)
                        ),
                        "true"
                    );
                    require(
                        _eq(
                            lean.createData(string(n), string(s), string(u), false),
                            old.createData(string(n), string(s), string(u), false)
                        ),
                        "false"
                    );
                }
            }
        }
    }

    function _fill(uint256 n, bytes1 c) internal pure returns (bytes memory b) {
        b = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            b[i] = bytes1(uint8(c) + uint8(i % 7));
        }
    }

    /// @dev What the lean functions return carries zero bytes after its own end (the word right after it), as `new bytes` gives them: a
    /// later read of more than the length (an ABI encoder's padding) never sees a source string's leftovers.
    function test_TheReturnedMemoryHasAZeroTail() public view {
        string[4] memory names = [
            "Tether USD",
            "Interoperable Dollar Stablecoin X",
            "A",
            unicode"Ünïcödé Tøken nämé wïth mãny chars ñ"
        ];
        for (uint256 i = 0; i < names.length; i++) {
            require(lean.tailsAreZero(names[i], names[i]), "a dirty tail");
        }
    }

    // ----- the metadata account check -----

    /// @dev The hand-written call data is the ABI encoder's, byte for byte: the precompile double answers with the hash of what it got.
    function testFuzz_TheCreateProgramAddressCallDataIsTheAbiEncoders(bytes32 mint, uint8 bump) public {
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new EchoSystem()).code);
        ISystemProgramPrecompile.Seed[] memory seeds = new ISystemProgramPrecompile.Seed[](3);
        seeds[0] = ISystemProgramPrecompile.Seed(bytes("metadata"));
        seeds[1] = ISystemProgramPrecompile.Seed(abi.encodePacked(MplMetadata.PROGRAM));
        seeds[2] = ISystemProgramPrecompile.Seed(abi.encodePacked(mint));
        bytes memory expected =
            abi.encodeCall(ISystemProgramPrecompile.create_program_address, (MplMetadata.PROGRAM, seeds, bump));
        require(expected.length == 516, "the length");
        require(lean.isMetadataAccount(keccak256(expected), mint, bump), "the call data differs from the ABI encoder's");
        require(
            !lean.isMetadataAccount(keccak256(abi.encodePacked(expected, uint8(0))), mint, bump), "another hash passed"
        );
        require(!lean.isMetadataAccount(keccak256(expected), bytes32(uint256(mint) ^ 1), bump), "another mint passed");
    }

    function test_AnAnswerThatIsNotOneWordOrACallThatRevertsIsNoAccount() public {
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new TwoWordsSystem()).code);
        require(!lean.isMetadataAccount(bytes32(uint256(1)), bytes32(uint256(2)), 255), "two words passed");
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new RevertingSystem()).code);
        require(!lean.isMetadataAccount(bytes32(uint256(1)), bytes32(uint256(2)), 255), "a revert passed");
        // No code at the precompile: the call succeeds with no data, which is no account.
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, "");
        require(
            !lean.isMetadataAccount(bytes32(0), bytes32(uint256(2)), 255),
            "a missing precompile passed, even for a zero account"
        );
    }
}
