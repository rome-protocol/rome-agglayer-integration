// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

/// @notice The one reader of a Solana mint's raw bytes, shared by the book's `record`, the gas-mint
/// check and the app. It fails closed: the unknown is "Solana and Rome only" or a gas refusal.
interface IMintReader {
    /// @dev What may be done with a Solana-born mint: carried to other chains (`CopiedOut`), kept
    /// on Solana and Rome (`SolanaAndRomeOnly`), or not carried at all (`Refused`).
    enum MintClass {
        CopiedOut,
        SolanaAndRomeOnly,
        Refused
    }

    /// @dev Why a mint is not "copied out", or why its bytes could not be read.
    enum Reason {
        None,
        Unreadable, // the account could not be read, or it is not there
        WrongOwner, // the owner is neither the Token program nor Token-2022
        NotInitialized, // too short for a mint, or the mint is not initialised
        BadLayout, // a bad length or tag, a repeated or misplaced entry, bytes left unread
        UnknownExtension, // a Token-2022 extension type this reader does not know
        NonTransferable,
        DefaultFrozen, // frozen by default with no freeze authority: no account can ever be thawed
        Confidential, // confidential transfer, transfer fee or mint-burn
        CloseAuthority, // a live mint close authority
        TransferHook, // a hook with a program or an authority
        DefaultStateWithFreeze, // a default state and a freeze authority that can change it
        PermanentDelegate,
        Pausable, // a pause authority, or paused now
        InterestBearing,
        ScaledUiAmount,
        TransferFee // a fee above zero, or an authority that can set one
    }

    /// @dev Where a mint's name came from.
    enum NameSource {
        None, // no name could be read
        Token2022, // the mint's own metadata entry, its pointer pointing at the mint
        Metaplex, // the Metaplex metadata account of the mint
        ExternalPointer // the metadata pointer points at another account: not read
    }

    /// @dev Why a mint is refused as a chain's gas mint.
    enum GasRefusal {
        None,
        Unreadable, // not readable, not a Token or Token-2022 mint, or not initialised
        BadLayout, // a bad length, an unwalked byte, an unknown extension type
        Confidential, // cannot be read
        PermanentDelegate, // can empty the pool
        CloseAuthority, // can close the mint at zero supply and re-create it with other extensions
        NonTransferable,
        Paused, // paused now
        DefaultFrozen, // new accounts, the pool included, start frozen
        ArmedFee, // a transfer fee above zero
        ArmedHook // a hook with a program
    }

    /// @dev What the parser read; zero keys mean none. Meaningful only when `status` is `None`.
    struct MintInfo {
        Reason status; // `None` once the whole account was walked
        bool token2022;
        uint8 decimals;
        uint64 supply;
        bytes32 mintAuthority;
        bytes32 freezeAuthority;
        uint32 extensions; // bit t is set when Token-2022 extension type t is present
        uint32 flags;
        bytes32 closeAuthority;
        bytes32 permanentDelegate;
        bytes32 hookProgram;
        bytes32 hookAuthority;
        bytes32 pauseAuthority;
        bool paused;
        uint8 defaultState; // 0 with no default-state entry, else 1 initialised or 2 frozen
        bytes32 metadataAddress; // the metadata pointer's account, zero when there is no pointer
        bytes32 feeAuthority;
        bytes32 feeWithdrawAuthority;
        uint16 feeBpsOlder;
        uint16 feeBpsNewer;
        uint64 feeMaxOlder;
        uint64 feeMaxNewer;
        uint32 metadataOffset; // where the Token-2022 metadata value starts, 0 if absent
        uint32 metadataLength;
    }

    /// @dev The name `inspect` read and the key that may update it.
    struct MintName {
        NameSource source;
        string name;
        string symbol;
        bytes32 updateAuthority; // zero when none or no name was read
    }

    /// @notice Reads and parses the mint's account. Never reverts for a bad mint: see `status`.
    function read(bytes32 mint) external view returns (MintInfo memory);

    /// @notice The class of a mint, and why it is not copied out.
    function classOf(bytes32 mint) external view returns (MintClass, Reason);

    /// @notice One read of info, class, reason and name (the book's `record` and issuer-route proof).
    function inspect(bytes32 mint)
        external
        view
        returns (MintInfo memory info, MintClass cls, Reason reason, MintName memory name);

    /// @notice Whether the mint can be a chain's gas mint, the refusal if not, and the powers that
    /// can only stop the pool.
    function gasVerdict(bytes32 mint) external view returns (bool ok, GasRefusal refusal, uint8 stopOnly);

    function parse(bytes32 owner, bytes memory data) external pure returns (MintInfo memory);
    function classify(MintInfo memory info) external pure returns (MintClass, Reason);
    function gasCheck(MintInfo memory info) external pure returns (bool ok, GasRefusal refusal, uint8 stopOnly);
}

/// @dev `MintInfo.flags`: what the card shows for a mint that may still be copied out.
uint32 constant FLAG_TOKEN_2022 = 1;
uint32 constant FLAG_FREEZE = 2; // a freeze authority exists
uint32 constant FLAG_TRANSFER_FEE = 4; // a transfer fee config exists
uint32 constant FLAG_INERT_HOOK = 8; // a hook with no program and no authority
uint32 constant FLAG_PERMISSIONED_BURN = 16;

/// @dev `gasVerdict.stopOnly`: powers that can stop a chain's pool but never empty it.
uint8 constant STOP_FREEZE = 1;
uint8 constant STOP_PAUSE = 2;
uint8 constant STOP_FEE_AUTHORITY = 4;
uint8 constant STOP_HOOK_AUTHORITY = 8;
