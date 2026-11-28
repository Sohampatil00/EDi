import { createHash } from 'node:crypto';
import { signJwt, type SigningWallet } from './did';

export const verifierAudience = 'urn:edi:c18:verifier';

export type Presentation = {
  vcJwt: string;
  disclosures: string[];
  holderJwt: string;
};

export function hash(text: string): string {
  return createHash('sha256').update(text).digest('base64url');
}

export function decodeDisclosure(disclosure: string): [string, string, string | number] {
  const bytes = Buffer.from(disclosure, 'base64url');
  if (bytes.toString('base64url') !== disclosure) throw new Error('Invalid disclosure encoding');
  const data: unknown = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(data) || data.length !== 3) throw new Error('Invalid disclosure tuple');
  const [salt, name, value] = data;
  if (typeof salt !== 'string' || !salt || typeof name !== 'string' ||
      (typeof value !== 'string' && !Number.isFinite(value))) throw new Error('Invalid disclosure fields');
  return [salt, name, value];
}

export function presentationHash(vcJwt: string, disclosures: string[]): string {
  // The order and exact encoded bytes are signed. JWTs and disclosures cannot contain '~'.
  return hash([vcJwt, ...disclosures, ''].join('~'));
}

export async function present(
  vcJwt: string,
  disclosures: string[],
  revealNames: readonly string[],
  verifierNonce: string,
  holderKey: SigningWallet,
): Promise<Presentation> {
  const selected = disclosures.filter(disclosure => revealNames.includes(decodeDisclosure(disclosure)[1]));
  const holderJwt = await signJwt({
    nonce: verifierNonce,
    aud: verifierAudience,
    sd_hash: presentationHash(vcJwt, selected),
  }, holderKey);
  return { vcJwt, disclosures: selected, holderJwt };
}
