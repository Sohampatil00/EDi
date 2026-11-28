import { createJWT, decodeJWT, ES256KSigner, verifyJWT, type JWTPayload, type JWTVerifyOptions } from 'did-jwt';
import { getAddress, getBytes } from 'ethers';

export type SigningWallet = { address: string; privateKey: string };
const didPrefix = 'did:ethr:0x7a69:';
const algorithm = 'ES256K-R';

export function toDid(address: string): string {
  return didPrefix + getAddress(address);
}

export function didAddress(did: string): string {
  if (!/^did:ethr:0x7a69:0x[\da-fA-F]{40}$/.test(did)) throw new Error('Invalid local DID');
  return getAddress(did.slice(didPrefix.length));
}

// Known limitation: the address is the default key. No ERC-1056 lookup or on-chain key rotation.
export const resolver: NonNullable<JWTVerifyOptions['resolver']> = {
  async resolve(did) {
    try {
      const address = didAddress(did);
      const keyId = `${did}#controller`;
      return {
        didDocument: {
          '@context': 'https://www.w3.org/ns/did/v1',
          id: did,
          verificationMethod: [{
            id: keyId,
            controller: did,
            type: 'EcdsaSecp256k1RecoveryMethod2020',
            blockchainAccountId: `eip155:31337:${address}`,
          }],
          authentication: [keyId],
          assertionMethod: [keyId],
        },
        didDocumentMetadata: {},
        didResolutionMetadata: { contentType: 'application/did+json' },
      };
    } catch {
      return { didDocument: null, didDocumentMetadata: {}, didResolutionMetadata: { error: 'invalidDid' } };
    }
  },
};

export function signJwt(payload: JWTPayload, wallet: SigningWallet): Promise<string> {
  // A recoverable signature lets verification match a wallet address without storing its public key.
  return createJWT(payload, {
    issuer: toDid(wallet.address),
    signer: ES256KSigner(getBytes(wallet.privateKey), true),
  }, { alg: algorithm });
}

export async function verifySignedJwt(jwt: string, proofPurpose: JWTVerifyOptions['proofPurpose'], audience?: string) {
  if (decodeJWT(jwt).header.alg !== algorithm) throw new Error('Expected ES256K-R');
  // VC dates are checked later so the verifier can report failures in the requested order.
  return verifyJWT(jwt, { resolver, proofPurpose, audience, policies: { iat: false, nbf: false, exp: false } });
}
