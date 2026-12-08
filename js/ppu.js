// PPU: video registers, VRAM/CGRAM/OAM, and a scanline renderer
// (BG modes 0-7, sprites, windows, color math, mosaic, offset-per-tile, brightness).

const W = 256;

// Layer priority orders, front to back. Tokens: O<n> sprite priority n, <bg><H|L> background high/low.
const ORDERS = {
  0: ['O3', '1H', '2H', 'O2', '1L', '2L', 'O1', '3H', '4H', 'O0', '3L', '4L'],
  1: ['O3', '1H', '2H', 'O2', '1L', '2L', 'O1', '3H', 'O0', '3L'],
  '1p': ['3H', 'O3', '1H', '2H', 'O2', '1L', '2L', 'O1', 'O0', '3L'],
  2: ['O3', '1H', 'O2', '2H', 'O1', '1L', 'O0', '2L'],
  6: ['O3', '1H', 'O2', 'O1', '1L', 'O0'],
  7: ['O3', 'O2', 'O1', '1L', 'O0'],
  '7x': ['O3', 'O2', '2H', 'O1', '1L', 'O0', '2L'],
};
function buildZ(order) {
  const zbg = [[0, 0], [0, 0], [0, 0], [0, 0]], zobj = [0, 0, 0, 0];
  const n = order.length;
  order.forEach((t, i) => {
    const z = n - i;
    if (t[0] === 'O') zobj[+t[1]] = z;
    else zbg[+t[0] - 1][t[1] === 'H' ? 1 : 0] = z;
  });
  // In mode 7 BG1 has no priority bit: make both the same
  if (zbg[0][1] === 0) zbg[0][1] = zbg[0][0];
  return { zbg, zobj };
}
const ZT = {};
for (const k of Object.keys(ORDERS)) ZT[k] = buildZ(ORDERS[k]);

// bits per pixel for BG1..BG4 in each mode (0 = layer absent)
const BPP = [
  [2, 2, 2, 2], [4, 4, 2, 0], [4, 4, 0, 0], [8, 4, 0, 0],
  [8, 2, 0, 0], [4, 2, 0, 0], [4, 0, 0, 0], [8, 0, 0, 0],
];

const OBJ_SIZES = [
  [[8, 8], [16, 16]], [[8, 8], [32, 32]], [[8, 8], [64, 64]], [[16, 16], [32, 32]],
  [[16, 16], [64, 64]], [[32, 32], [64, 64]], [[16, 32], [32, 64]], [[16, 32], [32, 32]],
];

export class PPU {
  constructor(sys) {
    this.sys = sys;
    this.vram = new Uint16Array(0x8000);
    this.cgram = new Uint16Array(256);
    this.oam = new Uint8Array(544);
    this.frameBuffer = new Uint32Array(W * 240);
    this.lineCol = [];
    this.linePri = [];
    for (let i = 0; i < 5; i++) { this.lineCol.push(new Uint16Array(W)); this.linePri.push(new Uint8Array(W)); }
    this.objMath = new Uint8Array(W);
    this.winBuf = [];
    for (let i = 0; i < 6; i++) this.winBuf.push(new Uint8Array(W));
    this.tmpRow = new Uint8Array(8);
    this.luts = new Array(16).fill(null);
    this.reset();
  }

  reset() {
    this.vram.fill(0); this.cgram.fill(0); this.oam.fill(0);
    this.forcedBlank = true; this.brightness = 0;
    this.obsel = 0; this.objSize = 0; this.objBase = 0; this.objNameOff = 0x1000;
    this.oamAddr = 0; this.oamReload = 0; this.oamPriRot = false; this.oamLatch = 0;
    this.bgmode = 0; this.mode = 0; this.bg3pri = false; this.tile16 = [false, false, false, false];
    this.mosaicSize = 1; this.mosaicEn = 0;
    this.bgsc = [0, 0, 0, 0]; this.bgnba = [0, 0, 0, 0];
    this.hofs = [0, 0, 0, 0]; this.vofs = [0, 0, 0, 0];
    this.ofsLatch = 0; this.hofsLatch = 0;
    this.vmain = 0x80; this.vinc = 1; this.vremap = 0; this.vaddr = 0; this.vbuf = 0;
    this.m7sel = 0; this.m7 = [0, 0, 0, 0, 0, 0]; this.m7latch = 0; this.m7hofs = 0; this.m7vofs = 0;
    this.cgAddr = 0; this.cgLatch = 0; this.cgFlip = false;
    this.wsel = [0, 0, 0, 0, 0, 0]; // BG1-4, OBJ, color window (4 bits each)
    this.wl = [0, 0]; this.wr = [0, 0];
    this.wlog = [0, 0, 0, 0, 0, 0];
    this.tm = 0; this.ts = 0; this.tmw = 0; this.tsw = 0;
    this.cgwsel = 0; this.cgadsub = 0; this.fixedColor = 0;
    this.setini = 0; this.overscan = false; this.hires = false; this.extbg = false;
    this.mpy = 0;
    this.hLatch = 0; this.vLatch = 0; this.hFlip = false; this.vFlip = false; this.latched = false;
    this.timeOver = false; this.rangeOver = false;
    this.ppu1mdr = 0; this.ppu2mdr = 0;
    this.cgReadFlip = false;
    this.frameBuffer.fill(0xFF000000);
  }

