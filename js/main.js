// SNES Duo front end: game loop, layout for the iPhone Duo, menus, library, saves.
import { SNES } from './snes.js';
import { Input } from './input.js';
import { Store, romId } from './storage.js';
import { isZip, extractRomFromZip } from './zip.js';

const VERSION = '0.1.0';
const $ = (id) => document.getElementById(id);
const app = $('app'), stage = $('stage'), canvas = $('screen'), controlsEl = $('controls');
const ctx = canvas.getContext('2d', { alpha: false });
const snes = new SNES();
const image = new ImageData(new Uint8ClampedArray(snes.ppu.frameBuffer.buffer), 256, 240);
const input = new Input(document.body);

// ---------- settings ----------
const DEFAULTS = { aspect: '4:3', controls: 'auto', ctlSize: '1', opacity: 0.85, smooth: 'off', fps: 'off' };
let settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem('snesduo.settings') || '{}')); } catch { }
function saveSettings() { try { localStorage.setItem('snesduo.settings', JSON.stringify(settings)); } catch { } }

// ---------- state ----------
let current = null;      // { id, name, title, bytes }
let running = false;
let menuOpen = false;
let ffTouch = false, ffPad = false;
let visibleLines = 224;
let stateMode = 'save';

// ---------- toast ----------
let toastTimer = 0;
function toast(msg, ms = 2200) {
  const t = $('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------- layout ----------
const probe = document.createElement('div');
probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
document.body.appendChild(probe);
function insets() {
  const cs = getComputedStyle(probe);
  return { t: parseFloat(cs.paddingTop) || 0, r: parseFloat(cs.paddingRight) || 0, b: parseFloat(cs.paddingBottom) || 0, l: parseFloat(cs.paddingLeft) || 0 };
}
function place(el, x, y, w, h) {
  el.style.left = Math.round(x) + 'px'; el.style.top = Math.round(y) + 'px';
  if (w !== undefined) { el.style.width = Math.round(w) + 'px'; el.style.height = Math.round(h) + 'px'; }
}
function fit(maxW, maxH, aspect) {
  if (!aspect) return [maxW, maxH];
  let w = maxW, h = w / aspect;
  if (h > maxH) { h = maxH; w = h * aspect; }
  return [w, h];
}
const q = (sel) => controlsEl.querySelector(sel);

function layout() {
  const vw = window.innerWidth, vh = window.innerHeight, ins = insets();
  const showCtl = settings.controls === 'always' || (settings.controls === 'auto' && !input.padConnected);
  controlsEl.classList.toggle('hidden', !showCtl);
  document.documentElement.style.setProperty('--ctl-opacity', settings.opacity);
  stage.classList.toggle('smooth', settings.smooth === 'on');
  stage.classList.toggle('fill', settings.aspect === 'fill');
  const aspect = settings.aspect === '8:7' ? 256 / visibleLines : settings.aspect === '4:3' ? 4 / 3 : null;
  const S = +settings.ctlSize;
  const L = ins.l, R = ins.r, T = ins.t, B = ins.b;
  const aw = vw - L - R, ah = vh - T - B;
  const menuBtn = $('menuBtn'), ffBtn = $('ffBtn');
  let gx, gy, gw, gh;
  menuBtn.classList.remove('dim');
  ffBtn.style.display = '';

  if (!showCtl) {
    [gw, gh] = aspect ? fit(aw - 8, ah - 8, aspect) : [vw, vh];
    gx = aspect ? L + (aw - gw) / 2 : 0; gy = aspect ? T + (ah - gh) / 2 : 0;
    place(menuBtn, L + 10, T + 10);
    place(ffBtn, vw - R - 54, T + 10);
    if (current) { menuBtn.classList.add('dim'); ffBtn.style.display = 'none'; }
  } else if (vw >= vh * 1.05) {
    // Unfolded, held sideways: game in the middle, controls in the side columns
    const side = Math.min(Math.max(aw * 0.175, 205 * S), 330 * S);
    [gw, gh] = fit(aw - 2 * side, ah - 16, aspect);
    gx = L + (aw - gw) / 2; gy = T + (ah - gh) / 2;
    const colW = gx - L;
    const cxL = L + colW / 2, cxR = gx + gw + (vw - R - gx - gw) / 2;
    const shW = Math.min(colW * 0.72, 160 * S), shH = 50 * S;
    place(q('[data-btn=L]'), cxL - shW / 2, T + 12, shW, shH);
    place(q('[data-btn=R]'), cxR - shW / 2, T + 12, shW, shH);
    place(menuBtn, cxL - 22, T + 12 + shH + 16);
    place(ffBtn, cxR - 22, T + 12 + shH + 16);
    const midY = T + ah * 0.6;
    const dp = Math.min(colW * 0.88, 215 * S, ah * 0.42);
    place(q('[data-btn=DPAD]'), cxL - dp / 2, midY - dp / 2, dp, dp);
    const F = Math.min(colW * 0.86, 235 * S, ah * 0.45);
    layoutFace(cxR - F / 2, midY - F / 2, F);
    const pw = 88 * S, ph = 32 * S;
    const py = Math.min(midY + Math.max(dp, F) / 2 + 22, vh - B - ph - 12);
    place(q('[data-btn=SELECT]'), cxL - pw / 2, py, pw, ph);
    place(q('[data-btn=START]'), cxR - pw / 2, py, pw, ph);
  } else {
    // Upright: game on top, controls below
    place(menuBtn, L + 12, T + 8);
    place(ffBtn, vw - R - 56, T + 8);
    [gw, gh] = fit(aw - 16, ah * 0.5, aspect);
    gx = L + (aw - gw) / 2; gy = T + 62;
    const y0 = gy + gh + 14, y1 = vh - B - 10, areaH = y1 - y0;
    const colW = aw / 2;
    const shW = Math.min(colW * 0.62, 160 * S), shH = 46 * S;
    place(q('[data-btn=L]'), L + 14, y0, shW, shH);
    place(q('[data-btn=R]'), vw - R - 14 - shW, y0, shW, shH);
    const pw = 84 * S, ph = 30 * S;
    const cy = y0 + shH + (areaH - shH - ph - 16) / 2;
    const dp = Math.min(colW * 0.82, 215 * S, (areaH - shH - ph) * 0.9);
    place(q('[data-btn=DPAD]'), L + aw * 0.27 - dp / 2, cy - dp / 2, dp, dp);
    const F = Math.min(colW * 0.88, 235 * S, (areaH - shH - ph) * 0.95);
    layoutFace(vw - R - aw * 0.27 - F / 2, cy - F / 2, F);
    place(q('[data-btn=SELECT]'), vw / 2 - pw - 8, y1 - ph, pw, ph);
    place(q('[data-btn=START]'), vw / 2 + 8, y1 - ph, pw, ph);
  }
  place(stage, gx, gy, gw, gh);
  place($('fps'), gx + 8, gy + 8);
  input.measure();
}

function layoutFace(x, y, F) {
  const face = q('.face');
  place(face, x, y, F, F);
  const d = F * 0.37;
  const put = (sel, cx, cy) => place(face.querySelector(sel), cx - d / 2, cy - d / 2, d, d);
  put('.fb-x', F / 2, d / 2);
  put('.fb-y', d / 2, F / 2);
  put('.fb-a', F - d / 2, F / 2);
  put('.fb-b', F / 2, F - d / 2);
  face.querySelectorAll('.fb').forEach(el => { el.style.fontSize = Math.round(d * 0.32) + 'px'; });
}

window.addEventListener('resize', () => requestAnimationFrame(layout));
window.addEventListener('orientationchange', () => setTimeout(layout, 250));
if (window.visualViewport) window.visualViewport.addEventListener('resize', () => requestAnimationFrame(layout));

input.onPadChange = (connected, id) => {
  layout();
  $('padInfo').textContent = connected ? `Controller: ${id || 'connected'}` : 'Controller: none connected. Pair an Xbox, PlayStation or MFi controller in Settings → Bluetooth.';
  toast(connected ? 'Controller connected' : 'Controller disconnected');
};
input.onFastForward = (on) => { ffPad = on; };

// ---------- game loop ----------
const FRAME_MS = 1000 / 60.0988;
let last = performance.now(), acc = 0;
let fpsFrames = 0, fpsTime = performance.now();

function blit() {
  const lines = snes.ppu.overscan ? 239 : 224;
  if (lines !== visibleLines) {
    visibleLines = lines; canvas.height = lines; layout();
  }
  ctx.putImageData(image, 0, 0, 0, 0, 256, lines);
}

function loop(now) {
  requestAnimationFrame(loop);
  let dt = now - last; last = now;
  if (!running) { acc = 0; return; }
  if (dt > 250) dt = FRAME_MS;
  const ff = ffTouch || ffPad;
  acc += dt * (ff ? 4 : 1);
  let n = 0;
  const maxFrames = ff ? 8 : 3;
  while (acc >= FRAME_MS && n < maxFrames) {
    snes.setPad(0, input.poll());
    snes.runFrame();
    acc -= FRAME_MS; n++;
  }
  if (acc > FRAME_MS * maxFrames) acc = 0;
  if (n) {
    blit();
    fpsFrames += n;
  } else input.poll();
  if (settings.fps === 'on' && now - fpsTime >= 1000) {
    $('fps').textContent = Math.round(fpsFrames * 1000 / (now - fpsTime)) + ' fps';
    fpsFrames = 0; fpsTime = now;
  }
}
requestAnimationFrame(loop);

// ---------- loading games ----------
const CHIP_NAMES = { 0: 'DSP-1', 1: 'Super FX', 2: 'OBC-1', 3: 'SA-1', 4: 'S-DD1', 5: 'S-RTC', 14: 'add-on', 15: 'special' };

async function readFile(file) {
  let bytes = new Uint8Array(await file.arrayBuffer());
  let name = file.name;
  if (isZip(bytes)) {
    const r = await extractRomFromZip(bytes);
    bytes = r.data; name = r.name.split('/').pop();
  }
  if (bytes.length < 0x8000) throw new Error('That file is too small to be a SNES game.');
  return { bytes, name };
}

async function loadFromFile(file) {
  try {
    const { bytes, name } = await readFile(file);
    const id = await romId(bytes);
    await startGame(id, name, bytes);
    Store.putRom({ id, name, title: current.title, data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), lastPlayed: Date.now() }).catch(() => { });
  } catch (e) {
    console.error(e);
    toast(e.message || 'Could not open that file.', 3500);
  }
}

async function startGame(id, name, bytes) {
  await flushSram();
  const cart = snes.loadRom(bytes);
  current = { id, name, title: cart.title, bytes };
  try {
    const saved = await Store.getSram(id);
    if (saved && saved.length === snes.sram.length) snes.sram.set(saved);
  } catch { }
  snes.sramDirty = false;
  $('welcome').hidden = true;
  $('gameTitle').textContent = cart.title;
  $('gameSub').textContent = `${name} · ${(bytes.length / 1048576).toFixed(2)} MB · ${cart.mapping.toUpperCase()}${cart.sramSize ? ' · battery save' : ''}`;
  running = true; menuOpen = false;
  $('sheet').hidden = true; $('library').hidden = true;
  input.enabled = true;
  layout();
  if (cart.coprocessor >= 0) {
    toast(`This game uses the ${CHIP_NAMES[cart.coprocessor] || 'extra'} chip, which isn't supported yet. It may not run.`, 5000);
  } else toast(cart.title);
  Store.putKV('lastRom', id).catch(() => { });
}

async function playFromLibrary(id) {
  const rec = await Store.getRom(id);
  if (!rec) { toast('That game is no longer in your library.'); return; }
  const bytes = new Uint8Array(rec.data);
  await startGame(id, rec.name, bytes);
  rec.lastPlayed = Date.now();
  Store.putRom(rec).catch(() => { });
}

const fileInput = $('file');
fileInput.addEventListener('change', () => {
  const f = fileInput.files && fileInput.files[0];
  fileInput.value = '';
  if (f) loadFromFile(f);
});
function pickFile() { fileInput.click(); }
$('welcomeLoad').addEventListener('click', pickFile);
$('loadBtn').addEventListener('click', pickFile);
$('libLoad').addEventListener('click', pickFile);

// drag and drop (desktop)
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) loadFromFile(f); });

