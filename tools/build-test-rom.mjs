// Builds test ROMs that exercise CPU, DMA, HDMA, NMI, sprites, color math, mode 7 and the APU upload handshake.
import { Asm, makeLoRom } from './asm.mjs';
import { writeFileSync } from 'node:fs';

function common(a) {
  a.l('reset');
  a.b(0x78, 0x18, 0xFB);            // SEI; CLC; XCE
  a.b(0xC2, 0x30);                  // REP #$30
  a.ldx16(0x1FFF).b(0x9A);          // LDX #$1FFF; TXS
  a.b(0xA9, 0x00, 0x00, 0x5B);      // LDA #0; TCD
  a.b(0xE2, 0x20);                  // SEP #$20 (8-bit A)
  a.set(0x2100, 0x8F);              // forced blank
  a.stz(0x4200);
}

function dma(a, bReg, mode, src, size) {
  a.set(0x4300, mode).set(0x4301, bReg);
  a.imm16Label(0xA2, src).stx(0x4302);
  a.set(0x4304, 0x00);
  a.ldx16(size).stx(0x4305);
  a.set(0x420B, 0x01);
}

function apuTest(a, okLabel) {
  // wait for IPL ready ($AA/$BB)
  a.l('apuwait'); a.b(0xAD, 0x40, 0x21); a.b(0xC9, 0xAA); a.rel(0xD0, 'apuwait');
  a.l('apuwait2'); a.b(0xAD, 0x41, 0x21); a.b(0xC9, 0xBB); a.rel(0xD0, 'apuwait2');
  a.ldx16(0x0200).stx(0x2142);
  a.set(0x2141, 0x01);
  a.lda8(0xCC).sta(0x2140);
  a.l('apuecho'); a.b(0xCD, 0x40, 0x21); a.rel(0xD0, 'apuecho');
  a.b(0xA0, 0x00, 0x00);            // LDY #0 (16-bit Y)
  a.l('apuloop');
  a.abs(0xB9, 'spcprog');           // LDA spcprog,Y
  a.sta(0x2141);
  a.b(0x98);                        // TYA (8-bit A gets low byte)
  a.sta(0x2140);
  a.l('apuw3'); a.b(0xCD, 0x40, 0x21); a.rel(0xD0, 'apuw3');
  a.b(0xC8);                        // INY
  a.b(0xC0, 0x05, 0x00);            // CPY #5
  a.rel(0xD0, 'apuloop');
  a.ldx16(0x0200).stx(0x2142);
  a.stz(0x2141);
  a.b(0x98, 0x18, 0x69, 0x02);      // TYA; CLC; ADC #2
  a.sta(0x2140);
  a.l('apuw4'); a.b(0xCD, 0x40, 0x21); a.rel(0xD0, 'apuw4');
  a.l('apuw5'); a.b(0xAD, 0x40, 0x21); a.b(0xC9, 0x42); a.rel(0xD0, 'apuw5');
}

