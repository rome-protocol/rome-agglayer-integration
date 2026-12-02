// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockSystemProgram, MockWrapper} from "./mocks/RomeMocks.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

// The open setup of the requester-paid route: `begin`, `metadata` and `finish` open to
// anyone while `openSetup` is on and only after the first claim; anyone may finish; `pendingExpiry`; no worker role and
// no daily cap; the `uri` from the owner's base and the adapter's address; `Begun` names its caller. The setup fee is
// in SplAdapterFactoryFee.t.sol.
contract SplAdapterFactoryOpenTest is AssetModelBase {
    address internal constant CAROL = address(0xCA201);

    function setUp() public override {
        super.setUp();
    }

    function _owner() internal view override returns (address) {
        return address(this);
    }

    function _begin(address caller, address token) internal returns (address adapter) {
        vm.prank(caller);
        adapter = factory.begin(NET, token, "Tether USD", "USDT", 6, 6, SALT);
    }

    // ----- the three steps are open to anyone, after the first claim, while openSetup is on -----

    function test_AStrangerBeginsNamesAndFinishesAfterTheFirstClaim() public {
        factory.setUriBase("https://solgate.example/t/");
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        address adapter = _begin(ALICE, TOKEN);
        _assert(factory.pending(_key(TOKEN)) == adapter, "pending");
        // A mint is named only once it is mapped: the finish comes first, the name after it.
        vm.prank(CAROL);
        _assert(factory.finish(NET, TOKEN) == adapter, "a third stranger finishes");
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == adapter, "mapped");
        _prime(NET, TOKEN);
        vm.prank(BOB);
        _assert(factory.metadata(NET, TOKEN, _pa, _pb) == adapter, "a stranger's metadata step");
        _assert(SplAdapter(adapter).metadataCreated(), "named");
        _assert(factory.adapterOf(_key(TOKEN)) == adapter && factory.isAdapter(adapter), "registered");
    }

    function test_AStrangerBeforeTheFirstClaimIsRefusedAndAfterOnePasses() public {
        factory.setOpenSetup(true);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(
            factory.pending(_key(TOKEN)) == address(0) && factory.adapterOf(_key(TOKEN)) == address(0),
            "something was made"
        );
        _claimed(TOKEN);
        _assert(_begin(ALICE, TOKEN) != address(0), "after a claim");
    }

    // v8: `begin` takes only the values the owner or the attester verified; the full set of cases is in
    // SplAdapterFactoryUnfinishable.t.sol.
    function test_ValuesThatDifferFromTheVerifiedOnesAreRefusedAtBegin() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        string[3] memory names = ["Tether USD", "Fake USD", "Tether USD"];
        string[3] memory symbols = ["USDT", "USDT", "USDX"];
        uint8[3] memory decimals_ = [18, 6, 6];
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(ALICE);
            vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
            factory.begin(NET, TOKEN, names[i], symbols[i], decimals_[i], (decimals_[i] < 9 ? decimals_[i] : 9), SALT);
        }
    }

    function test_WhileOpenSetupIsOffOnlyTheOwnerBeginsNamesAndFinishes() public {
        factory.setUriBase("https://solgate.example/t/");
        _claimed(TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.SetupClosed.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _prime(NET, TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(NET, TOKEN, _pa, _pb);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.SetupClosed.selector);
        factory.finish(NET, TOKEN);
        // The owner needs no first claim and no switch.
        factory.finish(NET, TOKEN);
        // The metadata step is open to anyone once the adapter is canonical, switch or not.
        _prime(NET, TOKEN);
        vm.prank(ALICE);
        factory.metadata(NET, TOKEN, _pa, _pb);
        address adapter = factory.begin(NET, TOKEN2, "Tether USD", "USDT", 6, 6, SALT);
        _assert(factory.pending(_key(TOKEN2)) == adapter, "the owner's begin before any claim");
    }

    function test_OpenFinishRefusesAnyWrapperE1AlreadyHoldsAndAdoptsNone() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        address adapter = _begin(ALICE, TOKEN);
        bytes32 mint_ = SplAdapter(adapter).mintId();
        // Another kind: refused.
        rome.forceToken(mint_, address(new MockWrapper(mint_, "x", "X", 6)), 2);
        vm.prank(BOB);
        vm.expectRevert(
            abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, rome.token_by_mint(mint_))
        );
        factory.finish(NET, TOKEN);
        // Cached, other decimals: refused.
        address wrong = address(new MockWrapper(mint_, "x", "X", 3));
        rome.forceToken(mint_, wrong, 1);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, wrong));
        factory.finish(NET, TOKEN);
        // Cached, the adapter's decimals: still refused. Nothing is adopted.
        address good = address(new MockWrapper(mint_, "Squat", "SQT", 6));
        rome.forceToken(mint_, good, 1);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, good));
        factory.finish(NET, TOKEN);
        _assert(SplAdapter(adapter).wrapper() == address(0), "adopted");
    }

    function test_APreparedAdapterIsFinishedByTheOwnersFinishOnlyAndTheOpenFinishFindsNothing() public {
        factory.setOpenSetup(true);
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        // `prepare` leaves no pending record: the open `finish` has nothing to finish, and nobody can name an unmapped adapter.
        _prime(NET, TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(NET, TOKEN, _pa, _pb);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NothingPending.selector);
        factory.finish(NET, TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.finish(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        factory.finish(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        _assert(factory.adapterOf(_key(TOKEN)) == adapter, "the owner finished it");
    }

    function test_TheOwnerPathsReplaceAMappedTokenWithNoClaimAndNoMetadataCheck() public {
        // The owner's finish replaces a mapped token with no claim and no metadata check, and takes its own SPL decimals; the ETH
        // halves are the owner's alone; `prepare` is open to anyone.
        address first = _setup(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        address second = _setup(NET, TOKEN, "Other", "OTH", 18, 9, keccak256("2"), false);
        _assert(first != second && factory.adapterOf(_key(TOKEN)) == second, "the owner's finish replaces");
        address pend = factory.prepare("Dai", "DAI", 18, 6, keccak256("3"));
        _assert(SplAdapter(pend).splDecimals() == 6, "prepare's decimals");
        factory.finish(NET, TOKEN2, pend, "Dai", "DAI", 18, 6, false);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.finish(NET, TOKEN, pend, "Dai", "DAI", 18, 6, false);
        vm.prank(ALICE);
        address anyones = factory.prepare("Tether USD", "USDT", 6, 6, keccak256("4"));
        _assert(factory.prepared(anyones), "prepare is open to anyone");
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.finishEth(anyones);
    }

    // ----- no worker role and no daily cap -----

    function test_TheWorkerRoleAndTheDailyCapAreGone() public {
        bytes[5] memory calls = [
            abi.encodeWithSignature("setWorker(address,bool)", ALICE, true),
            abi.encodeWithSignature("isWorker(address)", ALICE),
            abi.encodeWithSignature("setDailyCap(uint256)", 1),
            abi.encodeWithSignature("dailyCap()"),
            abi.encodeWithSignature("capRemaining()")
        ];
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok,) = address(factory).call(calls[i]);
            _assert(!ok, "a worker or cap function still answers");
        }
    }

    function test_ManyOpenSetupsInOneDayAreNotCapped() public {
        factory.setOpenSetup(true);
        for (uint256 i = 0; i < 25; i++) {
            address token = address(uint160(0x9000 + i));
            _claimed(token);
            _begin(ALICE, token);
        }
        _assert(factory.adapterOf(_key(address(0x9000))) == address(0), "begin alone registers nothing");
    }

    // ----- pendingExpiry -----

    function test_AStaleSetupIsCancelledByAnyoneOnlyAfterTheExpiry() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        _assert(factory.pendingExpiry() == 1 days, "the start value");
        uint256 start = vm.getBlockTimestamp();
        address adapter = _begin(ALICE, TOKEN);
        _assert(factory.pendingSince(_key(TOKEN)) == start, "start time");
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.NotExpired.selector, start + 1 days));
        factory.cancel(NET, TOKEN);
        vm.warp(start + 1 days - 1);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.NotExpired.selector, start + 1 days));
        factory.cancel(NET, TOKEN);
        vm.warp(start + 1 days);
        vm.recordLogs();
        vm.prank(BOB);
        factory.cancel(NET, TOKEN);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(
            logs.length == 1 && logs[0].topics[0] == keccak256("Cancelled(uint32,address,address)")
                && abi.decode(logs[0].data, (address)) == adapter,
            "Cancelled"
        );
        _assert(factory.pending(_key(TOKEN)) == address(0) && factory.pendingSince(_key(TOKEN)) == 0, "cleared");
        // The token can be begun again, by anyone.
        _assert(_begin(CAROL, TOKEN) != adapter, "a new adapter");
    }

    function test_TheOwnerCancelsAtAnyTimeAndCancelWorksWhileOpenSetupIsOff() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        _begin(ALICE, TOKEN);
        factory.cancel(NET, TOKEN);
        _begin(ALICE, TOKEN);
        factory.setOpenSetup(false);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        // A stale record is not stuck because the switch went off.
        vm.prank(BOB);
        factory.cancel(NET, TOKEN);
        _assert(factory.pending(_key(TOKEN)) == address(0), "cleared");
    }

    function test_TheOwnerSetsTheExpiryToAnyValue() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setPendingExpiry(2 days);
        // No business cap: 30 days and 365 days are fine, and so is any larger value (see the test below for the extremes).
        factory.setPendingExpiry(365 days);
        factory.setPendingExpiry(30 days);
        vm.recordLogs();
        factory.setPendingExpiry(7 days);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 1 && logs[0].topics[0] == keccak256("PendingExpirySet(uint256)"), "event");
        _assert(factory.pendingExpiry() == 7 days, "set");
        uint256 start = vm.getBlockTimestamp();
        _begin(ALICE, TOKEN);
        vm.warp(start + 2 days);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.NotExpired.selector, start + 7 days));
        factory.cancel(NET, TOKEN);
        factory.setPendingExpiry(1 hours);
        vm.prank(BOB);
        factory.cancel(NET, TOKEN);
    }

    /// @dev No value of the expiry is refused or overflows: uint64.max + 1 and the uint256 maximum are accepted, a stranger's cancel
    /// then reverts with NotExpired (the sum saturates), and the elapsed time is compared without a sum.
    function test_TheExpiryHasNoCapAndNoValueOverflows() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        _begin(ALICE, TOKEN);
        uint256 since = vm.getBlockTimestamp();
        uint256[3] memory big = [uint256(type(uint64).max) + 1, type(uint256).max - 1, type(uint256).max];
        for (uint256 i = 0; i < big.length; i++) {
            factory.setPendingExpiry(big[i]);
            _assert(factory.pendingExpiry() == big[i], "set");
            vm.warp(since + 400 days);
            uint256 want;
            unchecked {
                want = since + big[i];
            }
            if (want < since) want = type(uint256).max; // saturated when the sum would wrap
            vm.prank(BOB);
            vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.NotExpired.selector, want));
            factory.cancel(NET, TOKEN);
        }
    }

    /// @dev At the exact boundary: elapsed == expiry is stale, one second less is not.
    function test_TheStaleBoundaryIsTheElapsedTime() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        factory.setPendingExpiry(3 days);
        uint256 start = vm.getBlockTimestamp();
        _begin(ALICE, TOKEN);
        vm.warp(start + 3 days - 1);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.NotExpired.selector, start + 3 days));
        factory.cancel(NET, TOKEN);
        vm.warp(start + 3 days);
        vm.prank(BOB);
        factory.cancel(NET, TOKEN);
        _assert(factory.pending(_key(TOKEN)) == address(0), "cleared at the boundary");
    }

    // ----- Begun names its caller -----

    /// @dev The one `Begun` log among `logs`, which must hold exactly one.
    function _begun(Vm.Log[] memory logs) internal pure returns (Vm.Log memory found) {
        bytes32 topic = keccak256("Begun(uint32,address,address,address)");
        uint256 n;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == topic) {
                found = logs[i];
                n++;
            }
        }
        _assert(n == 1, "not exactly one Begun");
    }

    function test_BegunNamesTheCallerOnEveryBeginPath() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        vm.recordLogs();
        address adapter = _begin(ALICE, TOKEN);
        Vm.Log memory begun = _begun(vm.getRecordedLogs());
        _assert(begun.emitter == address(factory), "emitter");
        _assert(begun.topics[1] == bytes32(uint256(NET)) && begun.topics[2] == bytes32(uint256(uint160(TOKEN))), "key");
        (address a, address caller) = abi.decode(begun.data, (address, address));
        _assert(a == adapter && caller == ALICE, "the adapter and its caller");

        // A begin followed by a finish names its caller too.
        _claimed(address(0x7E59));
        vm.recordLogs();
        vm.prank(BOB);
        _openSetup(factory, NET, address(0x7E59), "Tether USD", "USDT", 6, 6, keccak256("s"));
        (, caller) = abi.decode(_begun(vm.getRecordedLogs()).data, (address, address));
        _assert(caller == BOB, "setup names its caller");
    }

    // ----- the uri -----

    function _hex(address a) internal pure returns (string memory) {
        bytes memory digits = "0123456789abcdef";
        bytes memory out = new bytes(42);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i = 0; i < 20; i++) {
            out[2 + 2 * i] = digits[uint8(bytes20(a)[i]) >> 4];
            out[3 + 2 * i] = digits[uint8(bytes20(a)[i]) & 0x0f];
        }
        return string(out);
    }

    function _uriOf(address adapter) internal view returns (string memory) {
        bytes32 mint_ = SplAdapter(adapter).mintId();
        bytes32 metadata = keccak256(
            abi.encode(
                "find_program_address",
                bytes32(0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946),
                _seeds(mint_)
            )
        );
        return CPI.meta(metadata).uri;
    }

    function _seeds(bytes32 mint_) internal pure returns (MockSystemProgram.Seed[] memory seeds) {
        seeds = new MockSystemProgram.Seed[](3);
        seeds[0] = MockSystemProgram.Seed(bytes("metadata"));
        seeds[1] = MockSystemProgram.Seed(
            abi.encodePacked(bytes32(0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946))
        );
        seeds[2] = MockSystemProgram.Seed(abi.encodePacked(mint_));
    }

    function test_TheUriIsTheOwnersBaseAndTheAdaptersAddress() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        factory.setUriBase("https://solgate.example/v1/token/");
        address adapter = _begin(ALICE, TOKEN);
        factory.finish(NET, TOKEN);
        _prime(NET, TOKEN);
        vm.prank(BOB);
        factory.metadata(NET, TOKEN, _pa, _pb);
        string memory want = string.concat("https://solgate.example/v1/token/", _hex(adapter));
        _assert(keccak256(bytes(_uriOf(adapter))) == keccak256(bytes(want)), "the uri");
        // The string is in the instruction data the adapter sent (the mock decodes it by the borsh layout).
        bytes memory data = CPI.lastData();
        _assert(_contains(data, bytes(want)), "the uri is in the instruction data");
    }

    function _contains(bytes memory hay, bytes memory needle) internal pure returns (bool) {
        if (needle.length > hay.length) return false;
        for (uint256 i = 0; i + needle.length <= hay.length; i++) {
            bool ok = true;
            for (uint256 j = 0; j < needle.length; j++) {
                if (hay[i + j] != needle[j]) {
                    ok = false;
                    break;
                }
            }
            if (ok) return true;
        }
        return false;
    }

    function test_WithNoBaseTheUriIsEmptyAsBefore() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        address adapter = _begin(ALICE, TOKEN);
        factory.finish(NET, TOKEN);
        _prime(NET, TOKEN);
        factory.metadata(NET, TOKEN, _pa, _pb);
        _assert(bytes(_uriOf(adapter)).length == 0, "an empty uri");
        _assert(bytes(factory.uriBase()).length == 0, "the base ships empty");
    }

    function test_AStrangerCannotNameWhileTheBaseIsEmptyButTheOwnerCan() public {
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        address adapter = _begin(ALICE, TOKEN);
        factory.finish(NET, TOKEN);
        address eth = _setupEth(keccak256("eth salt"));
        _prime(NET, TOKEN);
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.UriBaseEmpty.selector);
        factory.metadata(NET, TOKEN, _pa, _pb);
        _primeEth();
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.UriBaseEmpty.selector);
        factory.metadataEth(_pa, _pb);
        _assert(!SplAdapter(adapter).metadataCreated() && !SplAdapter(eth).metadataCreated(), "nothing was named");
        _assert(factory.metadataEth(_pa, _pb) == eth, "the owner names with no base");
        factory.setUriBase("https://solgate.example/t/");
        _prime(NET, TOKEN);
        vm.prank(BOB);
        _assert(factory.metadata(NET, TOKEN, _pa, _pb) == adapter, "a stranger names once a base is set");
    }

    function test_TheUriIsAlsoBuiltForEthAndForAMappedTokenNamedLater() public {
        factory.setUriBase("https://solgate.example/t/");
        address eth = _setupEth(SALT);
        _primeEth();
        factory.metadataEth(_pa, _pb);
        _assert(
            keccak256(bytes(_uriOf(eth))) == keccak256(bytes(string.concat("https://solgate.example/t/", _hex(eth)))),
            "eth"
        );
        address a = _openSetup(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, keccak256("later"));
        _prime(NET, TOKEN);
        factory.metadata(NET, TOKEN, _pa, _pb);
        _assert(
            keccak256(bytes(_uriOf(a))) == keccak256(bytes(string.concat("https://solgate.example/t/", _hex(a)))),
            "later"
        );
    }

    function test_TheUriStaysWithin200BytesAndTheBaseIsCheckedWhenSet() public {
        // 158 bytes of base and the 42 of the address make exactly 200.
        bytes memory base = new bytes(158);
        for (uint256 i = 0; i < base.length; i++) {
            base[i] = "a";
        }
        factory.setUriBase(string(base));
        bytes memory tooLong = new bytes(159);
        for (uint256 i = 0; i < tooLong.length; i++) {
            tooLong[i] = "a";
        }
        vm.expectRevert(SplAdapterFactory.UriTooLong.selector);
        factory.setUriBase(string(tooLong));
        _assert(bytes(factory.uriBase()).length == 158, "the old base stays");
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        address adapter = _begin(ALICE, TOKEN);
        factory.finish(NET, TOKEN);
        _prime(NET, TOKEN);
        factory.metadata(NET, TOKEN, _pa, _pb);
        _assert(bytes(_uriOf(adapter)).length == 200, "a 200-byte uri is made");
        _assert(factory.MAX_URI_BYTES() == 200, "the limit");
    }

    function test_OnlyTheOwnerSetsTheBaseAndItEmitsAnEvent() public {
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setUriBase("https://evil.example/");
        vm.recordLogs();
        factory.setUriBase("https://solgate.example/v1/token/");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 1 && logs[0].topics[0] == keccak256("UriBaseSet(string)"), "event");
        // Nobody else chooses a token's uri: it is the base and the adapter's own address.
        factory.setUriBase("");
        _assert(bytes(factory.uriBase()).length == 0, "cleared");
    }

    // ----- size -----

    function test_TheFactoryStaysWithinItsDeploySizeCeiling() public view {
        // the Rome test chain took the 38,369-byte factory of the metadata build (221,857,011 gas), over EIP-170's
        // 24,576, so the chain's own limit is above that, by how much is not known. The build is about 45,000 bytes. This trip-wire
        // keeps the next build near it; raise it only with a measured deploy.
        _assert(address(factory).code.length <= 46_000, "the factory grew past its ceiling");
        // The creation code is the deploy size: EIP-3860's limit is 49,152 (Shanghai, Rome's EVM target); whether Rome
        // enforces it is not known, and the Rome test chain has taken a 39,215-byte creation code.
        _assert(
            type(SplAdapterFactory).creationCode.length <= 49_152, "the creation code passed EIP-3860's 49,152 bytes"
        );
    }
}
