// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {HELPER_PROGRAM, SPL_CACHED, CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {MintReader} from "../src/MintReader.sol";
import {RomeGasPlaceholder} from "../src/RomeGasPlaceholder.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {MockHelper, MockSystemProgram, MockCpi, MockSplCached, MockRomeSplFactory, MockE1} from "./mocks/RomeMocks.sol";
import {ICompiledBridge, ICompiledGer} from "./SplAdapterCompiledBridge.t.sol";

/// @dev The cheatcodes Vm.sol does not list (it is a shared file): typed JSON reads of the vector.
interface VmJson {
    function parseJsonBytes32(string calldata json, string calldata key) external pure returns (bytes32);
    function parseJsonBytes32Array(string calldata json, string calldata key) external pure returns (bytes32[] memory);
    function parseJsonAddress(string calldata json, string calldata key) external pure returns (address);
}

/// @dev The compiled GER manager's calls the drill makes (AgglayerGERL2): the injection, the removal.
interface IClaimGer is ICompiledGer {
    function removeGlobalExitRoots(bytes32[] memory hashes) external;
}

/// @dev The compiled bridge's calls the drill makes beyond ICompiledBridge.
interface IClaimBridge is ICompiledBridge {
    function activateEmergencyState() external;
    function deactivateEmergencyState() external;
    function unsetMultipleClaims(uint256[] memory globalIndexes) external;
}

/// @dev The bridge's own refusals, by their names (the compiled ABI's errors).
interface IClaimErrors {
    error GlobalExitRootInvalid();
    error InvalidSmtProof();
    error InvalidGlobalIndex();
}

