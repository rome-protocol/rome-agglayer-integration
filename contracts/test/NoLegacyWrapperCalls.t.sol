// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";

// The legacy wrapper factory's `add_spl_token_no_metadata`
// and its symbol index (`token_by_symbol_hash`, `mint_by_symbol_hash`) have no caller in `contracts/src/`, and the wrapper factory's interface
// and mock have neither. Only `IRomeSplFactory`, which describes the legacy factory, and the legacy mock may name them.
contract NoLegacyWrapperCallsTest {
    Vm internal constant vm = Vm(VM_ADDRESS);

    function _contains(string memory haystack, string memory needle) internal pure returns (bool) {
        bytes memory h = bytes(haystack);
        bytes memory n = bytes(needle);
        if (n.length > h.length) return false;
        for (uint256 i = 0; i + n.length <= h.length; i++) {
            bool same = true;
            for (uint256 j = 0; j < n.length; j++) {
                if (h[i + j] != n[j]) {
                    same = false;
                    break;
                }
            }
            if (same) return true;
        }
        return false;
    }

    /// @dev The part of `text` from `from` up to (not including) `to`.
    function _between(string memory text, string memory from, string memory to) internal pure returns (string memory) {
        bytes memory t = bytes(text);
        uint256 a = _indexOf(t, bytes(from), 0);
        require(a != type(uint256).max, "section start not found");
        uint256 b = _indexOf(t, bytes(to), a + 1);
        require(b != type(uint256).max, "section end not found");
        bytes memory out = new bytes(b - a);
        for (uint256 i = 0; i < out.length; i++) {
            out[i] = t[a + i];
        }
        return string(out);
    }

    function _indexOf(bytes memory h, bytes memory n, uint256 start) internal pure returns (uint256) {
        for (uint256 i = start; i + n.length <= h.length; i++) {
            bool same = true;
            for (uint256 j = 0; j < n.length; j++) {
                if (h[i + j] != n[j]) {
                    same = false;
                    break;
                }
            }
            if (same) return i;
        }
        return type(uint256).max;
    }

    function test_NoSourceOutsideLegacyCallsTheLegacyWrapperFactory() public view {
        Vm.DirEntry[] memory entries = vm.readDir("src", 5);
        uint256 files;
        for (uint256 i = 0; i < entries.length; i++) {
            if (entries[i].isDir) continue;
            string memory text = vm.readFile(entries[i].path);
            files++;
            if (_contains(entries[i].path, "interfaces/IRomeSpl.sol")) {
                // The interface of the legacy factory itself is the one place that may name them; everything else in the file may not.
                string memory legacyBlock =
                    _between(text, "interface IRomeSplFactory {", "interface IRomeSplFactoryE1 {");
                string memory rest = string.concat(
                    _between(text, "// forge-lint: disable-start", "interface IRomeSplFactory {"),
                    _between(text, "interface IRomeSplFactoryE1 {", "// forge-lint: disable-end")
                );
                require(_contains(legacyBlock, "add_spl_token_no_metadata"), "the legacy interface lost its call");
                require(
                    !_contains(rest, "add_spl_token_no_metadata"),
                    "IRomeSpl.sol names the legacy call outside IRomeSplFactory"
                );
                require(!_contains(rest, "symbol_hash"), "IRomeSpl.sol names a symbol getter outside IRomeSplFactory");
                continue;
            }
            require(
                !_contains(text, "add_spl_token_no_metadata"),
                string.concat("calls the legacy wrapper factory: ", entries[i].path)
            );
            require(
                !_contains(text, "token_by_symbol_hash"), string.concat("reads the symbol index: ", entries[i].path)
            );
            require(!_contains(text, "mint_by_symbol_hash"), string.concat("reads the symbol index: ", entries[i].path));
        }
        require(files >= 8, "the scan found no sources");
    }

    function test_E1sInterfaceAndMockHaveNeitherGetterNorTheLegacyCall() public view {
        string memory iface = vm.readFile("src/interfaces/IRomeSpl.sol");
        string memory e1 = _between(iface, "interface IRomeSplFactoryE1 {", "// forge-lint: disable-end");
        require(!_contains(e1, "symbol_hash") && !_contains(e1, "add_spl_token_no_metadata"), "E1's interface");
        require(
            _contains(e1, "add_spl_token_by_authority") && _contains(e1, "add_spl_token_with_metadata")
                && _contains(e1, "preview"),
            "E1's calls"
        );
        string memory mocks = vm.readFile("test/mocks/RomeMocks.sol");
        string memory mockE1 = _between(mocks, "contract MockE1 {", "contract MockRomeSplFactory {");
        require(!_contains(mockE1, "symbol_hash") && !_contains(mockE1, "add_spl_token_no_metadata"), "E1's mock");
    }

    function test_NoSymbolSuffixPathIsLeftInFactoryVersion2() public view {
        string memory f = vm.readFile("src/SplAdapterFactory.sol");
        require(!_contains(f, "_wrapperSymbol") && !_contains(f, "_symbolFree"), "the suffix path");
        require(!_contains(f, "MAX_SYMBOL_TRIES") && !_contains(f, "SymbolsTaken"), "the suffix constants");
        require(!_contains(f, "pendingWrapperSymbol") && !_contains(f, "wrapperSymbol"), "the callers' wrapper symbol");
    }
}
