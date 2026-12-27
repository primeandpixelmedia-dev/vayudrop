const ADJECTIVES = [
  'Swift', 'Silver', 'Amber', 'Cedar', 'Cobalt', 'Solar', 'Breeze', 'River', 'Summit', 'Atlas', 'Kiran', 'Tejas'
];
const NOUNS = [
  'Falcon', 'Kite', 'Horizon', 'Beacon', 'Vector', 'Compass', 'Spark', 'Harbor', 'Orbit', 'Pulse', 'Monsoon', 'Crest'
];

export function detectDeviceMeta() {
  const ua = navigator.userAgent || '';
  let os = 'Desktop';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/CrOS/i.test(ua)) os = 'ChromeOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\//i.test(ua)) browser = 'Opera';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  let deviceType = 'laptop';
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
    deviceType = 'tablet';
  } else if (/Mobile|iPhone|Android/i.test(ua)) {
    deviceType = 'mobile';
  } else if (/Windows|Linux/i.test(ua) && window.screen?.width >= 1920) {
    deviceType = 'desktop';
  }

  return { os, browser, deviceType };
}

export function getOrCreateDeviceIdentity() {
  const meta = detectDeviceMeta();
  let deviceId = '';
  let savedName = '';
  try {
    deviceId = localStorage.getItem('vayudrop_device_id') || '';
    if (!deviceId) {
      deviceId = 'dev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      localStorage.setItem('vayudrop_device_id', deviceId);
    }
    savedName = localStorage.getItem('vayudrop_device_name') || '';
  } catch {
    deviceId = 'dev_' + Math.random().toString(36).slice(2, 14);
  }

  if (!savedName) {
    const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
    savedName = `${adj} ${noun} · ${meta.os}`;
    try {
      localStorage.setItem('vayudrop_device_name', savedName);
    } catch {
      // ignore storage failure
    }
  }

  return {
    deviceId,
    name: savedName,
    ...meta
  };
}

export function saveDeviceName(name) {
  try {
    localStorage.setItem('vayudrop_device_name', name);
  } catch {
    // ignore
  }
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, exp);
  return `${val >= 100 || exp === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[exp]}`;
}

export function formatSpeed(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 MB/s';
  const mbps = (bytesPerSec * 8) / 1_000_000;
  const mbs = bytesPerSec / (1024 * 1024);
  if (mbs < 0.1) {
    return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
  }
  return `${mbs.toFixed(1)} MB/s (${mbps.toFixed(0)} Mbps)`;
}

export function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  return `${m}m ${s}s`;
}

export function formatPinDisplay(pin) {
  const clean = String(pin || '').replace(/\D/g, '');
  if (clean.length === 6) return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  return clean || '--- ---';
}