// A claim of an ETH leaf with amount 0, built offline as the pinned `claimAsset` checks it: a one-leaf mainnet exit tree holding the leaf at index i,
// G* = keccak256(mainnetExitRoot*, rollupExitRoot) injected by the updater (the AggOracle committee is skipped here: `compiled-contracts/` holds no compiled
// committee), and the global index 2^64 + i. It runs on the pinned, unchanged compiled AgglayerBridgeL2 and AgglayerGERL2, deployed as
// SplAdapterCompiledBridgeV2.t.sol deploys them (nothing of the AGPL source is imported), with the factory's ETH adapter in the WETH slot.
//
// The vector, `test/fixtures/bridge-claim.json`, is a stored vector; this test recomputes the leaf, the tree, the proof, G* and the global index itself,
// so two implementations agree on every byte.
contract BridgeClaimVectorTest {
    Vm internal constant vm = Vm(VM_ADDRESS);
    VmJson internal constant vj = VmJson(VM_ADDRESS);

    string internal constant COMPILED = "lib/agglayer-contracts/compiled-contracts/";
    string internal constant VECTOR = "test/fixtures/bridge-claim.json";
    address internal constant PROXY_ADMIN = address(0xAD);
    address internal constant REFUSER = address(0x4EF);
    bytes32 internal constant SALT = keccak256("eth adapter salt");

    IClaimBridge internal bridge;
    IClaimGer internal ger;
    string internal json;

    uint32 internal net; // the Rome test chain bridge's networkID in the vector
    address internal wallet; // the test wallet
    uint256 internal index; // the leaf's index i
    bytes32 internal rollupRoot;
    bytes32 internal mainnetRoot;
    bytes32 internal gStar;
    bytes32[32] internal proof;
    uint256 internal globalIndex;

    function setUp() public {
        json = vm.readFile(VECTOR);
        net = uint32(vm.parseJsonUint(json, ".inputs.networkID"));
        wallet = vj.parseJsonAddress(json, ".inputs.wallet");
        index = vm.parseJsonUint(json, ".inputs.index");
        rollupRoot = vj.parseJsonBytes32(json, ".inputs.rollupExitRoot");
        mainnetRoot = vj.parseJsonBytes32(json, ".claim.mainnetExitRoot");
        gStar = vj.parseJsonBytes32(json, ".claim.ger");
        globalIndex = vm.parseJsonUint(json, ".claim.globalIndex");
        bytes32[] memory p = vj.parseJsonBytes32Array(json, ".claim.proof");
        require(p.length == 32, "the proof has 32 siblings");
        for (uint256 i = 0; i < 32; i++) {
            proof[i] = p[i];
        }

        vm.etch(HELPER_PROGRAM, address(new MockHelper()).code);
        vm.etch(SPL_CACHED, address(new MockSplCached()).code);
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new MockSystemProgram()).code);
        vm.etch(CPI_PROGRAM, address(new MockCpi()).code);
        MockE1 rome = new MockE1();
        MockRomeSplFactory legacy = new MockRomeSplFactory();
        MintReader reader = new MintReader();
        address gasToken = address(new RomeGasPlaceholder());

        address bridgeImpl = _create("AgglayerBridgeL2", "");
        uint64 nonce = vm.getNonce(address(this));
        // The creations after the implementation, in order: the GER manager's implementation, its proxy, the bridge's proxy (the book reads it), the book, the factory.
        address bridgeProxy = vm.computeCreateAddress(address(this), nonce + 2);
        address gerImpl = _create("AgglayerGERL2", abi.encode(bridgeProxy));
        ger = IClaimGer(
            _create(
                "TransparentUpgradeableProxy",
                abi.encode(
                    gerImpl, PROXY_ADMIN, abi.encodeCall(ICompiledGer.initialize, (address(this), address(this)))
                )
            )
        );
        address[] memory writers = new address[](1);
        writers[0] = vm.computeCreateAddress(address(this), nonce + 4);
        bridge = IClaimBridge(_create("TransparentUpgradeableProxy", abi.encode(bridgeImpl, PROXY_ADMIN, "")));
        require(address(bridge) == bridgeProxy, "the bridge proxy is where the book expects it");
        AssetBook book = new AssetBook(
            IAssetBook.Config({
                bridge: bridgeProxy,
                mintReader: address(reader),
                romeSplFactory: address(rome),
                legacySplFactory: address(legacy),
                homeNetwork: net,
                timelock: address(this),
                refuser: REFUSER,
                predecessor: address(0),
                gasNetwork: 0,
                gasToken: gasToken
            }),
            writers,
            new IAssetBook.Grandfathered[](0)
        );
        // This contract is the pauser and the unpauser, and (below) the updater and the remover of the GER manager: the drill's holders.
        bridge.initialize(
            net,
            gasToken,
            0,
            address(ger),
            address(0),
            abi.encode("Rome Gas Placeholder", "RGP", uint8(18)),
            address(book),
            address(0),
            false,
            address(this),
            address(this),
            PROXY_ADMIN
        );
        SplAdapterFactory factory = new SplAdapterFactory(
            bridgeProxy, address(rome), address(legacy), address(this), address(book), 1_461_600, 13_733_800, ""
        );
        require(address(factory) == writers[0], "the factory is where the book expects it");
        // Factory v2's ETH adapter is the bridge's WETH, as on the Rome test chain.
        address eth = factory.prepare("Ether", "ETH", 18, 9, SALT);
        factory.finishEth(eth);
        require(bridge.WETHToken() == eth, "the ETH adapter is the WETH");
    }

    function _create(string memory name, bytes memory args) internal returns (address deployed) {
        string memory art = vm.readFile(string.concat(COMPILED, name, ".json"));
        bytes memory code = bytes.concat(vm.parseJsonBytes(art, ".bytecode"), args);
        require(code.length > args.length, "no creation code");
        assembly {
            deployed := create(0, add(code, 0x20), mload(code))
        }
        require(deployed != address(0), "deployment failed");
    }

    // The leaf and the tree, as the pinned bridge checks them (DepositContractV2 getLeafValue; DepositContractBase verifyMerkleProof).
    function _leaf() internal view returns (bytes32) {
        return keccak256(abi.encodePacked(uint8(0), uint32(0), address(0), net, wallet, uint256(0), keccak256("")));
    }

    function _tree(bytes32 leaf, uint256 at) internal pure returns (bytes32 root, bytes32[32] memory siblings) {
        bytes32 empty;
        root = leaf;
        for (uint256 h = 0; h < 32; h++) {
            siblings[h] = empty;
            root = (at >> h) & 1 == 1
                ? keccak256(abi.encodePacked(empty, root))
                : keccak256(abi.encodePacked(root, empty));
            empty = keccak256(abi.encodePacked(empty, empty));
        }
    }

    function _claim(bytes32 mainnet, bytes32[32] memory siblings, uint256 gi) internal {
        bytes32[32] memory none;
        bridge.claimAsset(siblings, none, gi, mainnet, rollupRoot, 0, address(0), net, wallet, 0, "");
    }

    function test_TheVectorIsWhatTheOfflineConstructionGives() public view {
        bytes32 leaf = _leaf();
        require(vj.parseJsonBytes32(json, ".claim.leaf") == leaf, "the leaf");
        (bytes32 root, bytes32[32] memory siblings) = _tree(leaf, index);
        require(root == mainnetRoot, "mainnetExitRoot*");
        for (uint256 i = 0; i < 32; i++) {
            require(siblings[i] == proof[i], "a sibling of the proof");
        }
        require(
            keccak256(abi.encodePacked(mainnetRoot, rollupRoot)) == gStar,
            "G* is keccak256(mainnetExitRoot*, rollupExitRoot)"
        );
        require(globalIndex == (uint256(1) << 64) + index, "the global index is 2^64 + i, no other bit set");
    }

    function test_TheClaimLandsWithAmountZeroThenTheRemovalAndTheUnsetClearBoth() public {
        require(!bridge.isClaimed(uint32(index), 0), "not claimed yet");
        ger.insertGlobalExitRoot(gStar);
        _claim(mainnetRoot, proof, globalIndex);
        require(bridge.isClaimed(uint32(index), 0), "the claim landed: isClaimed(i, 0) reads true");

        // The repair: freeze, the remover removes G*, the remover unsets the claim, unfreeze.
        bridge.activateEmergencyState();
        bytes32[] memory gone = new bytes32[](1);
        gone[0] = gStar;
        ger.removeGlobalExitRoots(gone);
        require(ger.globalExitRootMap(gStar) == 0, "globalExitRootMap(G*) reads 0");
        uint256[] memory indexes = new uint256[](1);
        indexes[0] = globalIndex;
        bridge.unsetMultipleClaims(indexes);
        bridge.deactivateEmergencyState();
        require(!bridge.isClaimed(uint32(index), 0), "isClaimed(i, 0) reads false again");
    }

    function test_TheTreesOwnRootInjectedAsTheGerIsRefused() public {
        // The tree's own root injected as the global exit root: the bridge looks up hash(mainnetExitRoot, rollupExitRoot) first.
        ger.insertGlobalExitRoot(mainnetRoot);
        vm.expectRevert(IClaimErrors.GlobalExitRootInvalid.selector);
        this.claimExternal(mainnetRoot, proof, globalIndex);
    }

    function test_TheSameProofWithTheMainnetFlagClearedIsRefused() public {
        ger.insertGlobalExitRoot(gStar);
        // The flag (bit 64) cleared: the claim is read as a rollup claim, and the proof is no rollup proof.
        vm.expectRevert(IClaimErrors.InvalidSmtProof.selector);
        this.claimExternal(mainnetRoot, proof, index);
    }

    function test_TheClaimBeforeG_IsInjectedIsRefused() public {
        vm.expectRevert(IClaimErrors.GlobalExitRootInvalid.selector);
        this.claimExternal(mainnetRoot, proof, globalIndex);
    }

    function test_AGlobalIndexWithARollupBitBesideTheFlagIsRefused() public {
        ger.insertGlobalExitRoot(gStar);
        // Bit 32 set beside the mainnet flag: a rollup index in the upper half-word with the flag on.
        vm.expectRevert(IClaimErrors.InvalidGlobalIndex.selector);
        this.claimExternal(mainnetRoot, proof, globalIndex + (uint256(1) << 32));
    }

    /// @dev The refusal tests call through `this` so `expectRevert` sees the bridge's own revert.
    function claimExternal(bytes32 mainnet, bytes32[32] memory siblings, uint256 gi) external {
        _claim(mainnet, siblings, gi);
    }
}
