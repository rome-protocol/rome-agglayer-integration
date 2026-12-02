// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

import {HELPER_PROGRAM, SPL_CACHED, CPI_PROGRAM, SYSTEM_PROGRAM_PRECOMPILE} from "../../src/interfaces/IRomeSpl.sol";
import {MplMetadata} from "../../src/MplMetadata.sol";
import {MplMetadataRef} from "../MplMetadataRef.sol";
import {IAssetBook} from "../../src/interfaces/IAssetBook.sol";
import {RoSymbol} from "../legacy/RoSymbol.sol";

// Doubles for the Rome precompiles and Rome's SPL wrapper. They keep the behaviours the adapter relies
// on: the program's caller rule for a mint (see MockHelper), a contract's balance in the wrapper is an
// escrow ledger, a user's is SPL, SPL mint needs an existing token account. Rome names these functions in snake case.
// forge-lint: disable-start(mixed-case-function)

/// @dev Etched at the Helper precompile address. It models what the adapter relies on from Rome's
/// program, with `msg.sender` standing for `context.caller`: under a plain CALL that is the calling
/// contract; under a DELEGATECALL it is the outer caller (the frame's own msg.sender), which is how the old
/// adapter shape failed. `create_and_init_mint` derives the mint and the payer from that caller, takes the
/// rent from the caller's PDA (funded by `swap_gas_to_lamports`), and refuses an existing mint and a mint
/// address that already holds lamports (`fund`, a system transfer on Solana: the program's CreateAccount
/// fails with AccountAlreadyInUse). The `authority == pda(caller)` check is the double's own assertion that
/// the adapter derives its authority from its own address; the real program may or may not refuse another
/// authority (not confirmed in the pinned Rome EVM build), so no test here proves that rule.
contract MockHelper {
    /// @dev Rent-exempt minimum of an 82-byte mint account: (128 + 82) * 3480 * 2 today.
    uint64 public constant DEFAULT_RENT = 1_461_600;
    /// @dev A test can change the rent (`setRent`), as a change of Solana's rent would. Zero means the
    /// default (the double is etched, so no storage is initialised).
    uint64 internal _rent;

    struct MintInfo {
        address creator;
        uint8 decimals;
        bytes32 authority;
        bool hasFreeze;
        bytes32 freeze;
        bytes32 salt;
        uint64 rentPaid;
    }

    mapping(bytes32 => MintInfo) public mints;
    mapping(bytes32 => bool) public exists;

    /// @dev The decimals of a mint, as a wrapper reads them from the mint account.
    function decimalsOf(bytes32 mint_) external view returns (uint8) {
        return mints[mint_].decimals;
    }

    /// @dev Lamports of each external-authority PDA, by the PDA.
    mapping(bytes32 => uint64) public lamportsOf;
    /// @dev What each caller swapped from gas token, in lamports.
    mapping(address => uint64) public swapped;

    function rent() public view returns (uint64) {
        return _rent == 0 ? DEFAULT_RENT : _rent;
    }

    function setRent(uint64 lamports) external {
        _rent = lamports;
    }

    /// @dev A system transfer to any account on Solana: it makes a predictable mint address hold lamports.
    function fund(bytes32 account, uint64 lamports) external {
        lamportsOf[account] += lamports;
    }

    function pda(address user) public pure returns (bytes32) {
        return keccak256(abi.encode("pda", user));
    }

    function pda_with_salt(address user, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode("pda_with_salt", user, salt));
    }

    function swap_gas_to_lamports(uint64 lamports) external {
        swapped[msg.sender] += lamports;
        lamportsOf[pda(msg.sender)] += lamports;
    }

    /// @dev What the Metaplex program does when it creates an account paid by `caller`'s PDA: the system
    /// CreateAccount takes the rent from it. Only the CPI double calls it (`MockCpi.invoke`).
    function chargeRent(address caller, uint64 lamports) external {
        require(msg.sender == CPI_PROGRAM, "chargeRent(): only the CPI double");
        uint64 held = lamportsOf[pda(caller)];
        require(held >= lamports, "InsufficientFundsForRent");
        // The payer's PDA is a system account with no data: what is left in it must be zero or at least the
        // rent-exempt minimum of an empty account (128 * 5,080 on devnet), else the program fails the
        // transaction with InsufficientFundsForRent (a known failure). So the funding must be exact.
        uint64 left = held - lamports;
        require(left == 0 || left >= 128 * 5_080, "InsufficientFundsForRent");
        lamportsOf[pda(caller)] = left;
    }

    function create_and_init_mint(uint8 decimals, bytes32 authority, bool hasFreeze, bytes32 freeze, bytes32 salt)
        external
    {
        require(
            authority == pda(msg.sender),
            "create_and_init_mint(): mint_authority must be the caller's external-authority PDA"
        );
        bytes32 mint_ = pda_with_salt(msg.sender, salt);
        require(!exists[mint_], "create_and_init_mint(): mint account already exists");
        require(lamportsOf[mint_] == 0, "create_and_init_mint(): account already in use");
        uint64 cost = rent();
        require(lamportsOf[pda(msg.sender)] >= cost, "create_and_init_mint(): payer has too few lamports");
        lamportsOf[pda(msg.sender)] -= cost;
        lamportsOf[mint_] = cost;
        exists[mint_] = true;
        mints[mint_] = MintInfo(msg.sender, decimals, authority, hasFreeze, freeze, salt, cost);
    }
}