// ---------- battery saves ----------
async function flushSram() {
  if (current && snes.sramDirty && snes.sram.length) {
    snes.sramDirty = false;
    try { await Store.putSram(current.id, snes.sram.slice()); } catch (e) { console.warn(e); }
  }
}
setInterval(flushSram, 2000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { flushSram(); input.clearTouches(); }
});
window.addEventListener('pagehide', flushSram);

// ---------- library lists ----------
function fmtAgo(t) {
  if (!t) return '';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return new Date(t).toLocaleDateString();
}
function gameRow(r, withDelete) {
  const row = document.createElement('div');
  row.className = 'game-row';
  const info = document.createElement('div');
  info.className = 'name';
  info.textContent = r.title || r.name;
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = `${r.name} · ${fmtAgo(r.lastPlayed)}`;
  info.appendChild(meta);
  row.appendChild(info);
  if (withDelete) {
    const del = document.createElement('button');
    del.textContent = 'Remove';
    del.addEventListener('click', async () => {
      if (!confirm(`Remove “${r.title || r.name}” from the library? Its battery saves stay on this phone.`)) return;
      await Store.deleteRom(r.id); renderLibrary(); renderRecent();
    });
    row.appendChild(del);
  }
  const play = document.createElement('button');
  play.className = 'play';
  play.textContent = 'Play';
  play.addEventListener('click', () => playFromLibrary(r.id));
  row.appendChild(play);
  return row;
}
async function renderRecent() {
  const box = $('recent');
  box.textContent = '';
  let list = [];
  try { list = await Store.listRoms(); } catch { }
  if (!list.length) return;
  const label = document.createElement('div');
  label.className = 'label'; label.textContent = 'Recent';
  box.appendChild(label);
  list.slice(0, 4).forEach(r => box.appendChild(gameRow(r, false)));
}
async function renderLibrary() {
  const box = $('libList');
  box.textContent = '';
  let list = [];
  try { list = await Store.listRoms(); } catch { }
  list.forEach(r => box.appendChild(gameRow(r, true)));
}

