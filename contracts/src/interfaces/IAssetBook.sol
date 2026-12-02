// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

import {IMintReader} from "./IMintReader.sol";

/// @notice The asset book: routes, canonical forms, one Rome token per mint, issuer routes.
/// @dev It holds the bridge-manager role, so every mapping, remap and removal goes through it.
interface IAssetBook {
    /// @dev A route per EVM origin: `Open` (default), the `Issuer`'s own, or `NotCarried`.
    enum RouteKind {
        Open,
        Issuer,
        NotCarried
    }

    /// @dev How an issuer route was proved: EVM signature, issuer's Solana key, ed25519 hash, or set by a delegated setter.
    enum EvidenceKind {
        None,
        EvmSignature,
        SolanaCaller,
        Ed25519Hash,
        Delegated
    }

    struct Route {
        RouteKind kind;
        uint8 transport; // 0 CCTP, 1 NTT, 2 OFT, 3 the issuer's own
        EvidenceKind evidence;
        uint64 expiry;
        uint64 nonce;
        uint64 setAt;
        bytes32 solanaMint; // `record` refuses this mint
        bytes32 gatewaysHash;
        bytes32 evidenceHash;
        address evmSigner;
        bytes32 solanaSigner;
        string reason;
        string url;
    }

    /// @dev What the issuer signs (EIP-712 domain "Solgate issuer route", version "1").
    struct IssuerStatement {
        uint32 originNetwork;
        uint256 originChainId;
        address originToken;
        bytes32 solanaMint;
        uint8 transport;
        bytes32 gatewaysHash;
        uint64 nonce;
        uint64 expiry;
    }

    struct Evidence {
        EvidenceKind kind;
        address evmSigner; // an account or an ERC-1271 contract
        bytes signature;
        bytes32 solanaSigner;
        bytes32 evidenceHash; // the hash of the off-chain ed25519 statement
    }

    /// @dev A token Rome already made on this chain, whose name stays as it is.
    struct Grandfathered {
        uint32 network;
        bytes32 mint;
        address wrapper;
    }

    struct Config {
        address bridge;
        address mintReader;
        address romeSplFactory; // E1: the first namer, the one the book lists from the start
        address legacySplFactory; // read only for grandfathered mints
        uint32 homeNetwork;
        address timelock; // the owner
        address refuser; // the fast multisig
        address predecessor; // the book this one succeeds, zero for the first
        uint32 gasNetwork; // the bridge's gas key (network, token) as deployed
        address gasToken;
    }

    struct Recorded {
        address wrapper; // the one Rome EVM token of the mint
        IMintReader.MintClass cls;
        uint32 flags;
        uint64 recordedAt;
        bool grandfathered;
        address namer; // the factory that holds the wrapper; zero for a grandfathered one
    }

    function bridge() external view returns (address);
    function romeSplFactory() external view returns (address);
    function legacySplFactory() external view returns (address);
    function homeNetwork() external view returns (uint32);
    /// @notice The canonical adapter of an origin key, zero for none. ETH is network 0, token 0.
    function canonical(bytes32 key) external view returns (address);
    function isHomeChain() external view returns (bool);
    function refuser() external view returns (address);
    function predecessor() external view returns (address);
    function isWriter(address factory) external view returns (bool);

    /// @notice Reverts unless the route of `key` is open and the key is not the gas key.
    function checkRoute(bytes32 key) external view;

    /// @notice `checkRoute`, then the canonical adapter of `key` (zero for none).
    function openCanonical(bytes32 key) external view returns (address);

    /// @notice A writer factory maps `adapter` as canonical; `cutover` retires the old form with
    /// or without supply.
    function map(uint32 originNetwork, address originToken, address adapter, bool cutover) external;

    /// @notice A writer factory sets the bridge's WETH to its ETH adapter (old WETH: no supply).
    function setWeth(address adapter) external;
}
