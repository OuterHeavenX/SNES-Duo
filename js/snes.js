// SNES system: memory bus, timing / scanline scheduler, DMA + HDMA, interrupts, math unit, joypads.
import { CPU } from './cpu.js';
import { PPU } from './ppu.js';
import { APU } from './apu.js';
import { Cart } from './cart.js';

const T_OPEN = 0, T_ROM = 1, T_SRAM = 2, T_WRAM = 3, T_IO = 4;
const LINE_CYCLES = 1364;
const RENDER_CYCLE = 1096; // start of h-blank (dot 274)
const DMA_OFFSETS = [[0], [0, 1], [0, 0], [0, 0, 1, 1], [0, 1, 2, 3], [0, 1, 0, 1], [0, 0], [0, 0, 1, 1]];

export const MASTER_CLOCK = 21477272;

export class SNES {
  constructor() {
    this.wram = new Uint8Array(0x20000);
    this.ptype = new Uint8Array(2048);
    this.pbase = new Int32Array(2048);
    this.pspeed = new Uint8Array(2048);
    this.cpu = new CPU(this);
    this.ppu = new PPU(this);
    this.apu = new APU();
    this.cart = null;
    this.rom = new Uint8Array(0x8000);
    this.sram = new Uint8Array(0);
    this.sramMask = 0;
    this.sramDirty = false;
    this.pads = [0, 0];
    this.dma = [];
    for (let i = 0; i < 8; i++) this.dma.push({ ctrl: 0xFF, bbad: 0xFF, a1t: 0xFFFF, a1b: 0xFF, das: 0xFFFF, dasb: 0xFF, a2a: 0xFFFF, ntrl: 0xFF, unused: 0xFF, doTransfer: false, terminated: true });
    this.resetState();
  }

  resetState() {
    this.cycles = 0; this.lineStart = 0; this.vcount = 0; this.frame = 0;
    this.mdr = 0;
    this.nmitimen = 0; this.nmiFlag = false; this.irqFlag = false;
    this.htime = 0x1FF; this.vtime = 0x1FF;
    this.wrio = 0xFF;
    this.mpyA = 0xFF; this.mpyB = 0; this.dividend = 0xFFFF; this.mpyResult = 0; this.divResult = 0;
    this.hdmaen = 0; this.fastRom = false;
    this.wmadd = 0;
    this.joyLatch = 0; this.joyShift = [0, 0];
    this.autoJoy = [0, 0, 0, 0];
    this.autoJoyBusy = 0;
    this.inVblank = false;
    this.frameDone = false;
    this.vblankStart = 225;
  }

  loadRom(data) {
    const cart = new Cart(data);
    this.cart = cart;
    this.rom = cart.rom;
    this.sram = cart.sram;
    this.sramMask = cart.sram.length ? cart.sram.length - 1 : 0;
    this.buildMap();
    this.reset(true);
    return cart;
  }

  reset(hard) {
    if (hard) {
      this.wram.fill(0x55);
      this.apu.reset();
      this.ppu.reset();
      this.cpu = new CPU(this);
      for (const d of this.dma) Object.assign(d, { ctrl: 0xFF, bbad: 0xFF, a1t: 0xFFFF, a1b: 0xFF, das: 0xFFFF, dasb: 0xFF, a2a: 0xFFFF, ntrl: 0xFF, doTransfer: false, terminated: true });
    } else {
      this.apu.reset();
      this.ppu.reset();
    }
    this.resetState();
    this.updateSpeeds();
    this.cpu.reset();
  }

