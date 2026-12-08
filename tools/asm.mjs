// Tiny 65816 helper assembler used only to build homebrew test ROMs for the emulator.
export class Asm {
  constructor(org) { this.org = org; this.out = []; this.labels = {}; this.fixups = []; }
  get pc() { return this.org + this.out.length; }
  b(...bytes) { for (const v of bytes) this.out.push(v & 0xFF); return this; }
  w(v) { return this.b(v, v >> 8); }
  l(name) { this.labels[name] = this.pc; return this; }
  rel(op, name) { this.b(op, 0); this.fixups.push({ at: this.out.length - 1, name, kind: 'rel8' }); return this; }
  abs(op, name) { this.b(op, 0, 0); this.fixups.push({ at: this.out.length - 2, name, kind: 'abs16' }); return this; }
  imm16Label(op, name) { return this.abs(op, name); }
  data(arr) { for (const v of arr) this.out.push(v & 0xFF); return this; }
  link() {
    for (const f of this.fixups) {
      const t = this.labels[f.name];
      if (t === undefined) throw new Error('undefined label ' + f.name);
      if (f.kind === 'rel8') {
        const off = t - (this.org + f.at + 1);
        if (off < -128 || off > 127) throw new Error('branch out of range ' + f.name);
        this.out[f.at] = off & 0xFF;
      } else {
        this.out[f.at] = t & 0xFF; this.out[f.at + 1] = (t >> 8) & 0xFF;
      }
    }
    return Uint8Array.from(this.out);
  }
  // common helpers (assume 8-bit A, 16-bit X/Y unless noted)
  lda8(v) { return this.b(0xA9, v); }
  sta(a) { return this.b(0x8D, a, a >> 8); }
  stz(a) { return this.b(0x9C, a, a >> 8); }
  ldx16(v) { return this.b(0xA2, v, v >> 8); }
  stx(a) { return this.b(0x8E, a, a >> 8); }
  set(reg, v) { return this.lda8(v).sta(reg); }
}

export function makeLoRom(code, vectors, title = 'SNES DUO TEST') {
  const rom = new Uint8Array(0x8000 * 2);
  rom.set(code, 0);
  const h = 0x7FC0;
  const t = title.padEnd(21, ' ');
  for (let i = 0; i < 21; i++) rom[h + i] = t.charCodeAt(i);
  rom[h + 0x15] = 0x20; rom[h + 0x16] = 0x00; rom[h + 0x17] = 0x06; rom[h + 0x18] = 0x00;
  rom[h + 0x19] = 0x01; rom[h + 0x1A] = 0x33; rom[h + 0x1B] = 0x00;
  const put = (off, v) => { rom[off] = v & 0xFF; rom[off + 1] = (v >> 8) & 0xFF; };
  put(0x7FEA, vectors.nmi); put(0x7FEE, vectors.irq || vectors.nmi);
  put(0x7FFC, vectors.reset); put(0x7FFA, vectors.nmi); put(0x7FFE, vectors.irq || vectors.nmi);
  // checksum
  let sum = 0;
  put(h + 0x1C, 0xFFFF); put(h + 0x1E, 0);
  for (let i = 0; i < rom.length; i++) sum = (sum + rom[i]) & 0xFFFF;
  put(h + 0x1E, sum); put(h + 0x1C, sum ^ 0xFFFF);
  return rom;
}
