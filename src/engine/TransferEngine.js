import {
  createEcdhKeyPair,
  exportPublicKeyJwk,
  deriveAesKeyFromPeerJwk,
  deriveMediaKeyBytes,
  deriveSafetyDetails,
  encryptChunkAesGcm,
  decryptChunkAesGcm,
  encryptJsonPayload,
  decryptJsonPayload,
  computeSha256Hex,
  hasRtpScriptTransform,
  safeRandomId
} from '../utils/crypto.js';

const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' }
];

// Safe chunk sizes below Safari/Firefox/Android SCTP 64KiB maxMessageSize
const RTC_CHUNK_SIZE = 32 * 1024;
const RELAY_CHUNK_SIZE = 48 * 1024;
const MAX_RTC_BUFFERED = 3 * 1024 * 1024;
const RTC_BUFFERED_THRESHOLD = 512 * 1024;
const RELAY_WINDOW_CHUNKS = 32;
const RELAY_ACK_EVERY = 8;
const RELAY_ACK_TIMEOUT_MS = 18000;

export const QUALITY_PRESETS = {
  auto: { id: 'auto', width: 1280, height: 720, fps: 30, maxBitrate: 2_500_000, deg: 'balanced' },
  hd1080: { id: 'hd1080', width: 1920, height: 1080, fps: 30, maxBitrate: 4_500_000, deg: 'maintain-resolution' },
  smooth60: { id: 'smooth60', width: 1280, height: 720, fps: 60, maxBitrate: 3_500_000, deg: 'maintain-framerate' },
  saver: { id: 'saver', width: 854, height: 480, fps: 24, maxBitrate: 700_000, deg: 'maintain-framerate' }
};

function encodeFrame(headerObj, payloadBuffer) {
  const headerBytes = new TextEncoder().encode(JSON.stringify(headerObj));
  const payloadBytes = new Uint8Array(payloadBuffer);
  const out = new Uint8Array(4 + headerBytes.length + payloadBytes.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, headerBytes.length, false);
  out.set(headerBytes, 4);
  out.set(payloadBytes, 4 + headerBytes.length);
  return out.buffer;
}

function decodeFrame(arrayBuffer) {
  if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < 8) return null;
  const view = new DataView(arrayBuffer);
  const headerLen = view.getUint32(0, false);
  if (headerLen <= 0 || headerLen > 4096 || 4 + headerLen > arrayBuffer.byteLength) return null;
  const headerBytes = new Uint8Array(arrayBuffer, 4, headerLen);
  const header = JSON.parse(new TextDecoder().decode(headerBytes));
  const payloadBuffer = arrayBuffer.slice(4 + headerLen);
  return { header, payloadBuffer };
}

export class TransferEngine {
  constructor({ sendSignal, sendBinary, onEvent, iceServers = null }) {
    this.sendSignal = sendSignal;
    this.sendBinary = sendBinary;
    this.onEvent = onEvent;
    this.selfPeerId = null;
    this.iceServers = Array.isArray(iceServers) && iceServers.length > 0 ? iceServers : DEFAULT_ICE_SERVERS;
    this.sessions = new Map(); // peerId -> session
    this.sessionPromises = new Map();
    this.activeSends = new Map();
    this.incomingTransfers = new Map();
    this.preferredRoutes = new Map(); // peerId -> 'auto' | 'relay'
    this.activeCall = null; // { callId, peerId, peerName, mode, direction, e2eMediaMode, localStream, screenStream, remoteStream, ... }
    this.callQuality = 'hd1080';
    this.lastStatsBytes = null;
    this.lastStatsTs = 0;
  }

  setSelfPeerId(peerId) {
    this.selfPeerId = peerId;
  }

  setIceServers(servers) {
    if (Array.isArray(servers) && servers.length > 0) {
      this.iceServers = servers;
    } else {
      this.iceServers = DEFAULT_ICE_SERVERS;
    }
  }

  setPreferredRoute(peerId, route) {
    this.preferredRoutes.set(peerId, route);
    const session = this.sessions.get(peerId);
    if (session) {
      session.preferredRoute = route;
      this.emitTransportState(peerId);
    }
  }

  getPreferredRoute(peerId) {
    return this.preferredRoutes.get(peerId) || 'auto';
  }

  getSessionKeyId(peerId) {
    return this.sessions.get(peerId)?.keyId || '';
  }

  getSessionSafety(peerId) {
    const s = this.sessions.get(peerId);
    if (!s || !s.keyId) return null;
    return {
      keyId: s.keyId,
      numericCode: s.numericCode || '',
      emojis: s.emojis || '',
      epoch: s.keyEpoch || 1,
      peerHasFrameTransform: Boolean(s.peerHasFrameTransform)
    };
  }

  ensureSession(peerId) {
    const existing = this.sessions.get(peerId);
    if (existing) return Promise.resolve(existing);

    const inflight = this.sessionPromises.get(peerId);
    if (inflight) return inflight;

    const promise = this._createSessionInternal(peerId).finally(() => {
      this.sessionPromises.delete(peerId);
    });
    this.sessionPromises.set(peerId, promise);
    return promise;
  }

  async _createSessionInternal(peerId) {
    const ecdhPair = await createEcdhKeyPair();
    const pubJwk = await exportPublicKeyJwk(ecdhPair.publicKey);
    const isInitiator = Boolean(this.selfPeerId && this.selfPeerId > peerId);

    const s = {
      peerId,
      isInitiator,
      preferredRoute: this.getPreferredRoute(peerId),
      pc: null,
      ctrlChannel: null,
      dataChannel: null,
      ecdhPair,
      pubJwk,
      peerPubJwk: null,
      aesKey: null,
      sendMediaKeyBytes: null,
      recvMediaKeyBytes: null,
      keyId: '',
      numericCode: '',
      emojis: '',
      keyEpoch: 1,
      peerHasFrameTransform: false,
      worker: null,
      transformedSenders: new WeakSet(),
      transformedReceivers: new WeakSet(),
      aesWaiters: [],
      makingOffer: false,
      ignoreOffer: false,
      transport: 'CONNECTING',
      rtcWaiters: [],
      recvQueue: Promise.resolve(),
      ecdhSent: false
    };

    this.sessions.set(peerId, s);

    this.sendSignal(peerId, {
      kind: 'ecdh-pub',
      jwk: pubJwk,
      hasFrameTransform: hasRtpScriptTransform(),
      epoch: 1
    });
    s.ecdhSent = true;

    this.initPeerConnection(s);
    return s;
  }

  _ensureWorker(s) {
    if (s.worker) return s.worker;
    if (!hasRtpScriptTransform() || typeof Worker === 'undefined') return null;
    try {
      const worker = new Worker('/e2e-worker.js');
      s.worker = worker;
      if (s.sendMediaKeyBytes) {
        worker.postMessage({
          type: 'set-key',
          direction: 'encrypt',
          rawKey: s.sendMediaKeyBytes,
          epoch: s.keyEpoch
        });
      }
      if (s.recvMediaKeyBytes) {
        worker.postMessage({
          type: 'set-key',
          direction: 'decrypt',
          rawKey: s.recvMediaKeyBytes,
          epoch: s.keyEpoch
        });
      }
      return worker;
    } catch {
      return null;
    }
  }

  _syncWorkerKeys(s) {
    if (!s.worker) return;
    if (s.sendMediaKeyBytes) {
      s.worker.postMessage({
        type: 'set-key',
        direction: 'encrypt',
        rawKey: s.sendMediaKeyBytes,
        epoch: s.keyEpoch
      });
    }
    if (s.recvMediaKeyBytes) {
      s.worker.postMessage({
        type: 'set-key',
        direction: 'decrypt',
        rawKey: s.recvMediaKeyBytes,
        epoch: s.keyEpoch
      });
    }
  }

  _attachSenderTransform(s, sender) {
    if (!this.activeCall || this.activeCall.peerId !== s.peerId) return;
    if (!this.activeCall.useFrameTransform) return;
    if (!sender || s.transformedSenders.has(sender)) return;
    const worker = this._ensureWorker(s);
    if (!worker || typeof window.RTCRtpScriptTransform !== 'function') return;
    try {
      sender.transform = new window.RTCRtpScriptTransform(worker, { operation: 'encrypt' });
      s.transformedSenders.add(sender);
    } catch {
      // Fall back gracefully without breaking DTLS-SRTP media flow
    }
  }

  _attachReceiverTransform(s, receiver) {
    if (!this.activeCall || this.activeCall.peerId !== s.peerId) return;
    if (!this.activeCall.useFrameTransform) return;
    if (!receiver || s.transformedReceivers.has(receiver)) return;
    const worker = this._ensureWorker(s);
    if (!worker || typeof window.RTCRtpScriptTransform !== 'function') return;
    try {
      receiver.transform = new window.RTCRtpScriptTransform(worker, { operation: 'decrypt' });
      s.transformedReceivers.add(receiver);
    } catch {
      // Fall back gracefully
    }
  }

