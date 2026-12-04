/**
 * MIMO 3.0 sound set. One shared Web Audio context for the whole kiosk (the old code created a NEW AudioContext
 * on every tap: Chrome only allows a handful, so taps went silent after a while, and the 20 ms 800 Hz beep sounded
 * cheap). Every sound is synthesized here, so there is nothing to download and it plays instantly on the Pi.
 *
 *   tap()      soft warm "tock" for buttons
 *   key()      lighter click for keypad digits (pitch varies a little so typing feels natural)
 *   grab()     tiny tick when a finger takes the swipe handle
 *   unlock()   smooth whoosh + rising two-note chime when "Swipe to start" completes
 *   success()  bright bell chime (C-E-G-C) when the print is done
 *   error()    gentle falling two-note tone when something failed (clear, not alarming)
 */
let ctx: AudioContext | null = null;
let master: GainNode | null = null;

function audio(): { c: AudioContext; out: GainNode } | null {
  try {
    if (!ctx) {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.9;
      // Gentle compressor so overlapping sounds never clip on small kiosk speakers.
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      master.connect(comp);
      comp.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return { c: ctx, out: master! };
  } catch {
    return null;
  }
}

function tone(freq: number, start: number, dur: number, opts: { type?: OscillatorType; gain?: number; attack?: number; glideTo?: number; lowpass?: number } = {}) {
  const a = audio();
  if (!a) return;
  const { type = 'sine', gain = 0.2, attack = 0.004, glideTo = 0, lowpass = 0 } = opts;
  const { c, out } = a;
  const t0 = c.currentTime + start;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  let node: AudioNode = osc;
  if (lowpass) {
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = lowpass;
    osc.connect(f);
    node = f;
  }
  node.connect(g);
  g.connect(out);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function noise(start: number, dur: number, opts: { gain?: number; from?: number; to?: number; q?: number } = {}) {
  const a = audio();
  if (!a) return;
  const { gain = 0.08, from = 500, to = 2400, q = 1.2 } = opts;
  const { c, out } = a;
  const t0 = c.currentTime + start;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buf;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = q;
  bp.frequency.setValueAtTime(from, t0);
  bp.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + dur * 0.35);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(bp);
  bp.connect(g);
  g.connect(out);
  src.start(t0);
  src.stop(t0 + dur + 0.02);
}

/** Bell-like note: fundamental plus soft upper partials, natural decay. */
function bell(freq: number, start: number, dur = 1.1, gain = 0.16) {
  tone(freq, start, dur, { type: 'sine', gain, attack: 0.006 });
  tone(freq * 2, start, dur * 0.55, { type: 'sine', gain: gain * 0.28, attack: 0.004 });
  tone(freq * 3.01, start, dur * 0.25, { type: 'sine', gain: gain * 0.08, attack: 0.003 });
}

/** Soft "pad" note: slow attack, long gentle fade, routed through a light echo (peaceful wake-up chord). */
let echo: { input: GainNode } | null = null;
function echoBus(): GainNode | null {
  const a = audio();
  if (!a) return null;
  if (!echo) {
    const { c, out } = a;
    const input = c.createGain();
    const delay = c.createDelay(1.0);
    delay.delayTime.value = 0.32;
    const feedback = c.createGain();
    feedback.gain.value = 0.32;
    const wet = c.createGain();
    wet.gain.value = 0.35;
    const soften = c.createBiquadFilter();
    soften.type = 'lowpass';
    soften.frequency.value = 2400;
    input.connect(out); // dry
    input.connect(delay);
    delay.connect(soften);
    soften.connect(feedback);
    feedback.connect(delay);
    soften.connect(wet);
    wet.connect(out);
    echo = { input };
  }
  return echo.input;
}
function pad(freq: number, start: number, dur: number, gain: number) {
  const a = audio();
  const bus = echoBus();
  if (!a || !bus) return;
  const { c } = a;
  const t0 = c.currentTime + start;
  for (const [mult, g, type] of [[1, gain, 'sine'], [2, gain * 0.18, 'sine'], [1.002, gain * 0.5, 'triangle']] as [number, number, OscillatorType][]) {
    const osc = c.createOscillator();
    const env = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq * mult, t0);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(g, t0 + 0.12);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(env);
    env.connect(bus);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }
}

export const oakSound = {
  /** Screensaver tap: a calm, slowly blooming Cmaj9 chord (C4 G4 B4 D5 E5) with a soft echo. */
  wake() {
    pad(261.63, 0, 2.6, 0.05); // C4
    pad(392.0, 0.09, 2.5, 0.05); // G4
    pad(493.88, 0.18, 2.4, 0.045); // B4
    pad(587.33, 0.28, 2.3, 0.045); // D5
    pad(659.25, 0.4, 2.4, 0.05); // E5
  },
  tap() {
    tone(620, 0, 0.07, { type: 'triangle', gain: 0.16, glideTo: 380, lowpass: 2600 });
    noise(0, 0.025, { gain: 0.03, from: 2500, to: 1800, q: 0.8 });
  },
  key() {
    const f = 860 + Math.random() * 80;
    tone(f, 0, 0.05, { type: 'triangle', gain: 0.12, glideTo: f * 0.62, lowpass: 3200 });
  },
  grab() {
    tone(520, 0, 0.05, { type: 'sine', gain: 0.08, glideTo: 600 });
  },
  unlock() {
    noise(0, 0.32, { gain: 0.07, from: 420, to: 2600, q: 1.4 });
    bell(659.25, 0.12, 0.55, 0.12); // E5
    bell(987.77, 0.22, 0.8, 0.12); // B5
  },
  /** Code accepted: quick bright rising pair (the full chime is saved for the finished print). */
  confirm() {
    bell(783.99, 0, 0.45, 0.13); // G5
    bell(1174.66, 0.09, 0.7, 0.12); // D6
  },
  success() {
    bell(523.25, 0, 1.0, 0.15); // C5
    bell(659.25, 0.12, 1.0, 0.15); // E5
    bell(783.99, 0.24, 1.2, 0.15); // G5
    bell(1046.5, 0.38, 1.6, 0.13); // C6
  },
  error() {
    tone(493.88, 0, 0.32, { type: 'triangle', gain: 0.15, lowpass: 1800 }); // B4
    tone(369.99, 0.22, 0.5, { type: 'triangle', gain: 0.15, lowpass: 1500 }); // F#4
  },
};
