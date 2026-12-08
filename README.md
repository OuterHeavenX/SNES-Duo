# SNES Duo

A Super Nintendo emulator written from scratch in JavaScript, built to run as a Home Screen web app on the iPhone Duo (unfolded screen).

## Install on the iPhone Duo

1. Open the GitHub Pages link for this repo in Safari.
2. Tap **Share → Add to Home Screen**.
3. Open **SNES Duo** from the Home Screen. It runs full screen and works offline.

Load games with **Load a game** and pick a `.sfc`, `.smc` or `.zip` you own from the Files app. Games you load stay in the in-app **Library**, so you only pick them once.

## Controls

- **Touch:** D-pad on the left, X/Y/A/B on the right, L and R up top, Select and Start under them. You can slide a finger across the face buttons, or rest it between two to press both.
- **Bluetooth controller (Xbox, PlayStation, MFi):** buttons map by position like the SNES pad (bottom = B, right = A, left = Y, top = X). L1/R1 = L/R, Options/Menu = Start, Share/View = Select. Hold **R2** to fast-forward. With *Touch buttons: Auto*, the on-screen buttons hide while a controller is connected.
- **Fast forward:** hold the ⏩ button.
- **Keyboard (desktop testing):** arrows, Z = B, X = A, A = Y, S = X, Q = L, W = R, Enter = Start, Shift = Select.

## Saves

- **Battery saves** (in-game saves) are written to the phone automatically every couple of seconds and when you leave the app.
- **Save states:** 4 slots per game in the menu, with screenshots.

## What's in this version (0.1)

- 65C816 CPU, full memory map (LoROM, HiROM, ExHiROM), DMA and HDMA, timers and interrupts, hardware multiply/divide
- SPC700 sound CPU with its boot ROM, timers and ports, so games boot normally
- PPU: modes 0 to 7 (including Mode 7 and EXTBG), sprites with per-line limits, windows, color math, mosaic, offset-per-tile, brightness and overscan

## Not yet

- **Sound** (the S-DSP sound generator), coming in the next update
- Enhancement chips: Super FX, SA-1, DSP-1, S-DD1, Cx4, SPC7110 (games such as Star Fox, Super Mario RPG and Super Mario Kart)
- Exact hi-res (modes 5/6, pseudo hi-res) and interlace output; they render at 256 wide

## Development

Plain ES modules, no build step. Serve the folder (`python3 -m http.server`) and open it.

- `node tools/build-test-rom.mjs <dir>` builds two homebrew test ROMs (Mode 1 with sprites, HDMA and an APU upload check; Mode 7)
- `node tools/run-headless.mjs <rom> <frames> <out.rgba>` runs a ROM without a browser and dumps the last frame