// ---------- menu ----------
function openMenu() {
  menuOpen = true; running = false;
  input.enabled = false; input.clearTouches();
  $('sheet').hidden = false;
  $('statesSection').style.display = current ? '' : 'none';
  $('resumeBtn').style.display = current ? '' : 'none';
  ['resetBtn', 'hardResetBtn'].forEach(id => { $(id).disabled = !current; $(id).style.opacity = current ? '' : '.4'; });
  syncSettingsUi();
  renderSlots();
  flushSram();
}
function closeMenu() {
  menuOpen = false;
  $('sheet').hidden = true;
  input.enabled = true;
  if (current) { running = true; last = performance.now(); }
}
$('menuBtn').addEventListener('click', () => (menuOpen ? closeMenu() : openMenu()));
$('closeSheet').addEventListener('click', closeMenu);
$('resumeBtn').addEventListener('click', closeMenu);
$('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeMenu(); });
$('resetBtn').addEventListener('click', () => { if (!current) return; snes.reset(false); closeMenu(); toast('Reset'); });
$('hardResetBtn').addEventListener('click', async () => {
  if (!current) return;
  await flushSram();
  await startGame(current.id, current.name, current.bytes);
});
$('libraryBtn').addEventListener('click', () => { $('sheet').hidden = true; $('library').hidden = false; renderLibrary(); });
$('closeLibrary').addEventListener('click', () => { $('library').hidden = true; if (menuOpen) $('sheet').hidden = false; });

// settings controls
function syncSettingsUi() {
  document.querySelectorAll('.seg[data-setting]').forEach(seg => {
    const key = seg.dataset.setting;
    seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', String(settings[key]) === b.dataset.v));
  });
  $('opacity').value = settings.opacity;
}
document.querySelectorAll('.seg[data-setting]').forEach(seg => {
  seg.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    settings[seg.dataset.setting] = b.dataset.v;
    saveSettings(); syncSettingsUi(); layout();
    $('fps').hidden = settings.fps !== 'on';
  });
});
$('opacity').addEventListener('input', (e) => { settings.opacity = +e.target.value; saveSettings(); layout(); });