  buildMap() {
    const c = this.cart, map = c.mapping;
    const hasSram = c.sram.length > 0;
    for (let bank = 0; bank < 256; bank++) {
      for (let p = 0; p < 8; p++) {
        const idx = bank * 8 + p, addr = p * 0x2000;
        let t = T_OPEN, base = 0;
        if (bank === 0x7E || bank === 0x7F) { t = T_WRAM; base = (bank - 0x7E) * 0x10000 + addr; }
        else if ((bank & 0x40) === 0) {
          if (p === 0) { t = T_WRAM; base = 0; }
          else if (p === 1 || p === 2) { t = T_IO; }
          else if (p === 3) {
            if ((map === 'hirom' || map === 'exhirom') && (bank & 0x20) && hasSram) { t = T_SRAM; base = (bank & 0x1F) * 0x2000; }
          } else {
            t = T_ROM;
            if (map === 'lorom') base = (bank & 0x7F) * 0x8000 + (addr - 0x8000);
            else if (map === 'hirom') base = (bank & 0x3F) * 0x10000 + addr;
            else base = (bank & 0x80 ? 0 : 0x400000) + (bank & 0x3F) * 0x10000 + addr;
          }
        } else {
          if (map === 'lorom') {
            if (p < 4 && (bank & 0x7F) >= 0x70 && hasSram) { t = T_SRAM; base = (bank & 0x0F) * 0x8000 + addr; }
            else { t = T_ROM; base = (bank & 0x7F) * 0x8000 + (addr & 0x7FFF); }
          } else if (map === 'hirom') { t = T_ROM; base = (bank & 0x3F) * 0x10000 + addr; }
          else { t = T_ROM; base = (bank & 0x80 ? 0 : 0x400000) + (bank & 0x3F) * 0x10000 + addr; }
        }
        if (t === T_ROM) base = c.mirror(base);
        this.ptype[idx] = t; this.pbase[idx] = base;
      }
    }
  }

  updateSpeeds() {
    for (let bank = 0; bank < 256; bank++) {
      for (let p = 0; p < 8; p++) {
        const idx = bank * 8 + p;
        let s = 8;
        if (bank >= 0x80 && this.fastRom && this.ptype[idx] === T_ROM && (bank >= 0xC0 || p >= 4)) s = 6;
        this.pspeed[idx] = s;
      }
    }
  }

  // ---------- CPU bus ----------
  idle() { this.cycles += 6; }

  read(a) {
    const idx = a >>> 13;
    let v;
    switch (this.ptype[idx]) {
      case T_ROM: this.cycles += this.pspeed[idx]; v = this.rom[this.pbase[idx] + (a & 0x1FFF)]; break;
      case T_WRAM: this.cycles += 8; v = this.wram[this.pbase[idx] + (a & 0x1FFF)]; break;
      case T_SRAM: this.cycles += 8; v = this.sram[(this.pbase[idx] + (a & 0x1FFF)) & this.sramMask]; break;
      case T_IO: {
        const ad = a & 0xFFFF;
        this.cycles += (ad >= 0x4000 && ad < 0x4200) ? 12 : 6;
        v = this.readIO(ad);
        break;
      }
      default: this.cycles += 8; v = this.mdr;
    }
    this.mdr = v;
    return v;
  }

  write(a, v) {
    const idx = a >>> 13;
    this.mdr = v;
    switch (this.ptype[idx]) {
      case T_ROM: this.cycles += this.pspeed[idx]; break;
      case T_WRAM: this.cycles += 8; this.wram[this.pbase[idx] + (a & 0x1FFF)] = v; break;
      case T_SRAM: {
        this.cycles += 8;
        const o = (this.pbase[idx] + (a & 0x1FFF)) & this.sramMask;
        if (this.sram[o] !== v) { this.sram[o] = v; this.sramDirty = true; }
        break;
      }
      case T_IO: {
        const ad = a & 0xFFFF;
        this.cycles += (ad >= 0x4000 && ad < 0x4200) ? 12 : 6;
        this.writeIO(ad, v);
        break;
      }
      default: this.cycles += 8;
    }
  }

