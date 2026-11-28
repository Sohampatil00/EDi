import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { decodeJWT } from 'did-jwt';
import type { Contract, HDNodeWallet } from 'ethers';
import { ethers, network } from 'hardhat';
import ts from 'typescript';
import { decodeDisclosure, present } from '../src/holder';
import { createIssuer, degreeClaimNames, issue, type DegreeClaims } from '../src/issuer';
import { bitCount, decode, emptyList, getBit, type Store } from '../src/statuslist';
import type { createVerifier, Verification } from '../src/verifier';

type Proof = Awaited<ReturnType<typeof present>>;
type Credential = Awaited<ReturnType<typeof issue>>;
type DemoYield = {
  registry: Contract; issuerKey: HDNodeWallet; holderKey: HDNodeWallet; holderDid: string;
  store: Store; authorities: string[]; claims?: DegreeClaims; credential?: Credential;
  proof?: Proof; verification?: Verification;
  verifier?: ReturnType<typeof createVerifier>; tamper: (proof: Proof) => string;
};

const steps = [
  ['Deploy', 'We start with an empty list of trusted colleges. Three accreditation authorities can vote to add a college.', 'The rules start in a shared registry.', 'An empty registry, three authorities, two votes needed.', 'authorities registry', 'votes'],
  ['Approve issuer', 'The first vote leaves the college untrusted. A second, separate authority approves it and the registry marks it trusted.', 'One authority cannot decide on its own.', 'One vote, still untrusted. Second vote, trusted. No server decides.', 'authorities registry issuer', 'votes issuer-registry'],
  ['Issue', 'The college digitally signs the degree and binds it to the student’s DID. The student’s wallet receives all four claims.', 'The credential carries the college’s signature and stays off-chain.', "The college signs a degree credential to the student's DID.", 'issuer holder', 'issue'],
  ['Present + verify', 'The student shares the degree and graduation year. The verifier checks the proof and confirms the credential is valid.', 'Branch and CGPA stay with the student.', 'The student reveals only degree and year.', 'holder verifier registry', 'present verify-registry'],
  ['Tamper', 'We edit the expiry date in the signed credential and send the changed copy. The verifier stops at the signature check.', 'Changing signed data breaks verification.', 'Change one byte and the signature fails.', 'holder verifier', 'present'],
  ['Unregistered issuer', 'Another issuer signs a degree correctly, but the registry does not recognize it as trusted.', 'A valid signature still needs an accredited issuer.', "The signature is valid but the issuer isn't in the registry, so it's rejected.", 'issuer registry verifier', 'present verify-registry'],
  ['Revoke', 'The college flips the credential’s bit, saves the updated list, and publishes the new CID on-chain. The verifier rejects the revoked degree.', 'One pointer update makes the new status available.', 'One transaction updates the pointer, and the verifier reads it from the chain.', 'issuer registry store verifier', 'issuer-store issuer-registry verify-store verify-registry'],
  ['Replay', 'The demo reuses an old proof from a separate, active credential. Its challenge no longer matches the verifier’s new nonce.', 'A fresh challenge binds the proof to this request.', 'Reusing an old proof against a new challenge fails.', 'holder verifier', 'present'],
] as const;

const checklist = [
  ['Signature', 'BAD_SIGNATURE', 'The credential’s signature does not match its contents.'],
  ['Issuer trusted', 'UNTRUSTED_ISSUER', 'The issuer is absent from the trusted registry.'],
  ['Not revoked', 'REVOKED', 'The current status list marks this credential revoked.'],
  ['Not expired', 'EXPIRED', 'The credential is outside its valid date range.'],
  ['Disclosures valid', 'BAD_DISCLOSURE', 'A disclosed claim does not match the signed credential.'],
  ['Holder binding', 'BAD_HOLDER_BINDING', 'The holder proof or its challenge does not match this request.'],
] as const;

const verifiedAt = ['undefined', 'undefined', 'undefined', 'result', 'tamperResult', 'outsiderResult', 'revokedResult', 'replay'];
const credentialAt = ['undefined', 'undefined', 'credential', 'credential', 'credential', 'outsider', 'credential', 'replayControl'];
const proofAt = ['undefined', 'undefined', 'undefined', 'proof', '{ ...proof, vcJwt: tampered }', 'outsiderProof', 'proof', 'oldProof'];
const stops = ['(1)', '    Authority 2 approved.', '(3)', '    Credential subject seen', '(5)', '(6)', '(7)', '(8)'];

