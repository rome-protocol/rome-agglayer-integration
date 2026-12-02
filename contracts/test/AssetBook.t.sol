// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {IMintReader} from "../src/interfaces/IMintReader.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {MintBytes} from "./MintBytes.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockWrapper} from "./mocks/RomeMocks.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

/// @dev An ERC-1271 account: it accepts one digest.
contract Account1271 {
    bytes32 public okDigest;

    constructor(bytes32 d) {
        okDigest = d;
    }

    function isValidSignature(bytes32 digest, bytes calldata) external view returns (bytes4) {
        return digest == okDigest ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

/// @dev A contract the owner lists as a writer, and which says what it likes about adapters: the book must not trust it
/// further than the adapter's own answers.
contract LyingWriter {
    bytes32 public key;

    function set(bytes32 k) external {
        key = k;
    }

    function adapterInfo(address) external view returns (bool, bytes32) {
        return (true, key);
    }

    /// @dev A genuine adapter whose factory is this contract: it passes the book's look at the adapter itself.
    function makeAdapter(address bridge, address book_, uint8 originDecimals, uint8 splDecimals)
        external
        returns (address)
    {
        return address(new SplAdapter(bridge, book_, "Ether", "ETH", originDecimals, splDecimals, keccak256("lying")));
    }

    function map(IAssetBook book, uint32 n, address t, address adapter, bool cutover) external {
        book.map(n, t, adapter, cutover);
    }

    function setWeth(IAssetBook book, address adapter) external {
        book.setWeth(adapter);
    }
}

// The asset book and its invariants: who may write, what the refuser
// may and may not do, the timelock's delay, the bridge-manager role, the rules of a remap, the gas key, `record` and
// the issuer routes with their evidence. The book is driven through the real TimelockController and a listed factory.
contract AssetBookTest is AssetModelBase {
    bytes32 internal constant MINT = keccak256("a solana mint");
    bytes32 internal constant MINT2 = keccak256("another solana mint");
    bytes32 internal constant AUTH = keccak256("mint authority");
    bytes32 internal constant ISSUER_SOL = keccak256("the issuer's solana key");
    uint256 internal constant ISSUER_PK = 0xA11CE5;
    uint256 internal constant ORIGIN_CHAIN_ID = 11155111;

    bytes32 internal constant EIP712_DOMAIN =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant ROUTE_TYPE = keccak256(
        "IssuerRoute(uint32 originNetwork,uint256 originChainId,address originToken,bytes32 solanaMint,uint8 transport,bytes32 gatewaysHash,uint64 nonce,uint64 expiry)"
    );

    // ===== deploy: what the book holds at birth =====

    function test_TheBookIsReadBackAfterDeploy() public view {
        _assert(book.owner() == address(timelock), "the owner is the timelock");
        _assert(book.refuser() == REFUSER, "the refuser");
        _assert(book.homeNetwork() == HOME && book.isHomeChain(), "home");
        _assert(book.predecessor() == address(0), "the first book");
        _assert(book.gasNetwork() == GAS_NET && book.gasToken() == GAS_TOKEN, "the gas key");
        _assert(book.bridge() == address(bridge) && book.romeSplFactory() == address(rome), "bridge and Rome's factory");
        _assert(address(book.mintReader()) == address(reader), "the reader");
        _assert(book.isWriter(address(factory)), "the factory is a writer");
        _assert(bridge.bridgeManager() == address(book), "the book holds the bridge-manager role");
        _assert(timelock.getMinDelay() == DELAY, "the delay");
        _assert(
            book.grandfatherHash() == keccak256(abi.encode(new IAssetBook.Grandfathered[](0))), "the empty list hashes"
        );
    }

    function test_TheGrandfatherListIsFixedAtDeployItsHashIsPublishedAndItHasNoSetter() public {
        IAssetBook.Grandfathered[] memory list = new IAssetBook.Grandfathered[](2);
        list[0] = IAssetBook.Grandfathered(HOME, MINT, address(0x1111));
        list[1] = IAssetBook.Grandfathered(HOME, MINT2, address(0x2222));
        legacy.forceToken(MINT, address(0x1111), 1);
        legacy.forceToken(MINT2, address(0x2222), 1);
        _e1Carries(list);
        AssetBook b = new AssetBook(_config(address(bridge), address(timelock), address(0)), new address[](0), list);
        _assert(b.grandfathered(MINT) == address(0x1111) && b.grandfathered(MINT2) == address(0x2222), "the list");
        _assert(b.grandfatherHash() == keccak256(abi.encode(list)), "the hash of the list as deployed");
        // No function adds or removes an entry: the only writer of the mapping is the constructor.
        (bool ok,) = address(b).call(abi.encodeWithSignature("setGrandfathered(bytes32,address)", MINT, address(1)));
        _assert(!ok, "no setter");
    }

    function test_AGrandfatherListThatIsOffTheHomeNetworkEmptyOrRepeatedIsRefused() public {
        IAssetBook.Config memory c = _config(address(bridge), address(timelock), address(0));
        IAssetBook.Grandfathered[] memory list = new IAssetBook.Grandfathered[](1);
        list[0] = IAssetBook.Grandfathered(HOME + 1, MINT, address(0x1111));
        vm.expectRevert(AssetBook.BadGrandfatherList.selector);
        new AssetBook(c, new address[](0), list);
        list[0] = IAssetBook.Grandfathered(HOME, bytes32(0), address(0x1111));
        vm.expectRevert(AssetBook.BadGrandfatherList.selector);
        new AssetBook(c, new address[](0), list);
        list[0] = IAssetBook.Grandfathered(HOME, MINT, address(0));
        vm.expectRevert(AssetBook.BadGrandfatherList.selector);
        new AssetBook(c, new address[](0), list);
        list = new IAssetBook.Grandfathered[](2);
        list[0] = IAssetBook.Grandfathered(HOME, MINT, address(0x1111));
        list[1] = IAssetBook.Grandfathered(HOME, MINT, address(0x2222));
        legacy.forceToken(MINT, address(0x1111), 1);
        _e1Carries(list);
        vm.expectRevert(AssetBook.BadGrandfatherList.selector);
        new AssetBook(c, new address[](0), list);
    }

    function test_AGrandfatheredWrapperTheLegacyFactoryDoesNotHoldIsRefusedAtDeploy() public {
        IAssetBook.Config memory c = _config(address(bridge), address(timelock), address(0));
        IAssetBook.Grandfathered[] memory list = new IAssetBook.Grandfathered[](1);
        list[0] = IAssetBook.Grandfathered(HOME, MINT, address(0x1111));
        _e1Carries(list);
        vm.expectRevert(AssetBook.BadGrandfatherList.selector);
        new AssetBook(c, new address[](0), list);
        legacy.forceToken(MINT, address(0x3333), 1);
        vm.expectRevert(AssetBook.BadGrandfatherList.selector);
        new AssetBook(c, new address[](0), list);
        legacy.forceToken(MINT, address(0x1111), 1);
        AssetBook b = new AssetBook(c, new address[](0), list);
        _assert(b.grandfathered(MINT) == address(0x1111), "listed once the legacy factory holds it");
    }

    function test_AListHashThatE1DoesNotCarryIsRefusedAtDeploy() public {
        IAssetBook.Config memory c = _config(address(bridge), address(timelock), address(0));
        rome.setGrandfatherHash(keccak256("another list"));
        vm.expectRevert(AssetBook.BadGrandfatherList.selector);
        new AssetBook(c, new address[](0), new IAssetBook.Grandfathered[](0));
        IAssetBook.Grandfathered[] memory list = new IAssetBook.Grandfathered[](1);
        list[0] = IAssetBook.Grandfathered(HOME, MINT, address(0x1111));
        legacy.forceToken(MINT, address(0x1111), 1);
        vm.expectRevert(AssetBook.BadGrandfatherList.selector);
        new AssetBook(c, new address[](0), list);
        _e1Carries(list);
        new AssetBook(c, new address[](0), list);
    }

    function test_TheBridgeTheReaderAndBothFactoriesNeedCodeAtDeploy() public {
        IAssetBook.Config memory c = _config(address(bridge), address(timelock), address(0));
        IAssetBook.Config memory bad = c;
        bad.bridge = address(0xB1D);
        vm.expectRevert(AssetBook.NotAContract.selector);
        new AssetBook(bad, new address[](0), new IAssetBook.Grandfathered[](0));
        bad = c;
        bad.romeSplFactory = address(0xB1E);
        vm.expectRevert(AssetBook.NotAContract.selector);
        new AssetBook(bad, new address[](0), new IAssetBook.Grandfathered[](0));
        bad = c;
        bad.legacySplFactory = address(0xB1F);
        vm.expectRevert(AssetBook.NotAContract.selector);
        new AssetBook(bad, new address[](0), new IAssetBook.Grandfathered[](0));
        bad = c;
        bad.mintReader = address(0xB20);
        vm.expectRevert(AssetBook.NotAContract.selector);
        new AssetBook(bad, new address[](0), new IAssetBook.Grandfathered[](0));
    }

    function test_TheBookRefusesZeroAddressesAtDeploy() public {
        IAssetBook.Config memory c = _config(address(bridge), address(timelock), address(0));
        IAssetBook.Config memory bad = c;
        bad.bridge = address(0);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        new AssetBook(bad, new address[](0), new IAssetBook.Grandfathered[](0));
        bad = c;
        bad.timelock = address(0);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        new AssetBook(bad, new address[](0), new IAssetBook.Grandfathered[](0));
        bad = c;
        bad.refuser = address(0);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        new AssetBook(bad, new address[](0), new IAssetBook.Grandfathered[](0));
        bad = c;
        bad.gasToken = address(0);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        new AssetBook(bad, new address[](0), new IAssetBook.Grandfathered[](0));
        address[] memory writers = new address[](1);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        new AssetBook(c, writers, new IAssetBook.Grandfathered[](0));
    }

    // ===== the timelock: the delay is enforced =====

    function test_ARouteAWriterAndARemapGoOnlyThroughTheTimelockWithItsDelay() public {
        bytes memory setWriter = abi.encodeCall(book.setWriter, (address(0xBEEF), true));
        // Direct calls are refused, from the admin too: the owner is the timelock.
        vm.prank(ADMIN);
        vm.expectRevert(AssetBook.OnlyOwner.selector);
        book.setWriter(address(0xBEEF), true);
        // Scheduled but not yet ripe: execution reverts, and nothing changed.
        vm.prank(ADMIN);
        timelock.schedule(address(book), 0, setWriter, bytes32(0), bytes32(uint256(77)), DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY - 1);
        vm.prank(ADMIN);
        vm.expectRevert();
        timelock.execute(address(book), 0, setWriter, bytes32(0), bytes32(uint256(77)));
        _assert(!book.isWriter(address(0xBEEF)), "not yet");
        // A shorter delay than the minimum cannot be scheduled.
        vm.prank(ADMIN);
        vm.expectRevert();
        timelock.schedule(address(book), 0, setWriter, bytes32(0), bytes32(uint256(78)), DELAY - 1);
        // A stranger cannot propose or execute.
        vm.prank(ALICE);
        vm.expectRevert();
        timelock.schedule(address(book), 0, setWriter, bytes32(0), bytes32(uint256(79)), DELAY);
        // After the delay the admin executes.
        vm.warp(vm.getBlockTimestamp() + 1);
        vm.prank(ADMIN);
        timelock.execute(address(book), 0, setWriter, bytes32(0), bytes32(uint256(77)));
        _assert(book.isWriter(address(0xBEEF)), "after the delay");
    }

    function test_TheRefuserCannotProposeToTheTimelockAndTheAdminCanCancel() public {
        bytes memory data = abi.encodeCall(book.setWriter, (address(0xBEEF), true));
        vm.prank(REFUSER);
        vm.expectRevert();
        timelock.schedule(address(book), 0, data, bytes32(0), bytes32(uint256(5)), DELAY);
        vm.prank(ADMIN);
        timelock.schedule(address(book), 0, data, bytes32(0), bytes32(uint256(6)), DELAY);
        bytes32 id = keccak256(abi.encode(address(book), uint256(0), data, bytes32(0), bytes32(uint256(6))));
        vm.prank(ADMIN);
        timelock.cancel(id);
        vm.warp(vm.getBlockTimestamp() + DELAY);
        vm.prank(ADMIN);
        vm.expectRevert();
        timelock.execute(address(book), 0, data, bytes32(0), bytes32(uint256(6)));
    }

    // ===== who may do what =====

    function _ownerCalls() internal view returns (bytes[] memory calls) {
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 365 days), keccak256("o"));
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.Ed25519Hash, address(0), "", bytes32(0), keccak256("e"));
        calls = new bytes[](7);
        calls[0] = abi.encodeCall(book.setWriter, (address(0xBEEF), true));
        calls[1] = abi.encodeCall(book.setRefuser, (address(0xBEEF)));
        calls[2] = abi.encodeCall(book.openOrigin, (NET, TOKEN));
        calls[3] = abi.encodeCall(book.unblockMint, (MINT));
        calls[4] = abi.encodeCall(book.addIssuerRoute, (s, ev, "r", "u"));
        calls[5] = abi.encodeCall(book.removeLegacy, (address(0xCAFE)));
        calls[6] = abi.encodeCall(book.setBridgeManager, (address(0xCAFE)));
    }

    function test_OnlyTheTimelockHoldsTheOwnersPowersNotTheAdminNotAStrangerNotTheRefuser() public {
        bytes[] memory calls = _ownerCalls();
        address[3] memory callers = [ADMIN, ALICE, REFUSER];
        for (uint256 i = 0; i < calls.length; i++) {
            for (uint256 j = 0; j < callers.length; j++) {
                vm.prank(callers[j]);
                (bool ok, bytes memory ret) = address(book).call(calls[i]);
                _assert(!ok, "an owner's power was open to a caller who is not the owner");
                _assert(bytes4(ret) == AssetBook.OnlyOwner.selector, "refused as not the owner");
            }
        }
    }

    function test_TheRefuserCanRefuseAnOriginAndAMintAndNothingElse() public {
        vm.prank(REFUSER);
        book.refuseOrigin(NET, TOKEN, MINT, "issuer-native", "https://issuer.example");
        _assert(book.routeOf(_key(TOKEN)).kind == IAssetBook.RouteKind.NotCarried, "refused");
        _assert(book.mintBlocked(MINT), "the mint it names is blocked");
        vm.prank(REFUSER);
        book.refuseMint(MINT2, "no", "u");
        _assert(book.mintBlocked(MINT2), "a mint refused");
        // A stranger can refuse nothing.
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.OnlyRefuser.selector);
        book.refuseOrigin(NET, TOKEN2, bytes32(0), "r", "u");
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.OnlyRefuser.selector);
        book.refuseMint(MINT, "r", "u");
        // Nothing of the owner's is open to the refuser (the loop above); and it cannot map, since it is no writer.
        vm.prank(REFUSER);
        vm.expectRevert(AssetBook.NotWriter.selector);
        book.map(NET, TOKEN, address(1), false);
        vm.prank(REFUSER);
        vm.expectRevert(AssetBook.NotWriter.selector);
        book.setWeth(address(1));
    }

    function test_ARefusalNeedsNoDelayAndOnlyTheTimelockLiftsIt() public {
        vm.prank(REFUSER);
        book.refuseOrigin(NET, TOKEN, MINT, "r", "u");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.NotCarried));
        book.checkRoute(_key(TOKEN));
        _exec(address(book), abi.encodeCall(book.openOrigin, (NET, TOKEN)));
        book.checkRoute(_key(TOKEN));
        // The mint it named stays blocked until the timelock unblocks it too.
        _assert(book.mintBlocked(MINT), "still blocked");
        _exec(address(book), abi.encodeCall(book.unblockMint, (MINT)));
        _assert(!book.mintBlocked(MINT), "unblocked");
    }

    // ===== routes and the gas key =====

    function test_ARouteIsOpenByDefaultAndTheGasKeyIsNeverOpen() public {
        book.checkRoute(_key(TOKEN));
        bytes32 gasKey = book.tokenKey(GAS_NET, GAS_TOKEN);
        vm.expectRevert(AssetBook.GasKey.selector);
        book.checkRoute(gasKey);
        // Not even the timelock can open it or give it an issuer route.
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 365 days), keccak256("o"));
        s.originNetwork = GAS_NET;
        s.originToken = GAS_TOKEN;
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.Ed25519Hash, address(0), "", bytes32(0), keccak256("e"));
        bytes memory data = abi.encodeCall(book.addIssuerRoute, (s, ev, "r", "u"));
        bytes32 salt = _schedule(address(book), data);
        vm.expectRevert(AssetBook.GasKey.selector);
        _execute(address(book), data, salt);
    }

    function test_TheGasKeyIsNeverMappedByAnyPath() public {
        // The factory (a writer) refuses it on the owner's path.
        bytes memory data = _finishCall(factory, GAS_NET, GAS_TOKEN, "Rome Gas", "RGP", 18, 9, SALT, false);
        bytes32 salt = _schedule(address(factory), data);
        vm.expectRevert(AssetBook.GasKey.selector);
        _execute(address(factory), data, salt);
        // A listed writer that lies about its adapters is refused at the gas key before anything else is looked at.
        LyingWriter w = new LyingWriter();
        _exec(address(book), abi.encodeCall(book.setWriter, (address(w), true)));
        vm.expectRevert(AssetBook.GasKey.selector);
        w.map(book, GAS_NET, GAS_TOKEN, address(0xAD), false);
        _assert(bridge.tokenInfoToWrappedToken(book.tokenKey(GAS_NET, GAS_TOKEN)) == address(0), "never mapped");
    }

    // ===== map: only a listed factory, only an adapter it made for that key =====

    function test_AFactoryThatIsNotListedCannotMapAnything() public {
        SplAdapterFactory other = _newFactory(address(book), address(timelock));
        bytes memory data = _finishCall(other, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        bytes32 salt = _schedule(address(other), data);
        vm.expectRevert(AssetBook.NotWriter.selector);
        _execute(address(other), data, salt);
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.NotWriter.selector);
        book.map(NET, TOKEN, address(0xAD), false);
    }

    function test_AListedWriterCannotMapAContractItsFactoryDidNotMake() public {
        LyingWriter w = new LyingWriter();
        _exec(address(book), abi.encodeCall(book.setWriter, (address(w), true)));
        w.set(_key(TOKEN));
        // A contract that is no adapter at all, an account, an adapter of the real factory made for another key, and an
        // adapter of the real factory (not the writer's own).
        address real = _ownerSetup(TOKEN2);
        address[3] memory targets = [address(0xAD), address(new DefaultErc20Mock("x", "X", 6)), real];
        for (uint256 i = 0; i < targets.length; i++) {
            vm.expectRevert();
            w.map(book, NET, TOKEN, targets[i], false);
        }
        _assert(bridge.tokenInfoToWrappedToken(_key(TOKEN)) == address(0), "nothing mapped for the key");
        // A real adapter of the real factory, for the right key, but the writer is not its factory.
        w.set(_key(TOKEN2));
        vm.expectRevert(AssetBook.NotMadeByFactory.selector);
        w.map(book, NET, TOKEN2, real, false);
    }

    function test_ThereIsNoNotMintableMappingAndNoPathToTheBridgesDeployAndRemap() public {
        address adapter = _ownerSetup(TOKEN);
        _assert(!bridge.wrappedAddressIsNotMintable(adapter), "mapped as mintable");
        bytes4 deployAndRemap = bytes4(keccak256("deployWrappedTokenAndRemap(uint32,address,bool)"));
        _assert(
            !_hasSelector(address(book).code, deployAndRemap),
            "the book's code never reaches deployWrappedTokenAndRemap"
        );
        _assert(!_hasSelector(address(factory).code, deployAndRemap), "nor does the factory's");
        (bool ok,) = address(book).call(abi.encodeWithSelector(deployAndRemap, NET, TOKEN, false));
        _assert(!ok, "the book has no such function");
        (ok,) = address(factory).call(abi.encodeWithSelector(deployAndRemap, NET, TOKEN, false));
        _assert(!ok, "nor has the factory");
        _assert(bridge.deployRemapCalls() == 0, "the bridge's deploy-and-remap was never called");
    }

    function _hasSelector(bytes memory code, bytes4 sel) internal pure returns (bool) {
        // PUSH4 <selector>
        for (uint256 i = 0; i + 4 < code.length; i++) {
            if (code[i] == 0x63 && bytes4(bytes.concat(code[i + 1], code[i + 2], code[i + 3], code[i + 4])) == sel) {
                return true;
            }
        }
        return false;
    }

    function test_ANonHomeBookRefusesToMap() public {
        bridge.setNetworkID(HOME + 1);
        vm.prank(address(factory));
        vm.expectRevert(AssetBook.NotHome.selector);
        book.map(NET, TOKEN, address(1), false);
        vm.prank(address(factory));
        vm.expectRevert(AssetBook.NotHome.selector);
        book.setWeth(address(1));
        _assert(!book.isHomeChain(), "not home");
    }

    // ===== the rule of a remap =====

    function test_ARemapIsRefusedWhileTheOldFormHasSupplyAndPassesAtZero() public {
        address a1 = _ownerSetup(TOKEN);
        _claim(TOKEN, ALICE, 1_000);
        bytes memory data = _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        bytes32 salt = _schedule(address(factory), data);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RemapWithSupply.selector, a1, 1_000));
        _execute(address(factory), data, salt);
        _assert(bridge.tokenInfoToWrappedToken(_key(TOKEN)) == a1, "still the first adapter");
        // The holder takes the supply out (a send burns it); now the remap passes.
        vm.prank(ALICE);
        bridge.bridgeAsset(a1, 1_000);
        _execute(address(factory), data, _schedule(address(factory), data));
        address a2 = factory.adapterOf(_key(TOKEN));
        _assert(a2 != a1 && bridge.tokenInfoToWrappedToken(_key(TOKEN)) == a2, "remapped");
        _assert(book.canonical(_key(TOKEN)) == a2 && book.isLegacy(a1), "the old form is legacy");
    }

    function test_AnAtomicCutoverPassesWithSupplyAndMovesNoBalance() public {
        address a1 = _ownerSetup(TOKEN);
        _claim(TOKEN, ALICE, 1_000);
        address a2 = _ownerSetupCutover(TOKEN);
        _assert(a2 != a1 && bridge.tokenInfoToWrappedToken(_key(TOKEN)) == a2, "the new form is mapped");
        _assert(
            book.isLegacy(a1) && book.canonical(_key(TOKEN)) == a2, "the old form is legacy in the same transaction"
        );
        _assert(SplAdapter(a1).circulating() == 1_000, "no balance moved");
        // A legacy holder can still migrate when it chooses.
        vm.prank(ALICE);
        bridge.migrateLegacyToken(a1, 1_000);
        _assert(SplAdapter(a2).circulating() == 1_000 && SplAdapter(a1).circulating() == 0, "migrated by the holder");
    }

    function test_ALegacyFormNeverBecomesCanonicalAgain() public {
        address a1 = _ownerSetup(TOKEN);
        _ownerSetupCutover(TOKEN);
        // Even a writer that lies cannot map the legacy adapter again.
        LyingWriter w = new LyingWriter();
        _exec(address(book), abi.encodeCall(book.setWriter, (address(w), true)));
        w.set(_key(TOKEN));
        vm.expectRevert();
        w.map(book, NET, TOKEN, a1, true);
        _assert(book.isLegacy(a1) && book.canonical(_key(TOKEN)) != a1, "still legacy");
    }

    function test_TheBridgesDefaultErc20BecomesLegacyWhateverItHolds() public {
        _claimed(TOKEN);
        address def = bridge.tokenInfoToWrappedToken(_key(TOKEN));
        DefaultErc20Mock(def).mint(ALICE, 500);
        address adapter = _ownerSetup(TOKEN);
        _assert(book.isLegacy(def) && book.canonical(_key(TOKEN)) == adapter, "the default ERC-20 is legacy");
        vm.prank(ALICE);
        bridge.migrateLegacyToken(def, 500);
        _assert(SplAdapter(adapter).circulating() == 500, "its holders migrate");
    }

    function test_LegacyRemovalIsRefusedAtNonZeroSupplyAndPassesAtZero() public {
        address a1 = _ownerSetup(TOKEN);
        _claim(TOKEN, ALICE, 1_000);
        _ownerSetupCutover(TOKEN);
        bytes memory data = abi.encodeCall(book.removeLegacy, (a1));
        bytes32 salt = _schedule(address(book), data);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RemapWithSupply.selector, a1, 1_000));
        _execute(address(book), data, salt);
        vm.prank(ALICE);
        bridge.migrateLegacyToken(a1, 1_000);
        _execute(address(book), data, _schedule(address(book), data));
        _assert(bridge.lastRemoved() == a1, "removed at zero supply");
    }

    function test_AFormThatAnswersNoSupplyReadIsNotGuessedAt() public {
        // A legacy "token" that has code but answers neither circulating nor totalSupply.
        address silent = address(new Silent());
        address a1 = _ownerSetup(TOKEN);
        vm.prank(address(book));
        // Make the silent contract the bridge's mapping for the key, then ask the book to remap over it.
        bridge.setMultipleSovereignTokenAddress(_one32(NET), _one(TOKEN), _one(silent), _oneBool());
        a1;
        bytes memory data = _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        bytes32 salt = _schedule(address(factory), data);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.SupplyUnreadable.selector, silent));
        _execute(address(factory), data, salt);
    }

    function _one(address a) internal pure returns (address[] memory r) {
        r = new address[](1);
        r[0] = a;
    }

    function _one32(uint32 n) internal pure returns (uint32[] memory r) {
        r = new uint32[](1);
        r[0] = n;
    }

    function _oneBool() internal pure returns (bool[] memory r) {
        r = new bool[](1);
    }

    // ===== WETH =====

    function test_TheWethSlotIsRefusedWhileTheOldWethHasSupplyAndPassesAtZero() public {
        DefaultErc20Mock oldWeth = new DefaultErc20Mock("Wrapped Ether", "WETH", 18);
        vm.prank(address(book));
        bridge.setSovereignWETHAddress(address(oldWeth), false);
        oldWeth.mint(ALICE, 7);
        bytes memory data = _ethFinishCall(factory, SALT);
        bytes32 salt = _schedule(address(factory), data);
        vm.expectRevert();
        _execute(address(factory), data, salt);
        _assert(bridge.WETHToken() == address(oldWeth), "the slot did not move");
        // The book refuses it too, on its own: a listed writer that lies about its adapters but made a genuine one reaches the
        // book's own supply check.
        LyingWriter w = new LyingWriter();
        _exec(address(book), abi.encodeCall(book.setWriter, (address(w), true)));
        w.set(book.tokenKey(0, address(0)));
        address fake = w.makeAdapter(address(bridge), address(book), 18, 9);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(oldWeth), 7));
        w.setWeth(book, fake);
        oldWeth.burn(ALICE, 7);
        _execute(address(factory), data, _schedule(address(factory), data));
        address eth = factory.adapterOf(book.tokenKey(0, address(0)));
        _assert(
            bridge.WETHToken() == eth && book.canonical(book.tokenKey(0, address(0))) == eth, "moved at zero supply"
        );
    }

    // ===== the bridge-manager role =====

    function test_TheRoleMovesOnlyToASuccessorBook() public {
        // To an account, to a contract with no predecessor, to a book whose predecessor is another book: refused.
        address[3] memory wrong = [address(0xCAFE), address(reader), address(0)];
        wrong[2] = address(
            new AssetBook(
                _config(address(bridge), address(timelock), address(0xB00C)),
                new address[](0),
                new IAssetBook.Grandfathered[](0)
            )
        );
        for (uint256 i = 0; i < wrong.length; i++) {
            bytes memory data = abi.encodeCall(book.setBridgeManager, (wrong[i]));
            bytes32 salt = _schedule(address(book), data);
            vm.expectRevert(AssetBook.NotSuccessor.selector);
            _execute(address(book), data, salt);
        }
        _assert(bridge.bridgeManager() == address(book), "the role did not move");
        // A book that names this book as its predecessor takes it.
        AssetBook next = new AssetBook(
            _config(address(bridge), address(timelock), address(book)),
            new address[](0),
            new IAssetBook.Grandfathered[](0)
        );
        _exec(address(book), abi.encodeCall(book.setBridgeManager, (address(next))));
        _assert(bridge.bridgeManager() == address(next), "the role moved to the successor");
        // The old book can map nothing any more.
        address adapter = _ownerSetupExpectBridgeRefusal();
        _assert(adapter == address(0), "the old book can no longer map");
    }

    function _ownerSetupExpectBridgeRefusal() internal returns (address) {
        bytes memory data = _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        bytes32 salt = _schedule(address(factory), data);
        vm.expectRevert();
        _execute(address(factory), data, salt);
        return address(0);
    }

    function test_FactoryV2HasNoBridgeManagerFunctionAndNoPassThrough() public {
        string[6] memory sigs = [
            "setBridgeManager(address)",
            "setSovereignTokens(uint32[],address[],address[],bool[])",
            "removeLegacySovereignToken(address)",
            "setSovereignWETH(address,bool)",
            "deployWrappedTokenAndRemap(uint32,address,bool)",
            "setMultipleSovereignTokenAddress(uint32[],address[],address[],bool[])"
        ];
        for (uint256 i = 0; i < sigs.length; i++) {
            bytes4 sel = bytes4(keccak256(bytes(sigs[i])));
            _assert(!_hasSelector(address(factory).code, sel), sigs[i]);
        }
    }

    // ===== record =====

    /// @dev The symbol of every mint of these tests, in its Metaplex or Token-2022 metadata and on its wrapper.
    string internal constant SYM = "BONK";

    function _grandfather(bytes32 mint, string memory wrapperName) internal returns (address wrapper) {
        IAssetBook.Grandfathered[] memory list = new IAssetBook.Grandfathered[](1);
        wrapper = address(new MockWrapper(mint, wrapperName, "G", 6));
        list[0] = IAssetBook.Grandfathered(HOME, mint, wrapper);
        // A grandfathered wrapper is the list's; the book reads its kind in the legacy factory, never in the wrapper factory.
        legacy.forceToken(mint, wrapper, 1);
        _e1Carries(list);
        book = new AssetBook(_config(address(bridge), address(timelock), address(0)), new address[](0), list);
    }

    function _mint(bytes32 mint, bytes memory data, bytes32 owner, string memory metaplexName) internal {
        CPI.setAccount(mint, owner, data);
        if (bytes(metaplexName).length != 0) {
            CPI.setAccount(
                MplMetadataRef.metadataPda(mint),
                0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946,
                MintBytes.metaplex(AUTH, mint, metaplexName, SYM)
            );
        }
    }

    function _wrap(bytes32 mint, string memory name) internal returns (address wrapper) {
        wrapper = address(new MockWrapper(mint, name, SYM, 6));
        rome.forceToken(mint, wrapper, 1);
    }

    function test_RecordKeepsOneRomeTokenPerMintWhoseNameFollowsTheNamingRule() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        address wrapper = _wrap(MINT, "Bonk (Rome)");
        vm.prank(ALICE);
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(r.wrapper == wrapper && r.cls == IMintReader.MintClass.CopiedOut && !r.grandfathered, "recorded");
        _assert(book.romeToken(MINT) == wrapper && book.copiedOut(MINT), "listed as copied out");
        // A second call changes nothing.
        book.record(MINT);
        _assert(book.romeToken(MINT) == wrapper, "the same wrapper");
    }

    function test_RecordCutsTheNameAt25BytesLikeTheWrapperFactoryDoes() public {
        string memory long = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcd"; // 30 bytes
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, long);
        _wrap(MINT, "ABCDEFGHIJKLMNOPQRSTUVWXY (Rome)");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "a long name is cut to 25 bytes before the mark");
    }

    function test_RecordKeepsAWrapperWhoseNameIsNotTheRomeNameOffTheListUnlessItIsGrandfathered() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        _wrap(MINT, "Rome Bonk");
        // The first record of a mismatch is recorded as "Solana and Rome only", not refused.
        book.record(MINT);
        _assert(
            book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT),
            "recorded, not listed"
        );
        // Grandfathered: the book's own list keeps the name as it is.
        address gf = _grandfather(MINT, "Rome Bonk");
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(r.wrapper == gf && r.grandfathered && book.copiedOut(MINT), "grandfathered");
        // A grandfathered mint whose legacy factory now holds another wrapper (as another path into Rome's factory could make)
        // is still recorded with the list's wrapper: the book never re-reads it.
        address other = address(new MockWrapper(MINT, "Rome Bonk", "BK", 6));
        legacy.forceToken(MINT, other, 1);
        book.record(MINT);
        _assert(book.romeToken(MINT) == gf && book.recorded(MINT).grandfathered, "the list's wrapper");
    }

    function test_RecordNeedsAWrapperAndKeepsTheFirstOne() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        vm.expectRevert(AssetBook.NoWrapper.selector);
        book.record(MINT);
        address first = _wrap(MINT, "Bonk (Rome)");
        book.record(MINT);
        // Another wrapper for the same mint (another path into Rome's factory): one W(M) per mint, never replaced.
        address second = address(new MockWrapper(MINT, "Bonk (Rome)", "W2", 6));
        rome.forceToken(MINT, second, 1);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.WrapperChanged.selector, first, second));
        book.record(MINT);
        _assert(book.romeToken(MINT) == first, "the first stays");
    }

    function test_RecordTakesTheNameFromTheMintsOwnMetadataWhenThePointerPointsAtItself() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, MINT), MintBytes.tokenMetadata(AUTH, MINT, "Bonk", "BONK", "u")
        );
        _mint(MINT, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, "");
        _wrap(MINT, "Bonk (Rome)");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "named from the mint itself, no Metaplex account needed");
    }

    function test_RecordTakesTheNameFromMetaplexWhenThereIsNoPointer() public {
        _mint(
            MINT,
            MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), MintBytes.pausable(0, false)),
            MintBytes.PROGRAM_2022,
            "Bonk"
        );
        _wrap(MINT, "Bonk (Rome)");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "named by Metaplex");
    }

    function test_RecordRefusesAMintWhoseMetadataPointerPointsAtAnotherAccount() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, MINT2), MintBytes.tokenMetadata(AUTH, MINT, "Bonk", "BONK", "u")
        );
        _mint(MINT, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, "Bonk");
        _wrap(MINT, "Bonk (Rome)");
        vm.expectRevert(
            abi.encodeWithSelector(AssetBook.NameUnavailable.selector, IMintReader.NameSource.ExternalPointer)
        );
        book.record(MINT);
    }

    function test_RecordRefusesAMintWhoseMetadataPointerPointsElsewhereWhateverItsClass() public {
        // A permanent delegate keeps the mint on Solana and Rome, but a pointer to another account is still not recorded until
        // The wrapper factory resolves it: the plan says "not recorded", for every class.
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, MINT2),
            MintBytes.permanentDelegate(AUTH),
            MintBytes.tokenMetadata(AUTH, MINT, "Bonk", "BONK", "u")
        );
        _mint(MINT, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, "Bonk");
        _wrap(MINT, "Bonk (Rome)");
        vm.expectRevert(
            abi.encodeWithSelector(AssetBook.NameUnavailable.selector, IMintReader.NameSource.ExternalPointer)
        );
        book.record(MINT);
    }

    function test_AMintThatStaysOnSolanaAndRomeIsRecordedWithItsClassAndNoNameCheck() public {
        // Never listed, so its wrapper's name is not the name rule's business: the class alone is recorded.
        bytes memory exts = abi.encodePacked(MintBytes.permanentDelegate(AUTH));
        _mint(MINT, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, "Bonk");
        address wrapper = _wrap(MINT, "Rome Bonk");
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(
            r.wrapper == wrapper && r.cls == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT),
            "recorded, not listed"
        );
    }

    function test_RecordRefusesAMintWithNoNameAtAll() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "");
        _wrap(MINT, "Bonk (Rome)");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.NameUnavailable.selector, IMintReader.NameSource.None));
        book.record(MINT);
    }

    function test_RecordRefusesAnUnknownExtensionBecauseItsNameCannotBeRead() public {
        // The reader stops at an unknown extension: no name, so no record (the naming rule needs a name source).
        bytes memory unknown = MintBytes.t22(
            MintBytes.base(AUTH, 1, 6, 0),
            abi.encodePacked(
                MintBytes.metadataPointer(AUTH, MINT),
                MintBytes.tokenMetadata(AUTH, MINT, "Bonk", "BONK", "u"),
                MintBytes.ext(40, "")
            )
        );
        _mint(MINT, unknown, MintBytes.PROGRAM_2022, "Bonk");
        _wrap(MINT, "Bonk (Rome)");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.NameUnavailable.selector, IMintReader.NameSource.None));
        book.record(MINT);
        _assert(book.romeToken(MINT) == address(0) && !book.copiedOut(MINT), "not recorded");
    }

    function test_RecordRefusesATruncatedReadBecauseItsNameCannotBeRead() public {
        bytes memory whole = MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), MintBytes.pausable(0, false));
        bytes memory part = new bytes(whole.length - 4);
        for (uint256 i = 0; i < part.length; i++) {
            part[i] = whole[i];
        }
        _mint(MINT, part, MintBytes.PROGRAM_2022, "Bonk");
        _wrap(MINT, "Bonk (Rome)");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.NameUnavailable.selector, IMintReader.NameSource.None));
        book.record(MINT);
        _assert(book.romeToken(MINT) == address(0) && !book.copiedOut(MINT), "not recorded");
    }

    function test_RecordClassesALiveCloseAuthorityAsSolanaAndRomeOnly() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, MINT),
            MintBytes.tokenMetadata(AUTH, MINT, "Bonk", "BONK", "u"),
            MintBytes.closeAuthority(AUTH)
        );
        _mint(MINT, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, "");
        _wrap(MINT, "Bonk (Rome)");
        book.record(MINT);
        _assert(
            book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT),
            "close authority"
        );
    }

    function test_RecordRefusesWhatIsNotAMintAndWhatIsRefusedOutright() public {
        _wrap(MINT, "Bonk (Rome)");
        // No account on Solana.
        vm.expectRevert(abi.encodeWithSelector(AssetBook.MintRefusedByClass.selector, IMintReader.Reason.WrongOwner));
        book.record(MINT);
        // Non-transferable.
        _mint(
            MINT,
            MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), MintBytes.ext(MintBytes.NON_TRANSFERABLE, "")),
            MintBytes.PROGRAM_2022,
            "Bonk"
        );
        vm.expectRevert(
            abi.encodeWithSelector(AssetBook.MintRefusedByClass.selector, IMintReader.Reason.NonTransferable)
        );
        book.record(MINT);
    }

    function test_AClassCanOnlyGetSaferTheWrapperNeverChanges() public {
        // The mint is copied out, then its owner... a re-record reads the class again: here a pause authority appears
        // (as if the account had been re-created), the class follows, the wrapper does not.
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        address w = _wrap(MINT, "Bonk (Rome)");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "copied out");
        _mint(
            MINT,
            MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), MintBytes.permanentDelegate(AUTH)),
            MintBytes.PROGRAM_2022,
            "Bonk"
        );
        book.record(MINT);
        _assert(book.romeToken(MINT) == w && !book.copiedOut(MINT), "the class followed, the wrapper stayed");
    }

    // ===== a mint a route or a refusal names is never recorded =====

    function test_RecordRefusesAMintThatARefusalNames() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        _wrap(MINT, "Bonk (Rome)");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "listed");
        vm.prank(REFUSER);
        book.refuseMint(MINT, "issuer route", "u");
        _assert(!book.copiedOut(MINT), "no longer listed once refused");
        vm.expectRevert(AssetBook.MintIsBlocked.selector);
        book.record(MINT);
        // A refusal that names the mint through its EVM origin.
        _mint(MINT2, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Usdc");
        _wrap(MINT2, "Usdc (Rome)");
        vm.prank(REFUSER);
        book.refuseOrigin(NET, TOKEN, MINT2, "issuer-native", "u");
        vm.expectRevert(AssetBook.MintIsBlocked.selector);
        book.record(MINT2);
    }

    // ===== issuer routes and their evidence =====

    function _statement(uint64 nonce, uint64 expiry, bytes32 gateways)
        internal
        pure
        returns (IAssetBook.IssuerStatement memory s)
    {
        s = IAssetBook.IssuerStatement({
            originNetwork: NET,
            originChainId: ORIGIN_CHAIN_ID,
            originToken: TOKEN,
            solanaMint: MINT,
            transport: 0,
            gatewaysHash: gateways,
            nonce: nonce,
            expiry: expiry
        });
    }

    function _digest(IAssetBook.IssuerStatement memory s, string memory name, uint256 chainId, address verifying)
        internal
        pure
        returns (bytes32)
    {
        bytes32 domain =
            keccak256(abi.encode(EIP712_DOMAIN, keccak256(bytes(name)), keccak256("1"), chainId, verifying));
        bytes32 st = keccak256(
            abi.encode(
                ROUTE_TYPE,
                s.originNetwork,
                s.originChainId,
                s.originToken,
                s.solanaMint,
                s.transport,
                s.gatewaysHash,
                s.nonce,
                s.expiry
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domain, st));
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _evmEvidence(IAssetBook.IssuerStatement memory s) internal view returns (IAssetBook.Evidence memory) {
        return IAssetBook.Evidence(
            IAssetBook.EvidenceKind.EvmSignature,
            vm.addr(ISSUER_PK),
            _sign(ISSUER_PK, _digest(s, "Solgate issuer route", s.originChainId, address(book))),
            bytes32(0),
            bytes32(0)
        );
    }

    function _add(IAssetBook.IssuerStatement memory s, IAssetBook.Evidence memory ev) internal {
        _exec(
            address(book),
            abi.encodeCall(
                book.addIssuerRoute, (s, ev, "Moves by its issuer's own bridge", "https://issuer.example/route")
            )
        );
    }

    function _addExpectRevert(IAssetBook.IssuerStatement memory s, IAssetBook.Evidence memory ev, bytes memory err)
        internal
    {
        bytes memory data = abi.encodeCall(book.addIssuerRoute, (s, ev, "r", "u"));
        bytes32 salt = _schedule(address(book), data);
        vm.expectRevert(err);
        _execute(address(book), data, salt);
    }

    function test_AnIssuerRouteWithAValidEvmSignatureIsAddedAndRefusesEverySetup() public {
        IAssetBook.IssuerStatement memory s =
            _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("gateways"));
        _add(s, _evmEvidence(s));
        IAssetBook.Route memory r = book.routeOf(_key(TOKEN));
        _assert(
            r.kind == IAssetBook.RouteKind.Issuer && r.evidence == IAssetBook.EvidenceKind.EvmSignature,
            "an issuer route"
        );
        _assert(
            r.expiry == s.expiry && r.nonce == 1 && r.solanaMint == MINT && r.gatewaysHash == keccak256("gateways"),
            "its fields"
        );
        _assert(
            r.evmSigner == vm.addr(ISSUER_PK) && r.evidenceHash == book.statementHash(s),
            "the signer and the statement hash"
        );
        _assert(book.mintBlocked(MINT), "the Solana mint of the route is blocked for record");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.Issuer));
        book.checkRoute(_key(TOKEN));
        // The factory's owner path refuses it.
        bytes memory data = _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        bytes32 salt = _schedule(address(factory), data);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.Issuer));
        _execute(address(factory), data, salt);
    }

    function test_AnExpiredStatementIsRefused() public {
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 90 minutes), keccak256("g"));
        // The statement expires inside the delay: it must still hold when the route is added.
        bytes memory data = abi.encodeCall(book.addIssuerRoute, (s, _evmEvidence(s), "r", "u"));
        bytes32 salt = _schedule(address(book), data);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.expectRevert(AssetBook.StatementExpired.selector);
        _execute(address(book), data, salt);
        _assert(book.routeOf(_key(TOKEN)).kind == IAssetBook.RouteKind.Open, "no route");
    }

    function test_AReusedNonceIsRefused() public {
        IAssetBook.IssuerStatement memory s = _statement(7, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g"));
        _add(s, _evmEvidence(s));
        // The same signer, the same nonce, another statement (another origin): refused.
        IAssetBook.IssuerStatement memory s2 = _statement(7, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g2"));
        s2.originToken = TOKEN2;
        s2.solanaMint = MINT2;
        _addExpectRevert(s2, _evmEvidence(s2), abi.encodeWithSelector(AssetBook.NonceUsed.selector));
        // A fresh nonce passes.
        s2.nonce = 8;
        _add(s2, _evmEvidence(s2));
        _assert(book.routeOf(_key(TOKEN2)).kind == IAssetBook.RouteKind.Issuer, "a fresh nonce");
    }

    function test_AWrongDomainAWrongSignerAndAMalleableSignatureAreRefused() public {
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g"));
        bytes memory bad = abi.encodeWithSelector(AssetBook.BadEvidence.selector);
        // Another chain id in the domain.
        IAssetBook.Evidence memory ev = _evmEvidence(s);
        ev.signature = _sign(ISSUER_PK, _digest(s, "Solgate issuer route", 1, address(book)));
        _addExpectRevert(s, ev, bad);
        // Another book address.
        ev.signature = _sign(ISSUER_PK, _digest(s, "Solgate issuer route", ORIGIN_CHAIN_ID, address(0xB00C)));
        _addExpectRevert(s, ev, bad);
        // Another domain name.
        ev.signature = _sign(ISSUER_PK, _digest(s, "Something else", ORIGIN_CHAIN_ID, address(book)));
        _addExpectRevert(s, ev, bad);
        // A signature over another statement.
        IAssetBook.IssuerStatement memory other = _statement(2, s.expiry, keccak256("g"));
        ev.signature = _sign(ISSUER_PK, _digest(other, "Solgate issuer route", ORIGIN_CHAIN_ID, address(book)));
        _addExpectRevert(s, ev, bad);
        // Signed by a key that is not the named signer.
        ev = _evmEvidence(s);
        ev.evmSigner = vm.addr(ISSUER_PK + 1);
        _addExpectRevert(s, ev, bad);
        // The malleable twin of a good signature: s above half the order, v flipped.
        ev = _evmEvidence(s);
        (bytes32 r, bytes32 sv, uint8 v) = _split(ev.signature);
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        ev.signature = abi.encodePacked(r, bytes32(n - uint256(sv)), v == 27 ? uint8(28) : uint8(27));
        _addExpectRevert(s, ev, bad);
        // No signer, no kind.
        ev.evmSigner = address(0);
        _addExpectRevert(s, ev, bad);
        ev = IAssetBook.Evidence(IAssetBook.EvidenceKind.None, address(0), "", bytes32(0), bytes32(0));
        _addExpectRevert(s, ev, bad);
    }

    function _split(bytes memory sig) internal pure returns (bytes32 r, bytes32 s, uint8 v) {
        assembly ("memory-safe") {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
    }

    function test_AnErc1271AccountMayBeTheEvmSigner() public {
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g"));
        bytes32 digest = _digest(s, "Solgate issuer route", ORIGIN_CHAIN_ID, address(book));
        Account1271 safe = new Account1271(digest);
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.EvmSignature, address(safe), hex"1234", bytes32(0), bytes32(0));
        _add(s, ev);
        _assert(book.routeOf(_key(TOKEN)).evmSigner == address(safe), "a contract signer");
        // A contract that does not accept the digest.
        IAssetBook.IssuerStatement memory s2 = _statement(2, s.expiry, keccak256("g"));
        s2.originToken = TOKEN2;
        Account1271 refusing = new Account1271(bytes32(uint256(1)));
        ev = IAssetBook.Evidence(
            IAssetBook.EvidenceKind.EvmSignature, address(refusing), hex"1234", bytes32(0), bytes32(0)
        );
        _addExpectRevert(s2, ev, abi.encodeWithSelector(AssetBook.BadEvidence.selector));
    }

    function _derived(bytes32 solanaKey) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(solanaKey)))));
    }

    function test_ASolanaIssuerKeyProvesItselfByCallingTheBookThroughRomesSolanaPath() public {
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g"));
        bytes32 hash = book.statementHash(s);
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.SolanaCaller, address(0), "", ISSUER_SOL, bytes32(0));
        // Nobody attested yet.
        _addExpectRevert(s, ev, abi.encodeWithSelector(AssetBook.NotAttested.selector));
        // Only the account Rome derives from the key may attest for it.
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.BadEvidence.selector);
        book.attestSolana(ISSUER_SOL, hash);
        vm.prank(_derived(ISSUER_SOL));
        book.attestSolana(ISSUER_SOL, hash);
        // The key must be an authority of the mint: here it is not.
        CPI.setAccount(MINT, MintBytes.CLASSIC_PROGRAM, MintBytes.base(AUTH, 1, 6, 0));
        _addExpectRevert(s, ev, abi.encodeWithSelector(AssetBook.NotAuthority.selector));
        // It is the mint authority.
        CPI.setAccount(MINT, MintBytes.CLASSIC_PROGRAM, MintBytes.base(ISSUER_SOL, 1, 6, 0));
        _add(s, ev);
        IAssetBook.Route memory r = book.routeOf(_key(TOKEN));
        _assert(r.kind == IAssetBook.RouteKind.Issuer && r.solanaSigner == ISSUER_SOL, "added");
        // The same key can revoke it at once, through the same path; a stranger cannot.
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.NotTheIssuer.selector);
        book.revokeByIssuer(NET, TOKEN);
        vm.prank(_derived(ISSUER_SOL));
        book.revokeByIssuer(NET, TOKEN);
        _assert(book.routeOf(_key(TOKEN)).kind == IAssetBook.RouteKind.NotCarried, "revoked");
    }

    function test_AnotherKeysAttestationOfTheSameStatementNeverReplacesTheIssuersOwn() public {
        // The statement hash is public: anyone with a Solana key can attest it too, between the issuer's attestation and the
        // timelock's execution. That must not take the issuer's evidence away.
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g"));
        bytes32 hash = book.statementHash(s);
        vm.prank(_derived(ISSUER_SOL));
        book.attestSolana(ISSUER_SOL, hash);
        bytes32 stranger = keccak256("a stranger's solana key");
        vm.prank(_derived(stranger));
        book.attestSolana(stranger, hash);
        CPI.setAccount(MINT, MintBytes.CLASSIC_PROGRAM, MintBytes.base(ISSUER_SOL, 1, 6, 0));
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.SolanaCaller, address(0), "", ISSUER_SOL, bytes32(0));
        _add(s, ev);
        _assert(book.routeOf(_key(TOKEN)).solanaSigner == ISSUER_SOL, "the issuer's evidence stood");
        // And the stranger's own attestation proves nothing for the issuer's key: it is not an authority of the mint.
        IAssetBook.IssuerStatement memory s2 = _statement(2, s.expiry, keccak256("g2"));
        s2.originToken = TOKEN2;
        bytes32 hash2 = book.statementHash(s2);
        vm.prank(_derived(stranger));
        book.attestSolana(stranger, hash2);
        ev.solanaSigner = stranger;
        _addExpectRevert(s2, ev, abi.encodeWithSelector(AssetBook.NotAuthority.selector));
    }

    function test_ASolanaKeyThatIsTheMetadataUpdateAuthorityOrTheFreezeAuthorityIsAnAuthorityToo() public {
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g"));
        bytes32 hash = book.statementHash(s);
        vm.prank(_derived(ISSUER_SOL));
        book.attestSolana(ISSUER_SOL, hash);
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.SolanaCaller, address(0), "", ISSUER_SOL, bytes32(0));
        // The freeze authority.
        CPI.setAccount(MINT, MintBytes.CLASSIC_PROGRAM, MintBytes.base(AUTH, 1, 6, ISSUER_SOL));
        _add(s, ev);
        _assert(book.routeOf(_key(TOKEN)).kind == IAssetBook.RouteKind.Issuer, "the freeze authority");
    }

    function test_AnEd25519StatementIsKeptByItsHashAndItsNonceIsOneUse() public {
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g"));
        bytes32 statementHash = keccak256("the ed25519 statement as signed off chain");
        IAssetBook.Evidence memory ev =
            IAssetBook.Evidence(IAssetBook.EvidenceKind.Ed25519Hash, address(0), "", bytes32(0), statementHash);
        _add(s, ev);
        IAssetBook.Route memory r = book.routeOf(_key(TOKEN));
        _assert(
            r.evidence == IAssetBook.EvidenceKind.Ed25519Hash && r.evidenceHash == statementHash, "kept by its hash"
        );
        // The same nonce for the same mint again: refused.
        IAssetBook.IssuerStatement memory s2 = _statement(1, s.expiry, keccak256("g"));
        s2.originToken = TOKEN2;
        _addExpectRevert(s2, ev, abi.encodeWithSelector(AssetBook.NonceUsed.selector));
        // An empty hash is no evidence.
        s2.nonce = 2;
        ev.evidenceHash = bytes32(0);
        _addExpectRevert(s2, ev, abi.encodeWithSelector(AssetBook.BadEvidence.selector));
    }

    function test_ARouteRevokedByTheIssuerOrTheRefuserCanBeReplacedOnlyThroughTheTimelock() public {
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g"));
        _add(s, _evmEvidence(s));
        // The issuer's EVM signer revokes at once.
        vm.prank(vm.addr(ISSUER_PK));
        book.revokeByIssuer(NET, TOKEN);
        _assert(book.routeOf(_key(TOKEN)).kind == IAssetBook.RouteKind.NotCarried, "revoked");
        vm.prank(vm.addr(ISSUER_PK));
        vm.expectRevert(AssetBook.NothingToRevoke.selector);
        book.revokeByIssuer(NET, TOKEN);
        // A new statement with a new nonce replaces it, through the timelock.
        IAssetBook.IssuerStatement memory s2 = _statement(2, s.expiry, keccak256("g2"));
        _add(s2, _evmEvidence(s2));
        _assert(
            book.routeOf(_key(TOKEN)).kind == IAssetBook.RouteKind.Issuer && book.routeOf(_key(TOKEN)).nonce == 2,
            "replaced"
        );
        // The refuser revokes by refusing.
        vm.prank(REFUSER);
        book.refuseOrigin(NET, TOKEN, bytes32(0), "revoked", "u");
        _assert(book.routeOf(_key(TOKEN)).kind == IAssetBook.RouteKind.NotCarried, "refused by the refuser");
    }

    function test_AnIssuerRouteForAMintAlreadyRecordedStopsListingIt() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Usdc");
        _wrap(MINT, "Usdc (Rome)");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "listed");
        IAssetBook.IssuerStatement memory s = _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("g"));
        _add(s, _evmEvidence(s));
        _assert(!book.copiedOut(MINT), "a late route makes the earlier Rome token unlisted");
    }

    // ===== two wrapper factories, the wrapper factory for every new wrapper and the legacy one only for the grandfathered =====

    function test_TheBookKeepsBothFactoriesAndRefusesZeroForEither() public {
        _assert(book.romeSplFactory() == address(rome) && book.legacySplFactory() == address(legacy), "both factories");
        IAssetBook.Config memory c = _config(address(bridge), address(timelock), address(0));
        c.legacySplFactory = address(0);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        new AssetBook(c, new address[](0), new IAssetBook.Grandfathered[](0));
        c = _config(address(bridge), address(timelock), address(0));
        c.romeSplFactory = address(0);
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        new AssetBook(c, new address[](0), new IAssetBook.Grandfathered[](0));
    }

    function test_RecordReadsE1ForAMintThatIsNotGrandfatheredAndNeverTheLegacyFactory() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        // A wrapper in the legacy factory (a squat, any name) is never read for this mint: with no wrapper in the wrapper factory there is none.
        legacy.forceToken(MINT, address(new MockWrapper(MINT, "Bonk (Rome)", "BONK", 6)), 1);
        vm.expectRevert(AssetBook.NoWrapper.selector);
        book.record(MINT);
        address w = _wrap(MINT, "Bonk (Rome)");
        book.record(MINT);
        _assert(
            book.romeToken(MINT) == w && w == rome.token_by_mint(MINT) && w != legacy.token_by_mint(MINT),
            "E1's wrapper"
        );
    }

    function test_RecordTakesAGrandfatheredWrapperFromTheListAndNeverReadsE1ForIt() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        address gf = _grandfather(MINT, "Rome Bonk");
        // The wrapper factory holds another wrapper for the same mint (it refuses a grandfathered mint, so only a squat could): not read.
        rome.forceToken(MINT, address(new MockWrapper(MINT, "Bonk (Rome)", "BONK", 6)), 1);
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(r.wrapper == gf && r.grandfathered, "the list's wrapper, grandfathered");
    }

    // ===== the book's record takes the fail-closed name and symbol =====

    function test_RecordRefusesAMintWhoseNameOrSymbolTheNamingRuleRefuses() public {
        // A Metaplex symbol with the bidi override (U+202E) in it: `romeSymbol` refuses it (BadSymbol), nothing is recorded.
        CPI.setAccount(MINT, MintBytes.CLASSIC_PROGRAM, MintBytes.base(AUTH, 1, 6, 0));
        CPI.setAccount(
            MplMetadataRef.metadataPda(MINT),
            0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946,
            MintBytes.metaplex(AUTH, MINT, "Bonk", string(hex"4142e280ae"))
        );
        rome.forceToken(MINT, address(new MockWrapper(MINT, "Bonk (Rome)", "AB", 6)), 1);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        book.record(MINT);
        // A name with a zero-width space.
        CPI.setAccount(
            MplMetadataRef.metadataPda(MINT),
            0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946,
            MintBytes.metaplex(AUTH, MINT, string(hex"426fe2808b6b"), "BONK")
        );
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(MINT);
        _assert(book.romeToken(MINT) == address(0) && !book.copiedOut(MINT), "not recorded, not listed");
    }

    function test_AWrapperNamedByTheOldRoRuleIsRecordedButNeverListed() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        // Named "Bonk (Rome)" with "ro" in front of the origin's symbol, as the old rule made it: recorded as "Solana and Rome only".
        rome.forceToken(MINT, address(new MockWrapper(MINT, "Bonk (Rome)", string.concat("ro", SYM), 6)), 1);
        book.record(MINT);
        _assert(!book.copiedOut(MINT) && book.romeToken(MINT) != address(0), "recorded, not listed");
    }

    // ===== the wrapper's symbol is checked with its name =====

    function test_RecordDoesNotListAWrapperWhoseSymbolIsNotTheMintsSymbolWhateverItsName() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        // A squatted symbol: the rule's name, but the symbol of a bigger token.
        address w = address(new MockWrapper(MINT, "Bonk (Rome)", "USDC", 6));
        rome.forceToken(MINT, w, 1);
        book.record(MINT);
        _assert(!book.copiedOut(MINT) && book.romeToken(MINT) == w, "recorded, not listed");
    }

    function test_RecordDoesNotListASquattedSymbolWithTheNameFromTheMintsOwnMetadataToo() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, MINT), MintBytes.tokenMetadata(AUTH, MINT, "Bonk", "BONK", "u")
        );
        _mint(MINT, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, "");
        address w = address(new MockWrapper(MINT, "Bonk (Rome)", "SOL", 6));
        rome.forceToken(MINT, w, 1);
        book.record(MINT);
        _assert(!book.copiedOut(MINT) && book.romeToken(MINT) == w, "recorded, not listed");
    }

    function test_RecordCutsTheSymbolAt10BytesAndAddsNothing() public {
        // A Token-2022 symbol of 12 bytes: the wrapper factory cuts it to 10 and adds nothing (MplMetadata.romeSymbol).
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, MINT), MintBytes.tokenMetadata(AUTH, MINT, "Bonk", "ABCDEFGHIJKL", "u")
        );
        _mint(MINT, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, "");
        address w = address(new MockWrapper(MINT, "Bonk (Rome)", "ABCDEFGHIJ", 6));
        rome.forceToken(MINT, w, 1);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "the symbol cut to 10 bytes");
    }

    function test_AMintThatStaysOnSolanaAndRomeIsRecordedWhateverItsWrappersSymbol() public {
        bytes memory exts = abi.encodePacked(MintBytes.permanentDelegate(AUTH));
        _mint(MINT, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, "Bonk");
        address w = address(new MockWrapper(MINT, "Bonk (Rome)", "USDC", 6));
        rome.forceToken(MINT, w, 1);
        book.record(MINT);
        _assert(
            book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "class only"
        );
    }

    function test_AGrandfatheredWrapperKeepsItsSymbolAsItIs() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        _grandfather(MINT, "Rome Bonk"); // its symbol is "G"
        book.record(MINT);
        _assert(book.copiedOut(MINT), "grandfathered, whatever the symbol");
    }

    // ===== an EVM-born Rome mint is never recorded as copied out =====

    string internal constant LONG_ORIGIN = "Wrapped liquid staked Ether 2.0"; // 31 bytes: its rule name is cut at 25

    function _adapterMintNamed(address adapter, string memory name, string memory symbol)
        internal
        returns (bytes32 mint)
    {
        mint = SplAdapter(adapter).mintId();
        // What the adapter's metadata step makes, as the accounts the Solana side would then hold.
        CPI.setAccount(mint, MintBytes.CLASSIC_PROGRAM, MintBytes.base(keccak256("adapter pda"), 0, 9, bytes32(0)));
        CPI.setAccount(
            MplMetadataRef.metadataPda(mint),
            0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946,
            MintBytes.metaplex(keccak256("adapter pda"), mint, name, symbol)
        );
    }

    function test_AnAdaptersMintIsNeverRecordedAndAStrangerCannotRegisterItsWrapperInTheGapBetweenPrepareAndFinish()
        public
    {
        address adapter = factory.prepare(LONG_ORIGIN, "wstETH", 18, 9, SALT);
        bytes32 mint = SplAdapter(adapter).mintId();
        string memory expectedName = MplMetadataRef.romeName(LONG_ORIGIN);
        // A stranger cannot register the public mint in the wrapper factory: only the mint's own authority (the adapter) can.
        vm.prank(ALICE);
        vm.expectRevert("E1: not the mint's authority");
        rome.add_spl_token_by_authority(mint, LONG_ORIGIN, "wstETH");
        _ownerDo(address(factory), _finishData(NET, TOKEN, adapter, LONG_ORIGIN, "wstETH", 18, 9, false));
        _assert(
            SplAdapter(factory.adapterOf(_key(TOKEN))).wrapper() == rome.token_by_mint(mint), "E1's wrapper is bound"
        );
        _assert(rome.byAuthority() == 1 && rome.byMetadata() == 0, "named by the authority path");
        _adapterMintNamed(adapter, expectedName, "wstETH");
        _assert(book.evmBornKey(mint) == _key(TOKEN), "the book knows the mint is the adapter's");
        vm.prank(BOB);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.MintIsEvmBorn.selector, _key(TOKEN)));
        book.record(mint);
        _assert(!book.copiedOut(mint) && book.romeToken(mint) == address(0), "not listed, not recorded");
    }

    function test_AnAdaptersMintMadeInOneTransactionIsNeverRecordedEither() public {
        address adapter = _ownerSetup(TOKEN);
        bytes32 mint = _adapterMintNamed(adapter, "Tether USD (Rome)", "USDT");
        _assert(book.evmBornKey(mint) == _key(TOKEN), "marked at the map");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.MintIsEvmBorn.selector, _key(TOKEN)));
        book.record(mint);
    }

    function test_TheEthAdaptersMintIsNeverRecorded() public {
        _exec(address(factory), _ethFinishCall(factory, SALT));
        bytes32 ethKey = book.tokenKey(0, address(0));
        address eth = factory.adapterOf(ethKey);
        bytes32 mint = _adapterMintNamed(eth, "Ether (Rome)", "ETH");
        _assert(book.evmBornKey(mint) == ethKey, "marked at setWeth");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.MintIsEvmBorn.selector, ethKey));
        book.record(mint);
    }

    function test_AnEarlierAdaptersMintStaysMarkedAfterARemap() public {
        address a1 = _ownerSetup(TOKEN);
        bytes32 m1 = SplAdapter(a1).mintId();
        _exec(
            address(factory), _finishCall(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, keccak256("salt 2"), false)
        );
        address a2 = factory.adapterOf(_key(TOKEN));
        bytes32 m2 = SplAdapter(a2).mintId();
        _assert(a2 != a1 && m1 != m2, "a second adapter and mint");
        _assert(book.evmBornKey(m1) == _key(TOKEN) && book.evmBornKey(m2) == _key(TOKEN), "both marked");
        _assert(book.isLegacy(a1), "the first is legacy");
    }

    function test_ASolanaBornMintIsNotMarkedAndTheListIsUnchanged() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk");
        _wrap(MINT, "Bonk (Rome)");
        _assert(book.evmBornKey(MINT) == bytes32(0), "not marked");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "listed");
    }

    // ===== the live adapter's mint follows the route (the adapter asks `checkRoute` of its own origin key) =====

    function _claimReverts(address token, address to, uint256 amount, IAssetBook.RouteKind kind) internal {
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, kind));
        bridge.claimAsset(NET, token, to, amount);
    }

    function test_AnIssuerRouteAndItsRevocationBothStopTheLiveAdaptersMintAndOnlyOpenOriginReopensIt() public {
        address adapter = _ownerSetup(TOKEN);
        _claim(TOKEN, ALICE, 1_000);
        // The issuer's route (timelocked) stops the mint: "no Rome mint for any key on an issuer route".
        IAssetBook.IssuerStatement memory s =
            _statement(1, uint64(vm.getBlockTimestamp() + 30 days), keccak256("gateways"));
        _add(s, _evmEvidence(s));
        _claimReverts(TOKEN, ALICE, 1_000, IAssetBook.RouteKind.Issuer);
        // The issuer's own revocation turns the route into NotCarried: still no mint.
        vm.prank(vm.addr(ISSUER_PK));
        book.revokeByIssuer(NET, TOKEN);
        _claimReverts(TOKEN, ALICE, 1_000, IAssetBook.RouteKind.NotCarried);
        _assert(SplAdapter(adapter).circulating() == 1_000, "a refused claim minted");
        // Only the owner's openOrigin (through the timelock) reopens it.
        _exec(address(book), abi.encodeCall(book.openOrigin, (NET, TOKEN)));
        bridge.claimAsset(NET, TOKEN, ALICE, 500);
        _assert(SplAdapter(adapter).circulating() == 1_500, "minting resumed");
    }
}

contract Silent {}

/// @dev The whole book suite again with a 3-day timelock delay: the delay is a parameter of the deploy, so nothing in the book
/// or the factory depends on one hour or three days.
contract AssetBookThreeDaysTest is AssetBookTest {
    function _delay() internal pure override returns (uint256) {
        return 3 days;
    }
}