/// @dev The metadata account and bump of a mint, as the System precompile double's `find_program_address` gives them: what a caller
/// of the factory's `metadata` passes (any Solana client computes the same two values off chain).
function metadataAccountOf(bytes32 mint) pure returns (bytes32 account, uint8 bump) {
    MockSystemProgram.Seed[] memory seeds = new MockSystemProgram.Seed[](3);
    seeds[0] = MockSystemProgram.Seed(bytes("metadata"));
    seeds[1] = MockSystemProgram.Seed(abi.encodePacked(MplMetadata.PROGRAM));
    seeds[2] = MockSystemProgram.Seed(abi.encodePacked(mint));
    (account, bump) = MockSystemProgram(SYSTEM_PROGRAM_PRECOMPILE).find_program_address(MplMetadata.PROGRAM, seeds);
}

/// @dev Etched at the system program precompile address: `find_program_address` and `create_program_address` are pure
/// derivations. The double derives a stable address from the program, the seeds and the bump (not Solana's curve search): the
/// search's answer is the one of bump 255, and every other bump gives its own different address, except bump 0, which stands for a
/// point on the curve (the real call fails there: no account).
contract MockSystemProgram {
    struct Seed {
        bytes item;
    }

    function find_program_address(bytes32 program, Seed[] memory seeds) external pure returns (bytes32, uint8) {
        return (keccak256(abi.encode("find_program_address", program, seeds)), 255);
    }

    function create_program_address(bytes32 program, Seed[] memory seeds, uint8 bump) external pure returns (bytes32) {
        require(bump != 0, "create_program_address(): the point is on the curve");
        if (bump == 255) return keccak256(abi.encode("find_program_address", program, seeds));
        return keccak256(abi.encode("create_program_address", program, seeds, bump));
    }
}

