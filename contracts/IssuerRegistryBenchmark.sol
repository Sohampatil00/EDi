// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./IssuerRegistry.sol";

// This fixture lets the benchmark compare one transaction with N mapping writes.
contract IssuerRegistryBenchmark is IssuerRegistry {
    constructor(address[3] memory authorities) IssuerRegistry(authorities) {}

    function revokeCredentialsOnChain(bytes32[] calldata credentialIds) external onlyTrusted {
        for (uint256 i = 0; i < credentialIds.length; i++) {
            revoked[msg.sender][credentialIds[i]] = true;
        }
    }
}