  async rotateSessionKeys(peerId) {
    const s = await this.ensureSession(peerId);
    const ecdhPair = await createEcdhKeyPair();
    const pubJwk = await exportPublicKeyJwk(ecdhPair.publicKey);
    s.ecdhPair = ecdhPair;
    s.pubJwk = pubJwk;
    s.aesKey = null;
    s.keyEpoch = (s.keyEpoch || 1) + 1;
    s.ecdhSent = true;
    this.sendSignal(peerId, {
      kind: 'ecdh-pub',
      jwk: pubJwk,
      hasFrameTransform: hasRtpScriptTransform(),
      epoch: s.keyEpoch,
      isRotate: true
    });
    this.emitTransportState(peerId);
    await this.waitForAesKey(s, 6000);
    return this.getSessionSafety(peerId);
  }

  initPeerConnection(s) {
    if (s.pc || typeof RTCPeerConnection === 'undefined') return;
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: this.iceServers });
    } catch {
      s.transport = 'CLOUD_RELAY';
      this.emitTransportState(s.peerId);
      return;
    }
    s.pc = pc;

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sendSignal(s.peerId, { kind: 'ice', candidate: e.candidate.toJSON() });
      }
    };

    pc.oniceconnectionstatechange = () => {
      const state = pc.iceConnectionState;
      if (state === 'connected' || state === 'completed') {
        this.inspectIceRoute(s);
        if (this.activeCall && this.activeCall.peerId === s.peerId) {
          this.activeCall.state = 'active';
          this.emitCallUpdate();
        }
      } else if (state === 'failed') {
        if (s.transport === 'CONNECTING' || s.dataChannel?.readyState !== 'open') {
          s.transport = 'CLOUD_RELAY';
          this.emitTransportState(s.peerId);
        }
        if (this.activeCall && this.activeCall.peerId === s.peerId) {
          this.onEvent({
            type: 'engine-error',
            peerId: s.peerId,
            message: 'Direct P2P call blocked by firewall/NAT. Add a TURN server in Security Settings for strict networks.'
          });
        }
      } else if (state === 'disconnected') {
        if (s.transport === 'CONNECTING' || s.dataChannel?.readyState !== 'open') {
          s.transport = 'CLOUD_RELAY';
          this.emitTransportState(s.peerId);
        }
      }
    };

    pc.ontrack = (ev) => {
      if (!this.activeCall || this.activeCall.peerId !== s.peerId) return;
      this._attachReceiverTransform(s, ev.receiver);
      if (!this.activeCall.remoteStream) {
        this.activeCall.remoteStream = new MediaStream();
      }
      const track = ev.track;
      const alreadyHas = this.activeCall.remoteStream.getTracks().some((t) => t.id === track.id);
      if (!alreadyHas) {
        this.activeCall.remoteStream.addTrack(track);
      }
      this.activeCall.remoteStreamVersion = (this.activeCall.remoteStreamVersion || 0) + 1;
      track.onunmute = () => {
        if (this.activeCall) {
          this.activeCall.remoteStreamVersion = (this.activeCall.remoteStreamVersion || 0) + 1;
          this.emitCallUpdate();
        }
      };
      track.onended = () => {
        if (this.activeCall?.remoteStream) {
          this.activeCall.remoteStream.removeTrack(track);
          this.activeCall.remoteStreamVersion = (this.activeCall.remoteStreamVersion || 0) + 1;
          this.emitCallUpdate();
        }
      };
      this.emitCallUpdate();
    };

    pc.onsignalingstatechange = () => {
      if (pc.signalingState === 'stable' && s.pendingNegotiation) {
        s.pendingNegotiation = false;
        this._negotiate(s);
      }
    };

    pc.onnegotiationneeded = async () => {
      if (!s.isInitiator && !this.activeCall) return;
      this._negotiate(s);
    };

    if (s.isInitiator) {
      const ctrl = pc.createDataChannel('ctrl', { ordered: true });
      const data = pc.createDataChannel('data', { ordered: true });
      this.wireCtrlChannel(s, ctrl);
      this.wireDataChannel(s, data);
    } else {
      pc.ondatachannel = (ev) => {
        if (ev.channel.label === 'ctrl') {
          this.wireCtrlChannel(s, ev.channel);
        } else if (ev.channel.label === 'data') {
          this.wireDataChannel(s, ev.channel);
        }
      };
    }
  }

  wireCtrlChannel(s, channel) {
    s.ctrlChannel = channel;
    channel.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data);
        this.handleAppControl(s.peerId, msg);
      } catch {
        // ignore
      }
    };
  }

  wireDataChannel(s, channel) {
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = RTC_BUFFERED_THRESHOLD;
    s.dataChannel = channel;

    channel.onopen = () => {
      this.inspectIceRoute(s);
      while (s.rtcWaiters.length) {
        const resolve = s.rtcWaiters.shift();
        resolve(true);
      }
    };

    channel.onclose = () => {
      if (s.transport !== 'CLOUD_RELAY') {
        s.transport = 'CLOUD_RELAY';
        this.emitTransportState(s.peerId);
      }
    };

    channel.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      s.recvQueue = s.recvQueue
        .then(() => this.handleIncomingBinaryFrame(s, ev.data, false))
        .catch((err) => {
          console.error('RTC frame error:', err);
          this.onEvent({
            type: 'engine-error',
            peerId: s.peerId,
            message: err?.message || 'Direct P2P frame error'
          });
        });
    };
  }

  async inspectIceRoute(s) {
    if (!s.pc) return;
    try {
      const stats = await s.pc.getStats();
      let selectedPair = null;
      stats.forEach((report) => {
        if (report.type === 'transport' && report.selectedCandidatePairId) {
          selectedPair = stats.get(report.selectedCandidatePairId);
        }
      });
      if (!selectedPair) {
        stats.forEach((report) => {
          if (report.type === 'candidate-pair' && report.state === 'succeeded') {
            selectedPair = report;
          }
        });
      }
      if (selectedPair && selectedPair.localCandidateId) {
        const local = stats.get(selectedPair.localCandidateId);
        if (local?.candidateType === 'host') {
          s.transport = 'LAN_P2P';
        } else if (local?.candidateType === 'relay') {
          s.transport = 'CLOUD_RELAY';
        } else {
          s.transport = 'WAN_P2P';
        }
      } else if (s.dataChannel?.readyState === 'open') {
        s.transport = 'WAN_P2P';
      }
      this.emitTransportState(s.peerId);
    } catch {
      if (s.dataChannel?.readyState === 'open') {
        s.transport = 'WAN_P2P';
        this.emitTransportState(s.peerId);
      }
    }
  }

  emitTransportState(peerId) {
    const s = this.sessions.get(peerId);
    if (!s) return;
    const effective = s.preferredRoute === 'relay' ? 'CLOUD_RELAY' : s.transport;
    this.onEvent({
      type: 'transport-changed',
      peerId,
      transport: effective,
      keyId: s.keyId || '',
      safety: this.getSessionSafety(peerId)
    });
  }

  async handleSignal(fromPeerId, payload) {
    if (!payload || typeof payload !== 'object') return;
    const s = await this.ensureSession(fromPeerId);

    if (payload.kind === 'ecdh-req') {
      this.sendSignal(fromPeerId, {
        kind: 'ecdh-pub',
        jwk: s.pubJwk,
        hasFrameTransform: hasRtpScriptTransform(),
        epoch: s.keyEpoch || 1
      });
      s.ecdhSent = true;
      return;
    }

    if (payload.kind === 'ecdh-pub' && payload.jwk) {
      try {
        s.peerHasFrameTransform = Boolean(payload.hasFrameTransform);
        const safety = await deriveSafetyDetails(s.pubJwk, payload.jwk);
        const alreadyDerived = s.aesKey && s.keyId === safety.keyId;

        if (!alreadyDerived) {
          s.peerPubJwk = payload.jwk;
          s.aesKey = await deriveAesKeyFromPeerJwk(s.ecdhPair.privateKey, payload.jwk);
          s.keyId = safety.keyId;
          s.numericCode = safety.numericCode;
          s.emojis = safety.emojis;
          if (payload.epoch && payload.epoch > (s.keyEpoch || 1)) {
            s.keyEpoch = payload.epoch;
          }

          // Derive isolated directional AES-256-GCM keys for WebRTC Frame E2E transforms
          const sendLabel = `vayudrop-media-v3:${this.selfPeerId}->${fromPeerId}`;
          const recvLabel = `vayudrop-media-v3:${fromPeerId}->${this.selfPeerId}`;
          s.sendMediaKeyBytes = await deriveMediaKeyBytes(s.ecdhPair.privateKey, payload.jwk, sendLabel);
          s.recvMediaKeyBytes = await deriveMediaKeyBytes(s.ecdhPair.privateKey, payload.jwk, recvLabel);
          this._syncWorkerKeys(s);

          if (!payload.isReply) {
            this.sendSignal(fromPeerId, {
              kind: 'ecdh-pub',
              jwk: s.pubJwk,
              hasFrameTransform: hasRtpScriptTransform(),
              epoch: s.keyEpoch,
              isReply: true
            });
          }
          if (payload.isRotate) {
            this.onEvent({
              type: 'keys-rotated',
              peerId: fromPeerId,
              safety: this.getSessionSafety(fromPeerId)
            });
          }
          this.emitTransportState(fromPeerId);
        }
        while (s.aesWaiters.length) {
          const resolve = s.aesWaiters.shift();
          resolve(s.aesKey);
        }
      } catch (err) {
        console.error('ECDH key derivation failed:', err);
        this.onEvent({
          type: 'engine-error',
          peerId: fromPeerId,
          message: 'Encryption handshake failed. Retrying...'
        });
      }
      return;
    }

    if (payload.kind === 'app-ctrl' && payload.msg) {
      this.handleAppControl(fromPeerId, payload.msg);
      return;
    }

    const pc = s.pc;
    if (!pc) return;

    if (payload.kind === 'sdp' && payload.description) {
      const desc = payload.description;
      const polite = !s.isInitiator;
      const offerCollision =
        desc.type === 'offer' && (s.makingOffer || pc.signalingState !== 'stable');
      s.ignoreOffer = !polite && offerCollision;
      if (s.ignoreOffer) return;

      try {
        await pc.setRemoteDescription(desc);
        if (desc.type === 'offer') {
          await pc.setLocalDescription();
          this.sendSignal(fromPeerId, {
            kind: 'sdp',
            description: pc.localDescription.toJSON()
          });
        }
      } catch (err) {
        console.warn('SDP signal error:', err);
      }
      return;
    }

    if (payload.kind === 'ice' && payload.candidate) {
      try {
        await pc.addIceCandidate(payload.candidate);
      } catch {
        // ignore stale candidate
      }
    }
  }

  handleBinaryRelay(arrayBuffer) {
    let decoded;
    try {
      decoded = decodeFrame(arrayBuffer);
    } catch {
      return;
    }
    if (!decoded || !decoded.header?.from) return;

    const fromPeerId = decoded.header.from;
    this.ensureSession(fromPeerId).then((s) => {
      s.recvQueue = s.recvQueue
        .then(() => this.handleIncomingBinaryFrame(s, arrayBuffer, true, decoded))
        .catch((err) => {
          console.error('Relay frame error:', err);
          const recv = this.incomingTransfers.get(decoded.header.tId);
          if (recv && !recv.failed) {
            recv.failed = true;
            recv.cancelled = true;
            this.sendAppControl(fromPeerId, {
              kind: 'transfer-cancel',
              tId: decoded.header.tId,
              reason: err?.message || 'Decryption error'
            });
            this.onEvent({
              type: 'transfer-finished',
              transfer: {
                id: decoded.header.tId,
                peerId: fromPeerId,
                direction: 'received',
                kind: 'file',
                fileName: recv.files[0]?.name || 'Transfer',
                fileCount: recv.files.length,
                totalBytes: recv.totalBytes,
                transferredBytes: recv.receivedBytes,
                transport: 'CLOUD_RELAY',
                avgSpeedMbps: 0,
                status: 'failed',
                reason: err?.message || 'Relay decryption failed',
                createdAt: Date.now()
              }
            });
            this.incomingTransfers.delete(decoded.header.tId);
          }
        });
    });
  }

  sendAppControl(peerId, msg) {
    this.sendSignal(peerId, { kind: 'app-ctrl', msg });
  }

  async waitForAesKey(s, timeoutMs = 6000) {
    if (s.aesKey) return s.aesKey;
    this.sendSignal(s.peerId, { kind: 'ecdh-req' });
    this.sendSignal(s.peerId, {
      kind: 'ecdh-pub',
      jwk: s.pubJwk,
      hasFrameTransform: hasRtpScriptTransform(),
      epoch: s.keyEpoch || 1
    });
    s.ecdhSent = true;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = s.aesWaiters.indexOf(onReady);
        if (idx >= 0) s.aesWaiters.splice(idx, 1);
        reject(new Error('Encryption handshake timed out. Make sure the receiver tab is open.'));
      }, timeoutMs);
      const onReady = (key) => {
        clearTimeout(timer);
        resolve(key);
      };
      s.aesWaiters.push(onReady);
    });
  }

  // ==================== TRUE E2E ENCRYPTED MESSAGING & CHAT ====================

  async sendEncryptedChat(peerId, peerName, text, { ttlMs = 0 } = {}) {
    const cleanText = String(text || '');
    if (!cleanText.trim()) return null;
    const s = await this.ensureSession(peerId);
    const aesKey = await this.waitForAesKey(s);

    const msgId = safeRandomId();
    const sentAt = Date.now();
    const expiresAt = ttlMs > 0 ? sentAt + ttlMs : 0;

    const envelope = await encryptJsonPayload(aesKey, {
      kind: 'chat-msg',
      id: msgId,
      text: cleanText,
      sentAt,
      ttlMs
    });

    this.sendAppControl(peerId, {
      kind: 'e2e-chat',
      keyId: s.keyId,
      envelope
    });

    const record = {
      id: msgId,
      peerId,
      peerName,
      direction: 'sent',
      text: cleanText,
      sentAt,
      expiresAt,
      ttlMs,
      status: 'sent',
      encrypted: true,
      keyId: s.keyId
    };

    this.onEvent({ type: 'chat-message', message: record });
    return record;
  }

  // Backward-compatible alias for clipboard text beaming (now 100% E2E AES-256-GCM!)
  async sendText(peerId, peerName, text) {
    return this.sendEncryptedChat(peerId, peerName, text, { ttlMs: 0 });
  }

  async sendChatMeta(peerId, metaKind, extra = {}) {
    const s = await this.ensureSession(peerId);
    if (!s.aesKey) return;
    try {
      const envelope = await encryptJsonPayload(s.aesKey, {
        kind: metaKind,
        ...extra,
        ts: Date.now()
      });
      this.sendAppControl(peerId, {
        kind: 'e2e-chat',
        keyId: s.keyId,
        envelope
      });
    } catch {
      // ignore non-critical typing/receipt failure
    }
  }

  // ==================== E2E AUDIO, VIDEO CALL & SCREEN SHARE ====================

  async _negotiate(s) {
    const pc = s?.pc;
    if (!pc) return;
    if (s.makingOffer || pc.signalingState !== 'stable') {
      s.pendingNegotiation = true;
      return;
    }
    try {
      s.makingOffer = true;
      await pc.setLocalDescription();
      this.sendSignal(s.peerId, { kind: 'sdp', description: pc.localDescription.toJSON() });
    } catch {
      s.pendingNegotiation = true;
    } finally {
      s.makingOffer = false;
    }
  }

  _preferVp8OnSender(pc, sender) {
    try {
      if (!pc || !sender || typeof RTCRtpSender === 'undefined' || !RTCRtpSender.getCapabilities) return;
      const caps = RTCRtpSender.getCapabilities('video');
      if (!caps?.codecs?.length) return;
      const vp8 = caps.codecs.filter((c) => c.mimeType.toLowerCase() === 'video/vp8');
      const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== 'video/vp8');
      if (vp8.length === 0) return;
      const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
      if (transceiver && typeof transceiver.setCodecPreferences === 'function') {
        transceiver.setCodecPreferences([...vp8, ...rest]);
      }
    } catch {
      // Codec preference unsupported on older browsers — ignore gracefully
    }
  }

  async _applyVideoSenderQuality(sender, { isScreen = false } = {}) {
    if (!sender || typeof sender.getParameters !== 'function') return;
    const preset = QUALITY_PRESETS[this.callQuality] || QUALITY_PRESETS.hd1080;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = isScreen
        ? Math.max(4_500_000, preset.maxBitrate)
        : preset.maxBitrate;
      params.encodings[0].maxFramerate = isScreen ? Math.max(30, preset.fps) : preset.fps;
      params.degradationPreference = isScreen ? 'maintain-resolution' : preset.deg;
      await sender.setParameters(params);
    } catch {
      // Some browsers restrict setParameters before negotiation finishes
    }
  }

  async setCallQuality(qualityId) {
    if (!QUALITY_PRESETS[qualityId]) return;
    this.callQuality = qualityId;
    const call = this.activeCall;
    if (!call) return;
    const preset = QUALITY_PRESETS[qualityId];
    if (call.videoSender) {
      await this._applyVideoSenderQuality(call.videoSender, { isScreen: call.screenSharing });
    }
    const camTrack = call.localStream?.getVideoTracks()[0];
    if (camTrack && !call.screenSharing && typeof camTrack.applyConstraints === 'function') {
      const isPortrait = typeof window !== 'undefined' && window.innerHeight > window.innerWidth;
      camTrack
        .applyConstraints({
          width: { ideal: isPortrait ? preset.height : preset.width },
          height: { ideal: isPortrait ? preset.width : preset.height },
          frameRate: { ideal: preset.fps, max: preset.fps }
        })
        .catch(() => {});
    }
    this.emitCallUpdate();
  }

  emitCallUpdate() {
    if (!this.activeCall) {
      this.onEvent({ type: 'call-updated', call: null });
      return;
    }
    this.onEvent({
      type: 'call-updated',
      call: {
        callId: this.activeCall.callId,
        peerId: this.activeCall.peerId,
        peerName: this.activeCall.peerName,
        mode: this.activeCall.mode,
        direction: this.activeCall.direction,
        state: this.activeCall.state, // 'calling' | 'remote-ringing' | 'ringing' | 'connecting' | 'active'
        micMuted: this.activeCall.micMuted,
        camOff: this.activeCall.camOff,
        screenSharing: this.activeCall.screenSharing,
        remoteScreenSharing: Boolean(this.activeCall.remoteScreenSharing),
        remoteCamOff: Boolean(this.activeCall.remoteCamOff),
        facingMode: this.activeCall.facingMode,
        quality: this.callQuality,
        startedAt: this.activeCall.startedAt,
        e2eLabel: this.activeCall.useFrameTransform
          ? 'DTLS-SRTP + AES-256 Frame E2E'
          : 'DTLS-SRTP P2P E2E',
        useFrameTransform: this.activeCall.useFrameTransform,
        localStream: this.activeCall.localStream,
        screenStream: this.activeCall.screenStream,
        remoteStream: this.activeCall.remoteStream,
        remoteStreamVersion: this.activeCall.remoteStreamVersion || 0
      }
    });
  }

  _sendCallMeta(call) {
    if (!call) return;
    this.sendAppControl(call.peerId, {
      kind: 'call-meta',
      callId: call.callId,
      screenSharing: Boolean(call.screenSharing),
      camOff: Boolean(call.camOff)
    });
  }

  async _acquireUserMedia({ wantAudio = true, wantVideo = false, facingMode = 'user' }) {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera/microphone access requires HTTPS and a supported browser.');
    }
    const preset = QUALITY_PRESETS[this.callQuality] || QUALITY_PRESETS.hd1080;
    const isPortrait = typeof window !== 'undefined' && window.innerHeight > window.innerWidth;
    const idealW = isPortrait ? preset.height : preset.width;
    const idealH = isPortrait ? preset.width : preset.height;

    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: wantAudio
          ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
          : false,
        video: wantVideo
          ? {
              facingMode,
              width: { ideal: idealW },
              height: { ideal: idealH },
              frameRate: { ideal: preset.fps, max: preset.fps }
            }
          : false
      });
    } catch (err) {
      // Retry looser video constraints if ideal resolution rejected
      if (wantVideo) {
        try {
          return await navigator.mediaDevices.getUserMedia({
            audio: wantAudio
              ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
              : false,
            video: { facingMode }
          });
        } catch {
          // fall through to audio-only
        }
      }
      if (wantVideo && wantAudio) {
        return await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false
        });
      }
      throw err;
    }
  }

  async _acquireDisplayMedia() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('Screen sharing is only supported on desktop browsers (Chrome, Edge, Safari, Firefox).');
    }
    const preset = QUALITY_PRESETS[this.callQuality] || QUALITY_PRESETS.hd1080;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: Math.max(30, preset.fps), max: 60 },
          width: { max: 1920 },
          height: { max: 1080 }
        },
        audio: { echoCancellation: false, noiseSuppression: false }
      });
      const vTrack = stream.getVideoTracks()[0];
      if (vTrack && 'contentHint' in vTrack) {
        vTrack.contentHint = 'detail';
      }
      return stream;
    } catch (err) {
      if (err?.name === 'NotAllowedError' || err?.name === 'AbortError') {
        throw err;
      }
      // Fallback without system audio / strict dimensions
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const vTrack = stream.getVideoTracks()[0];
      if (vTrack && 'contentHint' in vTrack) {
        vTrack.contentHint = 'detail';
      }
      return stream;
    }
  }

  async _attachCallTracks(s, call) {
    const pc = s.pc;
    if (!pc) return;
    if (call.localStream) {
      for (const track of call.localStream.getTracks()) {
        if (track.kind === 'audio') {
          if (call.audioSender) {
            await call.audioSender.replaceTrack(track);
          } else {
            call.audioSender = pc.addTrack(track, call.localStream);
            this._attachSenderTransform(s, call.audioSender);
          }
        } else if (track.kind === 'video' && !call.screenSharing) {
          if (call.videoSender) {
            await call.videoSender.replaceTrack(track);
          } else {
            call.videoSender = pc.addTrack(track, call.localStream);
            if (call.useFrameTransform) this._preferVp8OnSender(pc, call.videoSender);
            this._attachSenderTransform(s, call.videoSender);
          }
          await this._applyVideoSenderQuality(call.videoSender, { isScreen: false });
        }
      }
    }
    if (call.screenStream) {
      const sTrack = call.screenStream.getVideoTracks()[0];
      if (sTrack) {
        if (call.videoSender) {
          await call.videoSender.replaceTrack(sTrack);
        } else {
          call.videoSender = pc.addTrack(sTrack, call.screenStream);
          if (call.useFrameTransform) this._preferVp8OnSender(pc, call.videoSender);
          this._attachSenderTransform(s, call.videoSender);
        }
        await this._applyVideoSenderQuality(call.videoSender, { isScreen: true });
      }
    }
    await this._negotiate(s);
    this._sendCallMeta(call);
  }

  async startCall(peerId, peerName, mode = 'video') {
    if (this.activeCall) {
      throw new Error('Another call is already active.');
    }
    const s = await this.ensureSession(peerId);
    await this.waitForAesKey(s, 6000);

    const callId = safeRandomId();
    const canFrameE2E = hasRtpScriptTransform() && s.peerHasFrameTransform;
    let localStream = null;
    let screenStream = null;

    try {
      if (mode === 'screen') {
        screenStream = await this._acquireDisplayMedia();
        try {
          localStream = await this._acquireUserMedia({ wantAudio: true, wantVideo: false });
        } catch {
          localStream = null;
        }
      } else {
        localStream = await this._acquireUserMedia({
          wantAudio: true,
          wantVideo: mode === 'video',
          facingMode: 'user'
        });
      }
    } catch (err) {
      throw new Error(err?.message || 'Permission denied for microphone/camera/screen.');
    }

    const hasVideoTrack = Boolean(localStream?.getVideoTracks().length);
    this.activeCall = {
      callId,
      peerId,
      peerName,
      mode,
      direction: 'outgoing',
      state: 'calling',
      micMuted: !localStream?.getAudioTracks().length,
      camOff: mode === 'audio' || (mode === 'video' && !hasVideoTrack),
      screenSharing: mode === 'screen',
      remoteScreenSharing: false,
      remoteCamOff: false,
      facingMode: 'user',
      startedAt: Date.now(),
      useFrameTransform: canFrameE2E,
      localStream,
      screenStream,
      remoteStream: new MediaStream(),
      remoteStreamVersion: 0,
      audioSender: null,
      videoSender: null
    };

    if (screenStream) {
      const vt = screenStream.getVideoTracks()[0];
      if (vt) vt.onended = () => this.toggleScreenShare(false);
    }

    this.emitCallUpdate();

    this.sendAppControl(peerId, {
      kind: 'call-offer',
      callId,
      mode,
      useFrameTransform: canFrameE2E,
      hasFrameTransform: hasRtpScriptTransform()
    });
  }

  async answerCall(callId, { acceptVideo = false } = {}) {
    const call = this.activeCall;
    if (!call || call.callId !== callId) return;

    const s = await this.ensureSession(call.peerId);
    await this.waitForAesKey(s, 6000);

    let localStream = null;
    try {
      localStream = await this._acquireUserMedia({
        wantAudio: true,
        wantVideo: acceptVideo,
        facingMode: 'user'
      });
    } catch (err) {
      this.onEvent({
        type: 'engine-error',
        peerId: call.peerId,
        message: err?.message || 'Could not access microphone/camera.'
      });
      this.declineCall(callId);
      return;
    }

    call.localStream = localStream;
    call.micMuted = !localStream.getAudioTracks().length;
    call.camOff = !acceptVideo || !localStream.getVideoTracks().length;
    call.state = 'connecting';
    call.startedAt = Date.now();
    this.emitCallUpdate();

    await this._attachCallTracks(s, call);
    this.sendAppControl(call.peerId, {
      kind: 'call-accept',
      callId,
      useFrameTransform: call.useFrameTransform
    });
  }

  declineCall(callId) {
    const call = this.activeCall;
    if (!call || call.callId !== callId) return;
    this.sendAppControl(call.peerId, { kind: 'call-decline', callId });
    this._cleanupActiveCall('declined');
  }

  endCall(reason = 'ended') {
    const call = this.activeCall;
    if (!call) return;
    this.sendAppControl(call.peerId, { kind: 'call-end', callId: call.callId, reason });
    this._cleanupActiveCall(reason);
  }

  _cleanupActiveCall(reason = 'ended') {
    const call = this.activeCall;
    if (!call) return;

    const durationSec = call.state === 'active' || call.state === 'connecting'
      ? Math.max(0, Math.round((Date.now() - call.startedAt) / 1000))
      : 0;

    const s = this.sessions.get(call.peerId);
    if (s?.pc) {
      try { if (call.audioSender) s.pc.removeTrack(call.audioSender); } catch {}
      try { if (call.videoSender) s.pc.removeTrack(call.videoSender); } catch {}
    }

    if (call.localStream) {
      for (const t of call.localStream.getTracks()) {
        try { t.stop(); } catch {}
      }
    }
    if (call.screenStream) {
      for (const t of call.screenStream.getTracks()) {
        try { t.stop(); } catch {}
      }
    }

    const summary = {
      id: call.callId,
      peerId: call.peerId,
      peerName: call.peerName,
      direction: call.direction === 'outgoing' ? 'sent' : 'received',
      kind: 'call',
      callMode: call.mode,
      fileName: `${call.mode === 'screen' ? 'Screen Share' : call.mode === 'video' ? 'Video Call' : 'Audio Call'}`,
      fileCount: 1,
      totalBytes: 0,
      durationSec,
      transport: s?.transport || 'WAN_P2P',
      e2eLabel: call.useFrameTransform ? 'DTLS-SRTP + AES-256 Frame E2E' : 'DTLS-SRTP P2P E2E',
      avgSpeedMbps: 0,
      status: reason === 'declined' ? 'cancelled' : 'completed',
      createdAt: Date.now()
    };

    this.activeCall = null;
    this.lastStatsBytes = null;
    this.lastStatsTs = 0;
    this.emitCallUpdate();
    this.onEvent({ type: 'call-ended', summary });
  }

  toggleMic() {
    const call = this.activeCall;
    if (!call?.localStream) return false;
    call.micMuted = !call.micMuted;
    for (const t of call.localStream.getAudioTracks()) {
      t.enabled = !call.micMuted;
    }
    this.emitCallUpdate();
    return !call.micMuted;
  }

  async toggleCamera() {
    const call = this.activeCall;
    if (!call) return false;
    const s = this.sessions.get(call.peerId);
    if (!s?.pc) return false;

    const existingVideoTrack = call.localStream?.getVideoTracks()[0];
    if (existingVideoTrack && !call.screenSharing) {
      call.camOff = !call.camOff;
      existingVideoTrack.enabled = !call.camOff;
      this.emitCallUpdate();
      this._sendCallMeta(call);
      return !call.camOff;
    }

    try {
      const camStream = await this._acquireUserMedia({
        wantAudio: false,
        wantVideo: true,
        facingMode: call.facingMode || 'user'
      });
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) return false;
      if (!call.localStream) call.localStream = new MediaStream();
      const oldCam = call.localStream.getVideoTracks()[0];
      if (oldCam) {
        oldCam.stop();
        call.localStream.removeTrack(oldCam);
      }
      call.localStream.addTrack(newTrack);
      call.camOff = false;
      call.screenSharing = false;
      if (call.screenStream) {
        for (const t of call.screenStream.getTracks()) t.stop();
        call.screenStream = null;
      }
      if (call.videoSender) {
        await call.videoSender.replaceTrack(newTrack);
      } else {
        call.videoSender = s.pc.addTrack(newTrack, call.localStream);
        if (call.useFrameTransform) this._preferVp8OnSender(s.pc, call.videoSender);
        this._attachSenderTransform(s, call.videoSender);
        await this._negotiate(s);
      }
      await this._applyVideoSenderQuality(call.videoSender, { isScreen: false });
      this.emitCallUpdate();
      this._sendCallMeta(call);
      return true;
    } catch (err) {
      this.onEvent({ type: 'engine-error', peerId: call.peerId, message: err?.message || 'Camera unavailable.' });
      return false;
    }
  }

  async switchCamera() {
    const call = this.activeCall;
    if (!call || call.screenSharing) return;
    const nextFacing = call.facingMode === 'user' ? 'environment' : 'user';
    const preset = QUALITY_PRESETS[this.callQuality] || QUALITY_PRESETS.hd1080;
    const isPortrait = typeof window !== 'undefined' && window.innerHeight > window.innerWidth;
    try {
      const camStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: nextFacing,
          width: { ideal: isPortrait ? preset.height : preset.width },
          height: { ideal: isPortrait ? preset.width : preset.height }
        }
      });
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) return;
      const oldTrack = call.localStream?.getVideoTracks()[0];
      if (oldTrack) {
        oldTrack.stop();
        call.localStream.removeTrack(oldTrack);
      }
      if (!call.localStream) call.localStream = new MediaStream();
      call.localStream.addTrack(newTrack);
      call.facingMode = nextFacing;
      call.camOff = false;
      if (call.videoSender) {
        await call.videoSender.replaceTrack(newTrack);
      }
      this.emitCallUpdate();
    } catch (err) {
      this.onEvent({ type: 'engine-error', peerId: call.peerId, message: err?.message || 'Could not switch camera.' });
    }
  }

  async toggleScreenShare(forceState = null) {
    const call = this.activeCall;
    if (!call) return false;
    const s = this.sessions.get(call.peerId);
    if (!s?.pc) return false;

    const wantShare = forceState === null ? !call.screenSharing : forceState;

    if (!wantShare) {
      if (call.screenStream) {
        for (const t of call.screenStream.getTracks()) t.stop();
        call.screenStream = null;
      }
      call.screenSharing = false;
      const camTrack = call.localStream?.getVideoTracks()[0] || null;
      if (call.videoSender) {
        await call.videoSender.replaceTrack(camTrack && !call.camOff ? camTrack : null);
        await this._applyVideoSenderQuality(call.videoSender, { isScreen: false });
      }
      this.emitCallUpdate();
      this._sendCallMeta(call);
      return false;
    }

    try {
      const displayStream = await this._acquireDisplayMedia();
      const screenTrack = displayStream.getVideoTracks()[0];
      if (!screenTrack) return false;
      call.screenStream = displayStream;
      call.screenSharing = true;
      screenTrack.onended = () => this.toggleScreenShare(false);

      if (call.videoSender) {
        await call.videoSender.replaceTrack(screenTrack);
      } else {
        call.videoSender = s.pc.addTrack(screenTrack, displayStream);
        if (call.useFrameTransform) this._preferVp8OnSender(s.pc, call.videoSender);
        this._attachSenderTransform(s, call.videoSender);
        await this._negotiate(s);
      }
      await this._applyVideoSenderQuality(call.videoSender, { isScreen: true });
      this.emitCallUpdate();
      this._sendCallMeta(call);
      return true;
    } catch (err) {
      if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
        this.onEvent({
          type: 'engine-error',
          peerId: call.peerId,
          message: err?.message || 'Screen sharing is not supported on this device/browser.'
        });
      }
      return false;
    }
  }

  async getCallStats() {
    const call = this.activeCall;
    if (!call) return null;
    const s = this.sessions.get(call.peerId);
    if (!s?.pc) return null;
    try {
      const stats = await s.pc.getStats();
      let rttMs = null;
      let width = 0;
      let height = 0;
      let fps = 0;
      let bytesRx = 0;
      stats.forEach((report) => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.currentRoundTripTime !== undefined) {
          rttMs = Math.round(report.currentRoundTripTime * 1000);
        }
        if (report.type === 'inbound-rtp' && report.kind === 'video') {
          width = report.frameWidth || width;
          height = report.frameHeight || height;
          fps = Math.round(report.framesPerSecond || fps);
          bytesRx += report.bytesReceived || 0;
        } else if (report.type === 'inbound-rtp' && report.kind === 'audio') {
          bytesRx += report.bytesReceived || 0;
        }
      });
      const now = performance.now();
      let kbps = 0;
      if (this.lastStatsBytes !== null && this.lastStatsTs > 0 && now > this.lastStatsTs) {
        kbps = Math.max(0, Math.round(((bytesRx - this.lastStatsBytes) * 8) / (now - this.lastStatsTs)));
      }
      this.lastStatsBytes = bytesRx;
      this.lastStatsTs = now;
      return { rttMs, width, height, fps, kbps, transport: s.transport };
    } catch {
      return null;
    }
  }

  // ==================== FILE & FOLDER TRANSFERS ====================

  async resolveTransportForSend(peerId, timeoutMs = 3800) {
    const s = await this.ensureSession(peerId);
    if (s.preferredRoute === 'relay') {
      await this.waitForAesKey(s);
      s.transport = s.transport === 'CONNECTING' ? 'CLOUD_RELAY' : s.transport;
      this.emitTransportState(peerId);
      return { mode: 'CLOUD_RELAY', session: s };
    }

    if (s.dataChannel?.readyState === 'open') {
      await this.inspectIceRoute(s);
      return {
        mode: s.transport === 'LAN_P2P' ? 'LAN_P2P' : 'WAN_P2P',
        session: s
      };
    }

    const rtcConnected = await new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        const idx = s.rtcWaiters.indexOf(onOpen);
        if (idx >= 0) s.rtcWaiters.splice(idx, 1);
        resolve(false);
      }, timeoutMs);

      const onOpen = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(true);
      };
      s.rtcWaiters.push(onOpen);
    });

    if (rtcConnected && s.dataChannel?.readyState === 'open') {
      await this.inspectIceRoute(s);
      return {
        mode: s.transport === 'LAN_P2P' ? 'LAN_P2P' : 'WAN_P2P',
        session: s
      };
    }

    await this.waitForAesKey(s);
    s.transport = 'CLOUD_RELAY';
    this.emitTransportState(peerId);
    return { mode: 'CLOUD_RELAY', session: s };
  }

  async sendFiles(peerId, peerName, fileEntries) {
    if (!fileEntries || fileEntries.length === 0) return;
    const tId = safeRandomId();
    const filesMeta = fileEntries.map((entry, idx) => ({
      idx,
      name: entry.file.name,
      relativePath: entry.relativePath || entry.file.name,
      size: entry.file.size,
      mime: entry.file.type || 'application/octet-stream'
    }));
    const totalBytes = filesMeta.reduce((sum, f) => sum + f.size, 0);
    const displayName =
      filesMeta.length === 1 ? filesMeta[0].name : `${filesMeta[0].name} (+${filesMeta.length - 1})`;

    this.onEvent({
      type: 'transfer-progress',
      transfer: {
        id: tId,
        peerId,
        peerName,
        direction: 'sent',
        kind: 'file',
        fileName: displayName,
        files: filesMeta,
        fileCount: filesMeta.length,
        totalBytes,
        transferredBytes: 0,
        speedBytesPerSec: 0,
        etaSeconds: 0,
        transport: 'CONNECTING',
        status: 'negotiating',
        createdAt: Date.now()
      }
    });

    let mode;
    let session;
    try {
      const resolved = await this.resolveTransportForSend(peerId);
      mode = resolved.mode;
      session = resolved.session;
    } catch (err) {
      this.onEvent({
        type: 'transfer-finished',
        transfer: {
          id: tId,
          peerId,
          peerName,
          direction: 'sent',
          kind: 'file',
          fileName: displayName,
          fileCount: filesMeta.length,
          totalBytes,
          transferredBytes: 0,
          transport: 'CONNECTING',
          avgSpeedMbps: 0,
          status: 'failed',
          reason: err?.message || 'Could not establish connection with peer.',
          createdAt: Date.now()
        }
      });
      return;
    }

    const sendState = {
      tId,
      peerId,
      cancelled: false,
      accepted: false,
      resolveAccept: null,
      rejectAccept: null,
      ackedSeq: -1,
      lastAckTime: Date.now(),
      ackWaiters: []
    };
    this.activeSends.set(tId, sendState);

    this.onEvent({
      type: 'transfer-progress',
      transfer: {
        id: tId,
        peerId,
        peerName,
        direction: 'sent',
        kind: 'file',
        fileName: displayName,
        files: filesMeta,
        fileCount: filesMeta.length,
        totalBytes,
        transferredBytes: 0,
        speedBytesPerSec: 0,
        etaSeconds: 0,
        transport: mode,
        status: 'waiting-accept',
        createdAt: Date.now()
      }
    });

    this.sendAppControl(peerId, {
      kind: 'transfer-offer',
      tId,
      files: filesMeta,
      totalBytes,
      transport: mode
    });

    try {
      await new Promise((resolve, reject) => {
        sendState.resolveAccept = resolve;
        sendState.rejectAccept = reject;
      });
    } catch (err) {
      this.activeSends.delete(tId);
      this.onEvent({
        type: 'transfer-finished',
        transfer: {
          id: tId,
          peerId,
          peerName,
          direction: 'sent',
          kind: 'file',
          fileName: displayName,
          fileCount: filesMeta.length,
          totalBytes,
          transferredBytes: 0,
          transport: mode,
          avgSpeedMbps: 0,
          status: 'cancelled',
          reason: err?.message || 'Declined',
          createdAt: Date.now()
        }
      });
      return;
    }

    const startTime = performance.now();
    sendState.lastAckTime = Date.now();
    let sentBytes = 0;
    let lastEmit = startTime;
    let globalSeq = 0;

    let activeChunkSize = mode === 'CLOUD_RELAY' ? RELAY_CHUNK_SIZE : RTC_CHUNK_SIZE;
    if (mode !== 'CLOUD_RELAY' && session.pc?.sctp?.maxMessageSize) {
      const safeMax = Math.floor(session.pc.sctp.maxMessageSize - 1024);
      if (safeMax >= 8192) {
        activeChunkSize = Math.min(activeChunkSize, safeMax);
      }
    }

    try {
      for (let fIdx = 0; fIdx < fileEntries.length; fIdx++) {
        if (sendState.cancelled) throw new Error('Cancelled');
        const file = fileEntries[fIdx].file;
        const size = file.size;

        if (size === 0) {
          await this.dispatchChunk(
            session,
            mode,
            sendState,
            { tId, fIdx, seq: globalSeq++, last: true },
            new ArrayBuffer(0)
          );
          continue;
        }

        let offset = 0;
        while (offset < size) {
          if (sendState.cancelled) throw new Error('Cancelled');
          const end = Math.min(offset + activeChunkSize, size);
          const sliceBuf = await file.slice(offset, end).arrayBuffer();
          const isLast = end >= size;

          await this.dispatchChunk(
            session,
            mode,
            sendState,
            { tId, fIdx, seq: globalSeq++, last: isLast },
            sliceBuf
          );

          offset = end;
          sentBytes += sliceBuf.byteLength;

          const now = performance.now();
          if (now - lastEmit >= 90 || sentBytes === totalBytes) {
            lastEmit = now;
            const elapsedSec = Math.max(0.04, (now - startTime) / 1000);
            const bps = sentBytes / elapsedSec;
            const remaining = Math.max(0, totalBytes - sentBytes);
            this.onEvent({
              type: 'transfer-progress',
              transfer: {
                id: tId,
                peerId,
                peerName,
                direction: 'sent',
                kind: 'file',
                fileName: displayName,
                files: filesMeta,
                fileCount: filesMeta.length,
                totalBytes,
                transferredBytes: sentBytes,
                speedBytesPerSec: bps,
                etaSeconds: bps > 0 ? remaining / bps : 0,
                transport: mode,
                status: 'sending',
                createdAt: Date.now()
              }
            });
          }
        }
      }

      let sha256 = null;
      if (fileEntries.length === 1 && fileEntries[0].file.size <= 250 * 1024 * 1024) {
        sha256 = await computeSha256Hex(fileEntries[0].file);
      }

      this.sendAppControl(peerId, {
        kind: 'transfer-complete',
        tId,
        expectedChunks: globalSeq,
        sha256
      });

      const totalSec = Math.max(0.04, (performance.now() - startTime) / 1000);
      const avgSpeedMbps = Number((((totalBytes * 8) / 1_000_000) / totalSec).toFixed(2));

      this.onEvent({
        type: 'transfer-finished',
        transfer: {
          id: tId,
          peerId,
          peerName,
          direction: 'sent',
          kind: 'file',
          fileName: displayName,
          fileCount: filesMeta.length,
          totalBytes,
          transferredBytes: totalBytes,
          transport: mode,
          avgSpeedMbps,
          sha256,
          status: 'completed',
          createdAt: Date.now()
        }
      });
    } catch (err) {
      this.sendAppControl(peerId, { kind: 'transfer-cancel', tId, reason: err?.message });
      this.onEvent({
        type: 'transfer-finished',
        transfer: {
          id: tId,
          peerId,
          peerName,
          direction: 'sent',
          kind: 'file',
          fileName: displayName,
          fileCount: filesMeta.length,
          totalBytes,
          transferredBytes: sentBytes,
          transport: mode,
          avgSpeedMbps: 0,
          status: sendState.cancelled ? 'cancelled' : 'failed',
          reason: err?.message || 'Transfer interrupted',
          createdAt: Date.now()
        }
      });
    } finally {
      this.activeSends.delete(tId);
    }
  }

  async dispatchChunk(session, mode, sendState, meta, plainBuffer) {
    if (mode !== 'CLOUD_RELAY' && session.dataChannel?.readyState === 'open') {
      const dc = session.dataChannel;
      if (dc.bufferedAmount > MAX_RTC_BUFFERED) {
        await new Promise((resolve) => {
          let resolved = false;
          const finish = () => {
            if (resolved) return;
            resolved = true;
            dc.removeEventListener('bufferedamountlow', finish);
            clearTimeout(timer);
            resolve();
          };
          dc.addEventListener('bufferedamountlow', finish);
          const timer = setTimeout(finish, 300);
        });
      }
      const frame = encodeFrame(
        { tId: meta.tId, fIdx: meta.fIdx, seq: meta.seq, last: meta.last },
        plainBuffer
      );
      dc.send(frame);
      return;
    }

    const aesKey = await this.waitForAesKey(session);
    while (meta.seq - sendState.ackedSeq > RELAY_WINDOW_CHUNKS) {
      if (sendState.cancelled) throw new Error('Cancelled');
      if (Date.now() - sendState.lastAckTime > RELAY_ACK_TIMEOUT_MS) {
        throw new Error('Receiver stopped responding (relay timeout).');
      }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 250);
        sendState.ackWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    const { iv, cipherBuffer } = await encryptChunkAesGcm(aesKey, plainBuffer);
    const frame = encodeFrame(
      {
        to: session.peerId,
        tId: meta.tId,
        fIdx: meta.fIdx,
        seq: meta.seq,
        iv,
        keyId: session.keyId || '',
        last: meta.last
      },
      cipherBuffer
    );
    this.sendBinary(frame);
  }

  cancelTransfer(tId) {
    const sendState = this.activeSends.get(tId);
    if (sendState) {
      sendState.cancelled = true;
      sendState.rejectAccept?.(new Error('Cancelled by sender'));
      while (sendState.ackWaiters.length) {
        sendState.ackWaiters.shift()();
      }
      this.sendAppControl(sendState.peerId, { kind: 'transfer-cancel', tId });
    }
    const recvState = this.incomingTransfers.get(tId);
    if (recvState) {
      recvState.cancelled = true;
      this.sendAppControl(recvState.peerId, { kind: 'transfer-cancel', tId });
      if (recvState.writable) {
        recvState.writable.abort().catch(() => {});
      }
      this.incomingTransfers.delete(tId);
    }
  }

  async acceptIncoming(tId, { writable = null } = {}) {
    const recv = this.incomingTransfers.get(tId);
    if (!recv) return;
    recv.accepted = true;
    recv.writable = writable;
    recv.startTime = performance.now();
    this.sendAppControl(recv.peerId, { kind: 'transfer-accept', tId });

    this.onEvent({
      type: 'transfer-progress',
      transfer: {
        id: tId,
        peerId: recv.peerId,
        peerName: recv.peerName,
        direction: 'received',
        kind: 'file',
        fileName:
          recv.files.length === 1
            ? recv.files[0].name
            : `${recv.files[0]?.name} (+${recv.files.length - 1})`,
        files: recv.files,
        fileCount: recv.files.length,
        totalBytes: recv.totalBytes,
        transferredBytes: 0,
        speedBytesPerSec: 0,
        etaSeconds: 0,
        transport: recv.transport,
        status: 'receiving',
        createdAt: Date.now()
      }
    });
  }

  declineIncoming(tId) {
    const recv = this.incomingTransfers.get(tId);
    if (!recv) return;
    this.sendAppControl(recv.peerId, { kind: 'transfer-decline', tId });
    this.incomingTransfers.delete(tId);
    this.onEvent({ type: 'incoming-cleared', tId });
  }

  async handleAppControl(peerId, msg) {
    if (!msg || typeof msg.kind !== 'string') return;

    switch (msg.kind) {
      case 'e2e-chat': {
        const s = await this.ensureSession(peerId);
        try {
          const aesKey = await this.waitForAesKey(s, 4000);
          const decrypted = await decryptJsonPayload(aesKey, msg.envelope);
          if (decrypted.kind === 'chat-msg') {
            const ttlMs = Number(decrypted.ttlMs) || 0;
            this.onEvent({
              type: 'chat-message',
              message: {
                id: decrypted.id || safeRandomId(),
                peerId,
                direction: 'received',
                text: String(decrypted.text || ''),
                sentAt: decrypted.sentAt || Date.now(),
                expiresAt: ttlMs > 0 ? Date.now() + ttlMs : 0,
                ttlMs,
                status: 'received',
                encrypted: true,
                keyId: s.keyId
              }
            });
          } else if (decrypted.kind === 'typing') {
            this.onEvent({ type: 'chat-typing', peerId, active: Boolean(decrypted.active) });
          } else if (decrypted.kind === 'read') {
            this.onEvent({ type: 'chat-read', peerId, upToTs: decrypted.ts || Date.now() });
          } else if (decrypted.kind === 'burn') {
            this.onEvent({ type: 'chat-burn', peerId });
          }
        } catch (err) {
          console.warn('Encrypted chat decrypt failed:', err?.message);
        }
        break;
      }

      case 'call-offer': {
        if (this.activeCall) {
          this.sendAppControl(peerId, { kind: 'call-busy', callId: msg.callId });
          return;
        }
        await this.ensureSession(peerId);
        const canFrameE2E =
          Boolean(msg.useFrameTransform) &&
          hasRtpScriptTransform() &&
          Boolean(msg.hasFrameTransform);

        this.activeCall = {
          callId: msg.callId,
          peerId,
          peerName: '',
          mode: msg.mode || 'video',
          direction: 'incoming',
          state: 'ringing',
          micMuted: false,
          camOff: msg.mode === 'audio',
          screenSharing: false,
          remoteScreenSharing: msg.mode === 'screen',
          remoteCamOff: msg.mode === 'audio',
          facingMode: 'user',
          startedAt: Date.now(),
          useFrameTransform: canFrameE2E,
          localStream: null,
          screenStream: null,
          remoteStream: new MediaStream(),
          remoteStreamVersion: 0,
          audioSender: null,
          videoSender: null
        };
        // Send instant ringing acknowledgment so caller sees "Ringing..." and hears ringback
        this.sendAppControl(peerId, { kind: 'call-ringing', callId: msg.callId });
        this.emitCallUpdate();
        break;
      }

      case 'call-ringing': {
        if (!this.activeCall || this.activeCall.callId !== msg.callId) return;
        if (this.activeCall.state === 'calling') {
          this.activeCall.state = 'remote-ringing';
          this.emitCallUpdate();
        }
        break;
      }

      case 'call-meta': {
        if (!this.activeCall || this.activeCall.callId !== msg.callId) return;
        this.activeCall.remoteScreenSharing = Boolean(msg.screenSharing);
        this.activeCall.remoteCamOff = Boolean(msg.camOff);
        this.emitCallUpdate();
        break;
      }

      case 'call-accept': {
        if (!this.activeCall || this.activeCall.callId !== msg.callId) return;
        const s = await this.ensureSession(peerId);
        this.activeCall.useFrameTransform = Boolean(msg.useFrameTransform && this.activeCall.useFrameTransform);
        this.activeCall.state = 'connecting';
        this.activeCall.startedAt = Date.now();
        this.emitCallUpdate();
        await this._attachCallTracks(s, this.activeCall);
        break;
      }

      case 'call-decline':
      case 'call-busy': {
        if (!this.activeCall || this.activeCall.callId !== msg.callId) return;
        this.onEvent({
          type: 'engine-error',
          peerId,
          message: msg.kind === 'call-busy' ? 'Peer is busy on another call.' : 'Call declined.'
        });
        this._cleanupActiveCall('declined');
        break;
      }

      case 'call-end': {
        if (!this.activeCall || this.activeCall.callId !== msg.callId) return;
        this._cleanupActiveCall(msg.reason || 'ended');
        break;
      }

      case 'transfer-offer': {
        const files = Array.isArray(msg.files) ? msg.files : [];
        const recvState = {
          tId: msg.tId,
          peerId,
          peerName: '',
          files,
          totalBytes: Number(msg.totalBytes) || 0,
          transport: msg.transport || 'CLOUD_RELAY',
          accepted: false,
          cancelled: false,
          failed: false,
          writable: null,
          fileBuffers: files.map(() => []),
          completedFiles: [],
          receivedBytes: 0,
          receivedChunks: 0,
          expectedChunks: null,
          finalizeRequested: false,
          finalizeSha256: null,
          lastEmit: 0,
          startTime: performance.now(),
          chunksSinceAck: 0
        };
        this.incomingTransfers.set(msg.tId, recvState);
        this.onEvent({
          type: 'incoming-offer',
          offer: {
            id: msg.tId,
            peerId,
            files,
            totalBytes: recvState.totalBytes,
            transport: recvState.transport
          }
        });
        break;
      }

      case 'transfer-accept': {
        const sendState = this.activeSends.get(msg.tId);
        if (sendState && !sendState.accepted) {
          sendState.accepted = true;
          sendState.lastAckTime = Date.now();
          sendState.resolveAccept?.();
        }
        break;
      }

      case 'transfer-decline': {
        const sendState = this.activeSends.get(msg.tId);
        if (sendState) {
          sendState.cancelled = true;
          sendState.rejectAccept?.(new Error('Declined by receiver'));
        }
        break;
      }

      case 'transfer-cancel': {
        const sendState = this.activeSends.get(msg.tId);
        if (sendState) {
          sendState.cancelled = true;
          sendState.rejectAccept?.(new Error(msg.reason || 'Cancelled'));
        }
        const recv = this.incomingTransfers.get(msg.tId);
        if (recv) {
          recv.cancelled = true;
          if (recv.writable) recv.writable.abort().catch(() => {});
          this.incomingTransfers.delete(msg.tId);
          this.onEvent({ type: 'incoming-cleared', tId: msg.tId });
        }
        break;
      }

      case 'relay-ack': {
        const sendState = this.activeSends.get(msg.tId);
        if (sendState) {
          sendState.ackedSeq = Math.max(sendState.ackedSeq, Number(msg.ackSeq) || 0);
          sendState.lastAckTime = Date.now();
          while (sendState.ackWaiters.length) {
            sendState.ackWaiters.shift()();
          }
        }
        break;
      }

      case 'transfer-complete': {
        const recv = this.incomingTransfers.get(msg.tId);
        if (!recv) break;
        recv.finalizeRequested = true;
        recv.expectedChunks = Number.isFinite(msg.expectedChunks) ? msg.expectedChunks : null;
        recv.finalizeSha256 = msg.sha256 || null;
        this._tryFinalizeIncoming(peerId, recv);
        break;
      }
    }
  }

  _tryFinalizeIncoming(peerId, recv) {
    if (!recv || recv.cancelled || recv.finalizing || !recv.finalizeRequested) return;
    const chunksReady =
      recv.expectedChunks === null || recv.receivedChunks >= recv.expectedChunks;
    if (!chunksReady) return;

    recv.finalizing = true;
    const s = this.sessions.get(peerId);

    const finalize = async () => {
      if (recv.cancelled) return;
      if (recv.writable) {
        await recv.writable.close();
        recv.completedFiles.push({
          name: recv.files[0]?.name || 'download',
          size: recv.totalBytes,
          streamedToDisk: true,
          url: null
        });
      } else {
        for (let i = 0; i < recv.files.length; i++) {
          const meta = recv.files[i];
          const blob = new Blob(recv.fileBuffers[i] || [], {
            type: meta.mime || 'application/octet-stream'
          });
          const url = URL.createObjectURL(blob);
          let hashMatch = null;
          if (recv.files.length === 1 && recv.finalizeSha256) {
            const actual = await computeSha256Hex(blob);
            hashMatch = actual ? actual === recv.finalizeSha256 : null;
          }
          recv.completedFiles.push({
            name: meta.name,
            relativePath: meta.relativePath,
            size: blob.size,
            mime: meta.mime,
            url,
            hashMatch
          });
        }
      }

      const elapsed = Math.max(0.04, (performance.now() - recv.startTime) / 1000);
      const avgSpeedMbps = Number((((recv.totalBytes * 8) / 1_000_000) / elapsed).toFixed(2));
      this.incomingTransfers.delete(recv.tId);

      this.onEvent({
        type: 'transfer-finished',
        transfer: {
          id: recv.tId,
          peerId,
          direction: 'received',
          kind: 'file',
          fileName:
            recv.files.length === 1
              ? recv.files[0].name
              : `${recv.files[0]?.name} (+${recv.files.length - 1})`,
          fileCount: recv.files.length,
          totalBytes: recv.totalBytes,
          transferredBytes: recv.totalBytes,
          transport: recv.transport,
          avgSpeedMbps,
          completedFiles: recv.completedFiles,
          hashVerified: recv.completedFiles[0]?.hashMatch ?? null,
          status: 'completed',
          createdAt: Date.now()
        }
      });
    };

    if (s) {
      s.recvQueue = s.recvQueue.then(finalize).catch((err) => {
        console.error('Finalize error:', err);
        this.incomingTransfers.delete(recv.tId);
      });
    } else {
      finalize();
    }
  }

  async handleIncomingBinaryFrame(s, rawArrayBuffer, isRelay, preDecoded = null) {
    const decoded = preDecoded || decodeFrame(rawArrayBuffer);
    if (!decoded) return;
    const { header, payloadBuffer } = decoded;
    const recv = this.incomingTransfers.get(header.tId);
    if (!recv || recv.cancelled || !recv.accepted) return;

    let plainBuffer = payloadBuffer;
    if (isRelay && header.iv) {
      const aesKey = await this.waitForAesKey(s);
      plainBuffer = await decryptChunkAesGcm(aesKey, header.iv, payloadBuffer);
      recv.chunksSinceAck += 1;
      if (recv.chunksSinceAck >= RELAY_ACK_EVERY || header.last) {
        recv.chunksSinceAck = 0;
        this.sendAppControl(s.peerId, {
          kind: 'relay-ack',
          tId: header.tId,
          ackSeq: header.seq
        });
      }
    }

    const bytes = new Uint8Array(plainBuffer);
    if (recv.writable) {
      if (bytes.byteLength > 0) {
        await recv.writable.write(bytes);
      }
    } else {
      const fIdx = Number(header.fIdx) || 0;
      if (!recv.fileBuffers[fIdx]) recv.fileBuffers[fIdx] = [];
      recv.fileBuffers[fIdx].push(bytes);
    }

    recv.receivedBytes += bytes.byteLength;
    recv.receivedChunks += 1;
    recv.transport = isRelay ? 'CLOUD_RELAY' : recv.transport;

    const now = performance.now();
    if (now - recv.lastEmit >= 90 || recv.receivedBytes >= recv.totalBytes) {
      recv.lastEmit = now;
      const elapsedSec = Math.max(0.04, (now - recv.startTime) / 1000);
      const bps = recv.receivedBytes / elapsedSec;
      const remaining = Math.max(0, recv.totalBytes - recv.receivedBytes);
      this.onEvent({
        type: 'transfer-progress',
        transfer: {
          id: recv.tId,
          peerId: s.peerId,
          direction: 'received',
          kind: 'file',
          fileName:
            recv.files.length === 1
              ? recv.files[0].name
              : `${recv.files[0]?.name} (+${recv.files.length - 1})`,
          files: recv.files,
          fileCount: recv.files.length,
          totalBytes: recv.totalBytes,
          transferredBytes: recv.receivedBytes,
          speedBytesPerSec: bps,
          etaSeconds: bps > 0 ? remaining / bps : 0,
          transport: isRelay ? 'CLOUD_RELAY' : recv.transport,
          status: 'receiving',
          createdAt: Date.now()
        }
      });
    }

    if (recv.finalizeRequested) {
      this._tryFinalizeIncoming(s.peerId, recv);
    }
  }

  closePeer(peerId) {
    if (this.activeCall?.peerId === peerId) {
      this._cleanupActiveCall('ended');
    }
    this.sessionPromises.delete(peerId);
    const s = this.sessions.get(peerId);
    if (s) {
      try { s.worker?.terminate(); } catch {}
      try {
        s.ctrlChannel?.close();
        s.dataChannel?.close();
        s.pc?.close();
      } catch {}
      this.sessions.delete(peerId);
    }
    for (const [tId, send] of this.activeSends.entries()) {
      if (send.peerId === peerId) {
        send.cancelled = true;
        send.rejectAccept?.(new Error('Device went offline'));
        this.activeSends.delete(tId);
      }
    }
  }

  destroy() {
    if (this.activeCall) {
      this._cleanupActiveCall('ended');
    }
    for (const peerId of Array.from(this.sessions.keys())) {
      this.closePeer(peerId);
    }
    this.sessionPromises.clear();
  }
}
