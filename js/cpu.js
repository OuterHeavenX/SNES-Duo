// 65C816 CPU core (Ricoh 5A22 CPU of the SNES)
// The bus provides read(addr24), write(addr24, v) and idle(); each adds master-clock cycles.

const ALU = new Uint8Array(32);
for (const lo of [0x01, 0x03, 0x05, 0x07, 0x09, 0x0D, 0x0F, 0x11, 0x12, 0x13, 0x15, 0x17, 0x19, 0x1D, 0x1F]) ALU[lo] = 1;

export class CPU {
  constructor(bus) {
    this.bus = bus;
    this.a = 0; this.x = 0; this.y = 0; this.s = 0x1FF; this.d = 0;
    this.dbr = 0; this.pbr = 0; this.pc = 0;
    this.e = true;
    this.fN = false; this.fV = false; this.fM = true; this.fX = true;
    this.fD = false; this.fI = true; this.fZ = false; this.fC = false;
    this.waiting = false; this.stopped = false;
    this.nmiPending = false; this.irqLine = false;
  }

  reset() {
    this.e = true; this.fM = true; this.fX = true; this.fD = false; this.fI = true;
    this.s = 0x100 | (this.s & 0xFF); this.d = 0; this.dbr = 0; this.pbr = 0;
    this.x &= 0xFF; this.y &= 0xFF;
    this.waiting = false; this.stopped = false; this.nmiPending = false;
    this.pc = this.rd(0xFFFC) | (this.rd(0xFFFD) << 8);
  }

  // ---------- state ----------
  saveState() {
    const o = {};
    for (const k of STATE_KEYS) o[k] = this[k];
    return o;
  }
  loadState(o) { for (const k of STATE_KEYS) this[k] = o[k]; }

  // ---------- bus helpers ----------
  rd(a) { return this.bus.read(a & 0xFFFFFF); }
  wr(a, v) { this.bus.write(a & 0xFFFFFF, v & 0xFF); }
  idle() { this.bus.idle(); }
  fetch8() { const v = this.bus.read((this.pbr << 16) | this.pc); this.pc = (this.pc + 1) & 0xFFFF; return v; }
  fetch16() { const l = this.fetch8(); return l | (this.fetch8() << 8); }
  fetch24() { const l = this.fetch16(); return l | (this.fetch8() << 16); }
  rdW0(p) { return this.rd(p) | (this.rd((p + 1) & 0xFFFF) << 8); }
  rdL0(p) { return this.rd(p) | (this.rd((p + 1) & 0xFFFF) << 8) | (this.rd((p + 2) & 0xFFFF) << 16); }
  rdM(a) { return this.fM ? this.rd(a) : (this.rd(a) | (this.rd(a + 1) << 8)); }
  wrM(a, v) { if (this.fM) this.wr(a, v); else { this.wr(a, v); this.wr(a + 1, v >> 8); } }
  rdX(a) { return this.fX ? this.rd(a) : (this.rd(a) | (this.rd(a + 1) << 8)); }
  wrX(a, v) { if (this.fX) this.wr(a, v); else { this.wr(a, v); this.wr(a + 1, v >> 8); } }

  push8(v) {
    this.bus.write(this.s, v & 0xFF);
    this.s = this.e ? (0x100 | ((this.s - 1) & 0xFF)) : ((this.s - 1) & 0xFFFF);
  }
  pull8() {
    this.s = this.e ? (0x100 | ((this.s + 1) & 0xFF)) : ((this.s + 1) & 0xFFFF);
    return this.bus.read(this.s);
  }
  push16(v) { this.push8(v >> 8); this.push8(v); }
  pull16() { const l = this.pull8(); return l | (this.pull8() << 8); }

