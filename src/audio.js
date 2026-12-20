let ctx = null;
export function audioCtx() {
  try {
    ctx ||= new (window.AudioContext || window.webkitAudioContext)();
    return ctx;
  } catch { return null; }
}
function beep(freq, dur, type = 'square', vol = 0.06, slide = 0) {
  try {
    if (!audioCtx()) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur);
  } catch { /* audio unavailable */ }
}
export const sfx = {
  shoot: (heavy = 1) => beep(300 / heavy, 0.08, 'square', 0.05, -200),
  hit: () => beep(900, 0.04, 'triangle', 0.05),
  crit: () => { beep(1200, 0.07, 'square', 0.07); setTimeout(() => beep(1800, 0.12, 'square', 0.07), 60); },
  pop: (big = false) => beep(big ? 70 : 150, big ? 0.5 : 0.22, 'sawtooth', big ? 0.12 : 0.07, big ? -40 : -90),
  kill: () => beep(500, 0.12, 'triangle', 0.06, 300),
  hurt: () => beep(120, 0.18, 'sawtooth', 0.09, -60),
  explode: () => beep(90, 0.5, 'sawtooth', 0.14, -60),
  reload: () => beep(200, 0.07, 'square', 0.04, 150),
  buy: () => beep(660, 0.1, 'triangle', 0.06, 440),
  heal: () => beep(440, 0.25, 'sine', 0.07, 400),
  win: () => { beep(520, 0.15, 'triangle', 0.07); setTimeout(() => beep(780, 0.25, 'triangle', 0.07), 140); },
  enemyShot: () => beep(180, 0.1, 'square', 0.03, 60),
};
