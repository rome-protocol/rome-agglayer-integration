// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {Vm} from "./Vm.sol";
import {HELPER_PROGRAM, CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE, ICpi} from "../src/interfaces/IRomeSpl.sol";
import {MplMetadata} from "../src/MplMetadata.sol";
import {MplMetadataRef} from "./MplMetadataRef.sol";
import {MplMetadataV2} from "./legacy/MplMetadataV2.sol";
import {MplMetadataCut} from "./legacy/MplMetadataCut.sol";
import {SplAdapter} from "../src/SplAdapter.sol";
import {SplAdapterFactory} from "../src/SplAdapterFactory.sol";
import {AssetModelBase} from "./AssetModelBase.sol";
import {MockHelper, MockSystemProgram, MockCpi, MockWrapper} from "./mocks/RomeMocks.sol";
import {DefaultErc20Mock} from "./mocks/BridgeMock.sol";

// the adapter gives its mint a Metaplex name, in a step of its own (the factory's
// `metadata`), made between `begin` and `finish`. The double behind the CPI
// precompile (test/mocks/RomeMocks.sol, MockCpi) decodes the instruction by the Metaplex borsh layout and
// refuses what does not fit it, and the data below is also written out by hand, byte for byte, so the library
// is checked against the layout and not only against itself. What these tests do not prove is the real
// program's behaviour on the Rome test chain: that is the probe's six points.

/// @dev The library's internal functions, as external calls a test can make.
contract MplMetadataHarness {
    function cut(string memory s, uint256 maxBytes) external pure returns (string memory) {
        return MplMetadataCut.cut(s, maxBytes);
    }

    function romeName(string memory s) external pure returns (string memory) {
        return MplMetadataRef.romeName(s);
    }

    function romeSymbol(string memory s) external pure returns (string memory) {
        return MplMetadataRef.romeSymbol(s);
    }

    function createData(string memory name, string memory symbol, string memory uri, bool isMutable)
        external
        pure
        returns (bytes memory)
    {
        return MplMetadata.createData(name, symbol, uri, isMutable);
    }

    function invokeCalldata(bytes32 metadata, bytes32 mint, bytes32 authority, bytes calldata data)
        external
        pure
        returns (bytes memory)
    {
        return MplMetadata.invokeCalldata(metadata, mint, authority, data);
    }

    /// @dev What Solidity's own encoder gives for the same call: the reference for `invokeCalldata`.
    function abiReference(bytes32 metadata, bytes32 mint, bytes32 authority, bytes calldata data)
        external
        pure
        returns (bytes memory)
    {
        return abi.encodeCall(
            ICpi.invoke, (MplMetadata.PROGRAM, MplMetadataV2.createAccounts(metadata, mint, authority), data)
        );
    }
}

