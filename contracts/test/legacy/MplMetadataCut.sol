// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

/// @notice `MplMetadata.cut` as it was before it left `src`: the cut of the frozen v1 symbol rule
/// (`RoSymbol`) and the reference for the UTF-8 boundary tests.
library MplMetadataCut {
    function cut(string memory s, uint256 maxBytes) internal pure returns (string memory) {
        bytes memory b = bytes(s);
        if (b.length <= maxBytes) return s;
        return string(_head(b, _boundary(b, maxBytes)));
    }

    function _boundary(bytes memory b, uint256 maxBytes) private pure returns (uint256 end) {
        end = maxBytes;
        while (end != 0 && (uint8(b[end]) & 0xC0) == 0x80) {
            end--;
        }
    }

    function _head(bytes memory b, uint256 end) private pure returns (bytes memory out) {
        assembly ("memory-safe") {
            out := mload(0x40)
            mstore(out, end)
            for { let i := 0 } lt(i, end) { i := add(i, 32) } {
                mstore(add(add(out, 32), i), mload(add(add(b, 32), i)))
            }
            mstore(add(add(out, 32), end), 0)
            mstore(0x40, and(add(add(out, add(end, 64)), 31), not(31)))
        }
    }
}
