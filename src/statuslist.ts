import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

export const bitCount = 131_072;
const byteCount = bitCount / 8;

export function emptyList(): Buffer {
  return Buffer.alloc(byteCount);
}

export function isStatusIndex(index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < bitCount;
}

function bitMask(list: Buffer, index: number): number {
  if (!isStatusIndex(index) || list.length !== byteCount) throw new RangeError('Invalid status list or index');
  // Index zero is the leftmost bit of the first byte.
  return 0x80 >> (index % 8);
}

export function setBit(list: Buffer, index: number): void {
  const mask = bitMask(list, index);
  list[index >> 3] |= mask;
}

export function getBit(list: Buffer, index: number): boolean {
  const mask = bitMask(list, index);
  return (list[index >> 3] & mask) !== 0;
}

export function encode(list: Buffer): string {
  if (list.length !== byteCount) throw new Error('Invalid status list length');
  // The 'u' prefix identifies unpadded base64url in the W3C multibase encoding.
  return `u${gzipSync(list).toString('base64url')}`;
}

export function decode(encoded: string): Buffer {
  if (!/^u[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Invalid encoded list');
  const list = gunzipSync(Buffer.from(encoded.slice(1), 'base64url'), { maxOutputLength: byteCount });
  if (list.length !== byteCount) throw new Error('Invalid status list length');
  return list;
}

function contentId(bytes: Buffer): string {
  return `sim-${createHash('sha256').update(bytes).digest('hex')}`;
}

// IPFS stand-in. Swap the put/get implementation to use IPFS without changing the caller flow.
export class Store {
  constructor(private readonly directory = './store') {}

  async put(bytes: Buffer): Promise<string> {
    const cid = contentId(bytes);
    await mkdir(this.directory, { recursive: true });
    const temporary = join(this.directory, `${cid}-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, bytes);
      // Publish atomically so an existing reader cannot see a partially written list.
      await rename(temporary, join(this.directory, cid));
    } finally {
      await rm(temporary, { force: true });
    }
    return cid;
  }

  async get(cid: string): Promise<Buffer> {
    if (!/^sim-[a-f0-9]{64}$/.test(cid)) throw new Error('Invalid CID');
    const bytes = await readFile(join(this.directory, cid));
    if (contentId(bytes) !== cid) throw new Error('Content does not match CID');
    return bytes;
  }
}
