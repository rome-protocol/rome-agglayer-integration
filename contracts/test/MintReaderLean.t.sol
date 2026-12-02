// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {MintReader} from "../src/MintReader.sol";
import {MintReaderV1} from "./legacy/MintReaderV1.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {MintBytes} from "./MintBytes.sol";
import {MockCpi, MockSystemProgram} from "./mocks/RomeMocks.sol";

// The word-wise MintReader (padding checked by word, byte-swapped integer reads, word-wise zero strip, the metadata account derived
// once) against the first reader (test/legacy/MintReaderV1.sol, verbatim): the same success or revert and the
// same bytes on every input. Differential fuzz over raw account data and over structured Metaplex and Token-2022 mints.
contract MintReaderLeanTest {
    Vm internal constant vm = Vm(VM_ADDRESS);
    MockCpi internal constant CPI = MockCpi(CPI_PROGRAM);
    bytes32 internal constant MINT = keccak256("the mint");
    bytes32 internal constant AUTH = keccak256("auth");

    MintReader internal lean;
    MintReaderV1 internal old;

    function setUp() public {
        vm.etch(CPI_PROGRAM, address(new MockCpi()).code);
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new MockSystemProgram()).code);
        lean = new MintReader();
        old = new MintReaderV1();
    }

    function _same(bytes memory call) internal view {
        (bool a, bytes memory ra) = address(lean).staticcall(call);
        (bool b, bytes memory rb) = address(old).staticcall(call);
        require(a == b, "success differs");
        if (a) require(keccak256(ra) == keccak256(rb), "output differs");
    }

    /// forge-config: default.fuzz.runs = 3000
    function testFuzz_ParseToken2022PaddingIsTheSame(uint8 pos, uint8 val, bytes memory tail, bool hit) public view {
        bytes memory pad = new bytes(83);
        if (hit) pad[uint256(pos) % 83] = bytes1(val);
        bytes memory d = abi.encodePacked(MintBytes.base(AUTH, 1, 6, 0), pad, bytes1(0x01), tail);
        _same(abi.encodeCall(MintReader.parse, (MintBytes.PROGRAM_2022, d)));
    }

    /// forge-config: default.fuzz.runs = 3000
    function testFuzz_ParseRawBytesIsTheSame(bytes memory d, bool t22) public view {
        _same(abi.encodeCall(MintReader.parse, (t22 ? MintBytes.PROGRAM_2022 : MintBytes.CLASSIC_PROGRAM, d)));
    }

    /// forge-config: default.fuzz.runs = 3000
    function testFuzz_InspectMetaplexNameIsTheSame(
        uint8 rawName,
        bytes memory name,
        uint8 rawSym,
        bytes memory sym,
        bytes memory rest
    ) public {
        CPI.setAccount(MINT, MintBytes.CLASSIC_PROGRAM, MintBytes.base(AUTH, 1, 6, 0));
        bytes memory md = abi.encodePacked(
            bytes1(0x04), AUTH, MINT, MintBytes.le(rawName % 40, 4), name, MintBytes.le(rawSym % 14, 4), sym, rest
        );
        CPI.setAccount(MplMetadataRef.metadataPda(MINT), MplMetadata.PROGRAM, md);
        _same(abi.encodeCall(MintReader.inspect, (MINT)));
    }

    /// forge-config: default.fuzz.runs = 2000
    function testFuzz_InspectToken2022OwnEntryIsTheSame(bytes memory name, bytes memory sym, bool pointToMpl) public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, pointToMpl ? MplMetadataRef.metadataPda(MINT) : MINT),
            MintBytes.tokenMetadata(AUTH, MINT, string(name), string(sym), "u")
        );
        CPI.setAccount(MINT, MintBytes.PROGRAM_2022, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts));
        _same(abi.encodeCall(MintReader.inspect, (MINT)));
    }

    /// forge-config: default.fuzz.runs = 2000
    function testFuzz_InspectRawAccountsIsTheSame(bytes memory mintData, bytes memory md, bool t22) public {
        CPI.setAccount(MINT, t22 ? MintBytes.PROGRAM_2022 : MintBytes.CLASSIC_PROGRAM, mintData);
        CPI.setAccount(MplMetadataRef.metadataPda(MINT), MplMetadata.PROGRAM, md);
        _same(abi.encodeCall(MintReader.inspect, (MINT)));
    }
}
