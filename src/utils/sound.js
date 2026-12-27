let audioCtx = null;
let ringTimer = null;
let ringbackTimer = null;

function getCtx() {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (AudioContext) audioCtx = new AudioContext();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playSoftVoice(freq, delay, duration, gainPeak = 0.045, type = 'sine', filterFreq = 2200) {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime + delay;

  const osc = ctx.createOscillator();
  const overtone = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  const overGain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  overtone.type = 'sine';
  overtone.frequency.setValueAtTime(freq * 2, now);
  overGain.gain.setValueAtTime(0.18, now);

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(filterFreq, now);
  filter.Q.setValueAtTime(0.7, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(gainPeak, now + 0.032);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(filter);
  overtone.connect(overGain);
  overGain.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  overtone.start(now);
  osc.stop(now + duration + 0.04);
  overtone.stop(now + duration + 0.04);
}

export function playPairChime(muted) {
  if (muted) return;
  playSoftVoice(587.33, 0, 0.24, 0.042, 'sine', 2400);
  playSoftVoice(880, 0.09, 0.34, 0.04, 'sine', 2800);
}

export function playIncomingChime(muted) {
  if (muted) return;
  playSoftVoice(659.25, 0, 0.2, 0.045, 'triangle', 2200);
  playSoftVoice(880, 0.11, 0.28, 0.04, 'sine', 2500);
}

export function playDoneChime(muted) {
  if (muted) return;
  playSoftVoice(587.33, 0, 0.18, 0.036, 'sine', 2200);
  playSoftVoice(739.99, 0.08, 0.22, 0.036, 'sine', 2400);
  playSoftVoice(1174.66, 0.16, 0.38, 0.042, 'sine', 3000);
}

export function playMsgChime(muted) {
  if (muted) return;
  playSoftVoice(783.99, 0, 0.12, 0.028, 'sine', 2600);
  playSoftVoice(1046.5, 0.055, 0.18, 0.024, 'sine', 2800);
}

export function playCallEndChime(muted) {
  if (muted) return;
  playSoftVoice(440, 0, 0.18, 0.035, 'sine', 1400);
  playSoftVoice(329.63, 0.1, 0.28, 0.032, 'sine', 1200);
}

// Warm ambient Dmaj9 marimba arpeggio — subtle, modern, unmistakable incoming ringtone
function playMarimbaRingBurst() {
  const notes = [
    { f: 587.33, d: 0.0, dur: 0.42, g: 0.046 },   // D5
    { f: 739.99, d: 0.13, dur: 0.42, g: 0.042 },  // F#5
    { f: 880.0, d: 0.26, dur: 0.48, g: 0.044 },   // A5
    { f: 1108.73, d: 0.39, dur: 0.62, g: 0.036 }, // C#6
    { f: 1318.51, d: 0.54, dur: 0.78, g: 0.026 }  // E6
  ];
  for (const n of notes) {
    playSoftVoice(n.f, n.d, n.dur, n.g, 'triangle', 2200);
  }
  try {
    navigator.vibrate?.([140, 90, 140]);
  } catch {}
}

export function startRingtone(muted) {
  stopRingtone();
  if (muted) return;
  playMarimbaRingBurst();
  ringTimer = setInterval(playMarimbaRingBurst, 2600);
}

export function stopRingtone() {
  if (ringTimer) {
    clearInterval(ringTimer);
    ringTimer = null;
  }
  try { navigator.vibrate?.(0); } catch {}
}

// Subtle outgoing caller ringback cue ("Calling / Ringing..." warm filtered dual-tone pulse)
function playRingbackPulse() {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const duration = 0.88;

  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc1.type = 'sine';
  osc2.type = 'sine';
  osc1.frequency.setValueAtTime(425, now);
  osc2.frequency.setValueAtTime(480, now);

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(1050, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(0.022, now + 0.08);
  gain.gain.setValueAtTime(0.022, now + duration - 0.16);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc1.connect(filter);
  osc2.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  osc1.start(now);
  osc2.start(now);
  osc1.stop(now + duration + 0.04);
  osc2.stop(now + duration + 0.04);
}

export function startCallerRingback(muted) {
  stopCallerRingback();
  if (muted) return;
  playRingbackPulse();
  ringbackTimer = setInterval(playRingbackPulse, 2900);
}

export function stopCallerRingback() {
  if (ringbackTimer) {
    clearInterval(ringbackTimer);
    ringbackTimer = null;
  }
}

export function previewRingtone() {
  playMarimbaRingBurst();
}
