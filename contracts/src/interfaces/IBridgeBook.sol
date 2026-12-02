// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

/// @dev The bridge functions the book and factory call. It leaves out `deployWrappedTokenAndRemap`
/// on purpose: a test checks that neither contract holds its selector.
interface IBridgeBook {
    function networkID() external view returns (uint32);
    function WETHToken() external view returns (address);
    function tokenInfoToWrappedToken(bytes32 tokenInfoHash) external view returns (address);
    function computeTokenProxyAddress(uint32 originNetwork, address originTokenAddress) external view returns (address);

    // onlyBridgeManager: the role is held by the asset book alone.
    function setMultipleSovereignTokenAddress(
        uint32[] memory originNetworks,
        address[] memory originTokenAddresses,
        address[] memory sovereignTokenAddresses,
        bool[] memory isNotMintable
    ) external;
    function removeLegacySovereignTokenAddress(address legacySovereignTokenAddress) external;
    function setSovereignWETHAddress(address sovereignWETHTokenAddress, bool isNotMintable) external;
    function setBridgeManager(address newBridgeManager) external;
}
