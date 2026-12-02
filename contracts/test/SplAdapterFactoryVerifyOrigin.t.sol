// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {HELPER_PROGRAM, ISplWrapper} from "../src/interfaces/IRomeSpl.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockHelper, MockCpi} from "./mocks/RomeMocks.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

// Factory the verified values, the strict-names switch, the full metadata update, the pending-expiry floor,
// the adapter's immutables and views and the factory's `adapterInfo`. The suite's owner is this contract.
contract SplAdapterFactoryVerifyOriginTest is AssetModelBase {
    address internal constant CAROL = address(0xCA201);
    bytes32 internal constant ISSUER = keccak256("the issuer's solana key");

    function setUp() public override {
        super.setUp();
        factory.setOpenSetup(true);
        vm.deal(ALICE, 1_000e18);
        vm.deal(BOB, 1_000e18);
    }

    function _owner() internal view override returns (address) {
        return address(this);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    function _verified() internal view returns (bytes32) {
        return factory.verifiedMetadata(_key(TOKEN));
    }

    function _hash(string memory n, string memory s, uint8 d) internal pure returns (bytes32) {
        return keccak256(abi.encode(n, s, d));
    }

    // ===== verifyOrigin runs the checks `begin` runs =====

    function test_VerifyOriginRefusesANameASymbolOrDecimalsBeginWouldRefuse() public {
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.verifyOrigin(NET, TOKEN, " Tether USD", "USDT", 6);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.verifyOrigin(NET, TOKEN, "NO_NAME", "USDT", 6);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "NO_SYMBOL", 6);
        vm.expectRevert(SplAdapterFactory.DecimalsTooLarge.selector);
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 87);
        _assert(_verified() == bytes32(0), "nothing stored");
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 86);
        _assert(_verified() == _hash("Tether USD", "USDT", 86), "86 is the largest");
    }

    function test_TheAttesterIsHeldToTheSameChecks() public {
        factory.setOriginAttester(CAROL);
        vm.prank(CAROL);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.verifyOrigin(NET, TOKEN, "Tether USD ", "USDT", 6);
        vm.prank(CAROL);
        vm.expectRevert(SplAdapterFactory.DecimalsTooLarge.selector);
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 255);
    }

    // ===== the owner replaces or clears the values while the token is unmapped =====

    function test_TheOwnerReplacesTheValuesAndAPendingSetupThatDiffersIsDropped() public {
        _verifyOrigin(TOKEN, "Tether USD", "USDT", 6);
        vm.prank(BOB);
        address pending = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _assert(factory.pending(_key(TOKEN)) == pending, "begun");
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 18);
        _assert(_verified() == _hash("Tether USD", "USDT", 18), "replaced");
        _assert(factory.pending(_key(TOKEN)) == address(0), "the setup with the old values is dropped");
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(BOB);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 18, 9, SALT);
    }

    function test_TheOwnerVerifyingTheSameValuesKeepsAPendingSetup() public {
        _verifyOrigin(TOKEN, "Tether USD", "USDT", 6);
        vm.prank(BOB);
        address pending = factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 6);
        _assert(factory.pending(_key(TOKEN)) == pending, "kept");
    }

    function test_ClearVerifiedStoresTheSentinelDropsThePendingSetupAndClosesTheOpenPathForEveryone() public {
        _verifyOrigin(TOKEN, "Tether USD", "USDT", 6);
        vm.prank(BOB);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.clearVerified(NET, TOKEN);
        vm.recordLogs();
        factory.clearVerified(NET, TOKEN);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 2 && logs[0].topics[0] == keccak256("OriginVerified(uint32,address,bytes32)"), "events");
        _assert(abi.decode(logs[0].data, (bytes32)) == factory.CLEARED(), "the event carries the stored sentinel");
        _assert(_verified() == bytes32(uint256(1)) && factory.pending(_key(TOKEN)) == address(0), "cleared");
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        // The owner's begin is closed as well: its path is prepare and the eight-argument finish.
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
    }

    function test_AfterClearVerifiedTheAttesterCanNotVerifyAgainButTheOwnerCan() public {
        factory.setOriginAttester(CAROL);
        _verifyOrigin(TOKEN, "Tether USD", "USDT", 6);
        factory.clearVerified(NET, TOKEN);
        vm.prank(CAROL);
        vm.expectRevert(SplAdapterFactory.AlreadyVerified.selector);
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 6);
        _assert(_verified() == factory.CLEARED(), "still closed");
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 6);
        _assert(_verified() == _hash("Tether USD", "USDT", 6), "the owner re-verified");
        vm.prank(BOB);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
    }

    function test_AfterClearVerifiedTheOwnersPrepareAndFinishPathIsUnaffected() public {
        _claimed(TOKEN);
        factory.clearVerified(NET, TOKEN);
        address adapter = _ownerSetup(TOKEN);
        _assert(factory.adapterOf(_key(TOKEN)) == adapter && adapter != address(0), "set up by the owner");
        _assert(_verified() == factory.CLEARED(), "the sentinel stays");
    }

    function test_ClearVerifiedOnATokenNeverVerifiedClosesItToo() public {
        factory.setOriginAttester(CAROL);
        factory.clearVerified(NET, TOKEN);
        vm.prank(CAROL);
        vm.expectRevert(SplAdapterFactory.AlreadyVerified.selector);
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 6);
    }

    function test_NeitherReplaceNorClearOnceTheTokenIsMapped() public {
        _verifyOrigin(TOKEN, "Tether USD", "USDT", 6);
        vm.prank(BOB);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        factory.finish(NET, TOKEN);
        address adapter = factory.adapterOf(_key(TOKEN));
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, adapter));
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 18);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, adapter));
        factory.clearVerified(NET, TOKEN);
        _assert(_verified() == _hash("Tether USD", "USDT", 6), "unchanged");
    }

    // ===== the refuser can clear the attester =====

    function test_TheRefuserClearsTheAttesterAtOnceAndCanNotSetOne() public {
        factory.setOriginAttester(CAROL);
        vm.prank(REFUSER);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setOriginAttester(BOB);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setOriginAttester(address(0));
        vm.prank(REFUSER);
        factory.setOriginAttester(address(0));
        _assert(factory.originAttester() == address(0), "cleared by the refuser");
        // The attester is shut out.
        vm.prank(CAROL);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 6);
    }

    // ===== L1: the pending expiry has a floor =====

    function test_PendingExpiryHasAFloorOfOneHour() public {
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.PendingExpiryTooShort.selector, 0, 1 hours));
        factory.setPendingExpiry(0);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.PendingExpiryTooShort.selector, 1 hours - 1, 1 hours));
        factory.setPendingExpiry(1 hours - 1);
        factory.setPendingExpiry(1 hours);
        _assert(factory.pendingExpiry() == 1 hours && factory.MIN_PENDING_EXPIRY() == 1 hours, "the floor itself");
    }

    // ===== the strict-names switch =====

    function test_StrictNamesDefaultsOnAndOnlyTheOwnerTurnsItOff() public {
        _assert(factory.strictNames(), "ON at launch");
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setStrictNames(false);
        vm.recordLogs();
        factory.setStrictNames(false);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 1 && logs[0].topics[0] == keccak256("StrictNamesSet(bool)"), "event");
        _assert(!factory.strictNames(), "OFF");
    }

    function test_StrictNamesOffAcceptsWhatE1AcceptsAndKeepsItsFloor() public {
        string memory ignorable = string(abi.encodePacked("Bo", hex"cd8f", "nk")); // U+034F, default ignorable only
        string memory spaced = " Bonk";
        string memory formatChar = string(abi.encodePacked("Bo", hex"e2808b", "nk")); // U+200B, Cf
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.prepare(ignorable, "BONK", 6, 6, SALT);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.prepare(spaced, "BONK", 6, 6, SALT);
        factory.setStrictNames(false);
        factory.prepare(ignorable, "BONK", 6, 6, SALT);
        factory.prepare(spaced, "BONK", 6, 6, keccak256("second salt"));
        // The wrapper factory's floor stays: a Cc or Cf character, a fallback text, bad UTF-8, an empty text.
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.prepare(formatChar, "BONK", 6, 6, keccak256("third salt"));
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.prepare("NO_NAME", "BONK", 6, 6, keccak256("third salt"));
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.prepare(string(abi.encodePacked(bytes2(0xc0af))), "BONK", 6, 6, keccak256("third salt"));
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.prepare("Bonk", "", 6, 6, keccak256("third salt"));
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.prepare("Bonk", "NO_SYMBOL", 6, 6, keccak256("third salt"));
    }

    function test_StrictNamesOffReachesVerifyOriginToo() public {
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.verifyOrigin(NET, TOKEN, " Bonk", "BONK", 6);
        factory.setStrictNames(false);
        factory.verifyOrigin(NET, TOKEN, " Bonk", "BONK", 6);
        _assert(_verified() == _hash(" Bonk", "BONK", 6), "stored");
    }

    function test_ANameOnlyStrictOffAcceptsRunsThroughBeginAndFinishWhenE1TakesAtLeastTheFloor() public {
        string memory ignorable = string(abi.encodePacked("Bo", hex"cd8f", "nk")); // U+034F, default ignorable only
        bridge.installDefault(NET, TOKEN, address(new DefaultErc20Mock(ignorable, "BONK", 6)));
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.verifyOrigin(NET, TOKEN, ignorable, "BONK", 6);
        factory.setStrictNames(false);
        // The wrapper factory in its superset mode: its own floor only, so it makes the wrapper the factory's looser rule lets through.
        rome.setFloorRule(true);
        factory.verifyOrigin(NET, TOKEN, ignorable, "BONK", 6);
        vm.prank(BOB);
        factory.begin(NET, TOKEN, ignorable, "BONK", 6, 6, SALT);
        vm.prank(BOB);
        address adapter = factory.finish(NET, TOKEN);
        _assert(factory.adapterOf(_key(TOKEN)) == adapter && adapter != address(0), "set up");
        address wrapper = SplAdapter(adapter).wrapper();
        _assert(_eq(ISplWrapper(wrapper).name(), MplMetadata.wrapName(ignorable)), "the wrapper carries the name");
        _assert(_eq(ISplWrapper(wrapper).symbol(), "BONK"), "and the symbol");
    }

    // ===== the full metadata update =====

    function _named() internal returns (SplAdapter adapter, bytes32 account) {
        _claimed(TOKEN);
        adapter = SplAdapter(_ownerSetup(TOKEN));
        _prime(NET, TOKEN);
        account = _pa;
        factory.metadata(NET, TOKEN, _pa, _pb);
    }

    function test_TheOwnerRenamesTheMetadataThroughTheNamingRule() public {
        (SplAdapter adapter, bytes32 account) = _named();
        MockCpi.Meta memory before = CPI.meta(account);
        vm.recordLogs();
        factory.updateMetadata(
            NET, TOKEN, "Tether Dollar Rebrand Stablecoin", "TETHERUSDX1", "https://new.example/t", bytes32(0), false
        );
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(
            logs.length == 1
                && logs[0].topics[0] == keccak256("MetadataUpdated(address,string,string,string,bytes32,bool)"),
            "event"
        );
        MockCpi.Meta memory after_ = CPI.meta(account);
        _assert(_eq(after_.name, "Tether Dollar Rebrand Sta (Rome)"), "the name is cut to 25 bytes and suffixed");
        _assert(_eq(after_.symbol, "TETHERUSDX"), "the symbol is cut to 10 bytes");
        _assert(_eq(after_.uri, "https://new.example/t"), "uri");
        _assert(after_.updateAuthority == before.updateAuthority && after_.isMutable, "authority and mutability kept");
        _assert(
            CPI.lastCaller() == address(adapter) && uint8(CPI.lastData()[0]) == 15, "the adapter's PDA signed an update"
        );
        // The adapter's own name and symbol (and the wrapper's) never change.
        _assert(_eq(adapter.name(), "Tether USD") && _eq(adapter.symbol(), "USDT"), "the adapter keeps its values");
    }

    function test_UpdateMetadataKeepsTheNamingRuleAndItsLimits() public {
        _named();
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.updateMetadata(NET, TOKEN, " Padded", "USDT", "", bytes32(0), false);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.updateMetadata(NET, TOKEN, "Tether", "NO_SYMBOL", "", bytes32(0), false);
        vm.expectRevert(SplAdapterFactory.UriTooLong.selector);
        factory.updateMetadata(NET, TOKEN, "Tether", "USDT", string(new bytes(201)), bytes32(0), false);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.updateMetadata(NET, TOKEN, "Tether", "USDT", "", bytes32(0), false);
        _assert(CPI.updates() == 0, "nothing was updated");
    }

    function test_UpdateMetadataNeedsAMappedTokenWithMetadata() public {
        _claimed(TOKEN);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.updateMetadata(NET, TOKEN, "Tether", "USDT", "", bytes32(0), false);
        _ownerSetup(TOKEN);
        vm.expectRevert(SplAdapter.MetadataNotCreated.selector);
        factory.updateMetadata(NET, TOKEN, "Tether", "USDT", "", bytes32(0), false);
    }

    function test_HandingOverTheUpdateAuthorityEndsTheAdaptersPowerToUpdate() public {
        (, bytes32 account) = _named();
        factory.updateMetadata(NET, TOKEN, "Tether USD", "USDT", "", ISSUER, false);
        _assert(CPI.meta(account).updateAuthority == ISSUER, "the issuer holds the authority");
        vm.expectRevert(bytes("invoke(): the signer is not the update authority"));
        factory.updateMetadata(NET, TOKEN, "Tether USD", "USDT", "https://x/", bytes32(0), false);
        vm.expectRevert(bytes("invoke(): the signer is not the update authority"));
        factory.updateMetadataUri(NET, TOKEN, "https://x/");
    }

    function test_LockingTheMetadataIsFinal() public {
        (, bytes32 account) = _named();
        factory.updateMetadata(NET, TOKEN, "Tether USD", "USDT", "https://x/", bytes32(0), true);
        _assert(!CPI.meta(account).isMutable, "locked");
        vm.expectRevert(bytes("invoke(): the metadata is immutable"));
        factory.updateMetadataUri(NET, TOKEN, "https://y/");
    }

    function test_UpdateMetadataUriStaysAsAShortcutThatRewritesTheAdaptersNames() public {
        (, bytes32 account) = _named();
        factory.updateMetadataUri(NET, TOKEN, "https://short.example/t");
        MockCpi.Meta memory m = CPI.meta(account);
        _assert(
            _eq(m.name, "Tether USD (Rome)") && _eq(m.symbol, "USDT") && _eq(m.uri, "https://short.example/t"),
            "uri only"
        );
    }

    // ===== the policy at finish, the retired book, the refuser's close =====

    function _looseName() internal pure returns (string memory) {
        return string(abi.encodePacked("Bo", hex"cd8f", "nk"));
    }

    function test_FinishChecksTheNamesAgainUnderTheCurrentPolicy() public {
        string memory loose = _looseName();
        bridge.installDefault(NET, TOKEN, address(new DefaultErc20Mock(loose, "BONK", 6)));
        factory.setStrictNames(false);
        rome.setFloorRule(true);
        factory.verifyOrigin(NET, TOKEN, loose, "BONK", 6);
        vm.prank(BOB);
        factory.begin(NET, TOKEN, loose, "BONK", 6, 6, SALT);
        factory.setStrictNames(true);
        vm.prank(BOB);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.finish(NET, TOKEN);
        _assert(factory.adapterOf(_key(TOKEN)) == address(0), "nothing was mapped");
        factory.setStrictNames(false);
        vm.prank(BOB);
        address adapter = factory.finish(NET, TOKEN);
        _assert(factory.adapterOf(_key(TOKEN)) == adapter, "mapped once the policy allows the name");
    }

    function test_TheOwnersFinishChecksTheNamesAgainToo() public {
        string memory loose = _looseName();
        factory.setStrictNames(false);
        rome.setFloorRule(true);
        address adapter = factory.prepare(loose, "BONK", 6, 6, SALT);
        factory.setStrictNames(true);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.finish(NET, TOKEN, adapter, loose, "BONK", 6, 6, false);
        _assert(factory.adapterOf(_key(TOKEN)) == address(0) && !factory.finished(adapter), "nothing was mapped");
    }

    address internal constant SUCCESSOR_FORM = address(0xBEEF);

    function _handOver() internal returns (AssetBook next) {
        next = new AssetBook(
            _config(address(bridge), _owner(), address(book)), new address[](0), new IAssetBook.Grandfathered[](0)
        );
        book.setBridgeManager(address(next));
    }

    function _successorRemaps(AssetBook next, address form) internal {
        uint32[] memory networks = new uint32[](1);
        address[] memory origins = new address[](1);
        address[] memory forms = new address[](1);
        networks[0] = NET;
        origins[0] = TOKEN;
        forms[0] = form;
        vm.prank(address(next));
        bridge.setMultipleSovereignTokenAddress(networks, origins, forms, new bool[](1));
    }

    function test_ALiveFormStaysUpdatableAfterASuccessorTakesTheBridge() public {
        _named();
        _handOver();
        factory.updateMetadata(NET, TOKEN, "Tether", "USDT", "https://x/", bytes32(0), false);
        factory.updateMetadataUri(NET, TOKEN, "https://y/");
        _assert(CPI.updates() == 2, "both updates went through");
    }

    function test_ARetiredFormTakesNoUpdateOnceTheSuccessorCutsItOver() public {
        _named();
        _successorRemaps(_handOver(), SUCCESSOR_FORM);
        vm.expectRevert(SplAdapterFactory.RetiredForm.selector);
        factory.updateMetadata(NET, TOKEN, "Tether", "USDT", "", bytes32(0), false);
        vm.expectRevert(SplAdapterFactory.RetiredForm.selector);
        factory.updateMetadataUri(NET, TOKEN, "https://x/");
        _assert(CPI.updates() == 0, "nothing was updated");
    }

    function test_TheEthAdapterStaysUpdatableWhileItIsTheWethAndNotOnceItIsReplaced() public {
        address eth = _setupEth(SALT);
        _primeEth();
        factory.metadataEth(_pa, _pb);
        AssetBook next = _handOver();
        factory.updateMetadataUri(0, address(0), "https://x/");
        _assert(CPI.updates() == 1, "the live ETH form updates");
        vm.prank(address(next));
        bridge.setSovereignWETHAddress(SUCCESSOR_FORM, false);
        vm.expectRevert(SplAdapterFactory.RetiredForm.selector);
        factory.updateMetadataUri(0, address(0), "https://y/");
        _assert(CPI.updates() == 1 && SplAdapter(eth).metadataCreated(), "the retired form took nothing");
    }

    function test_AStrangerCanNotNameARetiredFormButTheOwnerCan() public {
        factory.setUriBase("https://solgate.example/t/");
        _claimed(TOKEN);
        SplAdapter adapter = SplAdapter(_ownerSetup(TOKEN));
        _prime(NET, TOKEN);
        _successorRemaps(_handOver(), SUCCESSOR_FORM);
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.RetiredForm.selector);
        factory.metadata(NET, TOKEN, _pa, _pb);
        _assert(!adapter.metadataCreated(), "a stranger named nothing");
        _assert(factory.metadata(NET, TOKEN, _pa, _pb) == address(adapter), "the owner names it");
    }

    function test_TheWethHandoffWindowRefusesUpdatesOfTheEthAdapterUntilItIsTheWethAgain() public {
        address eth = _setupEth(SALT);
        _primeEth();
        factory.metadataEth(_pa, _pb);
        vm.prank(address(book));
        bridge.setSovereignWETHAddress(SUCCESSOR_FORM, false);
        vm.expectRevert(SplAdapterFactory.RetiredForm.selector);
        factory.updateMetadataUri(0, address(0), "https://x/");
        vm.prank(address(book));
        bridge.setSovereignWETHAddress(eth, false);
        factory.updateMetadataUri(0, address(0), "https://x/");
        _assert(CPI.updates() == 1, "updatable again once the slot returns");
    }

    function test_TheRefuserClosesATokensOpenPathAndNothingElse() public {
        _verifyOrigin(TOKEN, "Tether USD", "USDT", 6);
        vm.prank(BOB);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        bytes32 cleared = factory.CLEARED();
        vm.prank(REFUSER);
        factory.clearVerified(NET, TOKEN);
        _assert(_verified() == cleared && factory.pending(_key(TOKEN)) == address(0), "closed, the setup dropped");
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(REFUSER);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.verifyOrigin(NET, TOKEN, "Tether USD", "USDT", 6);
    }

    // ===== the adapter: immutables, views and the update door =====

    function test_TheAdapterKnowsItsMintAndItsPdaAtConstruction() public {
        MockHelper h = MockHelper(HELPER_PROGRAM);
        SplAdapter a = new SplAdapter(address(bridge), address(book), "Tether USD", "USDT", 6, 6, SALT);
        _assert(a.mintId() == h.pda_with_salt(address(a), SALT), "the mint id");
        _assert(a.pdaAuthority() == h.pda(address(a)), "the authority");
        _assert(!a.mintCreated(), "nothing created yet");
        uint64 rent = factory.mintRentLamports();
        a.createMint(rent);
        _assert(a.mintCreated(), "created");
        (bytes32 id, string memory n, string memory s, uint8 d, uint8 m) = a.values();
        _assert(id == a.mintId() && _eq(n, "Tether USD") && _eq(s, "USDT") && d == 6 && m == 6, "values");
        (address by, address onBridge, bytes32 mintId_) = a.origin();
        _assert(by == address(this) && onBridge == address(bridge) && mintId_ == a.mintId(), "origin");
        vm.expectRevert(SplAdapter.AlreadySet.selector);
        a.createMint(rent);
    }

    function test_TheAdapterTakesAnUpdateOnlyFromTheFactoryOnlyAfterMetadataAndOnlyAnUpdateInstruction() public {
        SplAdapter a = new SplAdapter(address(bridge), address(book), "Tether USD", "USDT", 6, 6, SALT);
        a.createMint(factory.mintRentLamports());
        vm.prank(ALICE);
        vm.expectRevert(SplAdapter.OnlyFactory.selector);
        a.updateMetadata(hex"0f01");
        vm.expectRevert(SplAdapter.MetadataNotCreated.selector);
        a.updateMetadata(hex"0f01");
    }

    function test_TheAdapterRefusesAnythingButAnUpdateInstructionOnceTheMetadataExists() public {
        SplAdapter a = new SplAdapter(address(bridge), address(book), "Tether USD", "USDT", 6, 6, SALT);
        a.createMint(factory.mintRentLamports());
        a.createMetadata(
            factory.metadataRentLamports(),
            MplMetadata.adapterMetadataPda(a.mintId()),
            MplMetadata.createData("Tether USD (Rome)", "USDT", "", true)
        );
        vm.expectRevert(SplAdapter.NotAnUpdateInstruction.selector);
        a.updateMetadata("");
        // CreateMetadataAccountV3 is variant 33, Update is 50.
        vm.expectRevert(SplAdapter.NotAnUpdateInstruction.selector);
        a.updateMetadata(hex"21");
        vm.expectRevert(SplAdapter.NotAnUpdateInstruction.selector);
        a.updateMetadata(hex"32");
        _assert(CPI.updates() == 0, "a refused instruction left a trace");
        a.updateMetadata(
            MplMetadata.updateData(
                MplMetadata.wrapName("Tether USD"), MplMetadata.wrapSymbol("USDT"), "", bytes32(0), false
            )
        );
        _assert(CPI.updates() == 1, "the update instruction passes");
    }

    function test_AdapterInfoIsWhatTheBookReadsOnMap() public {
        _claimed(TOKEN);
        (bool made, bytes32 key) = factory.adapterInfo(address(0xBEEF));
        _assert(!made && key == bytes32(0), "an unknown address");
        address prepared = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        (made, key) = factory.adapterInfo(prepared);
        _assert(!made && key == bytes32(0), "prepared, not finished");
        _ownerDo(address(factory), _finishData(NET, TOKEN, prepared, "Tether USD", "USDT", 6, 6, false));
        (made, key) = factory.adapterInfo(prepared);
        _assert(made && key == _key(TOKEN), "finished for its key");
    }
}
