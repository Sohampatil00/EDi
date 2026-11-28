# EDI Group C18 · Verifiable credentials demo

The issuer signs a degree credential. The holder reveals only degree and graduation year. The verifier checks the signature, issuer trust, and revocation using the local chain and the content-addressed store.

## Run

Use Node.js 22. From this directory run:

```sh
npm ci
npm test
npm run demo
npm run bench
```

Each command that uses Hardhat starts its own in-process chain. `demo` and `bench` create `./store` on demand. `bench` also writes `results.md`. For a separate TypeScript check, run `npx tsc --noEmit`.

## Run the original browser demo

```sh
npx hardhat run scripts/ui.ts
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173). If that port is busy, run `C18_UI_PORT=4174 npx hardhat run scripts/ui.ts` and use port 4174. Keep the terminal open while presenting.

1. Approve as Authority A and show that trust is pending. Approve as Authority B and show that the issuer is trusted.
2. Issue the sample degree. Leave the default fields selected and click **Present and verify**. The receipt lists the student DID, degree, and graduation year.
3. Try the rejection scenarios. Revocation updates the CID in **Registry state**. **Reset demo** deploys a fresh registry.

The UI uses the same contract and TypeScript modules as the terminal demo. The local server holds the sample issuer and student keys in memory and plays both roles for the panel. Your browser sends control requests and renders verification results. The demo state is shared by tabs connected to the same server and clears when you restart it.

## Follow the code in order

| Step | File | Command |
| --- | --- | --- |
| 1. Approve or remove an issuer with two distinct votes | `contracts/IssuerRegistry.sol`, `test/IssuerRegistry.test.ts` | `npm test -- test/IssuerRegistry.test.ts` |
| 2. Derive a local DID and sign with the wallet | `src/did.ts` | `npm run demo` (steps 3–6) |
| 3. Sign a degree credential with a holder DID and status index | `src/issuer.ts` | `npm run demo` (steps 3–5) |
| 4. Reveal two salted disclosures and bind the proof to a challenge | `src/issuer.ts`, `src/holder.ts` | `npm run demo` (steps 4 and 8) |
| 5. Flip a status bit, store the new bytes, and publish their CID | `src/statuslist.ts`, `src/issuer.ts` | `npm run demo` (step 7) |
| 6. Verify using only the chain, store, and presentation | `src/verifier.ts` | `npm run demo` (steps 4–8) |
| 7. Run the narrated panel demo | `scripts/demo.ts` | `npm run demo` |
| 8. Measure gas, list size, and verification latency | `scripts/bench.ts` | `npm run bench` |

## What to show the panel

- Issuer trust requires two of the three authorities. One vote leaves the issuer untrusted. A second distinct vote makes it trusted. The contract also applies the same rule to removal.
- The verifier sees the holder DID, degree, and graduation year as subject claims. Branch and CGPA stay with the holder. The signed envelope still exposes issuer, validity dates, status index, and disclosure hashes.
- Revocation changes the on-chain CID. The verifier reads the current CID on every call, even when it caches decoded bytes. A new nonce makes the saved proof fail holder binding. The demo uses a second active credential for this check so that revocation does not stop verification earlier.
- The verifier checks signature, issuer trust, revocation, validity window, disclosures, and holder binding in that order. The caller supplies a fresh nonce for each challenge. The benchmark deliberately reuses one proof and nonce to measure the same verification work each time.

## Demo scope

The local `did:ethr` resolver uses the wallet address as its default controller. It skips ERC-1056 and has no on-chain key rotation. JWT signing and verification use `createJWT` and `verifyJWT` from [did-jwt](https://github.com/decentralized-identity/did-jwt).

The credential uses the VC 2.0 shape and a hand-built SD-JWT-style presentation. Credential status uses a 131,072-bit list and the W3C gzip and base64url multibase encoding. The registry pointer replaces the credential's status list URL and the store holds encoded bytes directly. See the [W3C Bitstring Status List specification](https://www.w3.org/TR/vc-bitstring-status-list/).

The issuer assigns each credential a distinct status index in the demo. It runs one revocation writer and treats an empty CID as a fresh list with all bits clear. An unreadable published list aborts verification. The store is a local IPFS stand-in. Benchmark latency reflects this process and filesystem.

## Run the presentation UI

Install the existing dependencies with `npm ci` before the venue. Then run
`npm run ui` and open [http://localhost:3000](http://localhost:3000). The demo
runs offline with its own in-process Hardhat chain. Keep the terminal open.

Use **Right** and **Left** to move through the eight steps, **P** to show or
hide presenter notes, and **R** to reset. Free-play opens after step 8. The
Results tab reads `results.md`.