/// @dev Etched at the CPI precompile address. It stands for the Metaplex Token Metadata program behind it, and
/// accepts only `CreateMetadataAccountV3`: it decodes the instruction data by the borsh layout and refuses
/// anything that does not fit it exactly (a wrong variant, a length that runs off the end, bytes left over),
/// checks the account list against the program's order and rules, charges the rent to the caller's PDA, and
/// records what it made. `msg.sender` stands for the caller of the precompile: under a plain CALL the adapter,
/// whose authority PDA the precompile signs with when the metas list it as a signer.
contract MockCpi {
    /// @dev The program's name limits (`MAX_NAME_LENGTH`, `MAX_SYMBOL_LENGTH`, `MAX_URI_LENGTH`).
    uint256 public constant MAX_NAME = 32;
    uint256 public constant MAX_SYMBOL = 10;
    uint256 public constant MAX_URI = 200;
    /// @dev Devnet's lamports per byte of account storage, rent-exempt (the 128-byte header counts as storage).
    uint64 public constant LAMPORTS_PER_BYTE = 5_080;
    /// @dev What the real program takes from the payer for CreateMetadataAccountV3 (`levy`, `fee.rs`):
    /// the rent of a `MAX_METADATA_LEN` (607) byte account, plus the fixed create fee of 10,000,000 lamports
    /// the deployed Metaplex programs charge (devnet slot 363,279,440, mainnet slot 380,725,176; the rent-based
    /// `get_create_fee` of newer source is not in them). At devnet's price: 3,733,800 + 10,000,000 = 13,733,800.
    uint256 public constant METADATA_BYTES = 607;
    uint64 public constant CREATE_FEE = 10_000_000;
    /// @dev The cost at the default price, the figure the factory ships with.
    uint64 public constant DEFAULT_METADATA_RENT = 13_733_800;
    bytes32 internal constant MPL_PROGRAM = 0x0b7065b1e3d17c45389d527f6b04c3cd58b86c731aa0fdb549b6d1bc03f82946;

    struct Meta {
        address creator;
        bytes32 mint;
        string name;
        string symbol;
        string uri;
        uint16 sellerFeeBasisPoints;
        bool isMutable;
        bytes32 updateAuthority;
        uint64 rentPaid;
    }

    struct AccountMeta {
        bytes32 pubkey;
        bool is_signer;
        bool is_writable;
    }

    uint64 internal _rent;
    /// @dev The metadata account of a mint, by its address.
    mapping(bytes32 => Meta) internal _metas;
    mapping(bytes32 => bool) public exists;
    /// @dev How many invocations the precompile has seen, and the last one's raw inputs.
    uint256 public calls;
    bytes32 public lastProgram;
    bytes public lastData;
    AccountMeta[] internal _lastMetas;
    address public lastCaller;
    /// @dev The whole call data of the last invocation, as the caller sent it.
    bytes public lastCalldata;
    /// @dev The System Program transfers the precompile has made, their total, and a switch that makes the next ones
    /// fail the way the System Program does when the wallet holds too few lamports.
    uint256 public transfers;
    uint256 public transferredLamports;
    bool public failTransfers;

    // ----- account reads: `account_info`, the read side of the precompile (a read, never a CPI) -----

    struct Acct {
        uint64 lamports;
        bytes32 owner;
        bytes data;
    }

    mapping(bytes32 => Acct) internal _accts;
    /// @dev Makes every read revert, as the precompile does when the runtime cannot load the account.
    bool public failReads;

    /// @dev Puts a Solana account in place: its owner program and its data. An account never set is empty, as on Solana:
    /// no lamports, the System Program as owner (the zero key), no data.
    function setAccount(bytes32 key, bytes32 owner_, bytes calldata data) external {
        _accts[key] = Acct(1_000_000, owner_, data);
    }

    function setFailReads(bool fail) external {
        failReads = fail;
    }

    /// @dev Makes the read of one account revert, as the precompile does for an account the transaction does not list.
    mapping(bytes32 => bool) public failKey;

    function setFailRead(bytes32 key, bool fail) external {
        failKey[key] = fail;
    }

    function account_info(bytes32 key) external view returns (uint64, bytes32, bool, bool, bool, bytes memory) {
        require(!failReads && !failKey[key], "account_info reverted");
        Acct storage a = _accts[key];
        // An account anyone pre-funded (`MockHelper.fund`) holds those lamports too, as on Solana.
        uint64 funded = HELPER_PROGRAM.code.length == 0 ? 0 : MockHelper(HELPER_PROGRAM).lamportsOf(key);
        return (a.lamports + funded, a.owner, false, false, false, a.data);
    }

    function setFailTransfers(bool fail) external {
        failTransfers = fail;
    }

    /// @dev The rent-exempt minimum of an account of `bytes_` bytes, at devnet's price per byte.
    function rentOf(uint256 bytes_) public pure returns (uint64) {
        return uint64((128 + bytes_) * LAMPORTS_PER_BYTE);
    }

    /// @dev What a metadata account costs the payer: rent(607) + 10,000,000. `setMetadataRent`
    /// overrides it, to stand for a chain whose price per byte is different.
    function metadataRent() public view returns (uint64) {
        return _rent == 0 ? rentOf(METADATA_BYTES) + CREATE_FEE : _rent;
    }

    function setMetadataRent(uint64 lamports) external {
        _rent = lamports;
    }

    function meta(bytes32 metadataAccount) external view returns (Meta memory) {
        return _metas[metadataAccount];
    }

    function lastMetaCount() external view returns (uint256) {
        return _lastMetas.length;
    }

    function lastMeta(uint256 i) external view returns (AccountMeta memory) {
        return _lastMetas[i];
    }

    function invoke(bytes32 program, AccountMeta[] memory accounts, bytes memory data) external {
        calls += 1;
        lastProgram = program;
        lastData = data;
        lastCaller = msg.sender;
        lastCalldata = msg.data;
        delete _lastMetas;
        for (uint256 i = 0; i < accounts.length; i++) {
            _lastMetas.push(accounts[i]);
        }
        if (program == bytes32(0)) {
            _systemTransfer(accounts, data);
            return;
        }
        require(program == MPL_PROGRAM, "invoke(): not the Token Metadata program");
        MockHelper h = MockHelper(HELPER_PROGRAM);
        bytes32 payerPda = h.pda(msg.sender);
        // The precompile signs only the caller's own authority.
        for (uint256 i = 0; i < accounts.length; i++) {
            require(
                !accounts[i].is_signer || accounts[i].pubkey == payerPda, "invoke(): a signer the caller cannot sign"
            );
        }

        if (data.length > 0 && uint8(data[0]) == 15) {
            _update(accounts, data);
            return;
        }
        // CreateMetadataAccountV3: metadata (w), mint, mint authority (s), payer (s, w), update authority, system.
        require(accounts.length == 6, "invoke(): CreateMetadataAccountV3 takes six accounts");
        bytes32 metadata = accounts[0].pubkey;
        bytes32 mint = accounts[1].pubkey;
        require(accounts[0].is_writable && !accounts[0].is_signer, "invoke(): metadata must be writable, no signer");
        require(!accounts[1].is_writable && !accounts[1].is_signer, "invoke(): mint must be read only");
        require(accounts[2].is_signer, "invoke(): the mint authority must sign");
        require(accounts[3].is_signer && accounts[3].is_writable, "invoke(): the payer must sign and be writable");
        require(accounts[5].pubkey == bytes32(0), "invoke(): the last account is the system program");
        require(
            metadata == keccak256(abi.encode("find_program_address", MPL_PROGRAM, _seeds(mint))),
            "invoke(): not the metadata PDA of the mint"
        );
        require(h.exists(mint), "invoke(): the mint does not exist");
        (,, bytes32 mintAuthority,,,,) = h.mints(mint);
        require(accounts[2].pubkey == mintAuthority, "invoke(): the signer is not the mint's authority");
        require(!exists[metadata], "invoke(): the metadata account already exists");

        Meta memory m = _decode(data);
        m.creator = msg.sender;
        m.mint = mint;
        m.updateAuthority = accounts[4].pubkey;
        require(accounts[3].pubkey == payerPda, "invoke(): the payer is not the caller's PDA");
        // `levy` runs first: one system transfer of the whole rent plus the fixed create fee from the payer to the
        // metadata PDA, whatever the PDA already holds. `create_or_allocate_account_raw` then finds the rent met and
        // takes nothing more, so lamports anyone sent to the address first only add to the account.
        m.rentPaid = metadataRent();
        h.chargeRent(msg.sender, m.rentPaid);
        h.fund(metadata, m.rentPaid);
        exists[metadata] = true;
        _metas[metadata] = m;
    }

    /// @dev How many UpdateMetadataAccountV2 instructions the program has run.
    uint256 public updates;

    /// @dev UpdateMetadataAccountV2: metadata (w), update authority (s). The data is `[15]`, `Some(DataV2)` (name, symbol, uri, seller fee u16,
    /// creators, collection and uses all None), and `None` for the new update authority, the primary sale flag and is_mutable; any byte
    /// left over is refused. The program sets whatever name, symbol and uri it is given, as the real one does for a mutable account.
    function _update(AccountMeta[] memory accounts, bytes memory d) internal {
        require(accounts.length == 2, "invoke(): UpdateMetadataAccountV2 takes two accounts");
        require(accounts[0].is_writable && !accounts[0].is_signer, "invoke(): metadata must be writable, no signer");
        require(accounts[1].is_signer && !accounts[1].is_writable, "invoke(): the update authority must sign");
        Meta storage m = _metas[accounts[0].pubkey];
        require(exists[accounts[0].pubkey], "invoke(): the metadata account does not exist");
        require(m.updateAuthority == accounts[1].pubkey, "invoke(): the signer is not the update authority");
        require(m.isMutable, "invoke(): the metadata is immutable");
        require(d.length > 1 && uint8(d[1]) == 1, "decode(): data must be Some");
        string memory name_;
        string memory symbol_;
        string memory uri_;
        uint256 o = 2;
        (name_, o) = _string(d, o);
        (symbol_, o) = _string(d, o);
        (uri_, o) = _string(d, o);
        require(bytes(name_).length <= MAX_NAME, "decode(): NameTooLong");
        require(bytes(symbol_).length <= MAX_SYMBOL, "decode(): SymbolTooLong");
        require(bytes(uri_).length <= MAX_URI, "decode(): UriTooLong");
        require(d.length >= o + 8, "decode(): the tail is at least eight bytes");
        for (uint256 i = 0; i < 5; i++) {
            require(uint8(d[o + i]) == 0, "decode(): the fee must be zero and creators, collection and uses None");
        }
        o += 5;
        bytes32 newAuthority;
        if (uint8(d[o]) == 1) {
            require(d.length >= o + 35, "decode(): a new update authority is 32 bytes");
            for (uint256 i = 0; i < 32; i++) {
                newAuthority |= bytes32(uint256(uint8(d[o + 1 + i])) << (8 * (31 - i)));
            }
            o += 33;
        } else {
            require(uint8(d[o]) == 0, "decode(): the new update authority must be an Option");
            o += 1;
        }
        require(uint8(d[o]) == 0, "decode(): the primary sale flag must be None");
        o += 1;
        bool setMutable;
        bool newMutable;
        if (uint8(d[o]) == 1) {
            require(d.length == o + 2 && uint8(d[o + 1]) <= 1, "decode(): is_mutable must be a bool");
            setMutable = true;
            newMutable = uint8(d[o + 1]) == 1;
            o += 2;
        } else {
            require(uint8(d[o]) == 0, "decode(): is_mutable must be an Option");
            o += 1;
        }
        require(o == d.length, "decode(): bytes left over");
        m.name = name_;
        m.symbol = symbol_;
        m.uri = uri_;
        if (newAuthority != bytes32(0)) m.updateAuthority = newAuthority;
        if (setMutable) m.isMutable = newMutable;
        updates += 1;
    }

    /// @dev The System Program's Transfer: from (signer, writable), to (writable), and the data `[2, 0, 0, 0]` then the
    /// lamports as a u64 little endian. The wallet signs the outer Solana transaction, so a signer here need not be
    /// the caller's PDA; what the test checks about it is in the factory's own tests.
    function _systemTransfer(AccountMeta[] memory accounts, bytes memory data) internal {
        require(accounts.length == 2, "invoke(): Transfer takes two accounts");
        require(accounts[0].is_signer && accounts[0].is_writable, "invoke(): the sender must sign and be writable");
        require(!accounts[1].is_signer && accounts[1].is_writable, "invoke(): the receiver must be writable, no signer");
        require(data.length == 12, "invoke(): Transfer data is 12 bytes");
        require(
            data[0] == 0x02 && data[1] == 0 && data[2] == 0 && data[3] == 0, "invoke(): not the Transfer instruction"
        );
        uint256 lamports;
        for (uint256 i = 0; i < 8; i++) {
            lamports |= uint256(uint8(data[4 + i])) << (8 * i);
        }
        require(!failTransfers, "invoke(): the wallet has too few lamports");
        transfers += 1;
        transferredLamports += lamports;
    }

    function _seeds(bytes32 mint) internal pure returns (MockSystemProgram.Seed[] memory seeds) {
        seeds = new MockSystemProgram.Seed[](3);
        seeds[0] = MockSystemProgram.Seed(bytes("metadata"));
        seeds[1] = MockSystemProgram.Seed(abi.encodePacked(MPL_PROGRAM));
        seeds[2] = MockSystemProgram.Seed(abi.encodePacked(mint));
    }

    /// @dev The borsh decode of `[33] CreateMetadataAccountArgsV3`: DataV2 {name, symbol, uri, seller fee u16,
    /// creators Option<Vec<Creator>>, collection Option<Collection>, uses Option<Uses>}, is_mutable bool,
    /// collection_details Option<CollectionDetails>. Only the `None` options are accepted, because the
    /// adapter writes nothing else; any byte left over is refused.
    function _decode(bytes memory d) internal pure returns (Meta memory m) {
        uint256 o = 0;
        require(d.length > 0 && uint8(d[0]) == 33, "decode(): not CreateMetadataAccountV3");
        o = 1;
        (m.name, o) = _string(d, o);
        (m.symbol, o) = _string(d, o);
        (m.uri, o) = _string(d, o);
        require(bytes(m.name).length <= MAX_NAME, "decode(): NameTooLong");
        require(bytes(m.symbol).length <= MAX_SYMBOL, "decode(): SymbolTooLong");
        require(bytes(m.uri).length <= MAX_URI, "decode(): UriTooLong");
        require(o + 2 <= d.length, "decode(): short data");
        m.sellerFeeBasisPoints = uint16(uint8(d[o])) | (uint16(uint8(d[o + 1])) << 8);
        o += 2;
        require(o + 5 <= d.length, "decode(): short data");
        require(uint8(d[o]) == 0, "decode(): creators must be None");
        require(uint8(d[o + 1]) == 0, "decode(): collection must be None");
        require(uint8(d[o + 2]) == 0, "decode(): uses must be None");
        require(uint8(d[o + 3]) <= 1, "decode(): is_mutable is not a bool");
        m.isMutable = uint8(d[o + 3]) == 1;
        require(uint8(d[o + 4]) == 0, "decode(): collection details must be None");
        o += 5;
        require(o == d.length, "decode(): bytes left over");
    }

    function _string(bytes memory d, uint256 o) internal pure returns (string memory, uint256) {
        require(o + 4 <= d.length, "decode(): short data");
        uint256 n = uint256(uint8(d[o])) | (uint256(uint8(d[o + 1])) << 8) | (uint256(uint8(d[o + 2])) << 16)
            | (uint256(uint8(d[o + 3])) << 24);
        o += 4;
        require(o + n <= d.length, "decode(): string runs off the end");
        bytes memory out = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            out[i] = d[o + i];
        }
        return (string(out), o + n);
    }
}

