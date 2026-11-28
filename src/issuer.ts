import { randomBytes } from 'node:crypto';
import type { BaseContract, Signer } from 'ethers';
import { decode, emptyList, encode, isStatusIndex, setBit, type Store } from './statuslist';
import { hash } from './holder';
import { signJwt, toDid, type SigningWallet } from './did';

export type DegreeClaims = {
  degree: string;
  branch: string;
  graduationYear: number;
  cgpa: number;
};

export const degreeClaimNames = ['degree', 'branch', 'graduationYear', 'cgpa'] as const;

function signCredential(
  wallet: SigningWallet,
  holderDid: string,
  statusListIndex: number,
  validUntil: Date,
  validFrom: Date,
  digests: string[],
) {
  return signJwt({
    '@context': ['https://www.w3.org/ns/credentials/v2'],
    type: ['VerifiableCredential', 'UniversityDegreeCredential'],
    issuer: toDid(wallet.address),
    validFrom: validFrom.toISOString(),
    validUntil: validUntil.toISOString(),
    credentialSubject: { id: holderDid, _sd: digests },
    // The issuer signs its slot. The contract supplies the current location of the list.
    credentialStatus: {
      type: 'BitstringStatusListEntry',
      statusPurpose: 'revocation',
      statusListIndex: String(statusListIndex),
    },
  }, wallet);
}

export async function issue(
  wallet: SigningWallet,
  holderDid: string,
  claims: DegreeClaims,
  statusListIndex: number,
  validUntil: Date,
  validFrom = new Date(),
) {
  if (!isStatusIndex(statusListIndex)) throw new RangeError('Invalid status list index');
  // We implement the SD-JWT mechanism by hand for the demo. Fresh salts hide guessable values.
  // The full IETF format and library are outside the demo scope.
  const disclosures = degreeClaimNames.map(name => {
    const salt = randomBytes(16).toString('base64url');
    return Buffer.from(JSON.stringify([salt, name, claims[name]])).toString('base64url');
  });
  const vcJwt = await signCredential(wallet, holderDid, statusListIndex, validUntil, validFrom, disclosures.map(hash));
  return { vcJwt, disclosures };
}

export function createIssuer(wallet: Signer & SigningWallet, registry: BaseContract, store: Store) {
  const writer = registry.connect(wallet).getFunction('setStatusListCID');
  let previousUpdate = Promise.resolve();

  return {
    async revoke(index: number): Promise<void> {
      // This demo has one writer per issuer. Serialize its updates so no revocation bit is lost.
      const update = previousUpdate.then(async () => {
        const cid: string = await registry.getFunction('getStatusListCID')(wallet.address);
        const list = cid ? decode((await store.get(cid)).toString()) : emptyList();
        setBit(list, index);
        const newCid = await store.put(Buffer.from(encode(list)));
        if (newCid !== cid) await (await writer(newCid)).wait();
      });
      previousUpdate = update.catch(() => {}); // A failed write must not block a later retry.
      return update;
    },
  };
}