  // ---------- flags ----------
  getP() {
    return (this.fN ? 0x80 : 0) | (this.fV ? 0x40 : 0) | (this.fM ? 0x20 : 0) | (this.fX ? 0x10 : 0) |
      (this.fD ? 0x08 : 0) | (this.fI ? 0x04 : 0) | (this.fZ ? 0x02 : 0) | (this.fC ? 0x01 : 0);
  }
  setP(v) {
    this.fN = (v & 0x80) !== 0; this.fV = (v & 0x40) !== 0;
    this.fM = (v & 0x20) !== 0; this.fX = (v & 0x10) !== 0;
    this.fD = (v & 0x08) !== 0; this.fI = (v & 0x04) !== 0;
    this.fZ = (v & 0x02) !== 0; this.fC = (v & 0x01) !== 0;
    if (this.e) { this.fM = true; this.fX = true; }
    if (this.fX) { this.x &= 0xFF; this.y &= 0xFF; }
  }
  nz8(v) { this.fZ = (v & 0xFF) === 0; this.fN = (v & 0x80) !== 0; }
  nz16(v) { this.fZ = (v & 0xFFFF) === 0; this.fN = (v & 0x8000) !== 0; }
  nzM(v) { if (this.fM) this.nz8(v); else this.nz16(v); }
  nzX(v) { if (this.fX) this.nz8(v); else this.nz16(v); }
  getAM() { return this.fM ? (this.a & 0xFF) : this.a; }
  putAM(v) { if (this.fM) this.a = (this.a & 0xFF00) | (v & 0xFF); else this.a = v & 0xFFFF; }
  setAM(v) { this.putAM(v); this.nzM(v); }
  setXr(v) { this.x = this.fX ? (v & 0xFF) : (v & 0xFFFF); this.nzX(this.x); }
  setYr(v) { this.y = this.fX ? (v & 0xFF) : (v & 0xFFFF); this.nzX(this.y); }

  // ---------- addressing ----------
  aDp() { const o = this.fetch8(); if (this.d & 0xFF) this.idle(); return (this.d + o) & 0xFFFF; }
  aDpI(i) {
    const o = this.fetch8(); if (this.d & 0xFF) this.idle(); this.idle();
    if (this.e && !(this.d & 0xFF)) return (this.d & 0xFF00) | ((o + i) & 0xFF);
    return (this.d + o + i) & 0xFFFF;
  }
  aInd() { return (this.dbr << 16) | this.rdW0(this.aDp()); }
  aIndL() { return this.rdL0(this.aDp()); }
  aIndX() { return (this.dbr << 16) | this.rdW0(this.aDpI(this.x)); }
  aIndY(w) {
    const base = (this.dbr << 16) | this.rdW0(this.aDp());
    const r = (base + this.y) & 0xFFFFFF;
    if (w || !this.fX || ((base ^ r) & 0xFF00)) this.idle();
    return r;
  }
  aIndLY() { return (this.rdL0(this.aDp()) + this.y) & 0xFFFFFF; }
  aAbs() { return (this.dbr << 16) | this.fetch16(); }
  aAbsI(i, w) {
    const base = (this.dbr << 16) | this.fetch16();
    const r = (base + i) & 0xFFFFFF;
    if (w || !this.fX || ((base ^ r) & 0xFF00)) this.idle();
    return r;
  }
  aLong() { return this.fetch24(); }
  aLongX() { return (this.fetch24() + this.x) & 0xFFFFFF; }
  aSr() { const o = this.fetch8(); this.idle(); return (this.s + o) & 0xFFFF; }
  aSrY() { const p = this.aSr(); const base = (this.dbr << 16) | this.rdW0(p); this.idle(); return (base + this.y) & 0xFFFFFF; }

  ea(op, w) {
    switch (op & 0x1F) {
      case 0x01: return this.aIndX();
      case 0x03: return this.aSr();
      case 0x05: return this.aDp();
      case 0x07: return this.aIndL();
      case 0x0D: return this.aAbs();
      case 0x0F: return this.aLong();
      case 0x11: return this.aIndY(w);
      case 0x12: return this.aInd();
      case 0x13: return this.aSrY();
      case 0x15: return this.aDpI(this.x);
      case 0x17: return this.aIndLY();
      case 0x19: return this.aAbsI(this.y, w);
      case 0x1D: return this.aAbsI(this.x, w);
      case 0x1F: return this.aLongX();
    }
    return 0;
  }