/// @dev Etched at the cached SPL precompile address: the SPL ledger.
contract MockSplCached {
    mapping(bytes32 => mapping(address => uint256)) public bal;
    mapping(bytes32 => uint256) public supply;
    mapping(bytes32 => mapping(address => bool)) public hasAccount;
    mapping(bytes32 => address) public lastMinter;
    mapping(bytes32 => uint256) public mintCount;
    /// @dev The SPL delegate of each token account and what is left of its delegation, set by `approve` as the caller's own account.
    mapping(bytes32 => mapping(address => address)) public delegate;
    mapping(bytes32 => mapping(address => uint256)) public delegated;

    function approve(address spender, uint256 amount, bytes32 mint_) external {
        require(hasAccount[mint_][msg.sender], "token account missing");
        delegate[mint_][msg.sender] = spender;
        delegated[mint_][msg.sender] = amount;
    }

    function createAccount(bytes32 mint_, address owner) external {
        hasAccount[mint_][owner] = true;
    }

    function move(bytes32 mint_, address from, address to, uint256 value) external {
        require(hasAccount[mint_][to], "token account missing");
        require(bal[mint_][from] >= value, "insufficient SPL balance");
        bal[mint_][from] -= value;
        bal[mint_][to] += value;
    }

    /// @dev The caller's PDA is the mint authority; the real runtime enforces it. The mock records the
    /// caller so a test can check who minted.
    function mint(address to, uint256 amount, bytes32 mint_) external {
        require(hasAccount[mint_][to], "token account missing");
        bal[mint_][to] += amount;
        supply[mint_] += amount;
        lastMinter[mint_] = msg.sender;
        mintCount[mint_] += 1;
    }
}

