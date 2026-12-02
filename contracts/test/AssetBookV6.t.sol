// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {IMintReader} from "../src/interfaces/IMintReader.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {MintBytes} from "./MintBytes.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockWrapper} from "./mocks/RomeMocks.sol";

/// @dev A reader that is the real one, except that it reads past an unknown extension (here, to the metadata of the test mint): the fix a later reader brings.
contract ReaderV2 {
    IMintReader internal immutable inner;

    constructor(address inner_) {
        inner = IMintReader(inner_);
    }

    function inspect(bytes32 mint)
        external
        view
        returns (
            IMintReader.MintInfo memory info,
            IMintReader.MintClass cls,
            IMintReader.Reason reason,
            IMintReader.MintName memory name
        )
    {
        (info, cls, reason, name) = inner.inspect(mint);
        if (reason == IMintReader.Reason.UnknownExtension) {
            cls = IMintReader.MintClass.CopiedOut;
            reason = IMintReader.Reason.None;
            // The new reader also walks past the extension to the mint's own metadata.
            name = IMintReader.MintName(IMintReader.NameSource.Token2022, "Bonk", "BONK", bytes32(0));
        }
    }
}

/// @dev The real reader's answer with the class (and the reason) forced: a later reader that is stricter than the first.
contract LoweringReader {
    IMintReader internal immutable inner;
    IMintReader.MintClass internal immutable forcedClass;
    IMintReader.Reason internal immutable forcedReason;

    constructor(address inner_, IMintReader.MintClass cls_, IMintReader.Reason reason_) {
        inner = IMintReader(inner_);
        forcedClass = cls_;
        forcedReason = reason_;
    }

    function inspect(bytes32 mint)
        external
        view
        returns (
            IMintReader.MintInfo memory info,
            IMintReader.MintClass cls,
            IMintReader.Reason reason,
            IMintReader.MintName memory name
        )
    {
        (info,,, name) = inner.inspect(mint);
        cls = forcedClass;
        reason = forcedReason;
    }
}