  // Bus access for DMA (no cycle cost here; DMA adds its own)
  dmaReadA(a) {
    const idx = a >>> 13;
    const ad = a & 0xFFFF;
    switch (this.ptype[idx]) {
      case T_ROM: return this.rom[this.pbase[idx] + (a & 0x1FFF)];
      case T_WRAM: return this.wram[this.pbase[idx] + (a & 0x1FFF)];
      case T_SRAM: return this.sram[(this.pbase[idx] + (a & 0x1FFF)) & this.sramMask];
      case T_IO:
        // A-bus cannot access B-bus or DMA registers
        if ((ad >= 0x2100 && ad < 0x2200) || (ad >= 0x4300 && ad < 0x4380) || ad === 0x420B || ad === 0x420C) return this.mdr;
        return this.readIO(ad);
    }
    return this.mdr;
  }
  dmaWriteA(a, v) {
    const idx = a >>> 13;
    const ad = a & 0xFFFF;
    switch (this.ptype[idx]) {
      case T_WRAM: this.wram[this.pbase[idx] + (a & 0x1FFF)] = v; break;
      case T_SRAM: { const o = (this.pbase[idx] + (a & 0x1FFF)) & this.sramMask; if (this.sram[o] !== v) { this.sram[o] = v; this.sramDirty = true; } break; }
      case T_IO:
        if ((ad >= 0x2100 && ad < 0x2200) || (ad >= 0x4300 && ad < 0x4380) || ad === 0x420B || ad === 0x420C) return;
        this.writeIO(ad, v); break;
    }
  }
  readB(b) {
    const ad = 0x2100 | b;
    if (b === 0x80) return this.mdr; // WRAM->WRAM via DMA does not work
    return this.readIO(ad);
  }
  writeB(b, v) {
    if (b === 0x80 && false) return;
    this.writeIO(0x2100 | b, v);
  }

  syncApu() { this.apu.runTo(this.lineStart + this.cycles); }

  readIO(a) {
    if (a < 0x2100) return this.mdr;
    if (a < 0x2140) return this.ppu.read(a & 0xFF);
    if (a < 0x2180) { this.syncApu(); return this.apu.cpuRead(a & 3); }
    if (a === 0x2180) { const v = this.wram[this.wmadd]; this.wmadd = (this.wmadd + 1) & 0x1FFFF; return v; }
    if (a < 0x4000) return this.mdr;
    if (a === 0x4016) {
      const v = (this.joyShift[0] >> 15) & 1;
      this.joyShift[0] = ((this.joyShift[0] << 1) | 1) & 0xFFFF;
      return (this.mdr & 0xFC) | v;
    }
    if (a === 0x4017) {
      const v = (this.joyShift[1] >> 15) & 1;
      this.joyShift[1] = ((this.joyShift[1] << 1) | 1) & 0xFFFF;
      return (this.mdr & 0xE0) | 0x1C | v;
    }
    if (a < 0x4200) return this.mdr;
    switch (a) {
      case 0x4210: { const v = (this.nmiFlag ? 0x80 : 0) | (this.mdr & 0x70) | 0x02; this.nmiFlag = false; return v; }
      case 0x4211: { const v = (this.irqFlag ? 0x80 : 0) | (this.mdr & 0x7F); this.irqFlag = false; this.cpu.irqLine = false; return v; }
      case 0x4212: {
        let v = this.mdr & 0x3E;
        if (this.inVblank) v |= 0x80;
        if (this.cycles >= RENDER_CYCLE || this.cycles < 16) v |= 0x40;
        if (this.autoJoyBusy > 0) v |= 0x01;
        return v;
      }
      case 0x4213: return this.wrio;
      case 0x4214: return this.divResult & 0xFF;
      case 0x4215: return this.divResult >> 8;
      case 0x4216: return this.mpyResult & 0xFF;
      case 0x4217: return this.mpyResult >> 8;
      case 0x4218: return this.autoJoy[0] & 0xFF;
      case 0x4219: return this.autoJoy[0] >> 8;
      case 0x421A: return this.autoJoy[1] & 0xFF;
      case 0x421B: return this.autoJoy[1] >> 8;
      case 0x421C: case 0x421D: case 0x421E: case 0x421F: return 0;
    }
    if (a >= 0x4300 && a < 0x4380) {
      const d = this.dma[(a >> 4) & 7];
      switch (a & 0xF) {
        case 0x0: return d.ctrl;
        case 0x1: return d.bbad;
        case 0x2: return d.a1t & 0xFF;
        case 0x3: return d.a1t >> 8;
        case 0x4: return d.a1b;
        case 0x5: return d.das & 0xFF;
        case 0x6: return d.das >> 8;
        case 0x7: return d.dasb;
        case 0x8: return d.a2a & 0xFF;
        case 0x9: return d.a2a >> 8;
        case 0xA: return d.ntrl;
        case 0xB: case 0xF: return d.unused;
      }
    }
    return this.mdr;
  }

