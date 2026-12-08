// S-DSP (sound generator). This first version keeps the register file so sound drivers run
// correctly; sample generation (BRR voices, envelopes, echo) arrives in the sound update.

export class DSP {
  constructor(ram) {
    this.ram = ram;
    this.regs = new Uint8Array(128);
    this.reset();
  }
  reset() {
    this.regs.fill(0);
    this.regs[0x6C] = 0xE0; // FLG: reset, mute, echo off
  }
  read(addr) { return this.regs[addr]; }
  write(addr, v) {
    if (addr === 0x7C) { this.regs[0x7C] = 0; return; } // writing ENDX clears it
    this.regs[addr] = v;
    if (addr === 0x4C) this.regs[0x7C] &= ~v; // KON clears the voices' ENDX bits
  }
  // n = number of 32 kHz samples elapsed
  run(n) { /* sound generation comes in the next update */ }
  saveState() { return { regs: Array.from(this.regs) }; }
  loadState(s) { this.regs.set(s.regs); }
}
