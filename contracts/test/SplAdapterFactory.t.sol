// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {HELPER_PROGRAM} from "../src/interfaces/IRomeSpl.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockHelper, MockWrapper} from "./mocks/RomeMocks.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

// The factory: the setup guard, setup open to any caller (no worker role, no daily cap), the wrapper factory naming every wrapper
//, ETH, the two-step owner setup (`prepare`, then the owner's `finish`: the full tests are in
// SplAdapterFactoryPrepare.t.sol). The open steps, the expiry, the uri, `Begun` and the setup fee
// are in SplAdapterFactoryOpen.t.sol and SplAdapterFactoryFee.t.sol.
contract SplAdapterFactoryTest is AssetModelBase {
    address internal constant TOKEN3 = address(0x7E59);

    function setUp() public override {
        super.setUp();
        // The factory ships with open setup OFF; most tests are about the open design, so they switch it on.
        factory.setOpenSetup(true);
    }

    function _owner() internal view override returns (address) {
        return address(this);
    }

    /// @dev A stranger can set a token up only once a claim has built the bridge's default ERC-20: this
    /// stands that claim in (call it before `vm.expectRevert`, which takes the next call).
    function _claimed(address token) internal override {
        if (bridge.tokenInfoToWrappedToken(bridge.key(NET, token)) == address(0)) {
            bridge.installDefault(NET, token, address(new DefaultErc20Mock("Tether USD", "USDT", 6)));
        }
        if (factory.verifiedMetadata(bridge.key(NET, token)) == 0) _verifyOrigin(token, "Tether USD", "USDT", 6);
    }

    function _setupStranger(address caller, address token) internal returns (address adapter) {
        _claimed(token);
        return _setupAs(caller, token);
    }

    /// @dev The first factory's hand mapping, as a state the tests need: a mapping the bridge already holds, put there as the
    /// bridge manager (the book) would. Factory v2 has no such function, and the book has no way to map by hand either.
    function _handMap(uint32[] memory n, address[] memory t, address[] memory s, bool[] memory m) internal {
        vm.prank(address(book));
        bridge.setMultipleSovereignTokenAddress(n, t, s, m);
    }

    function _handWeth(address weth, bool notMintable) internal {
        vm.prank(address(book));
        bridge.setSovereignWETHAddress(weth, notMintable);
    }

    function _beginAs(address caller, address token) internal returns (address adapter) {
        vm.prank(caller);
        adapter = factory.begin(NET, token, "Tether USD", "USDT", 6, 6, SALT);
    }

    function _finishRefused(string memory name_, string memory symbol_, uint8 d, uint8 m, bytes4 why) internal {
        vm.prank(ALICE);
        factory.begin(NET, TOKEN, name_, symbol_, d, m, SALT);
        vm.expectRevert(why);
        factory.finish(NET, TOKEN);
        factory.cancel(NET, TOKEN);
    }

    function _setupAs(address caller, address token) internal returns (address adapter) {
        adapter = _beginAs(caller, token);
        factory.finish(NET, token);
    }

    // ----- setup, open to any caller -----

    function test_AnyCallerSetsUpATokenOnTheDefaultErc20() public {
        address adapter = _setupStranger(ALICE, TOKEN);
        SplAdapter a = SplAdapter(adapter);
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == adapter, "not mapped to the adapter");
        _assert(!bridge.wrappedAddressIsNotMintable(adapter), "not mapped as mintable");
        _assert(bridge.originTokenOf(adapter) == TOKEN && bridge.originNetworkOf(adapter) == NET, "origin");
        _assert(factory.adapterOf(factory.tokenKey(NET, TOKEN)) == adapter, "registry");
        _assert(factory.isAdapter(adapter), "known adapter");
        _assert(a.factory() == address(factory) && a.bridge() == address(bridge), "wiring");
        _assert(a.wrapper() != address(0) && MockWrapper(a.wrapper()).mint_id() == a.mintId(), "wrapper");
        _assert(keccak256(bytes(a.name())) == keccak256("Tether USD"), "name");
        _assert(keccak256(bytes(a.symbol())) == keccak256("USDT"), "symbol");
        // The factory holds no leftover pending record.
        _assert(factory.pending(factory.tokenKey(NET, TOKEN)) == address(0), "pending");
    }

    function test_TheSameTokenCannotBeSetUpTwice() public {
        address adapter = _setupStranger(ALICE, TOKEN);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, adapter));
        _beginAs(BOB, TOKEN);
    }

    function test_AHandMappedTokenIsRefused() public {
        _verifyOrigin(TOKEN, "Tether USD", "USDT", 6);
        uint32[] memory n = new uint32[](1);
        address[] memory t = new address[](1);
        address[] memory s = new address[](1);
        bool[] memory m = new bool[](1);
        (n[0], t[0], s[0]) = (NET, TOKEN, address(0xBEEF));
        _handMap(n, t, s, m);
        _beginAs(ALICE, TOKEN);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, address(0xBEEF)));
        factory.finish(NET, TOKEN);
    }

    function test_ATokenOnTheDefaultErc20IsSetUp() public {
        DefaultErc20Mock d = new DefaultErc20Mock("Tether USD", "USDT", 6);
        bridge.installDefault(NET, TOKEN, address(d));
        _verifyOrigin(TOKEN, "Tether USD", "USDT", 6);
        address adapter = _setupAs(ALICE, TOKEN);
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == adapter, "not remapped");
    }

    function test_TheVerifiedValuesSetTheMetadata() public {
        _verifyOrigin(TOKEN, "Tether USD", "USDT", 6);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 18, 9, SALT);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDX", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Fake USD", "USDT", 6, 6, SALT);
    }

    function test_AZeroTokenAndTheChainsOwnNetworkAreRefused() public {
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.begin(NET, address(0), "Ether", "ETH", 18, 9, SALT);
        uint32 own = bridge.networkID();
        vm.expectRevert(SplAdapterFactory.InvalidOrigin.selector);
        factory.begin(own, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
    }

    function test_TheCallerNeverChoosesTheAdapter() public {
        // setup, begin, finish, ownerSetup and ownerBegin take no adapter address: the adapter is always one the
        // factory deployed, so its bridge, factory and mint authority are ours.
        address adapter = _setupStranger(BOB, TOKEN);
        _assert(SplAdapter(adapter).factory() == address(factory), "deployer");
        _assert(SplAdapter(adapter).bridge() == address(bridge), "bridge");
    }

    // ----- the owner's two steps: prepare, then finish -----

    function test_TheOwnerFinishReplacesAMappedToken() public {
        address first = _setupStranger(ALICE, TOKEN);
        address prep = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.finish(NET, TOKEN, prep, "Tether USD", "USDT", 6, 6, false);

        factory.finish(NET, TOKEN, prep, "Tether USD", "USDT", 6, 6, false);
        _assert(prep != first, "same adapter");
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == prep, "not remapped");
        _assert(factory.adapterOf(factory.tokenKey(NET, TOKEN)) == prep, "registry");
        _assert(factory.isAdapter(first) && factory.isAdapter(prep), "both stay known");

        // The bad adapter is retired once the token is remapped.
        book.removeLegacy(first);
        _assert(bridge.lastRemoved() == first, "not retired");
    }

    function test_TheOwnerFinishHasNoMetadataCheckAgainstTheDefaultErc20() public {
        DefaultErc20Mock d = new DefaultErc20Mock("Tether USD", "USDT", 6);
        bridge.installDefault(NET, TOKEN, address(d));
        address adapter = _setup(NET, TOKEN, "Other Name", "OTH", 18, 9, SALT, false);
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == adapter, "remap");
    }

    function test_SetupShipsClosedAndTheOwnerOpensItAsItsOwnStep() public {
        SplAdapterFactory fresh = _newFactory(address(book), address(this));
        _assert(!fresh.openSetup(), "open setup ships on");
        book.setWriter(address(fresh), true);
        _claimed(TOKEN);
        fresh.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 6);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.SetupClosed.selector);
        fresh.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        // The owner is not stopped by it, and nothing changes for others until the owner switches it on.
        fresh.begin(NET, TOKEN2, "Tether USD", "USDT", 6, 6, SALT);
        fresh.setOpenSetup(true);
        vm.prank(ALICE);
        _openSetup(fresh, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
    }

    function test_ClosedSetupAllowsOnlyTheOwner() public {
        factory.setOpenSetup(false);
        _claimed(TOKEN);
        vm.expectRevert(SplAdapterFactory.SetupClosed.selector);
        _beginAs(ALICE, TOKEN);
        _openSetup(factory, NET, TOKEN2, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setOpenSetup(true);
        factory.setOpenSetup(true);
        _setupStranger(ALICE, TOKEN3);
    }

    // ----- the two halves of an open setup -----

    function test_BeginThenFinishIsTheSameSetup() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        address adapter = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        bytes32 k = bridge.key(NET, TOKEN);
        _assert(bridge.tokenInfoToWrappedToken(k) != adapter, "mapped after begin only");
        _assert(SplAdapter(adapter).wrapper() == address(0), "wrapper after begin only");
        _assert(SplAdapter(adapter).mintId() != bytes32(0), "the mint is created at begin");
        _assert(factory.pending(factory.tokenKey(NET, TOKEN)) == adapter, "pending");

        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SetupPending.selector, adapter));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);

        vm.prank(BOB);
        _assert(factory.finish(NET, TOKEN) == adapter, "anyone finishes, and finish returns the adapter");
        _assert(bridge.tokenInfoToWrappedToken(k) == adapter, "mapped");
        _assert(SplAdapter(adapter).wrapper() != address(0), "wrapper");
        vm.expectRevert(SplAdapterFactory.NothingPending.selector);
        factory.finish(NET, TOKEN);
    }

    // ----- a stranger sets up only once a claim has built the default ERC-20 -----

    function test_AStrangerCannotSetUpATokenBeforeItIsVerified() public {
        // Nothing has confirmed the name, symbol or decimals yet: a stranger's decimals could make later claims mint
        // nothing, so only the owner may set a token up before the owner or the attester verifies it.
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 86, 9, SALT);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == address(0), "mapped");
        _assert(factory.adapterOf(bridge.key(NET, TOKEN)) == address(0), "an adapter was made");

        // The owner's setup, with the true values, is untouched.
        address adapter = _setupAs(address(this), TOKEN);
        _assert(SplAdapter(adapter).decimals() == 6, "the owner's decimals");
    }

    function test_AStrangerSetsUpAfterVerificationWithTheVerifiedValues() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 86, 9, SALT);
        address adapter = _setupStranger(ALICE, TOKEN);
        _assert(SplAdapter(adapter).decimals() == 6, "decimals");
    }

    function test_TheOwnerSetsUpBeforeVerification() public {
        _assert(_setupAs(address(this), TOKEN2) != address(0), "owner");
    }

    function test_FinishChecksTheGuardAgain() public {
        _verifyOrigin(TOKEN2, "Tether USD", "USDT", 6);
        // Between the halves the token is hand-mapped.
        uint32[] memory n = new uint32[](1);
        address[] memory t = new address[](1);
        address[] memory s = new address[](1);
        bool[] memory m = new bool[](1);
        (n[0], t[0], s[0]) = (NET, TOKEN2, address(0xBEEF));
        _beginAs(ALICE, TOKEN2);
        _handMap(n, t, s, m);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, address(0xBEEF)));
        factory.finish(NET, TOKEN2);
    }

    function test_TheOwnersFinishClearsAStalePendingSetup() public {
        factory.begin(NET, TOKEN, "Bad Name", "BAD", 6, 6, SALT);
        address adapter = _setup(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        _assert(factory.pending(factory.tokenKey(NET, TOKEN)) == address(0), "pending kept");
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == adapter, "mapped");
    }

    // ----- the wrapper factory names every wrapper; a wrapper the wrapper factory already holds is never adopted -----

    function test_TheWrapperIsE1sAndNamedByTheNamingRuleThroughTheAuthorityPath() public {
        address adapter = _setupStranger(ALICE, TOKEN);
        MockWrapper w = MockWrapper(SplAdapter(adapter).wrapper());
        _assert(rome.token_by_mint(SplAdapter(adapter).mintId()) == address(w), "E1 holds it");
        _assert(rome.byAuthority() == 1 && rome.byMetadata() == 0, "the authority path");
        _assert(keccak256(bytes(w.name())) == keccak256("Tether USD (Rome)"), "name");
        _assert(keccak256(bytes(w.symbol())) == keccak256("USDT"), "symbol");
        // The adapter keeps the origin's own name and symbol: the exit leaf carries them.
        _assert(keccak256(bytes(SplAdapter(adapter).symbol())) == keccak256("USDT"), "adapter symbol");
        _assert(keccak256(bytes(rome.lastOriginName())) == keccak256("Tether USD"), "E1 was given the origin's name");
        _assert(keccak256(bytes(rome.lastOriginSymbol())) == keccak256("USDT"), "E1 was given the origin's symbol");
    }

    /// @dev A wrapper the wrapper factory already holds for the mint of a begun adapter: only a squat through some other path could put it there.
    function _squat(address adapter) internal returns (address wrapper) {
        bytes32 mint_ = SplAdapter(adapter).mintId();
        wrapper = address(new MockWrapper(mint_, "Squat", "SQT", 6));
        rome.forceToken(mint_, wrapper, 1);
    }

    function test_AnOpenFinishRefusesAWrapperE1AlreadyHoldsForTheMint() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        address adapter = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        address squat = _squat(adapter);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, squat));
        factory.finish(NET, TOKEN);
        _assert(SplAdapter(adapter).wrapper() == address(0), "bound");
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) != adapter, "mapped");
    }

    function test_TheOwnersFinishRefusesIt_WhateverTheKindOrDecimals() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        bytes32 mint_ = SplAdapter(adapter).mintId();
        address other = address(new MockWrapper(mint_, "x", "X", 6));
        rome.forceToken(mint_, other, 2);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, other));
        factory.finish(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        address wrong = address(new MockWrapper(mint_, "x", "X", 3));
        rome.forceToken(mint_, wrong, 1);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, wrong));
        factory.finish(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        // The same cached wrapper with the adapter's decimals is refused too: nothing is adopted.
        address same = address(new MockWrapper(mint_, "x", "X", 6));
        rome.forceToken(mint_, same, 1);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, same));
        factory.finish(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == address(0), "mapped");
    }

    function test_ASquatThroughTheLegacyFactoryBlocksNothing() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        // Anyone can register the public mint in the legacy factory, and take the symbol "USDT" there.
        vm.prank(ALICE);
        legacy.add_spl_token_no_metadata(SplAdapter(adapter).mintId(), "Squat", "USDT");
        factory.finish(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == adapter, "mapped");
        _assert(
            keccak256(bytes(MockWrapper(SplAdapter(adapter).wrapper()).symbol())) == keccak256("USDT"), "E1's wrapper"
        );
    }

    // ----- ETH -----

    function _symbolOf(address adapter) internal view returns (bytes32) {
        return keccak256(bytes(MockWrapper(SplAdapter(adapter).wrapper()).symbol()));
    }

    function test_EthIsSetUpAsTheBridgesWeth() public {
        address adapter = _setupEth(SALT);
        SplAdapter a = SplAdapter(adapter);
        _assert(bridge.WETHToken() == adapter, "WETH is not the ETH adapter");
        _assert(!bridge.wethNotMintable(), "mintable");
        _assert(a.decimals() == 18 && a.splDecimals() == 9 && a.scale() == 1e9, "decimals");
        _assert(keccak256(bytes(a.name())) == keccak256("Ether"), "name");
        _assert(keccak256(bytes(a.symbol())) == keccak256("ETH"), "symbol");
        _assert(a.wrapper() != address(0), "wrapper");
        _assert(factory.adapterOf(factory.tokenKey(0, address(0))) == adapter, "registry");
        // W(R) is "Ether (Rome)". ETH (no "ro" prefix); the adapter itself keeps "Ether". ETH.
        _assert(keccak256(bytes(MockWrapper(a.wrapper()).name())) == keccak256("Ether (Rome)"), "wrapper name");
        _assert(_symbolOf(adapter) == keccak256("ETH"), "wrapper symbol");
    }

    function test_EthSetsUpInTwoTransactions() public {
        bytes32 ethKey = factory.tokenKey(0, address(0));
        address adapter = _prepareEth(SALT);
        SplAdapter a = SplAdapter(adapter);
        _assert(a.mintId() != bytes32(0), "the mint is created at prepare");
        _assert(a.wrapper() == address(0), "wrapper after finish only");
        _assert(bridge.WETHToken() != adapter, "WETH set after finish only");
        _assert(factory.prepared(adapter) && !factory.finished(adapter), "prepared, not finished");
        _assert(factory.adapterOf(ethKey) == address(0), "registry before finish");

        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.finishEth(adapter);
        factory.finishEth(adapter);
        _assert(bridge.WETHToken() == adapter && !bridge.wethNotMintable(), "WETH is not the ETH adapter");
        _assert(a.wrapper() != address(0), "wrapper");
        _assert(_symbolOf(adapter) == keccak256("ETH"), "wrapper symbol");
        _assert(factory.adapterOf(ethKey) == adapter && factory.isAdapter(adapter), "registry");
        _assert(factory.finished(adapter), "finished");
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyFinished.selector, adapter));
        factory.finishEth(adapter);
    }

    function test_AStrangerCannotFinishEthThroughTheTokenPath() public {
        address adapter = _prepareEth(SALT);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.finish(0, address(0));
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.finish(0, address(0), adapter, "Ether", "ETH", 18, 9, false);
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(0, address(0))) == address(0), "ETH mapped as a token");
    }

    function test_AnEthAdapterWithOtherValuesCannotBeFinishedAsEth() public {
        address adapter = factory.prepare("Ether", "ETH", 18, 6, SALT);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ValuesDiffer.selector, adapter));
        factory.finishEth(adapter);
        address other = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ValuesDiffer.selector, other));
        factory.finishEth(other);
        _assert(bridge.WETHToken() == address(0), "WETH set");
    }

    function test_EthRefusesAWrapperE1AlreadyHoldsForItsMint() public {
        address adapter = _prepareEth(SALT);
        address squat = _squat(adapter);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, squat));
        factory.finishEth(adapter);
        _assert(bridge.WETHToken() != adapter, "WETH");
    }

    function test_ASecondEthAdapterReplacesTheFirstOnlyAtZeroSupply() public {
        address first = _setupEth(SALT);
        _assert(bridge.WETHToken() == first, "first");
        address second = _setupEth(keccak256("salt 2"));
        _assert(bridge.WETHToken() == second && second != first, "replaced at zero supply");
    }

    // ----- the old WETH's supply, enforced where the WETH is replaced -----

    function _oldWeth() internal returns (DefaultErc20Mock weth) {
        weth = new DefaultErc20Mock("Wrapped Ether", "WETH", 18);
        _handWeth(address(weth), false);
    }

    function test_FinishEthPassesWhenTheOldWethHasNoSupplyOrThereIsNone() public {
        _assert(bridge.WETHToken() == address(0), "a WETH was already set");
        address first = _setupEth(SALT);
        _assert(bridge.WETHToken() == first, "WETH with none before");
        // An old WETH with no supply, and one that was minted and fully burned.
        DefaultErc20Mock weth = _oldWeth();
        weth.mint(ALICE, 5);
        weth.burn(ALICE, 5);
        _assert(weth.totalSupply() == 0, "burned supply");
        address second = _setupEth(keccak256("salt 2"));
        _assert(bridge.WETHToken() == second, "WETH with a burned-out old WETH");
        // An address with no code counts as no supply.
        _handWeth(address(0xE7E7), false);
        address pending = _setupEth(keccak256("salt 3"));
        _assert(bridge.WETHToken() == pending, "WETH with no code");
    }

    function test_FinishEthRefusesWhileTheOldWethHasSupply() public {
        DefaultErc20Mock weth = _oldWeth();
        weth.mint(ALICE, 3);
        address adapter = _prepareEth(SALT);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(weth), 3));
        factory.finishEth(adapter);
        // Nothing moved: the old WETH is still the bridge's, the adapter is still only prepared.
        _assert(bridge.WETHToken() == address(weth), "WETH replaced despite supply");
        _assert(factory.adapterOf(factory.tokenKey(0, address(0))) == address(0), "registry written");
        _assert(!factory.finished(adapter), "finished");
        // Back to L1 first: the same prepared adapter then finishes.
        weth.burn(ALICE, 3);
        factory.finishEth(adapter);
        _assert(bridge.WETHToken() == adapter, "finish after the supply is gone");
    }

    function test_SupplyThatAppearsAfterPrepareStopsFinishEth() public {
        DefaultErc20Mock weth = _oldWeth();
        address adapter = _prepareEth(SALT);
        // A claim lands between the halves.
        bridge.claimMessage(address(new EthReceiverMock()), 1 ether);
        _assert(weth.totalSupply() == 1 ether, "the claim minted");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(weth), 1 ether));
        factory.finishEth(adapter);
        _assert(bridge.WETHToken() == address(weth), "WETH replaced despite supply");
    }

    function test_SupplyThatAppearsRightBeforeFinishEthStopsIt() public {
        DefaultErc20Mock weth = _oldWeth();
        address adapter = _prepareEth(SALT);
        // The last moment: one unit, in the call just before finish.
        weth.mint(BOB, 1);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(weth), 1));
        factory.finishEth(adapter);
        _assert(bridge.WETHToken() == address(weth), "WETH replaced despite supply");
    }

    function test_AnEthAdapterWithSupplyIsNotReplacedEither() public {
        address first = _setupEth(SALT);
        SplAdapter(first).ensurePassThrough();
        // A claim minted ETH on the first adapter (its wrapper is the mock's: give the holder a balance).
        bridge.claimMessage(address(new EthReceiverMock()), 1 ether);
        address next = _prepareEth(keccak256("salt 2"));
        vm.expectRevert(
            abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, first, SplAdapter(first).circulating())
        );
        factory.finishEth(next);
        _assert(bridge.WETHToken() == first, "the first adapter lost the WETH role");
    }

    function test_AnEthAdapterFromAnEarlierFactoryWithNoSupplyIsReplaced() public {
        // Not in this factory's isAdapter, and no totalSupply: only circulating answers.
        EarlierAdapterMock earlier = new EarlierAdapterMock(0);
        _handWeth(address(earlier), false);
        address pending = _prepareEth(SALT);
        _assert(!factory.isAdapter(address(earlier)), "the earlier adapter is this factory's");
        factory.finishEth(pending);
        _assert(bridge.WETHToken() == pending, "the earlier adapter was not replaced");
    }

    function test_AnEthAdapterFromAnEarlierFactoryWithSupplyIsNotReplaced() public {
        EarlierAdapterMock earlier = new EarlierAdapterMock(7);
        _handWeth(address(earlier), false);
        address pending = _prepareEth(SALT);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(earlier), 7));
        factory.finishEth(pending);
        _assert(bridge.WETHToken() == address(earlier), "the earlier adapter lost the WETH role");
    }

    function test_APlainWethStillAnswersWithTotalSupply() public {
        DefaultErc20Mock weth = _oldWeth();
        weth.mint(ALICE, 2);
        address adapter = _prepareEth(SALT);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(weth), 2));
        factory.finishEth(adapter);
        weth.burn(ALICE, 2);
        factory.finishEth(adapter);
        _assert(bridge.WETHToken() == adapter, "finish once the supply is gone");
    }

    function test_AWethThatAnswersBothIsReadByBoth() public {
        // A custom WETH: circulating is 0 but totalSupply is 5. Either number being non-zero is supply.
        BothAnswerMock custom = new BothAnswerMock(0, 5);
        _handWeth(address(custom), false);
        address adapter = _prepareEth(SALT);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(custom), 5));
        factory.finishEth(adapter);
        _assert(bridge.WETHToken() == address(custom), "WETH replaced despite totalSupply");
        // The other way round: circulating is non-zero, totalSupply is 0.
        BothAnswerMock other = new BothAnswerMock(4, 0);
        _handWeth(address(other), false);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(other), 4));
        factory.finishEth(adapter);
        // Both non-zero: the circulating number is the one reported.
        BothAnswerMock both = new BothAnswerMock(4, 9);
        _handWeth(address(both), false);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(both), 4));
        factory.finishEth(adapter);
        // Both answering 0 passes.
        BothAnswerMock zero = new BothAnswerMock(0, 0);
        _handWeth(address(zero), false);
        factory.finishEth(adapter);
        _assert(bridge.WETHToken() == adapter, "both zero was refused");
    }

    function test_AWethThatAnswersNeitherRefuses() public {
        // Code, but neither circulating nor totalSupply: not guessed at.
        SupplyMuteMock mute = new SupplyMuteMock();
        _handWeth(address(mute), false);
        address adapter = _prepareEth(SALT);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.SupplyUnreadable.selector, address(mute)));
        factory.finishEth(adapter);
        // An answer that is not 32 bytes is no answer.
        BadLengthSupplyMock bad = new BadLengthSupplyMock();
        _handWeth(address(bad), false);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.SupplyUnreadable.selector, address(bad)));
        factory.finishEth(adapter);
        _assert(bridge.WETHToken() == address(bad), "WETH replaced");
    }

    // ----- cancel: a pending record that cannot finish -----

    function test_AStaleSetupThatCannotFinishIsCancelledAfterTheExpiryAndBegunAgain() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        address stuck = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        // A wrapper the wrapper factory already holds: open finish refuses it.
        address squat = _squat(stuck);
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.ForeignWrapperRefused.selector, squat));
        factory.finish(NET, TOKEN);
        // begin is blocked by the stale record...
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SetupPending.selector, stuck));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        //... until the expiry passes and anyone cancels it.
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.prank(BOB);
        factory.cancel(NET, TOKEN);
        _assert(factory.pending(factory.tokenKey(NET, TOKEN)) == address(0), "still pending");
        vm.prank(BOB);
        address fresh = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, keccak256("another salt"));
        vm.prank(BOB);
        factory.finish(NET, TOKEN);
        _assert(fresh != stuck && bridge.tokenInfoToWrappedToken(bridge.key(NET, TOKEN)) == fresh, "set up again");
    }

    function test_CancelNeedsAPendingRecord() public {
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NothingPending.selector);
        factory.cancel(NET, TOKEN);
        vm.expectRevert(SplAdapterFactory.NothingPending.selector);
        factory.cancel(NET, TOKEN);
    }

    function test_TheOwnerCancelsAPendingSetupAtAnyTime() public {
        _claimed(TOKEN);
        vm.prank(ALICE);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(BOB);
        vm.expectRevert();
        factory.cancel(NET, TOKEN);
        factory.cancel(NET, TOKEN);
        _assert(factory.pending(factory.tokenKey(NET, TOKEN)) == address(0), "pending");
    }

    // ----- the mint address cannot be bricked, and the rent follows the chain -----

    function test_AFundedMintAddressIsRetriedWithAnotherSaltAndNeverBlocksTheFactory() public {
        MockHelper h = MockHelper(HELPER_PROGRAM);
        // The next adapter's address is readable from the factory's nonce, so its mint is predictable
        // for a given salt. Someone funds that mint address on Solana.
        address next = vm.computeCreateAddress(address(factory), vm.getNonce(address(factory)));
        h.fund(h.pda_with_salt(next, SALT), 890_880);
        uint64 nonce = vm.getNonce(address(factory));
        vm.expectRevert(bytes("create_and_init_mint(): account already in use"));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.expectRevert(bytes("create_and_init_mint(): account already in use"));
        factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        // The failed transactions reverted whole, so the factory's nonce is unchanged: with a constant salt
        // this would be refused forever. With another salt the same adapter address gets another mint.
        _assert(vm.getNonce(address(factory)) == nonce, "the factory's nonce moved");
        address adapter = _openSetup(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, keccak256("another salt"));
        _assert(adapter == next, "the adapter address moved");
        _assert(SplAdapter(adapter).mintId() != h.pda_with_salt(next, SALT), "the funded mint address was used");
        _assert(SplAdapter(adapter).mintId() == h.pda_with_salt(next, keccak256("another salt")), "salt");
        // The other entry points take a salt too.
        address a2 = _setup(NET, TOKEN2, "Tether USD", "USDT", 6, 6, keccak256("salt 2"), false);
        address a3 = factory.prepare("Tether USD", "USDT", 6, 6, keccak256("salt 3"));
        address a4 = _setupEth(keccak256("salt 4"));
        _assert(SplAdapter(a2).mintId() == h.pda_with_salt(a2, keccak256("salt 2")), "finish salt");
        _assert(SplAdapter(a3).mintId() == h.pda_with_salt(a3, keccak256("salt 3")), "prepare salt");
        _assert(SplAdapter(a4).mintId() == h.pda_with_salt(a4, keccak256("salt 4")), "ETH salt");
    }

    function test_ARentChangeStopsSetupsUntilTheOwnerSetsTheNewRent() public {
        MockHelper h = MockHelper(HELPER_PROGRAM);
        _assert(factory.mintRentLamports() == h.rent(), "the default is today's rent");
        h.setRent(1_500_000);
        vm.expectRevert(bytes("create_and_init_mint(): payer has too few lamports"));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setMintRentLamports(1_500_000);
        factory.setMintRentLamports(1_500_000);
        address adapter = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(h.swapped(adapter) == 1_500_000, "funded the new rent");
    }

    // ----- ownership -----

    function test_OwnershipMovesInTwoSteps() public {
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.transferOwnership(address(0));
        factory.transferOwnership(ALICE);
        _assert(factory.owner() == address(this), "owner changed early");
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.acceptOwnership();
        vm.prank(ALICE);
        factory.acceptOwnership();
        _assert(factory.owner() == ALICE && factory.pendingOwner() == address(0), "owner");
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setPendingExpiry(2 days);
        vm.prank(ALICE);
        factory.setPendingExpiry(2 days);
    }

    function test_TheConstructorRefusesZeroAddresses() public {
        address b = address(bridge);
        address e1 = address(rome);
        address lg = address(legacy);
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(address(0), e1, lg, address(this), address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(b, address(0), lg, address(this), address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(b, e1, address(0), address(this), address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(b, e1, lg, address(0), address(book), MINT_RENT, METADATA_RENT, "");
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        new SplAdapterFactory(b, e1, lg, address(this), address(0), MINT_RENT, METADATA_RENT, "");
    }

    function test_TheConstructorTakesTheRentsAndTheUriBaseAndChecksBothFactoriesAgainstTheBook() public {
        SplAdapterFactory f = new SplAdapterFactory(
            address(bridge), address(rome), address(legacy), address(this), address(book), 123, 456, "https://x/"
        );
        _assert(f.mintRentLamports() == 123 && f.metadataRentLamports() == 456, "rents");
        _assert(keccak256(bytes(f.uriBase())) == keccak256("https://x/"), "uri base");
        _assert(f.legacySplFactory() == address(legacy) && address(f.romeSplFactory()) == address(rome), "factories");
        // The book's wrapper factory and legacy factory must both be this factory's.
        vm.expectRevert(SplAdapterFactory.BookMismatch.selector);
        new SplAdapterFactory(address(bridge), address(rome), address(0xBAD), address(this), address(book), 1, 1, "");
        vm.expectRevert(SplAdapterFactory.BookMismatch.selector);
        new SplAdapterFactory(address(bridge), address(0xBAD), address(legacy), address(this), address(book), 1, 1, "");
        vm.expectRevert(SplAdapterFactory.UriTooLong.selector);
        new SplAdapterFactory(
            address(bridge), address(rome), address(legacy), address(this), address(book), 1, 1, new string(200)
        );
    }

    // ----- end to end -----

    function test_ASetUpTokenClaimsAndSendsThroughTheBridge() public {
        address adapter = _setupStranger(BOB, TOKEN);
        bridge.claimAsset(NET, TOKEN, ALICE, 25_000_000);
        MockWrapper w = MockWrapper(SplAdapter(adapter).wrapper());
        _assert(w.balanceOf(ALICE) == 25_000_000, "claimed");
        vm.prank(ALICE);
        w.approve(adapter, type(uint256).max);
        vm.prank(ALICE);
        bridge.bridgeAsset(adapter, 25_000_000);
        _assert(w.balanceOf(ALICE) == 0, "sent");
        _assert(SplAdapter(adapter).escrow() == 25_000_000, "escrow");
    }
}

/// @dev A contract that takes the message of an ETH claim.
contract EthReceiverMock {
    function onMessageReceived(address, uint32, bytes calldata) external payable {}
}

/// @dev An ETH adapter made by an earlier factory: `circulating` and no `totalSupply`.
contract EarlierAdapterMock {
    uint256 public circulating;

    constructor(uint256 c) {
        circulating = c;
    }
}

/// @dev A token with code that answers neither read.
contract SupplyMuteMock {
    function decimals() external pure returns (uint8) {
        return 18;
    }
}

/// @dev A token whose `totalSupply` answers with the wrong number of bytes.
contract BadLengthSupplyMock {
    fallback() external {
        assembly {
            mstore(0, 1)
            return(0, 64)
        }
    }
}

/// @dev A WETH that answers both supply reads, each with its own number.
contract BothAnswerMock {
    uint256 public circulating;
    uint256 public totalSupply;

    constructor(uint256 c, uint256 t) {
        circulating = c;
        totalSupply = t;
    }
}
