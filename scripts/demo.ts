import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ethers } from 'hardhat';
import { toDid } from '../src/did';
import { present } from '../src/holder';
import { createIssuer, issue } from '../src/issuer';
import { Store } from '../src/statuslist';
import { createVerifier } from '../src/verifier';

async function main() {
  const [a, b, c] = await ethers.getSigners();
  const issuerKey = ethers.Wallet.createRandom().connect(ethers.provider);
  const holderKey = ethers.Wallet.createRandom();
  const holderDid = toDid(holderKey.address);
  const store = new Store();
  // Only the issuer needs chain funds. The holder signs locally.
  await (await a.sendTransaction({ to: issuerKey.address, value: ethers.parseEther('1') })).wait();

  console.log('EDI Group C18\n');
  const registry = await ethers.deployContract('IssuerRegistry', [[a.address, b.address, c.address]]);
  await registry.waitForDeployment();
  console.log(`(1) Deployed the registry at ${await registry.getAddress()}`);

  await (await registry.approveIssuer(issuerKey.address)).wait();
  const afterFirst = await registry.trusted(issuerKey.address);
  assert.equal(afterFirst, false);
  console.log(`(2) Authority 1 approved. Trusted: ${afterFirst}`);
  await (await registry.connect(b).getFunction('approveIssuer')(issuerKey.address)).wait();
  const afterSecond = await registry.trusted(issuerKey.address);
  assert.equal(afterSecond, true);
  console.log(`    Authority 2 approved. Trusted: ${afterSecond}`);

  const claims = { degree: 'B.Tech', branch: 'Computer Engineering', graduationYear: 2026, cgpa: 9.12 };
  const validUntil = new Date(Date.now() + 86_400_000);
  const credential = await issue(issuerKey, holderDid, claims, 0, validUntil);
  // Keep a second credential active so the replay reaches the nonce check after revocation.
  const replayControl = await issue(issuerKey, holderDid, claims, 1, validUntil);
  console.log('(3) Issued a degree credential to the holder');

  const revealNames = ['degree', 'graduationYear'];
  const nonce = randomUUID();
  const proof = await present(credential.vcJwt, credential.disclosures, revealNames, nonce, holderKey);
  const oldProof = await present(replayControl.vcJwt, replayControl.disclosures, revealNames, nonce, holderKey);
  // The verifier gets chain and store access, with no issuer key or issuer server.
  const verifier = createVerifier(registry.connect(ethers.provider), store);
  const result = await verifier.verify(proof, nonce);
  assert.equal(result.reason, 'OK');
  assert.deepEqual(result.revealedClaims, { id: holderDid, degree: claims.degree, graduationYear: claims.graduationYear });
  console.log('(4) Presented degree and graduation year. Verification: OK');
  console.log('    Credential subject seen by the verifier:', JSON.stringify(result.revealedClaims));

  const [header, body, signature] = proof.vcJwt.split('.');
  const edited = { ...JSON.parse(Buffer.from(body, 'base64url').toString()), validUntil: '2099-01-01T00:00:00Z' };
  const tampered = [header, Buffer.from(JSON.stringify(edited)).toString('base64url'), signature].join('.');
  const tamperResult = await verifier.verify({ ...proof, vcJwt: tampered }, nonce);
  assert.equal(tamperResult.reason, 'BAD_SIGNATURE');
  console.log(`(5) Edited the signed expiry date. Verification: ${tamperResult.reason}`);

  const outsider = await issue(ethers.Wallet.createRandom(), holderDid, claims, 0, validUntil);
  const outsiderProof = await present(outsider.vcJwt, outsider.disclosures, revealNames, nonce, holderKey);
  const outsiderResult = await verifier.verify(outsiderProof, nonce);
  assert.equal(outsiderResult.reason, 'UNTRUSTED_ISSUER');
  console.log(`(6) Presented a degree from an unregistered issuer. Verification: ${outsiderResult.reason}`);

  const issuer = createIssuer(issuerKey, registry, store);
  await issuer.revoke(0);
  const revokedResult = await verifier.verify(proof, nonce);
  assert.equal(revokedResult.reason, 'REVOKED');
  console.log(`(7) Revoked the degree and published the new CID. Verification: ${revokedResult.reason}`);

  assert.equal((await verifier.verify(oldProof, nonce)).reason, 'OK');
  const replay = await verifier.verify(oldProof, randomUUID());
  assert.equal(replay.reason, 'BAD_HOLDER_BINDING');
  console.log(`(8) Replayed the active credential's old proof with a fresh nonce. Verification: ${replay.reason}`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
