// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {RomeGasPlaceholder} from "../src/RomeGasPlaceholder.sol";

// No forge-std: the repo carries no test library, and these tests need no cheatcodes.
contract RomeGasPlaceholderTest {
    RomeGasPlaceholder internal t;

    function setUp() public {
        t = new RomeGasPlaceholder();
    }

    function _assert(bool ok, string memory why) internal pure {
        require(ok, why);
    }

    function test_ZeroTotalSupply() public view {
        _assert(t.totalSupply() == 0, "totalSupply is not zero");
        _assert(t.balanceOf(address(this)) == 0, "a balance exists");
        _assert(t.balanceOf(address(t)) == 0, "the token holds itself");
    }

    function test_MetadataMatches() public view {
        _assert(keccak256(bytes(t.name())) == keccak256("Rome Gas Placeholder"), "name");
        _assert(keccak256(bytes(t.symbol())) == keccak256("RGP"), "symbol");
        _assert(t.decimals() == 18, "decimals");
    }

    // The metadata the L2 bridge is initialised with is abi.encode(name, symbol, uint8(18)); the L1
    // bridge reports the same bytes for this token (BridgeLib.getTokenMetadata).
    function test_MetadataEncodingMatchesTheBridgeFormat() public view {
        bytes memory fromToken = abi.encode(t.name(), t.symbol(), t.decimals());
        bytes memory configured = abi.encode("Rome Gas Placeholder", "RGP", uint8(18));
        _assert(keccak256(fromToken) == keccak256(configured), "metadata bytes differ");
    }

    function _callFails(bytes memory data) internal returns (bool failed) {
        (bool ok,) = address(t).call(data);
        failed = !ok;
    }

    // Every way supply could be created or control taken answers with a revert: there is no
    // fallback, so an unknown selector fails.
    function test_NoMintOrAdminFunctionAnswers() public {
        _assert(_callFails(abi.encodeWithSignature("mint(address,uint256)", address(this), 1)), "mint(address,uint256)");
        _assert(_callFails(abi.encodeWithSignature("mint(uint256)", 1)), "mint(uint256)");
        _assert(_callFails(abi.encodeWithSignature("mint(address,uint256,bytes)", address(this), 1, "")), "mint(a,u,b)");
        _assert(_callFails(abi.encodeWithSignature("_mint(address,uint256)", address(this), 1)), "_mint");
        _assert(_callFails(abi.encodeWithSignature("burn(uint256)", 1)), "burn");
        _assert(_callFails(abi.encodeWithSignature("owner()")), "owner()");
        _assert(_callFails(abi.encodeWithSignature("transferOwnership(address)", address(this))), "transferOwnership");
        _assert(_callFails(abi.encodeWithSignature("renounceOwnership()")), "renounceOwnership");
        _assert(_callFails(abi.encodeWithSignature("upgradeTo(address)", address(this))), "upgradeTo");
        _assert(
            _callFails(abi.encodeWithSignature("upgradeToAndCall(address,bytes)", address(this), "")),
            "upgradeToAndCall"
        );
        _assert(_callFails(abi.encodeWithSignature("initialize()")), "initialize");
        _assert(_callFails(""), "a plain call must revert (no fallback)");
        (bool sent,) = address(t).call{value: 0}("");
        _assert(!sent, "a plain call succeeded");
    }

    // The same fact, read from the deployed bytecode: the dispatcher of a function that exists
    // carries its selector as a PUSH4 constant, so an absent selector is a missing function.
    function _hasSelector(bytes memory code, bytes4 sel) internal pure returns (bool) {
        for (uint256 i = 0; i + 4 < code.length; i++) {
            if (
                code[i] == 0x63 && code[i + 1] == sel[0] && code[i + 2] == sel[1] && code[i + 3] == sel[2]
                    && code[i + 4] == sel[3]
            ) {
                return true;
            }
        }
        return false;
    }

    function test_MintSelectorsAreAbsentFromTheBytecode() public view {
        bytes memory code = address(t).code;
        _assert(code.length > 0, "no code");
        bytes4[9] memory absent = [
            bytes4(keccak256("mint(address,uint256)")),
            bytes4(keccak256("mint(uint256)")),
            bytes4(keccak256("mint(address,uint256,bytes)")),
            bytes4(keccak256("burn(uint256)")),
            bytes4(keccak256("owner()")),
            bytes4(keccak256("transferOwnership(address)")),
            bytes4(keccak256("upgradeTo(address)")),
            bytes4(keccak256("upgradeToAndCall(address,bytes)")),
            bytes4(keccak256("initialize()"))
        ];
        for (uint256 i = 0; i < absent.length; i++) {
            _assert(!_hasSelector(code, absent[i]), "a mint or admin selector is in the bytecode");
        }
        // Guard the scan itself: a selector that does exist is found.
        _assert(_hasSelector(code, bytes4(keccak256("totalSupply()"))), "the scan misses a real selector");
        _assert(_hasSelector(code, bytes4(keccak256("balanceOf(address)"))), "the scan misses balanceOf");
    }

    // With no supply, no value can move and the supply stays zero.
    function test_NothingCanMove() public {
        _assert(
            !_callFails(abi.encodeWithSignature("transfer(address,uint256)", address(0xBEEF), 0)),
            "a zero transfer should pass"
        );
        _assert(
            _callFails(abi.encodeWithSignature("transfer(address,uint256)", address(0xBEEF), 1)),
            "a transfer of 1 moved"
        );
        _assert(
            _callFails(
                abi.encodeWithSignature("transferFrom(address,address,uint256)", address(0xBEEF), address(this), 1)
            ),
            "transferFrom moved"
        );
        _assert(t.approve(address(0xBEEF), type(uint256).max), "approve");
        _assert(
            _callFails(
                abi.encodeWithSignature("transferFrom(address,address,uint256)", address(this), address(0xBEEF), 1)
            ),
            "transferFrom after approve moved"
        );
        _assert(t.totalSupply() == 0, "supply changed");
    }
}
