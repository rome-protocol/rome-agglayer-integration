// SPDX-License-Identifier: LicenseRef-Rome-Protocol
// Copyright (c) 2026 Coin Vesting Inc. d/b/a Rome Protocol. All rights reserved. See ../../../LICENSE.
pragma solidity 0.8.28;

/// @dev What the committee double calls on the GER manager (the real contract's own functions, by their names).
interface IGerManagerDouble {
    function acceptGlobalExitRootUpdater() external;
    function transferGlobalExitRootUpdater(address newUpdater) external;
    function insertGlobalExitRoot(bytes32 newRoot) external;
}

/// A DOUBLE of the AggOracle committee, for the tests (it is deployed from its forge artifact by the
/// anvil tests). It has the shape the tools use, written from the committee's public interface and nothing of its source: a constructor that takes the GER
/// manager (never zero), `initialize(owner, members, quorum)` (quorum not zero and not above the members), the owner, the members and the quorum as readable
/// state, the owner's updater hand-over calls, and `proposeGlobalExitRoot`, which votes as the real committee does (AOC L109-177): a vote moves the member's last
/// vote off its old report and onto the new one, and the vote that reaches the quorum deletes the report and inserts the GER into the GER manager (the committee
/// must be its updater) WITHOUT updating the member's last vote (AOC L163-176: "addressToLastProposedGER is not updated in case consolidation happens").
contract TestAggOracleCommittee {
    address public immutable globalExitRootManagerL2Sovereign;
    address public owner;
    uint64 public quorum;
    address[] public aggOracleMembers;
    mapping(address => bytes32) public addressToLastProposedGER;

    struct Report {
        uint64 votes;
        uint64 timestamp;
    }
    mapping(bytes32 => Report) public proposedGERToReport;
    bool private _initialized;

    error GlobalExitRootManagerCannotBeZero();
    error AlreadyInitialized();
    error QuorumCannotBeZero();
    error QuorumCannotBeGreaterThanAggOracleMembers();
    error OnlyOwner();
    error NotOracleMember();
    error InvalidProposedGER();
    error AlreadyVotedForThisGER();

    event Proposed(address indexed member, bytes32 ger);
    event ConsolidatedGlobalExitRoot(bytes32 indexed ger);

    constructor(address globalExitRootManager) {
        if (globalExitRootManager == address(0)) revert GlobalExitRootManagerCannotBeZero();
        globalExitRootManagerL2Sovereign = globalExitRootManager;
        // Like the real implementation, the implementation itself cannot be initialised.
        _initialized = true;
    }

    function initialize(address _owner, address[] calldata members, uint64 _quorum) external {
        if (_initialized) revert AlreadyInitialized();
        _initialized = true;
        if (_quorum == 0) revert QuorumCannotBeZero();
        if (_quorum > members.length) revert QuorumCannotBeGreaterThanAggOracleMembers();
        owner = _owner;
        quorum = _quorum;
        for (uint256 i = 0; i < members.length; i++) {
            aggOracleMembers.push(members[i]);
            addressToLastProposedGER[members[i]] = bytes32(uint256(1));
        }
    }

    function membersCount() external view returns (uint256) {
        return aggOracleMembers.length;
    }

    function proposeGlobalExitRoot(bytes32 ger) external {
        if (ger == bytes32(uint256(1)) || ger == bytes32(0)) revert InvalidProposedGER();
        bytes32 last = addressToLastProposedGER[msg.sender];
        if (last == bytes32(0)) revert NotOracleMember();
        if (last == ger) revert AlreadyVotedForThisGER();
        if (last != bytes32(uint256(1)) && proposedGERToReport[last].votes > 0) proposedGERToReport[last].votes--;
        Report memory r = proposedGERToReport[ger];
        if (r.timestamp == 0) {
            r.timestamp = uint64(block.timestamp);
            r.votes = 1;
        } else {
            r.votes++;
        }
        emit Proposed(msg.sender, ger);
        if (r.votes >= quorum) {
            delete proposedGERToReport[ger];
            IGerManagerDouble(globalExitRootManagerL2Sovereign).insertGlobalExitRoot(ger);
            emit ConsolidatedGlobalExitRoot(ger);
        } else {
            proposedGERToReport[ger] = r;
            addressToLastProposedGER[msg.sender] = ger;
        }
    }

    function transferGlobalExitRootUpdater(address newUpdater) external {
        if (msg.sender != owner) revert OnlyOwner();
        IGerManagerDouble(globalExitRootManagerL2Sovereign).transferGlobalExitRootUpdater(newUpdater);
    }

    function acceptGlobalExitRootUpdater() external {
        if (msg.sender != owner) revert OnlyOwner();
        IGerManagerDouble(globalExitRootManagerL2Sovereign).acceptGlobalExitRootUpdater();
    }
}
