import { describe, expect, it } from 'vitest';
import { sha256Hex, sha256Plain } from '../../shared/sha256';
import { ID_RE, newId } from '../../shared/ids';

const standard = async (d: Uint8Array<ArrayBuffer>) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', d))].map((b) => b.toString(16).padStart(2, '0')).join('');

describe('checksums and IDs where the browser offers no secure context (plain HTTP)', () => {
  it('matches the standard SHA-256 at every padding length and for a large file', async () => {
    for (const size of [...Array(130).keys(), 1000, 3_000_001]) {
      const data = new Uint8Array(size).map((_, i) => (i * 31 + size) & 0xff);
      const want = await standard(data);
      expect(sha256Plain(data), `${size} bytes`).toBe(want);
      if (size < 70) expect(await sha256Hex(data)).toBe(want);
    }
    const inside = new Uint8Array(500).map((_, i) => i & 0xff).subarray(3, 250);
    expect(sha256Plain(inside)).toBe(await standard(inside));
  });
  it('makes valid, different IDs without randomUUID', () => {
    const real = crypto.randomUUID;
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const ids = Array.from({ length: 50 }, newId);
      expect(ids.every((i) => ID_RE.test(i) && i[14] === '4')).toBe(true);
      expect(new Set(ids).size).toBe(50);
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: real, configurable: true });
    }
  });
});
