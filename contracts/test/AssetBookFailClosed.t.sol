// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {IMintReader} from "../src/interfaces/IMintReader.sol";
import {AssetBook, IMintReaderRaw} from "../src/AssetBook.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {MintBytes} from "./MintBytes.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockWrapper, MockE1} from "./mocks/RomeMocks.sol";

/// @dev A reader that answers what it is told, with the enums as raw numbers: a later reader's values the book has no name for.
contract RawReader {
    uint8 internal cls;
    uint8 internal reason;
    uint8 internal source;
    string internal name;
    string internal symbol;

    function set(uint8 cls_, uint8 reason_, uint8 source_, string memory name_, string memory symbol_) external {
        (cls, reason, source, name, symbol) = (cls_, reason_, source_, name_, symbol_);
    }

    function inspect(bytes32)
        external
        view
        returns (IMintReaderRaw.Info memory info, uint8, uint8, IMintReaderRaw.Name memory nm)
    {
        nm = IMintReaderRaw.Name(source, name, symbol, bytes32(0));
        return (info, cls, reason, nm);
    }
}

/// @dev A namer that answers until it is told to turn hostile.
contract HostileNamer {
    mapping(bytes32 => address) internal _wrapper;
    bool public hostile;

    function set(bytes32 mint, address w) external {
        _wrapper[mint] = w;
    }

    function turn() external {
        hostile = true;
    }

    function token_by_mint(bytes32 mint) external view returns (address) {
        require(!hostile, "hostile");
        return _wrapper[mint];
    }

    function wrapper_kind_by_mint(bytes32) external view returns (uint8) {
        require(!hostile, "hostile");
        return 1;
    }
}