  saveState() {
    const o = {};
    for (const k of Object.keys(this)) {
      if (k === 'sys' || k === 'frameBuffer' || k === 'lineCol' || k === 'linePri' || k === 'objMath' || k === 'winBuf' || k === 'tmpRow' || k === 'luts') continue;
      const v = this[k];
      o[k] = ArrayBuffer.isView(v) ? Array.from(v) : (Array.isArray(v) ? v.slice() : v);
    }
    return o;
  }
  loadState(o) {
    for (const k of Object.keys(o)) {
      if (ArrayBuffer.isView(this[k])) this[k].set(o[k]);
      else this[k] = Array.isArray(o[k]) ? o[k].slice() : o[k];
    }
  }

  // ---------- registers ----------
  vremapAddr(a) {
    switch (this.vremap) {
      case 1: return (a & 0xFF00) | ((a & 0x1F) << 3) | ((a >> 5) & 7);
      case 2: return (a & 0xFE00) | ((a & 0x3F) << 3) | ((a >> 6) & 7);
      case 3: return (a & 0xFC00) | ((a & 0x7F) << 3) | ((a >> 7) & 7);
    }
    return a;
  }

  updateMpy() {
    const a = (this.m7[0] << 16) >> 16;
    const b = ((this.m7[1] >> 8) << 24) >> 24;
    this.mpy = (a * b) & 0xFFFFFF;
  }

