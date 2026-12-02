// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {
    CPI_PROGRAM,
    HELPER_PROGRAM,
    ICpi,
    IHelperProgram,
    SYSTEM_PROGRAM_PRECOMPILE
} from "../src/interfaces/IRomeSpl.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockHelper, metadataAccountOf} from "./mocks/RomeMocks.sol";

// The lean factory (version 3): what its two changed checks do. (1) The metadata account is given with its bump and checked by one
// `create_program_address` before anything moves, and Metaplex's own check of the same derivation still stands behind it. (2) The
// bridge's network id is read once, in the constructor, and every later guard uses that copy: no call to the bridge for it.
contract SplAdapterFactoryLeanTest is AssetModelBase {
    MockHelper internal constant HELPER = MockHelper(HELPER_PROGRAM);

    function _owner() internal view override returns (address) {
        return address(this);
    }

    /// @dev A token set up and mapped (the owner's finish), its metadata not made yet.
    function _mapped(address token, bytes32 salt) internal returns (SplAdapter a) {
        a = SplAdapter(_setup(NET, token, "Tether USD", "USDT", 6, 6, salt, false));
    }

    // ----- the metadata account -----

    function test_TheRightAccountAndBumpNameTheToken() public {
        SplAdapter a = _mapped(TOKEN, SALT);
        (bytes32 account, uint8 bump) = metadataAccountOf(a.mintId());
        _assert(factory.metadata(NET, TOKEN, account, bump) == address(a), "named");
        _assert(a.metadataCreated() && CPI.calls() == 1, "the metadata exists");
    }

    function test_AWrongAccountRevertsBeforeAnyLamportsMoveAndTheRetryWorks() public {
        SplAdapter a = _mapped(TOKEN, SALT);
        (bytes32 account, uint8 bump) = metadataAccountOf(a.mintId());
        uint256 swapped = HELPER.swapped(address(a));
        // Another mint's metadata account, a random key, and the zero key.
        SplAdapter other = _mapped(TOKEN2, keccak256("another salt"));
        (bytes32 otherAccount, uint8 otherBump) = metadataAccountOf(other.mintId());
        bytes32[3] memory wrong = [otherAccount, keccak256("a random key"), bytes32(0)];
        for (uint256 i = 0; i < wrong.length; i++) {
            vm.expectRevert(SplAdapterFactory.WrongMetadataAccount.selector);
            factory.metadata(NET, TOKEN, wrong[i], bump);
        }
        // The other mint's account with the other mint's bump, still not this mint's.
        vm.expectRevert(SplAdapterFactory.WrongMetadataAccount.selector);
        factory.metadata(NET, TOKEN, otherAccount, otherBump);
        _assert(CPI.calls() == 0, "a CPI was made");
        _assert(!a.metadataCreated(), "the adapter was flagged");
        _assert(HELPER.swapped(address(a)) == swapped, "lamports moved for a refused account");
        _assert(HELPER.lamportsOf(HELPER.pda(address(a))) == 0, "the adapter's PDA was funded");
        // The retry with the right account goes through: the refusals left nothing behind.
        _assert(factory.metadata(NET, TOKEN, account, bump) == address(a), "the retry");
        _assert(CPI.calls() == 1 && a.metadataCreated(), "named once");
    }

    function test_ARefusedAccountMakesNoHelperOrCpiCallAtAll() public {
        SplAdapter a = _mapped(TOKEN, SALT);
        (bytes32 account, uint8 bump) = metadataAccountOf(a.mintId());
        // The account check runs before the adapter is called: no gas-to-lamports swap (the funding) and no Solana invoke (the Metaplex
        // CPI) is made for a refused account, not even one that is then reverted.
        vm.expectCall(HELPER_PROGRAM, abi.encodePacked(IHelperProgram.swap_gas_to_lamports.selector), 0);
        vm.expectCall(CPI_PROGRAM, abi.encodePacked(ICpi.invoke.selector), 0);
        vm.expectRevert(SplAdapterFactory.WrongMetadataAccount.selector);
        factory.metadata(NET, TOKEN, bytes32(uint256(account) ^ 1), bump);
    }

    function test_AWrongBumpRevertsAndSoDoesABumpTheCurveRefuses() public {
        SplAdapter a = _mapped(TOKEN, SALT);
        (bytes32 account,) = metadataAccountOf(a.mintId());
        // Bump 254 derives another address than the account (the double's own address per bump); bump 0 stands for a point on the
        // curve, which the real precompile refuses.
        vm.expectRevert(SplAdapterFactory.WrongMetadataAccount.selector);
        factory.metadata(NET, TOKEN, account, 254);
        vm.expectRevert(SplAdapterFactory.WrongMetadataAccount.selector);
        factory.metadata(NET, TOKEN, account, 0);
        _assert(CPI.calls() == 0 && !a.metadataCreated(), "a trace");
    }

    function test_ANonCanonicalBumpWithItsOwnAddressPassesTheFactoryButMetaplexRefusesItInTheSameTransaction() public {
        SplAdapter a = _mapped(TOKEN, SALT);
        // The address of bump 254 (a valid derivation, not the canonical one): the factory's check says yes, Metaplex's does not.
        bytes32 mint = a.mintId();
        MockCpiSeeds seeds = new MockCpiSeeds();
        bytes32 account254 = seeds.account(mint, 254);
        _assert(MplMetadata.PROGRAM != bytes32(0), "program");
        uint256 swapped = HELPER.swapped(address(a));
        vm.expectRevert(bytes("invoke(): not the metadata PDA of the mint"));
        factory.metadata(NET, TOKEN, account254, 254);
        // The whole transaction is undone: no account, no lamports, no flag.
        _assert(CPI.calls() == 0 && !a.metadataCreated(), "a trace");
        _assert(HELPER.swapped(address(a)) == swapped, "lamports stayed funded");
        // And the canonical pair still works afterwards.
        (bytes32 account, uint8 bump) = metadataAccountOf(mint);
        factory.metadata(NET, TOKEN, account, bump);
        _assert(a.metadataCreated(), "named with the canonical pair");
    }

    function test_AMissingSystemPrecompileRefusesEveryAccount() public {
        SplAdapter a = _mapped(TOKEN, SALT);
        (bytes32 account, uint8 bump) = metadataAccountOf(a.mintId());
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, "");
        // A call to an address with no code succeeds with no answer: it is no account, even for the right pair.
        vm.expectRevert(SplAdapterFactory.WrongMetadataAccount.selector);
        factory.metadata(NET, TOKEN, account, bump);
        _assert(CPI.calls() == 0 && !a.metadataCreated(), "a trace");
    }

    function test_TheEthStepChecksTheAccountToo() public {
        address eth = _setupEth(keccak256("eth salt"));
        (bytes32 account, uint8 bump) = metadataAccountOf(SplAdapter(eth).mintId());
        vm.expectRevert(SplAdapterFactory.WrongMetadataAccount.selector);
        factory.metadataEth(bytes32(uint256(account) ^ 1), bump);
        _assert(CPI.calls() == 0, "a CPI");
        _assert(factory.metadataEth(account, bump) == eth, "named with the right account");
    }

    function test_TheAccountIsCheckedAfterTheMappingAndNoOpenGuardStandsInFront() public {
        // Not mapped yet: the mapping refusal comes first, whatever account is given.
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(NET, TOKEN, bytes32(uint256(7)), 3);
        // Mapped, a stranger while closed: the step is open to anyone, so the account check answers.
        SplAdapter a = _mapped(TOKEN, SALT);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.WrongMetadataAccount.selector);
        factory.metadata(NET, TOKEN, bytes32(uint256(7)), 3);
        _assert(!a.metadataCreated(), "flagged");
    }

    // ----- the bridge's network id -----

    function test_TheNetworkIdIsReadOnceInTheConstructor() public {
        _assert(factory.localNetwork() == bridge.networkID() && factory.localNetwork() == HOME, "the id");
        _assert(factory.isHome(), "home");
        // After construction the factory's own guards never ask the bridge for it: `metadata` makes no networkID call (the book's `map`,
        // which is not changed, still reads it in `finish`, so the setup comes first and only the step is watched).
        SplAdapter a = _mapped(TOKEN, SALT);
        (bytes32 account, uint8 bump) = metadataAccountOf(a.mintId());
        vm.expectCall(address(bridge), abi.encodeWithSignature("networkID()"), 0);
        factory.metadata(NET, TOKEN, account, bump);
    }

    function test_AnOriginOfTheBridgesOwnNetworkIsStillRefusedOnEveryPath() public {
        uint32 own = factory.localNetwork();
        factory.setOpenSetup(true);
        vm.expectRevert(SplAdapterFactory.InvalidOrigin.selector);
        factory.begin(own, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.expectRevert(SplAdapterFactory.InvalidOrigin.selector);
        factory.finish(own, TOKEN);
        vm.expectRevert(SplAdapterFactory.InvalidOrigin.selector);
        factory.metadata(own, TOKEN, bytes32(0), 255);
        vm.expectRevert(SplAdapterFactory.InvalidOrigin.selector);
        factory.verifyOrigin(own, TOKEN, "Tether USD", "USDT", 6);
        vm.expectRevert(SplAdapterFactory.InvalidOrigin.selector);
        factory.finish(own, TOKEN, address(0xAD), "Tether USD", "USDT", 6, 6, false);
    }

    function test_AFactoryOnAnotherChainStillReadsItsOwnNetworkAndRefusesEverySetup() public {
        // A bridge whose network id is not the book's home network: `isHome` is false, `localNetwork` is that bridge's id.
        bridge.setNetworkID(9);
        SplAdapterFactory f2 = _newFactory(address(book), address(this));
        _assert(f2.localNetwork() == 9 && !f2.isHome(), "the other chain");
        vm.expectRevert(SplAdapterFactory.NotHome.selector);
        f2.prepare("Tether USD", "USDT", 6, 6, SALT);
        vm.expectRevert(SplAdapterFactory.NotHome.selector);
        f2.metadata(NET, TOKEN, bytes32(0), 255);
    }
}

/// @dev The metadata account of a mint for one bump, as the System precompile double gives it.
contract MockCpiSeeds {
    function account(bytes32 mint, uint8 bump) external view returns (bytes32) {
        MplSeed[] memory seeds = new MplSeed[](3);
        seeds[0] = MplSeed(bytes("metadata"));
        seeds[1] = MplSeed(abi.encodePacked(MplMetadata.PROGRAM));
        seeds[2] = MplSeed(abi.encodePacked(mint));
        return IDouble(SYSTEM_PROGRAM_PRECOMPILE).create_program_address(MplMetadata.PROGRAM, seeds, bump);
    }
}

struct MplSeed {
    bytes item;
}

interface IDouble {
    function create_program_address(bytes32 program, MplSeed[] memory seeds, uint8 bump) external view returns (bytes32);
}
