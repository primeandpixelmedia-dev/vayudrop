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

export async function createEcdhKeyPair() {
  const subtle = getSubtle();
  if (!subtle) {
    throw new Error('Secure HTTPS connection required for end-to-end encryption.');
  }
  return subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveKey']
  );
}

export async function exportPublicKeyJwk(publicKey) {
  return getSubtle().exportKey('jwk', publicKey);
}

export async function computeKeyFingerprint(aesKey) {
  // Derive a non-secret 8-hex key check value via encrypting fixed zero block with fixed zero IV? No, derive fingerprint from sorted public JWKs!
  return aesKey ? 'AES-256-GCM' : '';
}

export async function fingerprintJwkPair(jwkA, jwkB) {
  const subtle = getSubtle();
  if (!subtle || !jwkA || !jwkB) return '';
  const parts = [`${jwkA.x}.${jwkA.y}`, `${jwkB.x}.${jwkB.y}`].sort().join('|');
  const buf = new TextEncoder().encode(parts);
  const hash = await subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash))
    .slice(0, 4)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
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

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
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

export async function computeSha256Hex(blob) {
  const subtle = getSubtle();
  if (!subtle || !blob || blob.size > 250 * 1024 * 1024) return null;
  const buf = await blob.arrayBuffer();
  const digest = await subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
