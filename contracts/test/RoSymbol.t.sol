// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../LICENSE.
pragma solidity 0.8.28;

import {RoSymbol} from "./legacy/RoSymbol.sol";
import {MplMetadataV2} from "./legacy/MplMetadataV2.sol";

// `legacy/RoSymbol.sol` is what the frozen `SplAdapterFactoryV1` (live on the Rome test chain) uses for its metadata symbol, since `MplMetadata.romeSymbol` is the
// origin's own symbol. It must be the old "ro" rule, byte for byte: the reference is the V1 factory's own library
// (`test/legacy/MplMetadataV2.sol`, verbatim from an earlier version of this repository), the same verdict and the same bytes (or the same revert data) on every input.

contract RoHarness {
    function romeSymbol(string memory s) external pure returns (string memory) {
        return RoSymbol.romeSymbol(s);
    }
}

contract V2Harness {
    function romeSymbol(string memory s) external pure returns (string memory) {
        return MplMetadataV2.romeSymbol(s);
    }
}

contract RoSymbolTest {
    RoHarness internal ro;
    V2Harness internal v2;

    function setUp() public {
        ro = new RoHarness();
        v2 = new V2Harness();
    }

    function _same(bytes memory b) internal view {
        (bool ok1, bytes memory r1) = address(ro).staticcall(abi.encodeCall(RoHarness.romeSymbol, (string(b))));
        (bool ok2, bytes memory r2) = address(v2).staticcall(abi.encodeCall(V2Harness.romeSymbol, (string(b))));
        require(ok1 == ok2 && keccak256(r1) == keccak256(r2), "RoSymbol differs from the V1 factory's symbol rule");
    }

    function _ok(string memory s) internal view returns (string memory) {
        return ro.romeSymbol(s);
    }

    function testFuzz_RawBytesGiveTheSameVerdictAndTheSameBytes(bytes memory b) public view {
        _same(b);
    }

    /// @dev Mostly ASCII with one multi-byte character that straddles the cut at 8 (the 7th to the 10th byte), and a bidi mark past the cut.
    function testFuzz_AMultiByteCharacterAroundTheCutAtEight(uint8 asciiLen, uint8 piece, uint8 tail) public view {
        bytes[5] memory pieces = [bytes(hex"c3a9"), hex"e282ac", hex"f09f9880", hex"e280ae", hex"cf80"];
        bytes memory out = new bytes(uint256(asciiLen % 12));
        for (uint256 i = 0; i < out.length; i++) {
            out[i] = bytes1(uint8(0x41 + ((i + tail) % 26)));
        }
        _same(bytes.concat(out, pieces[piece % 5], out));
    }

    function test_TheOldRuleIsRoAndTheOriginsSymbolCutTo8() public view {
        require(keccak256(bytes(_ok("USDC"))) == keccak256("roUSDC"), "USDC");
        require(keccak256(bytes(_ok("ETH"))) == keccak256("roETH"), "ETH");
        require(keccak256(bytes(_ok("ABCDEFGHIJ"))) == keccak256("roABCDEFGH"), "10 bytes cut to 8");
        // A 4-byte emoji that starts at byte 6 does not fit the 8: the cut keeps the 6 bytes before it.
        require(keccak256(bytes(_ok(unicode"ABCDEF😀G"))) == keccak256("roABCDEF"), "cut on a UTF-8 boundary");
        _same(bytes("USDC"));
        _same(bytes("ABCDEFGHIJ"));
        _same(bytes(unicode"ABCDEF😀G"));
    }

    function test_TheRefusalsAreTheSame() public view {
        _same(bytes(""));
        _same(bytes("NO_SYMBOL"));
        _same(bytes("NOT_VALID_ENCODING"));
        _same(hex"ff");
        _same(hex"41e280ae"); // a bidi override past the cut is still refused: the whole text is checked first
        _same(hex"4142434445464748e280ae"); // the same override right after byte 8
        (bool ok,) = address(ro).staticcall(abi.encodeCall(RoHarness.romeSymbol, ("")));
        require(!ok, "an empty symbol is refused");
    }
}
