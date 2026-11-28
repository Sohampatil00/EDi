import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { arch, cpus, platform } from 'node:os';
import { performance } from 'node:perf_hooks';
import { ethers } from 'hardhat';
import { toDid } from '../src/did';
import { present } from '../src/holder';
import { issue } from '../src/issuer';
import { emptyList, encode, setBit, Store } from '../src/statuslist';
import { createVerifier } from '../src/verifier';

function table(headers: string[], rows: (string | number | bigint)[][]): string {
  return [headers, headers.map(() => '---'), ...rows].map(row => `| ${row.join(' | ')} |`).join('\n');
}

async function main() {
  const store = new Store();
  const [a, b, c] = await ethers.getSigners();
  // A public, local-only seed keeps the issuer address and calldata gas reproducible.
  const issuer = new ethers.Wallet(ethers.id('EDI C18 local benchmark issuer'), ethers.provider);
  await (await a.sendTransaction({ to: issuer.address, value: ethers.parseEther('1') })).wait();
  const registry = await ethers.deployContract('IssuerRegistry', [[a.address, b.address, c.address]]);
  const deployment = (await registry.deploymentTransaction()!.wait())!;
  const first = (await (await registry.approveIssuer(issuer.address)).wait())!;
  const second = (await (await registry.connect(b).getFunction('approveIssuer')(issuer.address)).wait())!;
  const writer = registry.connect(issuer);

  const credentialIds = Array.from({ length: 100 }, (_, index) => ethers.id(`credential-${index}`));
  const list = emptyList();
  const baseline: bigint[] = [];
  for (const [index, credentialId] of credentialIds.entries()) {
    const receipt = (await (await writer.getFunction('revokeCredentialOnChain')(credentialId)).wait())!;
    baseline.push(receipt.gasUsed);
    setBit(list, index);
  }
  // Publish the same 100 revocations with one pointer update from an empty CID.
  const cid = await store.put(Buffer.from(encode(list)));
  const pointer = (await (await writer.getFunction('setStatusListCID')(cid)).wait())!;
  // Run the batch against a fresh mapping so both baselines pay for new slots.
  const batchRegistry = await ethers.deployContract('IssuerRegistryBenchmark', [[a.address, b.address, c.address]]);
  await batchRegistry.waitForDeployment();
  await (await batchRegistry.approveIssuer(issuer.address)).wait();
  await (await batchRegistry.connect(b).getFunction('approveIssuer')(issuer.address)).wait();
  const batch = (await (await batchRegistry.connect(issuer).getFunction('revokeCredentialsOnChain')(credentialIds)).wait())!;
  assert.equal(await batchRegistry.revoked(issuer.address, credentialIds.at(-1)), true);

  const gas = table(['Operation', 'Gas used'], [
    ['Deploy registry', deployment.gasUsed],
    ['Approve issuer (first)', first.gasUsed],
    ['Approve issuer (threshold reached)', second.gasUsed],
    ['Set status list CID (first write)', pointer.gasUsed],
    ['Revoke one credential on-chain (baseline)', baseline[0]],
  ]);
  const totals = table(['Revocation method', 'Transactions', 'Total gas'], [
    ['Per-credential mapping', baseline.length, baseline.reduce((sum, gasUsed) => sum + gasUsed, 0n)],
    ['Batched mapping', 1, batch.gasUsed],
    ['Batch status list', 1, pointer.gasUsed],
  ]);

  const sizes = table(['Credentials', 'Revoked (1%)', 'Encoded bytes'], [1_000, 10_000, 100_000].map(count => {
    const sample = emptyList();
    for (let start = 0; start < count; start += 100) {
      // One reproducible, scattered revocation per 100 avoids a compressible run of adjacent bits.
      const offset = createHash('sha256').update(String(start)).digest().readUInt32BE(0) % 100;
      setBit(sample, start + offset);
    }
    return [count, count / 100, Buffer.byteLength(encode(sample))];
  }));

  const holder = ethers.Wallet.createRandom();
  const nonce = randomUUID();
  const claims = { degree: 'B.Tech', branch: 'Computer Engineering', graduationYear: 2026, cgpa: 9.12 };
  const credential = await issue(issuer, toDid(holder.address), claims, 100, new Date(Date.now() + 60_000));
  const proof = await present(credential.vcJwt, credential.disclosures, ['degree', 'graduationYear'], nonce, holder);
  const latencyRows = [];
  for (const cache of [true, false]) {
    const verifier = createVerifier(registry.connect(ethers.provider), store, cache);
    for (let run = 0; run < 5; run++) assert.equal((await verifier.verify(proof, nonce)).reason, 'OK');
    const times: number[] = [];
    for (let run = 0; run < 100; run++) {
      const start = performance.now();
      const result = await verifier.verify(proof, nonce);
      times.push(performance.now() - start);
      assert.equal(result.reason, 'OK');
    }
    times.sort((a, b) => a - b);
    // Nearest-rank percentiles for exactly 100 samples.
    latencyRows.push([cache ? 'Cached by current CID' : 'Read and decode every time', times[49].toFixed(3), times[94].toFixed(3)]);
  }
  const latency = table(['Status list access', 'p50 (ms)', 'p95 (ms)'], latencyRows);
  // Measure a later update with another bit set on the already initialized list.
  setBit(list, credentialIds.length + 1);
  const newCid = await store.put(Buffer.from(encode(list)));
  const update = (await (await writer.getFunction('setStatusListCID')(newCid)).wait())!;
  const cidWrites = table(['Status list CID write', 'Gas used'], [
    ['First write', pointer.gasUsed],
    ['Later update', update.gasUsed],
  ]);

  const markdown = `# EDI Group C18 benchmark

In-process Hardhat chain (31337), Node.js ${process.version}, ${platform()} ${arch()} (${cpus()[0]?.model ?? 'CPU unavailable'}), local filesystem store.

## Transaction gas

${gas}

## Revoking ${credentialIds.length} credentials

${totals}

Batched mapping uses the benchmark-only contract and writes the same credential IDs to fresh slots in one transaction.

## Status list CID writes

${cidWrites}

## Encoded status list size

${sizes}

Each list has 131,072 bits. Byte counts include the gzip and unpadded base64url multibase encoding.

## Verification latency

${latency}

100 successful verifications per mode after five warm-ups. Both modes read issuer trust and the current CID from the chain. The fetched mode reads and decodes the file on each verification. The OS may cache disk reads.
`;
  await writeFile('results.md', markdown);
  console.log(markdown);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
