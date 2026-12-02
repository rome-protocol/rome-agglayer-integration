// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../LICENSE.
pragma solidity 0.8.28;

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
} from "./interfaces/IMintReader.sol";
import {ICpiAccounts, CPI_PROGRAM} from "./interfaces/IRomeSpl.sol";
import {MplMetadata} from "./MplMetadata.sol";

/// @notice Reads a Solana mint's raw bytes through the CPI precompile and classes it; fails closed.
/// @dev No owner, no state. An unknown extension, a bad length or an unwalked byte gives
/// "Solana and Rome only" (or a gas refusal).
contract MintReader is IMintReader {
    /// @dev The Token program, TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA.
    bytes32 internal constant CLASSIC_PROGRAM = 0x06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9;
    /// @dev Token-2022, TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb.
    bytes32 internal constant PROGRAM_2022 = 0x06ddf6e1ee758fde18425dbce46ccddab61afc4d83b90d27febdf928d8a18bfc;

    uint256 internal constant MINT_LEN = 82;
    /// @dev Token-2022 pads a mint with extensions to this length; the account type follows.
    uint256 internal constant BASE_ACCOUNT_LEN = 165;
    uint256 internal constant ACCOUNT_TYPE_MINT = 1;

    // Extension types (spl-token-2022 `ExtensionType`).
    uint256 internal constant T_TRANSFER_FEE_CONFIG = 1;
    uint256 internal constant T_MINT_CLOSE_AUTHORITY = 3;
    uint256 internal constant T_CONFIDENTIAL_TRANSFER_MINT = 4;
    uint256 internal constant T_DEFAULT_ACCOUNT_STATE = 6;
    uint256 internal constant T_NON_TRANSFERABLE = 9;
    uint256 internal constant T_INTEREST_BEARING = 10;
    uint256 internal constant T_PERMANENT_DELEGATE = 12;
    uint256 internal constant T_TRANSFER_HOOK = 14;
    uint256 internal constant T_CONFIDENTIAL_TRANSFER_FEE_CONFIG = 16;
    uint256 internal constant T_METADATA_POINTER = 18;
    uint256 internal constant T_TOKEN_METADATA = 19;
    uint256 internal constant T_GROUP_POINTER = 20;
    uint256 internal constant T_TOKEN_GROUP = 21;
    uint256 internal constant T_GROUP_MEMBER_POINTER = 22;
    uint256 internal constant T_TOKEN_GROUP_MEMBER = 23;
    uint256 internal constant T_CONFIDENTIAL_MINT_BURN = 24;
    uint256 internal constant T_SCALED_UI_AMOUNT = 25;
    uint256 internal constant T_PAUSABLE_CONFIG = 26;
    uint256 internal constant T_PERMISSIONED_BURN = 28;

    uint32 internal constant CONFIDENTIAL_MASK = uint32(
        (uint256(1) << T_CONFIDENTIAL_TRANSFER_MINT) | (uint256(1) << T_CONFIDENTIAL_TRANSFER_FEE_CONFIG)
            | (uint256(1) << T_CONFIDENTIAL_MINT_BURN)
    );

    uint256 internal constant MPL_KEY_METADATA_V1 = 4;
    uint256 internal constant MPL_NAME_MAX = 32;
    uint256 internal constant MPL_SYMBOL_MAX = 10;
    /// @dev Token-2022 appends two zero bytes to a mint of exactly this length.
    uint256 internal constant MULTISIG_LEN = 355;

    function read(bytes32 mint) external view returns (MintInfo memory info) {
        (bool ok, bytes32 owner, bytes memory data) = _fetch(mint);
        if (!ok) {
            info.status = Reason.Unreadable;
            return info;
        }
        return parse(owner, data);
    }

    function classOf(bytes32 mint) external view returns (MintClass, Reason) {
        (bool ok, bytes32 owner, bytes memory data) = _fetch(mint);
        if (!ok) return (MintClass.SolanaAndRomeOnly, Reason.Unreadable);
        return classify(parse(owner, data));
    }

    function inspect(bytes32 mint)
        external
        view
        returns (MintInfo memory info, MintClass cls, Reason reason, MintName memory name)
    {
        (bool ok, bytes32 owner, bytes memory data) = _fetch(mint);
        if (!ok) {
            info.status = Reason.Unreadable;
            return (info, MintClass.SolanaAndRomeOnly, Reason.Unreadable, name);
        }
        info = parse(owner, data);
        (cls, reason) = classify(info);
        name = _name(mint, info, data);
    }

    function gasVerdict(bytes32 mint) external view returns (bool ok, GasRefusal refusal, uint8 stopOnly) {
        (bool read_, bytes32 owner, bytes memory data) = _fetch(mint);
        if (!read_) return (false, GasRefusal.Unreadable, 0);
        return gasCheck(parse(owner, data));
    }

    function parse(bytes32 owner, bytes memory d) public pure returns (MintInfo memory m) {
        if (owner == PROGRAM_2022) {
            m.token2022 = true;
            m.flags = FLAG_TOKEN_2022;
        } else if (owner != CLASSIC_PROGRAM) {
            m.status = Reason.WrongOwner;
            return m;
        }
        uint256 n = d.length;
        if (n < MINT_LEN) {
            m.status = Reason.NotInitialized;
            return m;
        }
        if (uint8(d[45]) == 0) {
            m.status = Reason.NotInitialized;
            return m;
        }
        if (uint8(d[45]) != 1 || (!m.token2022 && n != MINT_LEN) || (m.token2022 && n > MINT_LEN && n < 166)) {
            m.status = Reason.BadLayout;
            return m;
        }
        bool okAuthority;
        (okAuthority, m.mintAuthority) = _coption(d, 0);
        bool okFreeze;
        (okFreeze, m.freezeAuthority) = _coption(d, 46);
        if (!okAuthority || !okFreeze) {
            m.status = Reason.BadLayout;
            return m;
        }
        m.supply = _u64(d, 36);
        m.decimals = uint8(d[44]);
        if (m.freezeAuthority != bytes32(0)) m.flags |= FLAG_FREEZE;

        if (m.token2022 && n > MINT_LEN) {
            if (
                _anyNonZero(d, MINT_LEN, BASE_ACCOUNT_LEN - MINT_LEN) || uint8(d[BASE_ACCOUNT_LEN]) != ACCOUNT_TYPE_MINT
            ) {
                m.status = Reason.BadLayout;
                return m;
            }
            _walk(m, d);
        }
    }

    /// @dev Walks every entry from byte 166; an unplaceable entry or a leftover byte sets `status`.
    function _walk(MintInfo memory m, bytes memory d) private pure {
        uint256 off = BASE_ACCOUNT_LEN + 1;
        uint256 n = d.length;
        uint32 seen;
        while (off < n) {
            if (off == MULTISIG_LEN && n == MULTISIG_LEN + 2 && d[off] == 0 && d[off + 1] == 0) break;
            if (n - off < 4) {
                m.status = Reason.BadLayout;
                return;
            }
            uint256 t = _u16(d, off);
            uint256 len = _u16(d, off + 2);
            off += 4;
            if (n - off < len || t == 0) {
                m.status = Reason.BadLayout;
                return;
            }
            if (t >= 32) {
                m.status = Reason.UnknownExtension;
                return;
            }
            if (seen & uint32(uint256(1) << t) != 0) {
                m.status = Reason.BadLayout;
                return;
            }
            seen |= uint32(uint256(1) << t);
            Reason r = _ext(m, d, t, off, len);
            if (r != Reason.None) {
                m.status = r;
                return;
            }
            off += len;
        }
        m.extensions = seen;
    }

    /// @dev One entry: its exact length where the value is read, then its fields.
    function _ext(MintInfo memory m, bytes memory d, uint256 t, uint256 off, uint256 len)
        private
        pure
        returns (Reason)
    {
        if (t == T_TRANSFER_FEE_CONFIG) {
            if (len != 108) return Reason.BadLayout;
            m.feeAuthority = _b32(d, off);
            m.feeWithdrawAuthority = _b32(d, off + 32);
            m.feeMaxOlder = _u64(d, off + 80);
            m.feeBpsOlder = uint16(_u16(d, off + 88));
            m.feeMaxNewer = _u64(d, off + 98);
            m.feeBpsNewer = uint16(_u16(d, off + 106));
            m.flags |= FLAG_TRANSFER_FEE;
        } else if (t == T_MINT_CLOSE_AUTHORITY) {
            if (len != 32) return Reason.BadLayout;
            m.closeAuthority = _b32(d, off);
        } else if (t == T_DEFAULT_ACCOUNT_STATE) {
            if (len != 1) return Reason.BadLayout;
            uint8 s = uint8(d[off]);
            if (s != 1 && s != 2) return Reason.BadLayout;
            m.defaultState = s;
        } else if (t == T_NON_TRANSFERABLE) {
            if (len != 0) return Reason.BadLayout;
        } else if (t == T_PERMANENT_DELEGATE) {
            if (len != 32) return Reason.BadLayout;
            m.permanentDelegate = _b32(d, off);
        } else if (t == T_TRANSFER_HOOK) {
            if (len != 64) return Reason.BadLayout;
            m.hookAuthority = _b32(d, off);
            m.hookProgram = _b32(d, off + 32);
            if (m.hookAuthority == bytes32(0) && m.hookProgram == bytes32(0)) m.flags |= FLAG_INERT_HOOK;
        } else if (t == T_METADATA_POINTER) {
            if (len != 64) return Reason.BadLayout;
            m.metadataAddress = _b32(d, off + 32);
        } else if (t == T_TOKEN_METADATA) {
            if (!_metadataFits(d, off, len)) return Reason.BadLayout;
            m.metadataOffset = uint32(off);
            m.metadataLength = uint32(len);
        } else if (t == T_PAUSABLE_CONFIG) {
            if (len != 33) return Reason.BadLayout;
            m.pauseAuthority = _b32(d, off);
            uint8 p = uint8(d[off + 32]);
            if (p > 1) return Reason.BadLayout;
            m.paused = p == 1;
        } else if (t == T_PERMISSIONED_BURN) {
            if (len != 32) return Reason.BadLayout;
            m.flags |= FLAG_PERMISSIONED_BURN;
        } else if (t == T_GROUP_POINTER || t == T_GROUP_MEMBER_POINTER) {
            if (len != 64) return Reason.BadLayout;
        } else if (t == T_TOKEN_GROUP) {
            if (len != 80) return Reason.BadLayout;
        } else if (t == T_TOKEN_GROUP_MEMBER) {
            if (len != 72) return Reason.BadLayout;
        } else if (
            t != T_CONFIDENTIAL_TRANSFER_MINT && t != T_CONFIDENTIAL_TRANSFER_FEE_CONFIG
                && t != T_CONFIDENTIAL_MINT_BURN && t != T_INTEREST_BEARING && t != T_SCALED_UI_AMOUNT
        ) {
            return _isAccountSide(t) ? Reason.BadLayout : Reason.UnknownExtension;
        }
        return Reason.None;
    }

    /// @dev Types that live on token accounts, never on a mint.
    function _isAccountSide(uint256 t) private pure returns (bool) {
        return t == 2 || t == 5 || t == 7 || t == 8 || t == 11 || t == 13 || t == 15 || t == 17 || t == 27;
    }

    /// @dev The borsh value: authority, mint, name, symbol, uri, pairs. True if it takes `len`.
    function _metadataFits(bytes memory d, uint256 off, uint256 len) private pure returns (bool) {
        uint256 end = off + len;
        if (len < 64 + 12 + 4) return false;
        uint256 p = off + 64;
        for (uint256 s = 0; s < 3; s++) {
            if (end - p < 4) return false;
            uint256 l = _u32(d, p);
            p += 4;
            if (end - p < l) return false;
            p += l;
        }
        if (end - p < 4) return false;
        uint256 pairs = _u32(d, p);
        p += 4;
        for (uint256 i = 0; i < pairs; i++) {
            for (uint256 s = 0; s < 2; s++) {
                if (end - p < 4) return false;
                uint256 l = _u32(d, p);
                p += 4;
                if (end - p < l) return false;
                p += l;
            }
        }
        return p == end;
    }

    function classify(MintInfo memory m) public pure returns (MintClass, Reason) {
        if (m.status != Reason.None) return (MintClass.SolanaAndRomeOnly, m.status);
        uint32 x = m.extensions;
        if (x & uint32(uint256(1) << T_NON_TRANSFERABLE) != 0) return (MintClass.Refused, Reason.NonTransferable);
        if (m.defaultState == 2 && m.freezeAuthority == bytes32(0)) return (MintClass.Refused, Reason.DefaultFrozen);
        // Solana and Rome only: any live or switchable power except a freeze, a permissioned burn, an inert hook or an inert fee.
        if (x & CONFIDENTIAL_MASK != 0) return (MintClass.SolanaAndRomeOnly, Reason.Confidential);
        if (m.closeAuthority != bytes32(0)) return (MintClass.SolanaAndRomeOnly, Reason.CloseAuthority);
        if (m.hookProgram != bytes32(0) || m.hookAuthority != bytes32(0)) {
            return (MintClass.SolanaAndRomeOnly, Reason.TransferHook);
        }
        if (m.defaultState != 0 && m.freezeAuthority != bytes32(0)) {
            return (MintClass.SolanaAndRomeOnly, Reason.DefaultStateWithFreeze);
        }
        // A permanent delegate counts by presence, whatever its current key.
        if (x & uint32(uint256(1) << T_PERMANENT_DELEGATE) != 0) {
            return (MintClass.SolanaAndRomeOnly, Reason.PermanentDelegate);
        }
        if (m.pauseAuthority != bytes32(0) || m.paused) return (MintClass.SolanaAndRomeOnly, Reason.Pausable);
        if (x & uint32(uint256(1) << T_INTEREST_BEARING) != 0) {
            return (MintClass.SolanaAndRomeOnly, Reason.InterestBearing);
        }
        if (x & uint32(uint256(1) << T_SCALED_UI_AMOUNT) != 0) {
            return (MintClass.SolanaAndRomeOnly, Reason.ScaledUiAmount);
        }
        // Rome's program refuses a transfer of a mint with an armed fee: an armed or armable fee stays on Solana and Rome.
        if (
            m.flags & FLAG_TRANSFER_FEE != 0
                && (m.feeBpsOlder != 0 || m.feeBpsNewer != 0 || m.feeAuthority != bytes32(0))
        ) return (MintClass.SolanaAndRomeOnly, Reason.TransferFee);
        return (MintClass.CopiedOut, Reason.None);
    }

    function gasCheck(MintInfo memory m) public pure returns (bool, GasRefusal, uint8 stopOnly) {
        if (m.status != Reason.None) {
            bool layout = m.status == Reason.BadLayout || m.status == Reason.UnknownExtension;
            return (false, layout ? GasRefusal.BadLayout : GasRefusal.Unreadable, 0);
        }
        uint32 x = m.extensions;
        // What it cannot read, what can empty the pool, then what cannot run.
        if (x & CONFIDENTIAL_MASK != 0) return (false, GasRefusal.Confidential, 0);
        if (x & uint32(uint256(1) << T_PERMANENT_DELEGATE) != 0) return (false, GasRefusal.PermanentDelegate, 0);
        if (m.closeAuthority != bytes32(0)) return (false, GasRefusal.CloseAuthority, 0);
        if (x & uint32(uint256(1) << T_NON_TRANSFERABLE) != 0) return (false, GasRefusal.NonTransferable, 0);
        if (m.paused) return (false, GasRefusal.Paused, 0);
        if (m.defaultState == 2) return (false, GasRefusal.DefaultFrozen, 0);
        if (m.feeBpsOlder != 0 || m.feeBpsNewer != 0) return (false, GasRefusal.ArmedFee, 0);
        if (m.hookProgram != bytes32(0)) return (false, GasRefusal.ArmedHook, 0);
        // What can only stop the pool.
        if (m.freezeAuthority != bytes32(0)) stopOnly |= STOP_FREEZE;
        if (m.pauseAuthority != bytes32(0)) stopOnly |= STOP_PAUSE;
        if (m.feeAuthority != bytes32(0)) stopOnly |= STOP_FEE_AUTHORITY;
        if (m.hookAuthority != bytes32(0)) stopOnly |= STOP_HOOK_AUTHORITY;
        return (true, GasRefusal.None, stopOnly);
    }

    /// @dev The mint's own name if its pointer points at the mint, else Metaplex's; another pointer, or the
    /// mint's own entry with no Metaplex name behind a pointer that is not the mint, is not read (`ExternalPointer`).
    function _name(bytes32 mint, MintInfo memory m, bytes memory d) private view returns (MintName memory nm) {
        if (m.status != Reason.None) return nm;
        if (m.metadataAddress == mint) {
            uint256 off = m.metadataOffset;
            // A pointer to itself with no entry, or an entry made for another mint, names nothing.
            if (off == 0 || _b32(d, off + 32) != mint) return nm;
            nm.source = NameSource.Token2022;
            nm.updateAuthority = _b32(d, off);
            uint256 nameLen = _u32(d, off + 64);
            nm.name = string(_slice(d, off + 68, nameLen));
            uint256 symPos = off + 68 + nameLen;
            nm.symbol = string(_slice(d, symPos + 4, _u32(d, symPos)));
            return nm;
        }
        bytes32 pda = MplMetadata.adapterMetadataPda(mint);
        if (m.metadataAddress != bytes32(0) && m.metadataAddress != pda) {
            nm.source = NameSource.ExternalPointer;
            return nm;
        }
        (bool ok, bytes32 owner, bytes memory md) = _fetch(pda);
        // A failed Metaplex read is no evidence: it names nothing and never lowers (`None`).
        if (!ok) return nm;
        nm = _metaplexName(mint, owner, md);
        // The mint's own entry, behind a pointer that is not the mint and with no Metaplex name, is not read.
        uint256 own = m.metadataOffset;
        if (nm.source == NameSource.None && own != 0 && _b32(d, own + 32) == mint) {
            nm.source = NameSource.ExternalPointer;
        }
    }

    function _metaplexName(bytes32 mint, bytes32 owner, bytes memory md) private pure returns (MintName memory nm) {
        if (owner != MplMetadata.PROGRAM || md.length < 69 || uint8(md[0]) != MPL_KEY_METADATA_V1) return nm;
        if (_b32(md, 33) != mint) return nm;
        uint256 rawName = _u32(md, 65);
        if (rawName > MPL_NAME_MAX || md.length - 69 < rawName) return nm;
        uint256 symAt = 69 + rawName;
        if (md.length - symAt < 4) return nm;
        uint256 rawSym = _u32(md, symAt);
        if (rawSym > MPL_SYMBOL_MAX || md.length - symAt - 4 < rawSym) return nm;
        // Metaplex zero-pads a name and a symbol: each ends at its last non-zero byte.
        uint256 l = _trimZeros(md, 69, rawName);
        uint256 sl = _trimZeros(md, symAt + 4, rawSym);
        nm.source = NameSource.Metaplex;
        nm.updateAuthority = _b32(md, 1);
        nm.name = string(_slice(md, 69, l));
        nm.symbol = string(_slice(md, symAt + 4, sl));
    }

    /// @dev One `account_info` read; `ok` is false if the precompile is absent or answers nothing.
    function _fetch(bytes32 account) private view returns (bool ok, bytes32 owner, bytes memory data) {
        if (CPI_PROGRAM.code.length == 0) return (false, 0, "");
        (bool success, bytes memory ret) = CPI_PROGRAM.staticcall(abi.encodeCall(ICpiAccounts.account_info, (account)));
        if (!success || ret.length < 224) return (false, 0, "");
        (, owner,,,, data) = abi.decode(ret, (uint64, bytes32, bool, bool, bool, bytes));
        ok = true;
    }

    /// @dev A COption<Pubkey>: a u32 tag of 0 or 1, then the key.
    function _coption(bytes memory d, uint256 off) private pure returns (bool ok, bytes32 key) {
        uint256 tag = _u32(d, off);
        if (tag == 0) return (true, bytes32(0));
        if (tag != 1) return (false, bytes32(0));
        return (true, _b32(d, off + 4));
    }

    function _u16(bytes memory b, uint256 o) private pure returns (uint256 r) {
        require(b.length >= o + 2, "short");
        assembly ("memory-safe") {
            let w := shr(240, mload(add(add(b, 32), o)))
            r := or(shl(8, and(w, 0xff)), shr(8, w))
        }
    }

    function _u32(bytes memory b, uint256 o) private pure returns (uint256 r) {
        require(b.length >= o + 4, "short");
        assembly ("memory-safe") {
            let w := shr(224, mload(add(add(b, 32), o)))
            r := or(or(shl(24, and(w, 0xff)), shl(8, and(w, 0xff00))), or(and(shr(8, w), 0xff00), shr(24, w)))
        }
    }

    function _u64(bytes memory b, uint256 o) private pure returns (uint64) {
        return uint64(_u32(b, o) | (_u32(b, o + 4) << 32));
    }

    function _b32(bytes memory b, uint256 o) private pure returns (bytes32 r) {
        require(b.length >= o + 32, "short");
        assembly ("memory-safe") {
            r := mload(add(add(b, 32), o))
        }
    }

    /// @dev True when a byte of `b[from:from + len]` is not zero; reads by word.
    function _anyNonZero(bytes memory b, uint256 from, uint256 len) private pure returns (bool bad) {
        require(b.length >= from + len, "short");
        assembly ("memory-safe") {
            let p := add(add(b, 32), from)
            for { let i := 0 } lt(i, len) { i := add(i, 32) } {
                let w := mload(add(p, i))
                let rest := sub(len, i)
                if lt(rest, 32) { w := and(w, not(shr(mul(rest, 8), not(0)))) }
                if w {
                    bad := 1
                    break
                }
            }
        }
    }

    /// @dev `len` less the zero bytes that end `b[from:from + len]`; steps back by word, then by byte.
    function _trimZeros(bytes memory b, uint256 from, uint256 len) private pure returns (uint256 l) {
        require(b.length >= from + len, "short");
        l = len;
        assembly ("memory-safe") {
            let p := add(add(b, 32), from)
            for {} gt(l, 31) { l := sub(l, 32) } {
                if mload(add(p, sub(l, 32))) { break }
            }
            for {} l { l := sub(l, 1) } {
                if byte(0, mload(add(p, sub(l, 1)))) { break }
            }
        }
    }

    /// @dev `b[from:from + len]` copied by word; reverts past the end of `b`.
    function _slice(bytes memory b, uint256 from, uint256 len) private pure returns (bytes memory out) {
        require(b.length >= from + len, "short");
        assembly ("memory-safe") {
            out := mload(0x40)
            mstore(out, len)
            let src := add(add(b, 32), from)
            let dst := add(out, 32)
            for { let i := 0 } lt(i, len) { i := add(i, 32) } { mstore(add(dst, i), mload(add(src, i))) }
            mstore(add(dst, len), 0)
            mstore(0x40, and(add(add(dst, len), 63), not(31)))
        }
    }
}
