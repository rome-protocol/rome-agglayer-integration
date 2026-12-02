// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {HELPER_PROGRAM, SPL_CACHED, CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {MintReader} from "../src/MintReader.sol";
import {RomeGasPlaceholder} from "../src/RomeGasPlaceholder.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {
    MockHelper,
    MockSystemProgram,
    MockCpi,
    MockSplCached,
    MockWrapper,
    MockRomeSplFactory,
    MockE1,
    metadataAccountOf
} from "./mocks/RomeMocks.sol";
import {ICompiledBridge, ICompiledGer, IDefaultErc20, Receiver} from "./SplAdapterCompiledBridge.t.sol";

// The asset book and factory v2 against the REAL, unchanged bridge (the published compiled AgglayerBridgeL2, as in
// SplAdapterCompiledBridge.t.sol): the book holds the bridge-manager role from the first block, the factory maps only through
// the book, and the rules of a remap (a remap at zero supply or by an atomic cutover, WETH at zero supply, legacy removal at
// zero supply, the role to a successor book only) hold on the bridge's own functions. This test's contract is the owner of the
// book and the factory; the delay of the real TimelockController is tested in AssetBook.t.sol.
contract SplAdapterCompiledBridgeV2Test {
    Vm internal constant vm = Vm(VM_ADDRESS);

    string internal constant COMPILED = "lib/agglayer-contracts/compiled-contracts/";
    uint32 internal constant CHAIN = 5;
    uint32 internal constant NET = 0;
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant PROXY_ADMIN = address(0xAD);
    address internal constant REFUSER = address(0x4EF);
    address internal constant TOKEN = address(0x7E57);
    address internal constant SENDER = address(0x5E4D);
    bytes32 internal constant SALT = keccak256("compiled bridge v2 mint salt");
    bytes32 internal constant SALT2 = keccak256("compiled bridge v2 second salt");
    string internal constant NAME = "Tether USD";
    string internal constant SYMBOL = "USDT";

    ICompiledBridge internal bridge;
    ICompiledGer internal ger;
    MockE1 internal rome;
    MockRomeSplFactory internal legacy;
    MintReader internal reader;
    AssetBook internal book;
    SplAdapterFactory internal factory;
    address internal gasToken;
    uint256 internal claimCount;

    function setUp() public {
        vm.etch(HELPER_PROGRAM, address(new MockHelper()).code);
        vm.etch(SPL_CACHED, address(new MockSplCached()).code);
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new MockSystemProgram()).code);
        vm.etch(CPI_PROGRAM, address(new MockCpi()).code);
        rome = new MockE1();
        legacy = new MockRomeSplFactory();
        reader = new MintReader();
        gasToken = address(new RomeGasPlaceholder());

        address bridgeImpl = _create("AgglayerBridgeL2", "");
        uint64 nonce = vm.getNonce(address(this));
        // The creations after the implementation, in order: the exit root manager's implementation, its proxy, the
        // bridge's proxy (the book and the factory read the bridge when they are made, so the bridge comes first), the book, the factory.
        address bridgeProxy = vm.computeCreateAddress(address(this), nonce + 2);
        address gerImpl = _create("GlobalExitRootManagerL2SovereignChain", abi.encode(bridgeProxy));
        ger = ICompiledGer(
            _create(
                "TransparentUpgradeableProxy",
                abi.encode(
                    gerImpl, PROXY_ADMIN, abi.encodeCall(ICompiledGer.initialize, (address(this), address(this)))
                )
            )
        );
        address[] memory writers = new address[](1);
        writers[0] = vm.computeCreateAddress(address(this), nonce + 4);
        bridge = ICompiledBridge(_create("TransparentUpgradeableProxy", abi.encode(bridgeImpl, PROXY_ADMIN, "")));
        _assert(address(bridge) == bridgeProxy, "the bridge proxy is where the book expects it");
        book = new AssetBook(_config(bridgeProxy, address(0)), writers, new IAssetBook.Grandfathered[](0));
        // The book is the bridge manager from the first block; the bridge builds its own WETH.
        bridge.initialize(
            CHAIN,
            gasToken,
            0,
            address(ger),
            address(0),
            abi.encode("Rome Gas Placeholder", "RGP", uint8(18)),
            address(book),
            address(0),
            false,
            address(0),
            address(0),
            PROXY_ADMIN
        );
        factory = new SplAdapterFactory(
            bridgeProxy, address(rome), address(legacy), address(this), address(book), 1_461_600, 13_733_800, ""
        );
        _assert(address(factory) == writers[0], "the factory is where the book expects it");
    }

    function _config(address bridge_, address predecessor_) internal view returns (IAssetBook.Config memory) {
        return IAssetBook.Config({
            bridge: bridge_,
            mintReader: address(reader),
            romeSplFactory: address(rome),
            legacySplFactory: address(legacy),
            homeNetwork: CHAIN,
            timelock: address(this),
            refuser: REFUSER,
            predecessor: predecessor_,
            gasNetwork: 0,
            gasToken: gasToken
        });
    }

    // ----- helpers -----

    /// @dev An open setup in two calls: `begin` (no fee), then `finish`.
    function _openSetup(
        SplAdapterFactory f,
        uint32 net,
        address token,
        string memory name_,
        string memory symbol_,
        uint8 d,
        uint8 m,
        bytes32 salt
    ) internal returns (address adapter) {
        adapter = f.begin(net, token, name_, symbol_, d, m, salt);
        f.finish(net, token);
    }

    /// @dev The owner's two steps: `prepare` by anyone, then the owner's `finish` (this contract is the owner here).
    function _setup(
        uint32 net,
        address token,
        string memory name_,
        string memory symbol_,
        uint8 d,
        uint8 m,
        bytes32 salt,
        bool cutover
    ) internal returns (address adapter) {
        adapter = factory.prepare(name_, symbol_, d, m, salt);
        factory.finish(net, token, adapter, name_, symbol_, d, m, cutover);
    }

    function _setupEth(bytes32 salt) internal returns (address adapter) {
        adapter = factory.prepare("Ether", "ETH", 18, 9, salt);
        factory.finishEth(adapter);
    }

    function _assert(bool ok, string memory why) internal pure {
        require(ok, why);
    }

    function _create(string memory name, bytes memory args) internal returns (address deployed) {
        string memory json = vm.readFile(string.concat(COMPILED, name, ".json"));
        bytes memory code = bytes.concat(vm.parseJsonBytes(json, ".bytecode"), args);
        require(code.length > args.length, "no creation code");
        assembly {
            deployed := create(0, add(code, 0x20), mload(code))
        }
        require(deployed != address(0), "deployment failed");
    }

    function _key(uint32 network, address token) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(network, token));
    }

    function _metadata() internal pure returns (bytes memory) {
        return abi.encode(NAME, SYMBOL, uint8(6));
    }

    function _leaf(
        uint8 leafType,
        uint32 originNetwork,
        address origin,
        uint32 destinationNetwork,
        address destination,
        uint256 amount,
        bytes memory metadata
    ) internal pure returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                leafType, originNetwork, origin, destinationNetwork, destination, amount, keccak256(metadata)
            )
        );
    }

    function _tree(bytes32 leaf, uint32 index) internal pure returns (bytes32 root, bytes32[32] memory proof) {
        bytes32 empty;
        root = leaf;
        for (uint256 h = 0; h < 32; h++) {
            proof[h] = empty;
            root = (index >> h) & 1 == 1
                ? keccak256(abi.encodePacked(empty, root))
                : keccak256(abi.encodePacked(root, empty));
            empty = keccak256(abi.encodePacked(empty, empty));
        }
    }

    struct Exit {
        uint256 globalIndex;
        bytes32 mainnetRoot;
        bytes32 rollupRoot;
        bytes32[32] proof;
    }

    function _exit(bytes32 leaf) internal returns (Exit memory e) {
        uint32 index = uint32(claimCount++);
        (e.mainnetRoot, e.proof) = _tree(leaf, index);
        e.rollupRoot = keccak256("rollup exit root");
        ger.insertGlobalExitRoot(keccak256(abi.encodePacked(e.mainnetRoot, e.rollupRoot)));
        e.globalIndex = (uint256(1) << 64) + index;
    }

    function _claimAsset(address token, address to, uint256 amount) internal {
        Exit memory e = _exit(_leaf(0, NET, token, CHAIN, to, amount, _metadata()));
        bytes32[32] memory none;
        bridge.claimAsset(
            e.proof, none, e.globalIndex, e.mainnetRoot, e.rollupRoot, NET, token, CHAIN, to, amount, _metadata()
        );
    }

    function _claimMessage(address to, uint256 amount) internal {
        Exit memory e = _exit(_leaf(1, NET, SENDER, CHAIN, to, amount, ""));
        bytes32[32] memory none;
        bridge.claimMessage(
            e.proof, none, e.globalIndex, e.mainnetRoot, e.rollupRoot, NET, SENDER, CHAIN, to, amount, ""
        );
    }

    function _setup(address token, bytes32 salt) internal returns (SplAdapter) {
        return SplAdapter(_setup(NET, token, NAME, SYMBOL, 6, 6, salt, false));
    }

    function _approveAll(SplAdapter adapter, address holder) internal {
        MockWrapper w = MockWrapper(adapter.wrapper());
        vm.prank(holder);
        w.approve(address(adapter), type(uint256).max);
    }

    // ----- the book is wired as the bridge manager -----

    function test_TheBookAndNotTheFactoryHoldsTheRealBridgesManagerRole() public view {
        _assert(bridge.bridgeManager() == address(book), "the book is the bridge manager");
        _assert(address(factory.bridge()) == address(bridge) && factory.isHome() && book.isHomeChain(), "home");
        _assert(book.isWriter(address(factory)), "the factory is a writer");
        _assert(bridge.WETHToken() != address(0), "the bridge built its own WETH");
    }

    function test_AMappingMadeByHandByAnyoneButTheBookIsRefusedByTheRealBridge() public {
        vm.expectRevert();
        vm.prank(address(factory));
        bridge.setBridgeManager(address(0xBAD));
        _assert(bridge.bridgeManager() == address(book), "the role did not move");
    }

    // ----- setup through the book on the real bridge -----

    function test_OwnerSetupMapsTheTokenOnTheRealBridgeThroughTheBook() public {
        SplAdapter adapter = _setup(TOKEN, SALT);
        _assert(bridge.tokenInfoToWrappedToken(_key(NET, TOKEN)) == address(adapter), "mapped");
        (uint32 n, address t) = bridge.wrappedTokenToTokenInfo(address(adapter));
        _assert(
            n == NET && t == TOKEN && !bridge.wrappedAddressIsNotMintable(address(adapter)), "mintable, origin right"
        );
        _assert(book.canonical(_key(NET, TOKEN)) == address(adapter), "canonical in the book");
        // The chain's own network is no origin: the factory refuses it before the bridge does.
        address prepared_ = factory.prepare(NAME, SYMBOL, 6, 6, SALT2);
        vm.expectRevert(SplAdapterFactory.InvalidOrigin.selector);
        factory.finish(CHAIN, TOKEN, prepared_, NAME, SYMBOL, 6, 6, false);
    }

    function test_TheGasKeyIsNeverMappedEvenThoughTheRealBridgeWouldAllowIt() public {
        address prepared_ = factory.prepare("Rome Gas Placeholder", "RGP", 18, 9, SALT);
        vm.expectRevert(AssetBook.GasKey.selector);
        factory.finish(0, gasToken, prepared_, "Rome Gas Placeholder", "RGP", 18, 9, false);
        _assert(bridge.tokenInfoToWrappedToken(_key(0, gasToken)) == address(0), "not mapped");
    }

    function test_AStrangerSetsUpAfterAClaimAndTheDefaultErc20BecomesLegacyAndMigrates() public {
        factory.setOpenSetup(true);
        _claimAsset(TOKEN, ALICE, 1_000_000);
        factory.verifyOrigin(NET, TOKEN, NAME, SYMBOL, 6);
        address d = bridge.tokenInfoToWrappedToken(_key(NET, TOKEN));
        vm.prank(BOB);
        SplAdapter adapter = SplAdapter(_openSetup(factory, NET, TOKEN, NAME, SYMBOL, 6, 6, SALT));
        _assert(
            book.isLegacy(d) && book.canonical(_key(NET, TOKEN)) == address(adapter), "the default ERC-20 is legacy"
        );
        vm.prank(ALICE);
        bridge.migrateLegacyToken(d, 1_000_000, "");
        _assert(MockWrapper(adapter.wrapper()).balanceOf(ALICE) == 1_000_000, "migrated on the real bridge");
        // Removal at zero supply (the real ERC-20 answers totalSupply, not circulating).
        book.removeLegacy(d);
        vm.expectRevert();
        vm.prank(ALICE);
        bridge.migrateLegacyToken(d, 1, "");
    }

    function test_LegacyRemovalIsRefusedWhileTheDefaultErc20HasSupplyOnTheRealBridge() public {
        factory.setOpenSetup(true);
        _claimAsset(TOKEN, ALICE, 1_000_000);
        factory.verifyOrigin(NET, TOKEN, NAME, SYMBOL, 6);
        address d = bridge.tokenInfoToWrappedToken(_key(NET, TOKEN));
        vm.prank(BOB);
        _openSetup(factory, NET, TOKEN, NAME, SYMBOL, 6, 6, SALT);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RemapWithSupply.selector, d, 1_000_000));
        book.removeLegacy(d);
    }

    function test_ARemapWithSupplyIsRefusedAndAnAtomicCutoverPassesOnTheRealBridge() public {
        SplAdapter first = _setup(TOKEN, SALT);
        _claimAsset(TOKEN, ALICE, 1_000_000);
        address prepared_ = factory.prepare(NAME, SYMBOL, 6, 6, SALT2);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RemapWithSupply.selector, address(first), 1_000_000));
        factory.finish(NET, TOKEN, prepared_, NAME, SYMBOL, 6, 6, false);
        _assert(bridge.tokenInfoToWrappedToken(_key(NET, TOKEN)) == address(first), "not remapped");
        SplAdapter second = SplAdapter(_setup(NET, TOKEN, NAME, SYMBOL, 6, 6, SALT2, true));
        _assert(bridge.tokenInfoToWrappedToken(_key(NET, TOKEN)) == address(second), "cut over");
        _assert(
            book.isLegacy(address(first)) && first.circulating() == 1_000_000,
            "the old form is legacy and keeps its supply"
        );
        // The holder chooses to migrate, on the real bridge.
        _approveAll(first, ALICE);
        vm.prank(ALICE);
        bridge.migrateLegacyToken(address(first), 1_000_000, "");
        _assert(MockWrapper(second.wrapper()).balanceOf(ALICE) == 1_000_000 && first.circulating() == 0, "migrated");
        book.removeLegacy(address(first));
    }

    // ----- WETH -----

    function test_TheWethSlotMovesAtZeroSupplyAndNotWhileTheOldWethHasSupplyOnTheRealBridge() public {
        address bridgesOwnWeth = bridge.WETHToken();
        SplAdapter eth = SplAdapter(_setupEth(SALT));
        _assert(bridge.WETHToken() == address(eth) && bridgesOwnWeth != address(eth), "the adapter is the WETH");
        _assert(book.canonical(_key(0, address(0))) == address(eth), "canonical");
        _claimMessage(ALICE, 2 ether);
        _assert(eth.circulating() != 0, "supply");
        address prepEth = factory.prepare("Ether", "ETH", 18, 9, SALT2);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.OldWethHasSupply.selector, address(eth), eth.circulating()));
        factory.finishEth(prepEth);
        _assert(bridge.WETHToken() == address(eth), "the slot did not move");
    }

    // ----- the role -----

    function test_TheRoleMovesToASuccessorBookOnlyAndTheOldBookCanMapNothingAfter() public {
        vm.expectRevert(AssetBook.NotSuccessor.selector);
        book.setBridgeManager(address(0xCAFE));
        AssetBook next =
            new AssetBook(_config(address(bridge), address(book)), new address[](0), new IAssetBook.Grandfathered[](0));
        book.setBridgeManager(address(next));
        _assert(bridge.bridgeManager() == address(next), "the successor holds the role");
        address prepared_ = factory.prepare(NAME, SYMBOL, 6, 6, SALT);
        vm.expectRevert();
        factory.finish(NET, TOKEN, prepared_, NAME, SYMBOL, 6, 6, false);
    }
    // ----- the per-token stop on the real bridge: `refuseOrigin` stops the live adapter's mint, and only that -----

    function _notCarried() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.NotCarried);
    }

    function _refuseOrigin(address token) internal {
        vm.prank(REFUSER);
        book.refuseOrigin(NET, token, bytes32(0), "issuer-native", "https://issuer.example");
    }

    function _assetWith(Exit memory e, address token, address to, uint256 amount) internal {
        bytes32[32] memory none;
        bridge.claimAsset(
            e.proof, none, e.globalIndex, e.mainnetRoot, e.rollupRoot, NET, token, CHAIN, to, amount, _metadata()
        );
    }

    function _messageWith(Exit memory e, address to, uint256 amount) internal {
        bytes32[32] memory none;
        bridge.claimMessage(
            e.proof, none, e.globalIndex, e.mainnetRoot, e.rollupRoot, NET, SENDER, CHAIN, to, amount, ""
        );
    }

    function test_RefuseOriginStopsTheNextClaimOnTheRealBridgeAndOpenOriginLetsTheSameProofClaim() public {
        SplAdapter adapter = _setup(TOKEN, SALT);
        _claimAsset(TOKEN, ALICE, 1_000_000);
        Exit memory e = _exit(_leaf(0, NET, TOKEN, CHAIN, BOB, 700_000, _metadata()));
        _refuseOrigin(TOKEN);
        vm.expectRevert(_notCarried());
        this.assetWith(e, TOKEN, BOB, 700_000);
        _assert(!bridge.isClaimed(1, 0), "the refused claim is marked claimed");
        _assert(adapter.circulating() == 1_000_000, "a refused claim minted");
        // A holder's send out still works while the origin is refused.
        _approveAll(adapter, ALICE);
        vm.prank(ALICE);
        bridge.bridgeAsset(NET, BOB, 400_000, address(adapter), false, "");
        _assert(adapter.escrow() == 400_000 && adapter.circulating() == 600_000, "the exit while refused");
        // openOrigin lifts it, and the same proof claims.
        book.openOrigin(NET, TOKEN);
        this.assetWith(e, TOKEN, BOB, 700_000);
        _assert(bridge.isClaimed(1, 0), "claimed after openOrigin");
        _assert(MockWrapper(adapter.wrapper()).balanceOf(BOB) == 700_000, "the claim landed");
    }

    function test_ADustClaimOnARefusedRouteRevertsOnTheRealBridgeAndTheLeafStaysUnclaimed() public {
        SplAdapter adapter = SplAdapter(_setup(NET, TOKEN, NAME, SYMBOL, 18, 9, SALT, false));
        Exit memory e = _exit(_leaf(0, NET, TOKEN, CHAIN, BOB, 999_999_999, _metadata()));
        _refuseOrigin(TOKEN);
        vm.expectRevert(_notCarried());
        this.assetWith(e, TOKEN, BOB, 999_999_999);
        _assert(!bridge.isClaimed(0, 0), "the refused dust claim consumed the leaf");
        book.openOrigin(NET, TOKEN);
        this.assetWith(e, TOKEN, BOB, 999_999_999);
        _assert(bridge.isClaimed(0, 0), "the dust leaf is claimed once the route is open");
        _assert(adapter.circulating() == 0, "dust mints nothing");
    }

    function test_AClaimToTheZeroAddressRevertsOnTheRealBridgeAndTheLeafStaysUnclaimed() public {
        SplAdapter adapter = _setup(TOKEN, SALT);
        Exit memory e = _exit(_leaf(0, NET, TOKEN, CHAIN, address(0), 700_000, _metadata()));
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.RecipientRefused.selector, address(0)));
        this.assetWith(e, TOKEN, address(0), 700_000);
        _assert(!bridge.isClaimed(0, 0), "the claim to 0 consumed the leaf");
        _assert(adapter.circulating() == 0, "nothing minted");
    }

    function test_RefusingOneMappedOriginLeavesAnotherOriginsClaimLanding() public {
        _setup(TOKEN, SALT);
        address token2 = address(0x7E58);
        SplAdapter second = SplAdapter(_setup(NET, token2, NAME, SYMBOL, 6, 6, SALT2, false));
        _refuseOrigin(TOKEN);
        _claimAsset(token2, ALICE, 123_000);
        _assert(second.circulating() == 123_000, "the other origin's claim landed");
        Exit memory e = _exit(_leaf(0, NET, TOKEN, CHAIN, ALICE, 1, _metadata()));
        vm.expectRevert(_notCarried());
        this.assetWith(e, TOKEN, ALICE, 1);
    }

    function test_RefusingEthStopsAnEthClaimAssetAndAClaimMessageWithValueButNotAZeroValueMessageNorTheExit() public {
        SplAdapter eth = SplAdapter(_setupEth(SALT));
        eth.ensurePassThrough();
        Receiver r = new Receiver();
        _claimMessage(address(r), 1 ether);
        _claimAsset(address(0), ALICE, 2 ether);
        uint256 supply = eth.circulating();
        _assert(supply == 3_000_000_000, "the open route mints");
        // Refusing ETH's key, the one the WETH slot's adapter carries.
        vm.prank(REFUSER);
        book.refuseOrigin(0, address(0), bytes32(0), "r", "u");
        Exit memory a = _exit(_leaf(0, NET, address(0), CHAIN, ALICE, 1 ether, _metadata()));
        vm.expectRevert(_notCarried());
        this.assetWith(a, address(0), ALICE, 1 ether);
        Exit memory m = _exit(_leaf(1, NET, SENDER, CHAIN, address(r), 1 ether, ""));
        vm.expectRevert(_notCarried());
        this.messageWith(m, address(r), 1 ether);
        _assert(eth.circulating() == supply, "a refused claim minted");
        // A zero-value message still lands and runs the hook; it mints nothing.
        uint256 calls = r.calls();
        _claimMessage(address(r), 0);
        _assert(r.calls() == calls + 1 && eth.circulating() == supply, "the zero-value message");
        // ETH out (bridgeAsset of the WETH) still works.
        _approveAll(eth, ALICE);
        vm.prank(ALICE);
        bridge.bridgeAsset(NET, BOB, 0.5 ether, address(eth), false, "");
        _assert(eth.circulating() == supply - 500_000_000, "the exit while refused");
        // After openOrigin ETH claims land again.
        book.openOrigin(0, address(0));
        this.messageWith(m, address(r), 1 ether);
        _assert(eth.circulating() == supply - 500_000_000 + 1_000_000_000, "the claim after openOrigin");
    }

    function test_RefusingWeth9sOriginDoesNotStopEthClaims() public {
        SplAdapter eth = SplAdapter(_setupEth(SALT));
        vm.prank(REFUSER);
        book.refuseOrigin(NET, address(0xC02a), bytes32(0), "r", "u");
        _claimMessage(ALICE, 1 ether);
        _claimAsset(address(0), ALICE, 1 ether);
        _assert(eth.circulating() == 2_000_000_000, "ETH still lands");
    }

    function test_AfterACutoverWithTheOriginRefusedMigrationIsRefusedAndTheLegacyFormsExitStillWorks() public {
        SplAdapter first = _setup(TOKEN, SALT);
        _claimAsset(TOKEN, ALICE, 1_000_000);
        SplAdapter second = SplAdapter(_setup(NET, TOKEN, NAME, SYMBOL, 6, 6, SALT2, true));
        _refuseOrigin(TOKEN);
        _approveAll(first, ALICE);
        vm.expectRevert(_notCarried());
        vm.prank(ALICE);
        bridge.migrateLegacyToken(address(first), 1_000_000, "");
        _assert(second.circulating() == 0 && first.circulating() == 1_000_000, "a refused migration moved funds");
        vm.prank(ALICE);
        bridge.bridgeAsset(NET, BOB, 300_000, address(first), false, "");
        _assert(first.circulating() == 700_000, "the legacy form's exit works");
        // After openOrigin the holder migrates.
        book.openOrigin(NET, TOKEN);
        vm.prank(ALICE);
        bridge.migrateLegacyToken(address(first), 700_000, "");
        _assert(MockWrapper(second.wrapper()).balanceOf(ALICE) == 700_000, "migrated");
    }

    function test_AFactoryWhoseWriterBitIsRevokedCanMapNothing() public {
        book.setWriter(address(factory), false);
        address prepared_ = factory.prepare(NAME, SYMBOL, 6, 6, SALT);
        vm.expectRevert(AssetBook.NotWriter.selector);
        factory.finish(NET, TOKEN, prepared_, NAME, SYMBOL, 6, 6, false);
        _assert(bridge.tokenInfoToWrappedToken(_key(NET, TOKEN)) == address(0), "mapped by a revoked writer");
    }

    // ----- the live form check is pinned to the real bridge's key and WETH getter -----

    function _remap(AssetBook next, address token, address form) internal {
        uint32[] memory n = new uint32[](1);
        address[] memory o = new address[](1);
        address[] memory f = new address[](1);
        n[0] = NET;
        o[0] = token;
        f[0] = form;
        vm.prank(address(next));
        bridge.setMultipleSovereignTokenAddress(n, o, f, new bool[](1));
    }

    function test_TheLiveFormCheckFollowsTheRealBridgesKeyAndWethGetter() public {
        address token2 = address(0x7E58);
        SplAdapter erc = _setup(TOKEN, SALT);
        address eth = _setupEth(SALT2);
        SplAdapter erc2 = SplAdapter(_setup(NET, token2, NAME, SYMBOL, 6, 6, keccak256("third salt"), false));
        _assert(
            bridge.tokenInfoToWrappedToken(factory.tokenKey(NET, TOKEN)) == address(erc),
            "the factory's key is the bridge's"
        );
        _assert(bridge.WETHToken() == eth, "the ETH form is the bridge's WETH");
        _assert(
            bridge.tokenInfoToWrappedToken(factory.tokenKey(0, address(0))) == address(0), "no ETH key on the bridge"
        );
        factory.setUriBase("https://u/");
        (bytes32 a1, uint8 b1) = metadataAccountOf(erc.mintId());
        vm.prank(BOB);
        factory.metadata(NET, TOKEN, a1, b1);
        (bytes32 a2, uint8 b2) = metadataAccountOf(SplAdapter(eth).mintId());
        vm.prank(BOB);
        factory.metadataEth(a2, b2);
        factory.updateMetadataUri(NET, TOKEN, "https://a/");
        factory.updateMetadataUri(0, address(0), "https://a/");

        AssetBook next =
            new AssetBook(_config(address(bridge), address(book)), new address[](0), new IAssetBook.Grandfathered[](0));
        book.setBridgeManager(address(next));
        factory.updateMetadataUri(NET, TOKEN, "https://c/");
        factory.updateMetadataUri(0, address(0), "https://c/");

        _remap(next, TOKEN, address(0xBEEF));
        vm.expectRevert(SplAdapterFactory.RetiredForm.selector);
        factory.updateMetadataUri(NET, TOKEN, "https://d/");
        vm.expectRevert(SplAdapterFactory.RetiredForm.selector);
        factory.updateMetadata(NET, TOKEN, NAME, SYMBOL, "https://b/", bytes32(0), false);
        factory.updateMetadataUri(0, address(0), "https://d/");

        vm.prank(address(next));
        bridge.setSovereignWETHAddress(address(0xBEEF2), false);
        vm.expectRevert(SplAdapterFactory.RetiredForm.selector);
        factory.updateMetadataUri(0, address(0), "https://e/");
        vm.prank(address(next));
        bridge.setSovereignWETHAddress(eth, false);
        factory.updateMetadataUri(0, address(0), "https://f/");

        _remap(next, token2, address(0xBEEF3));
        (bytes32 a3, uint8 b3) = metadataAccountOf(erc2.mintId());
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.RetiredForm.selector);
        factory.metadata(NET, token2, a3, b3);
        factory.metadata(NET, token2, a3, b3);
    }

    /// @dev External hops, so that `vm.expectRevert` takes the claim's own revert (not the cheatcode-adjacent calls).
    function assetWith(Exit memory e, address token, address to, uint256 amount) external {
        _assetWith(e, token, to, amount);
    }

    function messageWith(Exit memory e, address to, uint256 amount) external {
        _messageWith(e, to, amount);
    }
}