contract SplAdapterMetadataTest is AssetModelBase {
    MockHelper internal constant HELPER = MockHelper(HELPER_PROGRAM);

    address internal constant ORIGIN_TOKEN = address(0x7E57);
    uint32 internal constant ORIGIN_NETWORK = 0;
    bytes32 internal constant MPL = 0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946;

    MplMetadataHarness internal lib;

    function setUp() public override {
        super.setUp();
        lib = new MplMetadataHarness();
    }

    function _owner() internal view override returns (address) {
        return address(this);
    }

    function _eq(string memory a, string memory b) internal pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    /// @dev An open setup (begin, finish), then the metadata step on the adapter it set up.
    function _setUp(string memory name, string memory symbol, uint8 d) internal returns (SplAdapter) {
        SplAdapter a =
            SplAdapter(_openSetup(factory, ORIGIN_NETWORK, ORIGIN_TOKEN, name, symbol, d, (d < 9 ? d : 9), SALT));
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        _assert(
            factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb) == address(a),
            "the metadata step named another adapter"
        );
        return a;
    }

    /// @dev `n` copies of "a".
    function _ascii(uint256 n) internal pure returns (string memory) {
        bytes memory b = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            b[i] = "a";
        }
        return string(b);
    }

    /// @dev The metadata account of an adapter's mint, derived by hand: the seeds "metadata", the program
    /// id and the mint, under the Token Metadata program.
    function _metadataAccount(SplAdapter a) internal view returns (bytes32) {
        MockSystemProgram.Seed[] memory seeds = new MockSystemProgram.Seed[](3);
        seeds[0] = MockSystemProgram.Seed(bytes("metadata"));
        seeds[1] = MockSystemProgram.Seed(abi.encodePacked(MPL));
        seeds[2] = MockSystemProgram.Seed(abi.encodePacked(a.mintId()));
        (bytes32 pda,) = MockSystemProgram(SYSTEM_PROGRAM_PRECOMPILE).find_program_address(MPL, seeds);
        return pda;
    }

    // ----- the cuts -----

    function test_TheNameIsTheOriginsPlusRome() public view {
        _assert(_eq(lib.romeName("Tether USD"), "Tether USD (Rome)"), "ascii");
        _assert(_eq(lib.romeName("Wrapped Ether"), "Wrapped Ether (Rome)"), "ascii 2");
    }

    function test_AnEmptyNameOrSymbolIsRefusedFailClosed() public {
        // The name rule and the symbol rule are fail closed: an empty name or symbol makes no Rome string.
        vm.expectRevert(MplMetadata.BadName.selector);
        lib.romeName("");
        vm.expectRevert(MplMetadata.BadSymbol.selector);
        lib.romeSymbol("");
        _assert(_eq(lib.cut("", 0), ""), "empty, zero limit");
    }

    function test_ANameOfExactly25BytesIsKeptWhole() public view {
        string memory n = _ascii(25);
        string memory out = lib.romeName(n);
        _assert(_eq(out, string.concat(n, " (Rome)")), "kept");
        _assert(bytes(out).length == 32, "the full name is 32 bytes, Metaplex's limit");
    }

    function test_ANameOf26OrMoreBytesIsCutTo25() public view {
        _assert(_eq(lib.romeName(_ascii(26)), string.concat(_ascii(25), " (Rome)")), "26");
        _assert(_eq(lib.romeName(_ascii(300)), string.concat(_ascii(25), " (Rome)")), "300");
        _assert(bytes(lib.romeName(_ascii(300))).length == 32, "32 bytes");
    }

    function test_ANameCutOnAUtf8Boundary() public view {
        // "é" is 2 bytes, "€" 3 bytes, a smiley 4 bytes. The cut falls before a character it would split.
        // 23 bytes + "é" = 25 bytes exactly: kept.
        _assert(
            _eq(lib.cut(string.concat(_ascii(23), unicode"é"), 25), string.concat(_ascii(23), unicode"é")), "e 25"
        );
        // 24 bytes + "é" = 26 bytes: byte 25 is the second half of "é", so the cut is at 24.
        _assert(_eq(lib.cut(string.concat(_ascii(24), unicode"é"), 25), _ascii(24)), "e 26");
        // 23 bytes + "€" = 26 bytes: the cut at 25 is inside it, back to 23.
        _assert(_eq(lib.cut(string.concat(_ascii(23), unicode"€"), 25), _ascii(23)), "euro 26");
        // 24 bytes + "€" = 27 bytes: the cut at 25 is one byte into it, back to 24.
        _assert(_eq(lib.cut(string.concat(_ascii(24), unicode"€"), 25), _ascii(24)), "euro 27");
        // 21 bytes + a smiley = 25 bytes: kept. 22 + smiley = 26: cut back to 22. 23 + smiley: back to 23.
        _assert(
            _eq(lib.cut(string.concat(_ascii(21), unicode"😀"), 25), string.concat(_ascii(21), unicode"😀")),
            "smiley 25"
        );
        _assert(_eq(lib.cut(string.concat(_ascii(22), unicode"😀"), 25), _ascii(22)), "smiley 26");
        _assert(_eq(lib.cut(string.concat(_ascii(23), unicode"😀"), 25), _ascii(23)), "smiley 27");
        _assert(_eq(lib.cut(string.concat(_ascii(24), unicode"😀"), 25), _ascii(24)), "smiley 28");
        // The name: the cut result plus the suffix is never over 32 bytes.
        string memory n = lib.romeName(string.concat(_ascii(24), unicode"é", "tail"));
        _assert(_eq(n, string.concat(_ascii(24), " (Rome)")), "name with a split character");
        _assert(bytes(n).length <= 32, "over 32 bytes");
    }

    function test_AllMultibyteNameCutsStayWholeCharacters() public view {
        // A name of only 3-byte characters: 25 bytes holds 8 of them (24 bytes), never 8 and a bit.
        string memory euros = "";
        for (uint256 i = 0; i < 20; i++) {
            euros = string.concat(euros, unicode"€");
        }
        string memory out = lib.cut(euros, 25);
        _assert(bytes(out).length == 24, "eight whole characters");
        bytes memory b = bytes(out);
        for (uint256 i = 0; i < b.length; i += 3) {
            _assert(uint8(b[i]) == 0xE2 && uint8(b[i + 1]) == 0x82 && uint8(b[i + 2]) == 0xAC, "a broken character");
        }
    }

    function test_TheSymbolIsTheOriginsOwnCutTo10Bytes() public view {
        _assert(_eq(lib.romeSymbol("USDT"), "USDT"), "short: USDT stays USDT");
        _assert(_eq(lib.romeSymbol(_ascii(8)), _ascii(8)), "8 kept");
        _assert(_eq(lib.romeSymbol(_ascii(10)), _ascii(10)), "exactly 10 kept");
        _assert(_eq(lib.romeSymbol(_ascii(11)), _ascii(10)), "11");
        _assert(_eq(lib.romeSymbol(_ascii(40)), _ascii(10)), "40");
        // 9 bytes + "é" = 11 bytes: the cut at 10 is inside "é", back to 9.
        _assert(_eq(lib.romeSymbol(string.concat(_ascii(9), unicode"é")), _ascii(9)), "split");
        // 8 bytes + "é" = 10 bytes: kept.
        _assert(
            _eq(lib.romeSymbol(string.concat(_ascii(8), unicode"é")), string.concat(_ascii(8), unicode"é")), "fits"
        );
        // No prefix and no special case: "roETH" stays "roETH", "wstETH" stays "wstETH", case kept.
        _assert(_eq(lib.romeSymbol("roETH"), "roETH"), "roETH");
        _assert(_eq(lib.romeSymbol("wstETH"), "wstETH"), "wstETH");
    }

    function test_NoNameOrSymbolCutIsOverMetaplexsLimits() public view {
        string[5] memory heads = [unicode"é", unicode"€", unicode"😀", "x", ""];
        for (uint256 len = 0; len < 70; len++) {
            for (uint256 h = 0; h < heads.length; h++) {
                string memory s = string.concat(_ascii(len), heads[h], _ascii(len % 5));
                if (bytes(s).length == 0) continue; // an empty name or symbol is refused, not cut
                _assert(bytes(lib.romeName(s)).length <= 32, "name over 32 bytes");
                _assert(bytes(lib.romeSymbol(s)).length <= MplMetadata.MAX_SYMBOL_BYTES, "symbol over 10 bytes");
            }
        }
    }

    // ----- what the adapter sends: accounts and data against the Metaplex layout -----

    function test_TheMetadataDataIsTheMetaplexBorshLayout() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        // Written out by hand: variant 33 (CreateMetadataAccountV3), name "Tether USD (Rome)" (17 bytes),
        // symbol "USDT", uri "" (u32 little-endian lengths), seller fee 0 (u16), creators None, collection None,
        // uses None, is_mutable true, collection details None.
        bytes memory expected = bytes.concat(
            hex"21",
            hex"11000000",
            "Tether USD (Rome)",
            hex"04000000",
            "USDT",
            hex"00000000",
            hex"0000",
            hex"00",
            hex"00",
            hex"00",
            hex"01",
            hex"00"
        );
        _assert(CPI.calls() == 1, "one CPI");
        _assert(CPI.lastProgram() == MPL, "the Token Metadata program");
        _assert(keccak256(CPI.lastData()) == keccak256(expected), "the instruction data is not the layout");
        _assert(a.mintId() != bytes32(0), "the mint");
    }

    function test_TheAccountListIsTheMetaplexOrderAndTheAdapterSigns() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        bytes32 authority = HELPER.pda(address(a));
        bytes32 metadata = _metadataAccount(a);
        _assert(CPI.lastCaller() == address(a), "the CPI was not a plain CALL from the adapter");
        _assert(CPI.lastMetaCount() == 6, "six accounts");
        MockCpi.AccountMeta memory m0 = CPI.lastMeta(0);
        _assert(m0.pubkey == metadata && !m0.is_signer && m0.is_writable, "0: the metadata account, writable");
        MockCpi.AccountMeta memory m1 = CPI.lastMeta(1);
        _assert(m1.pubkey == a.mintId() && !m1.is_signer && !m1.is_writable, "1: the mint, read only");
        MockCpi.AccountMeta memory m2 = CPI.lastMeta(2);
        _assert(m2.pubkey == authority && m2.is_signer && !m2.is_writable, "2: the mint authority signs");
        MockCpi.AccountMeta memory m3 = CPI.lastMeta(3);
        _assert(m3.pubkey == authority && m3.is_signer && m3.is_writable, "3: the payer signs, writable");
        MockCpi.AccountMeta memory m4 = CPI.lastMeta(4);
        _assert(m4.pubkey == authority && m4.is_signer && !m4.is_writable, "4: the update authority");
        MockCpi.AccountMeta memory m5 = CPI.lastMeta(5);
        _assert(m5.pubkey == bytes32(0) && !m5.is_signer && !m5.is_writable, "5: the system program");
    }

    function test_ThePdaIsTheMintAuthorityTheUpdateAuthorityAndThePayer() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        bytes32 authority = HELPER.pda(address(a));
        (,, bytes32 mintAuthority,,,,) = HELPER.mints(a.mintId());
        _assert(mintAuthority == authority, "the mint's authority is not the adapter's PDA");
        MockCpi.Meta memory md = CPI.meta(_metadataAccount(a));
        _assert(CPI.exists(_metadataAccount(a)), "no metadata account");
        _assert(md.creator == address(a), "made for someone else");
        _assert(md.mint == a.mintId(), "another mint");
        _assert(md.updateAuthority == authority, "the update authority is not the adapter's PDA");
    }

    function test_TheRecordedMetadataIsRomeNamedAndFinal() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        MockCpi.Meta memory md = CPI.meta(_metadataAccount(a));
        _assert(_eq(md.name, "Tether USD (Rome)"), "name");
        _assert(_eq(md.symbol, "USDT"), "symbol");
        _assert(bytes(md.uri).length == 0, "the uri is empty");
        _assert(md.sellerFeeBasisPoints == 0, "a seller fee");
        _assert(md.isMutable == factory.METADATA_IS_MUTABLE() && md.isMutable, "is_mutable is true, as Wormhole's");
    }

    function test_TheAdaptersOwnNameAndSymbolStayTheOrigins() public {
        // The exit leaf carries `name` and `symbol`: they are the origin's, whatever the metadata says.
        string memory longName = _ascii(40);
        string memory longSymbol = _ascii(14);
        SplAdapter a = _setUp(longName, longSymbol, 6);
        _assert(_eq(a.name(), longName), "name() changed");
        _assert(_eq(a.symbol(), longSymbol), "symbol() changed");
        MockCpi.Meta memory md = CPI.meta(_metadataAccount(a));
        _assert(_eq(md.name, string.concat(_ascii(25), " (Rome)")), "metadata name");
        _assert(_eq(md.symbol, _ascii(10)), "metadata symbol");
    }

    function test_ALongNameAndSymbolDoNotRevertTheSetup() public {
        // Metaplex refuses a name over 32 bytes and a symbol over 10 (the double does too): without the cuts a
        // token with a long symbol would revert `begin` on every tick.
        SplAdapter a = _setUp(string.concat(_ascii(60), unicode"é"), _ascii(12), 6);
        _assert(CPI.exists(_metadataAccount(a)), "no metadata");
        MockCpi.Meta memory md = CPI.meta(_metadataAccount(a));
        _assert(bytes(md.name).length == 32 && bytes(md.symbol).length == 10, "cuts");
    }

    function test_TheMetadataIsAStepOfItsOwnAfterFinish() public {
        factory.setUriBase("https://solgate.example/t/");
        // The mint and the metadata do not fit one atomic transaction, and
        // `finish` is iterative, where a raw CPI is refused: so `begin` and `finish` make no metadata and
        // `metadata` makes it alone, after the mint is mapped. Owner path first.
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        _assert(CPI.calls() == 0, "begin made the metadata");
        _assert(!SplAdapter(adapter).metadataCreated(), "flagged before the step");
        _assert(HELPER.swapped(adapter) == factory.mintRentLamports(), "begin funded more than the mint");
        factory.finish(ORIGIN_NETWORK, ORIGIN_TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        _assert(CPI.calls() == 0, "finish made a CPI");
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        _assert(factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb) == adapter, "the step named another adapter");
        _assert(CPI.calls() == 1, "the step made no metadata");
        _assert(SplAdapter(adapter).metadataCreated(), "not flagged");
        _assert(_eq(CPI.meta(_metadataAccount(SplAdapter(adapter))).name, "Tether USD (Rome)"), "the name");
        // The open path, a stranger after the first claim: begin, finish, the step.
        factory.setOpenSetup(true);
        address a2 = address(0x2222);
        bridge.installDefault(ORIGIN_NETWORK, a2, address(new DefaultErc20Mock("Wrapped BTC", "WBTC", 8)));
        factory.verifyOrigin(ORIGIN_NETWORK, a2, "Wrapped BTC", "WBTC", 8);
        vm.prank(ALICE);
        address adapter2 = factory.begin(ORIGIN_NETWORK, a2, "Wrapped BTC", "WBTC", 8, 8, keccak256("w salt"));
        _assert(CPI.calls() == 1, "a stranger's begin made a CPI");
        vm.prank(ALICE);
        factory.finish(ORIGIN_NETWORK, a2);
        _assert(CPI.calls() == 1, "a stranger's finish made a CPI");
        _prime(ORIGIN_NETWORK, a2);
        vm.prank(BOB);
        factory.metadata(ORIGIN_NETWORK, a2, _pa, _pb);
        _assert(CPI.calls() == 2, "a stranger's step made no metadata");
        _assert(_eq(CPI.meta(_metadataAccount(SplAdapter(adapter2))).name, "Wrapped BTC (Rome)"), "open name");
        // ETH: prepare, finishEth, metadataEth.
        address eth = factory.prepare("Ether", "ETH", 18, 9, keccak256("eth salt"));
        _assert(CPI.calls() == 2, "prepare made a CPI");
        factory.finishEth(eth);
        _assert(CPI.calls() == 2, "finishEth made a CPI");
        _primeEth();
        _assert(factory.metadataEth(_pa, _pb) == eth, "the ETH step named another adapter");
        MockCpi.Meta memory md = CPI.meta(_metadataAccount(SplAdapter(eth)));
        _assert(_eq(md.name, "Ether (Rome)") && _eq(md.symbol, "ETH"), "ETH's name");
        _assert(CPI.calls() == 3, "one CPI per adapter");
    }

    function test_BeginFinishAndTheOwnerPathsMakeNoMetadataButTheStepNamesTheirAdapterAfterwards() public {
        // begin with finish, setupEth and the owner path make no metadata: the wrapper deploy in them is not atomic on a chain
        // like the Rome test chain, and they carry no metadata. The step also names an adapter that is already set up.
        address a1 = _openSetup(factory, ORIGIN_NETWORK, ORIGIN_TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        address eth = _setupEth(keccak256("eth salt 2"));
        address a3 = _setup(ORIGIN_NETWORK, address(0x3333), "Dai", "DAI", 18, 9, keccak256("d salt"), false);
        _assert(CPI.calls() == 0, "a setup path made metadata");
        _assert(!SplAdapter(a1).metadataCreated() && !SplAdapter(eth).metadataCreated(), "flagged");
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        _assert(factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb) == a1, "begin's adapter");
        _primeEth();
        _assert(factory.metadataEth(_pa, _pb) == eth, "setupEth's adapter");
        _prime(ORIGIN_NETWORK, address(0x3333));
        _assert(factory.metadata(ORIGIN_NETWORK, address(0x3333), _pa, _pb) == a3, "the owner path's adapter");
        _assert(CPI.calls() == 3, "one CPI each");
        _assert(_eq(CPI.meta(_metadataAccount(SplAdapter(a3))).name, "Dai (Rome)"), "Dai's name");
    }

    function test_TheStepNamesTheMappedAdapterNeverAPendingOne() public {
        // A token set up once and begun again by the owner: the step names the mapped adapter, not the pending one.
        address first = _openSetup(factory, ORIGIN_NETWORK, ORIGIN_TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        address second = factory.prepare("Tether USD", "USDT", 6, 6, keccak256("two"));
        _assert(second != first, "the same adapter");
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        _assert(factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb) == first, "the mapped adapter");
        _assert(SplAdapter(first).metadataCreated() && !SplAdapter(second).metadataCreated(), "which was named");
        // The prepared adapter is named once the owner's finish has mapped it.
        factory.finish(ORIGIN_NETWORK, ORIGIN_TOKEN, second, "Tether USD", "USDT", 6, 6, true);
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        _assert(factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb) == second, "named after its finish");
    }

    function test_TheStepIsOpenToAnyoneOnceMappedWithOrWithoutOpenSetupAndForEthToo() public {
        factory.setUriBase("https://solgate.example/t/");
        factory.begin(ORIGIN_NETWORK, ORIGIN_TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        // Not mapped yet: nothing to name, for a stranger as for the owner.
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _primeEth();
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadataEth(_pa, _pb);
        // Mapped, open setup OFF: a stranger names the token, and pays its rent.
        factory.finish(ORIGIN_NETWORK, ORIGIN_TOKEN);
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.prank(ALICE);
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _assert(CPI.calls() == 1, "a stranger's step");
        // ETH: the same once its adapter is mapped.
        address eth = _setupEth(keccak256("eth salt"));
        _primeEth();
        vm.prank(ALICE);
        _assert(factory.metadataEth(_pa, _pb) == eth, "a stranger names ETH");
        _assert(CPI.calls() == 2, "two steps");
    }

    function test_TheStepOnAPreparedAdapterNamesNothingUntilTheOwnerFinishesIt() public {
        factory.setOpenSetup(true);
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        // Until the adapter is mapped nobody names it, the owner included: a stranger's step finds nothing mapped.
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        factory.finish(ORIGIN_NETWORK, ORIGIN_TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _assert(CPI.calls() == 1, "the owner's step");
    }

    function test_TheStepNeedsAMappedAdapterAndAValidOrigin() public {
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _primeEth();
        vm.expectRevert(SplAdapterFactory.NotMappedYet.selector);
        factory.metadataEth(_pa, _pb);
        _prime(ORIGIN_NETWORK, address(0));
        vm.expectRevert(SplAdapterFactory.ZeroAddress.selector);
        factory.metadata(ORIGIN_NETWORK, address(0), _pa, _pb);
        uint32 own = bridge.networkID();
        _prime(own, ORIGIN_TOKEN);
        vm.expectRevert(SplAdapterFactory.InvalidOrigin.selector);
        factory.metadata(own, ORIGIN_TOKEN, _pa, _pb);
        _assert(CPI.calls() == 0, "a CPI");
    }

    function test_TheStepRunsOnceAndARepeatRevertsWithoutAnyCpi() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        uint256 swapped = HELPER.swapped(address(a));
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.expectRevert(SplAdapter.AlreadySet.selector);
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _assert(CPI.calls() == 1, "a second metadata account was attempted");
        _assert(HELPER.swapped(address(a)) == swapped, "a second metadata rent was funded");
    }

    function test_AStepThatFailsLeavesTheSetupPendingAndTheFlagUnset() public {
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        factory.finish(ORIGIN_NETWORK, ORIGIN_TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        CPI.setMetadataRent(factory.metadataRentLamports() + 1);
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.expectRevert(bytes("InsufficientFundsForRent"));
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _assert(factory.adapterOf(factory.tokenKey(ORIGIN_NETWORK, ORIGIN_TOKEN)) == adapter, "mapping lost");
        _assert(!SplAdapter(adapter).metadataCreated(), "flagged after a revert");
        _assert(CPI.calls() == 0, "a trace");
        // The owner sets the new rent and the same step goes through.
        factory.setMetadataRentLamports(factory.metadataRentLamports() + 1);
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _assert(SplAdapter(adapter).metadataCreated(), "not made on the retry");
        _assert(factory.adapterOf(factory.tokenKey(ORIGIN_NETWORK, ORIGIN_TOKEN)) == adapter, "still mapped");
    }

    function test_AFinishWithoutTheStepStillSetsTheTokenUp() public {
        // The step is optional for the flow: a setup that does not take it (the begin and finish of before) still
        // maps the token, which then has no name in a wallet until the step is taken.
        address adapter = factory.prepare("Tether USD", "USDT", 6, 6, SALT);
        factory.finish(ORIGIN_NETWORK, ORIGIN_TOKEN, adapter, "Tether USD", "USDT", 6, 6, false);
        _assert(CPI.calls() == 0, "finish made a CPI");
        _assert(factory.adapterOf(factory.tokenKey(ORIGIN_NETWORK, ORIGIN_TOKEN)) == adapter, "mapped");
        _assert(!SplAdapter(adapter).metadataCreated(), "flagged");
    }

    function test_TheStepEmitsTheNameItMade() public {
        _openSetup(factory, ORIGIN_NETWORK, ORIGIN_TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        vm.recordLogs();
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        address adapter = factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 1 && logs[0].topics[0] == keccak256("MetadataMade(address,string,string)"), "event");
        _assert(logs[0].topics[1] == bytes32(uint256(uint160(adapter))), "the adapter");
        (string memory n, string memory sy) = abi.decode(logs[0].data, (string, string));
        _assert(_eq(n, "Tether USD (Rome)") && _eq(sy, "USDT"), "the name and symbol");
    }

    // ----- the rent -----

    function test_TheMetadataRentIsFundedThroughTheSenderAndSpentByTheAccount() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        MockCpi.Meta memory md = CPI.meta(_metadataAccount(a));
        _assert(md.rentPaid == CPI.metadataRent(), "the account's rent");
        _assert(factory.metadataRentLamports() == CPI.metadataRent(), "the default is today's metadata rent");
        // The program's real cost (levy): rent(607) + 10,000,000 = 3,733,800 + 10,000,000.
        _assert(CPI.metadataRent() == 3_733_800 + 10_000_000, "the rent and the create fee");
        _assert(md.rentPaid == 13_733_800, "13,733,800 lamports");
        _assert(
            HELPER.swapped(address(a)) == factory.mintRentLamports() + factory.metadataRentLamports(),
            "the adapter funded its PDA with both rents"
        );
        _assert(HELPER.swapped(address(factory)) == 0, "the factory paid");
        _assert(HELPER.lamportsOf(HELPER.pda(address(a))) == 0, "a rent was left in the PDA or not spent");
        _assert(HELPER.lamportsOf(HELPER.pda(address(factory))) == 0, "the factory's PDA was touched");
    }

    function test_AMetadataRentChangeStopsTheStepUntilTheOwnerSetsTheNewRent() public {
        // The built-in value is only a start: a chain whose rent is different refuses the step (the metadata
        // account cannot be paid for), and the owner sets the value read from the chain, as for the mint. The
        // setup itself, which makes no metadata, is not held up.
        CPI.setMetadataRent(15_000_000);
        SplAdapter a = SplAdapter(_openSetup(factory, ORIGIN_NETWORK, ORIGIN_TOKEN, "Tether USD", "USDT", 6, 6, SALT));
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.expectRevert(bytes("InsufficientFundsForRent"));
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapterFactory.OnlyOwner.selector);
        factory.setMetadataRentLamports(15_000_000);
        vm.recordLogs();
        factory.setMetadataRentLamports(15_000_000);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assert(logs.length == 1 && logs[0].topics[0] == keccak256("MetadataRentSet(uint64)"), "event");
        _assert(factory.metadataRentLamports() == 15_000_000, "stored");
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _assert(CPI.meta(_metadataAccount(a)).rentPaid == 15_000_000, "paid the new rent");
        _assert(HELPER.swapped(address(a)) == factory.mintRentLamports() + 15_000_000, "funded the new rent");
        // The failed first attempt left nothing behind (its count was rolled back with it): one metadata
        // account, from the retry.
        _assert(CPI.calls() == 1, "the failed call left a trace");
    }

    function test_AMetadataFailureChangesNothingAndLeavesTheSetupStanding() public {
        CPI.setMetadataRent(factory.metadataRentLamports() + 1);
        address a = _openSetup(factory, ORIGIN_NETWORK, ORIGIN_TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        uint256 swapped = HELPER.swapped(a);
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.expectRevert(bytes("InsufficientFundsForRent"));
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        _assert(factory.adapterOf(factory.tokenKey(ORIGIN_NETWORK, ORIGIN_TOKEN)) == a, "the setup was undone");
        _assert(!SplAdapter(a).metadataCreated() && CPI.calls() == 0, "a trace of the failed step");
        _assert(HELPER.swapped(a) == swapped, "the failed step's rent stayed funded");
    }

    function test_AFundingThatLeavesDustInThePdaRevertsTheStep() public {
        // One lamport more than the program takes leaves 1 lamport, below an empty account's minimum.
        CPI.setMetadataRent(factory.metadataRentLamports() - 1);
        _openSetup(factory, ORIGIN_NETWORK, ORIGIN_TOKEN, "Tether USD", "USDT", 6, 6, SALT);
        _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
        vm.expectRevert(bytes("InsufficientFundsForRent"));
        factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
    }

    // ----- a pre-funded metadata account -----

    /// @dev Anyone can send lamports to the metadata PDA once the mint is public. The program's `levy` takes the
    /// whole `metadataRentLamports` from the payer whatever the account holds, so the adapter's PDA ends at zero and
    /// the step needs no change. `EMPTY_MIN` is the smallest amount Solana lets an empty system account hold
    /// (128 bytes at 5,080 lamports per byte); `RENT_PART` is the rent without the create fee.
    uint64 internal constant EMPTY_MIN = 128 * 5_080;
    uint64 internal constant RENT_PART = 3_733_800;

    function _prefunded(uint64 extra, bool eth) internal returns (SplAdapter a) {
        if (eth) {
            a = SplAdapter(factory.prepare("Ether", "ETH", 18, 9, keccak256("eth salt")));
            factory.finishEth(address(a));
        } else {
            a = SplAdapter(_openSetup(factory, ORIGIN_NETWORK, ORIGIN_TOKEN, "Tether USD", "USDT", 6, 6, SALT));
        }
        HELPER.fund(_metadataAccount(a), extra);
        uint256 before = HELPER.swapped(address(a));
        if (eth) {
            _primeEth();
            factory.metadataEth(_pa, _pb);
        } else {
            _prime(ORIGIN_NETWORK, ORIGIN_TOKEN);
            factory.metadata(ORIGIN_NETWORK, ORIGIN_TOKEN, _pa, _pb);
        }
        _assert(a.metadataCreated(), "the step did not make the name");
        _assert(CPI.calls() == 1, "one CPI");
        _assert(HELPER.lamportsOf(HELPER.pda(address(a))) == 0, "the adapter's PDA keeps dust");
        _assert(HELPER.swapped(address(a)) - before == factory.metadataRentLamports(), "the payer funds the whole sum");
        _assert(
            HELPER.lamportsOf(_metadataAccount(a)) == uint256(extra) + factory.metadataRentLamports(),
            "the account holds the gift and the sum"
        );
    }

    function test_TheEmptyMinimumInTheMetadataAccountDoesNotStopTheStep() public {
        SplAdapter a = _prefunded(EMPTY_MIN, false);
        _assert(_eq(CPI.meta(_metadataAccount(a)).name, "Tether USD (Rome)"), "named");
    }

    function test_TheEmptyMinimumInTheMetadataAccountDoesNotStopTheEthStep() public {
        SplAdapter a = _prefunded(EMPTY_MIN, true);
        _assert(_eq(CPI.meta(_metadataAccount(a)).name, "Ether (Rome)"), "named");
    }

    function test_ALargerAmountInTheMetadataAccountDoesNotStopTheStep() public {
        _prefunded(1_000_000, false);
    }

    function test_ALargerAmountInTheMetadataAccountDoesNotStopTheEthStep() public {
        _prefunded(1_000_000, true);
    }

    function test_ExactlyTheRentInTheMetadataAccountDoesNotStopTheStep() public {
        _prefunded(RENT_PART, false);
    }

    function test_ExactlyTheRentInTheMetadataAccountDoesNotStopTheEthStep() public {
        _prefunded(RENT_PART, true);
    }

    function test_MoreThanTheRentInTheMetadataAccountDoesNotStopTheStep() public {
        SplAdapter a = _prefunded(RENT_PART * 3, false);
        _assert(CPI.meta(_metadataAccount(a)).rentPaid == factory.metadataRentLamports(), "the program took the sum");
    }

    // ----- no update path -----

    function test_TheAdapterMakesTheOneCpiAndNeverAnother() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        _assert(CPI.calls() == 1, "setup");
        // A claim, a send and a second claim touch the SPL precompile and the wrapper, never the CPI one.
        bridge.claimAsset(ORIGIN_NETWORK, ORIGIN_TOKEN, ALICE, 212_000_000);
        MockWrapper w = MockWrapper(a.wrapper());
        vm.prank(ALICE);
        w.approve(address(a), type(uint256).max);
        vm.prank(ALICE);
        bridge.bridgeAsset(address(a), 10_000_000);
        _assert(CPI.calls() == 1, "a claim or a send made a CPI");
        bridge.claimAsset(ORIGIN_NETWORK, ORIGIN_TOKEN, BOB, 1_000_000);
        _assert(CPI.calls() == 1, "a second claim made a CPI");
        // The metadata is as it was made.
        MockCpi.Meta memory md = CPI.meta(_metadataAccount(a));
        _assert(_eq(md.name, "Tether USD (Rome)"), "the name moved");
    }

    function test_TheAdapterSourceHasOneCpiCallAndNoUpdateOrDelegatecall() public view {
        string memory src = vm.readFile("src/SplAdapter.sol");
        _assert(_count(src, "CPI_PROGRAM.call(") == 1, "the adapter must call the CPI precompile in one place");
        // The other low-level call is the registration in the wrapper factory, a plain `call` in assembly; `.call(` appears once, for the CPI.
        _assert(_count(src, ".call(") == 1 && _count(src, "ICpi") == 0, "one low-level call, nothing else");
        _assert(_count(src, "call(gas(), e1,") == 1, "the one registration call, to E1");
        _assert(_count(src, "invoke_signed") == 0, "invoke_signed");
        _assert(_count(src, "delegatecall") == 0, "delegatecall");
        _assert(_count(src, "callcode") == 0, "callcode");
        // No instruction that changes metadata is built anywhere in the library: only the V3 create.
        string memory lib_ = vm.readFile("src/MplMetadata.sol");
        _assert(_count(lib_, "CREATE_METADATA_ACCOUNT_V3") >= 1, "the create instruction");
        // The update instruction is UpdateMetadataAccountV2 only (the uri changes, the name and symbol stay).
        _assert(_count(lib_, "UPDATE_METADATA_ACCOUNT_V2") == 2, "the one update instruction");
        _assert(_count(lib_, "UpdateV1") == 0 && _count(lib_, "SetAuthority") == 0, "an update or authority change");
        // The one CPI sits in `createMetadata`, which only the factory reaches, once, and nothing else calls.
        _assert(
            _count(src, "function createMetadata(uint64 metadataRentLamports, bytes32 metadata, bytes calldata data)")
                    == 1 && _count(src, "external onlyFactory {") == 4 && _count(src, "returns (address w) {") == 1,
            "createMetadata is an onlyFactory function"
        );
        _assert(_count(src, "createMetadata(") == 1, "nothing in the adapter calls createMetadata");
        _assert(_count(src, "CPI_PROGRAM.call(") == 1, "one CPI call");
        string memory fsrc = vm.readFile("src/SplAdapterFactory.sol");
        _assert(_count(fsrc, ".createMetadata(") == 1, "the factory calls it in one place (the metadata step)");
        // `finish`, the wrapper step and the one-transaction paths never reach it: only `_metadata` does.
        _assert(
            _count(fsrc, "function _metadata(bytes32 key, bytes32 metadataAccount, uint8 bump)") == 1,
            "the step's internal"
        );
    }

    /// @dev Storage order (per-token stop): `metadataCreated` keeps its packing with `wrapper`, so `createMetadata`, the atomic step that carries the CPI,
    /// writes no slot that `bind` or `createMint` did not already write; `originKey` is declared after it (a 32-byte value takes a slot of its own whatever its place).
    function test_MetadataCreatedStaysPackedWithTheWrapperAndOriginKeyComesAfterIt() public view {
        string memory src = vm.readFile("src/SplAdapter.sol");
        uint256 wrapperAt = _indexOf(src, "address public wrapper;");
        uint256 flagAt = _indexOf(src, "bool public metadataCreated;");
        uint256 keyAt = _indexOf(src, "bytes32 public originKey;");
        _assert(
            wrapperAt != type(uint256).max && flagAt != type(uint256).max && keyAt != type(uint256).max,
            "the three declarations"
        );
        _assert(wrapperAt < flagAt, "metadataCreated follows wrapper, so the two share a slot");
        _assert(
            flagAt < keyAt, "originKey is declared after metadataCreated, so it never sits between wrapper and the flag"
        );
    }

    function _indexOf(string memory haystack, string memory needle) internal pure returns (uint256) {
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
            if (same) return i;
        }
        return type(uint256).max;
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

    /// @dev What the factory hands the adapter for `a`: the metadata account of its mint and the create data.
    function _args(SplAdapter a, string memory name, string memory symbol)
        internal
        view
        returns (bytes32, bytes memory)
    {
        return (_metadataAccount(a), MplMetadata.createData(name, symbol, "", true));
    }

    function test_OnlyTheFactoryCanCreateAndOnlyOnce() public {
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        vm.prank(ALICE);
        vm.expectRevert(SplAdapter.OnlyFactory.selector);
        a.createMint(1);
        vm.prank(address(factory));
        vm.expectRevert(SplAdapter.AlreadySet.selector);
        a.createMint(1);
        uint64 metaRent = factory.metadataRentLamports();
        (bytes32 account, bytes memory data) = _args(a, "Tether USD (Rome)", "USDT");
        vm.prank(ALICE);
        vm.expectRevert(SplAdapter.OnlyFactory.selector);
        a.createMetadata(1, account, data);
        vm.prank(address(factory));
        vm.expectRevert(SplAdapter.AlreadySet.selector);
        a.createMetadata(metaRent, account, data);
        _assert(CPI.calls() == 1, "a second metadata account was attempted");
    }

    function test_TheMetadataNeedsTheMintFirst() public {
        SplAdapter a = new SplAdapter(address(bridge), address(factory.book()), "Tether USD", "USDT", 6, 6, SALT);
        // This contract deployed it, so it is the factory.
        uint64 metaRent = factory.metadataRentLamports();
        uint64 mintRent = factory.mintRentLamports();
        bytes memory data = MplMetadata.createData("Tether USD (Rome)", "USDT", "", true);
        vm.expectRevert(SplAdapter.MintNotCreated.selector);
        a.createMetadata(metaRent, bytes32(0), data);
        a.createMint(mintRent);
        _assert(CPI.calls() == 0, "createMint made the metadata");
        a.createMetadata(metaRent, _metadataAccount(a), data);
        _assert(CPI.calls() == 1 && a.metadataCreated(), "made after the mint");
    }

    function test_OnlyTheCreateInstructionPasses() public {
        // The adapter's PDA signs one Metaplex instruction, once: the create. The factory builds the data, and the
        // adapter refuses data that is not the create instruction.
        SplAdapter a = new SplAdapter(address(bridge), address(factory.book()), "Tether USD", "USDT", 6, 6, SALT);
        a.createMint(factory.mintRentLamports());
        uint64 metaRent = factory.metadataRentLamports();
        bytes32 account = _metadataAccount(a);
        vm.expectRevert(SplAdapter.NotACreateInstruction.selector);
        a.createMetadata(metaRent, account, "");
        // UpdateMetadataAccountV2 is variant 15, Update is 50.
        vm.expectRevert(SplAdapter.NotACreateInstruction.selector);
        a.createMetadata(metaRent, account, hex"0f00");
        vm.expectRevert(SplAdapter.NotACreateInstruction.selector);
        a.createMetadata(metaRent, account, hex"32");
        _assert(CPI.calls() == 0 && !a.metadataCreated(), "a refused instruction left a trace");
        a.createMetadata(metaRent, account, MplMetadata.createData("Tether USD (Rome)", "USDT", "", true));
        _assert(CPI.calls() == 1, "the create");
    }

    function test_AWrongMetadataAccountIsRefusedByTheProgram() public {
        // The adapter takes the metadata account from the factory and names the other five itself; Metaplex
        // checks that it is the mint's PDA (the double does too).
        SplAdapter a = new SplAdapter(address(bridge), address(factory.book()), "Tether USD", "USDT", 6, 6, SALT);
        a.createMint(factory.mintRentLamports());
        uint64 metaRent = factory.metadataRentLamports();
        bytes memory data = MplMetadata.createData("Tether USD (Rome)", "USDT", "", true);
        vm.expectRevert(bytes("invoke(): not the metadata PDA of the mint"));
        a.createMetadata(metaRent, bytes32(uint256(1)), data);
        _assert(!a.metadataCreated() && CPI.calls() == 0, "a trace of the refused call");
    }

    function test_ACallToAChainWithNoCpiPrecompileRevertsInsteadOfDoingNothing() public {
        // The adapter makes the CPI by a low-level call, which succeeds against an address with no code: it checks.
        SplAdapter a = new SplAdapter(address(bridge), address(factory.book()), "Tether USD", "USDT", 6, 6, SALT);
        a.createMint(factory.mintRentLamports());
        uint64 metaRent = factory.metadataRentLamports();
        bytes32 account = _metadataAccount(a);
        bytes memory data = MplMetadata.createData("Tether USD (Rome)", "USDT", "", true);
        vm.etch(CPI_PROGRAM, "");
        vm.expectRevert(SplAdapter.CpiUnavailable.selector);
        a.createMetadata(metaRent, account, data);
        _assert(!a.metadataCreated(), "flagged although nothing was made");
    }

    // ----- the hand-written call data -----

    function test_TheHandWrittenCallDataIsWhatTheAbiEncoderGives() public view {
        // `invokeCalldata` writes the precompile call by hand, to keep the adapter small. Every data length around
        // the word boundaries, and the real create data, must give exactly what Solidity's encoder gives.
        bytes32 metadata = keccak256("metadata");
        bytes32 mint = keccak256("mint");
        bytes32 authority = keccak256("authority");
        for (uint256 n = 0; n < 140; n++) {
            bytes memory data = new bytes(n);
            for (uint256 i = 0; i < n; i++) {
                data[i] = bytes1(uint8(i * 7 + 1));
            }
            _assert(
                keccak256(lib.invokeCalldata(metadata, mint, authority, data))
                    == keccak256(lib.abiReference(metadata, mint, authority, data)),
                "the hand-written call data differs from the ABI encoder's"
            );
        }
        bytes memory real = MplMetadata.createData("Tether USD (Rome)", "USDT", "", true);
        _assert(
            keccak256(lib.invokeCalldata(metadata, mint, authority, real))
                == keccak256(lib.abiReference(metadata, mint, authority, real)),
            "the real create data"
        );
    }

    // ----- the room `begin` has -----

    function test_TheAdaptersRuntimeLeavesRoomForBegin() public {
        // Rome allocates an adapter's code and its jump table (one bit per code byte) when `begin` deploys it, and a
        // transaction with a raw CPI (the mint's) may allocate at most 10,240 bytes, or the emulator refuses it as
        // not atomic. Measured on the Rome test chain 2026-10-31 with eth_estimateGas on a creation that deploys the adapter and
        // creates the mint, with the three storage writes of a worker's `begin`: it still fit at an adapter of
        // 8,5xx bytes and was refused at 8,6xx; the adapter with the metadata code inside (11,307 bytes) was refused.
        // The cap here keeps `begin` clear of that line. Raise it only with a new measurement.
        // The cap is 8,350 bytes, under the 8,5xx that fit in that measurement. A read-only eth_estimateGas probe of a creation that deploys the exact
        // adapter bytecode and creates the mint, with the writes of `prepare` and `begin`, is the measurement to repeat before raising it: if either no
        // longer fits 10,240 bytes, the contract must shrink.
        SplAdapter a = _setUp("Tether USD", "USDT", 6);
        _assert(address(a).code.length <= 8_350, "the adapter grew: begin may no longer be atomic on Hadrian");
    }
}
