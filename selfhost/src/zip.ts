// Sends files as one ZIP without holding them in memory. Entries are stored, not
// compressed (artwork already is), so the size is known before the first byte
// and the browser can show progress. ZIP64 records are used when the archive
// needs them.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { crc32 } from 'node:zlib';

export interface ZipFile { path: string; bytes: number; from: string | Buffer; sha256?: string }
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

const big = (offset: number) => offset >= MAX32;

/** The exact length of what zipStream sends. */
export function zipSize(files: ZipFile[]): number {
  let offset = 0, central = 0;
  for (const f of files) {
    if (f.bytes >= MAX32) throw new Error('A file is too large for a ZIP.');
    const name = Buffer.byteLength(f.path);
    central += 46 + name + (big(offset) ? 12 : 0);
    offset += 30 + name + f.bytes;
  }
  return offset + central + (needs64(files.length, offset, central) ? 76 : 0) + 22;
}
const needs64 = (count: number, start: number, size: number) => count >= MAX16 || big(start) || big(size);

export async function* zipStream(files: ZipFile[], when: Date): AsyncGenerator<Buffer> {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    // Read once to check it and once to send it: a damaged file ends the download instead of hiding in it.
    const sha = createHash('sha256');
    let crc = 0, size = 0;
    for await (const part of parts(f.from)) { crc = crc32(part, crc); sha.update(part); size += part.length; }
    if (size !== f.bytes || (f.sha256 && sha.digest('hex') !== f.sha256)) throw new Error('A file in the backup is damaged.');

    const name = Buffer.from(f.path);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    yield Buffer.concat([local, name]);
    let sent = 0;
    for await (const part of parts(f.from)) { sent += part.length; yield part; }
    if (sent !== size) throw new Error('A file in the backup changed while it was sent.');

    const far = big(offset);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(far ? 45 : 20, 4);
    head.writeUInt16LE(far ? 45 : 20, 6);
    local.copy(head, 8, 6, 28); // flags to name length are the same in both
    head.writeUInt16LE(far ? 12 : 0, 30);
    head.writeUInt32LE(far ? MAX32 : offset, 42);
    central.push(head, name);
    if (far) {
      const extra = Buffer.alloc(12);
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(8, 2);
      extra.writeBigUInt64LE(BigInt(offset), 4);
      central.push(extra);
    }
    offset += 30 + name.length + size;
  }
  const list = Buffer.concat(central);
  yield list;
  if (needs64(files.length, offset, list.length)) {
    const end = Buffer.alloc(76);
    end.writeUInt32LE(0x06064b50, 0);
    end.writeBigUInt64LE(44n, 4);
    end.writeUInt16LE(45, 12);
    end.writeUInt16LE(45, 14);
    end.writeBigUInt64LE(BigInt(files.length), 24);
    end.writeBigUInt64LE(BigInt(files.length), 32);
    end.writeBigUInt64LE(BigInt(list.length), 40);
    end.writeBigUInt64LE(BigInt(offset), 48);
    end.writeUInt32LE(0x07064b50, 56);
    end.writeBigUInt64LE(BigInt(offset + list.length), 64);
    end.writeUInt32LE(1, 72);
    yield end;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(files.length, MAX16), 8);
  end.writeUInt16LE(Math.min(files.length, MAX16), 10);
  end.writeUInt32LE(Math.min(list.length, MAX32), 12);
  end.writeUInt32LE(Math.min(offset, MAX32), 16);
  yield end;
}

async function* parts(from: string | Buffer): AsyncGenerator<Buffer> {
  if (typeof from === 'string') yield* createReadStream(from) as AsyncIterable<Buffer>;
  else yield from;
}
