// Runs a ROM headlessly for N frames and writes the last frame as raw RGBA (256x224) for inspection.
import { SNES } from '../js/snes.js';
import { readFileSync, writeFileSync } from 'node:fs';

const [, , romPath, framesArg, outPath] = process.argv;
const snes = new SNES();
const cart = snes.loadRom(readFileSync(romPath));
console.log('title:', cart.title, 'map:', cart.mapping, 'sram:', cart.sramSize);
const frames = +(framesArg || 60);
const t0 = performance.now();
for (let f = 0; f < frames; f++) snes.runFrame();
const dt = performance.now() - t0;
console.log(`ran ${frames} frames in ${dt.toFixed(0)} ms (${(frames / dt * 1000).toFixed(0)} fps)`);
const c = snes.cpu;
console.log('cpu pc', (c.pbr << 16 | c.pc).toString(16), 'e', c.e, 'waiting', c.waiting, 'apu pc', snes.apu.pc.toString(16), 'ports', Array.from(snes.apu.portOut));
const fb = snes.ppu.frameBuffer;
const buf = Buffer.alloc(256 * 224 * 4);
for (let i = 0; i < 256 * 224; i++) {
  const v = fb[i];
  buf[i * 4] = v & 0xFF; buf[i * 4 + 1] = (v >> 8) & 0xFF; buf[i * 4 + 2] = (v >> 16) & 0xFF; buf[i * 4 + 3] = 255;
}
writeFileSync(outPath || 'frame.rgba', buf);