  write(r, v) {
    switch (r) {
      case 0x00: this.forcedBlank = (v & 0x80) !== 0; this.brightness = v & 0x0F; break;
      case 0x01:
        this.obsel = v; this.objSize = v >> 5;
        this.objBase = (v & 7) << 13; this.objNameOff = (((v >> 3) & 3) + 1) << 12;
        break;
      case 0x02: this.oamReload = (this.oamReload & 0x100) | v; this.oamAddr = this.oamReload << 1; break;
      case 0x03: this.oamReload = (this.oamReload & 0xFF) | ((v & 1) << 8); this.oamPriRot = (v & 0x80) !== 0; this.oamAddr = this.oamReload << 1; break;
      case 0x04: {
        const a = this.oamAddr;
        if (a < 0x200) {
          if (!(a & 1)) this.oamLatch = v;
          else { this.oam[a - 1] = this.oamLatch; this.oam[a] = v; }
        } else {
          this.oam[0x200 + (a & 0x1F)] = v;
        }
        this.oamAddr = (a + 1) & 0x3FF;
        break;
      }
      case 0x05:
        this.bgmode = v; this.mode = v & 7; this.bg3pri = (v & 8) !== 0;
        for (let i = 0; i < 4; i++) this.tile16[i] = (v & (0x10 << i)) !== 0;
        break;
      case 0x06: this.mosaicSize = (v >> 4) + 1; this.mosaicEn = v & 0x0F; break;
      case 0x07: case 0x08: case 0x09: case 0x0A: this.bgsc[r - 7] = v; break;
      case 0x0B: this.bgnba[0] = (v & 0x0F) << 12; this.bgnba[1] = (v >> 4) << 12; break;
      case 0x0C: this.bgnba[2] = (v & 0x0F) << 12; this.bgnba[3] = (v >> 4) << 12; break;
      case 0x0D: case 0x0F: case 0x11: case 0x13: {
        const n = (r - 0x0D) >> 1;
        this.hofs[n] = ((v << 8) | (this.ofsLatch & ~7) | (this.hofsLatch & 7)) & 0x3FF;
        this.ofsLatch = v; this.hofsLatch = v;
        if (n === 0) { this.m7hofs = ((v << 8) | this.m7latch) & 0x1FFF; this.m7latch = v; }
        break;
      }
      case 0x0E: case 0x10: case 0x12: case 0x14: {
        const n = (r - 0x0E) >> 1;
        this.vofs[n] = ((v << 8) | this.ofsLatch) & 0x3FF;
        this.ofsLatch = v;
        if (n === 0) { this.m7vofs = ((v << 8) | this.m7latch) & 0x1FFF; this.m7latch = v; }
        break;
      }
      case 0x15:
        this.vmain = v; this.vinc = [1, 32, 128, 128][v & 3]; this.vremap = (v >> 2) & 3;
        break;
      case 0x16: this.vaddr = (this.vaddr & 0xFF00) | v; this.vbuf = this.vram[this.vremapAddr(this.vaddr) & 0x7FFF]; break;
      case 0x17: this.vaddr = (this.vaddr & 0x00FF) | (v << 8); this.vbuf = this.vram[this.vremapAddr(this.vaddr) & 0x7FFF]; break;
      case 0x18: {
        const a = this.vremapAddr(this.vaddr) & 0x7FFF;
        this.vram[a] = (this.vram[a] & 0xFF00) | v;
        if (!(this.vmain & 0x80)) this.vaddr = (this.vaddr + this.vinc) & 0xFFFF;
        break;
      }
      case 0x19: {
        const a = this.vremapAddr(this.vaddr) & 0x7FFF;
        this.vram[a] = (this.vram[a] & 0x00FF) | (v << 8);
        if (this.vmain & 0x80) this.vaddr = (this.vaddr + this.vinc) & 0xFFFF;
        break;
      }
      case 0x1A: this.m7sel = v; break;
      case 0x1B: case 0x1C: case 0x1D: case 0x1E: {
        this.m7[r - 0x1B] = ((v << 8) | this.m7latch) & 0xFFFF; this.m7latch = v;
        if (r <= 0x1C) this.updateMpy();
        break;
      }
      case 0x1F: case 0x20: this.m7[r - 0x1B] = ((v << 8) | this.m7latch) & 0x1FFF; this.m7latch = v; break;
      case 0x21: this.cgAddr = v; this.cgFlip = false; this.cgReadFlip = false; break;
      case 0x22:
        if (!this.cgFlip) this.cgLatch = v;
        else { this.cgram[this.cgAddr] = ((v & 0x7F) << 8) | this.cgLatch; this.cgAddr = (this.cgAddr + 1) & 0xFF; }
        this.cgFlip = !this.cgFlip;
        break;
      case 0x23: this.wsel[0] = v & 0xF; this.wsel[1] = v >> 4; break;
      case 0x24: this.wsel[2] = v & 0xF; this.wsel[3] = v >> 4; break;
      case 0x25: this.wsel[4] = v & 0xF; this.wsel[5] = v >> 4; break;
      case 0x26: this.wl[0] = v; break;
      case 0x27: this.wr[0] = v; break;
      case 0x28: this.wl[1] = v; break;
      case 0x29: this.wr[1] = v; break;
      case 0x2A: for (let i = 0; i < 4; i++) this.wlog[i] = (v >> (i * 2)) & 3; break;
      case 0x2B: this.wlog[4] = v & 3; this.wlog[5] = (v >> 2) & 3; break;
      case 0x2C: this.tm = v & 0x1F; break;
      case 0x2D: this.ts = v & 0x1F; break;
      case 0x2E: this.tmw = v & 0x1F; break;
      case 0x2F: this.tsw = v & 0x1F; break;
      case 0x30: this.cgwsel = v; break;
      case 0x31: this.cgadsub = v; break;
      case 0x32: {
        const c = v & 0x1F;
        if (v & 0x20) this.fixedColor = (this.fixedColor & ~0x001F) | c;
        if (v & 0x40) this.fixedColor = (this.fixedColor & ~0x03E0) | (c << 5);
        if (v & 0x80) this.fixedColor = (this.fixedColor & ~0x7C00) | (c << 10);
        break;
      }
      case 0x33:
        this.setini = v; this.overscan = (v & 4) !== 0; this.extbg = (v & 0x40) !== 0;
        break;
    }
  }

  latchCounters(h, v) {
    this.hLatch = h & 0x1FF; this.vLatch = v & 0x1FF; this.latched = true;
  }

