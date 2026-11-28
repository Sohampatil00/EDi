import type { JWTPayload } from 'did-jwt';
import type { BaseContract } from 'ethers';
import { didAddress, verifySignedJwt } from './did';
import { decodeDisclosure, hash, presentationHash, verifierAudience, type Presentation } from './holder';
import { degreeClaimNames } from './issuer';
import { decode, getBit, isStatusIndex, type Store } from './statuslist';

type Reason = 'BAD_SIGNATURE' | 'UNTRUSTED_ISSUER' | 'REVOKED' | 'EXPIRED' | 'BAD_DISCLOSURE' | 'BAD_HOLDER_BINDING';
type Claims = Record<string, string | number>;
export type Verification =
  | { valid: true; reason: 'OK'; revealedClaims: Claims }
  | { valid: false; reason: Reason; revealedClaims: Claims };

function failed(reason: Reason): Verification {
  return { valid: false, reason, revealedClaims: {} };
}

function reveal(subject: JWTPayload['credentialSubject'], disclosures: string[]): Claims {
  if (typeof subject?.id !== 'string' || !Array.isArray(subject._sd) || !Array.isArray(disclosures)) {
    throw new Error('Missing disclosure commitments');
  }
  const claims: Claims = { id: subject.id };
  for (const disclosure of disclosures) {
    if (!subject._sd.includes(hash(disclosure))) throw new Error('Unsigned disclosure');
    const [, name, value] = decodeDisclosure(disclosure);
    // A disclosure cannot overwrite the holder DID or disclose the same field twice.
    if (!degreeClaimNames.some(known => known === name) || Object.hasOwn(claims, name)) {
      throw new Error('Unexpected disclosure name');
    }
    claims[name] = value;
  }
  return claims;
}

export function createVerifier(registry: BaseContract, store: Store, cacheStatusList = false) {
  const trusted = registry.getFunction('trusted');
  const getStatusListCID = registry.getFunction('getStatusListCID');
  let cached: { cid: string; list: Buffer } | undefined;

  return {
    async verify(presentation: Presentation, nonce: string): Promise<Verification> {
      const { vcJwt, disclosures, holderJwt } = presentation;
      let credential: JWTPayload;
      let address: string;
      try {
        const signed = await verifySignedJwt(vcJwt, 'assertionMethod');
        credential = signed.payload;
        if (credential.issuer !== signed.issuer) return failed('BAD_SIGNATURE');
        address = didAddress(signed.issuer);
      } catch {
        return failed('BAD_SIGNATURE');
      }
      if (!await trusted(address)) return failed('UNTRUSTED_ISSUER');

      const status = credential.credentialStatus;
      const index = Number(status?.statusListIndex);
      if (status?.type !== 'BitstringStatusListEntry' || status.statusPurpose !== 'revocation' ||
          typeof status.statusListIndex !== 'string' || String(index) !== status.statusListIndex || !isStatusIndex(index)) {
        return failed('BAD_SIGNATURE'); // The signed credential lacks a valid status entry.
      }
      // Always read the current CID from the chain. A cached list is safe only for that CID.
      const cid: string = await getStatusListCID(address);
      if (cid) {
        // A store error propagates. The verifier cannot establish status without this list.
        const list = cached?.cid === cid ? cached.list : decode((await store.get(cid)).toString());
        if (cacheStatusList) cached = { cid, list };
        if (getBit(list, index)) return failed('REVOKED');
      }

      const now = Date.now();
      const from = Date.parse(credential.validFrom);
      const until = Date.parse(credential.validUntil);
      // EXPIRED represents an invalid validity window, including one that has yet to start.
      if (!Number.isFinite(from) || !Number.isFinite(until) || now < from || now >= until) return failed('EXPIRED');

      let revealedClaims: Claims;
      try {
        revealedClaims = reveal(credential.credentialSubject, disclosures);
      } catch {
        return failed('BAD_DISCLOSURE');
      }

      try {
        const holder = await verifySignedJwt(holderJwt, 'authentication', verifierAudience);
        const binding = holder.payload;
        if (holder.issuer !== credential.credentialSubject.id || binding.aud !== verifierAudience ||
            !nonce || binding.nonce !== nonce || binding.sd_hash !== presentationHash(vcJwt, disclosures)) {
          return failed('BAD_HOLDER_BINDING');
        }
      } catch {
        return failed('BAD_HOLDER_BINDING');
      }
      return { valid: true, reason: 'OK', revealedClaims };
    },
  };
}