  // ---------- ALU ----------
  adc(v) {
    let c = this.fC ? 1 : 0, r;
    if (this.fM) {
      const a = this.a & 0xFF;
      if (this.fD) {
        r = (a & 0x0F) + (v & 0x0F) + c;
        if (r > 0x09) r += 0x06;
        c = r > 0x0F ? 1 : 0;
        r = (a & 0xF0) + (v & 0xF0) + (c << 4) + (r & 0x0F);
      } else r = a + v + c;
      this.fV = (~(a ^ v) & (a ^ r) & 0x80) !== 0;
      if (this.fD && r > 0x9F) r += 0x60;
      this.fC = r > 0xFF;
      this.a = (this.a & 0xFF00) | (r & 0xFF); this.nz8(r);
    } else {
      const a = this.a;
      if (this.fD) {
        r = (a & 0x000F) + (v & 0x000F) + c; if (r > 0x0009) r += 0x0006; c = r > 0x000F ? 1 : 0;
        r = (a & 0x00F0) + (v & 0x00F0) + (c << 4) + (r & 0x000F); if (r > 0x009F) r += 0x0060; c = r > 0x00FF ? 1 : 0;
        r = (a & 0x0F00) + (v & 0x0F00) + (c << 8) + (r & 0x00FF); if (r > 0x09FF) r += 0x0600; c = r > 0x0FFF ? 1 : 0;
        r = (a & 0xF000) + (v & 0xF000) + (c << 12) + (r & 0x0FFF);
      } else r = a + v + c;
      this.fV = (~(a ^ v) & (a ^ r) & 0x8000) !== 0;
      if (this.fD && r > 0x9FFF) r += 0x6000;
      this.fC = r > 0xFFFF;
      this.a = r & 0xFFFF; this.nz16(r);
    }
  }
  sbc(v) {
    let c = this.fC ? 1 : 0, r;
    if (this.fM) {
      const a = this.a & 0xFF; v ^= 0xFF;
      if (this.fD) {
        r = (a & 0x0F) + (v & 0x0F) + c;
        if (r <= 0x0F) r -= 0x06;
        c = r > 0x0F ? 1 : 0;
        r = (a & 0xF0) + (v & 0xF0) + (c << 4) + (r & 0x0F);
      } else r = a + v + c;
      this.fV = (~(a ^ v) & (a ^ r) & 0x80) !== 0;
      if (this.fD && r <= 0xFF) r -= 0x60;
      this.fC = r > 0xFF;
      this.a = (this.a & 0xFF00) | (r & 0xFF); this.nz8(r);
    } else {
      const a = this.a; v ^= 0xFFFF;
      if (this.fD) {
        r = (a & 0x000F) + (v & 0x000F) + c; if (r <= 0x000F) r -= 0x0006; c = r > 0x000F ? 1 : 0;
        r = (a & 0x00F0) + (v & 0x00F0) + (c << 4) + (r & 0x000F); if (r <= 0x00FF) r -= 0x0060; c = r > 0x00FF ? 1 : 0;
        r = (a & 0x0F00) + (v & 0x0F00) + (c << 8) + (r & 0x00FF); if (r <= 0x0FFF) r -= 0x0600; c = r > 0x0FFF ? 1 : 0;
        r = (a & 0xF000) + (v & 0xF000) + (c << 12) + (r & 0x0FFF);
      } else r = a + v + c;
      this.fV = (~(a ^ v) & (a ^ r) & 0x8000) !== 0;
      if (this.fD && r <= 0xFFFF) r -= 0x6000;
      this.fC = r > 0xFFFF;
      this.a = r & 0xFFFF; this.nz16(r);
    }
  }
  cmp(reg, v, eight) {
    if (eight) { const r = (reg & 0xFF) - v; this.fC = r >= 0; this.nz8(r); }
    else { const r = reg - v; this.fC = r >= 0; this.nz16(r); }
  }
  bit(v, imm) {
    const a = this.getAM();
    this.fZ = (a & v) === 0;
    if (!imm) {
      if (this.fM) { this.fN = (v & 0x80) !== 0; this.fV = (v & 0x40) !== 0; }
      else { this.fN = (v & 0x8000) !== 0; this.fV = (v & 0x4000) !== 0; }
    }
  }
  alu(op) {
    const g = op >> 5;
    if (g === 4) { this.wrM(this.ea(op, true), this.a); return; }
    let v;
    if ((op & 0x1F) === 0x09) v = this.fM ? this.fetch8() : this.fetch16();
    else v = this.rdM(this.ea(op, false));
    switch (g) {
      case 0: this.setAM(this.a | v); break;
      case 1: this.setAM(this.a & v); break;
      case 2: this.setAM(this.a ^ v); break;
      case 3: this.adc(v); break;
      case 5: this.setAM(v); break;
      case 6: this.cmp(this.a, v, this.fM); break;
      case 7: this.sbc(v); break;
    }
  }