  read(r) {
    switch (r) {
      case 0x34: return (this.ppu1mdr = this.mpy & 0xFF);
      case 0x35: return (this.ppu1mdr = (this.mpy >> 8) & 0xFF);
      case 0x36: return (this.ppu1mdr = (this.mpy >> 16) & 0xFF);
      case 0x37:
        if (this.sys.wrio & 0x80) this.latchCounters(this.sys.cycles >> 2, this.sys.vcount);
        return this.sys.mdr;
      case 0x38: {
        const a = this.oamAddr;
        const v = a < 0x200 ? this.oam[a] : this.oam[0x200 + (a & 0x1F)];
        this.oamAddr = (a + 1) & 0x3FF;
        return (this.ppu1mdr = v);
      }
      case 0x39: {
        const v = this.vbuf & 0xFF;
        if (!(this.vmain & 0x80)) { this.vbuf = this.vram[this.vremapAddr(this.vaddr) & 0x7FFF]; this.vaddr = (this.vaddr + this.vinc) & 0xFFFF; }
        return (this.ppu1mdr = v);
      }
      case 0x3A: {
        const v = this.vbuf >> 8;
        if (this.vmain & 0x80) { this.vbuf = this.vram[this.vremapAddr(this.vaddr) & 0x7FFF]; this.vaddr = (this.vaddr + this.vinc) & 0xFFFF; }
        return (this.ppu1mdr = v);
      }
      case 0x3B: {
        let v;
        const c = this.cgram[this.cgAddr];
        if (!this.cgReadFlip) v = c & 0xFF;
        else { v = (c >> 8) | (this.ppu2mdr & 0x80); this.cgAddr = (this.cgAddr + 1) & 0xFF; }
        this.cgReadFlip = !this.cgReadFlip;
        return (this.ppu2mdr = v);
      }
      case 0x3C: {
        const v = this.hFlip ? ((this.hLatch >> 8) & 1) | (this.ppu2mdr & 0xFE) : this.hLatch & 0xFF;
        this.hFlip = !this.hFlip;
        return (this.ppu2mdr = v);
      }
      case 0x3D: {
        const v = this.vFlip ? ((this.vLatch >> 8) & 1) | (this.ppu2mdr & 0xFE) : this.vLatch & 0xFF;
        this.vFlip = !this.vFlip;
        return (this.ppu2mdr = v);
      }
      case 0x3E: return (this.ppu1mdr = (this.timeOver ? 0x80 : 0) | (this.rangeOver ? 0x40 : 0) | (this.ppu1mdr & 0x10) | 0x01);
      case 0x3F: {
        const v = (this.latched ? 0x40 : 0) | (this.ppu2mdr & 0x20) | (this.sys.cart && this.sys.cart.pal ? 0x10 : 0) | 0x03;
        this.latched = false; this.hFlip = false; this.vFlip = false;
        return (this.ppu2mdr = v);
      }
    }
    return this.sys.mdr;
  }

  startVblank() {
    if (!this.forcedBlank) this.oamAddr = this.oamReload << 1;
  }
  startFrame() {
    this.timeOver = false; this.rangeOver = false;
  }

  // ---------- rendering ----------
  getLut() {
    const b = this.brightness;
    let lut = this.luts[b];
    if (!lut) {
      lut = new Uint32Array(32768);
      for (let c = 0; c < 32768; c++) {
        const r = ((c & 31) * b / 15) | 0, g = (((c >> 5) & 31) * b / 15) | 0, bl = (((c >> 10) & 31) * b / 15) | 0;
        lut[c] = 0xFF000000 | (((bl << 3) | (bl >> 2)) << 16) | (((g << 3) | (g >> 2)) << 8) | ((r << 3) | (r >> 2));
      }
      this.luts[b] = lut;
    }
    return lut;
  }