/// @dev Rome's cached wrapper, reduced to what the adapter touches, with the same routing: a contract
/// holds an escrow ledger and its SPL sits in the wrapper's own account.
contract MockWrapper {
    MockSplCached internal constant SPL = MockSplCached(SPL_CACHED);

    bytes32 public immutable mint_id;
    uint8 public immutable decimals;
    string public name;
    string public symbol;
    mapping(address => uint256) internal _escrow;
    mapping(address => mapping(address => uint256)) public allowance;
    /// @dev Calls of `ensure_account`, which the adapter makes; `ensure_token_account` is counted apart.
    mapping(address => uint256) public ensureCalls;
    mapping(address => uint256) public ensureTokenAccountCalls;
    /// @dev How many times each account's allowance was spent by `transferFrom`.
    mapping(address => uint256) public pulls;
    /// @dev The sum of every contract's escrow ledger: what the wrapper's own SPL account holds.
    uint256 public escrowTotal;

    constructor(bytes32 mint_, string memory name_, string memory symbol_, uint8 decimals_) {
        mint_id = mint_;
        decimals = decimals_;
        name = name_;
        symbol = symbol_;
        SPL.createAccount(mint_, address(this));
    }

    function totalSupply() external view returns (uint256) {
        return SPL.supply(mint_id);
    }

    function balanceOf(address account) public view returns (uint256) {
        return account.code.length > 0 ? _escrow[account] : SPL.bal(mint_id, account);
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        return true;
    }

    function ensure_token_account(address user) external returns (bytes32) {
        SPL.createAccount(mint_id, user);
        ensureTokenAccountCalls[user] += 1;
        return bytes32(uint256(uint160(user)));
    }

    function ensure_account(address user) external {
        SPL.createAccount(mint_id, user);
        ensureCalls[user] += 1;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _transfer(msg.sender, to, value);
        return true;
    }

    function create_token_account(address user) external returns (bytes32) {
        SPL.createAccount(mint_id, user);
        return bytes32(uint256(uint160(user)));
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= value, "insufficient allowance");
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - value;
        pulls[from] += 1;
        _transfer(from, to, value);
        return true;
    }

    function _transfer(address from, address to, uint256 value) internal {
        bool fromContract = from.code.length > 0;
        bool toContract = to.code.length > 0;
        if (fromContract && toContract) {
            require(_escrow[from] >= value, "insufficient escrow balance");
            _escrow[from] -= value;
            _escrow[to] += value;
            return;
        }
        if (fromContract) require(_escrow[from] >= value, "insufficient escrow balance");
        if (!toContract) SPL.createAccount(mint_id, to);
        SPL.move(mint_id, fromContract ? address(this) : from, toContract ? address(this) : to, value);
        if (fromContract) {
            _escrow[from] -= value;
            escrowTotal -= value;
        }
        if (toContract) {
            _escrow[to] += value;
            escrowTotal += value;
        }
    }
}

