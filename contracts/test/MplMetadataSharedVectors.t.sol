// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {BlankRuleRef} from "./BlankRuleRef.sol";

/// @dev The library's two checked strings as external calls, so the test can catch their reverts.
contract SharedVectorsHarness {
    function romeName(bytes memory s) external pure returns (string memory) {
        return MplMetadataRef.romeName(string(s));
    }

    function romeSymbol(bytes memory s) external pure returns (string memory) {
        return MplMetadataRef.romeSymbol(string(s));
    }
}

// The shared naming vectors (one vector file, shared by the wrapper factory's tests and Solgate's): the
// file, copied unchanged (test/fixtures/asset-naming/SOURCE.md names its sha256). The wrapper factory accepts a superset of what the factory accepts:
// `romeName` and `romeSymbol` must refuse every text the wrapper factory refuses, give the wrapper factory's output on every text the wrapper factory accepts and the blank rule (hidden blanks,
// space separators at the edges) leaves alone, and refuse the rest only for that rule; `isControlOrFormat` must agree with the `table`.
contract MplMetadataSharedVectorsTest {
    Vm internal constant vm = Vm(VM_ADDRESS);
    SharedVectorsHarness internal h;
    string internal constant FILE = "test/fixtures/asset-naming/vectors.json";

    function setUp() public {
        h = new SharedVectorsHarness();
    }

    function _at(uint256 i, string memory field) internal pure returns (string memory) {
        return string.concat(".text[", vm.toString(i), "].", field);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    function test_EveryTextVectorOfTheSharedFileGivesTheSameOutputOrTheSameRefusal() public {
        // Reading 626 vectors out of a 400 KB file costs gas for its memory on every read; the test is about the verdicts, not that.
        vm.pauseGasMetering();
        uint256 ok;
        uint256 refused;
        uint256 blank;
        uint256 ignorable;
        uint256 total;
        for (uint256 i = 0; i < 2000; i++) {
            string memory id;
            try this.textField(i, "id") returns (string memory x) {
                id = x;
            } catch {
                total = i;
                break;
            }
            bool isName = _eq(this.textField(i, "kind"), "name");
            bytes memory input = vm.parseBytes(this.textField(i, "input"));
            if (this.textFlag(i, "expect.ok")) {
                bytes memory want = vm.parseBytes(this.textField(i, "expect.output"));
                // The wrapper factory accepts it: the same output, unless the blank rule refuses it (then and only then a refusal).
                bool blankRefused = BlankRuleRef.hasHidden(input) || BlankRuleRef.hasEdgeSpace(input, isName ? 25 : 10);
                if (blankRefused) {
                    bytes4 sel = isName ? MplMetadata.BadName.selector : MplMetadata.BadSymbol.selector;
                    bool reverted;
                    bytes memory err;
                    if (isName) {
                        try h.romeName(input) returns (string memory) {}
                        catch (bytes memory e) {
                            reverted = true;
                            err = e;
                        }
                    } else {
                        try h.romeSymbol(input) returns (string memory) {}
                        catch (bytes memory e) {
                            reverted = true;
                            err = e;
                        }
                    }
                    require(
                        reverted && keccak256(err) == keccak256(abi.encodeWithSelector(sel)),
                        string.concat("the blank rule must refuse: ", id)
                    );
                    blank++;
                    if (BlankRuleRef.hasDefaultIgnorable(input)) ignorable++;
                    continue;
                }
                string memory got = isName ? h.romeName(input) : h.romeSymbol(input);
                require(keccak256(bytes(got)) == keccak256(want), string.concat("output differs: ", id));
                ok++;
            } else {
                bytes4 sel = isName ? MplMetadata.BadName.selector : MplMetadata.BadSymbol.selector;
                require(
                    _eq(this.textField(i, "expect.error"), isName ? "BadName" : "BadSymbol"),
                    string.concat("the file names another refusal: ", id)
                );
                bool reverted;
                bytes memory err;
                if (isName) {
                    try h.romeName(input) returns (string memory) {}
                    catch (bytes memory e) {
                        reverted = true;
                        err = e;
                    }
                } else {
                    try h.romeSymbol(input) returns (string memory) {}
                    catch (bytes memory e) {
                        reverted = true;
                        err = e;
                    }
                }
                require(reverted, string.concat("must be refused: ", id));
                require(keccak256(err) == keccak256(abi.encodeWithSelector(sel)), string.concat("wrong refusal: ", id));
                refused++;
            }
        }
        require(
            total >= 600 && ok >= 240 && blank >= 10 && ignorable >= 10 && refused >= 300
                && ok + blank + refused == total,
            "the shared file has its text vectors, both kinds of verdict"
        );
    }

    // The file is 400 KB: it is read inside its own external call (never kept in storage), so its copy dies with the call and neither storage reads nor memory grow per vector.
    function textField(uint256 i, string memory field) external view returns (string memory) {
        return vm.parseJsonString(vm.readFile(FILE), _at(i, field));
    }

    function textFlag(uint256 i, string memory field) external view returns (bool) {
        return vm.parseJsonBool(vm.readFile(FILE), _at(i, field));
    }

    function test_TheControlAndFormatTableOfTheSharedFileMatchesIsControlOrFormat() public view {
        uint256 n;
        uint256 count;
        // The table: [[lo, hi],...]; 23 ranges of 235 code points.
        for (; n < 64; n++) {
            uint256 lo;
            uint256 hi;
            try this.rangeAt(n) returns (uint256 a, uint256 b) {
                lo = a;
                hi = b;
            } catch {
                break;
            }
            count += hi - lo + 1;
            require(MplMetadata.isControlOrFormat(lo) && MplMetadata.isControlOrFormat(hi), "an end of a range");
            require(lo == 0 || !MplMetadata.isControlOrFormat(lo - 1) || _inEarlier(n, lo - 1), "below a range");
            require(!MplMetadata.isControlOrFormat(hi + 1) || _inLater(n, hi + 1), "above a range");
        }
        require(n == 23, "23 ranges");
        require(count == 235, "235 code points");
    }

    function rangeAt(uint256 i) external view returns (uint256, uint256) {
        string memory k = string.concat(".table[", vm.toString(i), "]");
        return (
            vm.parseJsonUint(vm.readFile(FILE), string.concat(k, "[0]")),
            vm.parseJsonUint(vm.readFile(FILE), string.concat(k, "[1]"))
        );
    }

    function _inEarlier(uint256 n, uint256 cp) internal view returns (bool) {
        for (uint256 i = 0; i < n; i++) {
            (uint256 a, uint256 b) = this.rangeAt(i);
            if (cp >= a && cp <= b) return true;
        }
        return false;
    }

    function _inLater(uint256 n, uint256 cp) internal view returns (bool) {
        for (uint256 i = n + 1; i < 23; i++) {
            (uint256 a, uint256 b) = this.rangeAt(i);
            if (cp >= a && cp <= b) return true;
        }
        return false;
    }
}
