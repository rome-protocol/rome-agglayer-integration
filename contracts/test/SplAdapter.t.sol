// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {HELPER_PROGRAM, SPL_CACHED, CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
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
import {BridgeMock, DefaultErc20Mock} from "./mocks/BridgeMock.sol";

// The adapter: escrow first, the first claim with no token account, burn into escrow, bridge only,
// min(d, 9), dust, multiples, the leaf metadata, the invariant. Set up through the factory, as in
// production, with doubles for the bridge and the Rome precompiles (test/mocks).
contract SplAdapterTest {
    Vm internal constant vm = Vm(VM_ADDRESS);
    MockSplCached internal constant SPL = MockSplCached(SPL_CACHED);

    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant ORIGIN_TOKEN = address(0x7E57);
    uint32 internal constant ORIGIN_NETWORK = 0;
    /// @dev The mint salt of a setup: any value; a test that needs another picks its own.
    bytes32 internal constant SALT = keccak256("test mint salt");
    /// @dev What the double of Rome's program takes as rent today, as the factory passes by default.
    uint64 internal constant RENT = 1_461_600;

    BridgeMock internal bridge;
    MockRomeSplFactory internal rome;
    SplAdapterFactory internal factory;

    function setUp() public {
        vm.etch(HELPER_PROGRAM, address(new MockHelper()).code);
        vm.etch(SPL_CACHED, address(new MockSplCached()).code);
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new MockSystemProgram()).code);
        vm.etch(CPI_PROGRAM, address(new MockCpi()).code);
        bridge = new BridgeMock();
        rome = new MockRomeSplFactory();
        factory = new SplAdapterFactory(address(bridge), address(rome), address(this));
        bridge.initManager(address(factory));
    }

    function _assert(bool ok, string memory why) internal pure {
        require(ok, why);
    }

    function _setUp(string memory name, string memory symbol, uint8 d) internal returns (SplAdapter) {
        return SplAdapter(factory.setup(ORIGIN_NETWORK, ORIGIN_TOKEN, name, symbol, d, SALT));
    }

    /// @dev The owner's setup with an SPL decimals m of its own choice.
    function _ownerSetUp(string memory name, string memory symbol, uint8 d, uint8 m) internal returns (SplAdapter) {
        return SplAdapter(factory.ownerSetup(ORIGIN_NETWORK, ORIGIN_TOKEN, name, symbol, d, m, "", SALT));
    }

    function _claim(SplAdapter, address to, uint256 value) internal {
        bridge.claimAsset(ORIGIN_NETWORK, ORIGIN_TOKEN, to, value);
    }

    function _send(SplAdapter a, address from, uint256 value) internal {
        vm.prank(from);
        bridge.bridgeAsset(address(a), value);
    }

    function _approve(SplAdapter a, address user) internal {
        MockWrapper w = MockWrapper(a.wrapper());
        vm.prank(user);
        w.approve(address(a), type(uint256).max);
    }

    function _expectRevert(bytes4 selector) internal {
        vm.expectRevert(selector);
    }

    // ----- escrow first, first claim, burn into escrow -----

    function test_FirstClaimCreatesTheTokenAccountAndMints() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        MockWrapper w = MockWrapper(a.wrapper());
        _assert(!SPL.hasAccount(a.mintId(), ALICE), "the account exists before the claim");

        _claim(a, ALICE, 25_000_000);

        _assert(w.ensureTokenAccountCalls(ALICE) == 1, "the wrapper's ensure_token_account was not called once");
        _assert(SPL.hasAccount(a.mintId(), ALICE), "no token account");
        _assert(w.balanceOf(ALICE) == 25_000_000, "balance");
        _assert(w.totalSupply() == 25_000_000, "supply");
        _assert(SPL.lastMinter(a.mintId()) == address(a), "the adapter did not mint");
        _assert(a.escrow() == 0, "escrow");
    }

    function test_ABurnMovesTheBalanceIntoTheEscrow() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        MockWrapper w = MockWrapper(a.wrapper());
        _claim(a, ALICE, 25_000_000);
        _approve(a, ALICE);

        _send(a, ALICE, 10_000_000);

        _assert(w.balanceOf(ALICE) == 15_000_000, "alice");
        _assert(a.escrow() == 10_000_000, "escrow");
        _assert(w.totalSupply() == 25_000_000, "SPL is not burned: supply is unchanged");
        _assert(a.circulating() == 15_000_000, "circulating");
        _assert(SPL.mintCount(a.mintId()) == 1, "a burn minted");
    }

    function test_ABurnWithoutAnApprovalReverts() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        _claim(a, ALICE, 1_000_000);
        vm.expectRevert("insufficient allowance");
        _send(a, ALICE, 1_000_000);
    }

    function test_AClaimPaysFromTheEscrowBeforeItMints() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        MockWrapper w = MockWrapper(a.wrapper());
        _claim(a, ALICE, 25_000_000);
        _approve(a, ALICE);
        _send(a, ALICE, 10_000_000);
        bytes32 id = a.mintId();
        _assert(SPL.mintCount(id) == 1, "mints before");

        // Covered by the escrow: nothing is minted, the supply is unchanged.
        _claim(a, BOB, 4_000_000);
        _assert(SPL.mintCount(id) == 1, "minted although the escrow covered it");
        _assert(w.balanceOf(BOB) == 4_000_000, "bob");
        _assert(a.escrow() == 6_000_000, "escrow after");
        _assert(w.totalSupply() == 25_000_000, "supply moved");

        // Partly covered: the escrow goes first, only the shortfall is minted.
        _claim(a, BOB, 8_000_000);
        _assert(a.escrow() == 0, "escrow not used first");
        _assert(SPL.mintCount(id) == 2, "one mint for the shortfall");
        _assert(w.totalSupply() == 27_000_000, "only the shortfall was minted");
        _assert(w.balanceOf(BOB) == 12_000_000, "bob after");
    }

    // ----- bridge only -----

    function test_OnlyTheBridgeMintsAndBurns() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        _claim(a, ALICE, 1_000_000);
        _approve(a, ALICE);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapter.OnlyBridge.selector);
        a.mint(ALICE, 1);
        vm.prank(address(factory));
        vm.expectRevert(SplAdapter.OnlyBridge.selector);
        a.mint(ALICE, 1);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapter.OnlyBridge.selector);
        a.burn(ALICE, 1);
        vm.expectRevert(SplAdapter.OnlyBridge.selector);
        a.burn(ALICE, 1);
    }

    function test_OnlyTheFactoryCreatesTheMintAndBinds() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        vm.expectRevert(SplAdapter.OnlyFactory.selector);
        a.createMint(SALT, RENT);
        vm.expectRevert(SplAdapter.OnlyFactory.selector);
        a.bind(address(0xdead));
        // And the factory can do each once only.
        vm.prank(address(factory));
        vm.expectRevert(SplAdapter.AlreadySet.selector);
        a.createMint(SALT, RENT);
        vm.prank(address(factory));
        vm.expectRevert(SplAdapter.AlreadySet.selector);
        a.bind(address(0xdead));
    }

    function test_AdapterBindsOnlyTheWrapperOfItsOwnMint() public {
        SplAdapter a = new SplAdapter(address(bridge), "Tether USD", "USDT", 6, 6);
        // This contract deployed it, so it is the factory.
        vm.expectRevert(SplAdapter.NotSetUp.selector);
        a.bind(address(0xdead));
        a.createMint(SALT, RENT);
        MockWrapper other = new MockWrapper(bytes32(uint256(1)), "x", "X", 6);
        vm.expectRevert(SplAdapter.NotSetUp.selector);
        a.bind(address(other));
        MockWrapper own = new MockWrapper(a.mintId(), "x", "X", 6);
        a.bind(address(own));
        _assert(a.wrapper() == address(own), "bound");
    }

    function test_AnUnboundAdapterRefusesAClaim() public {
        SplAdapter a = new SplAdapter(address(bridge), "Tether USD", "USDT", 6, 6);
        vm.prank(address(bridge));
        vm.expectRevert(SplAdapter.NotSetUp.selector);
        a.mint(ALICE, 1);
    }

    // ----- the mint is created by the adapter itself (a plain CALL), and it pays -----

    function test_TheAdapterIsTheCreatorAndThePayerOfItsMint() public {
        MockHelper h = MockHelper(HELPER_PROGRAM);
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        bytes32 id = a.mintId();
        _assert(id == h.pda_with_salt(address(a), a.mintSalt()), "mintId is not the adapter's salted PDA");
        _assert(h.exists(id), "no mint account");
        (address creator,,,,,, uint64 rentPaid) = h.mints(id);
        _assert(creator == address(a), "created by someone else");
        // The rent was swapped in for the adapter's own PDA, in the same transaction, and spent on the mint.
        _assert(h.swapped(address(a)) == factory.mintRentLamports(), "the adapter did not fund its PDA");
        _assert(h.swapped(address(factory)) == 0, "the factory paid");
        _assert(rentPaid == h.rent() && factory.mintRentLamports() == h.rent(), "rent");
        _assert(h.lamportsOf(h.pda(address(a))) == 0, "the rent was not spent");
        _assert(h.lamportsOf(h.pda(address(factory))) == 0, "the factory's PDA was touched");
    }

    function test_TwoAdaptersMakeTwoMintsAtTheirOwnAddresses() public {
        SplAdapter a = SplAdapter(factory.setup(ORIGIN_NETWORK, address(0x1111), "A", "AAA", 6, SALT));
        SplAdapter b = SplAdapter(factory.setup(ORIGIN_NETWORK, address(0x2222), "B", "BBB", 6, SALT));
        _assert(a.mintId() != b.mintId(), "two adapters, one mint address");
    }

    function test_UnderADelegatecallTheCallerIsTheOuterFrame() public {
        // The shape this adapter used to have: a DELEGATECALL from a frame whose caller is the factory.
        // Under it the program's caller is the outer frame, so the mint would sit at the factory's salted
        // PDA, not at the adapter's `mintId`. The double models that caller and asserts the authority the
        // adapter derives from its own address; it does not prove a program-side authority rule.
        DelegatingFactory bad = new DelegatingFactory();
        vm.expectRevert(bytes("create_and_init_mint(): mint_authority must be the caller's external-authority PDA"));
        bad.run();
    }

    function test_TheDoubleAssertsTheAuthorityIsTheCallersOwnPda() public {
        MockHelper h = MockHelper(HELPER_PROGRAM);
        h.swap_gas_to_lamports(h.rent());
        vm.expectRevert(bytes("create_and_init_mint(): mint_authority must be the caller's external-authority PDA"));
        h.create_and_init_mint(6, bytes32(uint256(1)), false, bytes32(0), bytes32("S"));
    }

    function test_TheMintNeedsItsRent() public {
        MockHelper h = MockHelper(HELPER_PROGRAM);
        bytes32 authority = h.pda(address(this));
        vm.expectRevert(bytes("create_and_init_mint(): payer has too few lamports"));
        h.create_and_init_mint(6, authority, false, bytes32(0), bytes32("S"));
    }

    function test_ASecondMintAtTheSameAddressIsRefused() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        // The factory cannot run createMint twice for one adapter...
        vm.prank(address(factory));
        vm.expectRevert(SplAdapter.AlreadySet.selector);
        a.createMint(SALT, RENT);
        //... and the program itself refuses a mint that exists.
        MockHelper h = MockHelper(HELPER_PROGRAM);
        vm.startPrank(address(a));
        h.swap_gas_to_lamports(h.rent());
        bytes32 authority = h.pda(address(a));
        bytes32 salt = a.mintSalt();
        vm.expectRevert(bytes("create_and_init_mint(): mint account already exists"));
        h.create_and_init_mint(6, authority, false, bytes32(0), salt);
        vm.stopPrank();
    }

    // ----- a contract recipient is paid in one place -----

    function test_AContractRecipientIsPaidInItsOwnTokenAccountWithNoEscrow() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        MockWrapper w = MockWrapper(a.wrapper());
        address holder = address(new MessageReceiver());
        bytes32 id = a.mintId();

        _claim(a, holder, 5_000_000);

        _assert(SPL.bal(id, holder) == 5_000_000, "the contract's own token account was not paid");
        _assert(w.balanceOf(holder) == 0, "the wrapper's escrow ledger was paid as well");
        _assert(SPL.mintCount(id) == 1 && w.totalSupply() == 5_000_000, "the whole amount is minted");
        _assert(a.escrow() == 0 && a.circulating() == 5_000_000, "invariant");
    }

    function test_AContractRecipientIsNeverPaidFromAFundedEscrow() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        MockWrapper w = MockWrapper(a.wrapper());
        address holder = address(new MessageReceiver());
        bytes32 id = a.mintId();
        _claim(a, ALICE, 25_000_000);
        _approve(a, ALICE);
        _send(a, ALICE, 10_000_000);
        _assert(a.escrow() == 10_000_000 && SPL.mintCount(id) == 1, "escrow before");

        // The escrow could cover it, but a contract is paid by a mint, in its own token account only.
        _claim(a, holder, 4_000_000);
        _assert(SPL.bal(id, holder) == 4_000_000, "the contract's own token account was not paid");
        _assert(w.balanceOf(holder) == 0, "the wrapper's escrow ledger was paid as well");
        _assert(a.escrow() == 10_000_000, "the escrow paid a contract");
        _assert(SPL.mintCount(id) == 2 && w.totalSupply() == 29_000_000, "minted the whole amount");
        // The invariant: what is outside the escrow is what users and contracts hold: 15 + 4.
        _assert(a.circulating() == 19_000_000, "circulating");

        // A user right after it is still paid from the escrow first.
        _claim(a, BOB, 4_000_000);
        _assert(a.escrow() == 6_000_000 && w.balanceOf(BOB) == 4_000_000, "a user is paid from the escrow");
    }

    // ----- ETH as the bridge's WETH: a message claim mints it -----

    function test_AMessageClaimMintsTheEthAdapterToAUserAndToAContractReceiver() public {
        SplAdapter eth = SplAdapter(factory.setupEth("", SALT, false));
        MockWrapper w = MockWrapper(eth.wrapper());
        _assert(bridge.WETHToken() == address(eth), "WETH");

        bridge.claimMessage(ALICE, 3 ether);
        _assert(w.balanceOf(ALICE) == 3e9, "a user receives the SPL amount (9 decimals) in the wrapper");

        MessageReceiver receiver = new MessageReceiver();
        bridge.claimMessage(address(receiver), 2 ether);
        _assert(receiver.calls() == 1, "the message was delivered");
        _assert(SPL.bal(eth.mintId(), address(receiver)) == 2e9, "the receiver's own token account");
        _assert(w.balanceOf(address(receiver)) == 0, "the wrapper's ledger");
        _assert(w.totalSupply() == 5e9, "supply");
    }

    // ----- migrate: from the default ERC-20, and from an earlier adapter -----

    function test_MigratingFromTheDefaultErc20MintsTheAdapterToTheHolder() public {
        DefaultErc20Mock legacy = new DefaultErc20Mock("Tether USD", "USDT", 6);
        bridge.installDefault(ORIGIN_NETWORK, ORIGIN_TOKEN, address(legacy));
        legacy.mint(ALICE, 5_000_000);
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(ORIGIN_NETWORK, ORIGIN_TOKEN)) == address(a), "remapped");
        MockWrapper w = MockWrapper(a.wrapper());

        vm.prank(ALICE);
        bridge.migrateLegacyToken(address(legacy), 5_000_000);

        _assert(legacy.balanceOf(ALICE) == 0, "the legacy balance is not burned");
        _assert(w.balanceOf(ALICE) == 5_000_000, "the holder has no SPL");
        _assert(SPL.lastMinter(a.mintId()) == address(a), "the adapter did not mint");
        // The current token cannot be migrated from itself.
        vm.prank(ALICE);
        vm.expectRevert(BridgeMock.TokenAlreadyUpdated.selector);
        bridge.migrateLegacyToken(address(a), 1);
    }

    function test_MigratingFromAnEarlierAdapterMovesTheHolderToTheNewOne() public {
        SplAdapter first = _setUp("Tether USD", "USDT", 6);
        _claim(first, ALICE, 5_000_000);
        SplAdapter second = _ownerSetUp("Tether USD", "USDT", 6, 6);
        _assert(bridge.tokenInfoToWrappedToken(bridge.key(ORIGIN_NETWORK, ORIGIN_TOKEN)) == address(second), "remapped");
        _approve(first, ALICE);

        vm.prank(ALICE);
        bridge.migrateLegacyToken(address(first), 5_000_000);

        _assert(MockWrapper(first.wrapper()).balanceOf(ALICE) == 0, "the old adapter's balance is not moved");
        _assert(first.escrow() == 5_000_000, "the old adapter's escrow");
        _assert(MockWrapper(second.wrapper()).balanceOf(ALICE) == 5_000_000, "the new adapter did not pay");
        _assert(second.circulating() == 5_000_000, "invariant on the new adapter");
    }

    // ----- decimals: m = min(d, 9) -----

    function _checkDecimals(uint8 d, uint8 expectedSpl, uint256 expectedScale) internal {
        MockHelper h = MockHelper(HELPER_PROGRAM);
        // A new token each time: the origin token differs by d.
        SplAdapter a = SplAdapter(factory.setup(ORIGIN_NETWORK, address(uint160(0x1000 + d)), "Name", "SYM", d, SALT));
        _assert(a.decimals() == d, "the adapter does not answer with the origin's decimals");
        _assert(a.splDecimals() == expectedSpl, "SPL decimals");
        _assert(a.scale() == expectedScale, "scale");
        (address creator, uint8 created, bytes32 authority, bool freeze,, bytes32 salt,) = h.mints(a.mintId());
        _assert(creator == address(a), "the adapter did not create the mint");
        _assert(created == expectedSpl, "the mint was created with other decimals");
        _assert(!freeze, "freeze authority");
        _assert(salt == a.mintSalt(), "salt");
        _assert(authority == h.pda(address(a)), "the adapter is not the mint authority");
    }

    function test_DecimalsAreMinOfDAndNine() public {
        _checkDecimals(0, 0, 1);
        _checkDecimals(6, 6, 1);
        _checkDecimals(8, 8, 1);
        _checkDecimals(9, 9, 1);
        _checkDecimals(10, 9, 10);
        _checkDecimals(18, 9, 1e9);
        _checkDecimals(36, 9, 1e27);
        _checkDecimals(86, 9, 1e77);
    }

    // ----- the owner sets a token up with fewer SPL decimals -----

    function test_AnOwnerSetupWithFewerSplDecimalsKeepsTheLeafAndRescales() public {
        MockHelper h = MockHelper(HELPER_PROGRAM);
        SplAdapter a = _ownerSetUp("Wrapped Thing", "WTHG", 18, 6);
        _assert(a.decimals() == 18 && a.splDecimals() == 6 && a.scale() == 1e12, "decimals and scale");
        (, uint8 created,,,,,) = h.mints(a.mintId());
        _assert(created == 6, "the mint was not created with 6 decimals");
        _assert(MockWrapper(a.wrapper()).decimals() == 6, "the wrapper's decimals");

        _claim(a, ALICE, 5e18);
        _approve(a, ALICE);
        _assert(MockWrapper(a.wrapper()).balanceOf(ALICE) == 5e6, "floor(v / 10^(d - m))");
        _send(a, ALICE, 1e18);
        // The leaf is d, never m, and the full amount in the origin's units.
        _assert(
            keccak256(bridge.lastLeafMetadata()) == keccak256(abi.encode("Wrapped Thing", "WTHG", uint8(18))),
            "the leaf metadata"
        );
        _assert(bridge.lastLeafAmount() == 1e18, "leaf amount");
        _assert(a.escrow() == 1e6 && MockWrapper(a.wrapper()).balanceOf(ALICE) == 4e6, "escrow and balance");
    }

    function test_AClaimAboveU64GoesThroughAtFewerSplDecimals() public {
        // 2e10 tokens at 18 decimals: 2e28 origin units. At m = 9 that is 2e19 SPL units, above u64.
        uint256 value = 2e28;
        SplAdapter a = _setUp("Wrapped Thing", "WTHG", 18);
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.AmountExceedsU64.selector, value / 1e9));
        _claim(a, ALICE, value);

        // The owner sets the token up again with m = 6: the same claim is 2e16 SPL units.
        SplAdapter b = _ownerSetUp("Wrapped Thing", "WTHG", 18, 6);
        _claim(b, ALICE, value);
        _assert(MockWrapper(b.wrapper()).balanceOf(ALICE) == 2e16, "claimed at m = 6");
    }

    function test_ASendMustBeAMultipleOfTenToTheDMinusMAtFewerSplDecimals() public {
        SplAdapter a = _ownerSetUp("Wrapped Thing", "WTHG", 18, 6);
        _claim(a, ALICE, 5e18);
        _approve(a, ALICE);
        // A multiple of 1e9 (the m = 9 scale) is not enough at m = 6.
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.NotAMultiple.selector, 1e9, 1e12));
        _send(a, ALICE, 1e9);
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.NotAMultiple.selector, 1e12 + 1, 1e12));
        _send(a, ALICE, 1e12 + 1);
        _send(a, ALICE, 3e12);
        _assert(a.escrow() == 3, "escrow");
    }

    function test_TheSplDecimalsAreNeverAboveMinOfDAndNine() public {
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.SplDecimalsTooLarge.selector, uint8(7), uint8(6)));
        factory.ownerSetup(ORIGIN_NETWORK, ORIGIN_TOKEN, "Name", "SYM", 6, 7, "", SALT);
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.SplDecimalsTooLarge.selector, uint8(10), uint8(9)));
        factory.ownerSetup(ORIGIN_NETWORK, ORIGIN_TOKEN, "Name", "SYM", 18, 10, "", SALT);
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.SplDecimalsTooLarge.selector, uint8(10), uint8(9)));
        factory.ownerBegin(ORIGIN_NETWORK, ORIGIN_TOKEN, "Name", "SYM", 18, 10, "", SALT);
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.SplDecimalsTooLarge.selector, uint8(1), uint8(0)));
        new SplAdapter(address(bridge), "Name", "SYM", 0, 1);
        // The edges are allowed: m = 0 and m = min(d, 9).
        SplAdapter zero = _ownerSetUp("Name", "SYM", 18, 0);
        _assert(zero.splDecimals() == 0 && zero.scale() == 1e18, "m = 0");
        SplAdapter top = _ownerSetUp("Name", "SYM", 18, 9);
        _assert(top.splDecimals() == 9 && top.scale() == 1e9, "m = 9");
    }

    function test_AScaleBeyondTenToTheSeventySevenIsANamedError() public {
        // d - m = 78: 10^78 does not fit in 256 bits. Only the owner can pick an m this small.
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.ScaleTooLarge.selector, uint8(86), uint8(8)));
        factory.ownerSetup(ORIGIN_NETWORK, ORIGIN_TOKEN, "Name", "SYM", 86, 8, "", SALT);
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.ScaleTooLarge.selector, uint8(78), uint8(0)));
        factory.ownerBegin(ORIGIN_NETWORK, ORIGIN_TOKEN, "Name", "SYM", 78, 0, "", SALT);
        // d - m = 77 is the largest: 10^77.
        SplAdapter a = _ownerSetUp("Name", "SYM", 86, 9);
        _assert(a.scale() == 1e77, "scale");
    }

    function test_DecimalsAbove86AreRefused() public {
        vm.expectRevert(SplAdapter.DecimalsTooLarge.selector);
        factory.setup(ORIGIN_NETWORK, ORIGIN_TOKEN, "Name", "SYM", 87, SALT);
    }

    // ----- dust and multiples -----

    function test_TheRemainderOfAClaimIsLostToTheRecipient() public {
        SplAdapter a = _setUp("Wrapped Thing", "WTHG", 18);
        MockWrapper w = MockWrapper(a.wrapper());

        _claim(a, ALICE, 2e18 + 123);

        _assert(w.balanceOf(ALICE) == 2e9, "floor(v / 10^(d - 9))");
        _assert(w.totalSupply() == 2e9, "supply");
        // The bridge booked the full value; the remainder backs nothing.
        _assert(bridge.localBalance(bridge.key(ORIGIN_NETWORK, ORIGIN_TOKEN)) == 2e18 + 123, "booked");
        _assert(a.circulating() * a.scale() <= 2e18 + 123, "invariant");
    }

    function test_AClaimBelowOneSplUnitMintsNothingAndDoesNotRevert() public {
        SplAdapter a = _setUp("Wrapped Thing", "WTHG", 18);
        MockWrapper w = MockWrapper(a.wrapper());
        _claim(a, ALICE, 999_999_999);
        _assert(w.totalSupply() == 0, "supply");
        _assert(w.ensureTokenAccountCalls(ALICE) == 0, "an account was created for dust");
    }

    function test_AClaimThatOverflowsU64Reverts() public {
        SplAdapter a = _setUp("Wrapped Thing", "WTHG", 18);
        uint256 over = (uint256(type(uint64).max) + 1) * 1e9;
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.AmountExceedsU64.selector, uint256(type(uint64).max) + 1));
        _claim(a, ALICE, over);
        // The largest claim that fits goes through.
        _claim(a, ALICE, uint256(type(uint64).max) * 1e9);
        _assert(MockWrapper(a.wrapper()).balanceOf(ALICE) == type(uint64).max, "the largest claim");
    }

    function test_ASendMustBeAMultipleOfTenToTheDMinusNine() public {
        SplAdapter a = _setUp("Wrapped Thing", "WTHG", 18);
        MockWrapper w = MockWrapper(a.wrapper());
        _claim(a, ALICE, 5e18);
        _approve(a, ALICE);

        vm.expectRevert(abi.encodeWithSelector(SplAdapter.NotAMultiple.selector, 1e9 + 1, 1e9));
        _send(a, ALICE, 1e9 + 1);
        vm.expectRevert(abi.encodeWithSelector(SplAdapter.NotAMultiple.selector, 999_999_999, 1e9));
        _send(a, ALICE, 999_999_999);

        _send(a, ALICE, 3e18);
        _assert(w.balanceOf(ALICE) == 2e9, "alice after the send");
        _assert(a.escrow() == 3e9, "escrow");
    }

    function test_AtNineDecimalsOrFewerEveryAmountIsAMultiple() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        _claim(a, ALICE, 1_000_001);
        _approve(a, ALICE);
        _send(a, ALICE, 1);
        _assert(a.escrow() == 1, "escrow");
        _assert(MockWrapper(a.wrapper()).balanceOf(ALICE) == 1_000_000, "alice");
    }

    // ----- the leaf metadata -----

    function test_TheLeafMetadataIsTheOriginsNameSymbolAndD() public {
        SplAdapter a = _setUp("Wrapped Thing", "WTHG", 18);
        _claim(a, ALICE, 5e18);
        _approve(a, ALICE);

        _send(a, ALICE, 1e18);

        _assert(
            keccak256(bridge.lastLeafMetadata()) == keccak256(abi.encode("Wrapped Thing", "WTHG", uint8(18))),
            "the leaf metadata is not abi.encode(origin name, origin symbol, d)"
        );
        _assert(bridge.lastLeafOriginToken() == ORIGIN_TOKEN, "origin token");
        _assert(bridge.lastLeafOriginNetwork() == ORIGIN_NETWORK, "origin network");
        _assert(bridge.lastLeafAmount() == 1e18, "the leaf carries the full amount, in the origin's units");
        // d, never m.
        _assert(a.decimals() == 18 && a.splDecimals() == 9, "decimals");
    }

    function test_TheLeafMetadataAtSixDecimals() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        _claim(a, ALICE, 5_000_000);
        _approve(a, ALICE);
        _send(a, ALICE, 1_000_000);
        _assert(
            keccak256(bridge.lastLeafMetadata()) == keccak256(abi.encode("Tether USD", "USDT", uint8(6))), "metadata"
        );
    }

    // ----- the invariant -----

    /// @dev (supply - escrow) * 10^(d - m) never exceeds what the bridge has booked, over any run of
    /// claims and sends; and the escrow never exceeds the supply.
    function _runOps(uint8 d, uint8 m, uint256 seed, uint256 steps) internal {
        address origin = address(uint160(0x2000 + d));
        SplAdapter a = SplAdapter(factory.ownerSetup(ORIGIN_NETWORK, origin, "Name", "SYM", d, m, "", SALT));
        MockWrapper w = MockWrapper(a.wrapper());
        bytes32 k = bridge.key(ORIGIN_NETWORK, origin);
        address[2] memory users = [ALICE, BOB];
        _approve(a, ALICE);
        _approve(a, BOB);
        uint256 scale = a.scale();
        for (uint256 i = 0; i < steps; i++) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            address user = users[seed & 1];
            if ((seed >> 1) & 1 == 0) {
                // A claim of any size below 2^40 origin-unit steps, dust included.
                uint256 v = ((seed >> 8) % (1 << 40)) * (scale == 1 ? 1 : scale / 7 + 1);
                if (v / scale > type(uint64).max) continue;
                bridge.claimAsset(ORIGIN_NETWORK, origin, user, v);
            } else {
                uint256 bal = w.balanceOf(user);
                if (bal == 0) continue;
                uint256 units = ((seed >> 8) % bal) + 1;
                _send(a, user, units * scale);
            }
            _assert(a.circulating() * scale <= bridge.localBalance(k), "circulating exceeds the booked amount");
            _assert(a.escrow() <= w.totalSupply(), "escrow exceeds supply");
        }
    }

    function testFuzz_InvariantAtSixDecimals(uint256 seed) public {
        _runOps(6, 6, seed, 24);
    }

    function testFuzz_InvariantAtEighteenDecimals(uint256 seed) public {
        _runOps(18, 9, seed, 24);
    }

    function testFuzz_InvariantAtTenDecimals(uint256 seed) public {
        _runOps(10, 9, seed, 24);
    }

    // The owner's smaller m: the same invariant at m below min(d, 9).
    function testFuzz_InvariantAtEighteenDecimalsWithSixSplDecimals(uint256 seed) public {
        _runOps(18, 6, seed, 24);
    }

    function testFuzz_InvariantAtSixDecimalsWithTwoSplDecimals(uint256 seed) public {
        _runOps(6, 2, seed, 24);
    }
}

/// @dev The old shape of `createMint`, kept only to show the double refuses it: the adapter delegatecalls
/// the Helper precompile, so the program's caller is whoever called the adapter (here the factory).
contract DelegatingFactory {
    function run() external {
        new DelegatingAdapter().createMint();
    }
}

contract DelegatingAdapter {
    function createMint() external {
        bytes32 authority = MockHelper(HELPER_PROGRAM).pda(address(this));
        (bool ok, bytes memory ret) = HELPER_PROGRAM.delegatecall(
            abi.encodeCall(MockHelper.create_and_init_mint, (6, authority, false, bytes32(0), bytes32("S")))
        );
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}

/// @dev A contract that receives a bridge message (`claimMessage`): the bridge mints the WETH to it, then
/// calls this.
contract MessageReceiver {
    uint256 public calls;

    function onMessageReceived(address, uint32, bytes calldata) external payable {
        calls += 1;
    }
}