  writeIO(a, v) {
    if (a < 0x2100) return;
    if (a < 0x2140) { this.ppu.write(a & 0xFF, v); return; }
    if (a < 0x2180) { this.syncApu(); this.apu.cpuWrite(a & 3, v); return; }
    switch (a) {
      case 0x2180: this.wram[this.wmadd] = v; this.wmadd = (this.wmadd + 1) & 0x1FFFF; return;
      case 0x2181: this.wmadd = (this.wmadd & 0x1FF00) | v; return;
      case 0x2182: this.wmadd = (this.wmadd & 0x100FF) | (v << 8); return;
      case 0x2183: this.wmadd = (this.wmadd & 0x0FFFF) | ((v & 1) << 16); return;
      case 0x4016: {
        const nl = v & 1;
        if (nl) { this.joyShift[0] = this.pads[0]; this.joyShift[1] = this.pads[1]; }
        this.joyLatch = nl;
        return;
      }
      case 0x4200: {
        const wasNmi = this.nmitimen & 0x80;
        this.nmitimen = v;
        if (!wasNmi && (v & 0x80) && this.nmiFlag) this.cpu.nmiPending = true;
        if (!(v & 0x30)) { this.irqFlag = false; this.cpu.irqLine = false; }
        return;
      }
      case 0x4201:
        if ((this.wrio & 0x80) && !(v & 0x80)) this.ppu.latchCounters(this.cycles >> 2, this.vcount);
        this.wrio = v; return;
      case 0x4202: this.mpyA = v; return;
      case 0x4203: this.mpyB = v; this.mpyResult = this.mpyA * v; this.divResult = v; return;
      case 0x4204: this.dividend = (this.dividend & 0xFF00) | v; return;
      case 0x4205: this.dividend = (this.dividend & 0x00FF) | (v << 8); return;
      case 0x4206:
        if (v === 0) { this.divResult = 0xFFFF; this.mpyResult = this.dividend; }
        else { this.divResult = Math.floor(this.dividend / v); this.mpyResult = this.dividend % v; }
        return;
      case 0x4207: this.htime = (this.htime & 0x100) | v; return;
      case 0x4208: this.htime = (this.htime & 0xFF) | ((v & 1) << 8); return;
      case 0x4209: this.vtime = (this.vtime & 0x100) | v; return;
      case 0x420A: this.vtime = (this.vtime & 0xFF) | ((v & 1) << 8); return;
      case 0x420B: if (v) this.runDma(v); return;
      case 0x420C: this.hdmaen = v; return;
      case 0x420D: { const f = (v & 1) === 1; if (f !== this.fastRom) { this.fastRom = f; this.updateSpeeds(); } return; }
    }
    if (a >= 0x4300 && a < 0x4380) {
      const d = this.dma[(a >> 4) & 7];
      switch (a & 0xF) {
        case 0x0: d.ctrl = v; break;
        case 0x1: d.bbad = v; break;
        case 0x2: d.a1t = (d.a1t & 0xFF00) | v; break;
        case 0x3: d.a1t = (d.a1t & 0x00FF) | (v << 8); break;
        case 0x4: d.a1b = v; break;
        case 0x5: d.das = (d.das & 0xFF00) | v; break;
        case 0x6: d.das = (d.das & 0x00FF) | (v << 8); break;
        case 0x7: d.dasb = v; break;
        case 0x8: d.a2a = (d.a2a & 0xFF00) | v; break;
        case 0x9: d.a2a = (d.a2a & 0x00FF) | (v << 8); break;
        case 0xA: d.ntrl = v; break;
        case 0xB: case 0xF: d.unused = v; break;
      }
    }
  }