  renderLine(y) {
    const fb = this.frameBuffer;
    const row = (y - 1) * W;
    if (this.forcedBlank || this.brightness === 0) {
      fb.fill(0xFF000000, row, row + W);
      return;
    }
    const mode = this.mode;
    const used = this.tm | this.ts;
    const lineCol = this.lineCol, linePri = this.linePri;

    for (let n = 0; n < 4; n++) {
      if (!(used & (1 << n))) continue;
      if (mode === 7) {
        if (n === 0) this.renderMode7(y, false);
        else if (n === 1 && this.extbg) this.renderMode7(y, true);
        else lineCol[n].fill(0);
        continue;
      }
      const bpp = BPP[mode][n];
      if (!bpp) { lineCol[n].fill(0); continue; }
      this.renderBG(n, y, bpp);
    }
    if (used & 0x10) this.renderOBJ(y);

    // z tables
    let zt;
    if (mode === 0) zt = ZT[0];
    else if (mode === 1) zt = this.bg3pri ? ZT['1p'] : ZT[1];
    else if (mode <= 5) zt = ZT[2];
    else if (mode === 6) zt = ZT[6];
    else zt = this.extbg ? ZT['7x'] : ZT[7];
    const zbg = zt.zbg, zobj = zt.zobj;

    // windows
    const winMain = [null, null, null, null, null];
    const winSub = [null, null, null, null, null];
    for (let l = 0; l < 5; l++) {
      const needM = (this.tmw >> l) & 1, needS = (this.tsw >> l) & 1;
      if (needM || needS) {
        const buf = this.computeWindow(l);
        if (buf) { if (needM) winMain[l] = buf; if (needS) winSub[l] = buf; }
      }
    }
    const clipMode = (this.cgwsel >> 6) & 3, preventMode = (this.cgwsel >> 4) & 3;
    let colorWin = null;
    if ((clipMode === 1 || clipMode === 2) || (preventMode === 1 || preventMode === 2)) colorWin = this.computeWindow(5);

    const cg = this.cgram, lut = this.getLut();
    const tm = this.tm, ts = this.ts;
    const useSub = (this.cgwsel & 2) !== 0;
    const sub = (this.cgadsub & 0x80) !== 0, half = (this.cgadsub & 0x40) !== 0;
    const mathEn = this.cgadsub & 0x3F;
    const fixed = this.fixedColor, backdrop = cg[0];
    const objMath = this.objMath;
    const c0 = lineCol[0], c1 = lineCol[1], c2 = lineCol[2], c3 = lineCol[3], c4 = lineCol[4];
    const cols = [c0, c1, c2, c3, c4];

    for (let x = 0; x < W; x++) {
      // main screen
      let mz = 0, ml = 5, mc = backdrop;
      let sz = 0, sl = 5, sc = fixed;
      for (let l = 0; l < 5; l++) {
        const bit = 1 << l;
        const v = cols[l][x];
        if (!(v & 0x8000)) continue;
        const z = l === 4 ? zobj[linePri[4][x]] : zbg[l][linePri[l][x]];
        if ((tm & bit) && z > mz && !(winMain[l] && winMain[l][x])) { mz = z; ml = l; mc = v & 0x7FFF; }
        if ((ts & bit) && z > sz && !(winSub[l] && winSub[l][x])) { sz = z; sl = l; sc = v & 0x7FFF; }
      }
      const inCW = colorWin ? colorWin[x] : 0;
      let clip = false;
      if (clipMode === 3 || (clipMode === 1 && !inCW) || (clipMode === 2 && inCW)) clip = true;
      if (clip) mc = 0;
      let doMath = ml === 5 ? (mathEn & 0x20) : (ml === 4 ? ((mathEn & 0x10) && objMath[x]) : (mathEn & (1 << ml)));
      if (doMath) {
        if (preventMode === 3 || (preventMode === 1 && !inCW) || (preventMode === 2 && inCW)) doMath = 0;
      }
      if (doMath) {
        let other, halve = half && !clip;
        if (useSub) { other = sc; if (sl === 5) halve = false; }
        else other = fixed;
        let r = mc & 31, g = (mc >> 5) & 31, b = (mc >> 10) & 31;
        const r2 = other & 31, g2 = (other >> 5) & 31, b2 = (other >> 10) & 31;
        if (sub) { r -= r2; g -= g2; b -= b2; if (r < 0) r = 0; if (g < 0) g = 0; if (b < 0) b = 0; if (halve) { r >>= 1; g >>= 1; b >>= 1; } }
        else { r += r2; g += g2; b += b2; if (halve) { r >>= 1; g >>= 1; b >>= 1; } if (r > 31) r = 31; if (g > 31) g = 31; if (b > 31) b = 31; }
        mc = r | (g << 5) | (b << 10);
      }
      fb[row + x] = lut[mc];
    }
  }

  // returns a mask buffer (1 = inside the window region for this layer) or null if layer has no window enabled
  computeWindow(l) {
    const sel = this.wsel[l];
    const w1 = (sel & 2) !== 0, w2 = (sel & 8) !== 0;
    if (!w1 && !w2) return null;
    const i1 = (sel & 1) !== 0, i2 = (sel & 4) !== 0;
    const logic = this.wlog[l];
    const buf = this.winBuf[l];
    const l1 = this.wl[0], r1 = this.wr[0], l2 = this.wl[1], r2 = this.wr[1];
    for (let x = 0; x < W; x++) {
      let a = (x >= l1 && x <= r1) !== i1;
      let b = (x >= l2 && x <= r2) !== i2;
      let v;
      if (w1 && w2) {
        switch (logic) {
          case 0: v = a || b; break;
          case 1: v = a && b; break;
          case 2: v = a !== b; break;
          default: v = a === b; break;
        }
      } else v = w1 ? a : b;
      buf[x] = v ? 1 : 0;
    }
    return buf;
  }

