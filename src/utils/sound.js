let audioCtx = null;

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

function playTone(freq, delay, duration, gainPeak = 0.06) {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export function playPairChime(muted) {
  if (muted) return;
  playTone(587.33, 0, 0.18, 0.05);
  playTone(880, 0.09, 0.24, 0.05);
}

export function playIncomingChime(muted) {
  if (muted) return;
  playTone(659.25, 0, 0.16, 0.06);
  playTone(783.99, 0.1, 0.22, 0.06);
}

export function playDoneChime(muted) {
  if (muted) return;
  playTone(523.25, 0, 0.16, 0.05);
  playTone(659.25, 0.08, 0.18, 0.05);
  playTone(1046.5, 0.16, 0.3, 0.06);
}