  // ---------- DMA ----------
  runDma(mask) {
    this.cycles += 18;
    for (let ch = 0; ch < 8; ch++) {
      if (!(mask & (1 << ch))) continue;
      const d = this.dma[ch];
      this.cycles += 8;
      const offs = DMA_OFFSETS[d.ctrl & 7];
      const toA = (d.ctrl & 0x80) !== 0;
      const step = (d.ctrl & 0x08) ? 0 : ((d.ctrl & 0x10) ? -1 : 1);
      let i = 0;
      do {
        const b = (d.bbad + offs[i & (offs.length - 1)]) & 0xFF;
        const aAddr = (d.a1b << 16) | d.a1t;
        if (toA) this.dmaWriteA(aAddr, this.readB(b));
        else this.writeB(b, this.dmaReadA(aAddr));
        d.a1t = (d.a1t + step) & 0xFFFF;
        d.das = (d.das - 1) & 0xFFFF;
        this.cycles += 8;
        i++;
      } while (d.das !== 0);
    }
  }

  hdmaInit() {
    for (let ch = 0; ch < 8; ch++) {
      const d = this.dma[ch];
      d.doTransfer = false; d.terminated = true;
      if (!(this.hdmaen & (1 << ch))) continue;
      d.a2a = d.a1t;
      d.ntrl = this.dmaReadA((d.a1b << 16) | d.a2a); d.a2a = (d.a2a + 1) & 0xFFFF;
      if (d.ctrl & 0x40) {
        const lo = this.dmaReadA((d.a1b << 16) | d.a2a); d.a2a = (d.a2a + 1) & 0xFFFF;
        const hi = this.dmaReadA((d.a1b << 16) | d.a2a); d.a2a = (d.a2a + 1) & 0xFFFF;
        d.das = lo | (hi << 8);
      }
      d.terminated = d.ntrl === 0;
      d.doTransfer = !d.terminated;
      this.cycles += 8;
    }
  }

  hdmaLine() {
    let any = false;
    for (let ch = 0; ch < 8; ch++) {
      const d = this.dma[ch];
      if (!(this.hdmaen & (1 << ch)) || d.terminated) continue;
      any = true;
      this.cycles += 8;
      if (d.doTransfer) {
        const offs = DMA_OFFSETS[d.ctrl & 7];
        const indirect = (d.ctrl & 0x40) !== 0;
        const toA = (d.ctrl & 0x80) !== 0;
        for (let i = 0; i < offs.length; i++) {
          const b = (d.bbad + offs[i]) & 0xFF;
          let aAddr;
          if (indirect) { aAddr = (d.dasb << 16) | d.das; d.das = (d.das + 1) & 0xFFFF; }
          else { aAddr = (d.a1b << 16) | d.a2a; d.a2a = (d.a2a + 1) & 0xFFFF; }
          if (toA) this.dmaWriteA(aAddr, this.readB(b));
          else this.writeB(b, this.dmaReadA(aAddr));
          this.cycles += 8;
        }
      }
      d.ntrl = (d.ntrl - 1) & 0xFF;
      d.doTransfer = (d.ntrl & 0x80) !== 0;
      if ((d.ntrl & 0x7F) === 0) {
        d.ntrl = this.dmaReadA((d.a1b << 16) | d.a2a); d.a2a = (d.a2a + 1) & 0xFFFF;
        if (d.ctrl & 0x40) {
          const lo = this.dmaReadA((d.a1b << 16) | d.a2a); d.a2a = (d.a2a + 1) & 0xFFFF;
          const hi = this.dmaReadA((d.a1b << 16) | d.a2a); d.a2a = (d.a2a + 1) & 0xFFFF;
          d.das = lo | (hi << 8);
        }
        if (d.ntrl === 0) d.terminated = true;
        d.doTransfer = true;
      }
    }
    if (any) this.cycles += 18;
  }

  // ---------- scheduler ----------
  runTo(target) {
    const cpu = this.cpu;
    while (this.cycles < target) {
      if (cpu.waiting || cpu.stopped) {
        if (cpu.nmiPending || cpu.irqLine) { cpu.step(); continue; }
        this.cycles = target; break;
      }
      cpu.step();
    }
  }