  renderBG(n, y, bpp) {
    const out = this.lineCol[n], pri = this.linePri[n];
    out.fill(0);
    const vram = this.vram, cg = this.cgram;
    const mode = this.mode;
    const hiresMode = mode === 5 || mode === 6;
    const t16 = this.tile16[n];
    const tw = (t16 || hiresMode) ? 16 : 8, th = t16 ? 16 : 8;
    const sc = this.bgsc[n];
    const mapBase = (sc & 0xFC) << 8;
    const wide = (sc & 1) !== 0, tall = (sc & 2) !== 0;
    const charBase = this.bgnba[n];
    const tileWords = bpp * 4; // words per 8x8 tile
    let palBase = 0;
    if (bpp === 2) palBase = mode === 0 ? n * 32 : 0;
    const palShift = bpp === 2 ? 2 : 4;
    const direct = bpp === 8 && (this.cgwsel & 1) !== 0;

    const mosaic = (this.mosaicEn >> n) & 1 ? this.mosaicSize : 1;
    let ly = y;
    if (mosaic > 1) ly = y - ((y - 1) % mosaic);

    const baseH = this.hofs[n], baseV = this.vofs[n];
    const opt = mode === 2 || mode === 4 || mode === 6;
    const optBit = n === 0 ? 0x2000 : 0x4000;
    const wMask = (wide ? 64 : 32) - 1, hMask = (tall ? 64 : 32) - 1;
    const tshiftX = tw === 16 ? 4 : 3, tshiftY = th === 16 ? 4 : 3;
    const row = this.tmpRow;

    let x = 0;
    while (x < W) {
      let hofs = baseH, vofs = baseV;
      if (opt && n < 2) {
        const col = (x + (baseH & 7)) >> 3;
        if (col > 0) {
          const s3 = this.bgsc[2];
          const m3 = (s3 & 0xFC) << 8;
          const w3 = (s3 & 1) !== 0;
          const ox = ((col - 1) + (this.hofs[2] >> 3)) & 63;
          const oy = (this.vofs[2] >> 3) & 63;
          const addr3 = (cx, cy) => (m3 + ((cy & 31) << 5) + (cx & 31) + ((cx & 32) && w3 ? 0x400 : 0) + ((cy & 32) ? ((s3 & 2) ? (w3 ? 0x800 : 0x400) : 0) : 0)) & 0x7FFF;
          if (mode === 4) {
            const e = vram[addr3(ox, oy)];
            if (e & optBit) { if (e & 0x8000) vofs = e & 0x3FF; else hofs = (e & 0x3F8) | (baseH & 7); }
          } else {
            const eh = vram[addr3(ox, oy)];
            const ev = vram[addr3(ox, oy + 1)];
            if (eh & optBit) hofs = (eh & 0x3F8) | (baseH & 7);
            if (ev & optBit) vofs = ev & 0x3FF;
          }
        }
      }
      let px = hiresMode ? ((x << 1) + (hofs << 1)) : (x + hofs);
      const py = (ly + vofs);
      const tx = (px >> tshiftX) & wMask, ty = (py >> tshiftY) & hMask;
      let maddr = mapBase + ((ty & 31) << 5) + (tx & 31);
      if ((tx & 32) && wide) maddr += 0x400;
      if ((ty & 32) && tall) maddr += wide ? 0x800 : 0x400;
      const e = vram[maddr & 0x7FFF];
      let tile = e & 0x3FF;
      const hf = (e & 0x4000) !== 0, vf = (e & 0x8000) !== 0;
      let fx = px & (tw - 1), fy = py & (th - 1);
      if (hf) fx = tw - 1 - fx;
      if (vf) fy = th - 1 - fy;
      if (fx >= 8) tile += 1;
      if (fy >= 8) tile += 16;
      fy &= 7;
      const caddr = charBase + ((tile & 0x3FF) * tileWords);
      const w0 = vram[(caddr + fy) & 0x7FFF];
      const w1 = bpp >= 4 ? vram[(caddr + 8 + fy) & 0x7FFF] : 0;
      const w2 = bpp === 8 ? vram[(caddr + 16 + fy) & 0x7FFF] : 0;
      const w3 = bpp === 8 ? vram[(caddr + 24 + fy) & 0x7FFF] : 0;
      for (let i = 0; i < 8; i++) {
        const bit = 7 - i;
        let v = ((w0 >> bit) & 1) | (((w0 >> (bit + 8)) & 1) << 1);
        if (bpp >= 4) v |= (((w1 >> bit) & 1) << 2) | (((w1 >> (bit + 8)) & 1) << 3);
        if (bpp === 8) v |= (((w2 >> bit) & 1) << 4) | (((w2 >> (bit + 8)) & 1) << 5) | (((w3 >> bit) & 1) << 6) | (((w3 >> (bit + 8)) & 1) << 7);
        row[i] = v;
      }
      const pal = (e >> 10) & 7;
      const p = (e >> 13) & 1;
      // pixels of this 8-wide tile half that land on screen
      let start, count;
      if (hiresMode) {
        // in hires each output pixel samples every second hires pixel
        const v = row[fx & 7];
        if (v) { out[x] = 0x8000 | cg[(palBase + (pal << palShift) + v) & 0xFF]; pri[x] = p; }
        x++;
        continue;
      }
      start = fx & 7;
      count = 8 - (px & 7);
      if (count > W - x) count = W - x;
      for (let i = 0; i < count; i++) {
        const v = row[hf ? (start - i) : (start + i)];
        if (v) {
          let c;
          if (direct) {
            c = ((v & 7) << 2) | ((pal & 1) << 1) | ((((v >> 3) & 7) << 2 | (pal & 2)) << 5) | ((((v >> 6) & 3) << 3 | (pal & 4)) << 10);
          } else c = cg[(palBase + (pal << palShift) + v) & 0xFF];
          out[x + i] = 0x8000 | c;
          pri[x + i] = p;
        }
      }
      x += count;
    }
    if (mosaic > 1) {
      for (let i = 0; i < W; i++) {
        const s = i - (i % mosaic);
        out[i] = out[s]; pri[i] = pri[s];
      }
    }
  }

