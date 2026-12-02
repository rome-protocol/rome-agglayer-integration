// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {SPL_CACHED, ISplCached, ISplWrapper} from "./interfaces/IRomeSpl.sol";

interface IPassThroughOwner {
    function wrapper() external view returns (address);
}

/// @notice An adapter's keyless pass-through account: it holds a claim for one call, then is empty again.
/// @dev The constructor makes its token account, makes the wrapper its SPL delegate and gives the
/// adapter an unlimited wrapper allowance, then returns empty code: nothing can change them later.
contract SplPassThrough {
    error ApproveRefused();

    constructor() {
        address wrapper = IPassThroughOwner(msg.sender).wrapper();
        ISplWrapper w = ISplWrapper(wrapper);
        w.create_token_account(address(this));
        ISplCached(SPL_CACHED).approve(wrapper, type(uint64).max, w.mint_id());
        if (!w.approve(msg.sender, type(uint256).max)) revert ApproveRefused();
        assembly ("memory-safe") {
            return(0, 0)
        }
    }
}
