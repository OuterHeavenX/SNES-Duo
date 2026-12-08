// APU: Sony SPC700 CPU, 64KB audio RAM, timers, CPU<->APU ports, and the DSP.
import { DSP } from './dsp.js';

const IPL = new Uint8Array([
  0xCD, 0xEF, 0xBD, 0xE8, 0x00, 0xC6, 0x1D, 0xD0, 0xFC, 0x8F, 0xAA, 0xF4, 0x8F, 0xBB, 0xF5, 0x78,
  0xCC, 0xF4, 0xD0, 0xFB, 0x2F, 0x19, 0xEB, 0xF4, 0xD0, 0xFC, 0x7E, 0xF4, 0xD0, 0x0B, 0xE4, 0xF5,
  0xCB, 0xF4, 0xD7, 0x00, 0xFC, 0xD0, 0xF3, 0xAB, 0x01, 0x10, 0xEF, 0x7E, 0xF4, 0x10, 0xEB, 0xBA,
  0xF6, 0xDA, 0x00, 0xBA, 0xF4, 0xC4, 0xF4, 0xDD, 0x5D, 0xD0, 0xDB, 0x1F, 0x00, 0x00, 0xC0, 0xFF,
]);

const CYC = new Uint8Array([
  2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 5, 4, 5, 4, 6, 8,
  2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 6, 5, 2, 2, 4, 6,
  2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 5, 4, 5, 4, 5, 4,
  2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 6, 5, 2, 2, 3, 8,
  2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 4, 4, 5, 4, 6, 6,
  2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 4, 5, 2, 2, 4, 3,
  2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 4, 4, 5, 4, 5, 5,
  2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 5, 5, 2, 2, 3, 6,
  2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 5, 4, 5, 2, 4, 5,
  2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 5, 5, 2, 2, 12, 5,
  3, 8, 4, 5, 3, 4, 3, 6, 2, 6, 4, 4, 5, 2, 4, 4,
  2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 5, 5, 2, 2, 3, 4,
  3, 8, 4, 5, 4, 5, 4, 7, 2, 5, 6, 4, 5, 2, 4, 9,
  2, 8, 4, 5, 5, 6, 6, 7, 4, 5, 5, 5, 2, 2, 6, 3,
  2, 8, 4, 5, 3, 4, 3, 6, 2, 4, 5, 3, 4, 3, 4, 3,
  2, 8, 4, 5, 4, 5, 5, 6, 3, 4, 5, 4, 2, 2, 4, 3,
]);

const SPC_CLOCK = 1024000;
const MASTER = 21477272;

export class APU {
  constructor() {
    this.ram = new Uint8Array(0x10000);
    this.dsp = new DSP(this.ram);
    this.reset();
  }

  reset() {
    this.ram.fill(0);
    this.a = 0; this.x = 0; this.y = 0; this.sp = 0xEF;
    this.fN = false; this.fV = false; this.fP = false; this.fB = false; this.fH = false; this.fI = false; this.fZ = false; this.fC = false;
    this.portIn = new Uint8Array(4);
    this.portOut = new Uint8Array(4);
    this.iplOn = true;
    this.dspAddr = 0;
    this.timerOn = [false, false, false];
    this.timerTarget = [0, 0, 0];
    this.timerStage = [0, 0, 0];
    this.timerOut = [0, 0, 0];
    this.timerAcc = [0, 0, 0];
    this.cycles = 0;        // SPC cycles executed
    this.halted = false;
    this.dspCycleAcc = 0;
    this.dsp.reset();
    this.pc = IPL[0x3E] | (IPL[0x3F] << 8);
  }

