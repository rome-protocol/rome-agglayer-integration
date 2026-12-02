// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockWrapper, MockCpi} from "./mocks/RomeMocks.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

// Factory v2 and its invariants on every setup path: each path reads the
// book, only a home factory sets anything up, a key refused after `begin` is refused at `finish`, the owner is the timelock and
// has no pass-through to the bridge, the refuser can only switch open setup OFF, and a mint is named only once it is mapped.
// What v2 keeps from today's factory (the open steps, the fee, the guard, the pending record, ETH) is checked at the end.
contract SplAdapterFactoryV2Test is AssetModelBase {
    // ===== helpers =====

    function _openSetup() internal {
        _exec(address(factory), abi.encodeCall(factory.setOpenSetup, (true)));
    }

    function _refuse(address token) internal {
        vm.prank(REFUSER);
        book.refuseOrigin(NET, token, bytes32(0), "issuer-native", "https://issuer.example");
    }

    function _notCarried() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.NotCarried);
    }

    /// @dev An operation of the owner that must fail: scheduled and ripe, then executed with the error expected.
    function _ownerReverts(address target, bytes memory data, bytes memory err) internal {
        bytes32 salt = _schedule(target, data);
        if (err.length == 0) vm.expectRevert();
        else vm.expectRevert(err);
        _execute(target, data, salt);
    }

    function _begin(address caller, address token) internal returns (address adapter) {
        vm.prank(caller);
        adapter = factory.begin(NET, token, "Tether USD", "USDT", 6, 6, SALT);
    }

    function _wallet(string memory label) internal pure returns (bytes32 wallet, address evm) {
        wallet = keccak256(bytes(label));
        evm = address(uint160(uint256(keccak256(abi.encodePacked(wallet)))));
    }

    /// @dev A second book and factory on the same bridge whose home is another network: `isHome` is false.
    function _nonHome() internal returns (SplAdapterFactory f2, AssetBook b2) {
        IAssetBook.Config memory c = _config(address(bridge), address(timelock), address(0));
        c.homeNetwork = HOME + 5;
        address[] memory writers = new address[](1);
        writers[0] = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        b2 = new AssetBook(c, writers, new IAssetBook.Grandfathered[](0));
        f2 = _newFactory(address(b2), address(timelock));
    }

    // ===== deploy =====

    function test_TheFactoryIsReadBackAfterDeployItIsHomeAndOwnedByTheTimelock() public view {
        _assert(factory.owner() == address(timelock) && factory.pendingOwner() == address(0), "owner");
        _assert(address(factory.book()) == address(book), "the book");
        _assert(
            address(factory.bridge()) == address(bridge) && address(factory.romeSplFactory()) == address(rome),
            "the bridge and Rome's factory"
        );
        _assert(factory.isHome(), "isHome on the home chain");
        _assert(!factory.openSetup(), "open setup ships OFF");
        _assert(
            bridge.bridgeManager() == address(book) && bridge.bridgeManager() != address(factory),
            "the factory holds no role on the bridge"
        );
    }

    function test_TheConstructorRefusesZeroAddressesAndABookOfAnotherBridgeOrAnotherWrapperFactory() public {
        address t = address(timelock);
        address b = address(bridge);
        address e1 = address(rome);
        address lg = address(legacy);
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(address(0), e1, lg, t, address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(b, address(0), lg, t, address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(b, e1, address(0), t, address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(b, e1, lg, address(0), address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(b, e1, lg, t, address(0), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.BookMismatch.selector);
        new SplAdapterFactory(address(0xB1), e1, lg, t, address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.BookMismatch.selector);
        new SplAdapterFactory(b, address(0xB2), lg, t, address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.BookMismatch.selector);
        new SplAdapterFactory(b, e1, address(0xB3), t, address(book), MINT_RENT, METADATA_RENT, "");
    }

    // ===== every setup path refuses a key the book refuses =====

    function test_EveryOpenPathRefusesAKeyTheBookRefuses() public {
        _openSetup();
        _claimed(TOKEN);
        _refuse(TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(_notCarried());
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        (bytes32 wallet, address evm) = _wallet("alice");
        vm.prank(evm);
        vm.expectRevert(_notCarried());
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, wallet, type(uint64).max);
        _assert(
            factory.adapterOf(_key(TOKEN)) == address(0) && factory.pending(_key(TOKEN)) == address(0),
            "nothing was made"
        );
        _assert(
            bridge.tokenInfoToWrappedToken(_key(TOKEN)) != address(0) && book.canonical(_key(TOKEN)) == address(0),
            "nothing was mapped"
        );
    }

    function test_EveryOwnerPathRefusesAKeyTheBookRefuses() public {
        _refuse(TOKEN);
        _ownerReverts(
            address(factory), _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false), _notCarried()
        );
        _ownerReverts(
            address(factory), _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false), _notCarried()
        );
        _ownerReverts(
            address(factory), _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, true), _notCarried()
        );
        _ownerReverts(
            address(factory), _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, true), _notCarried()
        );
        _assert(
            factory.adapterOf(_key(TOKEN)) == address(0) && factory.pending(_key(TOKEN)) == address(0),
            "nothing was made"
        );
    }

    function test_TheEthPathsRefuseTheEthKeyWhenTheBookRefusesIt() public {
        vm.prank(REFUSER);
        book.refuseOrigin(0, address(0), bytes32(0), "r", "u");
        _ownerReverts(address(factory), _ethFinishCall(factory, SALT), _notCarried());
        _ownerReverts(address(factory), _ethFinishCall(factory, SALT), _notCarried());
        _ownerReverts(address(factory), _ethFinishCall(factory, SALT), _notCarried());
    }

    function test_AnIssuerRouteAndTheGasKeyRefuseEveryPathToo() public {
        // The gas key, on the open and the owner paths.
        _openSetup();
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.GasKey.selector);
        factory.begin(GAS_NET, GAS_TOKEN, "Rome Gas", "RGP", 18, 9, SALT);
        _ownerReverts(
            address(factory),
            _finishCall(factory, GAS_NET, GAS_TOKEN, "Rome Gas", "RGP", 18, 9, SALT, false),
            abi.encodeWithSelector(AssetBook.GasKey.selector)
        );
    }

    function test_EveryPathRefusesOriginAddressZero() public {
        _openSetup();
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.begin(NET, address(0), "Ether", "ETH", 18, 9, SALT);
        (bytes32 wallet, address evm) = _wallet("alice");
        vm.prank(evm);
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.beginFromSolana(NET, address(0), "Ether", "ETH", 18, 9, SALT, wallet, type(uint64).max);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.finish(NET, address(0));
        _prime(NET, address(0));
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.metadata(NET, address(0), _pa, _pb);
        bytes memory err = abi.encodeWithSelector(SplAdapterFactory.ZeroAddress.selector);
        _ownerReverts(address(factory), _finishCall(factory, NET, address(0), "Ether", "ETH", 18, 9, SALT, false), err);
        _ownerReverts(address(factory), _finishCall(factory, NET, address(0), "Ether", "ETH", 18, 9, SALT, false), err);
        _ownerReverts(address(factory), _finishCall(factory, NET, address(0), "Ether", "ETH", 18, 9, SALT, true), err);
        _ownerReverts(address(factory), _finishCall(factory, NET, address(0), "Ether", "ETH", 18, 9, SALT, true), err);
    }

    function test_AKeyRefusedAfterBeginIsRefusedAtFinish() public {
        _openSetup();
        _claimed(TOKEN);
        address adapter = _begin(ALICE, TOKEN);
        _assert(factory.pending(_key(TOKEN)) == adapter, "begun");
        _refuse(TOKEN);
        vm.prank(BOB);
        vm.expectRevert(_notCarried());
        factory.finish(NET, TOKEN);
        _assert(bridge.tokenInfoToWrappedToken(_key(TOKEN)) != adapter, "not mapped");
        // The book refuses the mapping on its own too, so even a factory that forgot to look could not map it.
        vm.prank(address(factory));
        vm.expectRevert(_notCarried());
        book.map(NET, TOKEN, adapter, false);
    }

    function test_AKeyRefusedAfterPrepareIsRefusedAtTheOwnersFinish() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        _assert(factory.prepared(adapter), "prepared");
        _refuse(TOKEN);
        _ownerReverts(
            address(factory), _finishData(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false), _notCarried()
        );
        _assert(book.canonical(_key(TOKEN)) == address(0), "never mapped");
    }

    // ===== only the home factory sets anything up =====

    function test_ANonHomeFactoryRefusesEveryPath() public {
        (SplAdapterFactory f2, AssetBook b2) = _nonHome();
        _assert(!f2.isHome(), "not home");
        bytes memory notHome = abi.encodeWithSelector(SplAdapterFactory.NotHome.selector);
        vm.prank(ALICE);
        vm.expectRevert(notHome);
        f2.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        (bytes32 wallet, address evm) = _wallet("alice");
        vm.prank(evm);
        vm.expectRevert(notHome);
        f2.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, wallet, type(uint64).max);
        vm.prank(ALICE);
        vm.expectRevert(notHome);
        f2.finish(NET, TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(notHome);
        f2.metadata(NET, TOKEN, bytes32(0), 255);
        // `prepare` is open to anyone but not on a non-home factory: it makes nothing there.
        vm.expectRevert(notHome);
        f2.prepare("Tether USD", "USDT", 6, 6, SALT);
        // The owner's paths, through the timelock (an adapter address that never existed: the home check comes first).
        _ownerReverts(address(f2), _finishData(NET, TOKEN, address(0xAD), "Tether USD", "USDT", 6, 6, false), notHome);
        _ownerReverts(address(f2), _finishData(NET, TOKEN, address(0xAD), "Tether USD", "USDT", 6, 6, true), notHome);
        _ownerReverts(address(f2), abi.encodeCall(f2.finishEth, (address(0xAD))), notHome);
        _ownerReverts(address(f2), abi.encodeCall(f2.metadataEth, (bytes32(0), uint8(255))), notHome);
        _assert(f2.adapterOf(_key(TOKEN)) == address(0), "nothing was made");
        _assert(!b2.isHomeChain(), "the book of a non-home chain");
    }

    // ===== the owner is the timelock, with no pass-through; the refuser can only close open setup =====

    function test_TheOwnerIsTheTimelockAndNoOtherCallerHoldsAnOwnersPower() public {
        bytes[] memory calls = new bytes[](19);
        calls[0] = _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        calls[1] = _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        calls[2] = _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, true);
        calls[3] = _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, true);
        calls[4] = _ethFinishCall(factory, SALT);
        calls[5] = _ethFinishCall(factory, SALT);
        calls[6] = _ethFinishCall(factory, SALT);
        calls[7] = abi.encodeCall(factory.clearVerified, (NET, TOKEN));
        calls[8] = abi.encodeCall(factory.setMintRentLamports, (1));
        calls[9] = abi.encodeCall(factory.setMetadataRentLamports, (1));
        calls[10] = abi.encodeCall(factory.setSetupFeeUsdc, (0));
        calls[11] = abi.encodeCall(factory.setSetupFeeLamports, (0));
        calls[12] = abi.encodeCall(factory.setFeeRecipient, (address(1)));
        calls[13] = abi.encodeCall(factory.setPendingExpiry, (1 days));
        calls[14] = abi.encodeCall(factory.setUriBase, ("https://x/"));
        calls[15] = abi.encodeCall(factory.transferOwnership, (address(1)));
        calls[16] = abi.encodeCall(factory.setStrictNames, (false));
        calls[17] = abi.encodeCall(factory.updateMetadataUri, (NET, TOKEN, "u"));
        calls[18] = abi.encodeCall(factory.updateMetadata, (NET, TOKEN, "n", "s", "u", bytes32(0), false));
        address[3] memory callers = [ADMIN, ALICE, REFUSER];
        for (uint256 i = 0; i < calls.length; i++) {
            for (uint256 j = 0; j < callers.length; j++) {
                // The refuser closes a token's open path too (a close-only power, like its other two).
                if (i == 7 && callers[j] == REFUSER) continue;
                vm.prank(callers[j]);
                (bool ok, bytes memory ret) = address(factory).call(calls[i]);
                _assert(
                    !ok && bytes4(ret) == SplAdapterFactory.OnlyOwner.selector,
                    "an owner's power was open to a non-owner"
                );
            }
        }
    }

    function test_OnlyTheTimelockSwitchesOpenSetupOnAfterItsDelay() public {
        vm.prank(ADMIN);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setOpenSetup(true);
        _openSetup();
        _assert(factory.openSetup(), "ON through the timelock");
    }

    function test_TheRefuserSwitchesOpenSetupOffAtOnceAndNeverOn() public {
        _openSetup();
        vm.prank(REFUSER);
        factory.setOpenSetup(false);
        _assert(!factory.openSetup(), "OFF at once, no delay");
        vm.prank(REFUSER);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setOpenSetup(true);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setOpenSetup(false);
        _assert(!factory.openSetup(), "still OFF");
        // A new refuser (set through the timelock) takes the power with the role.
        _openSetup();
        _exec(address(book), abi.encodeCall(book.setRefuser, (BOB)));
        vm.prank(REFUSER);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setOpenSetup(false);
        vm.prank(BOB);
        factory.setOpenSetup(false);
        _assert(!factory.openSetup(), "the new refuser");
    }

    // ===== a mint is named only once it is mapped =====

    function test_APendingAdapterIsNotNamedUntilItIsMapped() public {
        _exec(address(factory), abi.encodeCall(factory.setUriBase, ("https://solgate.example/t/")));
        _openSetup();
        _claimed(TOKEN);
        address adapter = _begin(ALICE, TOKEN);
        _prime(NET, TOKEN);
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(NET, TOKEN, _pa, _pb);
        _assert(!SplAdapter(adapter).metadataCreated(), "not named");
        vm.prank(BOB);
        factory.finish(NET, TOKEN);
        _prime(NET, TOKEN);
        vm.prank(BOB);
        _assert(factory.metadata(NET, TOKEN, _pa, _pb) == adapter, "named after finish");
        _assert(SplAdapter(adapter).metadataCreated(), "named");
    }

    function test_OnlyTheCanonicalAdapterIsNamedNotALegacyOne() public {
        _exec(address(factory), abi.encodeCall(factory.setUriBase, ("https://solgate.example/t/")));
        _openSetup();
        address a1 = _ownerSetup(TOKEN);
        address a2 = _ownerSetupCutover(TOKEN);
        _prime(NET, TOKEN);
        vm.prank(ALICE);
        _assert(factory.metadata(NET, TOKEN, _pa, _pb) == a2, "the canonical one is named");
        _assert(SplAdapter(a2).metadataCreated() && !SplAdapter(a1).metadataCreated(), "not the legacy one");
        // A token nothing was set up for is not named.
        _prime(NET, TOKEN2);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(NET, TOKEN2, _pa, _pb);
    }

    function test_AFactoryWhoseFormWasReplacedByAnotherFactoryVersionNamesNothing() public {
        // A new factory version is listed as a writer through the timelock and cuts the key over to its own adapter.
        address a1 = _ownerSetup(TOKEN);
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        SplAdapterFactory v3 = _newFactory(address(book), address(timelock));
        _assert(address(v3) == predicted, "predicted");
        _exec(address(book), abi.encodeCall(book.setWriter, (address(v3), true)));
        _exec(address(v3), _finishCall(v3, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, true));
        address a3 = v3.adapterOf(_key(TOKEN));
        _assert(book.canonical(_key(TOKEN)) == a3 && book.isLegacy(a1), "the new version's adapter is canonical");
        // The earlier factory still lists a1 as its own latest, but the book does not: it names nothing.
        _assert(factory.adapterOf(_key(TOKEN)) == a1, "the earlier factory's record");
        _openSetup();
        _prime(NET, TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(NET, TOKEN, _pa, _pb);
        _assert(!SplAdapter(a1).metadataCreated(), "the legacy adapter was not named");
    }

    function test_EthIsNamedOnlyOnceItIsMapped() public {
        address eth = factory.prepare("Ether", "ETH", 18, 9, SALT);
        bytes memory finishEth_ = abi.encodeCall(factory.finishEth, (eth));
        (bytes32 acct, uint8 bump) = _metaOf(SplAdapter(eth).mintId());
        bytes memory data = abi.encodeCall(factory.metadataEth, (acct, bump));
        _ownerReverts(address(factory), data, abi.encodeWithSelector(SplAdapterFactory.NotMappedYet.selector));
        _exec(address(factory), finishEth_);
        _exec(address(factory), data);
        _assert(
            SplAdapter(factory.adapterOf(book.tokenKey(0, address(0)))).metadataCreated(),
            "ETH named after it is mapped"
        );
    }

    // ===== a remap goes through the book =====

    function test_AnOwnerSetupOfAMappedKeyIsARemapAtZeroSupplyAndRefusedWithSupply() public {
        address a1 = _ownerSetup(TOKEN);
        _claim(TOKEN, ALICE, 5);
        _ownerReverts(
            address(factory),
            _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false),
            abi.encodeWithSelector(AssetBook.RemapWithSupply.selector, a1, 5)
        );
        // `ownerBegin` itself does not read the supply (the mapping is `finish`'s): the two-step path stops there, in the next test.
    }

    function test_AnOwnersFinishRemapsOnlyAtZeroSupplyAndTheCutoverFlagIsTheCallsOwn() public {
        address a1 = _ownerSetup(TOKEN);
        _claim(TOKEN, ALICE, 5);
        // Without the cutover flag the book refuses while the old form has supply.
        _ownerReverts(
            address(factory),
            _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false),
            abi.encodeWithSelector(AssetBook.RemapWithSupply.selector, a1, 5)
        );
        // As a cutover, the same prepared-then-finished path passes with supply: the flag is the finish call's argument.
        _exec(address(factory), _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, keccak256("two"), true));
        address a2 = factory.adapterOf(_key(TOKEN));
        _assert(a2 != a1 && book.isLegacy(a1) && book.canonical(_key(TOKEN)) == a2, "cut over");
    }

    function test_AStrangerCannotRemapAMappedKeyAndTheFactoryRegistersEachAdapterWithItsKey() public {
        _openSetup();
        address a1 = _ownerSetup(TOKEN);
        _assert(factory.isAdapter(a1) && factory.adapterKey(a1) == _key(TOKEN), "registered with its key");
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, a1));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
    }

    // ===== what v2 keeps from today's factory =====

    function test_AStrangerBeginsAndFinishesAfterTheFirstClaimAndOnlyWhileOpenSetupIsOn() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.SetupClosed.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _openSetup();
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        factory.begin(NET, TOKEN2, "Tether USD", "USDT", 6, 6, SALT);
        address adapter = _begin(ALICE, TOKEN);
        vm.prank(BOB);
        _assert(factory.finish(NET, TOKEN) == adapter, "anyone finishes");
        _assert(bridge.tokenInfoToWrappedToken(_key(TOKEN)) == adapter, "mapped");
        _assert(
            book.canonical(_key(TOKEN)) == adapter && factory.adapterOf(_key(TOKEN)) == adapter, "canonical in the book"
        );
        // The refuser closes open setup and a stranger can no longer finish or begin.
        vm.prank(REFUSER);
        factory.setOpenSetup(false);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.SetupClosed.selector);
        factory.begin(NET, TOKEN2, "Tether USD", "USDT", 6, 6, SALT);
    }

    function test_AStrangersBeginAndFinishMapTheToken() public {
        _openSetup();
        _claimed(TOKEN);
        vm.prank(ALICE);
        address adapter = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        factory.finish(NET, TOKEN);
        _assert(
            bridge.tokenInfoToWrappedToken(_key(TOKEN)) == adapter && book.canonical(_key(TOKEN)) == adapter,
            "mapped through the book"
        );
        // The bridge's default ERC-20 is legacy now.
        _assert(book.isLegacy(bridge.computeTokenProxyAddress(NET, TOKEN)), "the default ERC-20 became legacy");
    }

    function test_TheGuardComparesTheVerifiedValues() public {
        _openSetup();
        _claimed(TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Fake USD", "USDT", 6, 6, SALT);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.NothingPending.selector));
        factory.finish(NET, TOKEN2);
    }

    function test_APendingSetupIsClearedByAnyoneOnlyAfterItExpires() public {
        _openSetup();
        _claimed(TOKEN);
        _begin(ALICE, TOKEN);
        vm.prank(BOB);
        vm.expectRevert();
        factory.cancel(NET, TOKEN);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(BOB);
        factory.cancel(NET, TOKEN);
        _assert(factory.pending(_key(TOKEN)) == address(0), "cleared");
        // A stale one is replaced by the next begin.
        _begin(ALICE, TOKEN);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _begin(BOB, TOKEN);
        _assert(factory.pending(_key(TOKEN)) != address(0), "replaced");
    }

    function test_TheSetupFeeIsTakenOnceAtBeginAndSweptToTheRecipient() public {
        _openSetup();
        address recipient = address(0xFEE);
        _exec(address(factory), abi.encodeCall(factory.setFeeRecipient, (recipient)));
        _exec(address(factory), abi.encodeCall(factory.setSetupFeeUsdc, (2e18)));
        _claimed(TOKEN);
        vm.deal(ALICE, 10e18);
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 2e18, 1e18));
        factory.begin{value: 1e18}(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        factory.begin{value: 2e18}(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(factory.bookedFees() == 2e18 && factory.setupFeePaid(_key(TOKEN)), "booked once");
        factory.sweepFees();
        _assert(recipient.balance == 2e18 && factory.bookedFees() == 0, "swept");
        // The same token pays nothing after a cancel.
        vm.warp(vm.getBlockTimestamp() + 1 days);
        factory.cancel(NET, TOKEN);
        vm.prank(ALICE);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
    }

    function test_ASolanaCallerProvesItsWalletAndPaysNoFeeWhenNoneIsSet() public {
        _openSetup();
        _claimed(TOKEN);
        (bytes32 wallet, address evm) = _wallet("alice");
        (bytes32 other,) = _wallet("bob");
        vm.prank(evm);
        vm.expectRevert(SplAdapterFactory.NotTheCaller.selector);
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, other, type(uint64).max);
        vm.prank(evm);
        address adapter =
            factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, wallet, type(uint64).max);
        _assert(factory.pending(_key(TOKEN)) == adapter, "begun from a Solana wallet");
    }

    function test_TheOwnersSetupPicksFewerSplDecimalsAndE1NamesTheWrapper() public {
        _exec(address(factory), _finishCall(factory, NET, TOKEN, "Dai Stablecoin", "DAI", 18, 6, SALT, false));
        SplAdapter a = SplAdapter(factory.adapterOf(_key(TOKEN)));
        _assert(a.decimals() == 18 && a.splDecimals() == 6, "decimals");
        _assert(keccak256(bytes(MockWrapper(a.wrapper()).symbol())) == keccak256("DAI"), "E1 symbol");
        _assert(keccak256(bytes(MockWrapper(a.wrapper()).name())) == keccak256("Dai Stablecoin (Rome)"), "E1's name");
    }

    function test_AWrapperE1AlreadyHoldsIsRefusedAtFinishWhateverItsKind() public {
        _openSetup();
        _claimed(TOKEN);
        address adapter = _begin(ALICE, TOKEN);
        bytes32 mint = SplAdapter(adapter).mintId();
        address foreign = address(new MockWrapper(mint, "Foreign", "FRN", 6));
        rome.forceToken(mint, foreign, 2); // not the cached kind
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, foreign));
        factory.finish(NET, TOKEN);
        rome.forceToken(mint, foreign, 1); // the cached kind, the adapter's decimals: still refused, never adopted
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, foreign));
        factory.finish(NET, TOKEN);
        _assert(SplAdapter(adapter).wrapper() == address(0), "not adopted");
    }

    function test_TheMetadataUriIsTheOwnersBaseAndTheAdaptersAddress() public {
        _exec(address(factory), abi.encodeCall(factory.setUriBase, ("https://example.com/t/")));
        _openSetup();
        address adapter = _ownerSetup(TOKEN);
        _prime(NET, TOKEN);
        factory.metadata(NET, TOKEN, _pa, _pb);
        MockCpi.Meta memory md = CPI.meta(MplMetadataRef.metadataPda(SplAdapter(adapter).mintId()));
        string memory expected = string.concat("https://example.com/t/0x", MplMetadata.hexAddress(adapter));
        _assert(keccak256(bytes(md.uri)) == keccak256(bytes(expected)), "the uri");
    }

    function test_EthIsSetUpAsTheBridgesWethThroughTheBookAndASecondAdapterReplacesItOnlyAtZeroSupply() public {
        _exec(address(factory), _ethFinishCall(factory, SALT));
        bytes32 ethKey = book.tokenKey(0, address(0));
        address eth = factory.adapterOf(ethKey);
        _assert(bridge.WETHToken() == eth && book.canonical(ethKey) == eth, "WETH is the ETH adapter, through the book");
        _assert(factory.isAdapter(eth) && factory.adapterKey(eth) == ethKey, "registered");
        // At zero supply a second ETH adapter replaces the first (there is no `replace` flag: the supply check is the guard).
        _exec(address(factory), _ethFinishCall(factory, keccak256("second")));
        address eth2 = factory.adapterOf(ethKey);
        _assert(eth2 != eth && bridge.WETHToken() == eth2 && book.canonical(ethKey) == eth2, "replaced at zero supply");
        eth = eth2;
        // With supply it is refused (the factory's own check, then the book's).
        bridge.claimMessage(ALICE, 3e18);
        uint256 supply = SplAdapter(eth).circulating();
        _assert(supply != 0, "the ETH adapter has supply");
        _ownerReverts(
            address(factory),
            _ethFinishCall(factory, SALT),
            abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, eth, supply)
        );
    }

    function test_ATokenIsSentThroughTheBridgeAfterASetupThroughTheBook() public {
        _openSetup();
        _claimed(TOKEN);
        vm.prank(BOB);
        address adapter = _openSetup(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _claim(TOKEN, ALICE, 25_000_000);
        MockWrapper w = MockWrapper(SplAdapter(adapter).wrapper());
        _assert(w.balanceOf(ALICE) == 25_000_000, "claimed");
        vm.prank(ALICE);
        bridge.bridgeAsset(adapter, 25_000_000);
        _assert(w.balanceOf(ALICE) == 0 && SplAdapter(adapter).escrow() == 25_000_000, "sent");
    }
}

/// @dev The factory's timelock suite again with a 3-day delay: the delay is a deploy parameter.
contract SplAdapterFactoryV2ThreeDaysTest is SplAdapterFactoryV2Test {
    function _delay() internal pure override returns (uint256) {
        return 3 days;
    }
}
