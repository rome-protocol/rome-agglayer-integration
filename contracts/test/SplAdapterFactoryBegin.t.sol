// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

/// @dev A bridge that answers only what `begin` may read: its network id and one token's mapping. Any other call
/// reverts, so a `begin` that reads anything else (`computeTokenProxyAddress`, say) reverts in the test.
contract OnlyMappingBridge {
    uint32 public networkID = 1;
    mapping(bytes32 => address) public tokenInfoToWrappedToken;

    function map(bytes32 key, address token) external {
        tokenInfoToWrappedToken[key] = token;
    }

    fallback() external {
        revert("a read begin must not make");
    }
}

/// @dev A "default ERC-20" that refuses every read: `begin` must not read it.
contract UnreadableErc20 {
    fallback() external {
        revert("a read begin must not make");
    }
}

/// @dev The metadata uri's address routine and the loop it replaced, side by side.
contract HexHarness {
    function fresh(address a) external pure returns (string memory) {
        return MplMetadata.hexAddress(a);
    }

    /// @dev The routine `SplAdapterFactory._hex` was before the change, copied unchanged.
    function loopRoutine(address a) external pure returns (string memory) {
        bytes memory digits = "0123456789abcdef";
        bytes memory out = new bytes(40);
        uint160 v = uint160(a);
        for (uint256 i = 40; i != 0; i--) {
            out[i - 1] = digits[v & 0xf];
            v >>= 4;
        }
        return string(out);
    }
}