  saveState() {
    return {
      ram: this.ram.slice(), a: this.a, x: this.x, y: this.y, sp: this.sp, pc: this.pc,
      psw: this.getPSW(), portIn: Array.from(this.portIn), portOut: Array.from(this.portOut), iplOn: this.iplOn,
      dspAddr: this.dspAddr, timerOn: this.timerOn.slice(), timerTarget: this.timerTarget.slice(),
      timerStage: this.timerStage.slice(), timerOut: this.timerOut.slice(), timerAcc: this.timerAcc.slice(),
      cycles: this.cycles, halted: this.halted, dspCycleAcc: this.dspCycleAcc, dsp: this.dsp.saveState(),
    };
  }
  loadState(s) {
    this.ram.set(s.ram);
    Object.assign(this, { a: s.a, x: s.x, y: s.y, sp: s.sp, pc: s.pc, iplOn: s.iplOn, dspAddr: s.dspAddr, cycles: s.cycles, halted: s.halted, dspCycleAcc: s.dspCycleAcc });
    this.setPSW(s.psw);
    this.portIn.set(s.portIn); this.portOut.set(s.portOut);
    this.timerOn = s.timerOn.slice(); this.timerTarget = s.timerTarget.slice(); this.timerStage = s.timerStage.slice();
    this.timerOut = s.timerOut.slice(); this.timerAcc = s.timerAcc.slice();
    this.dsp.loadState(s.dsp);
  }

  // ---- CPU side ----
  cpuRead(i) { return this.portOut[i]; }
  cpuWrite(i, v) { this.portIn[i] = v; }

  // Run the SPC700 until it has caught up with the given master-clock time
  runTo(masterTime) {
    const target = Math.floor(masterTime * SPC_CLOCK / MASTER);
    while (this.cycles < target) {
      const c = this.halted ? (target - this.cycles) : this.step();
      this.cycles += c;
      this.tickTimers(c);
      this.dspCycleAcc += c;
      if (this.dspCycleAcc >= 32) { const n = this.dspCycleAcc >> 5; this.dspCycleAcc &= 31; this.dsp.run(n); }
    }
  }

  tickTimers(c) {
    for (let t = 0; t < 3; t++) {
      const period = t === 2 ? 16 : 128;
      this.timerAcc[t] += c;
      while (this.timerAcc[t] >= period) {
        this.timerAcc[t] -= period;
        if (!this.timerOn[t]) continue;
        this.timerStage[t] = (this.timerStage[t] + 1) & 0xFF;
        if (this.timerStage[t] === this.timerTarget[t]) {
          this.timerStage[t] = 0;
          this.timerOut[t] = (this.timerOut[t] + 1) & 0x0F;
        }
      }
    }
  }

  // ---- SPC memory ----
  read(a) {
    if (a >= 0xF0 && a <= 0xFF) {
      switch (a) {
        case 0xF2: return this.dspAddr;
        case 0xF3: return this.dsp.read(this.dspAddr & 0x7F);
        case 0xF4: case 0xF5: case 0xF6: case 0xF7: return this.portIn[a - 0xF4];
        case 0xF8: case 0xF9: return this.ram[a];
        case 0xFD: case 0xFE: case 0xFF: { const t = a - 0xFD; const v = this.timerOut[t]; this.timerOut[t] = 0; return v; }
        default: return 0;
      }
    }
    if (a >= 0xFFC0 && this.iplOn) return IPL[a - 0xFFC0];
    return this.ram[a];
  }
  write(a, v) {
    if (a >= 0xF0 && a <= 0xFF) {
      switch (a) {
        case 0xF1:
          for (let t = 0; t < 3; t++) {
            const on = (v & (1 << t)) !== 0;
            if (on && !this.timerOn[t]) { this.timerStage[t] = 0; this.timerOut[t] = 0; }
            this.timerOn[t] = on;
          }
          if (v & 0x10) { this.portIn[0] = 0; this.portIn[1] = 0; }
          if (v & 0x20) { this.portIn[2] = 0; this.portIn[3] = 0; }
          this.iplOn = (v & 0x80) !== 0;
          break;
        case 0xF2: this.dspAddr = v; break;
        case 0xF3: if (this.dspAddr < 0x80) this.dsp.write(this.dspAddr, v); break;
        case 0xF4: case 0xF5: case 0xF6: case 0xF7: this.portOut[a - 0xF4] = v; break;
        case 0xFA: case 0xFB: case 0xFC: this.timerTarget[a - 0xFA] = v; break;
      }
    }
    this.ram[a] = v;
  }

  getPSW() {
    return (this.fN ? 0x80 : 0) | (this.fV ? 0x40 : 0) | (this.fP ? 0x20 : 0) | (this.fB ? 0x10 : 0) |
      (this.fH ? 0x08 : 0) | (this.fI ? 0x04 : 0) | (this.fZ ? 0x02 : 0) | (this.fC ? 0x01 : 0);
  }
  setPSW(v) {
    this.fN = (v & 0x80) !== 0; this.fV = (v & 0x40) !== 0; this.fP = (v & 0x20) !== 0; this.fB = (v & 0x10) !== 0;
    this.fH = (v & 0x08) !== 0; this.fI = (v & 0x04) !== 0; this.fZ = (v & 0x02) !== 0; this.fC = (v & 0x01) !== 0;
  }

