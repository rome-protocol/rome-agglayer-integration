// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {IMintReader} from "../src/interfaces/IMintReader.sol";
import {MintReader} from "../src/MintReader.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {MockCpi, MockSystemProgram} from "./mocks/RomeMocks.sol";

/// @dev The cheatcodes Vm.sol does not list (it is a shared file): typed JSON reads of the shared vectors.
interface VmJsonMints {
    function parseJsonBytes32(string calldata json, string calldata key) external pure returns (bytes32);
}

/// @dev The library's checked strings as external calls, so the test can catch their reverts.
contract MintVectorsHarness {
    function romeName(bytes memory s) external pure returns (string memory) {
        return MplMetadataRef.romeName(string(s));
    }

    function romeSymbol(bytes memory s) external pure returns (string memory) {
        return MplMetadataRef.romeSymbol(string(s));
    }
}

// The MINT half of the shared vectors (`mints` and `authority`), which MplMetadataSharedVectors.t.sol does not run. The file is
// The wrapper factory's own vector file, byte for byte (test/fixtures/asset-naming/SOURCE.md names its sha256, which this test checks). For every
// `mints` entry the accounts are put in place through the CPI double (`account_info`), `MintReader.inspect` must read what `read` says (the source and the two
// strings as stored), and the naming rule on that read must give `expect`: the two Rome strings or the one refusal, as the wrapper factory's verdict does. For every `authority`
// entry the naming rule on the origin's strings must give `expect` (the authority path).
contract MintReaderSharedVectorsTest {
    Vm internal constant vm = Vm(VM_ADDRESS);
    VmJsonMints internal constant vj = VmJsonMints(VM_ADDRESS);
    MockCpi internal constant CPI = MockCpi(CPI_PROGRAM);

    string internal constant FILE = "test/fixtures/asset-naming/vectors.json";
    /// @dev The sha256 of vectors.json as copied from the wrapper factory (the own-entry rule): the file must still be it.
    bytes32 internal constant PINNED_SHA256 = 0x9f41768e2ae6b826fa6eaa67063ac7ac398f418afee53500c1366c05e16555ac;

    MintReader internal reader;
    MintVectorsHarness internal h;
    bytes32 internal mint;
    bytes32 internal otherAccount;

    function setUp() public {
        vm.etch(CPI_PROGRAM, address(new MockCpi()).code);
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new MockSystemProgram()).code);
        reader = new MintReader();
        h = new MintVectorsHarness();
        string memory json = vm.readFile(FILE);
        mint = vj.parseJsonBytes32(json, ".constants.mint");
        otherAccount = vj.parseJsonBytes32(json, ".constants.otherAccount");
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    // The file is 400 KB: each field is read inside its own external call, so its copy dies with the call.
    function field(string memory path) external view returns (string memory) {
        return vm.parseJsonString(vm.readFile(FILE), path);
    }

    function flag(string memory path) external view returns (bool) {
        return vm.parseJsonBool(vm.readFile(FILE), path);
    }

    function number(string memory path) external view returns (uint256) {
        return vm.parseJsonUint(vm.readFile(FILE), path);
    }

    function _at(string memory arr, uint256 i, string memory tail) internal pure returns (string memory) {
        return string.concat(".", arr, "[", vm.toString(i), "]", tail);
    }

    function _program(string memory name) internal view returns (bytes32) {
        if (_eq(name, "classic")) return vj.parseJsonBytes32(vm.readFile(FILE), ".constants.classicProgram");
        if (_eq(name, "p2022")) return vj.parseJsonBytes32(vm.readFile(FILE), ".constants.program2022");
        if (_eq(name, "metaplex")) return vj.parseJsonBytes32(vm.readFile(FILE), ".constants.metaplexProgram");
        if (_eq(name, "other")) return vj.parseJsonBytes32(vm.readFile(FILE), ".constants.otherProgram");
        revert(string.concat("an owner this test does not know: ", name));
    }

    function _key(string memory at) internal view returns (bytes32) {
        if (_eq(at, "mint")) return mint;
        if (_eq(at, "metaplex")) return MplMetadataRef.metadataPda(mint);
        if (_eq(at, "other")) return otherAccount;
        revert(string.concat("an account this test does not know: ", at));
    }

    /// @dev The accounts of one entry; every account the file can name is emptied first, so an absent account is absent.
    function _load(uint256 i) internal {
        CPI.setAccount(mint, bytes32(0), "");
        CPI.setAccount(MplMetadataRef.metadataPda(mint), bytes32(0), "");
        CPI.setAccount(otherAccount, bytes32(0), "");
        for (uint256 j = 0; j < 8; j++) {
            string memory acc = string.concat(".mints[", vm.toString(i), "].accounts[", vm.toString(j), "]");
            string memory at;
            try this.field(string.concat(acc, ".at")) returns (string memory x) {
                at = x;
            } catch {
                break;
            }
            bytes memory data = vm.parseBytes(this.field(string.concat(acc, ".data")));
            // A patch overwrites 32 bytes at an offset with an address (the mint's own Metaplex account).
            for (uint256 k = 0; k < 4; k++) {
                string memory p = string.concat(acc, ".patch[", vm.toString(k), "]");
                uint256 offset;
                try this.number(string.concat(p, ".offset")) returns (uint256 o) {
                    offset = o;
                } catch {
                    break;
                }
                require(
                    _eq(this.field(string.concat(p, ".address")), "metaplex"),
                    "a patch names only the mint's Metaplex account"
                );
                bytes32 pda = MplMetadataRef.metadataPda(mint);
                for (uint256 b = 0; b < 32; b++) {
                    data[offset + b] = pda[b];
                }
            }
            CPI.setAccount(_key(at), _program(this.field(string.concat(acc, ".owner"))), data);
        }
    }

    function _source(string memory name) internal pure returns (IMintReader.NameSource) {
        if (_eq(name, "None")) return IMintReader.NameSource.None;
        if (_eq(name, "Token2022")) return IMintReader.NameSource.Token2022;
        if (_eq(name, "Metaplex")) return IMintReader.NameSource.Metaplex;
        if (_eq(name, "ExternalPointer")) return IMintReader.NameSource.ExternalPointer;
        revert(string.concat("a source this test does not know: ", name));
    }

    /// @dev The naming rule on what the reader read, as the wrapper factory's verdict gives it: the refusal's name, or "" with the two Rome strings.
    function _verdict(IMintReader.MintName memory nm)
        internal
        view
        returns (string memory err, string memory name, string memory symbol)
    {
        if (nm.source == IMintReader.NameSource.None) return ("NoName", "", "");
        if (nm.source == IMintReader.NameSource.ExternalPointer) return ("ExternalPointer", "", "");
        if (bytes(nm.name).length == 0) return ("NoName", "", "");
        try h.romeName(bytes(nm.name)) returns (string memory n) {
            name = n;
        } catch {
            return ("BadName", "", "");
        }
        try h.romeSymbol(bytes(nm.symbol)) returns (string memory s) {
            symbol = s;
        } catch {
            return ("BadSymbol", "", "");
        }
    }

    function test_TheFileIsTheOneInRomeSolidityPr410() public view {
        require(
            sha256(bytes(vm.readFile(FILE))) == PINNED_SHA256,
            "vectors.json is not the merged file: copy it again and update SOURCE.md"
        );
    }

    function test_EveryMintVectorIsReadAsTheSharedFileSaysAndGivesTheSameVerdict() public {
        // 113 entries out of a 400 KB file: the test is about the verdicts, not the gas of reading it.
        vm.pauseGasMetering();
        uint256 total;
        uint256 ok;
        for (uint256 i = 0; i < 1000; i++) {
            string memory id;
            try this.field(_at("mints", i, ".id")) returns (string memory x) {
                id = x;
            } catch {
                total = i;
                break;
            }
            _load(i);
            (,,, IMintReader.MintName memory nm) = reader.inspect(mint);
            string memory src = this.field(_at("mints", i, ".read.source"));
            require(nm.source == _source(src), string.concat("the source differs: ", id));
            if (nm.source == IMintReader.NameSource.Token2022 || nm.source == IMintReader.NameSource.Metaplex) {
                require(
                    keccak256(bytes(nm.name)) == keccak256(vm.parseBytes(this.field(_at("mints", i, ".read.name")))),
                    string.concat("the name read differs: ", id)
                );
                require(
                    keccak256(bytes(nm.symbol))
                        == keccak256(vm.parseBytes(this.field(_at("mints", i, ".read.symbol")))),
                    string.concat("the symbol read differs: ", id)
                );
            }
            (string memory err, string memory name, string memory symbol) = _verdict(nm);
            if (this.flag(_at("mints", i, ".expect.ok"))) {
                require(bytes(err).length == 0, string.concat("must be accepted: ", id, " (", err, ")"));
                require(
                    keccak256(bytes(name)) == keccak256(vm.parseBytes(this.field(_at("mints", i, ".expect.name")))),
                    string.concat("the Rome name differs: ", id)
                );
                require(
                    keccak256(bytes(symbol)) == keccak256(vm.parseBytes(this.field(_at("mints", i, ".expect.symbol")))),
                    string.concat("the Rome symbol differs: ", id)
                );
                ok++;
            } else {
                require(
                    _eq(err, this.field(_at("mints", i, ".expect.error"))),
                    string.concat("the refusal differs: ", id, " (", err, ")")
                );
            }
        }
        require(total >= 100 && ok >= 20, "the shared file has its mint vectors, both kinds of verdict");
    }

    function test_EveryAuthorityVectorGivesTheSameVerdict() public {
        vm.pauseGasMetering();
        uint256 total;
        for (uint256 i = 0; i < 1000; i++) {
            string memory id;
            try this.field(_at("authority", i, ".id")) returns (string memory x) {
                id = x;
            } catch {
                total = i;
                break;
            }
            bytes memory originName = vm.parseBytes(this.field(_at("authority", i, ".originName")));
            bytes memory originSymbol = vm.parseBytes(this.field(_at("authority", i, ".originSymbol")));
            string memory err;
            string memory name;
            string memory symbol;
            try h.romeName(originName) returns (string memory n) {
                name = n;
            } catch {
                err = "BadName";
            }
            if (bytes(err).length == 0) {
                try h.romeSymbol(originSymbol) returns (string memory s) {
                    symbol = s;
                } catch {
                    err = "BadSymbol";
                }
            }
            if (this.flag(_at("authority", i, ".expect.ok"))) {
                require(bytes(err).length == 0, string.concat("must be accepted: ", id, " (", err, ")"));
                require(
                    keccak256(bytes(name)) == keccak256(vm.parseBytes(this.field(_at("authority", i, ".expect.name")))),
                    string.concat("the Rome name differs: ", id)
                );
                require(
                    keccak256(bytes(symbol))
                        == keccak256(vm.parseBytes(this.field(_at("authority", i, ".expect.symbol")))),
                    string.concat("the Rome symbol differs: ", id)
                );
            } else {
                require(
                    _eq(err, this.field(_at("authority", i, ".expect.error"))),
                    string.concat("the refusal differs: ", id, " (", err, ")")
                );
            }
        }
        require(total == 12, "the shared file has its 12 authority vectors");
    }
}
