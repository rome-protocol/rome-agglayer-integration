// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";

// The adapter and the factory never import the AGPL agglayer-contracts: they are
// written against interfaces of our own. Scans every file under src/ (foundry.toml grants
// read access; the deploy scripts are TypeScript, in deploy/). The tests may load the published compiled artifacts of the submodule (the
// compiled-bridge test does), but must not name its AGPL source tree or pull in a library.
contract NoAgplImportTest {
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

    function _scan(string memory dir) internal view returns (uint256 files) {
        Vm.DirEntry[] memory entries = vm.readDir(dir, 5);
        for (uint256 i = 0; i < entries.length; i++) {
            if (entries[i].isDir) continue;
            string memory text = vm.readFile(entries[i].path);
            require(!_contains(text, "agglayer-contracts"), "imports or names the AGPL agglayer-contracts");
            require(!_contains(text, "AGPL"), "carries an AGPL marker");
            require(!_contains(text, "@openzeppelin"), "pulls in a library import");
            files++;
        }
    }

    function test_NoTestImportsAgplCode() public view {
        Vm.DirEntry[] memory entries = vm.readDir("test", 5);
        uint256 files;
        for (uint256 i = 0; i < entries.length; i++) {
            // Fixtures are data, never code: the scan is for imports.
            if (entries[i].isDir || _contains(entries[i].path, "/fixtures/")) continue;
            string memory text = vm.readFile(entries[i].path);
            // This file names the needles, so it is not scanned for them.
            if (_contains(entries[i].path, "NoAgplImport.t.sol")) continue;
            require(!_contains(text, "agglayer-contracts/contracts/"), "names the AGPL source tree");
            require(!_contains(text, "@openzeppelin"), "pulls in a library import");
            files++;
        }
        require(files >= 6, "the scan found no tests");
    }

    function test_NoSourceImportsAgplCode() public view {
        require(_scan("src") >= 4, "the scan found no sources");
    }
}