  // ---- SPC700 helpers ----
  imm() { const v = this.read(this.pc); this.pc = (this.pc + 1) & 0xFFFF; return v; }
  imm16() { const l = this.imm(); return l | (this.imm() << 8); }
  dp(o) { return (this.fP ? 0x100 : 0) | (o & 0xFF); }
  rdDp(o) { return this.read(this.dp(o)); }
  wrDp(o, v) { this.write(this.dp(o), v & 0xFF); }
  rdDpW(o) { return this.rdDp(o) | (this.rdDp(o + 1) << 8); }
  push(v) { this.write(0x100 | this.sp, v & 0xFF); this.sp = (this.sp - 1) & 0xFF; }
  pop() { this.sp = (this.sp + 1) & 0xFF; return this.read(0x100 | this.sp); }
  pushW(v) { this.push(v >> 8); this.push(v); }
  popW() { const l = this.pop(); return l | (this.pop() << 8); }
  nz(v) { this.fN = (v & 0x80) !== 0; this.fZ = (v & 0xFF) === 0; return v & 0xFF; }

  adc(a, b) {
    const r = a + b + (this.fC ? 1 : 0);
    this.fV = (~(a ^ b) & (a ^ r) & 0x80) !== 0;
    this.fH = ((a ^ b ^ r) & 0x10) !== 0;
    this.fC = r > 0xFF;
    return this.nz(r);
  }
  sbc(a, b) { return this.adc(a, b ^ 0xFF); }
  cmp(a, b) { const r = a - b; this.fC = r >= 0; this.nz(r); }
  asl(v) { this.fC = (v & 0x80) !== 0; return this.nz(v << 1); }
  lsr(v) { this.fC = (v & 1) !== 0; return this.nz(v >> 1); }
  rol(v) { const c = this.fC ? 1 : 0; this.fC = (v & 0x80) !== 0; return this.nz((v << 1) | c); }
  ror(v) { const c = this.fC ? 0x80 : 0; this.fC = (v & 1) !== 0; return this.nz((v >> 1) | c); }

  // ALU on A with operand by group: 0 OR, 1 AND, 2 EOR, 3 CMP, 4 ADC, 5 SBC
  aluOp(g, a, b) {
    switch (g) {
      case 0: return this.nz(a | b);
      case 1: return this.nz(a & b);
      case 2: return this.nz(a ^ b);
      case 3: this.cmp(a, b); return a;
      case 4: return this.adc(a, b);
      case 5: return this.sbc(a, b);
    }
    return a;
  }

  branch(cond) {
    const o = this.imm();
    if (cond) { this.pc = (this.pc + ((o << 24) >> 24)) & 0xFFFF; return 2; }
    return 0;
  }

  memBit() { const w = this.imm16(); return [w & 0x1FFF, w >> 13]; }

  // operand address for column modes of the ALU rows
  // returns value of operand for read ALU ops (cols 4..8 / 14..17)
  aluSrc(col) {
    switch (col) {
      case 0x04: return this.rdDp(this.imm());
      case 0x05: return this.read(this.imm16());
      case 0x06: return this.rdDp(this.x);
      case 0x07: { const p = (this.imm() + this.x) & 0xFF; return this.read(this.rdDp(p) | (this.rdDp(p + 1) << 8)); }
      case 0x08: return this.imm();
      case 0x14: return this.rdDp(this.imm() + this.x);
      case 0x15: return this.read((this.imm16() + this.x) & 0xFFFF);
      case 0x16: return this.read((this.imm16() + this.y) & 0xFFFF);
      case 0x17: { const p = this.imm(); return this.read(((this.rdDp(p) | (this.rdDp(p + 1) << 8)) + this.y) & 0xFFFF); }
    }
    return 0;
  }