// The asset book of Rubicon day one: `record` keeps a hooked wrapper's mint off the carried-out class, the blank-text rule reaches `record`,
// and the mint reader is a setting of the timelock. The suite's owner is this contract; the timelock's rules are in AssetBook.t.sol.
contract AssetBookV6Test is AssetModelBase {
    bytes32 internal constant MINT = keccak256("a solana mint");
    bytes32 internal constant AUTH = keccak256("mint authority");
    string internal constant SYM = "BONK";

    function _owner() internal view override returns (address) {
        return address(this);
    }

    function _mint(bytes32 mint, bytes memory data, bytes32 owner, string memory name, string memory symbol) internal {
        CPI.setAccount(mint, owner, data);
        CPI.setAccount(
            MplMetadataRef.metadataPda(mint),
            0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946,
            MintBytes.metaplex(AUTH, mint, name, symbol)
        );
    }

    function _classic(bytes32 mint, string memory name) internal {
        _mint(mint, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, name, SYM);
    }

    function _wrap(bytes32 mint, string memory name, uint8 kind) internal returns (address wrapper) {
        wrapper = address(new MockWrapper(mint, name, SYM, 6));
        rome.forceToken(mint, wrapper, kind);
    }

    // ===== a hooked wrapper's mint is not carried out =====

    function test_AMintWithACachedWrapperIsRecordedCopiedOut() public {
        _classic(MINT, "Bonk");
        address wrapper = _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(r.wrapper == wrapper && r.cls == IMintReader.MintClass.CopiedOut && book.copiedOut(MINT), "copied out");
    }

    function test_AMintThatWouldBeCopiedOutWithAHookedWrapperIsRecordedSolanaAndRomeOnly() public {
        // The mint's hook was cleared, so the reader says CopiedOut; its wrapper was made hooked (kind 2) and still is.
        _classic(MINT, "Bonk");
        address wrapper = _wrap(MINT, "Bonk (Rome)", 2);
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(r.wrapper == wrapper, "the wrapper is recorded");
        _assert(r.cls == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "kept on Solana and Rome");
    }

    function test_AnyOtherKindThanCachedIsTreatedTheSame() public {
        _classic(MINT, "Bonk");
        _wrap(MINT, "Bonk (Rome)", 0);
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly, "kind 0");
        bytes32 other = keccak256("another");
        _classic(other, "Bonk");
        _wrap(other, "Bonk (Rome)", 7);
        book.record(other);
        _assert(book.recorded(other).cls == IMintReader.MintClass.SolanaAndRomeOnly, "kind 7");
    }

    function test_AHookedWrapperNeedsNoNameCheckBecauseItIsNotCarriedOut() public {
        _classic(MINT, "Bonk");
        _wrap(MINT, "Something else", 2);
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly, "recorded without the name rule");
    }

    function test_AClassThatWasAlreadySolanaAndRomeOnlyIsUnchangedByTheKind() public {
        bytes memory exts = abi.encodePacked(MintBytes.permanentDelegate(AUTH));
        _mint(MINT, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, "Bonk", SYM);
        _wrap(MINT, "Bonk (Rome)", 2);
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly, "still kept on Solana and Rome");
    }

    function test_AGrandfatheredMintIsReadFromTheLegacyFactoryAndNeverDemotedByE1sKind() public {
        IAssetBook.Grandfathered[] memory list = new IAssetBook.Grandfathered[](1);
        address wrapper = address(new MockWrapper(MINT, "Bonk", SYM, 6));
        list[0] = IAssetBook.Grandfathered(HOME, MINT, wrapper);
        legacy.forceToken(MINT, wrapper, 1);
        _e1Carries(list);
        book = new AssetBook(_config(address(bridge), address(this), address(0)), new address[](0), list);
        _classic(MINT, "Bonk");
        // The wrapper factory knows nothing of the mint (kind 0), as for any grandfathered one.
        _assert(rome.wrapper_kind_by_mint(MINT) == 0, "E1 has no entry");
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(r.grandfathered && r.cls == IMintReader.MintClass.CopiedOut, "recorded as before");
    }

    function test_TheClassIsReadAgainOnALaterRecordAndTheWrapperNeverChanges() public {
        _classic(MINT, "Bonk");
        address wrapper = _wrap(MINT, "Bonk (Rome)", 2);
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly, "first");
        rome.forceToken(MINT, wrapper, 1);
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.CopiedOut, "a cached wrapper is carried out");
        _assert(book.romeToken(MINT) == wrapper, "the same wrapper");
        address other = address(new MockWrapper(MINT, "Bonk (Rome)", SYM, 6));
        rome.forceToken(MINT, other, 1);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.WrapperChanged.selector, wrapper, other));
        book.record(MINT);
    }

    function test_AGrandfatheredMintWithAHookedLegacyWrapperIsKeptOnSolanaAndRomeOnly() public {
        IAssetBook.Grandfathered[] memory list = new IAssetBook.Grandfathered[](1);
        address wrapper = address(new MockWrapper(MINT, "Bonk", SYM, 6));
        list[0] = IAssetBook.Grandfathered(HOME, MINT, wrapper);
        legacy.forceToken(MINT, wrapper, 2);
        _e1Carries(list);
        book = new AssetBook(_config(address(bridge), address(this), address(0)), new address[](0), list);
        _classic(MINT, "Bonk");
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(r.grandfathered && r.wrapper == wrapper, "the list's wrapper");
        _assert(r.cls == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "hooked, not carried out");
    }

    function test_AGrandfatheredMintWithNoKindInTheLegacyFactoryIsRecordedWithTheListsWrapperKeptOnSolanaAndRomeOnly()
        public
    {
        IAssetBook.Grandfathered[] memory list = new IAssetBook.Grandfathered[](1);
        address wrapper = address(new MockWrapper(MINT, "Bonk", SYM, 6));
        list[0] = IAssetBook.Grandfathered(HOME, MINT, wrapper);
        legacy.forceToken(MINT, wrapper, 0);
        _e1Carries(list);
        book = new AssetBook(_config(address(bridge), address(this), address(0)), new address[](0), list);
        _classic(MINT, "Bonk");
        book.record(MINT);
        _assert(book.romeToken(MINT) == wrapper, "no re-read of token_by_mint");
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly, "kind 0 is not cached");
    }

    // ===== a Rome token made by an adapter is never listed =====

    function test_AMintMarkedEvmBornAfterItWasRecordedCopiedOutIsNoLongerListed() public {
        _classic(MINT, "Bonk");
        _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "listed");
        // evmBornKey is the book's storage slot 12.
        vm.store(address(book), keccak256(abi.encode(MINT, uint256(12))), keccak256("origin key"));
        _assert(book.evmBornKey(MINT) != bytes32(0), "marked");
        _assert(!book.copiedOut(MINT), "not listed");
    }

    // ===== a blank-looking mint is never recorded =====

    function _hookedMint(bytes32 mint, string memory name, string memory symbol) internal {
        bytes memory exts = MintBytes.hook(0, keccak256("hook program"));
        _mint(mint, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, name, symbol);
    }

    function _feeMint(bytes32 mint, string memory name, string memory symbol) internal {
        bytes memory exts = MintBytes.feeConfig(keccak256("fee authority"), 0, 0, 0, 0, 0);
        _mint(mint, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts), MintBytes.PROGRAM_2022, name, symbol);
    }

    function test_TheNamingRuleRunsWhateverTheClassNotOnlyForACopiedOutMint() public {
        string memory ignorableName = string(abi.encodePacked("Bo", hex"cd8f", "nk"));
        string memory ignorableSymbol = string(abi.encodePacked("BO", hex"cd8f", "NK"));
        // A hooked mint (class SolanaAndRomeOnly by its hook program).
        _hookedMint(MINT, ignorableName, SYM);
        _wrap(MINT, "Bonk (Rome)", 1);
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(MINT);
        _hookedMint(MINT, "Bonk", ignorableSymbol);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        book.record(MINT);
        // A transfer-fee mint (class SolanaAndRomeOnly, reason TransferFee).
        bytes32 feeMint = keccak256("a fee mint");
        _feeMint(feeMint, ignorableName, SYM);
        _wrap(feeMint, "Bonk (Rome)", 1);
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(feeMint);
        _feeMint(feeMint, "Bonk", ignorableSymbol);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        book.record(feeMint);
        // A mint with a hooked wrapper (kind 2).
        bytes32 kindMint = keccak256("a hooked wrapper mint");
        _mint(kindMint, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, ignorableName, SYM);
        _wrap(kindMint, "Bonk (Rome)", 2);
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(kindMint);
        _assert(
            book.romeToken(MINT) == address(0) && book.romeToken(feeMint) == address(0)
                && book.romeToken(kindMint) == address(0),
            "none recorded"
        );
    }

    function test_AHookedAndATransferFeeMintWithCleanNamesAreStillRecordedKeptOnSolanaAndRomeOnly() public {
        _hookedMint(MINT, "Bonk", SYM);
        _wrap(MINT, "Anything", 1);
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly, "hook");
        bytes32 feeMint = keccak256("a fee mint");
        _feeMint(feeMint, "Bonk", SYM);
        _wrap(feeMint, "Anything", 1);
        book.record(feeMint);
        _assert(book.recorded(feeMint).cls == IMintReader.MintClass.SolanaAndRomeOnly, "fee");
        _assert(!book.copiedOut(MINT) && !book.copiedOut(feeMint), "neither listed");
    }

    function test_RecordRefusesAMintWhoseSymbolIsAHiddenBlankOrWhoseNameEndsInASpace() public {
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk", string(hex"e385a4"));
        rome.forceToken(MINT, address(new MockWrapper(MINT, "Bonk (Rome)", string(hex"e385a4"), 6)), 1);
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        book.record(MINT);
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk ", SYM);
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(MINT);
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk", "BONK ");
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        book.record(MINT);
        _assert(book.romeToken(MINT) == address(0) && !book.copiedOut(MINT), "not recorded, not listed");
    }

    // ===== the naming rule: a first record, or the copied-out class; a lowered class always lands =====

    function _ignorable() internal pure returns (string memory) {
        return string(abi.encodePacked("Bo", hex"cd8f", "nk"));
    }

    function test_ARenameToARefusedStringAfterTheRecordLowersTheClassAndTheWrapperStays() public {
        _classic(MINT, "Bonk");
        address wrapper = _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "recorded copied out");
        // The issuer renames the mint to a string the naming rule refuses: a refresh lowers it and does not revert.
        _classic(MINT, _ignorable());
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(
            r.wrapper == wrapper && r.cls == IMintReader.MintClass.SolanaAndRomeOnly, "lowered to Solana and Rome only"
        );
        _assert(!book.copiedOut(MINT), "no longer listed");
        // A reader that refuses the mint lowers it to refused instead of reverting.
        book.setMintReader(
            address(new LoweringReader(address(reader), IMintReader.MintClass.Refused, IMintReader.Reason.TransferHook))
        );
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.Refused && book.romeToken(MINT) == wrapper, "refused");
    }

    function test_ADowngradeAfterAStricterReaderLandsWithNoNamingRule() public {
        _classic(MINT, "Bonk");
        address wrapper = _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        book.setMintReader(
            address(
                new LoweringReader(address(reader), IMintReader.MintClass.SolanaAndRomeOnly, IMintReader.Reason.None)
            )
        );
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(
            r.wrapper == wrapper && r.cls == IMintReader.MintClass.SolanaAndRomeOnly, "lowered to Solana and Rome only"
        );
        _assert(!book.copiedOut(MINT), "no longer listed");
    }

    function test_ARenameAfterTheRecordLowersCopiedOutAndARenameBackRaisesIt() public {
        _classic(MINT, "Bonk");
        address wrapper = _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "recorded copied out");
        // A readable name the wrapper does not carry.
        _classic(MINT, "Bonk Renamed");
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "lowered");
        _assert(book.romeToken(MINT) == wrapper, "the wrapper never changes");
        // A symbol the wrapper does not carry lowers it too.
        _classic(MINT, "Bonk");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "raised again by a rename back");
        _mint(MINT, MintBytes.base(AUTH, 1, 6, 0), MintBytes.CLASSIC_PROGRAM, "Bonk", "OTHER");
        book.record(MINT);
        _assert(!book.copiedOut(MINT), "a symbol drift lowers");
    }

    function test_ARefreshWithAMatchingNameChangesNothing() public {
        _classic(MINT, "Bonk");
        address wrapper = _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(r.wrapper == wrapper && r.cls == IMintReader.MintClass.CopiedOut && book.copiedOut(MINT), "unchanged");
    }

    function test_AFailedNameReadAfterTheRecordRevertsAndNeverLowers() public {
        _classic(MINT, "Bonk");
        _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        // A caller omits the Metaplex account: the reader finds no name.
        CPI.setAccount(MplMetadataRef.metadataPda(MINT), bytes32(0), "");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.NameUnavailable.selector, IMintReader.NameSource.None));
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.CopiedOut && book.copiedOut(MINT), "still listed");
    }

    function test_AMetadataPointerMovedElsewhereAfterTheRecordLowers() public {
        bytes memory own = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, MINT), MintBytes.tokenMetadata(AUTH, MINT, "Bonk", "BONK", "u")
        );
        CPI.setAccount(MINT, MintBytes.PROGRAM_2022, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), own));
        _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "recorded copied out");
        bytes memory moved = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, keccak256("another account")),
            MintBytes.tokenMetadata(AUTH, MINT, "Bonk", "BONK", "u")
        );
        CPI.setAccount(MINT, MintBytes.PROGRAM_2022, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), moved));
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "lowered");
    }

    function _ownEntryMint(bytes32 pointerTo, string memory name) internal {
        bytes memory exts = abi.encodePacked(
            MintBytes.metadataPointer(AUTH, pointerTo), MintBytes.tokenMetadata(AUTH, MINT, name, "BONK", "u")
        );
        CPI.setAccount(MINT, MintBytes.PROGRAM_2022, MintBytes.t22(MintBytes.base(AUTH, 1, 6, 0), exts));
    }

    function test_APointerSetToNoneOrToAnEmptyMetaplexAddressThenARenameLowersTheRecord() public {
        _ownEntryMint(MINT, "Bonk");
        _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "recorded copied out");
        // The pointer authority sets the pointer to None, the update authority renames the entry.
        _ownEntryMint(bytes32(0), "Bonk Renamed");
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly && !book.copiedOut(MINT), "none");
        // Back to the mint with the old name: raised again.
        _ownEntryMint(MINT, "Bonk");
        book.record(MINT);
        _assert(book.copiedOut(MINT), "raised");
        // The pointer moves to the mint's Metaplex address, where no account exists.
        _ownEntryMint(MplMetadataRef.metadataPda(MINT), "Bonk Renamed");
        book.record(MINT);
        _assert(!book.copiedOut(MINT), "a Metaplex pointer with no account");
    }

    function test_AFailedMetaplexReadAfterTheRecordRevertsAndNeverLowersAMintWithItsOwnEntry() public {
        _ownEntryMint(bytes32(0), "Bonk");
        CPI.setAccount(
            MplMetadataRef.metadataPda(MINT), MplMetadata.PROGRAM, MintBytes.metaplex(AUTH, MINT, "Bonk", SYM)
        );
        _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        _assert(book.copiedOut(MINT), "recorded copied out");
        // A caller leaves the Metaplex account out: the read of that account fails, the mint's does not.
        CPI.setFailRead(MplMetadataRef.metadataPda(MINT), true);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.NameUnavailable.selector, IMintReader.NameSource.None));
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.CopiedOut && book.copiedOut(MINT), "still listed");
        // The same with the pointer at the Metaplex address.
        _ownEntryMint(MplMetadataRef.metadataPda(MINT), "Bonk");
        vm.expectRevert(abi.encodeWithSelector(AssetBook.NameUnavailable.selector, IMintReader.NameSource.None));
        book.record(MINT);
        _assert(book.copiedOut(MINT), "still listed, pointer at the PDA");
    }

    function test_AReaderStatusFromTheMintsBytesLowersARecordedMintButAFailedReadNeverDoes() public {
        _classic(MINT, "Bonk");
        _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        // A failed read is no evidence: it reverts and the record stays as it was.
        book.setMintReader(
            address(
                new LoweringReader(
                    address(reader), IMintReader.MintClass.SolanaAndRomeOnly, IMintReader.Reason.Unreadable
                )
            )
        );
        vm.expectRevert(abi.encodeWithSelector(AssetBook.MintRefusedByClass.selector, IMintReader.Reason.Unreadable));
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.CopiedOut && book.copiedOut(MINT), "kept");
        IMintReader.Reason[3] memory closed =
            [IMintReader.Reason.Unreadable, IMintReader.Reason.WrongOwner, IMintReader.Reason.NotInitialized];
        for (uint256 i = 0; i < closed.length; i++) {
            // A mint with no record is refused whatever the reason.
            bytes32 other = keccak256(abi.encode("another", i));
            _classic(other, "Bonk");
            _wrap(other, "Bonk (Rome)", 1);
            book.setMintReader(
                address(new LoweringReader(address(reader), IMintReader.MintClass.SolanaAndRomeOnly, closed[i]))
            );
            vm.expectRevert(abi.encodeWithSelector(AssetBook.MintRefusedByClass.selector, closed[i]));
            book.record(other);
            if (closed[i] == IMintReader.Reason.Unreadable) continue;
            // The mint's own bytes lower a recorded mint, whatever the reader's class says.
            book.record(MINT);
            _assert(book.recorded(MINT).cls == IMintReader.MintClass.Refused && !book.copiedOut(MINT), "lowered");
            book.setMintReader(address(reader));
            book.record(MINT);
            _assert(book.copiedOut(MINT), "listed again");
        }
    }

    function test_AFirstRecordWithABadNameStillRevertsWhateverTheReaderSays() public {
        _hookedMint(MINT, _ignorable(), SYM);
        _wrap(MINT, "Bonk (Rome)", 1);
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(MINT);
        book.setMintReader(
            address(
                new LoweringReader(address(reader), IMintReader.MintClass.SolanaAndRomeOnly, IMintReader.Reason.None)
            )
        );
        vm.expectRevert(MplMetadata.BadName.selector);
        book.record(MINT);
        _assert(book.romeToken(MINT) == address(0), "not recorded");
    }

    function test_ARecordThatReturnsToCopiedOutStaysLoweredWhileTheNameIsRefusedAndRaisesWhenItIsGood() public {
        _classic(MINT, "Bonk");
        address wrapper = _wrap(MINT, "Bonk (Rome)", 2);
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly, "first");
        _classic(MINT, _ignorable());
        rome.forceToken(MINT, wrapper, 1);
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.SolanaAndRomeOnly, "unchanged");
        _classic(MINT, "Bonk");
        book.record(MINT);
        _assert(book.recorded(MINT).cls == IMintReader.MintClass.CopiedOut, "raised");
    }

    // ===== a mint an adapter makes drops its stale record =====

    function test_AMintMarkedEvmBornByTheFactoryLosesItsStaleRecord() public {
        address adapter = factory.prepare("Ether", "ETH", 18, 9, SALT);
        bytes32 mint = SplAdapter(adapter).mintId();
        _classic(mint, "Bonk");
        _wrap(mint, "Bonk (Rome)", 1);
        book.record(mint);
        _assert(book.copiedOut(mint) && book.romeToken(mint) != address(0), "recorded before it is marked");
        rome.forceToken(mint, address(0), 0);
        factory.finishEth(adapter);
        _assert(book.evmBornKey(mint) != bytes32(0), "marked");
        IAssetBook.Recorded memory r = book.recorded(mint);
        _assert(r.wrapper == address(0) && r.recordedAt == 0 && !r.grandfathered, "the stale entry is gone");
        _assert(book.romeToken(mint) == address(0) && !book.copiedOut(mint), "not listed, no Rome token");
    }

    // ===== the mint reader is a setting =====

    function _unknownExtensionMint(bytes32 mint) internal {
        bytes memory unknown = MintBytes.t22(
            MintBytes.base(AUTH, 1, 6, 0),
            abi.encodePacked(
                MintBytes.metadataPointer(AUTH, mint),
                MintBytes.tokenMetadata(AUTH, mint, "Bonk", "BONK", "u"),
                MintBytes.ext(40, "")
            )
        );
        CPI.setAccount(mint, MintBytes.PROGRAM_2022, unknown);
    }

    function test_TheReaderIsReadBackAfterDeployAndTheOwnerReplacesItWithAnEvent() public {
        _assert(address(book.mintReader()) == address(reader), "the deploy-time reader");
        ReaderV2 v2 = new ReaderV2(address(reader));
        vm.recordLogs();
        book.setMintReader(address(v2));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 1 && logs[0].topics[0] == keccak256("MintReaderSet(address)"), "event");
        _assert(address(uint160(uint256(logs[0].topics[1]))) == address(v2), "the event's reader");
        _assert(address(book.mintReader()) == address(v2), "the setting");
    }

    function test_TheReaderIsNeverAnAddressWithNoCode() public {
        vm.expectRevert(AssetBook.NotAContract.selector);
        book.setMintReader(address(0x1234));
        vm.expectRevert(AssetBook.NotAContract.selector);
        book.setMintReader(ALICE);
        _assert(address(book.mintReader()) == address(reader), "unchanged");
    }

    function test_OnlyTheOwnerSetsItAndNeverZero() public {
        vm.prank(ALICE);
        vm.expectRevert(AssetBook.OnlyOwner.selector);
        book.setMintReader(address(0x1234));
        vm.prank(REFUSER);
        vm.expectRevert(AssetBook.OnlyOwner.selector);
        book.setMintReader(address(0x1234));
        vm.expectRevert(AssetBook.ZeroAddress.selector);
        book.setMintReader(address(0));
    }

    function test_AnUnknownExtensionIsNotRecordedThenCopiedOutAfterANewReaderWithTheSameWrapper() public {
        _unknownExtensionMint(MINT);
        address wrapper = _wrap(MINT, "Bonk (Rome)", 1);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.NameUnavailable.selector, IMintReader.NameSource.None));
        book.record(MINT);
        book.setMintReader(address(new ReaderV2(address(reader))));
        book.record(MINT);
        IAssetBook.Recorded memory r = book.recorded(MINT);
        _assert(r.cls == IMintReader.MintClass.CopiedOut && r.wrapper == wrapper, "after: copied out, same wrapper");
        _assert(book.copiedOut(MINT), "listed");
        // A different wrapper is still refused.
        address other = address(new MockWrapper(MINT, "Bonk (Rome)", SYM, 6));
        rome.forceToken(MINT, other, 1);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.WrapperChanged.selector, wrapper, other));
        book.record(MINT);
    }

    function test_AReplacementReaderThatRefusesEverythingStopsNewRecordsWithoutTouchingOldOnes() public {
        _classic(MINT, "Bonk");
        _wrap(MINT, "Bonk (Rome)", 1);
        book.record(MINT);
        book.setMintReader(address(new RefusingReader()));
        bytes32 other = keccak256("another");
        _classic(other, "Bonk");
        _wrap(other, "Bonk (Rome)", 1);
        vm.expectRevert(abi.encodeWithSelector(AssetBook.MintRefusedByClass.selector, IMintReader.Reason.Unreadable));
        book.record(other);
        _assert(book.copiedOut(MINT), "the recorded mint stays listed");
    }
}

contract RefusingReader {
    function inspect(bytes32)
        external
        pure
        returns (
            IMintReader.MintInfo memory info,
            IMintReader.MintClass cls,
            IMintReader.Reason reason,
            IMintReader.MintName memory name
        )
    {
        cls = IMintReader.MintClass.Refused;
        reason = IMintReader.Reason.Unreadable;
        info.status = IMintReader.Reason.Unreadable;
        name.source = IMintReader.NameSource.None;
    }
}
