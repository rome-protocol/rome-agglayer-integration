// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

/// @dev The bridge functions the legacy factory calls, written from its public ABI.
interface IBridgeL2 {
    function networkID() external view returns (uint32);
    function bridgeManager() external view returns (address);
    function WETHToken() external view returns (address);
    function tokenInfoToWrappedToken(bytes32 tokenInfoHash) external view returns (address);
    function computeTokenProxyAddress(uint32 originNetwork, address originTokenAddress) external view returns (address);

    // onlyBridgeManager.
    function setMultipleSovereignTokenAddress(
        uint32[] memory originNetworks,
        address[] memory originTokenAddresses,
        address[] memory sovereignTokenAddresses,
        bool[] memory isNotMintable
    ) external;
    function removeLegacySovereignTokenAddress(address legacySovereignTokenAddress) external;
    function setSovereignWETHAddress(address sovereignWETHTokenAddress, bool isNotMintable) external;
    function deployWrappedTokenAndRemap(uint32 originNetwork, address originTokenAddress, bool isNotMintable) external;
    function setBridgeManager(address newBridgeManager) external;
}

/// @dev An ERC-20's supply read.
interface ITotalSupply {
    function totalSupply() external view returns (uint256);
}