  // read-modify-write ops on an M-width value
  asl(v) { if (this.fM) { this.fC = (v & 0x80) !== 0; v = (v << 1) & 0xFF; this.nz8(v); } else { this.fC = (v & 0x8000) !== 0; v = (v << 1) & 0xFFFF; this.nz16(v); } return v; }
  lsr(v) { this.fC = (v & 1) !== 0; v >>= 1; this.nzM(v); return v; }
  rol(v) { const c = this.fC ? 1 : 0; if (this.fM) { this.fC = (v & 0x80) !== 0; v = ((v << 1) | c) & 0xFF; this.nz8(v); } else { this.fC = (v & 0x8000) !== 0; v = ((v << 1) | c) & 0xFFFF; this.nz16(v); } return v; }
  ror(v) { const c = this.fC ? (this.fM ? 0x80 : 0x8000) : 0; this.fC = (v & 1) !== 0; v = (v >> 1) | c; this.nzM(v); return v; }
  inc(v) { v = (v + 1) & (this.fM ? 0xFF : 0xFFFF); this.nzM(v); return v; }
  dec(v) { v = (v - 1) & (this.fM ? 0xFF : 0xFFFF); this.nzM(v); return v; }
  rmw(a, kind) {
    let v = this.rdM(a); this.idle();
    switch (kind) {
      case 0: v = this.asl(v); break;
      case 1: v = this.rol(v); break;
      case 2: v = this.lsr(v); break;
      case 3: v = this.ror(v); break;
      case 4: v = this.dec(v); break;
      case 5: v = this.inc(v); break;
      case 6: { const am = this.getAM(); this.fZ = (am & v) === 0; v |= am; break; } // TSB
      case 7: { const am = this.getAM(); this.fZ = (am & v) === 0; v &= ~am; break; } // TRB
    }
    // write high byte first, as on hardware
    if (this.fM) this.wr(a, v); else { this.wr(a + 1, v >> 8); this.wr(a, v); }
  }
  accOp(kind) {
    this.idle();
    let v = this.getAM();
    switch (kind) {
      case 0: v = this.asl(v); break;
      case 1: v = this.rol(v); break;
      case 2: v = this.lsr(v); break;
      case 3: v = this.ror(v); break;
      case 4: v = this.dec(v); break;
      case 5: v = this.inc(v); break;
    }
    this.putAM(v);
  }

  branch(cond) {
    const o = this.fetch8();
    if (cond) {
      const npc = (this.pc + ((o << 24) >> 24)) & 0xFFFF;
      this.idle();
      if (this.e && ((npc ^ this.pc) & 0xFF00)) this.idle();
      this.pc = npc;
    }
  }

  interrupt(vn, ve, brk) {
    if (!this.e) this.push8(this.pbr);
    this.push16(this.pc);
    let p = this.getP();
    if (this.e) p = (p & 0xEF) | (brk ? 0x10 : 0) | 0x20;
    this.push8(p);
    this.fI = true; this.fD = false; this.pbr = 0;
    const v = this.e ? ve : vn;
    this.pc = this.rd(v) | (this.rd(v + 1) << 8);
  }

  xferIndexFlagsChanged() { if (this.fX) { this.x &= 0xFF; this.y &= 0xFF; } }

  blockMove(dir) {
    const dst = this.fetch8(), src = this.fetch8();
    this.dbr = dst;
    const v = this.rd((src << 16) | this.x);
    this.wr((dst << 16) | this.y, v);
    this.idle(); this.idle();
    const mask = this.fX ? 0xFF : 0xFFFF;
    this.x = (this.x + dir) & mask;
    this.y = (this.y + dir) & mask;
    this.a = (this.a - 1) & 0xFFFF;
    if (this.a !== 0xFFFF) this.pc = (this.pc - 3) & 0xFFFF;
  }

