# EDI Group C18 benchmark

In-process Hardhat chain (31337), Node.js v22.23.2, darwin arm64 (Apple M5), local filesystem store.

## Transaction gas

| Operation | Gas used |
| --- | --- |
| Deploy registry | 1128518 |
| Approve issuer (first) | 73718 |
| Approve issuer (threshold reached) | 93575 |
| Set status list CID (first write) | 114654 |
| Revoke one credential on-chain (baseline) | 46580 |

## Revoking 100 credentials

| Revocation method | Transactions | Total gas |
| --- | --- | --- |
| Per-credential mapping | 100 | 4657832 |
| Batched mapping | 1 | 2331799 |
| Batch status list | 1 | 114654 |

Batched mapping uses the benchmark-only contract and writes the same credential IDs to fresh slots in one transaction.

## Status list CID writes

| Status list CID write | Gas used |
| --- | --- |
| First write | 114654 |
| Later update | 43762 |

## Encoded status list size

| Credentials | Revoked (1%) | Encoded bytes |
| --- | --- | --- |
| 1000 | 10 | 117 |
| 10000 | 100 | 333 |
| 100000 | 1000 | 2153 |

Each list has 131,072 bits. Byte counts include the gzip and unpadded base64url multibase encoding.

## Verification latency (original run)

| Status list access | p50 (ms) | p95 (ms) |
| --- | --- | --- |
| Cached by current CID | 1.871 | 2.070 |
| Read and decode every time | 1.914 | 2.031 |

These are the measurements recorded before the batched mapping and later CID write were added. The tables above and the repeat measurements below come from the expanded benchmark.

## Verification latency (repeat run)

| Status list access | p50 (ms) | p95 (ms) |
| --- | --- | --- |
| Cached by current CID | 5.399 | 5.593 |
| Read and decode every time | 5.480 | 5.781 |

100 successful verifications per mode after five warm-ups. Both modes read issuer trust and the current CID from the chain. The fetched mode reads and decodes the file on each verification. The OS may cache disk reads.
