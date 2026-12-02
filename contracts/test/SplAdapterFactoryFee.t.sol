// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {CPI_PROGRAM} from "../src/interfaces/IRomeSpl.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockCpi} from "./mocks/RomeMocks.sol";

// The setup fee: taken once per token in `begin`, in
// Rome's native coin from an EVM caller and in SOL from a Solana caller. The CPI transfer cannot run in forge: the
// precompile is a double at its address (test/mocks/RomeMocks.sol, MockCpi), the exact call data the factory sends is
// asserted, and the live run is a separate check.
contract SplAdapterFactoryFeeTest is AssetModelBase {
    address internal constant RECIPIENT = address(0xFEE0);
    /// @dev A Solana public key standing for the requester's wallet, and the fee recipient's Solana account.
    bytes32 internal constant WALLET = keccak256("a solana wallet");
    bytes32 internal constant SOL_RECIPIENT = keccak256("the fee recipient's solana account");

    function setUp() public override {
        super.setUp();
        factory.setOpenSetup(true);
        _claimed(TOKEN);
        _claimed(TOKEN2);
        vm.deal(ALICE, 1_000e18);
        vm.deal(BOB, 1_000e18);
    }

    function _owner() internal view override returns (address) {
        return address(this);
    }

    /// @dev The EVM address Rome derives from a Solana public key: the last 20 bytes of its keccak256.
    function _evmOf(bytes32 wallet) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(wallet)))));
    }

    function _setUsdc(uint256 wei_) internal {
        factory.setFeeRecipient(RECIPIENT);
        factory.setSetupFeeUsdc(wei_);
    }

    function _setLamports(uint64 lamports) internal {
        factory.setFeeRecipientSolana(SOL_RECIPIENT);
        factory.setSetupFeeLamports(lamports);
    }

    function _beginEvm(address caller, address token, uint256 value) internal returns (address) {
        vm.prank(caller);
        return factory.begin{value: value}(NET, token, "Tether USD", "USDT", 6, 6, SALT);
    }

    function _beginSolana(address token) internal returns (address) {
        vm.prank(_evmOf(WALLET));
        return factory.beginFromSolana(NET, token, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
    }

    // ----- the settings: owner-set, 0 at first, no cap in code -----

    function test_BothFeesStartAtZeroWithNoCapInCode() public view {
        _assert(factory.setupFeeUsdc() == 0 && factory.setupFeeLamports() == 0, "fees start at 0");
        _assert(factory.feeRecipient() == address(0) && factory.feeRecipientSolana() == bytes32(0), "no recipients");
    }

    function test_TheSettingsAreTheOwnersAndEmitEvents() public {
        vm.startPrank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setSetupFeeUsdc(1);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setSetupFeeLamports(1);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setFeeRecipient(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setFeeRecipientSolana(SOL_RECIPIENT);
        vm.stopPrank();

        vm.recordLogs();
        factory.setFeeRecipient(RECIPIENT);
        factory.setFeeRecipientSolana(SOL_RECIPIENT);
        factory.setSetupFeeUsdc(5e18);
        factory.setSetupFeeLamports(200_000);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 4, "four events");
        _assert(logs[0].topics[0] == keccak256("FeeRecipientSet(address)"), "recipient event");
        _assert(logs[1].topics[0] == keccak256("FeeRecipientSolanaSet(bytes32)"), "solana recipient event");
        _assert(
            logs[2].topics[0] == keccak256("SetupFeeUsdcSet(uint256)") && abi.decode(logs[2].data, (uint256)) == 5e18,
            "usdc event"
        );
        _assert(
            logs[3].topics[0] == keccak256("SetupFeeLamportsSet(uint64)")
                && abi.decode(logs[3].data, (uint64)) == 200_000,
            "lamports event"
        );
        _assert(factory.setupFeeUsdc() == 5e18 && factory.setupFeeLamports() == 200_000, "set");
    }

    /// @dev a fee is a setting, never a cap in code. 10 SOL and 1,000 USDC can be set.
    function test_AnyFeeTheOwnerSetsIsAccepted() public {
        factory.setFeeRecipient(RECIPIENT);
        factory.setFeeRecipientSolana(SOL_RECIPIENT);
        factory.setSetupFeeUsdc(1_000e18);
        factory.setSetupFeeLamports(10_000_000_000);
        _assert(factory.setupFeeUsdc() == 1_000e18 && factory.setupFeeLamports() == 10_000_000_000, "set");
        factory.setSetupFeeUsdc(type(uint256).max);
        factory.setSetupFeeLamports(type(uint64).max);
        // Back to 0 is always allowed.
        factory.setSetupFeeUsdc(0);
        factory.setSetupFeeLamports(0);
    }

    function _beginSolanaMax(address token, uint64 maxFee) internal returns (address) {
        vm.prank(_evmOf(WALLET));
        return factory.beginFromSolana(NET, token, "Tether USD", "USDT", 6, 6, SALT, WALLET, maxFee);
    }

    /// @dev The caller's consent: a fee due above the caller's maxFeeLamports reverts, equal passes, and nothing moves on a revert.
    function test_ASolanaCallerBoundsTheFeeItPays() public {
        _setLamports(200_000);
        vm.prank(_evmOf(WALLET));
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 200_000, 199_999));
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, 199_999);
        _assert(
            CPI.transfers() == 0 && factory.pending(_key(TOKEN)) == address(0) && !factory.setupFeePaid(_key(TOKEN)),
            "a refused begin left a trace"
        );
        // The wallet signed against 200,000; the fee is raised before the call runs: refused, not charged the new fee.
        factory.setSetupFeeLamports(10_000_000_000);
        vm.prank(_evmOf(WALLET));
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 10_000_000_000, 200_000));
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, 200_000);
        _assert(CPI.transfers() == 0, "charged a fee the wallet never saw");
        // Equal to the fee due passes, and the fee taken is the one due.
        _beginSolanaMax(TOKEN, 10_000_000_000);
        _assert(CPI.transfers() == 1 && CPI.transferredLamports() == 10_000_000_000, "equal did not pass");
    }

    function test_TheBoundIsNotCheckedWhenNoFeeIsDue() public {
        // A zero fee takes nothing whatever the bound.
        _beginSolanaMax(TOKEN, 0);
        _assert(CPI.transfers() == 0, "a zero fee took something");
        // A token that has paid owes nothing: a later begin with a 0 bound passes.
        _setLamports(200_000);
        _beginSolanaMax(TOKEN2, 200_000);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        factory.cancel(NET, TOKEN2);
        _beginSolanaMax(TOKEN2, 0);
        _assert(CPI.transfers() == 1, "paid twice");
    }

    function test_AThousandUsdcFeeIsCharged() public {
        _setUsdc(1_000e18);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 1_000e18, 100e18));
        _beginEvm(ALICE, TOKEN, 100e18);
        address adapter = _beginEvm(ALICE, TOKEN, 1_000e18);
        _assert(factory.pending(_key(TOKEN)) == adapter && factory.setupFeePaid(_key(TOKEN)), "begun and paid");
        _assert(
            ALICE.balance == 0 && address(factory).balance == 1_000e18 && factory.bookedFees() == 1_000e18, "booked"
        );
    }

    function test_ATenSolFeeIsCharged() public {
        _setLamports(10_000_000_000);
        _beginSolana(TOKEN);
        _assert(CPI.transfers() == 1 && CPI.transferredLamports() == 10_000_000_000, "10 SOL moved");
        // 10,000,000,000 = 0x2540be400.
        _assert(keccak256(CPI.lastData()) == keccak256(hex"0200000000e40b5402000000"), "the instruction data");
    }

    function test_AFeeNeedsItsRecipientFirstAndARecipientIsNeverZero() public {
        vm.expectRevert(SplAdapterFactory.FeeRecipientMissing.selector);
        factory.setSetupFeeUsdc(1);
        vm.expectRevert(SplAdapterFactory.FeeRecipientMissing.selector);
        factory.setSetupFeeLamports(1);
        factory.setSetupFeeUsdc(0);
        factory.setSetupFeeLamports(0);
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.setFeeRecipient(address(0));
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.setFeeRecipientSolana(bytes32(0));
        // The EVM recipient does not stand in for the Solana one.
        factory.setFeeRecipient(RECIPIENT);
        factory.setSetupFeeUsdc(1);
        vm.expectRevert(SplAdapterFactory.FeeRecipientMissing.selector);
        factory.setSetupFeeLamports(1);
    }

    // ----- the fee from an EVM caller: Rome's native coin with the call -----

    function test_AFeeOfZeroTakesNothingAndRefusesAValue() public {
        _beginEvm(ALICE, TOKEN, 0);
        _assert(factory.bookedFees() == 0 && address(factory).balance == 0, "booked something");
        // A value sent with nothing due is refused, so no coin is stranded.
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 0, 1));
        _beginEvm(ALICE, TOKEN2, 1);
        _assert(factory.pending(_key(TOKEN2)) == address(0), "begun anyway");
    }

    function test_ABeginThatDoesNotPayTheSetFeeRevertsAndOneThatPaysTakesItOnce() public {
        _setUsdc(5e18);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 5e18, 0));
        _beginEvm(ALICE, TOKEN, 0);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 5e18, 5e18 - 1));
        _beginEvm(ALICE, TOKEN, 5e18 - 1);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 5e18, 5e18 + 1));
        _beginEvm(ALICE, TOKEN, 5e18 + 1);
        _assert(factory.pending(_key(TOKEN)) == address(0) && ALICE.balance == 1_000e18, "a refused begin kept coin");

        vm.recordLogs();
        address adapter = _beginEvm(ALICE, TOKEN, 5e18);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(factory.pending(_key(TOKEN)) == adapter, "begun");
        _assert(ALICE.balance == 995e18 && address(factory).balance == 5e18 && factory.bookedFees() == 5e18, "booked");
        _assert(factory.setupFeePaid(_key(TOKEN)), "the token is marked paid");
        bool seen;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == keccak256("SetupFeeTaken(address,uint32,address,uint256,uint64)")) {
                (uint256 usdc, uint64 lamports) = abi.decode(logs[i].data, (uint256, uint64));
                seen = usdc == 5e18 && lamports == 0 && logs[i].topics[1] == bytes32(uint256(uint160(ALICE)));
            }
        }
        _assert(seen, "SetupFeeTaken");
        _assert(CPI.transfers() == 0, "an EVM caller moved SOL");
    }

    function test_AFailedBeginReturnsTheValue() public {
        _setUsdc(5e18);
        address unclaimed = address(0x7E60);
        vm.expectRevert(SplAdapterFactory.NotVerified.selector);
        _beginEvm(ALICE, unclaimed, 5e18);
        _assert(
            ALICE.balance == 1_000e18 && factory.bookedFees() == 0 && address(factory).balance == 0, "kept the coin"
        );
    }

    function test_TheFeeIsTakenOnceForAToken() public {
        _setUsdc(5e18);
        _beginEvm(ALICE, TOKEN, 5e18);
        // The setup goes stale and is cancelled; the token's next begin pays nothing, and a value is refused.
        vm.warp(vm.getBlockTimestamp() + 1 days);
        factory.cancel(NET, TOKEN);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 0, 5e18));
        _beginEvm(BOB, TOKEN, 5e18);
        _beginEvm(BOB, TOKEN, 0);
        _assert(factory.bookedFees() == 5e18, "taken twice");
        // Another token pays its own.
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 5e18, 0));
        _beginEvm(BOB, TOKEN2, 0);
        _beginEvm(BOB, TOKEN2, 5e18);
        _assert(factory.bookedFees() == 10e18, "two tokens, two fees");
    }

    function test_FinishTakesNoFeeAndHasNoSlotForOne() public {
        _setUsdc(5e18);
        _setLamports(200_000);
        _beginEvm(ALICE, TOKEN, 5e18);
        uint256 booked = factory.bookedFees();
        vm.prank(BOB);
        factory.finish(NET, TOKEN);
        _assert(factory.bookedFees() == booked && CPI.transfers() == 0, "finish took a fee");
        // finish is not payable: a value sent with it is refused.
        _beginEvm(ALICE, TOKEN2, 5e18);
        vm.prank(BOB);
        (bool ok,) = address(factory).call{value: 1}(abi.encodeWithSelector(OPEN_FINISH, NET, TOKEN2));
        _assert(!ok, "finish took a value");
        // metadata, cancel and the owner paths are not payable either.
        vm.prank(BOB);
        (ok,) = address(factory).call{value: 1}(abi.encodeCall(factory.metadata, (NET, TOKEN2, bytes32(0), uint8(255))));
        _assert(!ok, "metadata took a value");
    }

    function test_BeginTakesTheFeeAndFinishNoMore() public {
        _setUsdc(5e18);
        vm.expectRevert(abi.encodeWithSelector(SplAdapterFactory.WrongSetupFee.selector, 5e18, 0));
        vm.prank(ALICE);
        factory.begin(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.prank(ALICE);
        address adapter = factory.begin{value: 5e18}(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        factory.finish(NET, TOKEN);
        _assert(factory.adapterOf(_key(TOKEN)) == adapter && factory.bookedFees() == 5e18, "begin with the fee");
    }

    function test_TheOwnerPathsTakeNoFee() public {
        _setUsdc(5e18);
        _setLamports(200_000);
        _setup(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, false);
        _setup(NET, TOKEN2, "Tether USD", "USDT", 6, 6, keccak256("2"), false);
        _setupEth(keccak256("3"));
        factory.prepare("Ether", "ETH", 18, 9, keccak256("4"));
        _assert(factory.bookedFees() == 0 && CPI.transfers() == 0, "an owner path took a fee");
        // They are not payable.
        (bool ok,) =
            address(factory).call{value: 1}(_finishData(NET, TOKEN, address(0xAD), "Tether USD", "USDT", 6, 6, false));
        _assert(!ok, "the owner's finish took a value");
    }

    // ----- sweeping the booked coin -----

    function test_AnyoneSweepsTheBookedCoinToTheRecipient() public {
        _setUsdc(5e18);
        vm.expectRevert(SplAdapterFactory.NothingToSweep.selector);
        factory.sweepFees();
        _beginEvm(ALICE, TOKEN, 5e18);
        _beginEvm(ALICE, TOKEN2, 5e18);
        vm.recordLogs();
        vm.prank(BOB);
        factory.sweepFees();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(RECIPIENT.balance == 10e18 && address(factory).balance == 0 && factory.bookedFees() == 0, "swept");
        _assert(logs.length == 1 && logs[0].topics[0] == keccak256("FeesSwept(address,uint256)"), "FeesSwept");
        _assert(abi.decode(logs[0].data, (uint256)) == 10e18, "the amount");
        vm.expectRevert(SplAdapterFactory.NothingToSweep.selector);
        factory.sweepFees();
    }

    function test_ASweepToARecipientThatRefusesRevertsAndKeepsTheBooking() public {
        factory.setFeeRecipient(address(new RefusesCoin()));
        factory.setSetupFeeUsdc(5e18);
        _beginEvm(ALICE, TOKEN, 5e18);
        vm.expectRevert(SplAdapterFactory.SweepFailed.selector);
        factory.sweepFees();
        _assert(factory.bookedFees() == 5e18 && address(factory).balance == 5e18, "lost the booking");
        // The owner points it somewhere that takes coin, and the same coin goes.
        factory.setFeeRecipient(RECIPIENT);
        factory.sweepFees();
        _assert(RECIPIENT.balance == 5e18, "swept after the change");
    }

    // ----- the fee from a Solana caller: SOL by a System Program transfer through the CPI precompile -----

    function test_ASolanaCallerPaysSetupFeeLamportsWithTheExactCall() public {
        _setLamports(200_000);
        vm.recordLogs();
        address adapter = _beginSolana(TOKEN);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(factory.pending(_key(TOKEN)) == adapter, "begun");
        _assert(factory.setupFeePaid(_key(TOKEN)), "marked paid");
        _assert(CPI.transfers() == 1 && CPI.transferredLamports() == 200_000, "one transfer of exactly the fee");
        _assert(factory.bookedFees() == 0 && address(factory).balance == 0, "no native coin booked");

        // What the factory sent: a plain call from the factory to the CPI precompile, the System Program (the zero key),
        // the wallet as signer and writable, the recipient writable and no signer, the Transfer instruction.
        _assert(CPI.lastCaller() == address(factory), "the factory calls the precompile itself");
        _assert(CPI.lastProgram() == bytes32(0), "the System Program");
        _assert(CPI.lastMetaCount() == 2, "two accounts");
        MockCpi.AccountMeta memory from = CPI.lastMeta(0);
        MockCpi.AccountMeta memory to = CPI.lastMeta(1);
        _assert(from.pubkey == WALLET && from.is_signer && from.is_writable, "the wallet signs and pays");
        _assert(to.pubkey == SOL_RECIPIENT && !to.is_signer && to.is_writable, "the recipient is writable only");
        // The Transfer instruction of the System Program: index 2 as u32 little endian, then 200,000 = 0x30d40 as u64.
        _assert(keccak256(CPI.lastData()) == keccak256(hex"02000000400d030000000000"), "the instruction data");
        // The whole call data, against the signature the precompile has and an independent encoding of it.
        bytes memory expected = abi.encodeWithSignature(
            "invoke(bytes32,(bytes32,bool,bool)[],bytes)", bytes32(0), _metas(), hex"02000000400d030000000000"
        );
        _assert(keccak256(CPI.lastCalldata()) == keccak256(expected), "the call data is not what the precompile takes");

        bool seen;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == keccak256("SetupFeeTaken(address,uint32,address,uint256,uint64)")) {
                (uint256 usdc, uint64 lamports) = abi.decode(logs[i].data, (uint256, uint64));
                seen =
                    usdc == 0 && lamports == 200_000 && logs[i].topics[1] == bytes32(uint256(uint160(_evmOf(WALLET))));
            }
        }
        _assert(seen, "SetupFeeTaken");
        // `Begun` names the EVM address Rome derives from the wallet, which is what a signature is matched against.
        bool begun;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == keccak256("Begun(uint32,address,address,address)")) {
                (address a, address caller) = abi.decode(logs[i].data, (address, address));
                begun = a == adapter && caller == _evmOf(WALLET);
            }
        }
        _assert(begun, "Begun does not name the wallet's Rome address");
    }

    function _metas() internal pure returns (MockCpi.AccountMeta[] memory m) {
        m = new MockCpi.AccountMeta[](2);
        m[0] = MockCpi.AccountMeta(WALLET, true, true);
        m[1] = MockCpi.AccountMeta(SOL_RECIPIENT, false, true);
    }

    function test_TheLamportsAreEncodedLittleEndian() public {
        _setLamports(1_000_000_000);
        _beginSolana(TOKEN);
        // 1,000,000,000 = 0x3b9aca00.
        _assert(keccak256(CPI.lastData()) == keccak256(hex"0200000000ca9a3b00000000"), "1 SOL");
        _assert(CPI.transferredLamports() == 1_000_000_000, "amount");
        _setLamports(1);
        _beginSolana(TOKEN2);
        _assert(keccak256(CPI.lastData()) == keccak256(hex"020000000100000000000000"), "1 lamport");
    }

    function test_TheKeyMustBeTheCallersOwn() public {
        _setLamports(200_000);
        // Somebody else's wallet as the payer: refused.
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotTheCaller.selector);
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
        // The caller's own wallet but another key given: refused too.
        vm.prank(_evmOf(WALLET));
        vm.expectRevert(SplAdapterFactory.NotTheCaller.selector);
        factory.beginFromSolana(
            NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, keccak256("someone else"), type(uint64).max
        );
        _assert(CPI.transfers() == 0 && factory.pending(_key(TOKEN)) == address(0), "something went through");
    }

    function test_TheKeyIsCheckedEvenWhenTheLamportFeeIsZero() public {
        // An EVM caller cannot skip setupFeeUsdc by taking the Solana path with a key of its own choosing.
        _setUsdc(5e18);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotTheCaller.selector);
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
        // A real Solana caller, with the lamport fee at 0, takes nothing.
        _beginSolana(TOKEN);
        _assert(CPI.calls() == 0 && CPI.transfers() == 0, "a zero fee made a CPI");
        _assert(!factory.setupFeePaid(_key(TOKEN)), "marked paid with nothing taken");
    }

    function test_ASolanaBeginIsNotPayable() public {
        _setLamports(200_000);
        vm.deal(_evmOf(WALLET), 1e18);
        vm.prank(_evmOf(WALLET));
        (bool ok,) = address(factory).call{value: 1}(
            abi.encodeCall(
                factory.beginFromSolana, (NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max)
            )
        );
        _assert(!ok, "a value was taken on the SOL path");
    }

    function test_ARefusedTransferUndoesTheWholeBegin() public {
        _setLamports(200_000);
        CPI.setFailTransfers(true);
        vm.prank(_evmOf(WALLET));
        vm.expectRevert(bytes("invoke(): the wallet has too few lamports"));
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
        _assert(factory.pending(_key(TOKEN)) == address(0), "pending left behind");
        _assert(
            !factory.setupFeePaid(_key(TOKEN)) && factory.adapterOf(_key(TOKEN)) == address(0), "marked paid or made"
        );
        CPI.setFailTransfers(false);
        _beginSolana(TOKEN);
        _assert(CPI.transfers() == 1, "retry");
    }

    function test_AChainWithNoCpiPrecompileRefusesInsteadOfTakingNothing() public {
        _setLamports(200_000);
        vm.etch(CPI_PROGRAM, "");
        vm.prank(_evmOf(WALLET));
        vm.expectRevert(SplAdapterFactory.CpiUnavailable.selector);
        factory.beginFromSolana(NET, TOKEN, "Tether USD", "USDT", 6, 6, SALT, WALLET, type(uint64).max);
    }

    function test_ASolanaTokenPaysOnceAndAnEvmFeeOnceAcrossBothRoutes() public {
        _setLamports(200_000);
        _setUsdc(5e18);
        _beginSolana(TOKEN);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        factory.cancel(NET, TOKEN);
        // The token has paid in SOL: its next begin, by an EVM caller or a Solana one, pays nothing more.
        _beginSolana(TOKEN);
        _assert(CPI.transfers() == 1, "a second SOL fee for the same token");
        vm.warp(vm.getBlockTimestamp() + 1 days);
        factory.cancel(NET, TOKEN);
        _beginEvm(ALICE, TOKEN, 0);
        _assert(factory.bookedFees() == 0, "an EVM fee for a token that paid in SOL");
        // The other direction: paid in coin, then a Solana caller pays no SOL.
        _beginEvm(ALICE, TOKEN2, 5e18);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        factory.cancel(NET, TOKEN2);
        _beginSolana(TOKEN2);
        _assert(CPI.transfers() == 1 && factory.bookedFees() == 5e18, "a second fee");
    }

    function test_TheOwnerCanTurnTheLamportFeeBackToZeroAndNothingIsTaken() public {
        _setLamports(200_000);
        factory.setSetupFeeLamports(0);
        _beginSolana(TOKEN);
        _assert(CPI.transfers() == 0, "taken at 0");
    }
}

/// @dev A fee recipient that refuses native coin.
contract RefusesCoin {
    fallback() external {}
}
