// Procedural heavy-metal soundtrack (original riffs, generated live with WebAudio).
// Modes: 'combat' (full band, tempo rises with level), 'boss' (faster), 'calm' (shop/menu), 'off'.
import { audioCtx } from './audio.js';

const VOLUME = 0.11; // overall music level (sound effects are unaffected)
const E2 = 82.41; // low E
const note = (semi) => E2 * Math.pow(2, semi / 12);

// 16-step riffs, values are semitones above the bar's root (null = rest).
const CHUG   = [0, 0, 12, 0, 0, 12, 0, 0, 0, 0, 12, 0, 0, 1, 0, -1];
const CHUG2  = [0, 0, 12, 0, 0, 12, 0, 0, 0, 0, 12, 0, 6, 5, 3, 1];
const GALLOP = [12, null, 0, 0, 12, null, 0, 0, 12, null, 0, 0, 12, null, 0, 0];
const GALLOP2 = [12, null, 0, 0, 12, null, 0, 0, 13, null, 1, 1, 12, 0, 3, 1];
// 8-bar loop: [riff, root-offset]
const SONG = [
  [CHUG, 0], [CHUG, 0], [CHUG, 0], [CHUG2, 1],
  [GALLOP, 0], [GALLOP, 3], [GALLOP, 1], [GALLOP2, 0],
];
const KICK  = [1,0,1,0, 0,0,1,0, 1,0,1,0, 0,1,1,0];
const SNARE = [0,0,0,0, 1,0,0,0, 0,0,0,0, 1,0,0,0];
const ARP = [0, 3, 7, 10, 12, 10, 7, 3]; // calm mode arpeggio (semitones)

let master, comp, noiseBuf, distCurve;
let timer = null, mode = 'off', level = 1, step = 0, nextTime = 0, muted = false, ready = false;
try { muted = localStorage.getItem('arena-music-muted') === '1'; } catch { /* ignore */ }

function init(ctx) {
  if (ready) return;
  comp = ctx.createDynamicsCompressor();
  master = ctx.createGain();
  master.gain.value = muted ? 0 : VOLUME;
  master.connect(comp).connect(ctx.destination);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  distCurve = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) { const x = (i / 512) - 1; distCurve[i] = Math.tanh(x * 14); }
  ready = true;
}

function guitar(ctx, t, freq, dur, vol) {
  const g = ctx.createGain();
  const ws = ctx.createWaveShaper(); ws.curve = distCurve;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
  for (const det of [-9, 9]) {
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.value = freq; o.detune.value = det;
    o.connect(ws); o.start(t); o.stop(t + dur + 0.02);
  }
  ws.connect(lp).connect(g).connect(master);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(vol * 0.5, t + dur * 0.5);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}

function bass(ctx, t, freq, dur, vol, type = 'triangle') {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master); o.start(t); o.stop(t + dur + 0.02);
}

function kick(ctx, t, vol = 1) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.setValueAtTime(160, t);
  o.frequency.exponentialRampToValueAtTime(45, t + 0.1);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  o.connect(g).connect(master); o.start(t); o.stop(t + 0.18);
}

function noise(ctx, t, dur, vol, type, freq, q = 1) {
  const s = ctx.createBufferSource(); s.buffer = noiseBuf;
  const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(master); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.02);
}

const snare = (ctx, t, vol = 0.8) => { noise(ctx, t, 0.16, vol, 'bandpass', 2000, 0.8); bass(ctx, t, 190, 0.08, vol * 0.5, 'triangle'); };
const hat = (ctx, t, vol = 0.25) => noise(ctx, t, 0.04, vol, 'highpass', 7500);

function bpm() {
  if (mode === 'calm') return 92;
  if (mode === 'boss') return 176;
  return Math.min(168, 148 + level * 1.5);
}

function playStep(ctx, t, s) {
  const dur16 = 60 / bpm() / 4;
  if (mode === 'calm') {
    const bar = Math.floor(s / 16) % 4, i = s % 16;
    const root = [0, 0, 1, 0][bar];
    if (i % 4 === 0) bass(ctx, t, note(root) , dur16 * 6, 0.5);
    if (i % 2 === 0) bass(ctx, t, note(root + ARP[(i / 2) % ARP.length]) * 2, dur16 * 3, 0.16, 'sine');
    if (i === 0) kick(ctx, t, 0.55);
    if (i === 8) snare(ctx, t, 0.25);
    return;
  }
  const barIdx = Math.floor(s / 16) % SONG.length, i = s % 16;
  const [riff, root] = SONG[barIdx];
  const semi = riff[i];
  if (semi !== null) {
    const f = note(root + semi);
    guitar(ctx, t, f, dur16 * 0.9, 0.34);
    if (i % 2 === 0) bass(ctx, t, note(root), dur16 * 1.8, 0.5);
  }
  if (KICK[i]) kick(ctx, t, 0.9);
  if (SNARE[i]) snare(ctx, t);
  if (i % 2 === 0) hat(ctx, t, i % 4 === 0 ? 0.28 : 0.18);
  // drum fill into the loop point
  if (barIdx === SONG.length - 1 && i >= 12) snare(ctx, t, 0.5);
  if (i === 0 && barIdx === 0) noise(ctx, t, 0.5, 0.35, 'highpass', 5000, 0.5); // crash
  if (mode === 'boss' && semi !== null && i % 4 === 0) guitar(ctx, t, note(root + semi) * 1.5, dur16 * 1.6, 0.14); // power-chord fifth
}

function tick() {
  const ctx = audioCtx();
  if (!ctx || !ready || mode === 'off') return;
  while (nextTime < ctx.currentTime + 0.15) {
    if (nextTime < ctx.currentTime - 0.3) nextTime = ctx.currentTime + 0.05; // recover after a stall
    playStep(ctx, nextTime, step);
    nextTime += 60 / bpm() / 4;
    step++;
  }
}

export const music = {
  get muted() { return muted; },
  // mode: 'combat' | 'boss' | 'calm' | 'off'
  setMode(m, lvl = level) {
    level = lvl;
    const ctx = audioCtx();
    if (!ctx) return;
    init(ctx);
    ctx.resume?.();
    if (m === mode && timer) return;
    mode = m;
    step = 0;
    nextTime = ctx.currentTime + 0.08;
    if (m === 'off') { clearInterval(timer); timer = null; return; }
    if (!timer) timer = setInterval(tick, 25);
  },
  pause() { audioCtx()?.suspend?.(); },
  resume() { audioCtx()?.resume?.(); },
  toggleMute() {
    muted = !muted;
    try { localStorage.setItem('arena-music-muted', muted ? '1' : '0'); } catch { /* ignore */ }
    if (master) master.gain.value = muted ? 0 : VOLUME;
    return muted;
  },
};
