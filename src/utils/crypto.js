const SAFETY_EMOJIS = [
  '🛡️', '🚀', '🌊', '🔥', '⚡', '🧭', '🌿', '⭐',
  '💎', '🛰️', '🎯', '🔑', '🌙', '☀️', '🦅', '🏔️',
  '🔔', '🎧', '🧩', '🪐', '⚓', '🎨', '🍀', '🔮',
  '⚙️', '📡', '🦋', '🐬', '🌺', '🏆', '🎵', '🌈'
];

function getSubtle() {
  if (typeof crypto !== 'undefined' && crypto.subtle) return crypto.subtle;
  return null;
}

export function safeRandomId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hasWebCrypto() {
  return Boolean(getSubtle());
}

export function hasRtpScriptTransform() {
  return typeof window !== 'undefined' && typeof window.RTCRtpScriptTransform === 'function';
}

export async function createEcdhKeyPair() {
  const subtle = getSubtle();
  if (!subtle) {
    throw new Error('Secure HTTPS connection required for end-to-end encryption.');
  }
  return subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey', 'deriveBits']
  );
}

export async function exportPublicKeyJwk(publicKey) {
  return getSubtle().exportKey('jwk', publicKey);
}

export async function fingerprintJwkPair(jwkA, jwkB) {
  const details = await deriveSafetyDetails(jwkA, jwkB);
  return details.keyId;
}

export async function deriveSafetyDetails(jwkA, jwkB) {
  const subtle = getSubtle();
  if (!subtle || !jwkA || !jwkB) {
    return { keyId: '', numericCode: '', emojis: '' };
  }
  const parts = [`${jwkA.x}.${jwkA.y}`, `${jwkB.x}.${jwkB.y}`].sort().join('|');
  const buf = new TextEncoder().encode(parts);
  const hash = new Uint8Array(await subtle.digest('SHA-256', buf));

  const keyId = Array.from(hash.slice(0, 4))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();

  // 4 groups of 5 decimal digits for easy phone-call readback verification
  const groups = [];
  for (let i = 0; i < 4; i++) {
    const val = ((hash[i * 4] << 24) >>> 0) + (hash[i * 4 + 1] << 16) + (hash[i * 4 + 2] << 8) + hash[i * 4 + 3];
    groups.push(String(val % 100000).padStart(5, '0'));
  }
  const numericCode = groups.join('  ');

  const emojis = [
    SAFETY_EMOJIS[hash[16] % SAFETY_EMOJIS.length],
    SAFETY_EMOJIS[hash[17] % SAFETY_EMOJIS.length],
    SAFETY_EMOJIS[hash[18] % SAFETY_EMOJIS.length],
    SAFETY_EMOJIS[hash[19] % SAFETY_EMOJIS.length]
  ].join(' ');

  return { keyId, numericCode, emojis };
}

export async function deriveAesKeyFromPeerJwk(privateKey, peerPublicJwk) {
  const subtle = getSubtle();
  const peerKey = await subtle.importKey(
    'jwk',
    peerPublicJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
  return subtle.deriveKey(
    { name: 'ECDH', public: peerKey },
    privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

// Derive an isolated 32-byte raw AES-256-GCM key via HKDF-SHA-256 for media frame transforms
export async function deriveMediaKeyBytes(privateKey, peerPublicJwk, infoLabel = 'vayudrop-media-v3') {
  const subtle = getSubtle();
  const peerKey = await subtle.importKey(
    'jwk',
    peerPublicJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
  const sharedBits = await subtle.deriveBits(
    { name: 'ECDH', public: peerKey },
    privateKey,
    256
  );
  const hkdfBase = await subtle.importKey(
    'raw',
    sharedBits,
    'HKDF',
    false,
    ['deriveBits']
  );
  const salt = new TextEncoder().encode('VayuDrop-E2E-Salt-v3');
  const info = new TextEncoder().encode(infoLabel);
  const derived = await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    hkdfBase,
    256
  );
  return new Uint8Array(derived);
}

export function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function encryptChunkAesGcm(aesKey, arrayBuffer) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await getSubtle().encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    arrayBuffer
  );
  return {
    iv: bytesToBase64(iv),
    cipherBuffer: encrypted
  };
}

export async function decryptChunkAesGcm(aesKey, ivBase64, arrayBuffer) {
  const iv = base64ToBytes(ivBase64);
  return getSubtle().decrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    arrayBuffer
  );
}

export async function encryptJsonPayload(aesKey, payloadObj) {
  const encoded = new TextEncoder().encode(JSON.stringify(payloadObj));
  const { iv, cipherBuffer } = await encryptChunkAesGcm(aesKey, encoded);
  return {
    iv,
    ct: bytesToBase64(new Uint8Array(cipherBuffer))
  };
}

export async function decryptJsonPayload(aesKey, envelope) {
  if (!envelope || typeof envelope.iv !== 'string' || typeof envelope.ct !== 'string') {
    throw new Error('Invalid encrypted message envelope');
  }
  const cipherBytes = base64ToBytes(envelope.ct);
  const plainBuf = await decryptChunkAesGcm(aesKey, envelope.iv, cipherBytes.buffer);
  return JSON.parse(new TextDecoder().decode(plainBuf));
}

export async function computeSha256Hex(blob) {
  const subtle = getSubtle();
  if (!subtle || !blob || blob.size > 250 * 1024 * 1024) return null;
  const buf = await blob.arrayBuffer();
  const digest = await subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
