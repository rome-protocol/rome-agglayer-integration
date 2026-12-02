// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

/// @dev Test double for Rome's L1 aggchain (AggchainECDSAMultisig): it only answers what the
/// deploy script's gas-token readback reads. The real one stores the gas token it was initialised
/// with and never sets a network, so `gasTokenNetwork` stays 0.
contract GasTokenAggchainMock {
    address public gasTokenAddress;
    uint32 public gasTokenNetwork;

    constructor(address gasToken_) {
        gasTokenAddress = gasToken_;
    }
}