function buildMode1() {
  const a = new Asm(0x8000);
  common(a);
  a.set(0x2105, 0x01);              // mode 1
  a.set(0x2107, 0x04);              // BG1 map at word $0400
  a.set(0x210B, 0x01);              // BG1 chars at word $1000
  a.set(0x2115, 0x80);
  a.ldx16(0x1000).stx(0x2116); dma(a, 0x18, 0x01, 'tiles', 64);
  a.ldx16(0x0400).stx(0x2116); dma(a, 0x18, 0x01, 'map', 0x800);
  a.ldx16(0x0000).stx(0x2116); dma(a, 0x18, 0x01, 'sprtile', 0x240);
  a.stz(0x2121); dma(a, 0x22, 0x00, 'pal', 512);
  // OAM: all sprites off-screen, then sprite 0
  a.stz(0x2102); a.stz(0x2103);
  dma(a, 0x04, 0x00, 'oam', 544);
  a.set(0x2101, 0x00);              // 8x8 / 16x16
  a.set(0x212C, 0x11);              // main: BG1 + OBJ
  // color math: backdrop + fixed color gradient via HDMA on $2132
  a.set(0x2130, 0x00); a.set(0x2131, 0x20);
  a.set(0x4310, 0x00).set(0x4311, 0x32);
  a.imm16Label(0xA2, 'hdmatab').stx(0x4312); a.set(0x4314, 0);
  a.set(0x420C, 0x02);
  apuTest(a);
  // success: backdrop green
  a.stz(0x2121); a.set(0x2122, 0xE0); a.set(0x2122, 0x03);
  a.set(0x4200, 0x81);              // NMI + auto joypad
  a.set(0x2100, 0x0F);
  a.l('forever'); a.b(0xCB); a.rel(0x80, 'forever');
  // NMI: scroll BG1 horizontally by frame counter
  a.l('nmi');
  a.b(0xE2, 0x20);
  a.b(0xAD, 0x10, 0x42);            // LDA $4210
  a.b(0xE6, 0x10);                  // INC $10
  a.b(0xA5, 0x10); a.sta(0x210D); a.stz(0x210D);
  a.b(0x40);                        // RTI

  // ---- data ----
  a.l('tiles');
  // tile 0: empty (32 bytes). tile 1: left column color 1, bottom row color 2 ("L" shape)
  a.data(new Array(32).fill(0));
  const t1 = [];
  for (let r = 0; r < 8; r++) { const p0 = r < 7 ? 0x80 : 0x00, p1 = r === 7 ? 0xFF : 0x00; t1.push(p0, p1); }
  for (let r = 0; r < 8; r++) t1.push(0, 0);
  a.data(t1);
  a.l('map');
  const map = [];
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) { const t = ((x + y) & 1) ? 1 : 0; map.push(t, 0); }
  a.data(map);
  a.l('sprtile');
  // 16x16 sprite = tiles 0,1,16,17, solid color 1 (plane0 = $FF)
  const st = new Array(0x240).fill(0);
  for (const tn of [0, 1, 16, 17]) for (let r = 0; r < 8; r++) st[tn * 32 + r * 2] = 0xFF;
  a.data(st);
  a.l('pal');
  const pal = new Array(512).fill(0);
  const setc = (i, c) => { pal[i * 2] = c & 0xFF; pal[i * 2 + 1] = c >> 8; };
  setc(0, 0x001F); setc(1, 0x7FFF); setc(2, 0x7C00); setc(129, 0x001F);
  a.data(pal);
  a.l('oam');
  const oam = [];
  for (let i = 0; i < 128; i++) oam.push(0, 0xF0, 0, 0);
  oam[0] = 100; oam[1] = 100; oam[2] = 0; oam[3] = 0x30;
  const hi = new Array(32).fill(0); hi[0] = 0x02; // sprite 0 large
  a.data(oam.concat(hi));
  a.l('hdmatab');
  const h = [];
  for (let blk = 0; blk < 2; blk++) { h.push(0x80 | 112); for (let i = 0; i < 112; i++) h.push(0x80 | (((blk * 112 + i) >> 3) & 31)); }
  h.push(0);
  a.data(h);
  a.l('spcprog');
  a.data([0x8F, 0x42, 0xF4, 0x2F, 0xFE]);
  const code = a.link();
  return makeLoRom(code, { reset: a.labels.reset, nmi: a.labels.nmi });
}

function buildMode7() {
  const a = new Asm(0x8000);
  common(a);
  a.set(0x2105, 0x07);
  a.set(0x2115, 0x00);              // increment on low byte writes (map)
  a.ldx16(0x0000).stx(0x2116); dma(a, 0x18, 0x00, 'm7map', 0x4000);  // low bytes: tilemap 128x128
  a.set(0x2115, 0x80);
  a.ldx16(0x0000).stx(0x2116); dma(a, 0x19, 0x00, 'm7chr', 0x80);    // high bytes: tiles 0,1 (64 px each)
  a.stz(0x2121); dma(a, 0x22, 0x00, 'pal', 512);
  // matrix: A=D=$0100 (1.0), B=C=0 -> then NMI rotates by tweaking B/C
  const m7 = (reg, v) => { a.set(reg, v & 0xFF); a.set(reg, (v >> 8) & 0xFF); };
  m7(0x211B, 0x0180); m7(0x211C, 0x0040); m7(0x211D, 0xFFC0); m7(0x211E, 0x0180);
  m7(0x211F, 128); m7(0x2120, 128);
  a.set(0x212C, 0x01);
  a.set(0x2100, 0x0F);
  a.l('forever'); a.b(0xCB); a.rel(0x80, 'forever');
  a.l('nmi'); a.b(0x40);
  a.l('m7map');
  const m = [];
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) m.push(((x >> 1) + (y >> 1)) & 1);
  a.data(m);
  a.l('m7chr');
  const c = [];
  for (let i = 0; i < 64; i++) c.push(1);                     // tile 0 solid color 1
  for (let i = 0; i < 64; i++) c.push((i & 7) === (i >> 3) ? 3 : 2); // tile 1 color 2 with diagonal color 3
  a.data(c);
  a.l('pal');
  const pal = new Array(512).fill(0);
  const setc = (i, v) => { pal[i * 2] = v & 0xFF; pal[i * 2 + 1] = v >> 8; };
  setc(0, 0x0000); setc(1, 0x03E0); setc(2, 0x7C00); setc(3, 0x7FFF);
  a.data(pal);
  return makeLoRom(a.link(), { reset: a.labels.reset, nmi: a.labels.nmi });
}

const outDir = process.argv[2] || '.';
writeFileSync(outDir + '/test-mode1.sfc', buildMode1());
writeFileSync(outDir + '/test-mode7.sfc', buildMode7());
console.log('built test ROMs');
