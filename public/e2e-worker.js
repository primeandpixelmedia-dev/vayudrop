/* VayuDrop v3 — WebRTC RTCRtpScriptTransform E2E Frame Encryption Worker
 * Encrypts encoded audio/video payloads using AES-256-GCM derived via HKDF-SHA-256
 * from the session ECDH P-256 shared secret.
 * Keeps minimal codec framing bytes unencrypted so RTP packetizers & jitter buffers work cleanly:
 *   - Opus audio: 1 byte TOC
 *   - Video keyframe: 10 bytes (VP8/VP9 safe descriptor)
 *   - Video delta frame: 3 bytes
 * Frame trailer layout: [ciphertext payload] [12-byte random IV] [1-byte version=1] [1-byte unencryptedHdrLen]
 * Note: AES-GCM appends a 16-byte auth tag inside the ciphertext segment.
 */

const VERSION = 0x01;
const IV_LEN = 12;
const TRAILER_LEN = IV_LEN + 2; // 12B IV + 1B version + 1B headerLen
const MAGIC = 0x56; // 'V' tag marker inside header check

const state = {
  encryptKey: null,
  decryptKey: null,
  epoch: 0,
  enabled: false
};

async function importRawKey(rawBytes) {
  return crypto.subtle.importKey(
    'raw',
    rawBytes,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'set-key' && msg.rawKey) {
    try {
      const key = await importRawKey(msg.rawKey);
      if (msg.direction === 'encrypt') state.encryptKey = key;
      else if (msg.direction === 'decrypt') state.decryptKey = key;
      else {
        state.encryptKey = key;
        state.decryptKey = key;
      }
      state.epoch = msg.epoch || state.epoch + 1;
      state.enabled = true;
    } catch {
      state.enabled = false;
    }
  } else if (msg.type === 'clear-key') {
    state.encryptKey = null;
    state.decryptKey = null;
    state.enabled = false;
  }
};

function getHeaderLength(frame) {
  // Audio frames carry Opus payload; keep 1-byte TOC clear
  if (frame.type === undefined) return 1;
  // Video frames: keep minimal header for decoder sync
  return frame.type === 'key' ? 10 : 3;
}

async function encryptFrame(encodedFrame, controller) {
  try {
    const key = state.encryptKey;
    if (!state.enabled || !key || encodedFrame.data.byteLength === 0) {
      controller.enqueue(encodedFrame);
      return;
    }

    const src = new Uint8Array(encodedFrame.data);
    const hdrLen = Math.min(getHeaderLength(encodedFrame), src.byteLength);
    const header = src.subarray(0, hdrLen);
    const body = src.subarray(hdrLen);

    const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
    const additionalData = new Uint8Array(hdrLen + 2);
    additionalData.set(header, 0);
    additionalData[hdrLen] = VERSION;
    additionalData[hdrLen + 1] = MAGIC;

    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData },
      key,
      body
    );
    const cipherBytes = new Uint8Array(cipherBuf);

    const out = new Uint8Array(hdrLen + cipherBytes.byteLength + TRAILER_LEN);
    out.set(header, 0);
    out.set(cipherBytes, hdrLen);
    out.set(iv, hdrLen + cipherBytes.byteLength);
    out[out.byteLength - 2] = VERSION;
    out[out.byteLength - 1] = hdrLen;

    encodedFrame.data = out.buffer;
    controller.enqueue(encodedFrame);
  } catch {
    // Drop frame rather than leaking unencrypted media
  }
}

async function decryptFrame(encodedFrame, controller) {
  try {
    const key = state.decryptKey;
    const src = new Uint8Array(encodedFrame.data);
    if (!state.enabled || !key || src.byteLength <= TRAILER_LEN + 16) {
      return;
    }

    const version = src[src.byteLength - 2];
    const hdrLen = src[src.byteLength - 1];
    if (version !== VERSION || hdrLen > 16 || hdrLen + TRAILER_LEN + 16 > src.byteLength) {
      return;
    }

    const header = src.subarray(0, hdrLen);
    const cipherEnd = src.byteLength - TRAILER_LEN;
    const cipherBytes = src.subarray(hdrLen, cipherEnd);
    const iv = src.subarray(cipherEnd, cipherEnd + IV_LEN);

    const additionalData = new Uint8Array(hdrLen + 2);
    additionalData.set(header, 0);
    additionalData[hdrLen] = VERSION;
    additionalData[hdrLen + 1] = MAGIC;

    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData },
      key,
      cipherBytes
    );
    const plainBytes = new Uint8Array(plainBuf);

    const out = new Uint8Array(hdrLen + plainBytes.byteLength);
    out.set(header, 0);
    out.set(plainBytes, hdrLen);

    encodedFrame.data = out.buffer;
    controller.enqueue(encodedFrame);
  } catch {
    // Drop tampered / mismatched-epoch frames silently
  }
}

// Standard W3C RTCRtpScriptTransform entry point
self.onrtctransform = (event) => {
  const { transformer } = event;
  const op = transformer.options?.operation;
  const transformFn = op === 'encrypt' ? encryptFrame : decryptFrame;

  const transformStream = new TransformStream({
    transform: transformFn
  });

  transformer.readable
    .pipeThrough(transformStream)
    .pipeTo(transformer.writable)
    .catch(() => {});
};