// Pause the real CLI at its console milestones. This adapter adds yields in memory
// and keeps the original assertions, transactions, and source files untouched.
async function loadCli() {
  const file = join(__dirname, 'demo.ts');
  const source = await readFile(file, 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const main = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'main');
  if (!main || !ts.isFunctionDeclaration(main) || !main.body) throw new Error('CLI main function not found.');
  const body = main.body.statements;
  const tamperStart = body.findIndex(node => node.getText(ast).startsWith('const [header, body, signature]'));
  const tamperEnd = body.findIndex(node => node.getText(ast).startsWith('const tampered ='));
  if (tamperStart < 0 || tamperEnd !== tamperStart + 2) throw new Error('CLI tamper example changed.');
  const tamper = body.slice(tamperStart, tamperEnd + 1).map(node => node.getText(ast)).join('\n');

  let milestone = 0;
  const lines = body.map(node => {
    const statement = node.getText(ast);
    if (!stops[milestone] || !statement.startsWith('console.log(') ||
        !statement.slice('console.log('.length + 1).startsWith(stops[milestone])) return statement;
    const index = milestone++;
    return statement + `\nyield { registry, issuerKey, holderKey, holderDid, store,
      authorities: [a.address,b.address,c.address], tamper: makeTampered,
      claims: ${index >= 2 ? 'claims' : 'undefined'}, credential: ${credentialAt[index]},
      proof: ${proofAt[index]}, verification: ${verifiedAt[index]},
      verifier: ${index >= 3 ? 'verifier' : 'undefined'} };`;
  });
  if (milestone !== stops.length) throw new Error('CLI milestones changed. Update the presentation adapter.');
  const imports = ast.statements.filter(ts.isImportDeclaration).map(node => node.getText(ast)).join('\n');
  const script = ts.transpileModule(`${imports}
    function makeTampered(proof) { ${tamper}; return tampered; }
    export async function* run() { ${lines.join('\n')} }
  `, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } });
  const exported: { run?: () => AsyncGenerator<DemoYield> } = {};
  // Only the checked-in local script is evaluated, never an HTTP payload.
  new Function('require', 'exports', 'console', script.outputText)(createRequire(file), exported, { log() {} });
  return exported.run!;
}

type RecordedTx = { name: string; gas: number; from: string };
type Selection = { revealed: string[]; hidden: string[]; values: Record<string, string | number> };
const select = (proof: Proof): Selection => {
  const entries = proof.disclosures.map(decodeDisclosure);
  const values = Object.fromEntries(entries.map(([, name, value]) => [name, value]));
  return { revealed: Object.keys(values), hidden: degreeClaimNames.filter(name => !(name in values)), values };
};

function explain(result: Verification) {
  const index = result.valid ? checklist.length : checklist.findIndex(([, reason]) => reason === result.reason);
  if (index < 0) throw new Error('Unknown verifier result: ' + result.reason);
  return { valid: result.valid, reason: result.reason, checks: checklist.map(([name, , detail], position) => ({
    name, status: position < index ? 'pass' : position === index ? 'fail' : 'skipped',
    detail: position < index ? 'Check passed.' : position === index ? detail : 'Stopped at an earlier check.',
  })) };
}

async function transactions(registry: Contract, start: number, end: number): Promise<RecordedTx[]> {
  const result: RecordedTx[] = [];
  for (let block = start + 1; block <= end; block++) {
    const { transactions } = await ethers.provider.send('eth_getBlockByNumber', [ethers.toQuantity(block), true]);
    for (const tx of transactions) {
      const receipt = await ethers.provider.getTransactionReceipt(tx.hash);
      const fn = tx.to?.toLowerCase() === (await registry.getAddress()).toLowerCase()
        ? registry.interface.parseTransaction({ data: tx.input })?.name : undefined;
      const labels: Record<string, string> = { approveIssuer: 'Approve issuer', setStatusListCID: 'Publish status CID' };
      result.push({ name: tx.to ? (fn ? labels[fn] ?? fn : 'Fund demo issuer') : 'Deploy registry', gas: Number(receipt!.gasUsed), from: tx.from });
    }
  }
  return result;
}