  hIrqCycle() {
    // returns master-cycle position of the H/V timer IRQ on this line, or -1
    const mode = (this.nmitimen >> 4) & 3;
    if (!mode) return -1;
    if (mode === 1) return this.htime <= 339 ? this.htime * 4 + 14 : -1;
    if (this.vcount !== this.vtime) return -1;
    if (mode === 2) return 10;
    return this.htime <= 339 ? this.htime * 4 + 14 : -1;
  }

  runLine() {
    const line = this.vcount;
    const irqAt = this.hIrqCycle();
    let renderDone = false;
    if (irqAt >= 0 && irqAt < RENDER_CYCLE) {
      this.runTo(irqAt);
      this.irqFlag = true; this.cpu.irqLine = true;
    }
    this.runTo(RENDER_CYCLE);
    if (line >= 1 && line < this.vblankStart) this.ppu.renderLine(line);
    if (line < this.vblankStart) this.hdmaLine();
    if (irqAt >= RENDER_CYCLE) {
      this.runTo(irqAt);
      this.irqFlag = true; this.cpu.irqLine = true;
    }
    this.runTo(LINE_CYCLES);
    this.endLine();
    return renderDone;
  }

  endLine() {
    this.cycles -= LINE_CYCLES;
    this.lineStart += LINE_CYCLES;
    this.syncApu();
    if (this.autoJoyBusy > 0) this.autoJoyBusy--;
    this.vcount++;
    if (this.vcount === this.vblankStart) {
      this.inVblank = true;
      this.nmiFlag = true;
      if (this.nmitimen & 0x80) this.cpu.nmiPending = true;
      this.ppu.startVblank();
      if (this.nmitimen & 1) {
        this.autoJoy[0] = this.pads[0]; this.autoJoy[1] = this.pads[1];
        this.joyShift[0] = 0xFFFF; this.joyShift[1] = 0xFFFF;
        this.autoJoyBusy = 3;
      }
      this.frameDone = true;
    } else if (this.vcount >= 262) {
      this.vcount = 0;
      this.inVblank = false;
      this.nmiFlag = false;
      this.frame++;
      this.vblankStart = this.ppu.overscan ? 240 : 225;
      this.ppu.startFrame();
      this.hdmaInit();
    }
  }

  // Run until the next v-blank begins (one video frame)
  runFrame() {
    this.frameDone = false;
    let guard = 0;
    while (!this.frameDone && guard++ < 400) this.runLine();
  }

  setPad(i, state) { this.pads[i] = state & 0xFFFF; }

  // ---------- save states ----------
  saveState() {
    return {
      v: 1,
      wram: this.wram.slice(), sram: this.sram.slice(),
      cpu: this.cpu.saveState(), ppu: this.ppu.saveState(), apu: this.apu.saveState(),
      dma: this.dma.map(d => ({ ...d })),
      sys: {
        cycles: this.cycles, lineStart: this.lineStart, vcount: this.vcount, frame: this.frame, mdr: this.mdr,
        nmitimen: this.nmitimen, nmiFlag: this.nmiFlag, irqFlag: this.irqFlag, htime: this.htime, vtime: this.vtime,
        wrio: this.wrio, mpyA: this.mpyA, mpyB: this.mpyB, dividend: this.dividend, mpyResult: this.mpyResult,
        divResult: this.divResult, hdmaen: this.hdmaen, fastRom: this.fastRom, wmadd: this.wmadd,
        inVblank: this.inVblank, vblankStart: this.vblankStart, autoJoy: this.autoJoy.slice(),
      },
    };
  }
  loadState(s) {
    this.wram.set(s.wram);
    if (s.sram.length === this.sram.length) this.sram.set(s.sram);
    this.cpu.loadState(s.cpu); this.ppu.loadState(s.ppu); this.apu.loadState(s.apu);
    s.dma.forEach((d, i) => Object.assign(this.dma[i], d));
    Object.assign(this, s.sys);
    this.autoJoy = s.sys.autoJoy.slice();
    this.updateSpeeds();
  }
}
