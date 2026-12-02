// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

import {IBridgedAsset} from "../../src/interfaces/IBridgedAsset.sol";

/// @dev A double of the sovereign-chain bridge, written fresh from its public behaviour: the
/// bridge-manager gate, the token mappings, the mint on a claim, the burn on a send, the leaf metadata
/// and the amount it books. No code of the real bridge is copied.
contract BridgeMock {
    uint32 public networkID = 1;
    address public bridgeManager;
    mapping(bytes32 => address) public tokenInfoToWrappedToken;
    mapping(address => uint32) public originNetworkOf;
    mapping(address => address) public originTokenOf;
    mapping(address => bool) public wrappedAddressIsNotMintable;
    mapping(bytes32 => address) internal _proxyOverride;
    address public WETHToken;
    bool public wethNotMintable;

    /// @dev What the bridge has booked per token: the full amount of each claim and each send.
    mapping(bytes32 => uint256) public localBalance;

    // The last exit leaf.
    bytes public lastLeafMetadata;
    uint32 public lastLeafOriginNetwork;
    address public lastLeafOriginToken;
    uint256 public lastLeafAmount;

    // Calls the owner's pass-throughs forward.
    address public lastRemoved;
    uint256 public deployRemapCalls;
    uint32 public lastRemapNetwork;
    address public lastRemapToken;
    bool public lastRemapNotMintable;

    error OnlyBridgeManager();
    error TokenAlreadyMapped();
    error InvalidZeroAddress();
    error OriginNetworkInvalid();
    error TokenNotRemapped();
    error TokenNotMapped();
    error TokenAlreadyUpdated();
    error MessageFailed();

    modifier onlyBridgeManager() {
        if (msg.sender != bridgeManager) revert OnlyBridgeManager();
        _;
    }

    /// @dev Another chain's bridge: the factory's `isHome` reads it.
    function setNetworkID(uint32 id) external {
        networkID = id;
    }

    function initManager(address manager) external {
        require(bridgeManager == address(0), "set");
        bridgeManager = manager;
    }

    function key(uint32 network, address token) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(network, token));
    }

    /// @dev Where the default ERC-20 for the pair would be built.
    function computeTokenProxyAddress(uint32 network, address token) public view returns (address) {
        address o = _proxyOverride[key(network, token)];
        if (o != address(0)) return o;
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), key(network, token))))));
    }

    /// @dev A claim before any setup has built the default ERC-20: `token` stands in for it.
    function installDefault(uint32 network, address token, address defaultToken) external {
        _proxyOverride[key(network, token)] = defaultToken;
        tokenInfoToWrappedToken[key(network, token)] = defaultToken;
        originNetworkOf[defaultToken] = network;
        originTokenOf[defaultToken] = token;
    }

    function setMultipleSovereignTokenAddress(
        uint32[] memory networks,
        address[] memory tokens,
        address[] memory sovereign,
        bool[] memory isNotMintable
    ) external onlyBridgeManager {
        require(networks.length == tokens.length && tokens.length == sovereign.length, "length");
        require(sovereign.length == isNotMintable.length, "length");
        for (uint256 i = 0; i < tokens.length; i++) {
            if (tokens[i] == address(0) || sovereign[i] == address(0)) revert InvalidZeroAddress();
            if (networks[i] == networkID) revert OriginNetworkInvalid();
            if (originTokenOf[sovereign[i]] != address(0)) revert TokenAlreadyMapped();
            tokenInfoToWrappedToken[key(networks[i], tokens[i])] = sovereign[i];
            originNetworkOf[sovereign[i]] = networks[i];
            originTokenOf[sovereign[i]] = tokens[i];
            wrappedAddressIsNotMintable[sovereign[i]] = isNotMintable[i];
        }
    }

    function removeLegacySovereignTokenAddress(address legacy) external onlyBridgeManager {
        bytes32 k = key(originNetworkOf[legacy], originTokenOf[legacy]);
        if (tokenInfoToWrappedToken[k] == address(0) || tokenInfoToWrappedToken[k] == legacy) {
            revert TokenNotRemapped();
        }
        delete originTokenOf[legacy];
        delete originNetworkOf[legacy];
        lastRemoved = legacy;
    }

    function setSovereignWETHAddress(address weth, bool isNotMintable) external onlyBridgeManager {
        WETHToken = weth;
        wethNotMintable = isNotMintable;
    }

    function deployWrappedTokenAndRemap(uint32 network, address token, bool isNotMintable) external onlyBridgeManager {
        deployRemapCalls += 1;
        lastRemapNetwork = network;
        lastRemapToken = token;
        lastRemapNotMintable = isNotMintable;
    }

    function setBridgeManager(address manager) external onlyBridgeManager {
        if (manager == address(0)) revert InvalidZeroAddress();
        bridgeManager = manager;
    }

    // ----- the two paths that reach the token -----

    /// @dev A claim: the bridge books the full amount, then mints on the mapped token.
    function claimAsset(uint32 network, address token, address to, uint256 amount) external {
        bytes32 k = key(network, token);
        localBalance[k] += amount;
        IBridgedAsset(tokenInfoToWrappedToken[k]).mint(to, amount);
    }

    /// @dev A message claim with ETH value on a chain whose gas token is a placeholder: the bridge mints
    /// the value as its WETH to the receiver, then calls the receiver's `onMessageReceived` (it reverts if
    /// that fails). Without a WETH set the double has nothing to mint.
    function claimMessage(address destination, uint256 amount) external {
        require(WETHToken != address(0), "no WETH");
        IBridgedAsset(WETHToken).mint(destination, amount);
        (bool ok,) =
            destination.call(abi.encodeWithSignature("onMessageReceived(address,uint32,bytes)", address(0), 0, ""));
        if (!ok) revert MessageFailed();
    }

    /// @dev The holder of a legacy token for a pair (an earlier default ERC-20, or an earlier adapter)
    /// moves `amount` to the token the pair maps to now: burn the legacy token for the caller, mint the
    /// current one to the caller, in the bridge's order.
    function migrateLegacyToken(address legacy, uint256 amount) external {
        address origin = originTokenOf[legacy];
        if (origin == address(0)) revert TokenNotMapped();
        address current = tokenInfoToWrappedToken[key(originNetworkOf[legacy], origin)];
        if (current == legacy) revert TokenAlreadyUpdated();
        IBridgedAsset(legacy).burn(msg.sender, amount);
        IBridgedAsset(current).mint(msg.sender, amount);
    }

    /// @dev A send of `amount` of `token` by the caller: burn, book, and build the leaf.
    function bridgeAsset(address token, uint256 amount) external {
        uint32 network = originNetworkOf[token];
        address origin = originTokenOf[token];
        require(origin != address(0), "not a mapped token");
        IBridgedAsset(token).burn(msg.sender, amount);
        localBalance[key(network, origin)] -= amount;
        lastLeafMetadata = getTokenMetadata(token);
        lastLeafOriginNetwork = network;
        lastLeafOriginToken = origin;
        lastLeafAmount = amount;
    }

    /// @dev What the real bridge puts in an asset leaf: abi.encode(name, symbol, decimals), read from
    /// the token being sent.
    function getTokenMetadata(address token) public view returns (bytes memory) {
        (, bytes memory n) = token.staticcall(abi.encodeWithSignature("name()"));
        (, bytes memory s) = token.staticcall(abi.encodeWithSignature("symbol()"));
        (, bytes memory d) = token.staticcall(abi.encodeWithSignature("decimals()"));
        return abi.encode(abi.decode(n, (string)), abi.decode(s, (string)), abi.decode(d, (uint8)));
    }
}

/// @dev A stand-in for the default ERC-20 the bridge builds on a claim from the verified leaf.
contract DefaultErc20Mock {
    string public name;
    string public symbol;
    uint8 public decimals;
    /// @dev What a holder of the default ERC-20 has. The real one is bridge-minted and bridge-burned; the
    /// double lets a test give and take balances without a caller check.
    mapping(address => uint256) public balanceOf;
    uint256 public totalSupply;

    function mint(address to, uint256 value) external {
        balanceOf[to] += value;
        totalSupply += value;
    }

    function burn(address from, uint256 value) external {
        require(balanceOf[from] >= value, "insufficient legacy balance");
        balanceOf[from] -= value;
        totalSupply -= value;
    }

    constructor(string memory n, string memory s, uint8 d) {
        name = n;
        symbol = s;
        decimals = d;
    }
}