  renderMode7(y, ext) {
    const n = ext ? 1 : 0;
    const out = this.lineCol[n], pri = this.linePri[n];
    out.fill(0);
    const vram = this.vram, cg = this.cgram;
    const s16 = (v) => (v << 16) >> 16;
    const s13 = (v) => (v << 19) >> 19;
    const a = s16(this.m7[0]), b = s16(this.m7[1]), c = s16(this.m7[2]), d = s16(this.m7[3]);
    const cx = s13(this.m7[4]), cy = s13(this.m7[5]);
    const hofs = s13(this.m7hofs), vofs = s13(this.m7vofs);
    const clip = (v) => (v & 0x2000) ? (v | ~0x3FF) : (v & 0x3FF);
    const mosaic = (this.mosaicEn >> n) & 1 ? this.mosaicSize : 1;
    let ly = y;
    if (mosaic > 1) ly = y - ((y - 1) % mosaic);
    const sel = this.m7sel;
    const yy = (sel & 2) ? 255 - ly : ly;
    const hc = clip(hofs - cx), vc = clip(vofs - cy);
    const px0 = ((a * hc) & ~63) + ((b * vc) & ~63) + ((b * yy) & ~63) + (cx << 8);
    const py0 = ((c * hc) & ~63) + ((d * vc) & ~63) + ((d * yy) & ~63) + (cy << 8);
    const over = sel >> 6;
    const direct = !ext && (this.cgwsel & 1) !== 0;
    for (let x = 0; x < W; x++) {
      const sx = (sel & 1) ? 255 - x : x;
      let px = (px0 + a * sx) >> 8, py = (py0 + c * sx) >> 8;
      let idx;
      const outside = (px & ~1023) || (py & ~1023);
      if (outside && over === 2) continue;
      if (outside && over === 3) {
        idx = vram[((py & 7) << 3) + (px & 7)] >> 8;
      } else {
        px &= 1023; py &= 1023;
        const tile = vram[((py >> 3) << 7) + (px >> 3)] & 0xFF;
        idx = vram[(tile << 6) + ((py & 7) << 3) + (px & 7)] >> 8;
      }
      if (ext) {
        const v = idx & 0x7F;
        if (v) { out[x] = 0x8000 | cg[v]; pri[x] = idx >> 7; }
      } else if (idx) {
        out[x] = 0x8000 | (direct ? (((idx & 7) << 2) | ((((idx >> 3) & 7) << 2) << 5) | ((((idx >> 6) & 3) << 3) << 10)) : cg[idx]);
        pri[x] = 0;
      }
    }
    if (mosaic > 1) {
      for (let i = 0; i < W; i++) { const s = i - (i % mosaic); out[i] = out[s]; pri[i] = pri[s]; }
    }
  }

