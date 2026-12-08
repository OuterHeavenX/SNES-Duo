// Minimal .zip reader: pulls the ROM out of a zip using the browser's built-in deflate decoder.
const ROM_EXT = /\.(sfc|smc|fig|swc|bin)$/i;

export function isZip(bytes) {
  return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export async function extractRomFromZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // find end of central directory
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054B50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('This zip file looks damaged.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014B50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nlen));
    entries.push({ name, method, csize, usize, local });
    p += 46 + nlen + xlen + clen;
  }
  let pick = entries.find(e => ROM_EXT.test(e.name));
  if (!pick) pick = entries.filter(e => !e.name.endsWith('/')).sort((a, b) => b.usize - a.usize)[0];
  if (!pick) throw new Error('No game file found inside the zip.');
  const lp = pick.local;
  const nlen = dv.getUint16(lp + 26, true), xlen = dv.getUint16(lp + 28, true);
  const start = lp + 30 + nlen + xlen;
  const comp = bytes.subarray(start, start + pick.csize);
  if (pick.method === 0) return { name: pick.name, data: comp.slice() };
  if (pick.method !== 8) throw new Error('Unsupported zip compression.');
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open zip files. Unzip the game first.');
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([comp]).stream().pipeThrough(ds);
  const out = new Uint8Array(await new Response(stream).arrayBuffer());
  return { name: pick.name, data: out };
}
