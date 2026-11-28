import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { ethers } from 'hardhat';
import { toDid } from '../src/did';
import { present, type Presentation } from '../src/holder';
import { createIssuer, degreeClaimNames, issue } from '../src/issuer';
import { Store } from '../src/statuslist';
import { createVerifier, type Verification } from '../src/verifier';

const degree = { degree: 'B.Tech', branch: 'Computer Engineering', graduationYear: 2026, cgpa: 9.12 };
const expiry = () => new Date(Date.now() + 86_400_000);

class RequestError extends Error {}

async function body(request: IncomingMessage) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 4096) throw new RequestError('Request is too large.');
  }
  try {
    const data = JSON.parse(text);
    if (typeof data?.action === 'string') return data as { action: string; fields?: unknown };
  } catch {}
  throw new RequestError('Invalid request.');
}

async function startDemo() {
  const authorities = await ethers.getSigners();
  const registry = await ethers.deployContract('IssuerRegistry', [authorities.slice(0, 3).map(a => a.address)]);
  await registry.waitForDeployment();
  const registryAddress = await registry.getAddress();
  const issuerKey = ethers.Wallet.createRandom().connect(ethers.provider);
  const holderKey = ethers.Wallet.createRandom();
  const holderDid = toDid(holderKey.address);
  await (await authorities[0].sendTransaction({ to: issuerKey.address, value: ethers.parseEther('1') })).wait();
  const store = new Store();
  const issuer = createIssuer(issuerKey, registry, store);
  const verifier = createVerifier(registry.connect(ethers.provider), store);

  // The local server plays all three roles for the panel. Keys and undisclosed values stay in this process.
  let votes = 0;
  let credential: Awaited<ReturnType<typeof issue>> | undefined;
  let original: { proof: Presentation; nonce: string } | undefined;
  let replayControl: Presentation | undefined;
  let lastCheck: { scenario: string; result: Verification } | undefined;
  let revoked = false;

  return {
    async snapshot() {
      const [trusted, cid] = await Promise.all([registry.trusted(issuerKey.address), registry.getStatusListCID(issuerKey.address)]);
      return { registryAddress, issuerDid: toDid(issuerKey.address), holderDid, votes, trusted, cid,
        issued: Boolean(credential), presented: Boolean(original), revoked, lastCheck };
    },
    async act(action: string, fields?: unknown) {
      if (action === 'approve') {
        if (votes >= 2) throw new RequestError('The issuer already has both approvals.');
        await (await registry.connect(authorities[votes]).getFunction('approveIssuer')(issuerKey.address)).wait();
        votes++;
        return;
      }
      if (action === 'issue') {
        if (!await registry.trusted(issuerKey.address) || credential) throw new RequestError('Approval is required before issuing a new credential.');
        credential = await issue(issuerKey, holderDid, degree, 0, expiry());
        return;
      }
      if (!credential) throw new RequestError('Issue the credential first.');
      if (action === 'verify') {
        if (!Array.isArray(fields) || fields.some(name => !degreeClaimNames.some(field => field === name))) {
          throw new RequestError('Choose valid disclosure fields.');
        }
        const nonce = randomUUID();
        const proof = await present(credential.vcJwt, credential.disclosures, fields, nonce, holderKey);
        const result = await verifier.verify(proof, nonce);
        // Save a proof of an active credential for the replay check after the primary one is revoked.
        if (!replayControl) {
          const control = await issue(issuerKey, holderDid, degree, 1, expiry());
          replayControl = await present(control.vcJwt, control.disclosures, ['degree'], nonce, holderKey);
        }
        original = { proof, nonce };
        lastCheck = { scenario: 'Selected disclosures', result };
        return;
      }
      if (!original || !replayControl) throw new RequestError('Verify a presentation first.');
      const { proof, nonce } = original;
      switch (action) {
        case 'tamper': {
          const [header, data, signature] = proof.vcJwt.split('.');
          const payload = JSON.parse(Buffer.from(data, 'base64url').toString());
          payload.validUntil = '2099-01-01T00:00:00Z';
          const vcJwt = [header, Buffer.from(JSON.stringify(payload)).toString('base64url'), signature].join('.');
          lastCheck = { scenario: 'Edited expiry date', result: await verifier.verify({ ...proof, vcJwt }, nonce) };
          return;
        }
        case 'untrusted': {
          const outsider = await issue(ethers.Wallet.createRandom(), holderDid, degree, 0, expiry());
          const challenge = randomUUID();
          const attempt = await present(outsider.vcJwt, outsider.disclosures, ['degree'], challenge, holderKey);
          lastCheck = { scenario: 'Unregistered issuer', result: await verifier.verify(attempt, challenge) };
          return;
        }
        case 'replay': {
          const oldProof = revoked ? replayControl : proof;
          lastCheck = { scenario: revoked ? 'Replayed active control' : 'Fresh nonce, old proof',
            result: await verifier.verify(oldProof, randomUUID()) };
          return;
        }
        case 'revoke': {
          await issuer.revoke(0);
          revoked = true;
          lastCheck = { scenario: 'Revoked credential', result: await verifier.verify(proof, nonce) };
          return;
        }
        default:
          throw new RequestError('Unknown action.');
      }
    },
  };
}

async function main() {
  const assets = new Map([
    ['/', ['text/html', await readFile(join(__dirname, '../ui/index.html'))]],
    ['/styles.css', ['text/css', await readFile(join(__dirname, '../ui/styles.css'))]],
    ['/app.js', ['text/javascript', await readFile(join(__dirname, '../ui/app.js'))]],
  ] as const);
  let demo = await startDemo();
  let busy = false;
  const port = Number(process.env.C18_UI_PORT ?? 4173);

  const server = createServer(async (request, response) => {
    const json = (status: number, data: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(data));
    };
    try {
      if (request.method === 'GET') {
        if (request.url === '/api/state') return json(200, await demo.snapshot());
        const asset = assets.get(request.url as '/' | '/styles.css' | '/app.js');
        if (!asset) return json(404, { error: 'Page not found.' });
        response.writeHead(200, { 'Content-Type': asset[0] + '; charset=utf-8' });
        return response.end(asset[1]);
      }
      if (request.method !== 'POST' || request.url !== '/api/action') return json(404, { error: 'Route not found.' });
      // Keep state-changing requests same-origin on the loopback demo server.
      const origin = request.headers.origin;
      if (!['127.0.0.1', 'localhost'].some(host => origin === `http://${host}:${port}`)) {
        return json(403, { error: 'Open the panel demo from this local server.' });
      }
      if (busy) return json(409, { error: 'Wait for the current action to finish.' });
      busy = true;
      try {
        const { action, fields } = await body(request);
        // Redeploy to reset the demo without resetting other contracts on the chain.
        if (action === 'reset') demo = await startDemo();
        else await demo.act(action, fields);
        return json(200, await demo.snapshot());
      } finally {
        busy = false;
      }
    } catch (error) {
      if (error instanceof RequestError) return json(400, { error: error.message });
      console.error(error);
      return json(500, { error: 'The demo could not complete this action. Check the terminal for details.' });
    }
  });
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => console.log(`EDI Group C18 UI: http://127.0.0.1:${port}`));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
