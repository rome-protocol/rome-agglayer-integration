// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {MockWrapper, MockCpi} from "./mocks/RomeMocks.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

/// @dev The library's derivation and update data as external calls.
contract MetadataHarness {
    function pda(bytes32 mint) external view returns (bytes32) {
        return MplMetadata.adapterMetadataPda(mint);
    }

    function updateData(string memory n, string memory s, string memory u, bytes32 authority, bool lock)
        external
        pure
        returns (bytes memory)
    {
        return MplMetadata.updateData(n, s, u, authority, lock);
    }
}

contract EmptySystem {
    fallback() external {}
}

// Factory version 6: the blank-text rule at its two doors, the naming check against the wrapper factory, the SPL decimals the requester picks and the
// metadata uri the owner can change. The suite's owner is this contract, so the owner's calls are direct; the timelock's own rules are in
// SplAdapterFactoryV2.t.sol.
contract SplAdapterFactoryV6Test is AssetModelBase {
    function _owner() internal view override returns (address) {
        return address(this);
    }

    function _claimedWith(address token, uint8 d) internal {
        bridge.installDefault(NET, token, address(new DefaultErc20Mock("Tether USD", "USDT", d)));
        _verifyOrigin(token, "Tether USD", "USDT", d);
    }

    function _open() internal {
        factory.setOpenSetup(true);
    }

    function _wallet(string memory label) internal pure returns (bytes32 wallet, address evm) {
        wallet = keccak256(bytes(label));
        evm = address(uint160(uint256(keccak256(abi.encodePacked(wallet)))));
    }

    // ===== the blank-text rule at the factory's doors =====

    function test_PrepareRefusesBlankAndHiddenNamesAndSymbols() public {
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.prepare("Tether USD", "USDT ", 6, 6, SALT);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.prepare("Tether USD", " USDT", 6, 6, SALT);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.prepare("Tether USD", string(hex"e385a4"), 6, 6, SALT);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.prepare(string(hex"e1859f"), "USDT", 6, 6, SALT);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.prepare(string.concat("Tether", string(hex"e280a8"), "USD"), "USDT", 6, 6, SALT);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.prepare("Tether USD", "ABCDEFGHI JK", 6, 6, SALT);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.prepare("ABCDEFGHIJKLMNOPQRSTUVWX YZ", "USDT", 6, 6, SALT);
        // The same texts without the blank part prepare.
        _assert(factory.prepare("Tether USD", "USDT", 6, 6, SALT) != address(0), "a plain name prepares");
    }

    function test_TheOpenBeginRefusesThemBeforeAnythingIsMade() public {
        _open();
        _claimedWith(TOKEN, 6);
        vm.prank(ALICE);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.begin(NET, TOKEN, "Tether USD", "USDT ", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.begin(NET, TOKEN, string(hex"e385a4"), "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        factory.begin(NET, TOKEN, "Tether USD", string.concat("X", string(hex"e280a8")), 6, 6, SALT);
        (bytes32 wallet, address evm) = _wallet("alice");
        vm.prank(evm);
        vm.expectRevert(MplMetadata.BadName.selector);
        factory.beginFromSolana(NET, TOKEN, " Tether USD", "USDT", 6, 6, SALT, wallet, type(uint64).max);
        _assert(factory.pending(_key(TOKEN)) == address(0), "nothing was begun");
    }

    function test_AFamiliarNameStillSetsUpWithFiveWayNames() public {
        _open();
        _claimedWith(TOKEN, 6);
        vm.prank(ALICE);
        address adapter = _openSetup(factory, NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        MockWrapper wrapper = MockWrapper(SplAdapter(adapter).wrapper());
        _assert(_eq(wrapper.name(), "Tether USD (Rome)") && _eq(wrapper.symbol(), "USDT"), "the wrapper's names");
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    // ===== the wrapper's names are checked against the adapter's =====

    function test_AnOldRuleE1MakesAWrapperTheFactoryRefusesOnEveryPath() public {
        rome.setOldRoRule(true);
        _claimedWith(TOKEN, 6);
        // The owner's finish.
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        vm.expectRevert(SplAdapterFactory.NamingMismatch.selector);
        factory.finish(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        _assert(!factory.isAdapter(adapter) && factory.adapterOf(_key(TOKEN)) == address(0), "nothing was registered");
        // ETH's.
        address eth = factory.prepare("Ether", "ETH", 18, 9, keccak256("eth"));
        vm.expectRevert(SplAdapterFactory.NamingMismatch.selector);
        factory.finishEth(eth);
        _assert(bridge.WETHToken() == address(0), "no WETH was set");
        // The open finish.
        _open();
        _claimedWith(TOKEN2, 6);
        vm.prank(ALICE);
        factory.begin(NET, TOKEN2, "Tether USD", "USDT", 6, 6, keccak256("s3"));
        vm.prank(BOB);
        vm.expectRevert(SplAdapterFactory.NamingMismatch.selector);
        factory.finish(NET, TOKEN2);
    }

    function test_AnE1OfTheCurrentRuleMakesTheSameWrapperTheFactoryAccepts() public {
        _claimedWith(TOKEN, 6);
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        factory.finish(NET, TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        _assert(factory.adapterOf(_key(TOKEN)) == adapter, "set up");
        MockWrapper wrapper = MockWrapper(SplAdapter(adapter).wrapper());
        _assert(
            _eq(wrapper.name(), MplMetadata.wrapName("Tether USD"))
                && _eq(wrapper.symbol(), MplMetadata.wrapSymbol("USDT")),
            "the wrapper carries the Metaplex strings"
        );
    }

    function test_ALongNameAndASymbolOverTheLimitAreCheckedAfterTheCut() public {
        string memory name = "Interoperable Dollar Stablecoin X"; // 33 bytes: cut to 25
        string memory symbol = "STABLECOINXYZ"; // 13 bytes: cut to 10
        bridge.installDefault(NET, TOKEN, address(new DefaultErc20Mock(name, symbol, 6)));
        address adapter = factory.prepare(name, symbol, 6, 6, SALT);
        factory.finish(NET, TOKEN, adapter, name, symbol, 6, 6, false);
        MockWrapper wrapper = MockWrapper(SplAdapter(adapter).wrapper());
        _assert(_eq(wrapper.name(), "Interoperable Dollar Stab (Rome)"), "the name is cut at 25 bytes");
        _assert(_eq(wrapper.symbol(), "STABLECOIN"), "the symbol is cut at 10 bytes");
    }

    // ===== the requester picks the SPL decimals within the bounds =====

    function test_TheFloorIsNineByDefaultAndAnOwnerSettingWithAnEvent() public {
        _assert(factory.minOpenSplDecimals() == 9, "day one behaves as before");
        vm.recordLogs();
        factory.setMinOpenSplDecimals(4);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 1 && logs[0].topics[0] == keccak256("MinOpenSplDecimalsSet(uint8)"), "event");
        _assert(abi.decode(logs[0].data, (uint8)) == 4 && factory.minOpenSplDecimals() == 4, "the value");
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setMinOpenSplDecimals(0);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.MinOpenSplDecimalsTooLarge.selector, 10));
        factory.setMinOpenSplDecimals(10);
        factory.setMinOpenSplDecimals(9);
        factory.setMinOpenSplDecimals(0);
        _assert(factory.minOpenSplDecimals() == 0, "any floor up to nine");
    }

    function _begin18(uint8 m) internal returns (address) {
        vm.prank(ALICE);
        return factory.begin(NET, TOKEN, "Tether USD", "USDT", 18, m, SALT);
    }

    function _outOfRange(uint8 m, uint8 min, uint8 max) internal {
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SplDecimalsOutOfRange.selector, m, min, max));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 18, m, SALT);
    }

    function test_WithTheFloorAtNineOnlyNineIsAcceptedForAnEighteenDecimalToken() public {
        _open();
        _claimedWith(TOKEN, 18);
        _outOfRange(8, 9, 9);
        _outOfRange(0, 9, 9);
        _outOfRange(10, 9, 9);
        _outOfRange(255, 9, 9);
        address adapter = _begin18(9);
        _assert(SplAdapter(adapter).splDecimals() == 9, "m = 9");
    }

    function test_WithTheFloorAtFourTheRangeIsFourToNine() public {
        _open();
        _claimedWith(TOKEN, 18);
        factory.setMinOpenSplDecimals(4);
        _outOfRange(3, 4, 9);
        _outOfRange(10, 4, 9);
        address adapter = _begin18(4);
        _assert(SplAdapter(adapter).splDecimals() == 4 && SplAdapter(adapter).scale() == 1e14, "m = 4");
        // A new begin for the same token needs the pending one gone: cancel it, then 6 and 9.
        factory.cancel(NET, TOKEN);
        _assert(SplAdapter(_begin18(6)).splDecimals() == 6, "m = 6");
        factory.cancel(NET, TOKEN);
        _assert(SplAdapter(_begin18(9)).splDecimals() == 9, "m = 9");
    }

    function test_ATokenOfFewerDecimalsIsBoundByItsOwnDecimals() public {
        _open();
        factory.setMinOpenSplDecimals(4);
        // d = 6: 4 to 6. d = 3: only 3. d = 0: only 0.
        _claimedWith(TOKEN, 6);
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SplDecimalsOutOfRange.selector, 3, 4, 6));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 3, SALT);
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SplDecimalsOutOfRange.selector, 7, 4, 6));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 7, SALT);
        vm.prank(ALICE);
        _assert(SplAdapter(factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 5, SALT)).splDecimals() == 5, "5");
        _claimedWith(TOKEN2, 3);
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SplDecimalsOutOfRange.selector, 2, 3, 3));
        factory.begin(NET, TOKEN2, "Tether USD", "USDT", 3, 2, SALT);
        vm.prank(ALICE);
        _assert(SplAdapter(factory.begin(NET, TOKEN2, "Tether USD", "USDT", 3, 3, SALT)).splDecimals() == 3, "3");
        address token3 = address(0x7E59);
        _claimedWith(token3, 0);
        vm.prank(ALICE);
        _assert(SplAdapter(factory.begin(NET, token3, "Tether USD", "USDT", 0, 0, SALT)).splDecimals() == 0, "0");
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SplDecimalsOutOfRange.selector, 1, 0, 0));
        factory.begin(NET, token3, "Tether USD", "USDT", 0, 1, keccak256("again"));
    }

    function test_TheSameBoundsHoldOnTheSolanaPathAndOnBegin() public {
        _open();
        _claimedWith(TOKEN, 18);
        (bytes32 wallet, address evm) = _wallet("alice");
        vm.prank(evm);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SplDecimalsOutOfRange.selector, 8, 9, 9));
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 18, 8, SALT, wallet, type(uint64).max);
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.SplDecimalsOutOfRange.selector, 8, 9, 9));
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 18, 8, SALT);
        factory.setMinOpenSplDecimals(5);
        vm.prank(evm);
        address adapter =
            factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 18, 5, SALT, wallet, type(uint64).max);
        _assert(SplAdapter(adapter).splDecimals() == 5, "the Solana path takes m = 5");
        // The begin of another token.
        _claimedWith(TOKEN2, 18);
        vm.prank(ALICE);
        address done = factory.begin(NET, TOKEN2, "Tether USD", "USDT", 18, 7, keccak256("two"));
        _assert(SplAdapter(done).splDecimals() == 7 && factory.pending(_key(TOKEN2)) == done, "begin takes m = 7");
    }

    function test_TheOwnersPrepareKeepsAnyMUpToMinOfDAndNineWhateverTheFloor() public {
        factory.setMinOpenSplDecimals(9);
        for (uint8 m = 0; m <= 9; m++) {
            address adapter = factory.prepare("Tether USD", "USDT", 18, m, keccak256(abi.encode(m)));
            _assert(SplAdapter(adapter).splDecimals() == m, "prepared at m");
        }
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.SplDecimalsTooLarge.selector, 10, 9));
        factory.prepare("Tether USD", "USDT", 18, 10, keccak256("ten"));
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.SplDecimalsTooLarge.selector, 7, 6));
        factory.prepare("Tether USD", "USDT", 6, 7, keccak256("seven"));
    }

    function test_AHighSupplyTokenSetsItselfUpAtALowerMAndALargeClaimLands() public {
        _open();
        factory.setMinOpenSplDecimals(4);
        _claimedWith(TOKEN, 18);
        vm.prank(ALICE);
        SplAdapter adapter = SplAdapter(_openSetup(factory, NET, TOKEN, "Tether USD", "USDT", 18, 4, SALT));
        _assert(adapter.splDecimals() == 4 && adapter.decimals() == 18, "m = 4, d = 18");
        // 1e14 tokens of 1e18 units each: 1e32 units, 1e18 SPL units at m = 4: it fits the u64.
        bridge.claimAsset(NET, TOKEN, ALICE, 1e32);
        _assert(MockWrapper(adapter.wrapper()).balanceOf(ALICE) == 1e18, "the claim landed");
        // A remainder below one SPL unit is dropped without a revert.
        bridge.claimAsset(NET, TOKEN, BOB, 1e14 - 1);
        _assert(MockWrapper(adapter.wrapper()).balanceOf(BOB) == 0, "a sub-unit claim mints nothing");
    }

    function test_AtMNineTheSameSupplyDoesNotFitAndTheLeafStaysClaimable() public {
        _open();
        _claimedWith(TOKEN, 18);
        vm.prank(ALICE);
        SplAdapter adapter = SplAdapter(_openSetup(factory, NET, TOKEN, "Tether USD", "USDT", 18, 9, SALT));
        // 2e10 tokens at m = 9 is 2e19 SPL units, above the u64 maximum (about 1.8e19).
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.AmountExceedsU64.selector, 2e19));
        bridge.claimAsset(NET, TOKEN, ALICE, 2e28);
        _assert(adapter.circulating() == 0, "nothing minted");
        bridge.claimAsset(NET, TOKEN, ALICE, 1e28);
        _assert(MockWrapper(adapter.wrapper()).balanceOf(ALICE) == 1e19, "a smaller claim lands");
    }

    // ===== the owner changes only the metadata uri =====

    function _named(address token) internal returns (SplAdapter adapter, bytes32 account) {
        _claimed(token);
        adapter = SplAdapter(_ownerSetup(token));
        _prime(NET, token);
        account = _pa;
        factory.metadata(NET, token, _pa, _pb);
    }

    function test_TheOwnerChangesOnlyTheUriAndTheNameAndSymbolStayEqual() public {
        factory.setUriBase("https://solgate.example/v1/token/");
        (SplAdapter adapter, bytes32 account) = _named(TOKEN);
        MockCpi.Meta memory before = CPI.meta(account);
        _assert(_eq(before.name, "Tether USD (Rome)") && _eq(before.symbol, "USDT"), "the names written");
        uint256 calls = CPI.calls();
        vm.recordLogs();
        factory.updateMetadataUri(NET, TOKEN, "https://new.example/token.json");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 1, "one event: the factory's");
        MockCpi.Meta memory after_ = CPI.meta(account);
        _assert(_eq(after_.uri, "https://new.example/token.json"), "the uri changed");
        _assert(_eq(after_.name, before.name) && _eq(after_.symbol, before.symbol), "name and symbol equal");
        _assert(after_.updateAuthority == before.updateAuthority && after_.isMutable, "authority and mutability kept");
        _assert(CPI.calls() == calls + 1 && CPI.updates() == 1, "one update instruction");
        _assert(CPI.lastCaller() == address(adapter), "the adapter's PDA signed");
        _assert(uint8(CPI.lastData()[0]) == 15, "UpdateMetadataAccountV2");
        _assert(CPI.lastMetaCount() == 2, "two accounts");
        factory.updateMetadataUri(NET, TOKEN, "");
        _assert(bytes(CPI.meta(account).uri).length == 0, "the uri can be cleared");
    }

    function test_ALongNameKeepsItsCutNameAndSymbolThroughTheUpdate() public {
        string memory name = "Interoperable Dollar Stablecoin X";
        string memory symbol = "STABLECOINXYZ";
        bridge.installDefault(NET, TOKEN, address(new DefaultErc20Mock(name, symbol, 6)));
        address adapter = factory.prepare(name, symbol, 6, 6, SALT);
        factory.finish(NET, TOKEN, adapter, name, symbol, 6, 6, false);
        _prime(NET, TOKEN);
        bytes32 account = _pa;
        factory.metadata(NET, TOKEN, _pa, _pb);
        _assert(_eq(CPI.meta(account).name, "Interoperable Dollar Stab (Rome)"), "written");
        factory.updateMetadataUri(NET, TOKEN, "https://x.example/t");
        _assert(_eq(CPI.meta(account).name, "Interoperable Dollar Stab (Rome)"), "the cut name is kept");
        _assert(_eq(CPI.meta(account).symbol, "STABLECOIN"), "the cut symbol is kept");
    }

    function test_TheUpdateWritesTheAdaptersOwnNameAndSymbolNotTheWrappersLiveOnes() public {
        (, bytes32 account) = _named(TOKEN);
        address wrapper = SplAdapter(factory.adapterOf(_key(TOKEN))).wrapper();
        // The wrapper's name and symbol (slots 0 and 1 of the double) now read otherwise.
        vm.store(wrapper, bytes32(uint256(0)), bytes32(abi.encodePacked("Other", bytes27(0))) | bytes32(uint256(10)));
        vm.store(wrapper, bytes32(uint256(1)), bytes32(abi.encodePacked("OTH", bytes29(0))) | bytes32(uint256(6)));
        factory.updateMetadataUri(NET, TOKEN, "https://x.example/t");
        _assert(_eq(CPI.meta(account).name, "Tether USD (Rome)"), "the name the metadata call wrote");
        _assert(_eq(CPI.meta(account).symbol, "USDT"), "the symbol the metadata call wrote");
    }

    function test_OnlyTheOwnerOnlyForAMappedTokenWithMetadataAndAUriWithinTheLimit() public {
        _claimed(TOKEN);
        // Not mapped yet.
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.updateMetadataUri(NET, TOKEN, "u");
        SplAdapter adapter = SplAdapter(_ownerSetup(TOKEN));
        // Mapped, no metadata yet: the adapter refuses.
        vm.expectRevert(SplAdapter.MetadataNotCreated.selector);
        factory.updateMetadataUri(NET, TOKEN, "u");
        _prime(NET, TOKEN);
        factory.metadata(NET, TOKEN, _pa, _pb);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.updateMetadataUri(NET, TOKEN, "u");
        vm.expectRevert(SplAdapterFactory.UriTooLong.selector);
        factory.updateMetadataUri(NET, TOKEN, string(new bytes(201)));
        factory.updateMetadataUri(NET, TOKEN, string(new bytes(200)));
        _assert(CPI.updates() == 1, "the one that was valid");
        // The adapter takes the call from nobody but the factory.
        vm.prank(ALICE);
        vm.expectRevert(SplAdapter.OnlyFactory.selector);
        adapter.updateMetadata(hex"0f01");
        vm.expectRevert(SplAdapter.OnlyFactory.selector);
        adapter.updateMetadata(hex"0f01");
    }

    function test_TheUpdateNeedsTheCpiPrecompile() public {
        (SplAdapter adapter,) = _named(TOKEN);
        adapter;
        vm.etch(address(CPI), "");
        vm.expectRevert(SplAdapter.CpiUnavailable.selector);
        factory.updateMetadataUri(NET, TOKEN, "u");
    }

    // ===== the hand-written pieces of the metadata update =====

    function testFuzz_TheHandWrittenMetadataPdaCallIsTheAbiEncoders(bytes32 mint) public {
        MetadataHarness m = new MetadataHarness();
        (bytes32 expected,) = _metaOf(mint);
        _assert(m.pda(mint) == expected, "the derivation differs from the encoder's");
    }

    function test_AnAnswerThatIsNotTwoWordsIsNoDerivation() public {
        MetadataHarness m = new MetadataHarness();
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new EmptySystem()).code);
        vm.expectRevert(MplMetadata.PdaUnavailable.selector);
        m.pda(bytes32(uint256(1)));
    }

    function testFuzz_TheUpdateDataIsTheBorshForm(
        string memory n,
        string memory s,
        string memory u,
        bytes32 authority,
        bool lock
    ) public {
        MetadataHarness m = new MetadataHarness();
        bytes memory expected = abi.encodePacked(
            uint8(15),
            uint8(1),
            _le32(bytes(n).length),
            n,
            _le32(bytes(s).length),
            s,
            _le32(bytes(u).length),
            u,
            uint40(0),
            authority == bytes32(0) ? abi.encodePacked(uint8(0)) : abi.encodePacked(uint8(1), authority),
            uint8(0),
            lock ? abi.encodePacked(uint8(1), uint8(0)) : abi.encodePacked(uint8(0))
        );
        _assert(keccak256(m.updateData(n, s, u, authority, lock)) == keccak256(expected), "update data differs");
    }

    function _le32(uint256 v) internal pure returns (bytes4) {
        uint32 x = uint32(v);
        return bytes4((x << 24) | ((x & 0xff00) << 8) | ((x >> 8) & 0xff00) | (x >> 24));
    }
}
