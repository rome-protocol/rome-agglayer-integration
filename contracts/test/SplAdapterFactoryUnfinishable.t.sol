// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

// Factory v8: `verifyOrigin` takes the token's name, symbol and decimals from the owner or the origin attester, once per
// token (no read of the bridge's default ERC-20). Until then a stranger's `begin` and `finish` refuse (`NotVerified`);
// from then on they take no other values, so no unfinishable reservation can be made, and `verifyOrigin` itself removes
// a differing one the owner made before it. A reservation that can still finish is never displaced.
// The setup fee stays booked once per token.
contract SplAdapterFactoryUnfinishableTest is AssetModelBase {
    address internal constant CAROL = address(0xCA201);
    address internal constant RECIPIENT = address(0xFEE0);
    uint256 internal constant FEE = 5e18;
    bytes32 internal constant WALLET = keccak256("a solana wallet");
    bytes32 internal constant SOL_RECIPIENT = keccak256("the fee recipient's solana account");

    function setUp() public override {
        super.setUp();
        factory.setOpenSetup(true);
        vm.deal(ALICE, 1_000e18);
        vm.deal(BOB, 1_000e18);
    }

    function _owner() internal view override returns (address) {
        return address(this);
    }

    function _evmOf(bytes32 wallet) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(wallet)))));
    }

    function _beginAs(address caller, string memory name_, string memory symbol_, uint8 decimals_, uint256 value)
        internal
        returns (address adapter)
    {
        vm.prank(caller);
        adapter =
            factory.begin{value: value}(NET, TOKEN, name_, symbol_, decimals_, (decimals_ < 9 ? decimals_ : 9), SALT);
    }

    function _beginSolanaAs(string memory name_, string memory symbol_, uint8 decimals_) internal returns (address) {
        vm.prank(_evmOf(WALLET));
        return factory.beginFromSolana(
            NET, TOKEN, name_, symbol_, decimals_, (decimals_ < 9 ? decimals_ : 9), SALT, WALLET, type(uint64).max
        );
    }

    function _setupAs(address caller, string memory name_, string memory symbol_, uint8 decimals_, uint256 value)
        internal
        returns (address)
    {
        address adapter = _beginAs(caller, name_, symbol_, decimals_, value);
        factory.finish(NET, TOKEN);
        return adapter;
    }

    function _pending() internal view returns (address) {
        return factory.pending(_key(TOKEN));
    }

    function _verifyCall(address caller, string memory name_, string memory symbol_, uint8 decimals_)
        internal
        returns (bool ok, bytes memory ret)
    {
        vm.prank(caller);
        (ok, ret) = address(factory).call(abi.encodeCall(factory.verifyOrigin, (NET, TOKEN, name_, symbol_, decimals_)));
    }

    function _verify() internal {
        (bool ok, bytes memory ret) = _verifyCall(address(this), "Tether USD", "USDT", 6);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _verified() internal view returns (bytes32) {
        return factory.verifiedMetadata(_key(TOKEN));
    }

    function _selectorOf(bytes memory ret) internal pure returns (bytes4 s) {
        if (ret.length >= 4) {
            assembly ("memory-safe") {
                s := mload(add(ret, 32))
            }
        }
    }

    function _cancelledNames(Vm.Log[] memory logs, address adapter) internal pure returns (bool) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (
                logs[i].topics[0] == keccak256("Cancelled(uint32,address,address)")
                    && abi.decode(logs[i].data, (address)) == adapter
            ) return true;
        }
        return false;
    }

    // ----- begin and finish need the verified values -----

    function test_AStrangerCannotBeginBeforeTheOriginIsVerified() public {
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(_evmOf(WALLET));
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
        _assert(_pending() == address(0), "nothing reserved");
    }

    function test_AStrangerCannotFinishBeforeTheOriginIsVerified() public {
        address adapter = _beginAs(address(this), "Tether USD", "USDT", 6, 0);
        vm.prank(CAROL);
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        factory.finish(NET, TOKEN);
        _assert(_pending() == adapter, "the reservation stays");
        _verify();
        vm.prank(CAROL);
        _assert(factory.finish(NET, TOKEN) == adapter, "finishes once verified");
    }

    function test_TheOwnerBeginsAndFinishesWithoutAVerifiedHash() public {
        address adapter = _setupAs(address(this), "Tether USD", "USDT", 6, 0);
        _assert(_verified() == bytes32(0), "nothing verified");
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == adapter, "mapped");
    }

    function test_FinishChecksTheBridgesMappingAgain() public {
        _verify();
        _beginAs(BOB, "Tether USD", "USDT", 6, 0);
        uint32[] memory n = new uint32[](1);
        address[] memory t = new address[](1);
        address[] memory s = new address[](1);
        bool[] memory m = new bool[](1);
        (n[0], t[0], s[0]) = (NET, TOKEN, address(0xBEEF));
        vm.prank(bridge.bridgeManager());
        bridge.setMultipleSovereignTokenAddress(n, t, s, m);
        vm.prank(CAROL);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, address(0xBEEF)));
        factory.finish(NET, TOKEN);
    }

    // ----- verifyOrigin: the owner or the attester, with the values given -----

    function test_OnlyTheOwnerOrTheAttesterVerifies() public {
        (bool ok, bytes memory ret) = _verifyCall(ALICE, "Tether USD", "USDT", 6);
        _assert(!ok && _selectorOf(ret) == SplAdapterFactory.OnlyOwner.selector, "a stranger is refused");
        _assert(factory.originAttester() == address(0), "no attester at launch");
        (ok, ret) = _verifyCall(CAROL, "Tether USD", "USDT", 6);
        _assert(!ok && _selectorOf(ret) == SplAdapterFactory.OnlyOwner.selector, "unset attester");

        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setOriginAttester(CAROL);
        vm.recordLogs();
        factory.setOriginAttester(CAROL);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(
            logs.length == 1 && logs[0].topics[0] == keccak256("OriginAttesterSet(address)")
                && address(uint160(uint256(logs[0].topics[1]))) == CAROL,
            "OriginAttesterSet"
        );
        _assert(factory.originAttester() == CAROL, "attester set");

        (ok, ret) = _verifyCall(ALICE, "Tether USD", "USDT", 6);
        _assert(!ok && _selectorOf(ret) == SplAdapterFactory.OnlyOwner.selector, "a stranger is still refused");
        (ok,) = _verifyCall(CAROL, "Tether USD", "USDT", 6);
        _assert(ok && _verified() == keccak256(abi.encode("Tether USD", "USDT", uint8(6))), "the attester verifies");

        factory.setOriginAttester(address(0));
        _assert(factory.originAttester() == address(0), "attester removed");
    }

    function test_TheVerifiedValuesAreTheGivenOnesAndNotTheDefaultErc20s() public {
        factory.setOriginAttester(CAROL);
        bridge.installDefault(NET, TOKEN, address(new DefaultErc20Mock("Other", "OTH", 18)));
        (bool ok,) = _verifyCall(CAROL, "Tether USD", "USDT", 6);
        _assert(ok, "the attester's values stand");
        _assert(_verified() == keccak256(abi.encode("Tether USD", "USDT", uint8(6))), "stored hash");
        address adapter = _setupAs(BOB, "Tether USD", "USDT", 6, 0);
        _assert(SplAdapter(adapter).decimals() == 6, "decimals");
    }

    function test_VerifyingTwiceWithTheSameValuesChangesNothing() public {
        factory.setOriginAttester(CAROL);
        _verify();
        bytes32 h = _verified();
        address good = _beginAs(BOB, "Tether USD", "USDT", 6, 0);
        vm.recordLogs();
        (bool ok,) = _verifyCall(CAROL, "Tether USD", "USDT", 6);
        _assert(ok, "a second call with the same values returns early");
        _assert(vm.getRecordedLogs().length == 0, "no event");
        _assert(_pending() == good && _verified() == h, "nothing changed");
    }

    function test_TheAttesterCannotReVerifyWithDifferentValues() public {
        factory.setOriginAttester(CAROL);
        _verify();
        bytes32 h = _verified();
        address good = _beginAs(BOB, "Tether USD", "USDT", 6, 0);
        (bool ok, bytes memory ret) = _verifyCall(CAROL, "Fake USD", "USDT", 18);
        _assert(!ok && _selectorOf(ret) == SplAdapterFactory.AlreadyVerified.selector, "AlreadyVerified");
        _assert(_pending() == good && _verified() == h, "nothing changed");
    }

    function test_VerifyDoesNotNeedOpenSetup() public {
        factory.setOriginAttester(CAROL);
        factory.setOpenSetup(false);
        (bool ok,) = _verifyCall(CAROL, "Tether USD", "USDT", 6);
        _assert(ok, "the attester verifies with open setup off");
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.SetupClosed.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
    }

    function test_AMappedElsewhereTokenIsNotVerified() public {
        address adapter = _beginAs(address(this), "Tether USD", "USDT", 6, 0);
        uint32[] memory n = new uint32[](1);
        address[] memory t = new address[](1);
        address[] memory s = new address[](1);
        bool[] memory m = new bool[](1);
        (n[0], t[0], s[0]) = (NET, TOKEN, address(0xBEEF));
        vm.prank(bridge.bridgeManager());
        bridge.setMultipleSovereignTokenAddress(n, t, s, m);
        (bool ok, bytes memory ret) = _verifyCall(address(this), "Tether USD", "USDT", 6);
        _assert(!ok && _selectorOf(ret) == SplAdapterFactory.AlreadyMapped.selector, "refused");
        _assert(_pending() == adapter && _verified() == bytes32(0), "nothing changed");
    }

    // ----- verify drops a reservation that differs, and keeps one that can finish -----

    function _verifyThenHonest(uint256 path) internal {
        address bad = _beginAs(address(this), "Fake USD", "USDT", 6, 0);
        vm.recordLogs();
        _verify();
        _assert(_cancelledNames(vm.getRecordedLogs(), bad), "Cancelled names the bad adapter");
        _assert(_pending() == address(0), "the bad reservation is gone");
        _assert(_verified() != bytes32(0), "the origin's values are recorded");
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Fake USD", "USDT", 6, 6, SALT);
        address good;
        if (path == 0) good = _beginAs(BOB, "Tether USD", "USDT", 6, 0);
        else if (path == 1) good = _beginSolanaAs("Tether USD", "USDT", 6);
        else good = _setupAs(BOB, "Tether USD", "USDT", 6, 0);
        _assert(good != bad && good != address(0), "the honest call lands");
        if (path == 2) {
            _assert(factory.adapterOf(_key(TOKEN)) == good && _pending() == address(0), "setup finished it");
        } else {
            _assert(_pending() == good, "the honest reservation");
            vm.prank(CAROL);
            _assert(factory.finish(NET, TOKEN) == good, "the honest finish");
        }
    }

    function test_VerifyThenBeginAfterABadReservation() public {
        _verifyThenHonest(0);
    }

    function test_VerifyThenBeginFromSolanaAfterABadReservation() public {
        _verifyThenHonest(1);
    }

    function test_VerifyThenSetupAfterABadReservation() public {
        _verifyThenHonest(2);
    }

    function _badAfterVerify(string memory name_, string memory symbol_, uint8 decimals_) internal {
        _verify();
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, name_, symbol_, decimals_, (decimals_ < 9 ? decimals_ : 9), SALT);
        vm.prank(_evmOf(WALLET));
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.beginFromSolana(
            NET, TOKEN, name_, symbol_, decimals_, (decimals_ < 9 ? decimals_ : 9), SALT, WALLET, type(uint64).max
        );
        _assert(_pending() == address(0), "nothing reserved");
    }

    function test_AWrongNameIsRefusedOnceVerified() public {
        _badAfterVerify("Fake USD", "USDT", 6);
    }

    function test_AWrongSymbolIsRefusedOnceVerified() public {
        _badAfterVerify("Tether USD", "USDX", 6);
    }

    function test_WrongDecimalsAreRefusedOnceVerified() public {
        _badAfterVerify("Tether USD", "USDT", 18);
    }

    function test_TheOwnerIsHeldToTheVerifiedValuesToo() public {
        _verify();
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Fake USD", "USDT", 6, 6, SALT);
    }

    function test_AnAttackersBadBeginCannotDisplaceAFinishableReservation() public {
        _verify();
        address honest = _beginAs(BOB, "Tether USD", "USDT", 6, 0);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Fake USD", "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SetupPending.selector, honest));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(_pending() == honest, "still the honest reservation");
        vm.prank(CAROL);
        _assert(factory.finish(NET, TOKEN) == honest, "and it finishes");
    }

    /// At any gas, verify on a finishable reservation never clears it, and on a bad one it clears it and records the
    /// origin together or does neither.
    function test_AGasSweepNeverEvictsAFinishableReservation() public {
        address adapter = _beginAs(address(this), "Tether USD", "USDT", 6, 0);
        bytes memory data = abi.encodeCall(factory.verifyOrigin, (NET, TOKEN, "Tether USD", "USDT", uint8(6)));
        for (uint256 g = 3_000; g <= 3_000_000; g += 9_973) {
            (bool ok,) = address(factory).call{gas: g}(data);
            _assert(_pending() == adapter, "a finishable reservation was displaced");
            _assert(ok == (_verified() != bytes32(0)), "recorded only when the call succeeded");
        }
    }

    function test_AGasSweepOnABadReservationClearsAndRecordsTogetherOrNotAtAll() public {
        address bad = _beginAs(address(this), "Fake USD", "USDT", 6, 0);
        bytes memory data = abi.encodeCall(factory.verifyOrigin, (NET, TOKEN, "Tether USD", "USDT", uint8(6)));
        for (uint256 g = 3_000; g <= 3_000_000; g += 9_973) {
            (bool ok,) = address(factory).call{gas: g}(data);
            if (!ok) {
                _assert(_pending() == bad && _verified() == bytes32(0), "a failed call changed state");
            } else {
                _assert(_pending() == address(0) && _verified() != bytes32(0), "cleared and recorded together");
                return;
            }
        }
        _assert(false, "never verified even with plenty of gas");
    }

    // ----- the fee: once per token, across every replacement -----

    function test_TheFeeIsPaidOncePerTokenAcrossReplacements() public {
        factory.setFeeRecipient(RECIPIENT);
        factory.setSetupFeeUsdc(FEE);
        _verify();
        _beginAs(ALICE, "Tether USD", "USDT", 6, FEE);
        _assert(factory.setupFeePaid(_key(TOKEN)) && factory.bookedFees() == FEE, "the first fee");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 0, FEE));
        factory.begin{value: FEE}(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        address good = _beginAs(BOB, "Tether USD", "USDT", 6, 0);
        _assert(factory.bookedFees() == FEE && factory.setupFeePaid(_key(TOKEN)), "one fee for the token");
        vm.prank(CAROL);
        _assert(factory.finish(NET, TOKEN) == good, "finish");
    }

    function test_TheFeeIsPaidOnceAlsoThroughTheSolanaPathAndSetup() public {
        factory.setFeeRecipient(RECIPIENT);
        factory.setFeeRecipientSolana(SOL_RECIPIENT);
        factory.setSetupFeeUsdc(FEE);
        factory.setSetupFeeLamports(200_000);
        _verify();
        _beginSolanaAs("Tether USD", "USDT", 6);
        _assert(CPI.transfers() == 1 && factory.setupFeePaid(_key(TOKEN)), "one transfer");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        address good = _setupAs(BOB, "Tether USD", "USDT", 6, 0);
        _assert(CPI.transfers() == 1 && factory.bookedFees() == 0, "no second charge");
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == good, "mapped");
    }

    function test_AStaleGoodReservationStillKeepsTheTokenPaidAsBefore() public {
        factory.setFeeRecipient(RECIPIENT);
        factory.setSetupFeeUsdc(FEE);
        _verify();
        _beginAs(ALICE, "Tether USD", "USDT", 6, FEE);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(BOB);
        factory.cancel(NET, TOKEN);
        _assert(factory.setupFeePaid(_key(TOKEN)), "the stale cancel does not reopen the fee");
        _beginAs(BOB, "Tether USD", "USDT", 6, 0);
    }

    function test_AStaleReservationIsStillReplacedByTheNextBegin() public {
        _verify();
        address stale = _beginAs(ALICE, "Tether USD", "USDT", 6, 0);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        address next = _beginAs(BOB, "Tether USD", "USDT", 6, 0);
        _assert(next != stale && _pending() == next, "stale replaced as before");
    }
}
