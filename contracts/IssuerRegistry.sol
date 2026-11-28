// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract IssuerRegistry {
    uint256 private immutable threshold;
    mapping(address => bool) private authority;
    mapping(address => bool) public trusted;
    mapping(address => string) private statusListCID;
    mapping(address => mapping(bytes32 => bool)) public revoked;

    // Each trust change opens a new round. Old votes cannot count again.
    mapping(address => uint256) private round;
    mapping(address => uint256) private approvals;
    mapping(address => mapping(address => uint256)) private lastVote;

    event IssuerAdded(address indexed issuer);
    event IssuerRemoved(address indexed issuer);

    constructor(address[3] memory authorities) {
        threshold = 2;
        for (uint256 i = 0; i < authorities.length; i++) {
            address account = authorities[i];
            require(account != address(0) && !authority[account], "Invalid authority");
            authority[account] = true;
        }
    }

    modifier onlyTrusted() {
        require(trusted[msg.sender], "Not trusted");
        _;
    }

    function approveIssuer(address issuer) external {
        vote(issuer, true);
    }

    function approveRemoval(address issuer) external {
        vote(issuer, false);
    }

    function vote(address issuer, bool newTrust) private {
        require(authority[msg.sender], "Not authority");
        require(issuer != address(0) && trusted[issuer] != newTrust, "Invalid trust change");
        uint256 currentRound = round[issuer] + 1; // Zero means no vote recorded.
        require(lastVote[issuer][msg.sender] != currentRound, "Already voted");
        lastVote[issuer][msg.sender] = currentRound;
        if (++approvals[issuer] == threshold) {
            trusted[issuer] = newTrust;
            round[issuer] = currentRound;
            approvals[issuer] = 0;
            // Preserve the latest list so re-admission does not undo revocations.
            if (newTrust) emit IssuerAdded(issuer);
            else emit IssuerRemoved(issuer);
        }
    }

    function setStatusListCID(string calldata cid) external onlyTrusted {
        statusListCID[msg.sender] = cid;
    }

    function getStatusListCID(address issuer) external view returns (string memory) {
        return statusListCID[issuer];
    }

    // The verifier uses the status list. This mapping exists for the gas baseline.
    function revokeCredentialOnChain(bytes32 credId) external onlyTrusted {
        revoked[msg.sender][credId] = true;
    }
}
