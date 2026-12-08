// Cartridge loading: header detection, LoROM / HiROM / ExHiROM mapping info, battery RAM.

export class Cart {
  constructor(data) {
    let rom = data instanceof Uint8Array ? data : new Uint8Array(data);
    // Strip a 512-byte copier header if present
    if ((rom.length & 0x7FFF) === 512) rom = rom.slice(512);
    if (rom.length < 0x8000) {
      const p = new Uint8Array(0x8000); p.set(rom); rom = p;
    }
    this.rom = rom;
    this.size = rom.length;

    const cands = [
      { map: 'lorom', off: 0x7FC0 },
      { map: 'hirom', off: 0xFFC0 },
      { map: 'exhirom', off: 0x40FFC0 },
    ];
    let best = null, bestScore = -1e9;
    for (const c of cands) {
      if (c.off + 0x40 > rom.length) continue;
      const s = this.scoreHeader(c.off, c.map);
      if (s > bestScore) { bestScore = s; best = c; }
    }
    if (!best) best = cands[0];
    this.mapping = best.map;
    const h = best.off;
    this.headerOffset = h;

    let title = '';
    for (let i = 0; i < 21; i++) {
      const ch = rom[h + i];
      title += (ch >= 0x20 && ch < 0x7F) ? String.fromCharCode(ch) : ' ';
    }
    this.title = title.trim() || 'Untitled';
    this.mapMode = rom[h + 0x15];
    this.chipset = rom[h + 0x16];
    this.fastRomCapable = (this.mapMode & 0x10) !== 0;
    const ramBits = rom[h + 0x18];
    this.sramSize = ramBits > 0 && ramBits <= 0x0A ? (0x400 << ramBits) : 0;
    // Some carts report RAM in the chipset byte only; ignore enhancement-chip RAM.
    this.hasBattery = [0x02, 0x05, 0x06, 0x12, 0x15, 0x1A, 0x25, 0x32, 0x35, 0x45, 0x55].includes(this.chipset) || this.sramSize > 0;
    this.region = rom[h + 0x19];
    this.pal = this.region >= 0x02 && this.region <= 0x0C;
    this.coprocessor = this.chipset >= 0x03 ? (this.chipset >> 4) : -1;
    this.sram = new Uint8Array(Math.max(this.sramSize, 0));
  }

  scoreHeader(h, map) {
    const r = this.rom;
    let score = 0;
    const resetLo = r[h + 0x3C], resetHi = r[h + 0x3D];
    const reset = resetLo | (resetHi << 8);
    const chk = r[h + 0x1E] | (r[h + 0x1F] << 8);
    const cmp = r[h + 0x1C] | (r[h + 0x1D] << 8);
    const mode = r[h + 0x15];
    if ((chk + cmp) === 0xFFFF) score += 8;
    if (reset < 0x8000) score -= 8; else score += 2;
    const mm = mode & ~0x10;
    if (map === 'lorom' && (mm === 0x20 || mm === 0x22 || mm === 0x23)) score += 4;
    if (map === 'hirom' && (mm === 0x21 || mm === 0x2A)) score += 4;
    if (map === 'exhirom' && mm === 0x25) score += 4;
    if (r[h + 0x17] >= 0x07 && r[h + 0x17] <= 0x0D) score += 1;
    if (r[h + 0x18] <= 0x08) score += 1;
    if (r[h + 0x1A] === 0x33) score += 2;
    let printable = 0;
    for (let i = 0; i < 21; i++) { const c = r[h + i]; if (c >= 0x20 && c < 0x7F) printable++; }
    if (printable >= 18) score += 2;
    // Look at the first opcode of the reset handler
    let off = -1;
    if (map === 'lorom') off = (h & ~0x7FFF) + (reset & 0x7FFF);
    else off = (h & ~0xFFFF) + reset;
    if (off >= 0 && off < r.length) {
      const op = r[off];
      if (op === 0x78 || op === 0x18 || op === 0x38 || op === 0x9C || op === 0x4C || op === 0x5C || op === 0xC2 || op === 0xE2 || op === 0xA9 || op === 0xAD || op === 0x20 || op === 0x22) score += 4;
      if (op === 0x00 || op === 0xFF || op === 0xCC || op === 0xDB) score -= 4;
    }
    return score;
  }

  // Map a ROM byte offset, mirroring non-power-of-two sizes the way hardware does
  mirror(addr) {
    let size = this.size;
    if (addr < size) return addr;
    let base = 0, mask = 1 << 23;
    while (addr >= size) {
      while (!(addr & mask)) mask >>>= 1;
      addr -= mask;
      if (size > mask) { size -= mask; base += mask; }
      mask >>>= 1;
    }
    return base + addr;
  }
}