// ---------- save states ----------
$('stateMode').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  stateMode = b.dataset.mode;
  $('stateMode').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  renderSlots();
});
async function renderSlots() {
  const box = $('slots');
  box.textContent = '';
  if (!current) return;
  for (let i = 1; i <= 4; i++) {
    const b = document.createElement('button');
    b.className = 'slot';
    const th = document.createElement('div'); th.className = 'thumb'; th.textContent = 'Empty';
    const w = document.createElement('div'); w.className = 'when'; w.textContent = `Slot ${i}`;
    b.append(th, w);
    box.appendChild(b);
    let rec = null;
    try { rec = await Store.getState(current.id, i); } catch { }
    if (rec) {
      th.textContent = ''; th.style.backgroundImage = `url(${rec.thumb})`;
      w.textContent = `${i} · ${fmtAgo(rec.time)}`;
    }
    b.addEventListener('click', () => (stateMode === 'save' ? saveState(i) : loadState(i, rec)));
  }
}
function thumbnail() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 112;
  c.getContext('2d').drawImage(canvas, 0, 0, 256, visibleLines, 0, 0, 128, 112);
  return c.toDataURL('image/jpeg', 0.75);
}
async function saveState(slot) {
  try {
    await Store.putState(current.id, slot, { time: Date.now(), thumb: thumbnail(), state: snes.saveState(), version: VERSION });
    toast(`Saved to slot ${slot}`);
    renderSlots();
  } catch (e) { console.error(e); toast('Could not save the state.'); }
}
async function loadState(slot, rec) {
  if (!rec) { toast('That slot is empty.'); return; }
  try {
    snes.loadState(rec.state);
    blit();
    toast(`Loaded slot ${slot}`);
    closeMenu();
  } catch (e) { console.error(e); toast('That save state could not be loaded.'); }
}

// ---------- fast forward (hold) ----------
const ffBtn = $('ffBtn');
const ffOn = (e) => { e.preventDefault(); ffTouch = true; ffBtn.classList.add('on'); };
const ffOff = () => { ffTouch = false; ffBtn.classList.remove('on'); };
ffBtn.addEventListener('touchstart', ffOn, { passive: false });
ffBtn.addEventListener('touchend', ffOff);
ffBtn.addEventListener('touchcancel', ffOff);
ffBtn.addEventListener('mousedown', ffOn);
window.addEventListener('mouseup', ffOff);

// ---------- startup ----------
const standalone = window.navigator.standalone || window.matchMedia('(display-mode: standalone)').matches;
$('installHint').hidden = !!standalone;
$('fps').hidden = settings.fps !== 'on';
layout();
renderRecent();
input.checkPads();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => { });
}

// expose for debugging in the console
window.snesDuo = { snes, version: VERSION };