/// @dev the wrapper factory, reduced to what the book and factory version 2 touch. It has NO symbol getter
/// and no `add_spl_token_no_metadata`, as the wrapper factory has none. Its authority path takes only the mint's own authority and names the wrapper
/// by the name rule and the plain symbol rule (`MplMetadata`, the library the book checks against; the real differential with the wrapper factory is a separate test). Its
/// metadata path stands in for the wrapper factory's read of a mint's metadata: a test gives the mint's name and symbol with `setMetadata`.
contract MockE1 {
    mapping(bytes32 => address) public token_by_mint;
    mapping(bytes32 => uint8) public wrapper_kind_by_mint;
    mapping(bytes32 => string) internal _metaName;
    mapping(bytes32 => string) internal _metaSymbol;
    bytes32 public grandfatherHash;
    /// @dev How many wrappers each path has made, and the last authority call's origin strings.
    uint256 public byAuthority;
    uint256 public byMetadata;
    string public lastOriginName;
    string public lastOriginSymbol;
    /// @dev What the mock's wrappers were told to cost nothing: a test can make the authority path revert (the wrapper factory's refusal).
    bool public refuseAuthority;
    /// @dev An the wrapper factory of the earlier naming rule: the symbol gets the "ro" prefix and its cut to 8 bytes, so a wrapper it makes differs from
    /// the name and symbol the factory expects.
    bool public oldRoRule;
    /// @dev the wrapper factory as a superset of the factory's strict names: only its own floor (no default-ignorable, hidden-blank or edge-space check),
    /// so it takes the names the factory takes with strict names OFF.
    bool public floorRule;

    /// @dev the wrapper factory of an empty grandfather list, as the suites' books carry; a test with a list sets it with `setGrandfatherHash`.
    constructor() {
        grandfatherHash = keccak256(abi.encode(new IAssetBook.Grandfathered[](0)));
    }

    function setOldRoRule(bool on) external {
        oldRoRule = on;
    }

    function setFloorRule(bool on) external {
        floorRule = on;
    }

    function _name(string memory s) internal view returns (string memory) {
        if (!floorRule) return MplMetadataRef.romeName(s);
        MplMetadata.requireName(s, false);
        return MplMetadata.wrapName(s);
    }

    function _symbol(string memory s) internal view returns (string memory) {
        if (oldRoRule) return RoSymbol.romeSymbol(s);
        if (!floorRule) return MplMetadataRef.romeSymbol(s);
        MplMetadata.requireSymbol(s, false);
        return MplMetadata.wrapSymbol(s);
    }

    function setMetadata(bytes32 mint_, string memory name_, string memory symbol_) external {
        _metaName[mint_] = name_;
        _metaSymbol[mint_] = symbol_;
    }

    function setRefuseAuthority(bool refuse) external {
        refuseAuthority = refuse;
    }

    /// @dev What the wrapper factory's constructor takes from the grandfather list it was made with: the deploy tests set it to the config's hash.
    function setGrandfatherHash(bytes32 h) external {
        grandfatherHash = h;
    }

    function add_spl_token_by_authority(bytes32 mint_, string memory originName, string memory originSymbol)
        external
        returns (address)
    {
        require(!refuseAuthority, "E1: refused");
        MockHelper h = MockHelper(HELPER_PROGRAM);
        (,, bytes32 authority,,,,) = h.mints(mint_);
        require(authority != bytes32(0) && authority == h.pda(msg.sender), "E1: not the mint's authority");
        require(token_by_mint[mint_] == address(0), "E1: AlreadyRegistered");
        byAuthority += 1;
        lastOriginName = originName;
        lastOriginSymbol = originSymbol;
        return _make(mint_, _name(originName), _symbol(originSymbol));
    }

    function add_spl_token_with_metadata(bytes32 mint_) external returns (address) {
        require(token_by_mint[mint_] == address(0), "E1: AlreadyRegistered");
        require(bytes(_metaName[mint_]).length != 0, "E1: NoName");
        byMetadata += 1;
        return _make(mint_, MplMetadataRef.romeName(_metaName[mint_]), MplMetadataRef.romeSymbol(_metaSymbol[mint_]));
    }

    function preview(bytes32 mint_) external view returns (string memory, string memory) {
        require(bytes(_metaName[mint_]).length != 0, "E1: NoName");
        return (MplMetadataRef.romeName(_metaName[mint_]), MplMetadataRef.romeSymbol(_metaSymbol[mint_]));
    }

    /// @dev Registers an arbitrary wrapper and kind for a mint, as a squat, or the live state, would.
    function forceToken(bytes32 mint_, address wrapper_, uint8 kind) external {
        token_by_mint[mint_] = wrapper_;
        wrapper_kind_by_mint[mint_] = kind;
    }

    function _make(bytes32 mint_, string memory name_, string memory symbol_) internal returns (address w) {
        w = address(new MockWrapper(mint_, name_, symbol_, MockHelper(HELPER_PROGRAM).decimalsOf(mint_)));
        token_by_mint[mint_] = w;
        wrapper_kind_by_mint[mint_] = 1;
    }
}

