// SHA-256 as lowercase hex. Browsers offer crypto.subtle only on HTTPS and
// localhost; a self-hosted studio opened over plain HTTP on the home network
// needs its own, so artwork and imports still carry a checksum.
const K = new Uint32Array(64);
const START = new Uint32Array(8);
for (let n = 2, i = 0; i < 64; n++) {
  let prime = true;
  for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
  if (!prime) continue;
  const fraction = (x: number) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
  if (i < 8) START[i] = fraction(Math.sqrt(n));
  K[i++] = fraction(Math.cbrt(n));
}
const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n));

export function sha256Plain(data: Uint8Array): string {
  const h = START.slice();
  const w = new Uint32Array(64);
  const total = Math.ceil((data.length + 9) / 64) * 64;
  // Only the last one or two blocks hold padding; the rest is read in place.
  const tailAt = data.length - (data.length % 64);
  const tail = new Uint8Array(total - tailAt);
  tail.set(data.subarray(tailAt));
  tail[data.length - tailAt] = 0x80;
  const tailView = new DataView(tail.buffer);
  tailView.setUint32(tail.length - 8, Math.floor(data.length / 0x20000000));
  tailView.setUint32(tail.length - 4, (data.length << 3) >>> 0);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let at = 0; at < total; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = at < tailAt ? view.getUint32(at + i * 4) : tailView.getUint32(at - tailAt + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!, b = w[i - 2]!;
      w[i] = w[i - 16]! + (rot(a, 7) ^ rot(a, 18) ^ (a >>> 3)) + w[i - 7]! + (rot(b, 17) ^ rot(b, 19) ^ (b >>> 10));
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, j = h[7]!;
    for (let i = 0; i < 64; i++) {
      const t1 = (j + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      j = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    const out = [a, b, c, d, e, f, g, j];
    for (let i = 0; i < 8; i++) h[i] = h[i]! + out[i]!;
  }
  return [...h].map((v) => v.toString(16).padStart(8, '0')).join('');
}

export async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return sha256Plain(data);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