// Book tolerance of a later reader's values, the list of namers, the strict-names switch, delegated issuer-route
// setters and `openCanonical`. The suite's owner is this contract; the timelock's own rules are in AssetBook.t.sol.
contract AssetBookFailClosedTest is AssetModelBase {
    bytes32 internal constant MINT = keccak256("a solana mint");
    bytes32 internal constant MINT2 = keccak256("another solana mint");
    bytes32 internal constant AUTH = keccak256("mint authority");
    string internal constant SYM = "BONK";

    function _owner() internal view override returns (address) {
        return address(this);
    }

    function _mint(bytes32 mint, string memory name) internal {
        CPI.setAccount(mint, MintBytes.CLASSIC_PROGRAM, MintBytes.base(AUTH, 1, 6, 0));
        CPI.setAccount(
            MplMetadataRef.metadataPda(mint),
            0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946,
            MintBytes.metaplex(AUTH, mint, name, SYM)
        );
    }

    function _wrapIn(MockE1 e1, bytes32 mint, string memory name, uint8 kind) internal returns (address wrapper) {
        wrapper = address(new MockWrapper(mint, name, SYM, 6));
        e1.forceToken(mint, wrapper, kind);
    }

    function _cls(bytes32 mint) internal view returns (IMintReader.MintClass) {
        return book.recorded(mint).cls;
    }

    // ===== values a later reader adds =====

    function test_AnUnknownClassFailsClosedToSolanaAndRomeOnly() public {
        RawReader raw = new RawReader();
        book.setMintReader(address(raw));
        _wrapIn(rome, MINT, "Bonk (Rome)", 1);
        raw.set(7, 0, 2, "Bonk", SYM);
        book.record(MINT);
        _assert(_cls(MINT) == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "recorded, not listed");
    }

    function test_AnUnknownReasonGetsNoSpecialCase() public {
        RawReader raw = new RawReader();
        book.setMintReader(address(raw));
        _wrapIn(rome, MINT, "Bonk (Rome)", 1);
        raw.set(0, 99, 2, "Bonk", SYM);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "an unknown reason with a copied-out class is listed");
        raw.set(1, 99, 2, "Bonk", SYM);
        book.record(MINT);
        _assert(_cls(MINT) == IMintReader.MintClass.SolanaAndRomeOnly, "and a lower class stands");
    }

    function test_AnUnknownNameSourceCountsAsAReadableName() public {
        RawReader raw = new RawReader();
        book.setMintReader(address(raw));
        _wrapIn(rome, MINT, "Bonk (Rome)", 1);
        raw.set(0, 0, 9, "Bonk", SYM);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "a source the book never heard of names the mint");
        // None and ExternalPointer still do not.
        _wrapIn(rome, MINT2, "Bonk (Rome)", 1);
        raw.set(0, 0, 0, "Bonk", SYM);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.NameUnavailable.selector, uint8(0)));
        book.record(MINT2);
        raw.set(0, 0, 3, "Bonk", SYM);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.NameUnavailable.selector, uint8(3)));
        book.record(MINT2);
    }

    function test_AnUnknownClassOnARefreshLowersARecordedMint() public {
        RawReader raw = new RawReader();
        book.setMintReader(address(raw));
        _wrapIn(rome, MINT, "Bonk (Rome)", 1);
        raw.set(0, 0, 2, "Bonk", SYM);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "listed");
        raw.set(200, 0, 2, "Bonk", SYM);
        book.record(MINT);
        _assert(!book.copiedOut(MINT) && _cls(MINT) == IMintReader.MintClass.SolanaAndRomeOnly, "lowered");
    }

    // ===== the list of namers =====

    function test_E1IsTheFirstNamerAndCarriesOnlyTheCachedKind() public view {
        _assert(book.namers(0) == address(rome), "E1 first");
        _assert(book.namerKinds(address(rome)) == uint32(1) << 1, "the cached kind only");
        _assert(book.MAX_NAMERS() == 4, "at most four");
    }

    function test_AnE1WrapperIsNeverDisplacedByALaterNamer() public {
        MockE1 second = new MockE1();
        book.setNamer(address(second), 2);
        _mint(MINT, "Bonk");
        address first = _wrapIn(rome, MINT, "Bonk (Rome)", 1);
        _wrapIn(second, MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.romeToken(MINT) == first && book.recorded(MINT).namer == address(rome), "E1's wrapper");
    }

    function test_AWrapperOfAListedNamerIsRecordedWithItsNamerAndItsKindMask() public {
        MockE1 second = new MockE1();
        _mint(MINT, "Bonk");
        address w = _wrapIn(second, MINT, "Bonk (Rome)", 2);
        vm.expectRevert(AssetBook.NoWrapper.selector);
        book.record(MINT);
        // Listed for kind 2 only: the kind-2 wrapper carries the mint out.
        book.setNamer(address(second), uint32(1) << 2);
        book.record(MINT);
        _assert(book.romeToken(MINT) == w && book.recorded(MINT).namer == address(second), "the second namer's wrapper");
        _assert(book.copiedOut(MINT), "carried out by a kind its namer is listed for");
        // Listed for kind 1 only: the same wrapper cannot carry the mint.
        book.setNamer(address(second), uint32(1) << 1);
        book.record(MINT);
        _assert(_cls(MINT) == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "kind not listed");
    }

    function test_UnlistingANamerLowersItsTokensOnRefreshAndListingItAgainRaisesThem() public {
        _mint(MINT, "Bonk");
        _wrapIn(rome, MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "listed");
        book.setNamer(address(rome), 0);
        _assert(book.namerKinds(address(rome)) == 0, "unlisted");
        _assert(!book.copiedOut(MINT), "no longer listed as copied out before any refresh");
        book.record(MINT);
        _assert(_cls(MINT) == IMintReader.MintClass.SolanaAndRomeOnly, "lowered: the kill switch");
        _assert(
            book.recorded(MINT).wrapper == book.romeToken(MINT) && book.romeToken(MINT) != address(0),
            "the wrapper stays"
        );
        book.setNamer(address(rome), uint32(1) << 1);
        _assert(book.namers(0) == address(rome), "back in the list");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "raised again");
    }

    function test_AnUnlistedHostileNamerCannotBlockTheLowering() public {
        HostileNamer h = new HostileNamer();
        book.setNamer(address(h), 2);
        _mint(MINT, "Bonk");
        address w = address(new MockWrapper(MINT, "Bonk (Rome)", SYM, 6));
        h.set(MINT, w);
        book.record(MINT);
        _assert(book.copiedOut(MINT) && book.recorded(MINT).namer == address(h), "listed through the namer");
        book.setNamer(address(h), 0);
        h.turn();
        book.record(MINT);
        _assert(_cls(MINT) == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "lowered");
        _assert(book.romeToken(MINT) == w, "the wrapper stays");
    }

    function test_ARecordedWrapperIsReadFromItsOwnNamerAndAChangeIsRefused() public {
        MockE1 second = new MockE1();
        book.setNamer(address(second), 2);
        _mint(MINT, "Bonk");
        address w = _wrapIn(second, MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        address other = _wrapIn(second, MINT, "Bonk (Rome)", 1);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.WrapperChanged.selector, w, other));
        book.record(MINT);
        // The wrapper factory holding a wrapper later changes nothing: the recorded wrapper is sticky.
        _wrapIn(second, MINT, "Bonk (Rome)", 1);
        second.forceToken(MINT, w, 1);
        _wrapIn(rome, MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.romeToken(MINT) == w, "sticky");
    }

    function test_OnlyTheOwnerSetsNamersWithinTheLimitsAndTheOrderIsKept() public {
        MockE1 n2 = new MockE1();
        MockE1 n3 = new MockE1();
        MockE1 n4 = new MockE1();
        MockE1 n5 = new MockE1();
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.OnlyOwner.selector);
        book.setNamer(address(n2), 2);
        vm.prank(REFUSER);
        vm.expectRevert(AssetBook.OnlyOwner.selector);
        book.setNamer(address(n2), 2);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        book.setNamer(address(0), 2);
        vm.expectRevert(AssetBook.NotAContract.selector);
        book.setNamer(address(0xBEEF), 2);
        book.setNamer(address(n2), 2);
        book.setNamer(address(n3), 2);
        book.setNamer(address(n4), 2);
        vm.expectRevert(AssetBook.TooManyNamers.selector);
        book.setNamer(address(n5), 2);
        // A listed namer's kinds change in place and take no slot.
        book.setNamer(address(n3), 6);
        _assert(book.namerKinds(address(n3)) == 6, "changed in place");
        // Removal keeps the order of the others.
        book.setNamer(address(n2), 0);
        _assert(
            book.namers(0) == address(rome) && book.namers(1) == address(n3) && book.namers(2) == address(n4), "order"
        );
        vm.expectRevert();
        book.namers(3);
        book.setNamer(address(n5), 2);
        _assert(book.namers(3) == address(n5), "a new namer goes last");
        // Removing a namer that is not listed does nothing.
        vm.recordLogs();
        book.setNamer(address(n2), 0);
        _assert(vm.getRecordedLogs().length == 0, "no event");
    }

    function test_ANamerLaterInTheListIsAskedOnlyWhenTheEarlierOnesHoldNothing() public {
        MockE1 second = new MockE1();
        MockE1 third = new MockE1();
        book.setNamer(address(second), 2);
        book.setNamer(address(third), 2);
        _mint(MINT, "Bonk");
        address w = _wrapIn(third, MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.romeToken(MINT) == w && book.recorded(MINT).namer == address(third), "the third");
        _mint(MINT2, "Bonk");
        address w2 = _wrapIn(second, MINT2, "Bonk (Rome)", 1);
        _wrapIn(third, MINT2, "Bonk (Rome)", 1);
        book.record(MINT2);
        _assert(book.romeToken(MINT2) == w2, "the earlier namer wins");
    }

    // ===== the strict-names switch in the book =====

    function _ignorableMint(bytes32 mint) internal returns (string memory name) {
        name = string(abi.encodePacked("Bo", hex"cd8f", "nk"));
        _mint(mint, name);
        _wrapIn(rome, mint, string.concat(name, " (Rome)"), 1);
    }

    function test_StrictNamesDefaultsOnAndOnlyTheOwnerSwitchesIt() public {
        _assert(book.strictNames(), "ON");
        vm.prank(REFUSER);
        vm.expectRevert(AssetBook.OnlyOwner.selector);
        book.setStrictNames(false);
        vm.recordLogs();
        book.setStrictNames(false);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 1 && logs[0].topics[0] == keccak256("StrictNamesSet(bool)"), "event");
        _assert(!book.strictNames(), "OFF");
    }

    function test_AStrictBookRefusesADefaultIgnorableNameAndANonStrictBookRecordsIt() public {
        _ignorableMint(MINT);
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(MINT);
        book.setStrictNames(false);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "listed once the switch is off");
        // Back ON: a refresh lowers it.
        book.setStrictNames(true);
        book.record(MINT);
        _assert(_cls(MINT) == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "lowered");
    }

    function test_ANonStrictBookKeepsE1sFloor() public {
        book.setStrictNames(false);
        string memory name = string(abi.encodePacked("Bo", hex"e2808b", "nk")); // U+200B, Cf
        _mint(MINT, name);
        _wrapIn(rome, MINT, "Bonk (Rome)", 1);
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(MINT);
        _mint(MINT2, "NO_NAME");
        _wrapIn(rome, MINT2, "NO_NAME (Rome)", 1);
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(MINT2);
    }

    // ===== delegated issuer-route setters =====

    bytes32 internal constant SOL_MINT = keccak256("the issuer's mint");
    address internal constant SETTER = address(0x5E77E8);
    address internal constant SETTER2 = address(0x5E77E9);

    function _statement(address token, uint64 nonce) internal view returns (IAssetBook.IssuerStatement memory) {
        return
            IAssetBook.IssuerStatement(NET, 1, token, SOL_MINT, 3, bytes32(0), nonce, uint64(block.timestamp + 1 days));
    }

    function test_OnlyTheOwnerListsRouteSettersAndNoneIsListedAtLaunch() public {
        _assert(!book.isRouteSetter(SETTER), "none at launch");
        vm.prank(REFUSER);
        vm.expectRevert(AssetBook.OnlyOwner.selector);
        book.setRouteSetter(SETTER, true);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        book.setRouteSetter(address(0), true);
        book.setRouteSetter(SETTER, true);
        _assert(book.isRouteSetter(SETTER), "listed");
        book.setRouteSetter(SETTER, false);
        _assert(!book.isRouteSetter(SETTER), "unlisted");
    }

    function test_ASetterAddsAnIssuerRouteWithDelegatedEvidenceAndItBlocksTheOrigin() public {
        book.setRouteSetter(SETTER, true);
        vm.prank(SETTER);
        book.setIssuerRouteBy(_statement(TOKEN, 1), keccak256("the proof"), "issuer route", "https://i.example");
        IAssetBook.Route memory r = book.routeOf(_key(TOKEN));
        _assert(
            r.kind == IAssetBook.RouteKind.Issuer && r.evidence == IAssetBook.EvidenceKind.Delegated, "an issuer route"
        );
        _assert(r.evidenceHash == keccak256("the proof") && r.solanaMint == SOL_MINT && r.nonce == 1, "the statement");
        _assert(r.evmSigner == address(0) && r.solanaSigner == bytes32(0), "no signer of its own");
        _assert(book.mintBlocked(SOL_MINT), "the mint is blocked");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.Issuer));
        book.checkRoute(_key(TOKEN));
        // The owner reopens it; the mint stays blocked until unblocked.
        book.openOrigin(NET, TOKEN);
        book.checkRoute(_key(TOKEN));
    }

    function test_ANonSetterIsRefusedAndTheOwnerAndTheRefuserAreNotSettersToo() public {
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.NotRouteSetter.selector);
        book.setIssuerRouteBy(_statement(TOKEN, 1), keccak256("p"), "r", "u");
        vm.expectRevert(AssetBook.NotRouteSetter.selector);
        book.setIssuerRouteBy(_statement(TOKEN, 1), keccak256("p"), "r", "u");
        vm.prank(REFUSER);
        vm.expectRevert(AssetBook.NotRouteSetter.selector);
        book.setIssuerRouteBy(_statement(TOKEN, 1), keccak256("p"), "r", "u");
        book.setRouteSetter(SETTER, true);
        book.setRouteSetter(SETTER, false);
        vm.prank(SETTER);
        vm.expectRevert(AssetBook.NotRouteSetter.selector);
        book.setIssuerRouteBy(_statement(TOKEN, 1), keccak256("p"), "r", "u");
    }

    function test_NoncesAreKeyedBySetter() public {
        book.setRouteSetter(SETTER, true);
        book.setRouteSetter(SETTER2, true);
        vm.prank(SETTER);
        book.setIssuerRouteBy(_statement(TOKEN, 5), keccak256("p"), "r", "u");
        vm.prank(SETTER);
        vm.expectRevert(AssetBook.NonceUsed.selector);
        book.setIssuerRouteBy(_statement(TOKEN2, 5), keccak256("p"), "r", "u");
        vm.prank(SETTER2);
        book.setIssuerRouteBy(_statement(TOKEN2, 5), keccak256("p"), "r", "u");
    }

    function test_ASetterNeverTouchesAnOriginThatHasACanonicalAdapterNorTheGasKey() public {
        book.setRouteSetter(SETTER, true);
        _claimed(TOKEN);
        address adapter = _ownerSetup(TOKEN);
        vm.prank(SETTER);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.HasCanonical.selector, adapter));
        book.setIssuerRouteBy(_statement(TOKEN, 1), keccak256("p"), "r", "u");
        IAssetBook.IssuerStatement memory gas = _statement(GAS_TOKEN, 1);
        gas.originNetwork = GAS_NET;
        vm.prank(SETTER);
        vm.expectRevert(AssetBook.GasKey.selector);
        book.setIssuerRouteBy(gas, keccak256("p"), "r", "u");
        IAssetBook.IssuerStatement memory expired = _statement(TOKEN2, 1);
        expired.expiry = uint64(block.timestamp - 1);
        vm.prank(SETTER);
        vm.expectRevert(AssetBook.StatementExpired.selector);
        book.setIssuerRouteBy(expired, keccak256("p"), "r", "u");
        IAssetBook.IssuerStatement memory empty = _statement(address(0), 1);
        vm.prank(SETTER);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        book.setIssuerRouteBy(empty, keccak256("p"), "r", "u");
    }

    function test_ASetterActsOnlyOnAnOpenRoute() public {
        book.setRouteSetter(SETTER, true);
        // A refusal is not replaced.
        book.refuseOrigin(NET, TOKEN, bytes32(0), "refused", "https://r.example");
        vm.prank(SETTER);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.NotCarried));
        book.setIssuerRouteBy(_statement(TOKEN, 1), keccak256("p"), "r", "u");
        // An owner's issuer route is not replaced.
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.Ed25519Hash, address(0), "", bytes32(0), keccak256("e"));
        book.addIssuerRoute(_statement(TOKEN2, 1), ev, "owner route", "u");
        vm.prank(SETTER);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.Issuer));
        book.setIssuerRouteBy(_statement(TOKEN2, 2), keccak256("p"), "r", "u");
        // Nor its own earlier route.
        address token3 = address(0x7073);
        vm.prank(SETTER);
        book.setIssuerRouteBy(_statement(token3, 3), keccak256("p"), "r", "u");
        vm.prank(SETTER);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.Issuer));
        book.setIssuerRouteBy(_statement(token3, 4), keccak256("p"), "r", "u");
        // The owner reopens the origin: the setter may act again.
        book.openOrigin(NET, token3);
        vm.prank(SETTER);
        book.setIssuerRouteBy(_statement(token3, 5), keccak256("p"), "r", "u");
    }

    function test_ASetterNeverStopsAMintThatHasARecordedWrapper() public {
        book.setRouteSetter(SETTER, true);
        address wrapper = _wrapIn(rome, SOL_MINT, "Bonk (Rome)", 1);
        RawReader raw = new RawReader();
        book.setMintReader(address(raw));
        raw.set(0, 0, 2, "Bonk", SYM);
        book.record(SOL_MINT);
        _assert(book.copiedOut(SOL_MINT), "listed");
        vm.prank(SETTER);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.MintHasWrapper.selector, wrapper));
        book.setIssuerRouteBy(_statement(TOKEN, 1), keccak256("p"), "r", "u");
        _assert(!book.mintBlocked(SOL_MINT) && book.copiedOut(SOL_MINT), "still listed, not blocked");
        _assert(book.routeOf(_key(TOKEN)).kind == IAssetBook.RouteKind.Open, "the route is untouched");
        // The owner's evidence path is unchanged.
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.Ed25519Hash, address(0), "", bytes32(0), keccak256("e"));
        book.addIssuerRoute(_statement(TOKEN, 2), ev, "owner route", "u");
        _assert(book.mintBlocked(SOL_MINT), "the owner may block it");
    }

    function test_ADelegatedRouteHasNoIssuerWhoCouldRevokeItAndTheOwnersEvidencePathRefusesTheKind() public {
        book.setRouteSetter(SETTER, true);
        vm.prank(SETTER);
        book.setIssuerRouteBy(_statement(TOKEN, 1), keccak256("p"), "r", "u");
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.NotTheIssuer.selector);
        book.revokeByIssuer(NET, TOKEN);
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.Delegated, address(0), "", bytes32(0), bytes32(0));
        vm.expectRevert(AssetBook.BadEvidence.selector);
        book.addIssuerRoute(_statement(TOKEN2, 1), ev, "r", "u");
    }

    // ===== openCanonical =====

    function test_OpenCanonicalIsTheRouteCheckThenTheCanonicalAdapter() public {
        bytes32 key = _key(TOKEN);
        _assert(book.openCanonical(key) == address(0), "an open origin with no adapter");
        _claimed(TOKEN);
        address adapter = _ownerSetup(TOKEN);
        _assert(book.openCanonical(key) == adapter, "the canonical adapter");
        book.refuseOrigin(NET, TOKEN, bytes32(0), "r", "u");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.NotCarried));
        book.openCanonical(key);
        vm.expectRevert(AssetBook.GasKey.selector);
        book.openCanonical(keccak256(abi.encodePacked(GAS_NET, GAS_TOKEN)));
    }
}
