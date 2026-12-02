// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm, VM_ADDRESS} from "./Vm.sol";
import {CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../src/interfaces/IRomeSpl.sol";
import {
    IMintReader,
    FLAG_TOKEN_2022,
    FLAG_FREEZE,
    FLAG_TRANSFER_FEE,
    FLAG_INERT_HOOK,
    FLAG_PERMISSIONED_BURN,
    STOP_FREEZE,
    STOP_PAUSE,
    STOP_FEE_AUTHORITY,
    STOP_HOOK_AUTHORITY
} from "../src/interfaces/IMintReader.sol";
import {MintReader} from "../src/MintReader.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {MintBytes} from "./MintBytes.sol";
import {MockCpi, MockSystemProgram} from "./mocks/RomeMocks.sol";

// The MintReader (the class of a Solana-born mint, and what a chain's gas mint
// may be). It reads the account through the CPI precompile's `account_info`, walks every byte, and fails closed: an
// unknown extension, a bad length, a repeated entry or a byte nobody walked gives "Solana and Rome only", or a refusal from
// `gasVerdict`. One test per row of the class table, and one per refusal.
contract MintReaderTest {
    Vm internal constant vm = Vm(VM_ADDRESS);
    MockCpi internal constant CPI = MockCpi(CPI_PROGRAM);

    bytes32 internal constant MINT = keccak256("the mint");
    bytes32 internal constant AUTH = keccak256("mint authority");
    bytes32 internal constant FREEZE = keccak256("freeze authority");
    bytes32 internal constant OTHER = keccak256("another key");
    bytes32 internal constant HOOK_PROGRAM = keccak256("hook program");

    IMintReader internal reader;

    function setUp() public {
        vm.etch(CPI_PROGRAM, address(new MockCpi()).code);
        vm.etch(SYSTEM_PROGRAM_PRECOMPILE, address(new MockSystemProgram()).code);
        reader = new MintReader();
    }

    function _assert(bool ok, string memory why) internal pure {
        require(ok, why);
    }

    function _classic(bytes32 freeze) internal pure returns (bytes memory) {
        return MintBytes.base(AUTH, 1_000_000, 6, freeze);
    }

    function _t22(bytes memory exts, bytes32 freeze) internal pure returns (bytes memory) {
        return MintBytes.t22(_classic(freeze), exts);
    }

    function _put(bytes32 owner, bytes memory data) internal {
        CPI.setAccount(MINT, owner, data);
    }

    function _class(bytes memory exts, bytes32 freeze)
        internal
        returns (IMintReader.MintClass cls, IMintReader.Reason why)
    {
        _put(MintBytes.PROGRAM_2022, _t22(exts, freeze));
        return reader.classOf(MINT);
    }

    function _is(
        bytes memory exts,
        bytes32 freeze,
        IMintReader.MintClass cls,
        IMintReader.Reason why,
        string memory label
    ) internal {
        (IMintReader.MintClass c, IMintReader.Reason r) = _class(exts, freeze);
        _assert(c == cls, string.concat(label, ": class"));
        _assert(r == why, string.concat(label, ": reason"));
    }

    // ----- the base mint -----

    function test_AClassicMintWithNoFreezeAuthorityIsCopiedOut() public {
        _put(MintBytes.CLASSIC_PROGRAM, _classic(0));
        IMintReader.MintInfo memory info = reader.read(MINT);
        _assert(info.status == IMintReader.Reason.None, "walked");
        _assert(!info.token2022 && info.decimals == 6 && info.supply == 1_000_000, "fields");
        _assert(info.mintAuthority == AUTH && info.freezeAuthority == bytes32(0), "authorities");
        _assert(info.flags == 0, "no flags");
        (IMintReader.MintClass c, IMintReader.Reason r) = reader.classOf(MINT);
        _assert(c == IMintReader.MintClass.CopiedOut && r == IMintReader.Reason.None, "copied out");
    }

    function test_AFreezeAuthorityIsCopiedOutWithTheRiskShown() public {
        _put(MintBytes.CLASSIC_PROGRAM, _classic(FREEZE));
        IMintReader.MintInfo memory info = reader.read(MINT);
        _assert(info.freezeAuthority == FREEZE && info.flags == FLAG_FREEZE, "the freeze flag");
        (IMintReader.MintClass c,) = reader.classOf(MINT);
        _assert(c == IMintReader.MintClass.CopiedOut, "copied out");
    }

    function test_ATokenTwentyTwentyTwoMintWithNoEntriesIsCopiedOut() public {
        _put(MintBytes.PROGRAM_2022, _classic(0));
        IMintReader.MintInfo memory info = reader.read(MINT);
        _assert(info.token2022 && info.flags == FLAG_TOKEN_2022 && info.extensions == 0, "an empty Token-2022 mint");
        (IMintReader.MintClass c,) = reader.classOf(MINT);
        _assert(c == IMintReader.MintClass.CopiedOut, "copied out");
        // The same, padded to its full length with an account type and no entries.
        _put(MintBytes.PROGRAM_2022, MintBytes.t22(_classic(0), ""));
        (c,) = reader.classOf(MINT);
        _assert(c == IMintReader.MintClass.CopiedOut, "padded, no entries");
    }

    function test_AnAccountThatIsNotAMintOfTheTokenProgramsIsNotRead() public {
        // Not there at all: an empty account, owned by the System Program.
        (IMintReader.MintClass c, IMintReader.Reason r) = reader.classOf(MINT);
        _assert(c == IMintReader.MintClass.SolanaAndRomeOnly && r == IMintReader.Reason.WrongOwner, "no account");
        // Owned by another program.
        _put(OTHER, _classic(0));
        (c, r) = reader.classOf(MINT);
        _assert(r == IMintReader.Reason.WrongOwner, "wrong owner");
        // Too short, or not initialised.
        _put(MintBytes.CLASSIC_PROGRAM, MintBytes.zeros(40));
        (c, r) = reader.classOf(MINT);
        _assert(c == IMintReader.MintClass.SolanaAndRomeOnly && r == IMintReader.Reason.NotInitialized, "short");
        bytes memory raw = _classic(0);
        raw[45] = 0x00;
        _put(MintBytes.CLASSIC_PROGRAM, raw);
        (c, r) = reader.classOf(MINT);
        _assert(r == IMintReader.Reason.NotInitialized, "not initialised");
        // The precompile reverts: fail closed, no revert of ours.
        CPI.setFailReads(true);
        (c, r) = reader.classOf(MINT);
        _assert(c == IMintReader.MintClass.SolanaAndRomeOnly && r == IMintReader.Reason.Unreadable, "unreadable");
        CPI.setFailReads(false);
    }

    function test_ABadLayoutOfTheBaseMintFailsClosed() public {
        // A bad COption tag.
        bytes memory raw = _classic(0);
        raw[0] = 0x02;
        _put(MintBytes.CLASSIC_PROGRAM, raw);
        (IMintReader.MintClass c, IMintReader.Reason r) = reader.classOf(MINT);
        _assert(c == IMintReader.MintClass.SolanaAndRomeOnly && r == IMintReader.Reason.BadLayout, "bad option tag");
        raw = _classic(FREEZE);
        raw[46] = 0x07;
        _put(MintBytes.CLASSIC_PROGRAM, raw);
        (, r) = reader.classOf(MINT);
        _assert(r == IMintReader.Reason.BadLayout, "bad freeze tag");
        // Initialised flag other than 1.
        raw = _classic(0);
        raw[45] = 0x02;
        _put(MintBytes.CLASSIC_PROGRAM, raw);
        (, r) = reader.classOf(MINT);
        _assert(r == IMintReader.Reason.BadLayout, "bad initialised flag");
        // Bytes after the 82 of a classic mint.
        _put(MintBytes.CLASSIC_PROGRAM, abi.encodePacked(_classic(0), bytes1(0x00)));
        (, r) = reader.classOf(MINT);
        _assert(r == IMintReader.Reason.BadLayout, "a classic mint with bytes left over");
        // A Token-2022 mint between 83 and 165 bytes.
        _put(MintBytes.PROGRAM_2022, abi.encodePacked(_classic(0), MintBytes.zeros(20)));
        (, r) = reader.classOf(MINT);
        _assert(r == IMintReader.Reason.BadLayout, "a short Token-2022 account");
        // The padding is not all zero, or the account type is not "mint".
        bytes memory t = _t22("", 0);
        t[100] = 0x01;
        _put(MintBytes.PROGRAM_2022, t);
        (, r) = reader.classOf(MINT);
        _assert(r == IMintReader.Reason.BadLayout, "padding");
        t = _t22("", 0);
        t[165] = 0x02;
        _put(MintBytes.PROGRAM_2022, t);
        (, r) = reader.classOf(MINT);
        _assert(r == IMintReader.Reason.BadLayout, "account type");
    }

    // ----- the class table, row by row -----

    function test_RowNoExtensionsAndNoFreezeAuthority() public {
        _is("", 0, IMintReader.MintClass.CopiedOut, IMintReader.Reason.None, "none");
    }

    function test_RowFreezeAuthorityIsCopiedOutWithTheRiskShown() public {
        _is("", FREEZE, IMintReader.MintClass.CopiedOut, IMintReader.Reason.None, "freeze");
        IMintReader.MintInfo memory info = reader.read(MINT);
        _assert(info.flags & FLAG_FREEZE != 0 && info.flags & FLAG_TOKEN_2022 != 0, "flags");
    }

    function test_RowMetadataPointerToItselfMetadataGroupAndMemberAreCopiedOut() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(OTHER, MINT),
            MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "https://example.com/bonk.json"),
            MintBytes.ext(MintBytes.GROUP_POINTER, abi.encodePacked(OTHER, OTHER)),
            MintBytes.ext(
                MintBytes.TOKEN_GROUP, abi.encodePacked(OTHER, MINT, MintBytes.le(1, 8), MintBytes.le(10, 8))
            ),
            MintBytes.ext(MintBytes.GROUP_MEMBER_POINTER, abi.encodePacked(OTHER, OTHER)),
            MintBytes.ext(MintBytes.TOKEN_GROUP_MEMBER, abi.encodePacked(MINT, OTHER, MintBytes.le(1, 8)))
        );
        _is(exts, 0, IMintReader.MintClass.CopiedOut, IMintReader.Reason.None, "metadata, group, member");
    }

    function test_RowPermissionedBurnAndACloseAuthorityOfNoneAreCopiedOut() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.ext(MintBytes.PERMISSIONED_BURN, abi.encodePacked(OTHER)), MintBytes.closeAuthority(bytes32(0))
        );
        _is(exts, 0, IMintReader.MintClass.CopiedOut, IMintReader.Reason.None, "permissioned burn, close none");
        IMintReader.MintInfo memory info = reader.read(MINT);
        _assert(info.flags & FLAG_PERMISSIONED_BURN != 0, "the flag");
    }

    function test_RowALiveMintCloseAuthorityIsSolanaAndRomeOnly() public {
        _is(
            MintBytes.closeAuthority(OTHER),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.CloseAuthority,
            "live close authority"
        );
    }

    function test_RowATransferFeeWithBasisPointsInEitherScheduleIsSolanaAndRomeOnlyAndShown() public {
        bytes memory fee = MintBytes.feeConfig(OTHER, OTHER, 100, 5_000, 250, 9_000);
        _is(fee, 0, IMintReader.MintClass.SolanaAndRomeOnly, IMintReader.Reason.TransferFee, "fee");
        IMintReader.MintInfo memory info = reader.read(MINT);
        _assert(info.flags & FLAG_TRANSFER_FEE != 0, "the fee flag");
        _assert(info.feeBpsOlder == 100 && info.feeMaxOlder == 5_000, "older schedule");
        _assert(info.feeBpsNewer == 250 && info.feeMaxNewer == 9_000, "newer schedule");
        _assert(info.feeAuthority == OTHER && info.feeWithdrawAuthority == OTHER, "authorities");
        // No authority left, so the schedule is all there will ever be: the older side alone, the newer side alone.
        _is(
            MintBytes.feeConfig(0, OTHER, 1, 0, 0, 0),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.TransferFee,
            "older bps only, no authority"
        );
        _is(
            MintBytes.feeConfig(0, OTHER, 0, 0, 1, 0),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.TransferFee,
            "newer bps only, no authority"
        );
    }

    function test_RowAFullFeeAndAFeeWithAFreezeAuthorityAreSolanaAndRomeOnly() public {
        _is(
            MintBytes.feeConfig(OTHER, OTHER, 10_000, type(uint64).max, 10_000, type(uint64).max),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.TransferFee,
            "100 percent fee"
        );
        _is(
            MintBytes.feeConfig(OTHER, OTHER, 100, 5_000, 100, 5_000),
            FREEZE,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.TransferFee,
            "fee and freeze"
        );
    }

    function test_RowAFeeConfigAuthorityThatCouldArmAFeeLaterIsSolanaAndRomeOnly() public {
        _is(
            MintBytes.feeConfig(OTHER, 0, 0, 0, 0, 0),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.TransferFee,
            "zero fees, authority set"
        );
        _is(
            MintBytes.feeConfig(OTHER, OTHER, 0, 5_000, 0, 9_000),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.TransferFee,
            "caps set, zero bps, authority set"
        );
    }

    function test_RowAFeeConfigWithZeroFeesAndNoAuthorityIsCopiedOutAndShown() public {
        // The withdraw authority only collects what is withheld; it cannot arm a fee.
        bytes memory fee = MintBytes.feeConfig(0, OTHER, 0, 5_000, 0, 9_000);
        _is(fee, 0, IMintReader.MintClass.CopiedOut, IMintReader.Reason.None, "inert fee config");
        IMintReader.MintInfo memory info = reader.read(MINT);
        _assert(info.flags & FLAG_TRANSFER_FEE != 0, "the fee flag");
        _assert(info.feeBpsOlder == 0 && info.feeBpsNewer == 0 && info.feeAuthority == 0, "nothing armed");
        _is(
            MintBytes.feeConfig(0, 0, 0, 0, 0, 0),
            0,
            IMintReader.MintClass.CopiedOut,
            IMintReader.Reason.None,
            "all zero"
        );
        _is(
            MintBytes.feeConfig(0, 0, 0, 0, 0, 0),
            FREEZE,
            IMintReader.MintClass.CopiedOut,
            IMintReader.Reason.None,
            "inert fee config and a freeze authority"
        );
    }

    function test_RowAHookWithNoProgramAndNoAuthorityIsCopiedOutAnyOtherHookIsNot() public {
        _is(MintBytes.hook(0, 0), 0, IMintReader.MintClass.CopiedOut, IMintReader.Reason.None, "inert hook");
        _assert(reader.read(MINT).flags & FLAG_INERT_HOOK != 0, "inert hook flag");
        _is(
            MintBytes.hook(0, HOOK_PROGRAM),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.TransferHook,
            "a program"
        );
        _is(
            MintBytes.hook(OTHER, 0),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.TransferHook,
            "an authority that can arm it later"
        );
    }

    function test_RowDefaultStateWithAFreezeAuthorityIsSolanaAndRomeOnly() public {
        _is(
            MintBytes.defaultState(1),
            FREEZE,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.DefaultStateWithFreeze,
            "initialised, with a freeze authority"
        );
        _is(
            MintBytes.defaultState(2),
            FREEZE,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.DefaultStateWithFreeze,
            "frozen, with a freeze authority"
        );
        // With none, "initialised" is inert and "frozen" can never be thawed: refused.
        _is(
            MintBytes.defaultState(1),
            0,
            IMintReader.MintClass.CopiedOut,
            IMintReader.Reason.None,
            "initialised, no authority"
        );
        _is(
            MintBytes.defaultState(2),
            0,
            IMintReader.MintClass.Refused,
            IMintReader.Reason.DefaultFrozen,
            "frozen, no authority"
        );
    }

    function test_RowAPermanentDelegateIsSolanaAndRomeOnly() public {
        _is(
            MintBytes.permanentDelegate(OTHER),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.PermanentDelegate,
            "permanent delegate"
        );
    }

    function test_RowPausableWithAnAuthorityOrPausedIsSolanaAndRomeOnly() public {
        _is(
            MintBytes.pausable(OTHER, false),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.Pausable,
            "a pause authority"
        );
        _is(
            MintBytes.pausable(0, true),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.Pausable,
            "paused now"
        );
        _is(
            MintBytes.pausable(0, false),
            0,
            IMintReader.MintClass.CopiedOut,
            IMintReader.Reason.None,
            "no authority, not paused"
        );
    }

    function test_RowInterestBearingAndScaledUiAmountAreSolanaAndRomeOnly() public {
        _is(
            MintBytes.ext(MintBytes.INTEREST_BEARING, MintBytes.zeros(52)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.InterestBearing,
            "interest bearing"
        );
        _is(
            MintBytes.ext(MintBytes.SCALED_UI_AMOUNT, MintBytes.zeros(56)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.ScaledUiAmount,
            "scaled UI amount"
        );
    }

    function test_RowConfidentialTransfersFeesAndMintBurnAreSolanaAndRomeOnly() public {
        _is(
            MintBytes.ext(MintBytes.CONFIDENTIAL_TRANSFER_MINT, MintBytes.zeros(65)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.Confidential,
            "confidential transfer"
        );
        _is(
            MintBytes.ext(MintBytes.CONFIDENTIAL_TRANSFER_FEE_CONFIG, MintBytes.zeros(129)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.Confidential,
            "confidential transfer fee"
        );
        _is(
            MintBytes.ext(MintBytes.CONFIDENTIAL_MINT_BURN, MintBytes.zeros(196)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.Confidential,
            "confidential mint and burn"
        );
    }

    function test_RowNonTransferableIsRefused() public {
        _is(
            MintBytes.ext(MintBytes.NON_TRANSFERABLE, ""),
            0,
            IMintReader.MintClass.Refused,
            IMintReader.Reason.NonTransferable,
            "non-transferable"
        );
    }

    function test_RowAnUnknownExtensionTypeIsSolanaAndRomeOnly() public {
        // 29 is the first number after the last type this reader knows; 31 and 40 are further; 0xffff is the largest.
        uint16[4] memory unknown = [uint16(29), 31, 40, 0xffff];
        for (uint256 i = 0; i < unknown.length; i++) {
            _is(
                MintBytes.ext(unknown[i], MintBytes.zeros(8)),
                0,
                IMintReader.MintClass.SolanaAndRomeOnly,
                IMintReader.Reason.UnknownExtension,
                "unknown type"
            );
        }
        // Even beside a clean entry.
        _is(
            abi.encodePacked(MintBytes.pausable(0, false), MintBytes.ext(30, MintBytes.zeros(2))),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.UnknownExtension,
            "unknown beside a known one"
        );
    }

    function test_RowATruncatedReadIsSolanaAndRomeOnly() public {
        bytes memory good = MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "u");
        bytes memory whole = _t22(good, 0);
        // Cut the account at each length inside the entry: the header, then the value.
        for (uint256 cut = 1; cut < good.length; cut += 7) {
            bytes memory part = new bytes(whole.length - cut);
            for (uint256 i = 0; i < part.length; i++) {
                part[i] = whole[i];
            }
            _put(MintBytes.PROGRAM_2022, part);
            (IMintReader.MintClass c, IMintReader.Reason r) = reader.classOf(MINT);
            _assert(c == IMintReader.MintClass.SolanaAndRomeOnly && r == IMintReader.Reason.BadLayout, "truncated");
        }
        // One to three bytes after the last entry are not a header.
        _put(MintBytes.PROGRAM_2022, abi.encodePacked(_t22(MintBytes.pausable(0, false), 0), bytes3(0x010203)));
        (, IMintReader.Reason r2) = reader.classOf(MINT);
        _assert(r2 == IMintReader.Reason.BadLayout, "a partial header");
    }

    function test_RowBytesLeftUnreadAreSolanaAndRomeOnly() public {
        // An entry whose value is longer than the reader knows it to be: not walked to the end.
        bytes memory long = MintBytes.ext(MintBytes.MINT_CLOSE_AUTHORITY, abi.encodePacked(bytes32(0), bytes1(0x00)));
        _is(
            long,
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "a close authority one byte long"
        );
        // Entry type 0 (padding) is not accepted: nothing hides behind it.
        _is(
            abi.encodePacked(MintBytes.ext(0, MintBytes.zeros(10))),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "uninitialised padding"
        );
        // A metadata entry whose strings do not add up to its length.
        bytes memory meta = MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "u");
        _is(
            abi.encodePacked(meta, bytes1(0x00)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "one byte after the entries"
        );
        bytes memory padded = MintBytes.ext(
            MintBytes.TOKEN_METADATA,
            abi.encodePacked(
                OTHER,
                MINT,
                MintBytes.le(4, 4),
                "Bonk",
                MintBytes.le(4, 4),
                "BONK",
                MintBytes.le(1, 4),
                "u",
                MintBytes.le(0, 4),
                bytes1(0xff)
            )
        );
        _is(
            padded,
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "metadata with a byte left"
        );
    }

    function test_AnEntryThatAppearsTwiceOrLivesOnTokenAccountsOnlyIsABadLayout() public {
        _is(
            abi.encodePacked(MintBytes.pausable(0, false), MintBytes.pausable(0, false)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "repeated"
        );
        // Memo-required and the transfer fee amount are account extensions: inside a mint they are a bad layout.
        _is(
            MintBytes.ext(MintBytes.MEMO_TRANSFER, hex"01"),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "memo inside a mint"
        );
        _is(
            MintBytes.ext(MintBytes.TRANSFER_FEE_AMOUNT, MintBytes.zeros(8)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "fee amount inside a mint"
        );
        // A known entry of the wrong length.
        _is(
            MintBytes.ext(MintBytes.PAUSABLE_CONFIG, MintBytes.zeros(32)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "pausable of the wrong length"
        );
        _is(
            MintBytes.ext(MintBytes.TRANSFER_FEE_CONFIG, MintBytes.zeros(107)),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "fee config of the wrong length"
        );
        // A default state that is not initialised or frozen, a pause flag that is not 0 or 1.
        _is(
            MintBytes.defaultState(0),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "default state 0"
        );
        _is(
            MintBytes.ext(MintBytes.PAUSABLE_CONFIG, abi.encodePacked(bytes32(0), bytes1(0x02))),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.BadLayout,
            "pause flag 2"
        );
    }

    function test_ThePrecedenceOfTheReasons() public {
        // Non-transferable beats everything: the mint is refused.
        bytes memory both =
            abi.encodePacked(MintBytes.ext(MintBytes.NON_TRANSFERABLE, ""), MintBytes.permanentDelegate(OTHER));
        _is(both, 0, IMintReader.MintClass.Refused, IMintReader.Reason.NonTransferable, "non-transferable first");
        // A good entry followed by a bad one: the whole mint fails closed.
        _is(
            abi.encodePacked(MintBytes.hook(0, 0), MintBytes.ext(50, "")),
            0,
            IMintReader.MintClass.SolanaAndRomeOnly,
            IMintReader.Reason.UnknownExtension,
            "unknown after a clean entry"
        );
    }

    // ----- the name -----

    function test_TheNameComesFromTheMintsOwnMetadataWhenItsPointerPointsAtItself() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(OTHER, MINT), MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "https://x")
        );
        _put(MintBytes.PROGRAM_2022, _t22(exts, 0));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.Token2022, "from the mint");
        _assert(keccak256(bytes(nm.name)) == keccak256("Bonk"), "the name");
        _assert(keccak256(bytes(nm.symbol)) == keccak256("BONK"), "the symbol");
        _assert(nm.updateAuthority == OTHER, "the update authority");
    }

    function test_TheSymbolComesWithTheNameFromMetaplexWithoutItsPadding() public {
        _put(MintBytes.CLASSIC_PROGRAM, _classic(0));
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, MINT, "Wrapped Thing", "WTH"));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.Metaplex, "from Metaplex");
        _assert(keccak256(bytes(nm.name)) == keccak256("Wrapped Thing"), "the name");
        _assert(keccak256(bytes(nm.symbol)) == keccak256("WTH"), "the symbol, without the padding");
        // A symbol of the full 10 bytes.
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, MINT, "Wrapped Thing", "ABCDEFGHIJ"));
        (,,, nm) = reader.inspect(MINT);
        _assert(keccak256(bytes(nm.symbol)) == keccak256("ABCDEFGHIJ"), "ten bytes");
        // No symbol at all (length 0): an empty symbol, the name is still read.
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, MINT, "Wrapped Thing"));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.Metaplex && bytes(nm.symbol).length == 0, "an empty symbol");
    }

    function test_AMetaplexAccountWithASymbolOverItsLimitOrPastItsEndNamesNothing() public {
        _put(MintBytes.CLASSIC_PROGRAM, _classic(0));
        bytes memory name = new bytes(32);
        // The symbol's length prefix says 11 (Metaplex's limit is 10).
        CPI.setAccount(
            _pda(MINT),
            MPL_PROGRAM,
            abi.encodePacked(
                bytes1(0x04),
                OTHER,
                MINT,
                MintBytes.le(32, 4),
                name,
                MintBytes.le(11, 4),
                new bytes(11),
                MintBytes.le(0, 4)
            )
        );
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "a symbol over 10 bytes");
        // The account ends inside the symbol.
        CPI.setAccount(
            _pda(MINT),
            MPL_PROGRAM,
            abi.encodePacked(bytes1(0x04), OTHER, MINT, MintBytes.le(32, 4), name, MintBytes.le(10, 4), new bytes(4))
        );
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "a symbol past the end");
        // The account ends before the symbol's length.
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, abi.encodePacked(bytes1(0x04), OTHER, MINT, MintBytes.le(32, 4), name));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "no symbol field");
    }

    function test_TheNameComesFromMetaplexWhenThereIsNoPointer() public {
        _put(MintBytes.CLASSIC_PROGRAM, _classic(0));
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, MINT, "Wrapped Thing"));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.Metaplex, "from Metaplex");
        _assert(keccak256(bytes(nm.name)) == keccak256("Wrapped Thing"), "the name, without the padding");
        _assert(nm.updateAuthority == OTHER, "the update authority");
        // A metadata account of another mint, or of another program, names nothing.
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, OTHER, "Wrapped Thing"));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "the account is for another mint");
        CPI.setAccount(_pda(MINT), OTHER, MintBytes.metaplex(OTHER, MINT, "Wrapped Thing"));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "not Metaplex's");
    }

    function test_AMetadataPointerToAnyOtherAccountIsNotReadUntilTheWrapperFactoryResolvesIt() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(OTHER, OTHER), MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "https://x")
        );
        _put(MintBytes.PROGRAM_2022, _t22(exts, 0));
        // Even with a Metaplex account in place, the pointer decides: external, not read.
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, MINT, "Other Name"));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.ExternalPointer, "external");
        _assert(bytes(nm.name).length == 0, "no name");
    }

    function test_APointerAtTheMintsOwnMetaplexAccountIsReadFromMetaplex() public {
        // No pointer, or a pointer that names the mint's own Metaplex metadata account, is source 2; the wrapper factory and the book agree.
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(OTHER, _pda(MINT)),
            MintBytes.tokenMetadata(OTHER, MINT, "Ignored", "IGN", "https://x")
        );
        _put(MintBytes.PROGRAM_2022, _t22(exts, 0));
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, MINT, "Wrapped Thing"));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.Metaplex, "from Metaplex");
        _assert(keccak256(bytes(nm.name)) == keccak256("Wrapped Thing"), "Metaplex's name, not the entry's");
        // Metaplex's own checks hold behind such a pointer: a wrong owner and another mint's account name nothing, so the mint's own entry is left unread (ExternalPointer).
        CPI.setAccount(_pda(MINT), OTHER, MintBytes.metaplex(OTHER, MINT, "Wrapped Thing"));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.ExternalPointer, "wrong owner");
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, OTHER, "Wrapped Thing"));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.ExternalPointer, "another mint's account");
    }

    function test_APointerAtAnotherMintsMetaplexAccountOrAnyOtherAccountIsStillExternal() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(OTHER, _pda(OTHER)),
            MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "https://x")
        );
        _put(MintBytes.PROGRAM_2022, _t22(exts, 0));
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, MINT, "Other Name"));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.ExternalPointer, "another mint's metadata account is external");
    }

    function test_APointerToItselfWithNoEntryOrAnEntryForAnotherMintNamesNothing() public {
        _put(MintBytes.PROGRAM_2022, _t22(MintBytes.metadataPointer(OTHER, MINT), 0));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "no entry");
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(OTHER, MINT), MintBytes.tokenMetadata(OTHER, OTHER, "Bonk", "BONK", "https://x")
        );
        _put(MintBytes.PROGRAM_2022, _t22(exts, 0));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "an entry for another mint");
    }

    function test_AnEntryOfTheMintBehindANonePointerOrAnEmptyMetaplexPointerIsExternalNotNone() public {
        bytes memory entry = MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "https://x");
        // No pointer extension at all, and a pointer set to None: Metaplex has no account, the entry is not read.
        _put(MintBytes.PROGRAM_2022, _t22(entry, 0));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.ExternalPointer, "no pointer extension");
        _assert(bytes(nm.name).length == 0, "no name");
        _put(MintBytes.PROGRAM_2022, _t22(abi.encodePacked(MintBytes.metadataPointer(OTHER, 0), entry), 0));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.ExternalPointer, "a pointer set to None");
        // A pointer at the mint's Metaplex address where no account exists.
        _put(MintBytes.PROGRAM_2022, _t22(abi.encodePacked(MintBytes.metadataPointer(OTHER, _pda(MINT)), entry), 0));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.ExternalPointer, "a Metaplex pointer with no account");
        // Metaplex's own name still wins when its account is there.
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, MINT, "Wrapped Thing"));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.Metaplex, "from Metaplex");
    }

    function test_AFailedMetaplexReadNeverLowersAnEntryOfTheMintToExternalPointer() public {
        bytes memory entry = MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "https://x");
        CPI.setAccount(_pda(MINT), MPL_PROGRAM, MintBytes.metaplex(OTHER, MINT, "Wrapped Thing"));
        CPI.setFailRead(_pda(MINT), true);
        // No pointer, a pointer set to None, and a pointer at the Metaplex address: only the PDA read fails.
        _put(MintBytes.PROGRAM_2022, _t22(entry, 0));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "no pointer, failed read");
        _put(MintBytes.PROGRAM_2022, _t22(abi.encodePacked(MintBytes.metadataPointer(OTHER, 0), entry), 0));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "pointer None, failed read");
        _put(MintBytes.PROGRAM_2022, _t22(abi.encodePacked(MintBytes.metadataPointer(OTHER, _pda(MINT)), entry), 0));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "Metaplex pointer, failed read");
        // The same mint reads Metaplex once the read succeeds.
        CPI.setFailRead(_pda(MINT), false);
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.Metaplex, "read ok");
    }

    function test_AGenuinelyMissingNameStillReadsNone() public {
        // A mint with no entry of its own, and no Metaplex account.
        _put(MintBytes.PROGRAM_2022, _t22("", 0));
        (,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "no entry, no pointer");
        _put(MintBytes.PROGRAM_2022, _t22(MintBytes.metadataPointer(OTHER, _pda(MINT)), 0));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "a Metaplex pointer, no entry, no account");
        // An entry made for another mint is not the mint's own.
        bytes memory other = MintBytes.tokenMetadata(OTHER, OTHER, "Bonk", "BONK", "https://x");
        _put(MintBytes.PROGRAM_2022, _t22(other, 0));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "an entry for another mint");
        // A classic mint with no Metaplex account.
        _put(MintBytes.CLASSIC_PROGRAM, _classic(0));
        (,,, nm) = reader.inspect(MINT);
        _assert(nm.source == IMintReader.NameSource.None, "classic, no account");
    }

    function test_AMintThatIsNotWalkedCleanHasNoName() public {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(OTHER, MINT),
            MintBytes.tokenMetadata(OTHER, MINT, "Bonk", "BONK", "u"),
            MintBytes.ext(40, "")
        );
        _put(MintBytes.PROGRAM_2022, _t22(exts, 0));
        (IMintReader.MintInfo memory info,,, IMintReader.MintName memory nm) = reader.inspect(MINT);
        _assert(info.status == IMintReader.Reason.UnknownExtension, "unknown extension");
        _assert(nm.source == IMintReader.NameSource.None, "no name");
    }

    // ----- gasVerdict -----

    function _gas(bytes memory data, bytes32 owner)
        internal
        returns (bool ok, IMintReader.GasRefusal refusal, uint8 stopOnly)
    {
        _put(owner, data);
        return reader.gasVerdict(MINT);
    }

    function _gasT22(bytes memory exts, bytes32 freeze)
        internal
        returns (bool ok, IMintReader.GasRefusal refusal, uint8 stopOnly)
    {
        return _gas(_t22(exts, freeze), MintBytes.PROGRAM_2022);
    }

    function test_GasAPlainMintPassesAndAFreezeAuthorityOnlyShowsAsAStopPower() public {
        (bool ok, IMintReader.GasRefusal why, uint8 stop) = _gas(_classic(0), MintBytes.CLASSIC_PROGRAM);
        _assert(ok && why == IMintReader.GasRefusal.None && stop == 0, "plain");
        (ok, why, stop) = _gas(_classic(FREEZE), MintBytes.CLASSIC_PROGRAM);
        _assert(ok && stop == STOP_FREEZE, "freeze is a stop-only power");
        (ok, why, stop) = _gasT22("", 0);
        _assert(ok && stop == 0, "an empty Token-2022 mint");
    }

    function test_GasDevnetUsdcLikeAndAnEsq1LikeMintPass() public {
        // Circle's devnet USDC is a classic mint with a freeze authority; ESQ1 is a classic mint with six decimals.
        (bool ok,, uint8 stop) = _gas(MintBytes.base(AUTH, 9_999_999, 6, FREEZE), MintBytes.CLASSIC_PROGRAM);
        _assert(ok && stop == STOP_FREEZE, "USDC-like");
        (ok,, stop) = _gas(MintBytes.base(AUTH, 5, 6, 0), MintBytes.CLASSIC_PROGRAM);
        _assert(ok && stop == 0, "ESQ1-like");
    }

    function test_GasRefusesWhatItCannotRead() public {
        // Unreadable: no account, wrong owner, not initialised, the precompile reverting.
        _put(OTHER, _classic(0));
        (bool ok, IMintReader.GasRefusal why,) = reader.gasVerdict(MINT);
        _assert(!ok && why == IMintReader.GasRefusal.Unreadable, "wrong owner");
        (ok, why,) = reader.gasVerdict(keccak256("no such account"));
        _assert(!ok && why == IMintReader.GasRefusal.Unreadable, "no account");
        _put(MintBytes.CLASSIC_PROGRAM, _classic(0));
        CPI.setFailReads(true);
        (ok, why,) = reader.gasVerdict(MINT);
        _assert(!ok && why == IMintReader.GasRefusal.Unreadable, "the read reverts");
        CPI.setFailReads(false);
        // An unknown type, a truncated read, bytes left over: a bad layout.
        (ok, why,) = _gasT22(MintBytes.ext(40, ""), 0);
        _assert(!ok && why == IMintReader.GasRefusal.BadLayout, "unknown type");
        bytes memory whole = _t22(MintBytes.pausable(0, false), 0);
        bytes memory part = new bytes(whole.length - 5);
        for (uint256 i = 0; i < part.length; i++) {
            part[i] = whole[i];
        }
        (ok, why,) = _gas(part, MintBytes.PROGRAM_2022);
        _assert(!ok && why == IMintReader.GasRefusal.BadLayout, "truncated");
        (ok, why,) = _gas(abi.encodePacked(whole, bytes1(0x00)), MintBytes.PROGRAM_2022);
        _assert(!ok && why == IMintReader.GasRefusal.BadLayout, "a byte left over");
        // Confidential transfers cannot be read.
        (ok, why,) = _gasT22(MintBytes.ext(MintBytes.CONFIDENTIAL_TRANSFER_MINT, MintBytes.zeros(65)), 0);
        _assert(!ok && why == IMintReader.GasRefusal.Confidential, "confidential");
    }

    function test_GasRefusesWhatCanEmptyThePool() public {
        (bool ok, IMintReader.GasRefusal why,) = _gasT22(MintBytes.permanentDelegate(OTHER), 0);
        _assert(!ok && why == IMintReader.GasRefusal.PermanentDelegate, "permanent delegate");
        (ok, why,) = _gasT22(MintBytes.closeAuthority(OTHER), 0);
        _assert(!ok && why == IMintReader.GasRefusal.CloseAuthority, "live close authority");
        // A close authority of none is fine.
        (ok,,) = _gasT22(MintBytes.closeAuthority(bytes32(0)), 0);
        _assert(ok, "close authority none");
    }

    function test_GasRefusesWhatCannotRun() public {
        (bool ok, IMintReader.GasRefusal why,) = _gasT22(MintBytes.ext(MintBytes.NON_TRANSFERABLE, ""), 0);
        _assert(!ok && why == IMintReader.GasRefusal.NonTransferable, "non-transferable");
        (ok, why,) = _gasT22(MintBytes.pausable(OTHER, true), 0);
        _assert(!ok && why == IMintReader.GasRefusal.Paused, "paused now");
        (ok, why,) = _gasT22(MintBytes.defaultState(2), FREEZE);
        _assert(!ok && why == IMintReader.GasRefusal.DefaultFrozen, "default frozen (a freeze authority can thaw)");
        (ok, why,) = _gasT22(MintBytes.defaultState(2), 0);
        _assert(!ok && why == IMintReader.GasRefusal.DefaultFrozen, "default frozen, no authority");
        // An armed fee: either side of the schedule above zero.
        (ok, why,) = _gasT22(MintBytes.feeConfig(OTHER, OTHER, 1, 10, 0, 0), 0);
        _assert(!ok && why == IMintReader.GasRefusal.ArmedFee, "fee in the older schedule");
        (ok, why,) = _gasT22(MintBytes.feeConfig(OTHER, OTHER, 0, 0, 25, 10), 0);
        _assert(!ok && why == IMintReader.GasRefusal.ArmedFee, "fee in the newer schedule");
        // An armed hook: a program.
        (ok, why,) = _gasT22(MintBytes.hook(0, HOOK_PROGRAM), 0);
        _assert(!ok && why == IMintReader.GasRefusal.ArmedHook, "a hook with a program");
    }

    function test_GasShowsEveryPowerThatCanOnlyStopThePool() public {
        // A pause authority (not paused), a fee authority at 0%, a hook authority with no program, and a freeze authority.
        bytes memory exts = abi.encodePacked(
            MintBytes.pausable(OTHER, false), MintBytes.feeConfig(OTHER, OTHER, 0, 0, 0, 0), MintBytes.hook(OTHER, 0)
        );
        (bool ok, IMintReader.GasRefusal why, uint8 stop) = _gasT22(exts, FREEZE);
        _assert(ok && why == IMintReader.GasRefusal.None, "passes");
        _assert(stop == (STOP_FREEZE | STOP_PAUSE | STOP_FEE_AUTHORITY | STOP_HOOK_AUTHORITY), "all four shown");
        (ok,, stop) = _gasT22(MintBytes.pausable(OTHER, false), 0);
        _assert(ok && stop == STOP_PAUSE, "pause only");
        (ok,, stop) = _gasT22(MintBytes.hook(OTHER, 0), 0);
        _assert(ok && stop == STOP_HOOK_AUTHORITY, "hook authority only");
    }

    function test_GasRefusesPyusdLikeMintsBecauseOfThePermanentDelegateAndTheCloseAuthority() public {
        // PYUSD on mainnet: a fee config and an unarmed hook, and a permanent delegate, a close authority and confidential
        // transfer, all held by one key.
        bytes memory exts = abi.encodePacked(
            MintBytes.feeConfig(OTHER, OTHER, 0, 0, 0, 0),
            MintBytes.hook(OTHER, 0),
            MintBytes.permanentDelegate(OTHER),
            MintBytes.closeAuthority(OTHER),
            MintBytes.ext(MintBytes.CONFIDENTIAL_TRANSFER_MINT, MintBytes.zeros(65))
        );
        (bool ok, IMintReader.GasRefusal why,) = _gasT22(exts, OTHER);
        _assert(!ok, "refused");
        _assert(why == IMintReader.GasRefusal.Confidential, "the first refusal in the order: it cannot be read");
        // With confidential transfers left out, the delegate and the close authority still refuse it.
        exts = abi.encodePacked(MintBytes.permanentDelegate(OTHER), MintBytes.closeAuthority(OTHER));
        (ok, why,) = _gasT22(exts, OTHER);
        _assert(!ok && why == IMintReader.GasRefusal.PermanentDelegate, "permanent delegate");
    }

    // ----- the parts of the reader that are pure -----

    function test_ParseAndClassifyAreThePureHalvesOfTheReads() public {
        bytes memory data = _t22(MintBytes.permanentDelegate(OTHER), FREEZE);
        IMintReader.MintInfo memory info = reader.parse(MintBytes.PROGRAM_2022, data);
        (IMintReader.MintClass c, IMintReader.Reason r) = reader.classify(info);
        _assert(c == IMintReader.MintClass.SolanaAndRomeOnly && r == IMintReader.Reason.PermanentDelegate, "classify");
        _put(MintBytes.PROGRAM_2022, data);
        (IMintReader.MintClass c2, IMintReader.Reason r2) = reader.classOf(MINT);
        _assert(c == c2 && r == r2, "the read and the pure parse agree");
        (bool ok, IMintReader.GasRefusal why,) = reader.gasCheck(info);
        _assert(!ok && why == IMintReader.GasRefusal.PermanentDelegate, "gasCheck");
    }

    bytes32 internal constant MPL_PROGRAM = 0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946;

    function _pda(bytes32 mint) internal view returns (bytes32) {
        return MplMetadataRef.metadataPda(mint);
    }

    // ----- a mint of exactly 355 bytes (Token-2022 pads it by two) -----

    /// @dev A Token-2022 mint whose entries end at byte 355: one metadata entry sized to fit (86 bytes of overhead for a
    /// one-byte name and symbol, the rest a uri).
    function _entriesTo355() internal pure returns (bytes memory) {
        return MintBytes.tokenMetadata(OTHER, MINT, "A", "B", string(new bytes(103)));
    }

    function test_AToken2022MintPaddedByTwoBecauseItsLengthWouldBeExactly355IsReadClean() public {
        bytes memory d = abi.encodePacked(_t22(_entriesTo355(), 0), bytes2(0));
        _assert(d.length == 357, "the account is 357 bytes");
        _put(MintBytes.PROGRAM_2022, d);
        (IMintReader.MintClass c, IMintReader.Reason r) = reader.classOf(MINT);
        _assert(c == IMintReader.MintClass.CopiedOut && r == IMintReader.Reason.None, "read clean");
        (bool ok,,) = reader.gasVerdict(MINT);
        _assert(ok, "and usable as a gas mint");
        _assert(reader.read(MINT).status == IMintReader.Reason.None, "status");
    }

    function test_TheTwoBytesOf355AreAcceptedOnlyAsTwoZerosAfterEntriesEndingAt355() public {
        bytes memory entries = _entriesTo355();
        // Not zero.
        _put(MintBytes.PROGRAM_2022, abi.encodePacked(_t22(entries, 0), bytes2(0x0100)));
        _assert(reader.read(MINT).status == IMintReader.Reason.BadLayout, "a non-zero byte");
        // One byte too many or too few after the entries.
        _put(MintBytes.PROGRAM_2022, abi.encodePacked(_t22(entries, 0), bytes1(0)));
        _assert(reader.read(MINT).status == IMintReader.Reason.BadLayout, "one byte");
        _put(MintBytes.PROGRAM_2022, abi.encodePacked(_t22(entries, 0), bytes3(0)));
        _assert(reader.read(MINT).status == IMintReader.Reason.BadLayout, "three bytes");
        // Two zero bytes after entries that end elsewhere (here at 357 - 2 - 1).
        bytes memory shorter = MintBytes.tokenMetadata(OTHER, MINT, "A", "B", string(new bytes(102)));
        _put(MintBytes.PROGRAM_2022, abi.encodePacked(_t22(shorter, 0), bytes3(0)));
        _assert(reader.read(MINT).status == IMintReader.Reason.BadLayout, "entries not ending at 355");
    }
}