// `begin` fits one atomic transaction because the full check moved to `finish`; the
// metadata `uri` is built by a cheaper routine. What is proved here: begin reads only the bridge's mapping and keeps
// the first-claim check, a begin that cannot pass the check is stopped at `finish` and cancelled after `pendingExpiry`
// with its fee kept, a stale setup never blocks the token past the expiry, and the new address routine equals the old
// one for many addresses.
contract SplAdapterFactoryBeginTest is AssetModelBase {
    address internal constant CAROL = address(0xCA201);
    address internal constant RECIPIENT = address(0xFEE0);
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

    // ----- begin reads only the first-claim mapping -----

    function test_BeginReadsNothingOfTheBridgeAndOfTheDefaultErc20() public {
        OnlyMappingBridge thin = new OnlyMappingBridge();
        // A book and a factory of their own on the thin bridge (the book is read, and the thin bridge answers `networkID` only).
        address[] memory writers = new address[](1);
        writers[0] = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        AssetBook thinBook = new AssetBook(_config(address(thin), address(this), address(0)), writers, _grandfathered());
        SplAdapterFactory f = new SplAdapterFactory(
            address(thin),
            address(rome),
            address(legacy),
            address(this),
            address(thinBook),
            MINT_RENT,
            METADATA_RENT,
            ""
        );
        f.setOpenSetup(true);
        // Not verified: refused, nothing made.
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        f.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(f.pending(f.tokenKey(NET, TOKEN)) == address(0), "something was made");
        // Verified: `begin` reads the book and its own storage only, and the thin bridge's other functions
        // (`computeTokenProxyAddress` among them) revert if called.
        f.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 6);
        vm.prank(ALICE);
        address adapter = f.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(f.pending(f.tokenKey(NET, TOKEN)) == adapter, "begun");
        // The same through the Solana path; the owner needs no verification.
        f.verifyOrigin(NET, address(0x7E58), "Tether USD", "USDT", 6);
        vm.prank(_evmOf(WALLET));
        f.beginFromSolana(NET, address(0x7E58), "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
        f.begin(NET, address(0x7E59), "Tether USD", "USDT", 6, 6, SALT);
    }

    function test_ABeginOnAKeyWhoseCanonicalFormAnotherFactoryMadeIsRefusedBeforeAnyFeeIsBooked() public {
        _claimed(TOKEN);
        factory.setFeeRecipient(RECIPIENT);
        factory.setSetupFeeUsdc(5e18);
        factory.setFeeRecipientSolana(SOL_RECIPIENT);
        factory.setSetupFeeLamports(200_000);
        // Another writer factory made the book's canonical form (slot 8 of `canonical`): a read of the book, no bridge read.
        vm.store(
            address(book), keccak256(abi.encode(_key(TOKEN), uint256(8))), bytes32(uint256(uint160(address(0xBEEF))))
        );
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, address(0xBEEF)));
        factory.begin{value: 5e18}(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(_evmOf(WALLET));
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, address(0xBEEF)));
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, address(0xBEEF)));
        factory.begin{value: 5e18}(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(factory.bookedFees() == 0 && !factory.setupFeePaid(_key(TOKEN)), "a fee was booked");
        _assert(CPI.transfers() == 0 && factory.pending(_key(TOKEN)) == address(0), "something was made or paid");
    }

    function test_TheOwnersFinishEmitsCancelledWhenItClearsALiveOpenPathSetupAndNothingElse() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        address open = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        address mine = factory.prepare("Tether USD", "USDT", 6, 6, keccak256("the owner's salt"));
        vm.recordLogs();
        factory.finish(NET, TOKEN, mine, "Tether USD", "USDT", 6, 6, false);
        _assert(_cancelledFor(vm.getRecordedLogs(), open), "Cancelled for the open-path adapter");
        _assert(factory.pending(_key(TOKEN)) == address(0), "cleared");
        _assert(factory.adapterOf(_key(TOKEN)) == mine, "the owner's adapter is mapped");
        // With nothing pending, the owner's finish emits no Cancelled.
        _claimed(TOKEN2);
        address second = factory.prepare("Tether USD", "USDT", 6, 6, keccak256("a second salt"));
        vm.recordLogs();
        factory.finish(NET, TOKEN2, second, "Tether USD", "USDT", 6, 6, false);
        _assert(!_cancelledFor(vm.getRecordedLogs(), address(0)) && factory.adapterOf(_key(TOKEN2)) == second, "none");
    }

    /// @dev True when a `Cancelled` log names `adapter`, or (for the zero address) any `Cancelled` log at all.
    function _cancelledFor(Vm.Log[] memory logs, address adapter) internal pure returns (bool found) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == keccak256("Cancelled(uint32,address,address)")) {
                if (adapter == address(0) || abi.decode(logs[i].data, (address)) == adapter) found = true;
            }
        }
    }

    function test_BeginAcceptsOnlyAfterTheOriginIsVerifiedForEveryKindOfCaller() public {
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(_evmOf(WALLET));
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
        _assert(
            factory.adapterOf(_key(TOKEN)) == address(0) && factory.pending(_key(TOKEN)) == address(0),
            "something was made"
        );
        _claimed(TOKEN);
        vm.prank(ALICE);
        _assert(
            factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT) != address(0), "after the origin is verified"
        );
    }

    /// @dev Room for `begin` : a transaction with a raw CPI may allocate 10,240 bytes at most, and the adapter is 8,281 bytes, so
    /// `begin` writes only what it needs. The `prepared` flag belongs to `prepare` (the owner's path); `begin`'s adapter is tracked by `pending`.
    function test_BeginWritesNoPreparedFlagItsAdapterIsTrackedByPendingOnly() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        address adapter = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(factory.pending(_key(TOKEN)) == adapter, "pending tracks it");
        _assert(!factory.prepared(adapter), "begin sets no prepared flag: that is prepare's");
    }

    function test_AnAlreadySetUpTokenIsStillRefusedAtBeginFromThisFactorysOwnRecord() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        address first = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(BOB);
        factory.finish(NET, TOKEN);
        vm.prank(CAROL);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, first));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, keccak256("another salt"));
    }

    // ----- the check is at begin; finish keeps the bridge's mapping check -----

    function test_BeginRefusesValuesThatDifferFromTheVerifiedOnesWithoutReadingTheDefaultErc20() public {
        _claimed(TOKEN);
        string[3] memory names = ["Fake USD", "Tether USD", "Tether USD"];
        string[3] memory symbols = ["USDT", "FAKE", "USDT"];
        uint8[3] memory decimals_ = [6, 6, 8];
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(ALICE);
            vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
            factory.begin(NET, TOKEN, names[i], symbols[i], decimals_[i], (decimals_[i] < 9 ? decimals_[i] : 9), SALT);
            _assert(factory.pending(_key(TOKEN)) == address(0), "a bad begin reserved the token");
        }
        // A default ERC-20 that cannot be read changes nothing: begin and finish never read it.
        bridge.installDefault(NET, TOKEN, address(new UnreadableErc20()));
        address good = _beginAs(ALICE, 0);
        vm.prank(BOB);
        _assert(factory.finish(NET, TOKEN) == good, "a good token finishes");
    }

    function test_FinishRefusesATokenTheBridgeMappedElsewhereBetweenTheHalves() public {
        _claimed(TOKEN);
        _beginAs(ALICE, 0);
        uint32[] memory n = new uint32[](1);
        address[] memory t = new address[](1);
        address[] memory s = new address[](1);
        bool[] memory m = new bool[](1);
        (n[0], t[0], s[0]) = (NET, TOKEN, address(0xBEEF));
        vm.prank(address(book));
        bridge.setMultipleSovereignTokenAddress(n, t, s, m);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, address(0xBEEF)));
        factory.finish(NET, TOKEN);
        // And a good one still finishes after that.
        factory.cancel(NET, TOKEN);
        bridge.installDefault(NET, TOKEN, address(new DefaultErc20Mock("Tether USD", "USDT", 6)));
        address good = _beginAs(ALICE, 0);
        vm.prank(BOB);
        _assert(factory.finish(NET, TOKEN) == good, "a good token finishes");
    }

    function _beginAs(address caller, uint256 value) internal returns (address) {
        vm.prank(caller);
        return factory.begin{value: value}(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
    }

    // ----- the fee on begin, and what cancel does with it -----

    function test_AnUnfinishedBeginPaysTheFeeAndAnyoneCancelsAfterTheExpiryWithTheFeeKept() public {
        _claimed(TOKEN);
        factory.setFeeRecipient(RECIPIENT);
        factory.setSetupFeeUsdc(5e18);
        vm.prank(ALICE);
        factory.begin{value: 5e18}(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(factory.bookedFees() == 5e18 && factory.setupFeePaid(_key(TOKEN)), "the fee was taken at begin");
        uint256 start = factory.pendingSince(_key(TOKEN));
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.NotExpired.selector, start + 1 days));
        factory.cancel(NET, TOKEN);
        vm.warp(start + 1 days);
        vm.prank(BOB);
        factory.cancel(NET, TOKEN);
        // The fee is not refunded to anyone, and not lost: it is booked and sweepable to the recipient.
        _assert(factory.bookedFees() == 5e18 && address(factory).balance == 5e18, "cancel moved the fee");
        _assert(BOB.balance == 1_000e18 && ALICE.balance == 995e18, "cancel paid someone");
        factory.sweepFees();
        _assert(RECIPIENT.balance == 5e18, "the recipient got the fee");
        // The token has paid: the next begin, by anyone, pays nothing, and a value is refused.
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 0, 5e18));
        _beginAs(BOB, 5e18);
        address good = _beginAs(BOB, 0);
        vm.prank(CAROL);
        _assert(factory.finish(NET, TOKEN) == good, "a good setup follows");
    }

    function test_AnUnfinishedBeginFromASolanaWalletPaysItsFeeToo() public {
        _claimed(TOKEN);
        factory.setFeeRecipientSolana(SOL_RECIPIENT);
        factory.setSetupFeeLamports(200_000);
        vm.prank(_evmOf(WALLET));
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
        _assert(CPI.transfers() == 1 && factory.setupFeePaid(_key(TOKEN)), "the SOL fee was taken at begin");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(BOB);
        factory.cancel(NET, TOKEN);
        // Cancel sends nothing back, and the second begin pays nothing.
        _assert(CPI.transfers() == 1, "cancel moved SOL");
        vm.prank(_evmOf(WALLET));
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
        _assert(CPI.transfers() == 1, "paid twice");
    }

    // ----- a stale setup never blocks a good one past pendingExpiry -----

    function test_AStaleSetupIsReplacedByTheNextBeginWithoutACancel() public {
        _claimed(TOKEN);
        uint256 start = vm.getBlockTimestamp();
        vm.prank(ALICE);
        address stuck = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        // One second before the expiry the record blocks.
        vm.warp(start + 1 days - 1);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SetupPending.selector, stuck));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        // At the expiry the next begin takes over in the same transaction, and says so.
        vm.warp(start + 1 days);
        vm.recordLogs();
        vm.prank(BOB);
        address good = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, keccak256("another salt"));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool cancelled;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == keccak256("Cancelled(uint32,address,address)")) {
                cancelled = abi.decode(logs[i].data, (address)) == stuck;
            }
        }
        _assert(cancelled, "Cancelled for the stale adapter");
        _assert(good != stuck && factory.pending(_key(TOKEN)) == good, "the new setup is pending");
        _assert(factory.pendingSince(_key(TOKEN)) == start + 1 days, "the clock restarted");
        vm.prank(CAROL);
        _assert(factory.finish(NET, TOKEN) == good, "and finishes");
    }

    function test_TheLongestAStaleSetupBlocksIsTheOwnersExpiryAndAtMostItsCap() public {
        _claimed(TOKEN);
        factory.setPendingExpiry(7 days);
        uint256 start = vm.getBlockTimestamp();
        vm.prank(ALICE);
        address stuck = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.warp(start + 7 days - 1);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SetupPending.selector, stuck));
        _beginAs(BOB, 0);
        vm.warp(start + 7 days);
        _assert(_beginAs(BOB, 0) != stuck, "replaced at the cap");
    }

    function test_AStrangersPrepareLeavesNoPendingRecordAndBlocksNoBegin() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        address prepared_ = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        _assert(factory.pending(_key(TOKEN)) == address(0), "prepare leaves no pending record");
        _assert(factory.prepared(prepared_) && !factory.finished(prepared_), "prepared only");
        vm.prank(ALICE);
        address adapter = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(factory.pending(_key(TOKEN)) == adapter && adapter != prepared_, "begin is not blocked");
    }

    // ----- the uri's address routine -----

    function test_TheNewHexRoutineEqualsTheOldOneForManyAddresses() public {
        HexHarness h = new HexHarness();
        // Edge cases: all zero, all ones, every nibble value in every position, each end.
        address[3] memory edges = [
            address(0),
            address(type(uint160).max),
            address(uint160((uint256(0x0123456789abcdef0123) << 80) | 0x456789abcdef01234567))
        ];
        for (uint256 i = 0; i < edges.length; i++) {
            _same(h, edges[i]);
        }
        for (uint256 nib = 0; nib < 16; nib++) {
            for (uint256 pos = 0; pos < 40; pos++) {
                _same(h, address(uint160(nib << (4 * pos))));
            }
        }
        // Boundaries of the digit/letter split and of the two halves the routine cuts the address into.
        for (uint256 pos = 0; pos < 40; pos++) {
            _same(h, address(uint160(9 << (4 * pos))));
            _same(h, address(uint160(10 << (4 * pos))));
            _same(h, address(uint160(0xff << (4 * pos < 152 ? 4 * pos : 152))));
        }
        _same(h, address(uint160(type(uint128).max)));
        _same(h, address(uint160(uint256(type(uint128).max) + 1)));
        // And 3,000 addresses a hash makes.
        for (uint256 i = 0; i < 3000; i++) {
            _same(h, address(uint160(uint256(keccak256(abi.encode("begin", i))))));
        }
    }

    function _same(HexHarness h, address a) internal view {
        string memory fresh = h.fresh(a);
        require(bytes(fresh).length == 40, "length");
        require(keccak256(bytes(fresh)) == keccak256(bytes(h.loopRoutine(a))), "the two routines differ");
    }

    function test_TheHexRoutineLeavesTheFreeMemoryPointerAligned() public pure {
        address a = address(uint160((uint256(0xdeadbeef) << 128) | 1));
        uint256 before_;
        uint256 after_;
        assembly ("memory-safe") {
            before_ := mload(0x40)
        }
        string memory s = MplMetadata.hexAddress(a);
        assembly ("memory-safe") {
            after_ := mload(0x40)
        }
        require(after_ >= before_ + 0x48 && after_ % 32 == 0, "the pointer");
        require(keccak256(bytes(s)) == keccak256(bytes("deadbeef00000000000000000000000000000001")), "digits");
    }
}