async function snapshot(step: number, state: DemoYield, txs: RecordedTx[], free = false) {
  const [title, plain, why, say] = steps[step - 1];
  const [, , , , nodes, edges] = free ? steps[state.verification?.reason === 'REVOKED' ? 6 : 3] : steps[step - 1];
  const registryAddress = await state.registry.getAddress();
  const statusCid: string = await state.registry.getStatusListCID(state.issuerKey.address);
  const payload = state.credential ? decodeJWT(state.credential.vcJwt).payload : null;
  const statusIndex = payload ? Number(payload.credentialStatus.statusListIndex) : 0;
  const list = statusCid ? decode((await state.store.get(statusCid)).toString()) : emptyList();
  const first = Math.min(Math.max(statusIndex - 128, 0), bitCount - 256);
  const trusted = await state.registry.trusted(state.issuerKey.address);
  return {
    step, title, plain, why, say, free, activeNodes: nodes.split(' '), activeEdges: edges.split(' '), txs: txs.map(({ name, gas }) => ({ name, gas })),
    chain: { registryAddress, authorities: state.authorities.map(address => ({ address, voted: txs.some(tx =>
        tx.name === 'Approve issuer' && tx.from.toLowerCase() === address.toLowerCase()) })),
      trustedIssuers: trusted ? [state.issuerKey.address] : [], statusCid },
    credential: payload ? { claims: state.claims, issuer: payload.issuer, validFrom: payload.validFrom, validUntil: payload.validUntil,
      statusIndex, holderDid: state.holderDid } : null,
    presentation: state.proof ? select(state.proof) : null,
    verification: state.verification ? explain(state.verification) : null,
    statusWindow: { first, total: bitCount, bits: Array.from({ length: 256 }, (_, i) => getBit(list, first + i)) },
  };
}

class BadRequest extends Error {}
async function jsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) throw new BadRequest('Request body is too large.');
  }
  try {
    const value = body ? JSON.parse(body) : {};
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw new BadRequest('Expected a JSON object.');
}

export async function createPresentationServer() {
  const run = await loadCli();
  let iterator = run();
  let current: DemoYield | undefined;
  let freeState: DemoYield | undefined;
  let freeNonce: string | undefined;
  let freeIndex = 2; // CLI uses zero for the sample and one for the replay control.
  const history: Awaited<ReturnType<typeof snapshot>>[] = [];
  const txLog: RecordedTx[] = [];
  let busy = false;

  async function step(number: number) {
    if (history[number - 1]) return history[number - 1];
    if (number !== history.length + 1) throw new BadRequest('Run steps in order.');
    const start = await ethers.provider.getBlockNumber();
    const next = await iterator.next();
    if (next.done) throw new Error('CLI ended before the final milestone.');
    current = next.value;
    txLog.push(...await transactions(current.registry, start, await ethers.provider.getBlockNumber()));
    const view = await snapshot(number, current, [...txLog]);
    history.push(view);
    return view;
  }

  async function free(action: string, input: Record<string, unknown>) {
    if (history.length !== steps.length || !current?.claims || !current.verifier) throw new BadRequest('Finish the demo before free-play.');
    if (action === 'issue') {
      if (freeIndex >= bitCount) throw new BadRequest('Reset to issue more credentials.');
      const credential = await issue(current.issuerKey, current.holderDid, current.claims, freeIndex++, new Date(Date.now() + 86_400_000));
      freeState = { ...current, credential, proof: undefined, verification: undefined };
      freeNonce = undefined;
    } else {
      if (!freeState?.credential) throw new BadRequest('Issue a fresh credential first.');
      if (action === 'present') {
        const { reveal } = input;
        if (!Array.isArray(reveal) || reveal.some(name => !degreeClaimNames.some(field => field === name))) throw new BadRequest('Choose valid claim names.');
        const nonce = randomUUID();
        freeState.proof = await present(freeState.credential.vcJwt, freeState.credential.disclosures, reveal, nonce, freeState.holderKey);
        freeNonce = nonce;
        freeState.verification = undefined;
      } else {
        if (!freeState.proof || !freeNonce) throw new BadRequest('Present the credential first.');
        let proof = freeState.proof;
        if (action === 'verify') {
          if (typeof input.tamper !== 'boolean') throw new BadRequest('Specify whether to tamper with the credential.');
          if (input.tamper) proof = { ...proof, vcJwt: freeState.tamper(proof) };
        } else {
          const index = Number(decodeJWT(freeState.credential.vcJwt).payload.credentialStatus.statusListIndex);
          const start = await ethers.provider.getBlockNumber();
          await createIssuer(freeState.issuerKey, freeState.registry, freeState.store).revoke(index);
          txLog.push(...await transactions(freeState.registry, start, await ethers.provider.getBlockNumber()));
        }
        freeState.verification = await current.verifier.verify(proof, freeNonce);
      }
    }
    return snapshot(8, freeState!, [...txLog], true);
  }

  const files = new Map([
    ['/', ['presentation.html', 'text/html']], ['/presentation.html', ['presentation.html', 'text/html']],
    ['/presentation.css', ['presentation.css', 'text/css']], ['/presentation.js', ['presentation.js', 'text/javascript']],
  ]);

  return createServer(async (req, res) => {
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    try {
      const method = req.method;
      const url = req.url ?? '/';
      if (method === 'GET') {
        if (url === '/api/results') return json(200, parseResults(await readFile(join(__dirname, '../results.md'), 'utf8')));
        const asset = files.get(url);
        if (!asset) return json(404, { error: 'Page not found.' });
        const bytes = await readFile(join(__dirname, '../ui', asset[0]));
        res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8',
          'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'" });
        return res.end(bytes);
      }
      if (method !== 'POST') return json(405, { error: 'Use POST for demo actions.' });
      const origin = req.headers.origin;
      if (origin && !['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000'].includes(origin)) {
        return json(403, { error: 'Open the demo from localhost.' });
      }
      if (busy) return json(409, { error: 'Wait for the current action to finish.' });
      busy = true;
      try {
        if (url === '/api/reset') {
          await iterator.return(undefined);
          await network.provider.send('hardhat_reset');
          iterator = run();
          current = freeState = undefined;
          freeNonce = undefined;
          freeIndex = 2;
          history.length = txLog.length = 0;
          return json(200, await step(1));
        }
        const match = /^\/api\/step\/([1-8])$/.exec(url);
        if (match) return json(200, await step(Number(match[1])));
        const action = /^\/api\/(issue|present|verify|revoke)$/.exec(url)?.[1];
        if (action) return json(200, await free(action, await jsonBody(req)));
        return json(404, { error: 'Unknown demo endpoint.' });
      } finally {
        busy = false;
      }
    } catch (error) {
      if (error instanceof BadRequest) return json(400, { error: error.message });
      console.error(error);
      return json(500, { error: 'The demo could not complete this action. Check the terminal, then reset.' });
    }
  });
}

