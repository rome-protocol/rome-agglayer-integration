// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {HELPER_PROGRAM, SPL_CACHED, CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {IBridgeL2} from "./legacy/IBridgeL2.sol";
import {RomeGasPlaceholder} from "../src/RomeGasPlaceholder.sol";
import {SplAdapterV1 as SplAdapter} from "./legacy/SplAdapterV1.sol";
import {SplAdapterFactoryV1 as SplAdapterFactory} from "./legacy/SplAdapterFactoryV1.sol";
import {
    MockHelper,
    MockSystemProgram,
    MockCpi,
    MockSplCached,
    MockWrapper,
    MockRomeSplFactory
} from "./mocks/RomeMocks.sol";

// The adapter and its factory against the REAL, unchanged bridge: the published compiled
// AgglayerBridgeL2 behind the published compiled TransparentUpgradeableProxy, and the published compiled
// sovereign global exit root manager, all loaded from the pinned submodule's `compiled-contracts` with
// `vm.readFile` and `vm.parseJsonBytes` (nothing is imported: the AGPL source is not touched, and the
// bridge below is only an interface of our own, written from its public ABI). The Rome precompiles and
// the SPL wrapper are doubles, as in the other tests. This is what the doubles in `BridgeMock` stand in
// for: the real bridge's claim, send, migration and WETH paths with the factory as its bridge manager.

/// @dev What the test calls on the real bridge, written from its public ABI (v12.2.3, AgglayerBridgeL2).
interface ICompiledBridge is IBridgeL2 {
    function initialize(
        uint32 networkID_,
        address gasTokenAddress,
        uint32 gasTokenNetwork,
        address globalExitRootManager,
        address polygonRollupManager,
        bytes memory gasTokenMetadata,
        address bridgeManager,
        address sovereignWETHAddress,
        bool sovereignWETHAddressIsNotMintable,
        address emergencyBridgePauser,
        address emergencyBridgeUnpauser,
        address proxiedTokensManager
    ) external;

    function WETHToken() external view returns (address);
    function depositCount() external view returns (uint256);
    function getRoot() external view returns (bytes32);
    function isClaimed(uint32 leafIndex, uint32 sourceBridgeNetwork) external view returns (bool);
    function localBalanceTree(bytes32 tokenInfoHash) external view returns (uint256);
    function wrappedAddressIsNotMintable(address token) external view returns (bool);
    function wrappedTokenToTokenInfo(address token) external view returns (uint32 originNetwork, address originToken);

    function claimAsset(
        bytes32[32] memory smtProofLocalExitRoot,
        bytes32[32] memory smtProofRollupExitRoot,
        uint256 globalIndex,
        bytes32 mainnetExitRoot,
        bytes32 rollupExitRoot,
        uint32 originNetwork,
        address originTokenAddress,
        uint32 destinationNetwork,
        address destinationAddress,
        uint256 amount,
        bytes memory metadata
    ) external;

    function claimMessage(
        bytes32[32] memory smtProofLocalExitRoot,
        bytes32[32] memory smtProofRollupExitRoot,
        uint256 globalIndex,
        bytes32 mainnetExitRoot,
        bytes32 rollupExitRoot,
        uint32 originNetwork,
        address originAddress,
        uint32 destinationNetwork,
        address destinationAddress,
        uint256 amount,
        bytes memory metadata
    ) external;

    function bridgeAsset(
        uint32 destinationNetwork,
        address destinationAddress,
        uint256 amount,
        address token,
        bool forceUpdateGlobalExitRoot,
        bytes memory permitData
    ) external payable;

    function migrateLegacyToken(address legacyTokenAddress, uint256 amount, bytes memory permitData) external;
}

/// @dev What the test calls on the real sovereign global exit root manager.
interface ICompiledGer {
    function initialize(address globalExitRootUpdater, address globalExitRootRemover) external;
    function insertGlobalExitRoot(bytes32 newRoot) external;
    function globalExitRootMap(bytes32 root) external view returns (uint256);
}