  // ---------- execution ----------
  step() {
    if (this.nmiPending) {
      this.nmiPending = false; this.waiting = false;
      this.idle(); this.idle();
      this.interrupt(0xFFEA, 0xFFFA, false);
      return;
    }
    if (this.irqLine) {
      if (!this.fI) {
        this.waiting = false;
        this.idle(); this.idle();
        this.interrupt(0xFFEE, 0xFFFE, false);
        return;
      }
      this.waiting = false; // WAI resumes on IRQ even with I set
    }
    if (this.waiting || this.stopped) { this.bus.idle(); return; }

    const op = this.fetch8();
    if (ALU[op & 0x1F] && op !== 0x89) { this.alu(op); return; }

    switch (op) {
      // ---- read-modify-write ----
      case 0x06: this.rmw(this.aDp(), 0); break;
      case 0x0E: this.rmw(this.aAbs(), 0); break;
      case 0x16: this.rmw(this.aDpI(this.x), 0); break;
      case 0x1E: this.rmw(this.aAbsI(this.x, true), 0); break;
      case 0x26: this.rmw(this.aDp(), 1); break;
      case 0x2E: this.rmw(this.aAbs(), 1); break;
      case 0x36: this.rmw(this.aDpI(this.x), 1); break;
      case 0x3E: this.rmw(this.aAbsI(this.x, true), 1); break;
      case 0x46: this.rmw(this.aDp(), 2); break;
      case 0x4E: this.rmw(this.aAbs(), 2); break;
      case 0x56: this.rmw(this.aDpI(this.x), 2); break;
      case 0x5E: this.rmw(this.aAbsI(this.x, true), 2); break;
      case 0x66: this.rmw(this.aDp(), 3); break;
      case 0x6E: this.rmw(this.aAbs(), 3); break;
      case 0x76: this.rmw(this.aDpI(this.x), 3); break;
      case 0x7E: this.rmw(this.aAbsI(this.x, true), 3); break;
      case 0xC6: this.rmw(this.aDp(), 4); break;
      case 0xCE: this.rmw(this.aAbs(), 4); break;
      case 0xD6: this.rmw(this.aDpI(this.x), 4); break;
      case 0xDE: this.rmw(this.aAbsI(this.x, true), 4); break;
      case 0xE6: this.rmw(this.aDp(), 5); break;
      case 0xEE: this.rmw(this.aAbs(), 5); break;
      case 0xF6: this.rmw(this.aDpI(this.x), 5); break;
      case 0xFE: this.rmw(this.aAbsI(this.x, true), 5); break;
      case 0x04: this.rmw(this.aDp(), 6); break;
      case 0x0C: this.rmw(this.aAbs(), 6); break;
      case 0x14: this.rmw(this.aDp(), 7); break;
      case 0x1C: this.rmw(this.aAbs(), 7); break;
      case 0x0A: this.accOp(0); break;
      case 0x2A: this.accOp(1); break;
      case 0x4A: this.accOp(2); break;
      case 0x6A: this.accOp(3); break;
      case 0x3A: this.accOp(4); break;
      case 0x1A: this.accOp(5); break;

      // ---- BIT ----
      case 0x89: this.bit(this.fM ? this.fetch8() : this.fetch16(), true); break;
      case 0x24: this.bit(this.rdM(this.aDp()), false); break;
      case 0x2C: this.bit(this.rdM(this.aAbs()), false); break;
      case 0x34: this.bit(this.rdM(this.aDpI(this.x)), false); break;
      case 0x3C: this.bit(this.rdM(this.aAbsI(this.x, false)), false); break;

      // ---- loads/stores of X, Y, zero ----
      case 0xA2: this.setXr(this.fX ? this.fetch8() : this.fetch16()); break;
      case 0xA6: this.setXr(this.rdX(this.aDp())); break;
      case 0xB6: this.setXr(this.rdX(this.aDpI(this.y))); break;
      case 0xAE: this.setXr(this.rdX(this.aAbs())); break;
      case 0xBE: this.setXr(this.rdX(this.aAbsI(this.y, false))); break;
      case 0xA0: this.setYr(this.fX ? this.fetch8() : this.fetch16()); break;
      case 0xA4: this.setYr(this.rdX(this.aDp())); break;
      case 0xB4: this.setYr(this.rdX(this.aDpI(this.x))); break;
      case 0xAC: this.setYr(this.rdX(this.aAbs())); break;
      case 0xBC: this.setYr(this.rdX(this.aAbsI(this.x, false))); break;
      case 0x86: this.wrX(this.aDp(), this.x); break;
      case 0x96: this.wrX(this.aDpI(this.y), this.x); break;
      case 0x8E: this.wrX(this.aAbs(), this.x); break;
      case 0x84: this.wrX(this.aDp(), this.y); break;
      case 0x94: this.wrX(this.aDpI(this.x), this.y); break;
      case 0x8C: this.wrX(this.aAbs(), this.y); break;
      case 0x64: this.wrM(this.aDp(), 0); break;
      case 0x74: this.wrM(this.aDpI(this.x), 0); break;
      case 0x9C: this.wrM(this.aAbs(), 0); break;
      case 0x9E: this.wrM(this.aAbsI(this.x, true), 0); break;

      // ---- compare index ----
      case 0xE0: this.cmp(this.x, this.fX ? this.fetch8() : this.fetch16(), this.fX); break;
      case 0xE4: this.cmp(this.x, this.rdX(this.aDp()), this.fX); break;
      case 0xEC: this.cmp(this.x, this.rdX(this.aAbs()), this.fX); break;
      case 0xC0: this.cmp(this.y, this.fX ? this.fetch8() : this.fetch16(), this.fX); break;
      case 0xC4: this.cmp(this.y, this.rdX(this.aDp()), this.fX); break;
      case 0xCC: this.cmp(this.y, this.rdX(this.aAbs()), this.fX); break;

      // ---- inc/dec index ----
      case 0xE8: this.idle(); this.setXr(this.x + 1); break;
      case 0xCA: this.idle(); this.setXr(this.x - 1); break;
      case 0xC8: this.idle(); this.setYr(this.y + 1); break;
      case 0x88: this.idle(); this.setYr(this.y - 1); break;

      // ---- branches ----
      case 0x10: this.branch(!this.fN); break;
      case 0x30: this.branch(this.fN); break;
      case 0x50: this.branch(!this.fV); break;
      case 0x70: this.branch(this.fV); break;
      case 0x90: this.branch(!this.fC); break;
      case 0xB0: this.branch(this.fC); break;
      case 0xD0: this.branch(!this.fZ); break;
      case 0xF0: this.branch(this.fZ); break;
      case 0x80: this.branch(true); break;
      case 0x82: { const o = this.fetch16(); this.idle(); this.pc = (this.pc + o) & 0xFFFF; break; }

      // ---- jumps / calls ----
      case 0x4C: this.pc = this.fetch16(); break;
      case 0x5C: { const a = this.fetch24(); this.pc = a & 0xFFFF; this.pbr = a >> 16; break; }
      case 0x6C: { const p = this.fetch16(); this.pc = this.rdW0(p); break; }
      case 0x7C: { const p = (this.fetch16() + this.x) & 0xFFFF; this.idle(); const b = this.pbr << 16; this.pc = this.rd(b | p) | (this.rd(b | ((p + 1) & 0xFFFF)) << 8); break; }
      case 0xDC: { const p = this.fetch16(); const a = this.rdL0(p); this.pc = a & 0xFFFF; this.pbr = a >> 16; break; }
      case 0x20: { const t = this.fetch16(); this.idle(); this.push16((this.pc - 1) & 0xFFFF); this.pc = t; break; }
      case 0xFC: {
        const lo = this.fetch8(); this.push16(this.pc); // pushes address of last operand byte
        const hi = this.fetch8();
        const p = (((hi << 8) | lo) + this.x) & 0xFFFF; this.idle();
        const b = this.pbr << 16;
        this.pc = this.rd(b | p) | (this.rd(b | ((p + 1) & 0xFFFF)) << 8);
        break;
      }
      case 0x22: {
        const lo = this.fetch16();
        this.push8(this.pbr); this.idle();
        const bank = this.fetch8();
        this.push16((this.pc - 1) & 0xFFFF);
        this.pc = lo; this.pbr = bank;
        break;
      }
      case 0x60: this.idle(); this.idle(); this.pc = (this.pull16() + 1) & 0xFFFF; this.idle(); break;
      case 0x6B: this.idle(); this.idle(); this.pc = (this.pull16() + 1) & 0xFFFF; this.pbr = this.pull8(); break;
      case 0x40: {
        this.idle(); this.idle();
        this.setP(this.pull8());
        this.pc = this.pull16();
        if (!this.e) this.pbr = this.pull8();
        break;
      }
      case 0x00: this.fetch8(); this.interrupt(0xFFE6, 0xFFFE, true); break;
      case 0x02: this.fetch8(); this.interrupt(0xFFE4, 0xFFF4, true); break;

      // ---- stack ----
      case 0x48: this.idle(); if (this.fM) this.push8(this.a); else this.push16(this.a); break;
      case 0xDA: this.idle(); if (this.fX) this.push8(this.x); else this.push16(this.x); break;
      case 0x5A: this.idle(); if (this.fX) this.push8(this.y); else this.push16(this.y); break;
      case 0x68: this.idle(); this.idle(); this.setAM(this.fM ? this.pull8() : this.pull16()); break;
      case 0xFA: this.idle(); this.idle(); this.setXr(this.fX ? this.pull8() : this.pull16()); break;
      case 0x7A: this.idle(); this.idle(); this.setYr(this.fX ? this.pull8() : this.pull16()); break;
      case 0x08: this.idle(); this.push8(this.getP() | (this.e ? 0x30 : 0)); break;
      case 0x28: this.idle(); this.idle(); this.setP(this.pull8()); break;
      case 0x8B: this.idle(); this.push8(this.dbr); break;
      case 0xAB: this.idle(); this.idle(); this.dbr = this.pull8(); this.nz8(this.dbr); break;
      case 0x4B: this.idle(); this.push8(this.pbr); break;
      case 0x0B: this.idle(); this.push16(this.d); break;
      case 0x2B: this.idle(); this.idle(); this.d = this.pull16(); this.nz16(this.d); break;
      case 0xF4: this.push16(this.fetch16()); break;
      case 0xD4: { const p = this.aDp(); this.push16(this.rdW0(p)); break; }
      case 0x62: { const o = this.fetch16(); this.idle(); this.push16((this.pc + o) & 0xFFFF); break; }

      // ---- transfers ----
      case 0xAA: this.idle(); this.setXr(this.a); break;
      case 0xA8: this.idle(); this.setYr(this.a); break;
      case 0x8A: this.idle(); this.setAM(this.x); break;
      case 0x98: this.idle(); this.setAM(this.y); break;
      case 0x9B: this.idle(); this.setYr(this.x); break;
      case 0xBB: this.idle(); this.setXr(this.y); break;
      case 0xBA: this.idle(); this.setXr(this.s); break;
      case 0x9A: this.idle(); this.s = this.e ? (0x100 | (this.x & 0xFF)) : this.x; break;
      case 0x1B: this.idle(); this.s = this.e ? (0x100 | (this.a & 0xFF)) : this.a; break;
      case 0x3B: this.idle(); this.a = this.s; this.nz16(this.a); break;
      case 0x5B: this.idle(); this.d = this.a; this.nz16(this.d); break;
      case 0x7B: this.idle(); this.a = this.d; this.nz16(this.a); break;
      case 0xEB: { this.idle(); this.idle(); this.a = ((this.a >> 8) | (this.a << 8)) & 0xFFFF; this.nz8(this.a); break; }

      // ---- flags ----
      case 0x18: this.idle(); this.fC = false; break;
      case 0x38: this.idle(); this.fC = true; break;
      case 0x58: this.idle(); this.fI = false; break;
      case 0x78: this.idle(); this.fI = true; break;
      case 0xB8: this.idle(); this.fV = false; break;
      case 0xD8: this.idle(); this.fD = false; break;
      case 0xF8: this.idle(); this.fD = true; break;
      case 0xC2: { const v = this.fetch8(); this.idle(); this.setP(this.getP() & ~v); break; }
      case 0xE2: { const v = this.fetch8(); this.idle(); this.setP(this.getP() | v); break; }
      case 0xFB: {
        this.idle();
        const c = this.fC; this.fC = this.e; this.e = c;
        if (this.e) { this.fM = true; this.fX = true; this.x &= 0xFF; this.y &= 0xFF; this.s = 0x100 | (this.s & 0xFF); }
        break;
      }

      // ---- misc ----
      case 0xEA: this.idle(); break;
      case 0x42: this.fetch8(); break; // WDM
      case 0x54: this.blockMove(1); break;   // MVN
      case 0x44: this.blockMove(-1); break;  // MVP
      case 0xCB: this.idle(); this.idle(); this.waiting = true; break;
      case 0xDB: this.idle(); this.idle(); this.stopped = true; break;
      default:
        // all 256 opcodes are covered above; keep a safe fallback
        this.idle();
        break;
    }
  }
}

const STATE_KEYS = ['a', 'x', 'y', 's', 'd', 'dbr', 'pbr', 'pc', 'e', 'fN', 'fV', 'fM', 'fX', 'fD', 'fI', 'fZ', 'fC',
  'waiting', 'stopped', 'nmiPending', 'irqLine'];