/// @dev Rome's LEGACY ERC20SPLFactory (3.0.0, 9.0.0): one wrapper per mint, a symbol is taken once. Version 1 and the book's
/// grandfathered reads use it; the new factory and the book's other reads never do.
contract MockRomeSplFactory {
    mapping(bytes32 => address) public token_by_symbol_hash;
    mapping(bytes32 => address) public token_by_mint;
    mapping(bytes32 => uint8) public wrapper_kind_by_mint;

    function add_spl_token_no_metadata(bytes32 mint_, string memory name_, string memory symbol_)
        external
        returns (address)
    {
        bytes32 h = keccak256(bytes(symbol_));
        require(token_by_symbol_hash[h] == address(0), "Token with symbol exists");
        require(token_by_mint[mint_] == address(0), "Token exists");
        address w = address(new MockWrapper(mint_, name_, symbol_, MockHelper(HELPER_PROGRAM).decimalsOf(mint_)));
        token_by_symbol_hash[h] = w;
        token_by_mint[mint_] = w;
        wrapper_kind_by_mint[mint_] = 1;
        return w;
    }

    /// @dev Registers an arbitrary wrapper and kind for a mint, as another path into Rome's factory could.
    function forceToken(bytes32 mint_, address wrapper_, uint8 kind) external {
        token_by_mint[mint_] = wrapper_;
        wrapper_kind_by_mint[mint_] = kind;
    }

    /// @dev Takes a symbol, as another token created through Rome's factory would.
    function takeSymbol(string memory symbol_) external {
        token_by_symbol_hash[keccak256(bytes(symbol_))] = address(1);
    }
}

/// @dev What a bridge mapping holds in the verifier's anvil tests (deploy/test/anvil/assetbook.test.ts). An SPL adapter of an older factory has `mintId` and no
/// `book`: this is that shape.
contract MockPreV5Adapter {
    bytes32 public mintId = keccak256("a mint");
}

/// @dev The same with a `book`: a v5 adapter bound to that book (the verifier reads only these two views).
contract MockV5Adapter {
    bytes32 public mintId = keccak256("a mint");
    address public book;

    constructor(address book_) {
        book = book_;
    }
}
// forge-lint: disable-end(mixed-case-function)
