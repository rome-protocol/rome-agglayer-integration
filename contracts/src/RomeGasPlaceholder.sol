// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

/// @title RomeGasPlaceholder
/// @notice The gas token Rome declares to the AggLayer bridge. Rome's native coin is USDC and must
/// never cross the bridge, so the bridge is told its "gas token" is this token, which has no supply.
/// Nobody can hold it, so nobody can deposit it on L1 and no exit of it can exist. On Rome, a send
/// of native coin through `bridgeAsset` then always reverts and ETH arrives as WETH.
/// @dev Total supply is zero for ever: there is no mint, no owner, no proxy and no admin. The
/// standard ERC-20 surface stays so the L1 bridge can read `name`, `symbol` and `decimals`
/// (`getTokenMetadata`). Nothing is imported.
contract RomeGasPlaceholder {
    // The ERC-20 interface names these in lower case.
    // forge-lint: disable-start(screaming-snake-case-const)
    string public constant name = "Rome Gas Placeholder";
    string public constant symbol = "RGP";
    uint8 public constant decimals = 18;

    // Nothing ever writes this. Constant so no storage exists at all.
    uint256 public constant totalSupply = 0;
    // forge-lint: disable-end(screaming-snake-case-const)

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _transfer(msg.sender, to, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= value, "RGP: allowance");
            allowance[from][msg.sender] = allowed - value;
        }
        _transfer(from, to, value);
        return true;
    }

    function _transfer(address from, address to, uint256 value) private {
        // Every balance is zero, so only a zero-value transfer can pass.
        require(balanceOf[from] >= value, "RGP: balance");
        emit Transfer(from, to, value);
    }
}