/// @dev The default ERC-20 the real bridge builds on a claim.
interface IDefaultErc20 {
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function balanceOf(address account) external view returns (uint256);
}

/// @dev A contract that receives a claim or a message: it has code, so the adapter pays it in one place.
contract Receiver {
    address public lastOrigin;
    uint32 public lastNetwork;
    uint256 public calls;

    function onMessageReceived(address originAddress, uint32 originNetwork, bytes calldata) external payable {
        lastOrigin = originAddress;
        lastNetwork = originNetwork;
        calls += 1;
    }
}

contract SplAdapterCompiledBridgeTest {
    Vm internal constant vm = Vm(VM_ADDRESS);

    string internal constant COMPILED = "lib/agglayer-contracts/compiled-contracts/";

    /// @dev This chain's network id on the bridge, and the network the foreign tokens come from.
    uint32 internal constant CHAIN = 5;
    uint32 internal constant NET = 0;

    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant PROXY_ADMIN = address(0xAD);
    address internal constant TOKEN = address(0x7E57);
    address internal constant TOKEN2 = address(0x7E58);
    address internal constant SENDER = address(0x5E4D);
    bytes32 internal constant SALT = keccak256("compiled bridge test mint salt");
    bytes32 internal constant SALT2 = keccak256("compiled bridge test second salt");
    string internal constant NAME = "Tether USD";
    string internal constant SYMBOL = "USDT";

    ICompiledBridge internal bridge;
    ICompiledGer internal ger;
    MockRomeSplFactory internal rome;
    SplAdapterFactory internal factory;
    Receiver internal receiver;
    uint256 internal claimCount;

    function setUp() public {
        vm.etch(HELPER_PROGRAM, address(new MockHelper()).code);
        vm.etch(SPL_CACHED, address(new MockSplCached()).code);
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new MockSystemProgram()).code);
        vm.etch(CPI_PROGRAM, address(new MockCpi()).code);
        rome = new MockRomeSplFactory();
        receiver = new Receiver();
        address gasToken = address(new RomeGasPlaceholder());

        // The bridge's implementation first. The sovereign global exit root manager is built for the
        // bridge's proxy address (an immutable) and the bridge is initialized with the manager and the
        // factory, so the proxy address is worked out before anything is deployed after the implementation.
        address bridgeImpl = _create("AgglayerBridgeL2", "");
        uint64 nonce = vm.getNonce(address(this));
        address bridgeProxy = vm.computeCreateAddress(address(this), nonce + 3);

        // nonce: the global exit root manager's implementation.
        address gerImpl = _create("GlobalExitRootManagerL2SovereignChain", abi.encode(bridgeProxy));
        // nonce + 1: its proxy, initialized with this contract as the updater and the remover.
        ger = ICompiledGer(
            _create(
                "TransparentUpgradeableProxy",
                abi.encode(
                    gerImpl, PROXY_ADMIN, abi.encodeCall(ICompiledGer.initialize, (address(this), address(this)))
                )
            )
        );
        // nonce + 2: the factory, which holds the bridge-manager role from the first block.
        factory = new SplAdapterFactory(bridgeProxy, address(rome), address(this));
        // nonce + 3: the bridge's proxy, with no initialization data: the bridge's initializer deploys its
        // own WETH through the proxy, so it runs after the proxy exists, from the deployer (the only
        // caller the implementation allows), as the bridge's own deployment does.
        bridge = ICompiledBridge(_create("TransparentUpgradeableProxy", abi.encode(bridgeImpl, PROXY_ADMIN, "")));
        _assert(address(bridge) == bridgeProxy, "the bridge proxy is not where the manager expects it");
        // A non-zero gas token (Rome's placeholder), the factory as the bridge manager and no sovereign
        // WETH, so the bridge builds its own.
        bridge.initialize(
            CHAIN,
            gasToken,
            0,
            address(ger),
            address(0),
            abi.encode("Rome Gas Placeholder", "RGP", uint8(18)),
            address(factory),
            address(0),
            false,
            address(0),
            address(0),
            PROXY_ADMIN
        );
    }

    // ----- helpers -----

    function _assert(bool ok, string memory why) internal pure {
        require(ok, why);
    }

    /// @dev Deploys a compiled contract: its creation code from the submodule's artifact, then the
    /// ABI-encoded constructor arguments.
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

    /// @dev The leaf the bridge hashes for a claim or a send.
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

    /// @dev The root of a tree whose only non-empty leaf is `leaf` at `index`, with the proof of that leaf:
    /// every sibling is the root of an empty subtree.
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

    /// @dev What a claim carries besides the leaf's own fields.
    struct Exit {
        uint256 globalIndex;
        bytes32 mainnetRoot;
        bytes32 rollupRoot;
        bytes32[32] proof;
    }

    /// @dev A mainnet exit: puts the leaf alone in a fresh tree at the next index, inserts the global exit
    /// root of that tree through the sovereign manager, and returns what a claim carries.
    function _exit(bytes32 leaf) internal returns (Exit memory e) {
        uint32 index = uint32(claimCount++);
        (e.mainnetRoot, e.proof) = _tree(leaf, index);
        e.rollupRoot = keccak256("rollup exit root");
        ger.insertGlobalExitRoot(keccak256(abi.encodePacked(e.mainnetRoot, e.rollupRoot)));
        // The mainnet flag (bit 64) and the leaf index.
        e.globalIndex = (uint256(1) << 64) + index;
    }

    function _noProof() internal pure returns (bytes32[32] memory none) {}

    function _claimAssetWith(Exit memory e, address token, address to, uint256 amount) internal {
        bridge.claimAsset(
            e.proof, _noProof(), e.globalIndex, e.mainnetRoot, e.rollupRoot, NET, token, CHAIN, to, amount, _metadata()
        );
    }

    function _claimAsset(address token, address to, uint256 amount) internal {
        _claimAssetWith(_exit(_leaf(0, NET, token, CHAIN, to, amount, _metadata())), token, to, amount);
    }

    function _claimMessage(address to, uint256 amount) internal {
        Exit memory e = _exit(_leaf(1, NET, SENDER, CHAIN, to, amount, ""));
        bridge.claimMessage(
            e.proof, _noProof(), e.globalIndex, e.mainnetRoot, e.rollupRoot, NET, SENDER, CHAIN, to, amount, ""
        );
    }

    /// @dev The owner's setup, which needs no first claim (a curated token): this contract is the factory's owner.
    function _ownerSetup(address token) internal returns (SplAdapter adapter) {
        adapter = SplAdapter(factory.setup(NET, token, NAME, SYMBOL, 6, SALT));
    }

    function _splBalance(SplAdapter adapter, address account) internal view returns (uint256) {
        return MockSplCached(SPL_CACHED).bal(adapter.mintId(), account);
    }

    // ----- the real bridge is wired as the tests assume -----

    function test_TheFactoryHoldsTheRealBridgesManagerRole() public view {
        _assert(bridge.bridgeManager() == address(factory), "the factory is not the bridge manager");
        _assert(bridge.networkID() == CHAIN, "network id");
        _assert(bridge.WETHToken() != address(0), "the bridge built no WETH of its own");
        _assert(ger.globalExitRootMap(keccak256("never inserted")) == 0, "a root that was never inserted");
    }

    // ----- setup against the real bridge -----

    function test_SetupMapsTheTokenOnTheRealBridge() public {
        SplAdapter adapter = _ownerSetup(TOKEN);
        bytes32 k = _key(NET, TOKEN);
        _assert(bridge.tokenInfoToWrappedToken(k) == address(adapter), "the bridge does not map the adapter");
        (uint32 n, address t) = bridge.wrappedTokenToTokenInfo(address(adapter));
        _assert(n == NET && t == TOKEN, "the bridge's origin of the adapter");
        _assert(!bridge.wrappedAddressIsNotMintable(address(adapter)), "mapped as not mintable");
        _assert(factory.adapterOf(factory.tokenKey(NET, TOKEN)) == address(adapter), "the factory's registry");
        _assert(adapter.wrapper() != address(0) && adapter.mintId() != bytes32(0), "no mint or wrapper");
        _assert(factory.pending(factory.tokenKey(NET, TOKEN)) == address(0), "a pending record is left");
    }

    function test_BeginThenFinishMapsTheTokenOnTheRealBridge() public {
        address adapter = factory.begin(NET, TOKEN, NAME, SYMBOL, 6, SALT);
        _assert(bridge.tokenInfoToWrappedToken(_key(NET, TOKEN)) == address(0), "mapped after begin only");
        _assert(factory.finish(NET, TOKEN) == adapter, "finish returns another adapter");
        _assert(bridge.tokenInfoToWrappedToken(_key(NET, TOKEN)) == adapter, "not mapped after finish");
        // The mint salt is the caller's own: a second token set up with another salt gets another mint.
        SplAdapter other = SplAdapter(factory.setup(NET, TOKEN2, NAME, SYMBOL, 6, SALT2));
        _assert(other.mintSalt() == SALT2 && SplAdapter(adapter).mintSalt() == SALT, "the salts");
        _assert(other.mintId() != SplAdapter(adapter).mintId(), "two setups share a mint");
    }

    function test_AStrangerSetsUpOnlyAfterTheRealBridgeBuiltTheDefaultErc20() public {
        factory.setOpenSetup(true);
        vm.expectRevert(SplAdapterFactory.NotClaimedYet.selector);
        vm.prank(ALICE);
        factory.setup(NET, TOKEN, NAME, SYMBOL, 6, SALT);

        // A claim builds the default ERC-20 from the verified leaf; the guard then reads it.
        _claimAsset(TOKEN, ALICE, 1_000_000);
        address d = bridge.tokenInfoToWrappedToken(_key(NET, TOKEN));
        _assert(d.code.length != 0, "the claim built no default ERC-20");
        _assert(IDefaultErc20(d).decimals() == 6, "default decimals");
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        vm.prank(ALICE);
        factory.setup(NET, TOKEN, NAME, SYMBOL, 18, SALT);
        vm.expectRevert(SplAdapterFactory.MetadataMismatch.selector);
        vm.prank(ALICE);
        factory.setup(NET, TOKEN, NAME, "USDX", 6, SALT);

        vm.prank(ALICE);
        address adapter = factory.setup(NET, TOKEN, NAME, SYMBOL, 6, SALT);
        _assert(bridge.tokenInfoToWrappedToken(_key(NET, TOKEN)) == adapter, "not remapped to the adapter");
        // The token is now on its adapter, so the guard refuses another setup.
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.AlreadyMapped.selector, adapter));
        vm.prank(ALICE);
        factory.setup(NET, TOKEN, NAME, SYMBOL, 6, SALT);
    }

    // ----- claimAsset -----

    function test_ClaimAssetToAUserPaysTheSplAmount() public {
        SplAdapter adapter = _ownerSetup(TOKEN);
        _claimAsset(TOKEN, ALICE, 1_000_000);
        MockWrapper w = MockWrapper(adapter.wrapper());
        _assert(w.balanceOf(ALICE) == 1_000_000, "the user's balance");
        _assert(_splBalance(adapter, ALICE) == 1_000_000, "the user's SPL balance");
        _assert(w.totalSupply() == 1_000_000 && adapter.circulating() == 1_000_000, "supply");
        _assert(bridge.localBalanceTree(_key(NET, TOKEN)) == 1_000_000, "the bridge booked another amount");
        _assert(bridge.isClaimed(0, 0), "the claim is not marked");
        _assert(MockSplCached(SPL_CACHED).lastMinter(adapter.mintId()) == address(adapter), "who minted");
    }

    function test_ClaimAssetToAContractMintsToItsOwnTokenAccount() public {
        SplAdapter adapter = _ownerSetup(TOKEN);
        _claimAsset(TOKEN, address(receiver), 750_000);
        _assert(_splBalance(adapter, address(receiver)) == 750_000, "the contract's own token account");
        // Rome's wrapper shows a contract only its escrow ledger, which a claim does not touch.
        _assert(MockWrapper(adapter.wrapper()).balanceOf(address(receiver)) == 0, "a contract's escrow ledger");
        _assert(bridge.localBalanceTree(_key(NET, TOKEN)) == 750_000, "the bridge booked another amount");
    }

    function test_ASecondClaimOfTheSameLeafIsRefusedByTheRealBridge() public {
        _ownerSetup(TOKEN);
        Exit memory e = _exit(_leaf(0, NET, TOKEN, CHAIN, ALICE, 5, _metadata()));
        _claimAssetWith(e, TOKEN, ALICE, 5);
        vm.expectRevert(bytes4(keccak256("AlreadyClaimed()")));
        this.replay(e, TOKEN, ALICE, 5);
    }

    /// @dev An external hop, so that `vm.expectRevert` takes the claim's own revert.
    function replay(Exit memory e, address token, address to, uint256 amount) external {
        _claimAssetWith(e, token, to, amount);
    }

    // ----- bridgeAsset out -----

    function test_BridgeAssetOutBurnsIntoTheEscrowAndBooksTheLeaf() public {
        SplAdapter adapter = _ownerSetup(TOKEN);
        _claimAsset(TOKEN, ALICE, 1_000_000);
        MockWrapper w = MockWrapper(adapter.wrapper());

        // The bridge cannot take the tokens before the user lets the adapter move them.
        vm.expectRevert();
        vm.prank(ALICE);
        bridge.bridgeAsset(NET, BOB, 400_000, address(adapter), false, "");

        vm.prank(ALICE);
        w.approve(address(adapter), 400_000);
        vm.prank(ALICE);
        bridge.bridgeAsset(NET, BOB, 400_000, address(adapter), false, "");

        _assert(w.balanceOf(ALICE) == 600_000, "the user's balance after the send");
        _assert(adapter.escrow() == 400_000 && adapter.circulating() == 600_000, "escrow and circulating");
        _assert(bridge.localBalanceTree(_key(NET, TOKEN)) == 600_000, "the bridge booked another amount");
        // The exit leaf carries the origin token and the metadata the adapter answers with (d, never m).
        (bytes32 expected,) = _tree(_leaf(0, NET, TOKEN, NET, BOB, 400_000, _metadata()), 0);
        _assert(bridge.depositCount() == 1, "deposit count");
        _assert(bridge.getRoot() == expected, "the exit leaf is not the one the origin expects");
    }

    // ----- migrateLegacyToken -----

    function test_MigrateFromTheDefaultErc20MovesTheHolderToTheAdapter() public {
        factory.setOpenSetup(true);
        // A claim before any setup: the user holds the default ERC-20.
        _claimAsset(TOKEN, ALICE, 1_000_000);
        address d = bridge.tokenInfoToWrappedToken(_key(NET, TOKEN));
        _assert(IDefaultErc20(d).balanceOf(ALICE) == 1_000_000, "the default ERC-20 balance");

        vm.prank(BOB);
        SplAdapter adapter = SplAdapter(factory.setup(NET, TOKEN, NAME, SYMBOL, 6, SALT));
        vm.prank(ALICE);
        bridge.migrateLegacyToken(d, 600_000, "");

        _assert(IDefaultErc20(d).balanceOf(ALICE) == 400_000, "the default ERC-20 was not burned");
        _assert(MockWrapper(adapter.wrapper()).balanceOf(ALICE) == 600_000, "the adapter balance");
        _assert(_splBalance(adapter, ALICE) == 600_000, "the SPL balance");
        // The bridge books the claim once; a migration moves nothing in its local balance.
        _assert(bridge.localBalanceTree(_key(NET, TOKEN)) == 1_000_000, "the booked amount moved");

        // The rest can follow, and a token that is already current cannot be migrated.
        vm.prank(ALICE);
        bridge.migrateLegacyToken(d, 400_000, "");
        _assert(MockWrapper(adapter.wrapper()).balanceOf(ALICE) == 1_000_000, "the whole balance");
        vm.expectRevert(bytes4(keccak256("TokenAlreadyUpdated()")));
        vm.prank(ALICE);
        bridge.migrateLegacyToken(address(adapter), 1, "");
    }

    function test_MigrateFromAnEarlierAdapterMovesTheHolderToTheNewOne() public {
        SplAdapter first = _ownerSetup(TOKEN);
        _claimAsset(TOKEN, ALICE, 1_000_000);

        // The owner moves the token to a new adapter (the first was a bad setup, say).
        SplAdapter second = SplAdapter(factory.ownerSetup(NET, TOKEN, NAME, SYMBOL, 6, 6, "", SALT2));
        _assert(bridge.tokenInfoToWrappedToken(_key(NET, TOKEN)) == address(second), "not remapped");

        MockWrapper w1 = MockWrapper(first.wrapper());
        MockWrapper w2 = MockWrapper(second.wrapper());
        vm.prank(ALICE);
        w1.approve(address(first), 600_000);
        vm.prank(ALICE);
        bridge.migrateLegacyToken(address(first), 600_000, "");

        _assert(w1.balanceOf(ALICE) == 400_000, "the earlier adapter was not emptied");
        _assert(first.escrow() == 600_000, "the earlier adapter's escrow");
        _assert(w2.balanceOf(ALICE) == 600_000, "the new adapter's balance");
        _assert(_splBalance(second, ALICE) == 600_000, "the new adapter's SPL balance");

        // The new adapter is the one the bridge sends out of, and a migration cannot run backwards.
        vm.expectRevert(bytes4(keccak256("TokenAlreadyUpdated()")));
        vm.prank(ALICE);
        bridge.migrateLegacyToken(address(second), 1, "");
    }

    // ----- ETH as WETH -----

    function test_ClaimMessageMintsTheEthAdapterAsWeth() public {
        address bridgesOwnWeth = bridge.WETHToken();
        SplAdapter eth = SplAdapter(factory.setupEth("", SALT, false));
        _assert(bridge.WETHToken() == address(eth), "the bridge's WETH is not the ETH adapter");
        _assert(bridgesOwnWeth != address(eth), "the bridge kept its own WETH");
        _assert(!bridge.wrappedAddressIsNotMintable(address(eth)), "WETH mapped as not mintable");

        // 1 ETH to a contract: minted to its own token account, then its message hook runs.
        _claimMessage(address(receiver), 1 ether);
        _assert(receiver.calls() == 1 && receiver.lastOrigin() == SENDER && receiver.lastNetwork() == NET, "the hook");
        _assert(_splBalance(eth, address(receiver)) == 1_000_000_000, "the contract's SPL, 9 decimals");
        _assert(bridge.localBalanceTree(_key(0, address(0))) == 1 ether, "the bridge booked another amount");

        // 2 ETH to a user, who then sends part of it back out as WETH.
        _claimMessage(ALICE, 2 ether);
        MockWrapper w = MockWrapper(eth.wrapper());
        _assert(w.balanceOf(ALICE) == 2_000_000_000, "the user's balance");
        vm.prank(ALICE);
        w.approve(address(eth), 500_000_000);
        vm.prank(ALICE);
        bridge.bridgeAsset(NET, BOB, 0.5 ether, address(eth), false, "");
        _assert(w.balanceOf(ALICE) == 1_500_000_000, "the user's balance after the send");
        (bytes32 expected,) = _tree(_leaf(0, 0, address(0), NET, BOB, 0.5 ether, ""), 0);
        _assert(bridge.getRoot() == expected, "the WETH exit leaf");
    }
}
