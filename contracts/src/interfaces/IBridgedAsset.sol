// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

/// @dev What the bridge calls on a token it maps as mintable.
interface IBridgedAsset {
    function mint(address to, uint256 value) external;
    function burn(address account, uint256 value) external;
}
