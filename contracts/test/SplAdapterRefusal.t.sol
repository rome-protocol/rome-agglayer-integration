// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockWrapper} from "./mocks/RomeMocks.sol";

// The per-token stop: `SplAdapter.mint` asks the book's `checkRoute` for the adapter's own origin key, so the book's `refuseOrigin`
// stops the live adapter's claims at once, while `burn` (a send out) reads nothing and stays open. Only the owner's `openOrigin`
// (the timelock, after its delay) lifts it. The issuer-route rows are in AssetBook.t.sol, and the real bridge's rows in
// SplAdapterCompiledBridgeV2.t.sol.
contract SplAdapterRefusalTest is AssetModelBase {
    bytes32 internal constant SALT2 = keccak256("refusal second salt");

    function _notCarried() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.NotCarried);
    }

    function _refuse(address token) internal {
        vm.prank(REFUSER);
        book.refuseOrigin(NET, token, bytes32(0), "issuer-native", "https://issuer.example");
    }

    function _open(address token) internal {
        _exec(address(book), abi.encodeCall(book.openOrigin, (NET, token)));
    }

    function _bal(SplAdapter a, address who) internal view returns (uint256) {
        return MockWrapper(a.wrapper()).balanceOf(who);
    }

    // 1
    function test_AMintWorksWhileTheRouteIsOpenAndRevertsAfterRefuseOriginBurnsStayOpen() public {
        SplAdapter a = SplAdapter(_ownerSetup(TOKEN));
        _claim(TOKEN, ALICE, 1_000_000);
        _assert(_bal(a, ALICE) == 1_000_000 && a.circulating() == 1_000_000, "the open route mints");
        _refuse(TOKEN);
        vm.expectRevert(_notCarried());
        bridge.claimAsset(NET, TOKEN, ALICE, 5_000_000);
        _assert(a.circulating() == 1_000_000 && _bal(a, ALICE) == 1_000_000, "a refused claim minted");
        // A holder's send out still works.
        vm.prank(ALICE);
        bridge.bridgeAsset(address(a), 400_000);
        _assert(_bal(a, ALICE) == 600_000 && a.escrow() == 400_000 && a.circulating() == 600_000, "the burn");
    }

    // 2
    function test_OpenOriginThroughTheTimelockMakesTheMintWorkAgain() public {
        SplAdapter a = SplAdapter(_ownerSetup(TOKEN));
        _refuse(TOKEN);
        vm.expectRevert(_notCarried());
        bridge.claimAsset(NET, TOKEN, ALICE, 1_000);
        // The refuser cannot lift it; only the owner can, through the timelock and its delay.
        vm.prank(REFUSER);
        vm.expectRevert();
        book.openOrigin(NET, TOKEN);
        _open(TOKEN);
        bridge.claimAsset(NET, TOKEN, ALICE, 1_000);
        _assert(a.circulating() == 1_000, "minting resumed");
    }

    // 4
    function test_WhileRefusedAZeroValueClaimStillPassesAndAnyOtherClaimRevertsDustIncluded() public {
        SplAdapter a = SplAdapter(_setup(NET, TOKEN, "Gho Token", "GHO", 18, 9, SALT, false));
        _assert(a.scale() == 1e9, "scale");
        _refuse(TOKEN);
        vm.recordLogs();
        bridge.claimAsset(NET, TOKEN, ALICE, 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 minted;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(a) && logs[i].topics[0] == SplAdapter.Minted.selector) {
                (uint256 value, uint256 splAmount) = abi.decode(logs[i].data, (uint256, uint256));
                _assert(splAmount == 0 && value == 0, "Minted(to, 0, 0)");
                minted++;
            }
        }
        _assert(minted == 1, "one Minted event");
        _assert(a.circulating() == 0, "nothing minted");
        // Below one SPL unit and one SPL unit are both refused: the route is read before the dust return.
        vm.expectRevert(_notCarried());
        bridge.claimAsset(NET, TOKEN, ALICE, 999_999_999);
        vm.expectRevert(_notCarried());
        bridge.claimAsset(NET, TOKEN, ALICE, 1_000_000_000);
        _assert(a.circulating() == 0, "nothing minted");
    }

    function test_WhileOpenADustClaimStillPassesAndMintsNothing() public {
        SplAdapter a = SplAdapter(_setup(NET, TOKEN, "Gho Token", "GHO", 18, 9, SALT, false));
        vm.recordLogs();
        bridge.claimAsset(NET, TOKEN, ALICE, 999_999_999);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 minted;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(a) && logs[i].topics[0] == SplAdapter.Minted.selector) {
                (uint256 value, uint256 splAmount) = abi.decode(logs[i].data, (uint256, uint256));
                _assert(splAmount == 0 && value == 999_999_999, "Minted(to, value, 0)");
                minted++;
            }
        }
        _assert(minted == 1 && a.circulating() == 0, "nothing minted");
    }

    function test_AClaimToTheZeroAddressRevertsWithRecipientRefusedWhetherOrNotItIsDust() public {
        SplAdapter a = SplAdapter(_setup(NET, TOKEN, "Gho Token", "GHO", 18, 9, SALT, false));
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.RecipientRefused.selector, address(0)));
        bridge.claimAsset(NET, TOKEN, address(0), 5_000_000_000);
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.RecipientRefused.selector, address(0)));
        bridge.claimAsset(NET, TOKEN, address(0), 1);
        _assert(a.circulating() == 0, "nothing minted");
        // A zero-value message to 0 still lands: it moves nothing.
        bridge.claimAsset(NET, TOKEN, address(0), 0);
    }

    // 5
    function test_RefusingOneOriginLeavesAnotherAdaptersMintWorking() public {
        SplAdapter a = SplAdapter(_ownerSetup(TOKEN));
        SplAdapter b = SplAdapter(_setup(NET, TOKEN2, "Tether USD", "USDT", 6, 6, SALT2, false));
        _refuse(TOKEN);
        vm.expectRevert(_notCarried());
        bridge.claimAsset(NET, TOKEN, ALICE, 1_000);
        bridge.claimAsset(NET, TOKEN2, ALICE, 2_000);
        _assert(a.circulating() == 0 && b.circulating() == 2_000, "only the refused origin stopped");
    }

    // 6
    function test_BindSetsTheOriginKeyOnceByTheFactoryAndNeverZero() public {
        // This contract deployed it, so it is the factory.
        SplAdapter a = new SplAdapter(address(bridge), address(book), "Tether USD", "USDT", 6, 6, SALT);
        a.createMint(MINT_RENT);
        MockWrapper own = new MockWrapper(a.mintId(), "x", "X", 6);
        bytes32 key = _key(TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapter.OnlyFactory.selector);
        a.bind(address(own), key);
        vm.expectRevert(SplAdapter.ZeroKey.selector);
        a.bind(address(own), bytes32(0));
        _assert(a.originKey() == bytes32(0) && a.wrapper() == address(0), "a refused bind left a trace");
        a.bind(address(own), key);
        _assert(a.originKey() == key && a.wrapper() == address(own) && a.book() == address(book), "bound");
        vm.expectRevert(SplAdapter.AlreadySet.selector);
        a.bind(address(own), keccak256("another key"));
        _assert(a.originKey() == key, "the key is written once");
    }

    // 7
    function test_TheAdaptersBookAndKeyAreTheFactorysOnEveryPath() public {
        // prepare + the owner's finish
        SplAdapter a = SplAdapter(_ownerSetup(TOKEN));
        _assert(a.book() == address(factory.book()) && a.book() == address(book), "finish: book");
        _assert(a.originKey() == factory.adapterKey(address(a)) && a.originKey() == _key(TOKEN), "finish: key");
        // finishEth
        SplAdapter eth = SplAdapter(_setupEth(SALT2));
        bytes32 ethKey = keccak256(abi.encodePacked(uint32(0), address(0)));
        _assert(eth.book() == address(book), "finishEth: book");
        _assert(eth.originKey() == factory.adapterKey(address(eth)) && eth.originKey() == ethKey, "finishEth: key");
        // the open paths: setup, and begin + finish(net, token)
        _exec(address(factory), abi.encodeCall(factory.setOpenSetup, (true)));
        _claimed(TOKEN2);
        vm.prank(ALICE);
        SplAdapter s =
            SplAdapter(_openSetup(factory, NET, TOKEN2, "Tether USD", "USDT", 6, 6, keccak256("open setup salt")));
        _assert(s.book() == address(book) && s.originKey() == factory.adapterKey(address(s)), "setup");
        _assert(s.originKey() == _key(TOKEN2), "setup: key");
        address token3 = address(0x7E59);
        _claimed(token3);
        vm.prank(ALICE);
        SplAdapter t = SplAdapter(factory.begin(NET, token3, "Tether USD", "USDT", 6, 6, keccak256("begin salt")));
        vm.prank(ALICE);
        factory.finish(NET, token3);
        _assert(t.book() == address(book) && t.originKey() == factory.adapterKey(address(t)), "begin/finish");
        _assert(t.originKey() == _key(token3), "begin/finish: key");
    }

    // 8
    function test_ACallerOtherThanTheBridgeStillGetsOnlyBridgeWhileRefused() public {
        SplAdapter a = SplAdapter(_ownerSetup(TOKEN));
        _refuse(TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapter.OnlyBridge.selector);
        a.mint(ALICE, 1_000);
        vm.prank(address(factory));
        vm.expectRevert(SplAdapter.OnlyBridge.selector);
        a.mint(ALICE, 1_000);
    }

    // 9
    function test_RefuseMintOfTheAdaptersOwnSplMintDoesNotStopItsMint() public {
        SplAdapter a = SplAdapter(_ownerSetup(TOKEN));
        bytes32 mintId = a.mintId();
        vm.prank(REFUSER);
        book.refuseMint(mintId, "r", "u");
        bridge.claimAsset(NET, TOKEN, ALICE, 1_000);
        _assert(a.circulating() == 1_000, "refuseMint stops record and listing, not the adapter's mint");
    }

    // ETH: the WETH slot's adapter has the key of network 0 and token 0, so refusing that key stops an ETH claim.
    function test_RefusingEthStopsTheEthAdaptersMintAndRefusingWeth9DoesNot() public {
        SplAdapter eth = SplAdapter(_setupEth(SALT));
        bridge.claimMessage(ALICE, 2 gwei);
        _assert(eth.circulating() == 2 gwei / eth.scale(), "an ETH claim mints while open");
        vm.prank(REFUSER);
        book.refuseOrigin(NET, address(0xC02a), bytes32(0), "r", "u");
        bridge.claimMessage(ALICE, 2 gwei);
        vm.prank(REFUSER);
        book.refuseOrigin(0, address(0), bytes32(0), "r", "u");
        vm.expectRevert(_notCarried());
        bridge.claimMessage(ALICE, 2 gwei);
        // A zero-value message claim still runs and mints nothing.
        bridge.claimMessage(ALICE, 0);
        _exec(address(book), abi.encodeCall(book.openOrigin, (0, address(0))));
        bridge.claimMessage(ALICE, 2 gwei);
    }
}