async function main() {
  const server = await createPresentationServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(3000, '127.0.0.1', resolve);
  });
  console.log('EDI C18 presentation UI: http://localhost:3000');
}

function parseResults(markdown: string) {
  const sections = markdown.split(/^## /m).slice(1).map(block => {
    const [title, ...lines] = block.split('\n');
    const rows = lines.filter(line => line.startsWith('|')).map(line => line.split('|').slice(1, -1).map(cell => cell.trim()));
    return { title, headers: rows[0] ?? [], rows: rows.slice(2) };
  });
  const table = (name: RegExp) => sections.find(section => name.test(section.title));
  const revocations = table(/^Revoking \d+ credentials/);
  if (!revocations) throw new Error('Revocation table missing in results.md.');
  const methods = revocations.rows.map(([name, count, gas]) => ({ name, transactions: Number(count), gas: Number(gas) }));
  const status = methods.find(entry => /status list/i.test(entry.name));
  if (!status?.gas || methods.some(method => !Number.isFinite(method.gas))) throw new Error('Invalid revocation gas in results.md.');
  const ratios = methods.filter(method => method !== status).map(method => ({ name: method.name, ratio: method.gas / status.gas }));
  const latency = sections.filter(part => /^Verification latency/.test(part.title)).map(part => {
    const cached = part.rows.find(([mode]) => /^Cached/i.test(mode));
    const fetched = part.rows.find(([mode]) => /read|fetch/i.test(mode));
    const close = Boolean(cached && fetched && cached.slice(1).every((value, i) =>
      Math.abs(Number(value) - Number(fetched[i + 1])) / Number(fetched[i + 1]) < .05));
    return { ...part, close };
  });
  const first = table(/^Transaction gas/)?.rows.find(([label]) => /first write/i.test(label));
  return { title: revocations.title, methods, ratios, cid: table(/^Status list CID writes/) ??
    { title: 'Status list CID writes', headers: ['Write', 'Gas used'], rows: first ? [['First write', first[1]]] : [] },
    sizes: table(/^Encoded status list size/), latency };
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
