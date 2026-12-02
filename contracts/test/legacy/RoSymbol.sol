// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

import {MplMetadataV2} from "./MplMetadataV2.sol";
import {MplMetadataCut} from "./MplMetadataCut.sol";

/// @title RoSymbol
/// @notice FROZEN: the "ro" symbol rule that `SplAdapterFactoryV1` made on the Rome test chain: "ro" and the origin's symbol cut to 8 bytes,
/// checked whole first. `MplMetadata.romeSymbol` is now the origin's own symbol and refuses blank text, so the frozen factory
/// keeps its old behaviour from this copy and the frozen text check. Imported only by `SplAdapterFactoryV1.sol` in this folder.
library RoSymbol {
    uint256 internal constant ORIGIN_SYMBOL_CUT = 8;

    function romeSymbol(string memory originSymbol) internal pure returns (string memory) {
        if (!MplMetadataV2.checkText(bytes(originSymbol), MplMetadataV2.NO_SYMBOL_HASH)) {
            revert MplMetadataV2.BadSymbol();
        }
        string memory kept = MplMetadataCut.cut(originSymbol, ORIGIN_SYMBOL_CUT);
        // After the check the kept part cannot be empty (a character is at most 4 bytes): a guard, not a path.
        if (bytes(kept).length == 0) revert MplMetadataV2.BadSymbol();
        return string.concat("ro", kept);
    }
}
