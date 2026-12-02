// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {HELPER_PROGRAM} from "../src/interfaces/IRomeSpl.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockHelper, MockWrapper} from "./mocks/RomeMocks.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

// `prepare` makes the adapter and its mint in one atomic
// transaction and maps, binds and registers nothing; the owner's timelocked `finish` / `finishEth` takes a prepared adapter, checks its
// values, has the adapter register its own mint in the wrapper factory and then maps. The owner is the real TimelockController, so every owner step
// is scheduled and executed after the delay (1 hour here, 3 days in `SplAdapterFactoryPrepareThreeDaysTest`).
contract SplAdapterFactoryPrepareTest is AssetModelBase {
    MockHelper internal constant HELPER = MockHelper(HELPER_PROGRAM);

    function _prepare(address who) internal returns (address adapter) {
        vm.prank(who);
        adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
    }

    function _finishOf(address adapter) internal view returns (bytes memory) {
        return _finishData(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
    }

    // ----- what prepare does and does not do -----

    function test_PrepareMakesTheAdapterAndItsMintAndMapsBindsAndRegistersNothing() public {
        vm.recordLogs();
        address adapter = _prepare(ALICE);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        SplAdapter a = SplAdapter(adapter);
        _assert(a.mintId() != bytes32(0) && HELPER.exists(a.mintId()), "the mint exists");
        (,, bytes32 authority,,,,) = HELPER.mints(a.mintId());
        _assert(authority == HELPER.pda(adapter), "the mint's authority is the adapter's PDA");
        _assert(a.wrapper() == address(0), "no wrapper is bound");
        _assert(rome.token_by_mint(a.mintId()) == address(0) && rome.byAuthority() == 0, "nothing is registered in E1");
        _assert(factory.prepared(adapter) && !factory.finished(adapter), "prepared, not finished");
        _assert(!factory.isAdapter(adapter) && factory.adapterKey(adapter) == bytes32(0), "not a known adapter yet");
        _assert(
            factory.adapterOf(_key(TOKEN)) == address(0) && factory.pending(_key(TOKEN)) == address(0), "nothing maps"
        );
        _assert(
            bridge.tokenInfoToWrappedToken(_key(TOKEN)) == address(0) && book.canonical(_key(TOKEN)) == address(0),
            "nothing is mapped"
        );
        _assert(
            keccak256(bytes(a.name())) == keccak256("Tether USD") && keccak256(bytes(a.symbol())) == keccak256("USDT"),
            "values"
        );
        bool seen;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(factory) && logs[i].topics[0] == keccak256("Prepared(address,address)")) {
                seen = logs[i].topics[1] == bytes32(uint256(uint160(adapter)))
                    && logs[i].topics[2] == bytes32(uint256(uint160(ALICE)));
            }
        }
        _assert(seen, "Prepared(adapter, caller)");
    }

    function test_AStrangersPrepareIsHarmlessAndOnlyTheOwnerCanFinishIt() public {
        address adapter = _prepare(ALICE);
        // The stranger cannot finish it, by any path.
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.finish(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.finishEth(adapter);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.SetupClosed.selector);
        factory.finish(NET, TOKEN);
        // It blocks nothing: the same key can still be set up, by the owner, at another adapter.
        address mine = factory.prepare("Tether USD", "USDT", 6, 6, keccak256("mine"));
        _exec(address(factory), _finishOf(mine));
        _assert(
            factory.adapterOf(_key(TOKEN)) == mine && bridge.tokenInfoToWrappedToken(_key(TOKEN)) == mine,
            "the owner's own adapter"
        );
        _assert(!factory.finished(adapter), "the stranger's stays unfinished: it maps nothing");
    }

    // ----- the griefing hole, closed -----

    function test_PrepareAtAPrefundedSaltRevertsAndARetryWithANewSaltLandsInOneTransaction() public {
        address next = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        HELPER.fund(HELPER.pda_with_salt(next, SALT), 890_880);
        uint64 nonce = vm.getNonce(address(factory));
        vm.expectRevert(bytes("create_and_init_mint(): account already in use"));
        factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        _assert(vm.getNonce(address(factory)) == nonce, "the reverted prepare moved nothing");
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, keccak256("fresh salt"));
        _assert(adapter == next, "the retry lands at the same adapter address when nothing else landed");
        _assert(HELPER.exists(SplAdapter(adapter).mintId()), "its mint exists");
    }

    function test_FundingTheNextAdaptersOwnPdaBeforePrepareStillLandsAndAnotherPrepareBetweenMovesTheAddress() public {
        address next = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        HELPER.fund(HELPER.pda(next), 890_880); // the payer already holds the rent-exempt minimum of an empty account
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        _assert(adapter == next, "landed");
        // A stranger's prepare between the owner's `prepare` and its read-back moves the next address: the design does not need
        // the same address, the Safe schedules `finish(adapter)` on the address read back after `prepare`.
        address a1 = _prepare(ALICE);
        address a2 = factory.prepare("Tether USD", "USDT", 6, 6, keccak256("another"));
        _assert(a1 != a2 && factory.prepared(a1) && factory.prepared(a2), "both prepared, each its own address");
    }

    function test_TheSaltIsNeverInTheScheduledOperationAndTheMintExistsBeforeTheOperationIsScheduled() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        bytes32 mint_ = SplAdapter(adapter).mintId();
        _assert(HELPER.exists(mint_), "the mint is made before the timelocked step");
        bytes memory data = _finishOf(adapter);
        // The operation's call data does not hold the salt (nor the mint address derived from it): nothing to front-run.
        _assert(!_contains(data, abi.encode(SALT)), "the salt is in the call data");
        _assert(!_contains(data, abi.encode(mint_)), "the mint is in the call data");
        bytes32 opSalt = _schedule(address(factory), data);
        // Between scheduling and execution a griefer funds the mint's address and the adapter's PDA: nothing is left to block.
        HELPER.fund(mint_, 1_000_000);
        HELPER.fund(HELPER.pda(adapter), 1_000_000);
        _execute(address(factory), data, opSalt);
        _assert(factory.adapterOf(_key(TOKEN)) == adapter, "finished after the delay whatever was funded meanwhile");
    }

    function _contains(bytes memory h, bytes memory n) internal pure returns (bool) {
        if (n.length > h.length) return false;
        for (uint256 i = 0; i + n.length <= h.length; i++) {
            bool same = true;
            for (uint256 j = 0; j < n.length; j++) {
                if (h[i + j] != n[j]) {
                    same = false;
                    break;
                }
            }
            if (same) return true;
        }
        return false;
    }

    // ----- finish and finishEth take only an adapter prepared here, not finished, with exactly the values named -----

    function test_FinishRefusesAnAdapterNotPreparedHereOneAlreadyFinishedAndOneWhoseValuesDiffer() public {
        // Not prepared here: an address that was never an adapter, and an adapter another factory prepared.
        _ownerReverts(
            address(factory),
            _finishOf(address(0xAD)),
            abi.encodeWithSelector(SplAdapterFactory.NotPrepared.selector, address(0xAD))
        );
        (SplAdapterFactory other,) = _otherFactory();
        address foreign = other.prepare("Tether USD", "USDT", 6, 6, SALT);
        _ownerReverts(
            address(factory),
            _finishOf(foreign),
            abi.encodeWithSelector(SplAdapterFactory.NotPrepared.selector, foreign)
        );
        // Values that differ from the call: each of the four.
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, keccak256("v"));
        bytes memory differs = abi.encodeWithSelector(SplAdapterFactory.ValuesDiffer.selector, adapter);
        _ownerReverts(address(factory), _finishData(NET, TOKEN, adapter, "Tether USD X", "USDT", 6, 6, false), differs);
        _ownerReverts(address(factory), _finishData(NET, TOKEN, adapter, "Tether USD", "USDX", 6, 6, false), differs);
        _ownerReverts(address(factory), _finishData(NET, TOKEN, adapter, "Tether USD", "USDT", 18, 6, false), differs);
        _ownerReverts(address(factory), _finishData(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 5, false), differs);
        // The right values finish it, once.
        _exec(address(factory), _finishData(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false));
        _ownerReverts(
            address(factory),
            _finishData(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, true),
            abi.encodeWithSelector(SplAdapterFactory.AlreadyFinished.selector, adapter)
        );
    }

    function test_FinishEthRefusesTheSameAndOnlyTakesEthsValues() public {
        (SplAdapterFactory other,) = _otherFactory();
        address foreign = other.prepare("Ether", "ETH", 18, 9, SALT);
        _ownerReverts(
            address(factory),
            abi.encodeCall(factory.finishEth, (foreign)),
            abi.encodeWithSelector(SplAdapterFactory.NotPrepared.selector, foreign)
        );
        address wrong = factory.prepare("Ether", "ETH", 18, 6, SALT);
        _ownerReverts(
            address(factory),
            abi.encodeCall(factory.finishEth, (wrong)),
            abi.encodeWithSelector(SplAdapterFactory.ValuesDiffer.selector, wrong)
        );
        address eth = factory.prepare("Ether", "ETH", 18, 9, keccak256("eth"));
        _exec(address(factory), abi.encodeCall(factory.finishEth, (eth)));
        _ownerReverts(
            address(factory),
            abi.encodeCall(factory.finishEth, (eth)),
            abi.encodeWithSelector(SplAdapterFactory.AlreadyFinished.selector, eth)
        );
        _assert(
            bridge.WETHToken() == eth && book.canonical(book.tokenKey(0, address(0))) == eth, "WETH through the book"
        );
    }

    /// @dev A second book and factory (the same bridge, the wrapper factory and owner) whose adapters this factory did not prepare.
    function _otherFactory() internal returns (SplAdapterFactory f2, AssetBook b2) {
        address[] memory writers = new address[](1);
        writers[0] = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        b2 = new AssetBook(
            _config(address(bridge), address(timelock), address(0)), writers, new IAssetBook.Grandfathered[](0)
        );
        f2 = _newFactory(address(b2), address(timelock));
    }

    // ----- no owner path creates a mint -----

    function test_NoOwnerPathCreatesAMintOrAdapter() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        uint64 nonce = vm.getNonce(address(factory));
        uint256 swappedBefore = HELPER.swapped(adapter);
        _exec(address(factory), _finishOf(adapter));
        // `finish` deployed nothing (the adapter's CREATE moves the factory's nonce) and funded no mint rent.
        _assert(vm.getNonce(address(factory)) == nonce, "finish deployed a contract");
        _assert(HELPER.swapped(adapter) == swappedBefore, "finish funded a PDA");
        address eth = factory.prepare("Ether", "ETH", 18, 9, keccak256("eth"));
        uint64 nonce2 = vm.getNonce(address(factory));
        _exec(address(factory), abi.encodeCall(factory.finishEth, (eth)));
        _assert(vm.getNonce(address(factory)) == nonce2, "finishEth deployed a contract");
    }

    function test_TheOldOwnerPathsAreGone() public {
        string[11] memory sigs = [
            "ownerSetup(uint32,address,string,string,uint8,uint8,string,bytes32)",
            "ownerSetupCutover(uint32,address,string,string,uint8,uint8,string,bytes32)",
            "ownerBegin(uint32,address,string,string,uint8,uint8,string,bytes32)",
            "ownerBeginCutover(uint32,address,string,string,uint8,uint8,string,bytes32)",
            "setupEth(string,bytes32,bool)",
            "ownerBeginEth(string,bytes32,bool)",
            "finishEth()",
            "pendingWrapperSymbol(bytes32)",
            "pendingOverride(bytes32)",
            "pendingCutover(bytes32)",
            "MAX_SYMBOL_TRIES()"
        ];
        for (uint256 i = 0; i < sigs.length; i++) {
            (bool ok,) = address(factory).call(abi.encodeWithSignature(sigs[i]));
            _assert(!ok, sigs[i]);
        }
    }

    // ----- the adapter registers its own mint in the wrapper factory -----

    function test_OnlyTheFactoryCanCallRegisterWrapperAndOnlyForTheAdaptersOwnMint() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        SplAdapter a = SplAdapter(adapter);
        bytes32 mint_ = a.mintId();
        bytes memory good = abi.encodeCall(rome.add_spl_token_by_authority, (mint_, "Tether USD", "USDT"));
        vm.prank(ALICE);
        vm.expectRevert(SplAdapter.OnlyFactory.selector);
        a.registerWrapper(address(rome), good);
        // Through the factory's address, but not the wrapper factory's authority call, or another mint: refused by the adapter.
        vm.startPrank(address(factory));
        vm.expectRevert(SplAdapter.NotTheOwnMintRegistration.selector);
        a.registerWrapper(address(rome), abi.encodeCall(rome.add_spl_token_with_metadata, (mint_)));
        vm.expectRevert(SplAdapter.NotTheOwnMintRegistration.selector);
        a.registerWrapper(
            address(rome), abi.encodeCall(rome.add_spl_token_by_authority, (keccak256("another mint"), "X", "X"))
        );
        vm.expectRevert(SplAdapter.NotTheOwnMintRegistration.selector);
        a.registerWrapper(address(rome), hex"01020304");
        vm.stopPrank();
        _assert(rome.byAuthority() == 0, "nothing was registered");
    }

    function test_OnlyTheMintsOwnAuthorityRegistersItInE1() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        bytes32 mint_ = SplAdapter(adapter).mintId();
        vm.prank(ALICE);
        vm.expectRevert("E1: not the mint's authority");
        rome.add_spl_token_by_authority(mint_, "Tether USD", "USDT");
        vm.expectRevert("E1: not the mint's authority");
        rome.add_spl_token_by_authority(mint_, "Tether USD", "USDT");
        _exec(address(factory), _finishOf(adapter));
        _assert(
            rome.byAuthority() == 1 && rome.token_by_mint(mint_) == SplAdapter(adapter).wrapper(), "the adapter did it"
        );
    }

    function test_AnE1RefusalRevertsFinishWholeWithNoWrapperBindingOrMapping() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        rome.setRefuseAuthority(true);
        _ownerReverts(address(factory), _finishOf(adapter), abi.encodeWithSignature("Error(string)", "E1: refused"));
        _assert(SplAdapter(adapter).wrapper() == address(0), "a wrapper was bound");
        _assert(!factory.finished(adapter) && factory.adapterOf(_key(TOKEN)) == address(0), "finished or registered");
        _assert(bridge.tokenInfoToWrappedToken(_key(TOKEN)) == address(0), "mapped");
        // Once the wrapper factory accepts, the same operation lands: a revert costs no new delay (the operation stays Ready).
        rome.setRefuseAuthority(false);
        _exec(address(factory), _finishOf(adapter));
        _assert(factory.adapterOf(_key(TOKEN)) == adapter, "finished");
    }

    // ----- the checks run before any mint, wrapper or mapping exists -----

    function _noMintMade(address would) internal view {
        _assert(!HELPER.exists(HELPER.pda_with_salt(would, SALT)), "a mint was made");
    }

    function test_AnyRefusedNameOrSymbolRevertsPrepareBeforeAnyMintExists() public {
        address would = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        uint64 nonce = vm.getNonce(address(factory));
        // A bad name, each of the table's kinds and AggLayer's fallback texts, and the same for the symbol.
        string[5] memory bad =
            ["", "NO_NAME", "NOT_VALID_ENCODING", string(hex"57c28520534f4c"), string(hex"4142e280ae")];
        for (uint256 i = 0; i < bad.length; i++) {
            vm.expectRevert(MplMetadata.BadName.selector);
            factory.prepare(bad[i], "USDT", 6, 6, SALT);
        }
        string[5] memory badSym =
            ["", "NO_SYMBOL", "NOT_VALID_ENCODING", string(hex"534fc2854c"), string(hex"4142434445464748e280ae")];
        for (uint256 i = 0; i < badSym.length; i++) {
            vm.expectRevert(MplMetadata.BadSymbol.selector);
            factory.prepare("Tether USD", badSym[i], 6, 6, SALT);
        }
        _assert(vm.getNonce(address(factory)) == nonce, "an adapter was deployed");
        _noMintMade(would);
    }

    function test_SetupBeginAndBeginFromSolanaRefuseAnOriginWithABadNameOrSymbolBeforeAnyMint() public {
        _exec(address(factory), abi.encodeCall(factory.setOpenSetup, (true)));
        _claimed(TOKEN);
        address would = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        uint64 nonce = vm.getNonce(address(factory));
        vm.prank(ALICE);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.begin(NET, TOKEN, "NO_NAME", "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.begin(NET, TOKEN, "Tether USD", "NO_SYMBOL", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.begin(NET, TOKEN, string(hex"e280ae"), "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.begin(NET, TOKEN, "Tether USD", "", 6, 6, SALT);
        bytes32 wallet = keccak256("w");
        address evm = address(uint160(uint256(keccak256(abi.encodePacked(wallet)))));
        vm.prank(evm);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.beginFromSolana(NET, TOKEN, "Tether USD", string(hex"e2808b"), 6, 6, SALT, wallet, type(uint64).max);
        _assert(vm.getNonce(address(factory)) == nonce, "an adapter was deployed");
        _assert(factory.pending(_key(TOKEN)) == address(0), "a pending record was made");
        _noMintMade(would);
    }

    function test_FinishCannotMeetARefusedNameBecausePrepareAlreadyCheckedIt() public {
        // The values `finish` compares are the ones `prepare` checked: a name or symbol that passed prepare passes the wrapper factory check too.
        address adapter = factory.prepare(string(hex"c3a97465"), unicode"é€", 6, 6, SALT);
        _exec(address(factory), _finishData(NET, TOKEN, adapter, string(hex"c3a97465"), unicode"é€", 6, 6, false));
        _assert(
            keccak256(bytes(MockWrapper(SplAdapter(adapter).wrapper()).symbol())) == keccak256(bytes(unicode"é€")),
            "the origin's own symbol"
        );
    }

    // ----- the timelock: the delay is the deploy's, here 1 hour (and 3 days in the next suite) -----

    function test_TheOwnersFinishRunsOnlyAfterTheDelayWhateverItIs() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        bytes memory data = _finishOf(adapter);
        bytes32 opSalt = bytes32(uint256(777));
        vm.prank(ADMIN);
        timelock.schedule(address(factory), 0, data, bytes32(0), opSalt, DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY - 1);
        vm.prank(ADMIN);
        vm.expectRevert();
        timelock.execute(address(factory), 0, data, bytes32(0), opSalt);
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.prank(ADMIN);
        timelock.execute(address(factory), 0, data, bytes32(0), opSalt);
        _assert(factory.adapterOf(_key(TOKEN)) == adapter, "finished");
        _assert(
            timelock.getMinDelay() == _delay() && (_delay() == 1 hours || _delay() == 3 days),
            "the delay is the deploy's"
        );
    }

    function test_EthSchedulesFinishEthThenMetadataEthAsTwoChainedOperationsAndAFailedExecuteCostsNoDelay() public {
        // The Safe schedules `finishEth(adapter)` and `metadataEth`, the second chained to the first by the predecessor.
        address eth = factory.prepare("Ether", "ETH", 18, 9, SALT);
        bytes memory fin = abi.encodeCall(factory.finishEth, (eth));
        (bytes32 acct, uint8 bump) = _metaOf(SplAdapter(eth).mintId());
        bytes memory meta = abi.encodeCall(factory.metadataEth, (acct, bump));
        bytes32 s1 = bytes32(uint256(1));
        bytes32 s2 = bytes32(uint256(2));
        vm.startPrank(ADMIN);
        timelock.schedule(address(factory), 0, fin, bytes32(0), s1, DELAY);
        bytes32 id1 = keccak256(abi.encode(address(factory), uint256(0), fin, bytes32(0), s1));
        timelock.schedule(address(factory), 0, meta, id1, s2, DELAY);
        vm.stopPrank();
        vm.warp(vm.getBlockTimestamp() + DELAY);
        // `metadataEth` first (its predecessor is not done): refused, and it stays Ready.
        vm.prank(ADMIN);
        vm.expectRevert();
        timelock.execute(address(factory), 0, meta, id1, s2);
        vm.startPrank(ADMIN);
        timelock.execute(address(factory), 0, fin, bytes32(0), s1);
        timelock.execute(address(factory), 0, meta, id1, s2);
        vm.stopPrank();
        _assert(SplAdapter(eth).metadataCreated() && bridge.WETHToken() == eth, "both ran after the one delay");
        _assert(
            keccak256(bytes(MockWrapper(SplAdapter(eth).wrapper()).name())) == keccak256("Ether (Rome)")
                && keccak256(bytes(MockWrapper(SplAdapter(eth).wrapper()).symbol())) == keccak256("ETH"),
            "W(R) is Ether (Rome), ETH"
        );
    }

    function _ownerReverts(address target, bytes memory data, bytes memory err) internal {
        bytes32 salt = _schedule(target, data);
        vm.expectRevert(err);
        _execute(target, data, salt);
    }
}

/// @dev The same suite with a 3-day delay: nothing in the contracts depends on the delay (it can be changed).
contract SplAdapterFactoryPrepareThreeDaysTest is SplAdapterFactoryPrepareTest {
    function _delay() internal pure override returns (uint256) {
        return 3 days;
    }
}
