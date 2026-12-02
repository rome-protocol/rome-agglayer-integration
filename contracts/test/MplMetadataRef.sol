// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {MplMetadata} from "../src/MplMetadata.sol";
import {ISystemProgramPrecompile, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";

/// @dev Test-only helpers: the strict-check-then-wrap name and symbol the wrapper factory builds, and the pure metadata account derivation.
library MplMetadataRef {
    function romeName(string memory originName) internal pure returns (string memory) {
        MplMetadata.requireName(originName, true);
        return MplMetadata.wrapName(originName);
    }

    function romeSymbol(string memory originSymbol) internal pure returns (string memory) {
        MplMetadata.requireSymbol(originSymbol, true);
        return MplMetadata.wrapSymbol(originSymbol);
    }

    function metadataPda(bytes32 mint) internal pure returns (bytes32 pda) {
        ISystemProgramPrecompile.Seed[] memory seeds = new ISystemProgramPrecompile.Seed[](3);
        seeds[0] = ISystemProgramPrecompile.Seed(bytes("metadata"));
        seeds[1] = ISystemProgramPrecompile.Seed(abi.encodePacked(MplMetadata.PROGRAM));
        seeds[2] = ISystemProgramPrecompile.Seed(abi.encodePacked(mint));
        (pda,) = ISystemProgramPrecompile(SYSTEM_PROGRAM_PRECOMPILE).find_program_address(MplMetadata.PROGRAM, seeds);
    }
}
