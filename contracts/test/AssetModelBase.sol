// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {HELPER_PROGRAM, SPL_CACHED, CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {MintReader} from "../src/MintReader.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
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
import {BridgeMock, DefaultErc20Mock} from "./mocks/BridgeMock.sol";

/// @dev The one function of OpenZeppelin's TimelockController the tests call by name (the contract itself is deployed from
/// its pinned compiled artifact, never copied).
interface ITimelock {
    function schedule(
        address target,
        uint256 value,
        bytes calldata data,
        bytes32 predecessor,
        bytes32 salt,
        uint256 delay
    ) external;
    function execute(address target, uint256 value, bytes calldata payload, bytes32 predecessor, bytes32 salt)
        external
        payable;
    function cancel(bytes32 id) external;
    function getMinDelay() external view returns (uint256);
}

/// @dev What the book and factory v2 tests share: the doubles of the Rome precompiles and the bridge, the real
/// TimelockController (the owner of the book and the factory), the MintReader, the book and a listed factory.
abstract contract AssetModelBase {
    Vm internal constant vm = Vm(VM_ADDRESS);
    MockCpi internal constant CPI = MockCpi(CPI_PROGRAM);

    string internal constant TIMELOCK_ARTIFACT = "lib/openzeppelin-timelock-5.1.0/TimelockController.json";
    /// @dev The timelock's delay is a deploy-time parameter, never a constant of the contracts: the suites run at 1 hour (the
    /// testnet default) and, in the `...ThreeDays` suites, at 3 days.
    uint256 internal DELAY = 1 hours;

    /// @dev The sovereign admin proposes, executes and cancels (the testnet), and the refuser is the fast multisig.
    address internal constant ADMIN = address(0xAD41);
    address internal constant REFUSER = address(0x4EF);
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant TOKEN = address(0x7E57);
    address internal constant TOKEN2 = address(0x7E58);
    /// @dev Network 1 is the mock bridge's own: the home chain. The tokens come from network 0 (Ethereum).
    uint32 internal constant HOME = 1;
    uint32 internal constant NET = 0;
    uint32 internal constant GAS_NET = 0;
    address internal constant GAS_TOKEN = address(0x9bF3);
    bytes32 internal constant SALT = keccak256("test mint salt");

    uint64 internal constant MINT_RENT = 1_461_600;
    uint64 internal constant METADATA_RENT = 13_733_800;

    BridgeMock internal bridge;
    /// @dev the wrapper factory: the wrapper factory of every new wrapper (it has no symbol getter). `legacy` is Rome's earlier factory, read by the
    /// book only for a grandfathered mint.
    MockE1 internal rome;
    MockRomeSplFactory internal legacy;
    MintReader internal reader;
    ITimelock internal timelock;
    AssetBook internal book;
    SplAdapterFactory internal factory;
    uint256 internal opCounter;

    /// @dev The owner of the book and the factory: the TimelockController by default. A suite that checks what is unchanged from
    /// the first factory (the fee, the open steps, the guard) overrides it with the test contract, so it calls the owner's
    /// functions directly: the timelock's own rules are checked in AssetBook.t.sol and SplAdapterFactoryV2.t.sol.
    function _owner() internal view virtual returns (address) {
        return address(timelock);
    }

    function _delay() internal view virtual returns (uint256) {
        return 1 hours;
    }

    function setUp() public virtual {
        DELAY = _delay();
        vm.etch(HELPER_PROGRAM, address(new MockHelper()).code);
        vm.etch(SPL_CACHED, address(new MockSplCached()).code);
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new MockSystemProgram()).code);
        vm.etch(CPI_PROGRAM, address(new MockCpi()).code);
        bridge = new BridgeMock();
        rome = new MockE1();
        legacy = new MockRomeSplFactory();
        reader = new MintReader();
        timelock = _timelock(DELAY, ADMIN);

        // The book lists the factory as a writer at deploy, so its address is known first: the factory is the next contract
        // this test creates after the book.
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        address[] memory writers = new address[](1);
        writers[0] = predicted;
        book = new AssetBook(_config(address(bridge), _owner(), address(0)), writers, _grandfathered());
        factory = _newFactory(address(book), _owner());
        _assert(address(factory) == predicted, "the factory is where the book expects it");
        bridge.initManager(address(book));
    }

    /// @dev A factory over `book_` with the suite's wrapper factory, legacy factory, rents and an empty uri base.
    function _newFactory(address book_, address owner_) internal returns (SplAdapterFactory) {
        return new SplAdapterFactory(
            address(bridge), address(rome), address(legacy), owner_, book_, MINT_RENT, METADATA_RENT, ""
        );
    }

    function _assert(bool ok, string memory why) internal pure {
        require(ok, why);
    }

    function _timelock(uint256 delay, address admin) internal returns (ITimelock t) {
        address[] memory who = new address[](1);
        who[0] = admin;
        t = ITimelock(vm.deployCode(TIMELOCK_ARTIFACT, abi.encode(delay, who, who, address(0))));
    }

    function _config(address bridge_, address timelock_, address predecessor_)
        internal
        view
        returns (IAssetBook.Config memory c)
    {
        c = IAssetBook.Config({
            bridge: bridge_,
            mintReader: address(reader),
            romeSplFactory: address(rome),
            legacySplFactory: address(legacy),
            homeNetwork: HOME,
            timelock: timelock_,
            refuser: REFUSER,
            predecessor: predecessor_,
            gasNetwork: GAS_NET,
            gasToken: GAS_TOKEN
        });
    }

    /// @dev The grandfather list of the tests: two mints with wrappers made before the name rule. They are set up by each test that
    /// needs them (`_grandfather`).
    function _grandfathered() internal virtual returns (IAssetBook.Grandfathered[] memory list) {
        list = new IAssetBook.Grandfathered[](0);
    }

    /// @dev the wrapper factory carries the hash of the list a book is deployed with (the book reads it at deploy).
    function _e1Carries(IAssetBook.Grandfathered[] memory list) internal {
        rome.setGrandfatherHash(keccak256(abi.encode(list)));
    }

    // ----- the timelock -----

    function _schedule(address target, bytes memory data) internal returns (bytes32 salt) {
        salt = bytes32(++opCounter);
        vm.prank(ADMIN);
        timelock.schedule(target, 0, data, bytes32(0), salt, DELAY);
        vm.warp(vm.getBlockTimestamp() + DELAY);
    }

    function _execute(address target, bytes memory data, bytes32 salt) internal {
        vm.prank(ADMIN);
        timelock.execute(target, 0, data, bytes32(0), salt);
    }

    /// @dev One operation of the owner: scheduled, the delay waited, executed.
    function _exec(address target, bytes memory data) internal {
        _execute(target, data, _schedule(target, data));
    }

    // ----- the metadata account (the factory's `metadata` takes it, with its bump) -----

    /// @dev What `_prime` leaves for the call that follows: the metadata account and its bump. A test calls `_prime` BEFORE its
    /// `vm.prank` or `vm.expectRevert`, which would otherwise be spent on the read of the adapter's mint; the call then passes
    /// `_pa, _pb` (storage reads, no external call).
    bytes32 internal _pa;
    uint8 internal _pb;

    /// @dev The metadata account and bump the System precompile double gives for `mint` (the search's own answer).
    function _metaOf(bytes32 mint) internal pure returns (bytes32 account, uint8 bump) {
        return metadataAccountOf(mint);
    }

    /// @dev The account of the adapter `f` has mapped for `key`; for a key with none, a stand-in (the call then reverts at the
    /// mapping, before the account is read).
    function _primeKey(SplAdapterFactory f, bytes32 key) internal {
        address a = f.adapterOf(key);
        if (a == address(0)) {
            _pa = bytes32(0);
            _pb = 255;
        } else {
            (_pa, _pb) = _metaOf(SplAdapter(a).mintId());
        }
    }

    function _prime(uint32 net, address token) internal {
        _primeKey(factory, keccak256(abi.encodePacked(net, token)));
    }

    function _primeEth() internal {
        _primeKey(factory, keccak256(abi.encodePacked(uint32(0), address(0))));
    }

    // ----- the factory -----

    function _claimed(address token) internal virtual {
        bridge.installDefault(NET, token, address(new DefaultErc20Mock("Tether USD", "USDT", 6)));
        _verifyOrigin(token, "Tether USD", "USDT", 6);
    }

    /// @dev The owner's confirmation of a token's values, which opens it to a stranger's `begin`.
    function _verifyOrigin(address token, string memory name_, string memory symbol_, uint8 d) internal {
        _ownerDo(address(factory), abi.encodeCall(factory.verifyOrigin, (NET, token, name_, symbol_, d)));
    }

    /// @dev Computed here, not read from the factory: an external call would be taken for the call a `vm.expectRevert` waits for.
    function _key(address token) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(NET, token));
    }

    /// @dev The owner's finish has the open `finish(origin, token)` as an overload, so its selector is named.
    bytes4 internal constant OWNER_FINISH =
        bytes4(keccak256("finish(uint32,address,address,string,string,uint8,uint8,bool)"));

    /// @dev The open `finish(origin, token)`, which anyone may call on a begun setup.
    bytes4 internal constant OPEN_FINISH = bytes4(keccak256("finish(uint32,address)"));

    /// @dev One owner operation: through the timelock when the suite's owner is the timelock, or a plain call when the test
    /// contract is the owner (a revert is passed on as it came).
    function _ownerDo(address target, bytes memory data) internal {
        if (_owner() != address(this)) return _exec(target, data);
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _finishData(
        uint32 net,
        address token,
        address adapter,
        string memory name_,
        string memory symbol_,
        uint8 d,
        uint8 m,
        bool cutover
    ) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(OWNER_FINISH, net, token, adapter, name_, symbol_, d, m, cutover);
    }

    /// @dev An open setup in two calls from this contract: `begin` (no fee), then `finish`.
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

    /// @dev The owner's two steps: `prepare` by anyone (this contract), then the owner's `finish` (through the timelock).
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
        _ownerDo(address(factory), _finishData(net, token, adapter, name_, symbol_, d, m, cutover));
    }

    /// @dev `prepare` on `f` now (by anyone), and the owner's `finish` call data for the adapter it made: what a test schedules.
    function _finishCall(
        SplAdapterFactory f,
        uint32 net,
        address token,
        string memory name_,
        string memory symbol_,
        uint8 d,
        uint8 m,
        bytes32 salt,
        bool cutover
    ) internal returns (bytes memory) {
        address adapter = f.prepare(name_, symbol_, d, m, salt);
        return _finishData(net, token, adapter, name_, symbol_, d, m, cutover);
    }

    /// @dev `prepare` of ETH now, and `finishEth(adapter)`'s call data.
    function _ethFinishCall(SplAdapterFactory f, bytes32 salt) internal returns (bytes memory) {
        return abi.encodeCall(f.finishEth, (f.prepare("Ether", "ETH", 18, 9, salt)));
    }

    /// @dev The owner's setup of `token`: the adapter, its mint, the wrapper and the mapping.
    function _ownerSetup(address token) internal returns (address adapter) {
        _setup(NET, token, "Tether USD", "USDT", 6, 6, SALT, false);
        adapter = factory.adapterOf(_key(token));
    }

    function _ownerSetupCutover(address token) internal returns (address adapter) {
        _setup(NET, token, "Tether USD", "USDT", 6, 6, SALT, true);
        adapter = factory.adapterOf(_key(token));
    }

    /// @dev ETH's two steps: `prepare("Ether", "ETH", 18, 9, salt)` by anyone, then the owner's `finishEth(adapter)`.
    function _prepareEth(bytes32 salt) internal returns (address adapter) {
        adapter = factory.prepare("Ether", "ETH", 18, 9, salt);
    }

    function _setupEth(bytes32 salt) internal returns (address adapter) {
        adapter = _prepareEth(salt);
        _ownerDo(address(factory), abi.encodeCall(factory.finishEth, (adapter)));
    }

    /// @dev Gives `holder` a balance of the canonical form of `token` through a claim, and lets that adapter take it back (a send
    /// or a migration pulls the balance from the wrapper with the holder's allowance).
    function _claim(address token, address holder, uint256 amount) internal {
        address adapter = bridge.tokenInfoToWrappedToken(_key(token));
        bridge.claimAsset(NET, token, holder, amount);
        MockWrapper w = MockWrapper(SplAdapter(adapter).wrapper());
        vm.prank(holder);
        w.approve(adapter, type(uint256).max);
    }
}
