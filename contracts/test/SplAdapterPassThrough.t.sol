// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {SPL_CACHED} from "../src/interfaces/IRomeSpl.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplPassThrough} from "../src/SplPassThrough.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockWrapper, MockSplCached} from "./mocks/RomeMocks.sol";

/// @dev A contract that holds a wrapper balance and does what its owner tells it: a Vault Bridge, a DAI-escrow or a governance receiver.
contract Holder {
    function exec(address target, bytes calldata data) external returns (bytes memory ret) {
        bool ok;
        (ok, ret) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}

/// @dev A wrapper that makes the token account and then refuses the allowance with `false`, not a revert.
contract RefusingApproveWrapper {
    bytes32 public mint_id = keccak256("a refusing wrapper's mint");

    function create_token_account(address user) external returns (bytes32) {
        MockSplCached(SPL_CACHED).createAccount(mint_id, user);
        return bytes32(uint256(uint160(user)));
    }

    function approve(address, uint256) external pure returns (bool) {
        return false;
    }
}

/// @dev What a pass-through asks its maker for: `wrapper`.
contract PassThroughMaker {
    address public wrapper;

    constructor(address wrapper_) {
        wrapper = wrapper_;
    }

    function make() external returns (address) {
        return address(new SplPassThrough());
    }
}

// A claim into a contract. The contract is paid from the adapter's own escrow first, by a ledger move, and any shortfall is minted into the adapter's
// keyless pass-through account P and moved on by the wrapper, so the contract holds an ordinary wrapper balance it can transfer, approve and bridge
// back. The EOA path and the send (`burn`) are unchanged. The mechanism ran on the Rome test chain; the doubles here keep its rules: P has no code, the
// wrapper is P's SPL delegate, the adapter is P's only spender, and a codeless account's balance is its own SPL.
contract SplAdapterPassThroughTest is AssetModelBase {
    MockSplCached internal constant SPL = MockSplCached(SPL_CACHED);
    address internal constant CAROL = address(0xCA201);

    SplAdapter internal a;
    MockWrapper internal w;
    Holder internal h1;
    Holder internal h2;
    bytes32 internal mintId;

    function _owner() internal view override returns (address) {
        return address(this);
    }

    function setUp() public override {
        super.setUp();
        _claimed(TOKEN);
        a = SplAdapter(_ownerSetup(TOKEN));
        w = MockWrapper(a.wrapper());
        mintId = a.mintId();
        h1 = new Holder();
        h2 = new Holder();
    }

    // ----- helpers -----

    function _spl(address who) internal view returns (uint256) {
        return SPL.bal(mintId, who);
    }

    function _claimTo(address to, uint256 amount) internal {
        bridge.claimAsset(NET, TOKEN, to, amount);
    }

    function _approveAdapter(address eoa) internal {
        vm.prank(eoa);
        w.approve(address(a), type(uint256).max);
    }

    /// @dev `who` sends `amount` back through the bridge: the adapter takes it into its escrow.
    function _sendBack(address eoa, uint256 amount) internal {
        _approveAdapter(eoa);
        vm.prank(eoa);
        bridge.bridgeAsset(address(a), amount);
    }

    function _holderSendBack(Holder h, uint256 amount) internal {
        h.exec(address(w), abi.encodeCall(w.approve, (address(a), type(uint256).max)));
        h.exec(address(bridge), abi.encodeCall(bridge.bridgeAsset, (address(a), amount)));
    }

    /// @dev Fills the escrow with `amount`: ALICE is claimed that much and sends it back.
    function _fillEscrow(uint256 amount) internal {
        _claimTo(ALICE, amount);
        _sendBack(ALICE, amount);
    }

    function _p() internal view returns (address) {
        return a.passThrough();
    }

    // ----- the pass-through account -----

    function test_ThePassThroughAddressIsKnownBeforeItIsMadeAndIsTheCreate2OfItsCode() public view {
        address expected = address(
            uint160(
                uint256(
                    keccak256(
                        abi.encodePacked(
                            bytes1(0xff),
                            address(a),
                            bytes32("SplAdapter.passThrough"),
                            keccak256(type(SplPassThrough).creationCode)
                        )
                    )
                )
            )
        );
        _assert(a.passThrough() == expected, "the predicted address");
        _assert(!a.hasPassThrough() && _p().code.length == 0, "nothing there yet");
    }

    function test_AnyoneMakesItOnceAndItEndsWithNoCodeTheWrapperAsDelegateAndTheAdapterAsSpender() public {
        vm.recordLogs();
        vm.prank(CAROL);
        address p = a.ensurePassThrough();
        _assert(vm.getRecordedLogs().length == 1, "one event, PassThroughMade");
        _assert(p == _p() && a.hasPassThrough(), "made where predicted");
        _assert(p.code.length == 0, "it returns empty code");
        _assert(SPL.hasAccount(mintId, p), "its token account exists");
        _assert(SPL.delegate(mintId, p) == address(w), "the wrapper is its SPL delegate");
        _assert(SPL.delegated(mintId, p) == type(uint64).max, "for u64 max");
        _assert(w.allowance(p, address(a)) == type(uint256).max, "the adapter is its unlimited spender");
        _assert(w.balanceOf(p) == 0, "it holds nothing");
        // A second call changes nothing and makes no event.
        vm.recordLogs();
        _assert(a.ensurePassThrough() == p, "the same address");
        _assert(vm.getRecordedLogs().length == 0, "no second event");
    }

    function test_ItCannotBeMadeBeforeTheWrapperIsBound() public {
        address fresh = factory.prepare("Other", "OTH", 6, 6, keccak256("another salt"));
        vm.expectRevert(SplAdapter.NotSetUp.selector);
        SplAdapter(fresh).ensurePassThrough();
    }

    function test_AStrangerCannotPullFromItAndNobodyElseHasAnAllowance() public {
        address p = a.ensurePassThrough();
        _assert(w.allowance(p, ALICE) == 0 && w.allowance(p, address(this)) == 0, "no other allowance");
        vm.prank(ALICE);
        vm.expectRevert();
        w.transferFrom(p, ALICE, 1);
        // Not even with units in it: the claim leaves none, and a transfer of one in is refused to be taken out by a stranger.
        _claimTo(ALICE, 10);
        vm.prank(ALICE);
        w.transfer(p, 4);
        _assert(w.balanceOf(p) == 4, "units sent to it sit there");
        vm.prank(BOB);
        vm.expectRevert();
        w.transferFrom(p, BOB, 4);
        vm.prank(address(h1));
        vm.expectRevert();
        w.transferFrom(p, address(h1), 4);
    }

    // ----- a contract recipient -----

    function test_AContractGetsAnOrdinaryWrapperBalanceItCanTransferApproveAndBridgeBack() public {
        a.ensurePassThrough();
        _claimTo(address(h1), 1000);
        _assert(w.balanceOf(address(h1)) == 1000 && w.totalSupply() == 1000, "its wrapper balance");
        _assert(w.balanceOf(_p()) == 0, "the pass-through is empty");
        // It transfers to a person and to another contract.
        h1.exec(address(w), abi.encodeCall(w.transfer, (ALICE, 300)));
        h1.exec(address(w), abi.encodeCall(w.transfer, (address(h2), 100)));
        _assert(w.balanceOf(address(h1)) == 600 && _spl(ALICE) == 300 && w.balanceOf(address(h2)) == 100, "transfers");
        // It approves a spender, who pulls from it.
        h1.exec(address(w), abi.encodeCall(w.approve, (BOB, 50)));
        vm.prank(BOB);
        w.transferFrom(address(h1), BOB, 50);
        _assert(w.balanceOf(address(h1)) == 550 && _spl(BOB) == 50, "approve and pull");
        // It bridges back: the adapter takes it into its escrow.
        _holderSendBack(h1, 200);
        _assert(w.balanceOf(address(h1)) == 350 && a.escrow() == 200, "bridged back");
        _assert(w.totalSupply() == 1000, "supply unchanged by moves");
    }

    function test_TheEscrowPaysFirstAndTheSupplyStaysFlatWhenItCoversTheClaim() public {
        a.ensurePassThrough();
        _fillEscrow(600);
        uint256 supply = w.totalSupply();
        uint256 mints = SPL.mintCount(mintId);
        _claimTo(address(h1), 500);
        _assert(w.balanceOf(address(h1)) == 500, "paid");
        _assert(a.escrow() == 100, "from the escrow");
        _assert(w.totalSupply() == supply && SPL.mintCount(mintId) == mints, "nothing minted");
        _assert(w.pulls(_p()) == 0, "the pass-through was not touched");
    }

    function test_TheShortfallIsMintedIntoThePassThroughAndMovedOn() public {
        a.ensurePassThrough();
        _fillEscrow(100);
        uint256 mints = SPL.mintCount(mintId);
        uint256 supply = w.totalSupply();
        _claimTo(address(h1), 250);
        _assert(w.balanceOf(address(h1)) == 250, "paid in full");
        _assert(a.escrow() == 0, "the escrow went first");
        _assert(w.totalSupply() == supply + 150 && SPL.mintCount(mintId) == mints + 1, "only the shortfall was minted");
        _assert(SPL.lastMinter(mintId) == address(a), "the adapter minted");
        _assert(w.pulls(_p()) == 1 && w.balanceOf(_p()) == 0, "moved out of the pass-through, which is empty again");
    }

    function test_ThePassThroughIsEmptyAfterEveryClaim() public {
        a.ensurePassThrough();
        for (uint256 i = 1; i <= 5; i++) {
            _claimTo(address(h1), i * 7);
            _assert(w.balanceOf(_p()) == 0 && _spl(_p()) == 0, "empty after a claim");
            _claimTo(address(h2), i * 3);
            _assert(w.balanceOf(_p()) == 0, "empty after another claim");
        }
        _assert(w.balanceOf(address(h1)) == 7 * 15 && w.balanceOf(address(h2)) == 3 * 15, "the sums");
    }

    function test_AClaimToAContractNeedsThePassThroughOnlyForAShortfallAndTheLeafStaysClaimable() public {
        vm.expectRevert(SplAdapter.PassThroughMissing.selector);
        _claimTo(address(h1), 100);
        _assert(w.balanceOf(address(h1)) == 0 && w.totalSupply() == 0, "a revert left nothing");
        // The escrow covers a claim without it.
        _fillEscrow(100);
        _claimTo(address(h1), 100);
        _assert(w.balanceOf(address(h1)) == 100, "paid from the escrow, no pass-through needed");
        // Anyone makes it, and the claim that was stuck lands.
        vm.expectRevert(SplAdapter.PassThroughMissing.selector);
        _claimTo(address(h1), 5);
        vm.prank(CAROL);
        a.ensurePassThrough();
        _claimTo(address(h1), 5);
        _assert(w.balanceOf(address(h1)) == 105, "the stuck claim lands after ensurePassThrough");
    }

    // ----- what a claim may not reach -----

    function test_ClaimsToThePassThroughTheAdapterAndTheWrapperRevertBeforeAndAfterItIsMade() public {
        address p = _p();
        for (uint256 round = 0; round < 2; round++) {
            vm.expectRevert(abi.encodeWithSelector(SplAdapter.RecipientRefused.selector, p));
            _claimTo(p, 5);
            vm.expectRevert(abi.encodeWithSelector(SplAdapter.RecipientRefused.selector, address(a)));
            _claimTo(address(a), 5);
            vm.expectRevert(abi.encodeWithSelector(SplAdapter.RecipientRefused.selector, address(w)));
            _claimTo(address(w), 5);
            if (round == 0) a.ensurePassThrough();
        }
        _assert(w.totalSupply() == 0, "nothing was minted");
    }

    function test_AZeroValueClaimPassesToAnyRecipientAndBeforeTheRouteIsChecked() public {
        _claimTo(address(h1), 0);
        _claimTo(_p(), 0);
        _claimTo(address(a), 0);
        vm.prank(REFUSER);
        book.refuseOrigin(NET, TOKEN, bytes32(0), "r", "u");
        _claimTo(address(h1), 0);
        _claimTo(ALICE, 0);
        _assert(w.totalSupply() == 0, "nothing minted");
    }

    function test_AStoppedRouteRevertsTheClaimToAContractAndItLandsAfterTheRouteOpens() public {
        a.ensurePassThrough();
        vm.prank(REFUSER);
        book.refuseOrigin(NET, TOKEN, bytes32(0), "r", "u");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.NotCarried));
        _claimTo(address(h1), 100);
        _assert(w.balanceOf(address(h1)) == 0, "nothing was paid");
        // The send out works while the route is stopped.
        book.openOrigin(NET, TOKEN);
        _claimTo(ALICE, 40);
        vm.prank(REFUSER);
        book.refuseOrigin(NET, TOKEN, bytes32(0), "r", "u");
        _sendBack(ALICE, 40);
        book.openOrigin(NET, TOKEN);
        _claimTo(address(h1), 100);
        _assert(w.balanceOf(address(h1)) == 100, "the leaf was still claimable");
    }

    // ----- the EOA path and the send are as they were -----

    function test_TheEoaPathPaysFromTheEscrowFirstThenMintsAndNeverTouchesThePassThrough() public {
        _claimTo(ALICE, 100);
        _assert(w.ensureCalls(ALICE) == 1 && SPL.mintCount(mintId) == 1, "a fresh claim makes the account and mints");
        _sendBack(ALICE, 40);
        _assert(a.escrow() == 40, "escrow");
        _claimTo(BOB, 100);
        _assert(_spl(BOB) == 100 && a.escrow() == 0, "paid: 40 from the escrow, 60 minted");
        _assert(SPL.mintCount(mintId) == 2 && w.totalSupply() == 160, "only the shortfall was minted");
        _assert(w.ensureCalls(BOB) == 0, "the escrow transfer already made the account, so no second ensure");
        // A claim the escrow covers makes no account call and no mint.
        _sendBack(BOB, 30);
        _claimTo(CAROL, 30);
        _assert(w.ensureCalls(CAROL) == 0 && SPL.mintCount(mintId) == 2, "covered by the escrow");
        _assert(_spl(CAROL) == 30, "paid");
        _assert(!a.hasPassThrough() && w.pulls(_p()) == 0, "the pass-through was never needed");
    }

    function test_TheEoaPathNeedsNoPassThroughEvenWhenItIsMade() public {
        a.ensurePassThrough();
        _claimTo(ALICE, 77);
        _assert(_spl(ALICE) == 77 && w.pulls(_p()) == 0, "an EOA's claim never goes through the pass-through");
    }

    function test_TheSendStillMovesTheUnitsIntoTheEscrow() public {
        a.ensurePassThrough();
        _claimTo(ALICE, 10);
        _sendBack(ALICE, 10);
        _assert(a.escrow() == 10 && w.balanceOf(ALICE) == 0, "a send moves the units into the escrow");
    }

    function test_OnlyTheMintUsesThePassThroughsAllowance() public view {
        string memory src = vm.readFile("src/SplAdapter.sol");
        _assert(_count(src, ".transferFrom(") == 2, "two wrapper pulls in the adapter");
        _assert(_count(src, "w.transferFrom(passThrough, to, shortfall)") == 1, "the mint pulls from the pass-through");
        _assert(
            _count(src, "w.transferFrom(account, address(this), amount)") == 1,
            "the send pulls from its caller's account"
        );
    }

    function _count(string memory haystack, string memory needle) internal pure returns (uint256 n) {
        bytes memory h = bytes(haystack);
        bytes memory nd = bytes(needle);
        for (uint256 i = 0; i + nd.length <= h.length; i++) {
            bool same = true;
            for (uint256 j = 0; j < nd.length; j++) {
                if (h[i + j] != nd[j]) {
                    same = false;
                    break;
                }
            }
            if (same) n++;
        }
    }

    // ----- invariants over sequences of mints, burns and transfers -----

    address[3] internal eoas;
    Holder[2] internal holders;
    uint256 internal shortfallClaims;

    function _actor(uint256 r) internal view returns (address) {
        uint256 k = r % 5;
        return k < 3 ? eoas[k] : address(holders[k - 3]);
    }

    function _balanceOfActor(address who) internal view returns (uint256) {
        return w.balanceOf(who);
    }

    function _transferFrom(address from, address to, uint256 amount) internal {
        if (from.code.length != 0) {
            Holder(from).exec(address(w), abi.encodeCall(w.transfer, (to, amount)));
        } else {
            vm.prank(from);
            w.transfer(to, amount);
        }
    }

    function _burnFrom(address from, uint256 amount) internal {
        if (from.code.length != 0) {
            _holderSendBack(Holder(from), amount);
        } else {
            _sendBack(from, amount);
        }
    }

    function _step(uint256 r) internal {
        uint256 op = r % 6;
        uint256 x = (r >> 8) % 5000;
        address who = _actor(r >> 40);
        address other = _actor(r >> 80);
        if (op == 0 || op == 1) {
            uint256 before = SPL.mintCount(mintId);
            _claimTo(who, x);
            if (who.code.length != 0 && SPL.mintCount(mintId) != before) shortfallClaims++;
        } else if (op == 2 || op == 3) {
            uint256 bal = _balanceOfActor(who);
            uint256 amount = x < bal ? x : bal;
            if (amount != 0) _burnFrom(who, amount);
        } else {
            uint256 bal = _balanceOfActor(who);
            uint256 amount = x < bal ? x : bal;
            if (amount != 0 && other != who) _transferFrom(who, other, amount);
        }
    }

    function _checkInvariants() internal view {
        address p = _p();
        _assert(w.balanceOf(p) == 0 && _spl(p) == 0, "P holds nothing after every operation");
        _assert(p.code.length == 0, "P has no code");
        _assert(
            w.escrowTotal() == _spl(address(w)),
            "the wrapper's escrow ledger total equals the escrow account's SPL balance"
        );
        _assert(
            w.balanceOf(address(a)) + w.balanceOf(address(holders[0])) + w.balanceOf(address(holders[1]))
                == w.escrowTotal(),
            "the ledgers are the escrow"
        );
        _assert(
            _spl(eoas[0]) + _spl(eoas[1]) + _spl(eoas[2]) + _spl(address(w)) + _spl(p) == w.totalSupply(),
            "the supply is what people hold plus the escrow"
        );
        _assert(w.totalSupply() == a.circulating() + a.escrow(), "supply equals circulating plus escrow");
        _assert(w.pulls(p) == shortfallClaims, "only a shortfall mint used the pass-through's allowance");
        _assert(w.allowance(p, address(a)) == type(uint256).max, "its allowance is never spent");
    }

    function testFuzz_SequencesOfMintsBurnsAndTransfersKeepTheInvariants(uint256 seed) public {
        a.ensurePassThrough();
        eoas = [ALICE, BOB, CAROL];
        holders = [h1, h2];
        for (uint256 i = 0; i < 40; i++) {
            _step(uint256(keccak256(abi.encode(seed, i))));
            _checkInvariants();
        }
    }

    /// @dev The same with the pass-through made halfway: a shortfall claim before it reverts and leaves everything as it was.
    function testFuzz_ASequenceWithThePassThroughMadeLateKeepsTheInvariants(uint256 seed) public {
        eoas = [ALICE, BOB, CAROL];
        holders = [h1, h2];
        for (uint256 i = 0; i < 40; i++) {
            if (i == 20) a.ensurePassThrough();
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            if (!a.hasPassThrough() && (r % 6) < 2 && _actor(r >> 40).code.length != 0) {
                uint256 escrowBefore = a.escrow();
                uint256 amount = (r >> 8) % 5000;
                if (amount > escrowBefore) {
                    uint256 supply = w.totalSupply();
                    vm.expectRevert(SplAdapter.PassThroughMissing.selector);
                    _claimTo(_actor(r >> 40), amount);
                    _assert(w.totalSupply() == supply && a.escrow() == escrowBefore, "a refused claim changed nothing");
                    continue;
                }
            }
            _step(r);
            if (a.hasPassThrough()) _checkInvariants();
        }
    }

    function test_ThePassThroughConstructorRevertsWhenTheWrapperRefusesTheAllowanceWithFalse() public {
        PassThroughMaker refusing = new PassThroughMaker(address(new RefusingApproveWrapper()));
        vm.expectRevert(SplPassThrough.ApproveRefused.selector);
        refusing.make();
        PassThroughMaker good =
            new PassThroughMaker(address(new MockWrapper(keccak256("a good mint"), "Name", "SYM", 6)));
        _assert(good.make() != address(0), "a wrapper that approves makes it");
    }
}
