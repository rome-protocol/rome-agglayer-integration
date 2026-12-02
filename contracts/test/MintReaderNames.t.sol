// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {IMintReader} from "../src/interfaces/IMintReader.sol";
import {MintReader} from "../src/MintReader.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {MintBytes} from "./MintBytes.sol";
import {MockCpi, MockSystemProgram} from "./mocks/RomeMocks.sol";

// The efficiency changes of the reader (word-wise padding check, byte-swap integer reads, word-wise zero strip and slice,
// one derivation of the metadata account) keep every answer the byte-by-byte reader gave.
contract MintReaderNamesTest {
    Vm internal constant vm = Vm(VM_ADDRESS);
    MockCpi internal constant CPI = MockCpi(CPI_PROGRAM);

    bytes32 internal constant MINT = keccak256("the mint");
    bytes32 internal constant AUTH = keccak256("mint authority");
    bytes32 internal constant OTHER = keccak256("another key");

    MintReader internal reader;

    function setUp() public {
        vm.etch(CPI_PROGRAM, address(new MockCpi()).code);
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new MockSystemProgram()).code);
        reader = new MintReader();
    }

    function _assert(bool ok, string memory why) internal pure {
        require(ok, why);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    // ----- the padding between the base mint and the account type (bytes 82 to 164) -----

    function test_AnyNonZeroByteOfThePaddingIsABadLayoutAndAnAllZeroPaddingReadsClean() public {
        bytes memory clean = MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), "");
        _assert(reader.parse(MintBytes.PROGRAM_2022, clean).status == IMintReader.Reason.None, "clean");
        for (uint256 i = 82; i < 165; i++) {
            bytes memory d = MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), "");
            d[i] = 0x01;
            _assert(reader.parse(MintBytes.PROGRAM_2022, d).status == IMintReader.Reason.BadLayout, "a padding byte");
        }
        bytes memory wrongType = MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), "");
        wrongType[165] = 0x02;
        _assert(reader.parse(MintBytes.PROGRAM_2022, wrongType).status == IMintReader.Reason.BadLayout, "account type");
        // A byte just past the padding (the account type's own place) is not part of it, and one at 166 belongs to the entries.
        bytes memory shortest = new bytes(166);
        for (uint256 i = 0; i < 82; i++) {
            shortest[i] = MintBytes.base(AUTH, 1, 6, 0)[i];
        }
        shortest[165] = 0x01;
        _assert(reader.parse(MintBytes.PROGRAM_2022, shortest).status == IMintReader.Reason.None, "a bare 166 bytes");
    }

    // ----- names read by word -----

    function _classic() internal {
        CPI.setAccount(MINT, MintBytes.CLASSIC_PROGRAM, MintBytes.base(AUTH, 1, 6, 0));
    }

    function _metaplex(bytes memory data) internal {
        CPI.setAccount(MplMetadataRef.metadataPda(MINT), MplMetadata.PROGRAM, data);
    }

    function _filled(uint256 n, bytes1 b) internal pure returns (string memory) {
        bytes memory out = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            out[i] = b;
        }
        return string(out);
    }

    function test_AMetaplexNameAndSymbolLoseOnlyTheirTrailingZeroPadding() public {
        _classic();
        for (uint256 n = 0; n <= 32; n++) {
            for (uint256 s = 0; s <= 10; s++) {
                string memory name = _filled(n, "n");
                string memory symbol = _filled(s, "S");
                _metaplex(MintBytes.metaplex(OTHER, MINT, name, symbol));
                (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
                _assert(nm.source == IMintReader.NameSource.Metaplex, "source");
                _assert(_eq(nm.name, name), "name");
                _assert(_eq(nm.symbol, symbol), "symbol");
            }
        }
    }

    function test_AZeroInsideAMetaplexNameStaysAndOnlyTheEndIsStripped() public {
        _classic();
        _metaplex(MintBytes.metaplex(OTHER, MINT, string(abi.encodePacked("a", bytes1(0), "b")), "X"));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(_eq(nm.name, string(abi.encodePacked("a", bytes1(0), "b"))), "an inner zero stays");
        // An all-zero name and symbol are empty.
        _metaplex(MintBytes.metaplex(OTHER, MINT, "", ""));
        (,,, nm) = reader.inspect(MINT);
        _assert(
            nm.source == IMintReader.NameSource.Metaplex && bytes(nm.name).length == 0 && bytes(nm.symbol).length == 0,
            "empty"
        );
    }

    function test_AToken2022NameOfAnyLengthIsCopiedWhole() public {
        for (uint256 n = 0; n <= 100; n += 3) {
            string memory name = _filled(n, "x");
            string memory symbol = _filled(n % 11, "Y");
            bytes memory exts = abi.encodePacked(
                MintBytes.metadataPointer(AUTH, MINT), MintBytes.tokenMetadata(OTHER, MINT, name, symbol, "u")
            );
            CPI.setAccount(MINT, MintBytes.PROGRAM_2022, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts));
            (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
            _assert(nm.source == IMintReader.NameSource.Token2022, "source");
            _assert(_eq(nm.name, name) && _eq(nm.symbol, symbol), "the strings");
            _assert(nm.updateAuthority == OTHER, "authority");
        }
    }

    // ----- the metadata account is derived once -----

    function test_APointerAtTheMetaplexAccountDerivesItOnceAndReadsTheMetaplexName() public {
        bytes memory exts = MintBytes.metadataPointer(AUTH, MplMetadataRef.metadataPda(MINT));
        CPI.setAccount(MINT, MintBytes.PROGRAM_2022, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts));
        _metaplex(MintBytes.metaplex(OTHER, MINT, "Bonk", "BONK"));
        MockSystemProgram.Seed[] memory seeds = new MockSystemProgram.Seed[](3);
        seeds[0] = MockSystemProgram.Seed(bytes("metadata"));
        seeds[1] = MockSystemProgram.Seed(abi.encodePacked(MplMetadata.PROGRAM));
        seeds[2] = MockSystemProgram.Seed(abi.encodePacked(MINT));
        vm.expectCall(
            SYSTEM_PROGRAM_PRECOMPILE,
            abi.encodeCall(MockSystemProgram.find_program_address, (MplMetadata.PROGRAM, seeds)),
            1
        );
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.Metaplex && _eq(nm.name, "Bonk"), "read");
    }

    function test_APointerAtAnotherAccountIsNotReadAndAMintOwnEntryBehindItIsExternal() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, OTHER), MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "u")
        );
        CPI.setAccount(MINT, MintBytes.PROGRAM_2022, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.ExternalPointer && bytes(nm.name).length == 0, "not read");
    }
}
