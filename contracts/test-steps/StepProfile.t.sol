// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

import {SplAdapter} from "../src/SplAdapter.sol";
import {AssetBook} from "../src/AssetBook.sol";
import {IAssetBook} from "../src/interfaces/IAssetBook.sol";
import {AssetModelBase} from "../test/AssetModelBase.sol";

interface IDebugVm {
    struct DebugStep {
        uint256[] stack;
        bytes memoryInput;
        uint8 opcode;
        uint64 depth;
        bool isOutOfGas;
        address contractAddr;
    }

    function startDebugTraceRecording() external;
    function stopAndReturnDebugTraceRecording() external returns (DebugStep[] memory);
}

/// @dev EVM steps (opcodes) the Solgate contracts run per call, counted by Forge's trace recorder with the repo's Rome mocks. Rome
/// interprets each step (measured 72 to 91 compute units). Counted: the factory, the book and every
/// adapter. Not counted: the mocks (bridge, the wrapper factory, wrapper, precompiles) and this test. Each number has a ceiling a little above today's,
/// so a change that makes a path dearer fails here.
/// Run with `FOUNDRY_PROFILE=steps forge test -vvvv` to see the counts (the `steps` event).
contract StepProfileTest is AssetModelBase {
    event steps(string all);
    string internal out;

    function _flush() internal {
        emit steps(out);
    }


    IDebugVm internal constant DVM = IDebugVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal tokenCounter;
    uint256 internal constant MINT_OPEN_CEILING = 950;
    uint256 internal constant MINT_REFUSED_CEILING = 520;

    function _owner() internal view override returns (address) {
        return address(this);
    }

    function _name(uint256 n) internal pure returns (string memory) {
        bytes memory b = new bytes(n);
        bytes memory src = "Interoperable Dollar Stablecoin Wrapped";
        for (uint256 i = 0; i < n; i++) {
            b[i] = src[i % src.length];
        }
        // A name never ends in a space (the blank-text rule).
        if (n != 0 && b[n - 1] == " ") b[n - 1] = "x";
        return string(b);
    }

    function _report(string memory label, IDebugVm.DebugStep[] memory s, uint256 ceiling) internal {
        uint256 f;
        uint256 a;
        uint256 bk;
        for (uint256 i = 0; i < s.length; i++) {
            address c = s[i].contractAddr;
            if (c == address(factory)) f++;
            else if (c == address(book)) bk++;
            else if (_isAdapter(c)) a++;
        }
        require(f + a + bk <= ceiling, string.concat(label, " ran more steps than its ceiling: ", vm.toString(f + a + bk)));
        out = string.concat(out, label, ": factory ", vm.toString(f), " adapter ", vm.toString(a), " book ", vm.toString(bk), " TOTAL ", vm.toString(f + a + bk), " | ");
    }

    mapping(address => bool) internal adapters;

    function _isAdapter(address c) internal view returns (bool) {
        return adapters[c];
    }

    function _token() internal returns (address) {
        return address(uint160(0x7000 + (++tokenCounter)));
    }

    function _prepared(string memory n, string memory sym, uint8 d, uint256 salt) internal returns (address ad) {
        ad = factory.prepare(n, sym, d, d < 9 ? d : 9, bytes32(salt));
        adapters[ad] = true;
    }

    function _metadataFor(uint256 nameLen, uint256 symLen, string memory label) internal {
        uint256 ceiling = 4200;
        address token = _token();
        string memory n = _name(nameLen);
        string memory sy = string(abi.encodePacked(_name(symLen)));
        address ad = _prepared(n, sy, 6, tokenCounter + 100);
        factory.finish(NET, token, ad, n, sy, 6, 6, false);
        _doMetadata(token, label, ceiling);
    }

    // The one line that differs between the old and the new factory's ABI.
    function _doMetadata(address token, string memory label, uint256 ceiling) internal {
        (bytes32 acct, uint8 bump) = _metaOf(SplAdapter(factory.adapterOf(_key(token))).mintId());
        DVM.startDebugTraceRecording();
        factory.metadata(NET, token, acct, bump);
        IDebugVm.DebugStep[] memory s = DVM.stopAndReturnDebugTraceRecording();
        _report(label, s, ceiling);
    }

    function test_metadataSteps() public {
        // uriBase as on a real chain (empty in most tests).
        factory.setUriBase("https://example.invalid/t/");
        _metadataFor(3, 3, "metadata name3 sym3");
        _metadataFor(4, 4, "metadata name4 sym4");
        _metadataFor(20, 4, "metadata name20 sym4");
        _metadataFor(25, 5, "metadata name25 sym5");
        _metadataFor(32, 10, "metadata name32 sym10");
        _flush();
    }

    /// @dev The test-chain shape: the chain's own 55-byte `uri` base (the test chain's is 55 bytes: the harness above uses 26), `metadataEth`
    /// (Ether, 5 and 3 bytes) and a GHO-like ERC-20 (9 / 3 bytes). These are the calls the Safe path of the checklist makes.
    function test_metadataHadrianShape() public {
        factory.setUriBase("https://example.invalid/agglayer/hadrian/spl-adapter/0x");
        require(bytes("https://example.invalid/agglayer/hadrian/spl-adapter/0x").length == 55, "uri base is not 55 bytes");
        _metadataFor(9, 3, "metadata GHO-like name9 sym3, uri 55");
        address eth = _prepared("Ether", "ETH", 18, 4242);
        factory.finishEth(eth);
        (bytes32 acct, uint8 bump) = _metaOf(SplAdapter(eth).mintId());
        DVM.startDebugTraceRecording();
        factory.metadataEth(acct, bump);
        _report("metadataEth Ether/ETH, uri 55", DVM.stopAndReturnDebugTraceRecording(), 4200);
        _flush();
    }

    function test_finishSteps() public {
        string memory n = _name(4);
        string memory sy = _name(4);
        address token = _token();
        address ad = _prepared(n, sy, 6, 900);
        DVM.startDebugTraceRecording();
        factory.finish(NET, token, ad, n, sy, 6, 6, false);
        _report("finish owner cutover=false (no old mapping)", DVM.stopAndReturnDebugTraceRecording(), 9100);

        token = _token();
        _claimed(token);
        ad = _prepared(n, sy, 6, 901);
        DVM.startDebugTraceRecording();
        factory.finish(NET, token, ad, n, sy, 6, 6, true);
        _report("finish owner cutover=true (old default mapped)", DVM.stopAndReturnDebugTraceRecording(), 9300);

        token = _token();
        _claimed(token);
        ad = _prepared(n, sy, 6, 902);
        DVM.startDebugTraceRecording();
        factory.finish(NET, token, ad, n, sy, 6, 6, false);
        _report("finish owner cutover=false (old default mapped, zero supply)", DVM.stopAndReturnDebugTraceRecording(), 9300);
        _flush();
    }

    function test_prepareSteps() public {
        DVM.startDebugTraceRecording();
        address ad = factory.prepare(_name(4), _name(4), 6, 6, bytes32(uint256(77)));
        adapters[ad] = true;
        _report("prepare name4", DVM.stopAndReturnDebugTraceRecording(), 3300);
        DVM.startDebugTraceRecording();
        ad = factory.prepare(_name(20), _name(4), 6, 6, bytes32(uint256(78)));
        adapters[ad] = true;
        _report("prepare name20", DVM.stopAndReturnDebugTraceRecording(), 3300);
        DVM.startDebugTraceRecording();
        ad = factory.prepare("Gho Token", "GHO", 18, 9, bytes32(uint256(80)));
        adapters[ad] = true;
        _report("prepare GHO-like name9 sym3", DVM.stopAndReturnDebugTraceRecording(), 3300);
        _flush();
    }


    /// @dev The bridge's claim into an adapter: `mint` asks the book's `checkRoute` for the adapter's own origin key. The open row is
    /// the cost of a claim, the refused row is what a claim runs before the revert. The mocks (bridge, wrapper, SPL) are not counted.
    function test_mintSteps() public {
        address token = _token();
        address ad = _prepared("Tether USD", "USDT", 6, 950);
        factory.finish(NET, token, ad, "Tether USD", "USDT", 6, 6, false);
        bridge.claimAsset(NET, token, address(0xA11CE), 1_000_000); // the first claim creates the user's token account

        DVM.startDebugTraceRecording();
        bridge.claimAsset(NET, token, address(0xA11CE), 1_000_000);
        _report("mint open route (user, with the book check)", DVM.stopAndReturnDebugTraceRecording(), MINT_OPEN_CEILING);

        book.refuseOrigin(NET, token, bytes32(0), "r", "u");
        bytes memory reason;
        DVM.startDebugTraceRecording();
        try bridge.claimAsset(NET, token, address(0xA11CE), 1_000_000) {
            revert("a refused claim minted");
        } catch (bytes memory r) {
            reason = r;
        }
        IDebugVm.DebugStep[] memory trace = DVM.stopAndReturnDebugTraceRecording();
        // Only the book's refusal counts as the refused row: any other revert would record a step count for the wrong path.
        // (Checked after the recording stops, so the check's own steps are not counted.)
        require(
            keccak256(reason)
                == keccak256(abi.encodeWithSelector(AssetBook.RouteNotOpen.selector, IAssetBook.RouteKind.NotCarried)),
            "the claim reverted, but not with RouteNotOpen(NotCarried)"
        );
        _report("mint refused route (the claim reverts)", trace, MINT_REFUSED_CEILING);
        _flush();
    }
}