  renderOBJ(y) {
    const out = this.lineCol[4], pri = this.linePri[4], om = this.objMath;
    out.fill(0);
    const oam = this.oam, vram = this.vram, cg = this.cgram;
    const sizes = OBJ_SIZES[this.objSize];
    const first = this.oamPriRot ? ((this.oamReload >> 1) & 0x7F) : 0;
    const line = (y - 1) & 0xFF; // sprite Y is compared against the line before display
    const list = [];
    for (let k = 0; k < 128; k++) {
      const i = (first + k) & 127;
      const hi = (oam[0x200 + (i >> 2)] >> ((i & 3) << 1)) & 3;
      const [sw, sh] = sizes[(hi >> 1) & 1];
      let sx = oam[i * 4] | ((hi & 1) << 8);
      if (sx >= 256) sx -= 512;
      const sy = oam[i * 4 + 1];
      const r = (line - sy) & 0xFF;
      if (r >= sh) continue;
      if (sx <= -sw && sx !== -256) continue;
      if (list.length >= 32) { this.rangeOver = true; break; }
      list.push(i);
    }
    // collect tiles (max 34 per line); later sprites drawn first so earlier ones win
    let tiles = 0;
    const draw = [];
    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      const hi = (oam[0x200 + (i >> 2)] >> ((i & 3) << 1)) & 3;
      const [sw] = sizes[(hi >> 1) & 1];
      let sx = oam[i * 4] | ((hi & 1) << 8);
      if (sx >= 256) sx -= 512;
      let visTiles = 0;
      for (let t = 0; t < sw; t += 8) if (sx + t > -8 && sx + t < 256) visTiles++;
      if (tiles + visTiles > 34) { this.timeOver = true; draw.push([i, 34 - tiles]); break; }
      tiles += visTiles;
      draw.push([i, 99]);
    }
    for (let k = draw.length - 1; k >= 0; k--) {
      const [i, maxTiles] = draw[k];
      const hi = (oam[0x200 + (i >> 2)] >> ((i & 3) << 1)) & 3;
      const [sw, sh] = sizes[(hi >> 1) & 1];
      let sx = oam[i * 4] | ((hi & 1) << 8);
      if (sx >= 256) sx -= 512;
      const sy = oam[i * 4 + 1];
      const tileLo = oam[i * 4 + 2];
      const attr = oam[i * 4 + 3];
      const nameSel = attr & 1;
      const pal = (attr >> 1) & 7;
      const p = (attr >> 4) & 3;
      const hf = (attr & 0x40) !== 0, vf = (attr & 0x80) !== 0;
      let r = (line - sy) & 0xFF;
      if (vf) r = sh - 1 - r;
      const tileRow = r >> 3, fy = r & 7;
      const palOff = 128 + (pal << 4);
      const math = pal >= 4 ? 1 : 0;
      let drawn = 0;
      for (let tcol = 0; tcol < sw / 8; tcol++) {
        const screenX = sx + tcol * 8;
        if (screenX <= -8 || screenX >= 256) continue;
        if (drawn >= maxTiles) break;
        drawn++;
        const col = hf ? (sw / 8 - 1 - tcol) : tcol;
        const tnum = (((tileLo & 0xF0) + (tileRow << 4)) & 0xF0) | ((tileLo + col) & 0x0F);
        const caddr = (this.objBase + (nameSel ? this.objNameOff : 0) + (tnum << 4)) & 0x7FFF;
        const w0 = vram[(caddr + fy) & 0x7FFF], w1 = vram[(caddr + 8 + fy) & 0x7FFF];
        for (let px = 0; px < 8; px++) {
          const xx = screenX + px;
          if (xx < 0 || xx >= 256) continue;
          const bit = hf ? px : 7 - px;
          const v = ((w0 >> bit) & 1) | (((w0 >> (bit + 8)) & 1) << 1) | (((w1 >> bit) & 1) << 2) | (((w1 >> (bit + 8)) & 1) << 3);
          if (!v) continue;
          out[xx] = 0x8000 | cg[palOff + v];
          pri[xx] = p;
          om[xx] = math;
        }
      }
    }
  }
}