  step() {
    const op = this.imm();
    let extra = 0;
    const lo = op & 0x0F, hi = op >> 4;

    // ALU rows: OR(0x), AND(2x), EOR(4x), CMP(6x), ADC(8x), SBC(Ax) and their odd rows
    if (hi < 0xC && (hi & 1) === 0 && lo >= 0x4 && lo <= 0x9 || hi < 0xC && (hi & 1) === 1 && lo >= 0x4 && lo <= 0x9) {
      const g = hi >> 1;
      const odd = hi & 1;
      if (!odd) {
        if (lo <= 0x8) { const v = this.aluSrc(lo); this.a = this.aluOp(g, this.a, v); return CYC[op]; }
        // lo == 9: dd, ds  (op ss dd)
        const s = this.rdDp(this.imm()); const da = this.imm(); const d = this.rdDp(da);
        const r = this.aluOp(g, d, s); if (g !== 3) this.wrDp(da, r);
        return CYC[op];
      } else {
        if (lo <= 0x7) { const v = this.aluSrc(0x10 | lo); this.a = this.aluOp(g, this.a, v); return CYC[op]; }
        if (lo === 0x8) { const i = this.imm(); const da = this.imm(); const r = this.aluOp(g, this.rdDp(da), i); if (g !== 3) this.wrDp(da, r); return CYC[op]; }
        // lo == 9: (X), (Y)
        const s = this.rdDp(this.y); const d = this.rdDp(this.x);
        const r = this.aluOp(g, d, s); if (g !== 3) this.wrDp(this.x, r);
        return CYC[op];
      }
    }

    // bit ops in columns 1, 2, 3
    if (lo === 0x01) { // TCALL n
      this.pushW(this.pc);
      const v = 0xFFDE - (hi << 1);
      this.pc = this.read(v) | (this.read(v + 1) << 8);
      return CYC[op];
    }
    if (lo === 0x02) { // SET1/CLR1 d.b
      const bit = hi >> 1; const d = this.imm(); let v = this.rdDp(d);
      if (hi & 1) v &= ~(1 << bit); else v |= (1 << bit);
      this.wrDp(d, v); return CYC[op];
    }
    if (lo === 0x03) { // BBS/BBC d.b, r
      const bit = hi >> 1; const v = this.rdDp(this.imm());
      const set = (v & (1 << bit)) !== 0;
      extra = this.branch((hi & 1) ? !set : set);
      return CYC[op] + extra;
    }

    switch (op) {
      case 0x00: break; // NOP
      case 0x0A: { const [a, b] = this.memBit(); if ((this.read(a) >> b) & 1) this.fC = true; break; }
      case 0x2A: { const [a, b] = this.memBit(); if (!((this.read(a) >> b) & 1)) this.fC = true; break; }
      case 0x4A: { const [a, b] = this.memBit(); if (!((this.read(a) >> b) & 1)) this.fC = false; break; }
      case 0x6A: { const [a, b] = this.memBit(); if ((this.read(a) >> b) & 1) this.fC = false; break; }
      case 0x8A: { const [a, b] = this.memBit(); if ((this.read(a) >> b) & 1) this.fC = !this.fC; break; }
      case 0xAA: { const [a, b] = this.memBit(); this.fC = ((this.read(a) >> b) & 1) === 1; break; }
      case 0xCA: { const [a, b] = this.memBit(); let v = this.read(a); v = this.fC ? (v | (1 << b)) : (v & ~(1 << b)); this.write(a, v & 0xFF); break; }
      case 0xEA: { const [a, b] = this.memBit(); this.write(a, (this.read(a) ^ (1 << b)) & 0xFF); break; }

      // shifts / inc / dec on memory
      case 0x0B: { const d = this.imm(); this.wrDp(d, this.asl(this.rdDp(d))); break; }
      case 0x0C: { const a = this.imm16(); this.write(a, this.asl(this.read(a))); break; }
      case 0x1B: { const d = this.imm() + this.x; this.wrDp(d, this.asl(this.rdDp(d))); break; }
      case 0x1C: this.a = this.asl(this.a); break;
      case 0x2B: { const d = this.imm(); this.wrDp(d, this.rol(this.rdDp(d))); break; }
      case 0x2C: { const a = this.imm16(); this.write(a, this.rol(this.read(a))); break; }
      case 0x3B: { const d = this.imm() + this.x; this.wrDp(d, this.rol(this.rdDp(d))); break; }
      case 0x3C: this.a = this.rol(this.a); break;
      case 0x4B: { const d = this.imm(); this.wrDp(d, this.lsr(this.rdDp(d))); break; }
      case 0x4C: { const a = this.imm16(); this.write(a, this.lsr(this.read(a))); break; }
      case 0x5B: { const d = this.imm() + this.x; this.wrDp(d, this.lsr(this.rdDp(d))); break; }
      case 0x5C: this.a = this.lsr(this.a); break;
      case 0x6B: { const d = this.imm(); this.wrDp(d, this.ror(this.rdDp(d))); break; }
      case 0x6C: { const a = this.imm16(); this.write(a, this.ror(this.read(a))); break; }
      case 0x7B: { const d = this.imm() + this.x; this.wrDp(d, this.ror(this.rdDp(d))); break; }
      case 0x7C: this.a = this.ror(this.a); break;
      case 0x8B: { const d = this.imm(); this.wrDp(d, this.nz(this.rdDp(d) - 1)); break; }
      case 0x8C: { const a = this.imm16(); this.write(a, this.nz(this.read(a) - 1)); break; }
      case 0x9B: { const d = this.imm() + this.x; this.wrDp(d, this.nz(this.rdDp(d) - 1)); break; }
      case 0x9C: this.a = this.nz(this.a - 1); break;
      case 0xAB: { const d = this.imm(); this.wrDp(d, this.nz(this.rdDp(d) + 1)); break; }
      case 0xAC: { const a = this.imm16(); this.write(a, this.nz(this.read(a) + 1)); break; }
      case 0xBB: { const d = this.imm() + this.x; this.wrDp(d, this.nz(this.rdDp(d) + 1)); break; }
      case 0xBC: this.a = this.nz(this.a + 1); break;
      case 0x1D: this.x = this.nz(this.x - 1); break;
      case 0x3D: this.x = this.nz(this.x + 1); break;
      case 0xDC: this.y = this.nz(this.y - 1); break;
      case 0xFC: this.y = this.nz(this.y + 1); break;

      // 16-bit ops
      case 0x1A: case 0x3A: { // DECW / INCW
        const d = this.imm();
        let w = this.rdDp(d) | (this.rdDp(d + 1) << 8);
        w = (w + (op === 0x3A ? 1 : -1)) & 0xFFFF;
        this.wrDp(d, w); this.wrDp(d + 1, w >> 8);
        this.fN = (w & 0x8000) !== 0; this.fZ = w === 0;
        break;
      }
      case 0x5A: { // CMPW YA, d
        const w = this.rdDpW(this.imm()); const ya = (this.y << 8) | this.a; const r = ya - w;
        this.fC = r >= 0; this.fN = (r & 0x8000) !== 0; this.fZ = (r & 0xFFFF) === 0;
        break;
      }
      case 0x7A: { // ADDW
        const w = this.rdDpW(this.imm()); const ya = (this.y << 8) | this.a; const r = ya + w;
        this.fV = (~(ya ^ w) & (ya ^ r) & 0x8000) !== 0;
        this.fH = ((ya ^ w ^ r) & 0x1000) !== 0;
        this.fC = r > 0xFFFF;
        this.a = r & 0xFF; this.y = (r >> 8) & 0xFF;
        this.fN = (r & 0x8000) !== 0; this.fZ = (r & 0xFFFF) === 0;
        break;
      }
      case 0x9A: { // SUBW
        const w = this.rdDpW(this.imm()); const ya = (this.y << 8) | this.a; const r = ya - w;
        this.fV = ((ya ^ w) & (ya ^ r) & 0x8000) !== 0;
        this.fH = ((ya ^ w ^ r) & 0x1000) === 0;
        this.fC = r >= 0;
        this.a = r & 0xFF; this.y = (r >> 8) & 0xFF;
        this.fN = (r & 0x8000) !== 0; this.fZ = (r & 0xFFFF) === 0;
        break;
      }
      case 0xBA: { // MOVW YA, d
        const w = this.rdDpW(this.imm()); this.a = w & 0xFF; this.y = w >> 8;
        this.fN = (w & 0x8000) !== 0; this.fZ = w === 0;
        break;
      }
      case 0xDA: { const d = this.imm(); this.wrDp(d, this.a); this.wrDp(d + 1, this.y); break; }

      // compares of X / Y
      case 0x1E: this.cmp(this.x, this.read(this.imm16())); break;
      case 0x3E: this.cmp(this.x, this.rdDp(this.imm())); break;
      case 0x5E: this.cmp(this.y, this.read(this.imm16())); break;
      case 0x7E: this.cmp(this.y, this.rdDp(this.imm())); break;
      case 0xAD: this.cmp(this.y, this.imm()); break;
      case 0xC8: this.cmp(this.x, this.imm()); break;

      // test-and-set
      case 0x0E: { const a = this.imm16(); const v = this.read(a); this.nz(this.a - v); this.write(a, v | this.a); break; }
      case 0x4E: { const a = this.imm16(); const v = this.read(a); this.nz(this.a - v); this.write(a, v & ~this.a & 0xFF); break; }

      // flow
      case 0x10: extra = this.branch(!this.fN); break;
      case 0x30: extra = this.branch(this.fN); break;
      case 0x50: extra = this.branch(!this.fV); break;
      case 0x70: extra = this.branch(this.fV); break;
      case 0x90: extra = this.branch(!this.fC); break;
      case 0xB0: extra = this.branch(this.fC); break;
      case 0xD0: extra = this.branch(!this.fZ); break;
      case 0xF0: extra = this.branch(this.fZ); break;
      case 0x2F: extra = this.branch(true); break;
      case 0x2E: { const v = this.rdDp(this.imm()); extra = this.branch(this.a !== v); break; }
      case 0xDE: { const v = this.rdDp(this.imm() + this.x); extra = this.branch(this.a !== v); break; }
      case 0x6E: { const d = this.imm(); const v = (this.rdDp(d) - 1) & 0xFF; this.wrDp(d, v); extra = this.branch(v !== 0); break; }
      case 0xFE: { this.y = (this.y - 1) & 0xFF; extra = this.branch(this.y !== 0); break; }
      case 0x5F: this.pc = this.imm16(); break;
      case 0x1F: { const a = (this.imm16() + this.x) & 0xFFFF; this.pc = this.read(a) | (this.read((a + 1) & 0xFFFF) << 8); break; }
      case 0x3F: { const a = this.imm16(); this.pushW(this.pc); this.pc = a; break; }
      case 0x4F: { const u = this.imm(); this.pushW(this.pc); this.pc = 0xFF00 | u; break; }
      case 0x6F: this.pc = this.popW(); break;
      case 0x7F: this.setPSW(this.pop()); this.pc = this.popW(); break;
      case 0x0F: {
        this.pushW(this.pc); this.push(this.getPSW());
        this.fB = true; this.fI = false;
        this.pc = this.read(0xFFDE) | (this.read(0xFFDF) << 8);
        break;
      }

      // stack
      case 0x0D: this.push(this.getPSW()); break;
      case 0x2D: this.push(this.a); break;
      case 0x4D: this.push(this.x); break;
      case 0x6D: this.push(this.y); break;
      case 0x8E: this.setPSW(this.pop()); break;
      case 0xAE: this.a = this.pop(); break;
      case 0xCE: this.x = this.pop(); break;
      case 0xEE: this.y = this.pop(); break;

      // flags
      case 0x20: this.fP = false; break;
      case 0x40: this.fP = true; break;
      case 0x60: this.fC = false; break;
      case 0x80: this.fC = true; break;
      case 0xA0: this.fI = true; break;
      case 0xC0: this.fI = false; break;
      case 0xE0: this.fV = false; this.fH = false; break;
      case 0xED: this.fC = !this.fC; break;

      // register moves
      case 0x5D: this.x = this.nz(this.a); break;
      case 0x7D: this.a = this.nz(this.x); break;
      case 0x9D: this.x = this.nz(this.sp); break;
      case 0xBD: this.sp = this.x; break;
      case 0xDD: this.a = this.nz(this.y); break;
      case 0xFD: this.y = this.nz(this.a); break;

      // loads
      case 0x8D: this.y = this.nz(this.imm()); break;
      case 0xCD: this.x = this.nz(this.imm()); break;
      case 0xE8: this.a = this.nz(this.imm()); break;
      case 0xE4: this.a = this.nz(this.rdDp(this.imm())); break;
      case 0xE5: this.a = this.nz(this.read(this.imm16())); break;
      case 0xE6: this.a = this.nz(this.rdDp(this.x)); break;
      case 0xE7: this.a = this.nz(this.aluSrc(0x07)); break;
      case 0xF4: this.a = this.nz(this.rdDp(this.imm() + this.x)); break;
      case 0xF5: this.a = this.nz(this.read((this.imm16() + this.x) & 0xFFFF)); break;
      case 0xF6: this.a = this.nz(this.read((this.imm16() + this.y) & 0xFFFF)); break;
      case 0xF7: this.a = this.nz(this.aluSrc(0x17)); break;
      case 0xBF: this.a = this.nz(this.rdDp(this.x)); this.x = (this.x + 1) & 0xFF; break;
      case 0xE9: this.x = this.nz(this.read(this.imm16())); break;
      case 0xF8: this.x = this.nz(this.rdDp(this.imm())); break;
      case 0xF9: this.x = this.nz(this.rdDp(this.imm() + this.y)); break;
      case 0xEB: this.y = this.nz(this.rdDp(this.imm())); break;
      case 0xEC: this.y = this.nz(this.read(this.imm16())); break;
      case 0xFB: this.y = this.nz(this.rdDp(this.imm() + this.x)); break;

      // stores
      case 0x8F: { const i = this.imm(); const d = this.imm(); this.wrDp(d, i); break; }
      case 0xFA: { const s = this.rdDp(this.imm()); const d = this.imm(); this.wrDp(d, s); break; }
      case 0xC4: this.wrDp(this.imm(), this.a); break;
      case 0xC5: this.write(this.imm16(), this.a); break;
      case 0xC6: this.wrDp(this.x, this.a); break;
      case 0xC7: { const p = (this.imm() + this.x) & 0xFF; this.write(this.rdDp(p) | (this.rdDp(p + 1) << 8), this.a); break; }
      case 0xD4: this.wrDp(this.imm() + this.x, this.a); break;
      case 0xD5: this.write((this.imm16() + this.x) & 0xFFFF, this.a); break;
      case 0xD6: this.write((this.imm16() + this.y) & 0xFFFF, this.a); break;
      case 0xD7: { const p = this.imm(); this.write(((this.rdDp(p) | (this.rdDp(p + 1) << 8)) + this.y) & 0xFFFF, this.a); break; }
      case 0xAF: this.wrDp(this.x, this.a); this.x = (this.x + 1) & 0xFF; break;
      case 0xC9: this.write(this.imm16(), this.x); break;
      case 0xD8: this.wrDp(this.imm(), this.x); break;
      case 0xD9: this.wrDp(this.imm() + this.y, this.x); break;
      case 0xCB: this.wrDp(this.imm(), this.y); break;
      case 0xCC: this.write(this.imm16(), this.y); break;
      case 0xDB: this.wrDp(this.imm() + this.x, this.y); break;

      // math
      case 0xCF: { const r = this.y * this.a; this.a = r & 0xFF; this.y = r >> 8; this.nz(this.y); break; }
      case 0x9E: {
        const ya = (this.y << 8) | this.a, x = this.x;
        this.fV = this.y >= x;
        this.fH = (this.y & 15) >= (x & 15);
        let a, y;
        if (this.y < (x << 1)) { a = Math.floor(ya / x); y = ya % x; }
        else { a = 255 - Math.floor((ya - (x << 9)) / (256 - x)); y = x + ((ya - (x << 9)) % (256 - x)); }
        this.a = a & 0xFF; this.y = y & 0xFF; this.nz(this.a);
        break;
      }
      case 0x9F: this.a = this.nz((this.a >> 4) | (this.a << 4)); break;
      case 0xDF: {
        if (this.fC || this.a > 0x99) { this.a = (this.a + 0x60) & 0xFF; this.fC = true; }
        if (this.fH || (this.a & 15) > 9) this.a = (this.a + 6) & 0xFF;
        this.nz(this.a); break;
      }
      case 0xBE: {
        if (!this.fC || this.a > 0x99) { this.a = (this.a - 0x60) & 0xFF; this.fC = false; }
        if (!this.fH || (this.a & 15) > 9) this.a = (this.a - 6) & 0xFF;
        this.nz(this.a); break;
      }

      case 0xEF: case 0xFF: this.halted = true; this.pc = (this.pc - 1) & 0xFFFF; break; // SLEEP / STOP
      default: break;
    }
    return CYC[op] + extra;
  }
}
