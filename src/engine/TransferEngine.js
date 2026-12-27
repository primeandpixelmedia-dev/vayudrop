import {
  createEcdhKeyPair,
  exportPublicKeyJwk,
  deriveAesKeyFromPeerJwk,
  encryptChunkAesGcm,
  decryptChunkAesGcm,
  computeSha256Hex,
  fingerprintJwkPair,
  safeRandomId
} from '../utils/crypto.js';

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' }
];

// Safe chunk sizes well below Safari/Firefox/Android SCTP 64KiB maxMessageSize limit
const RTC_CHUNK_SIZE = 32 * 1024; // 32 KB
const RELAY_CHUNK_SIZE = 48 * 1024; // 48 KB
const MAX_RTC_BUFFERED = 3 * 1024 * 1024; // 3 MB sliding window
const RTC_BUFFERED_THRESHOLD = 512 * 1024; // 512 KB low watermark
const RELAY_WINDOW_CHUNKS = 32; // ~1.5 MB max in-flight over E2E Relay
const RELAY_ACK_EVERY = 8;
const RELAY_ACK_TIMEOUT_MS = 18000;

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
  constructor({ sendSignal, sendBinary, onEvent }) {
    this.sendSignal = sendSignal;
    this.sendBinary = sendBinary;
    this.onEvent = onEvent;
    this.selfPeerId = null;
    this.sessions = new Map(); // peerId -> session
    this.sessionPromises = new Map(); // peerId -> Promise<session> (eliminates async re-entrancy race!)
    this.activeSends = new Map(); // transferId -> state
    this.incomingTransfers = new Map(); // transferId -> state
    this.preferredRoutes = new Map(); // peerId -> 'auto' | 'relay'
  }

  setSelfPeerId(peerId) {
    this.selfPeerId = peerId;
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
      keyId: '',
      aesWaiters: [],
      makingOffer: false,
      ignoreOffer: false,
      transport: 'CONNECTING', // 'LAN_P2P' | 'WAN_P2P' | 'CLOUD_RELAY' | 'CONNECTING'
      rtcWaiters: [],
      recvQueue: Promise.resolve(),
      ecdhSent: false
    };

    this.sessions.set(peerId, s);

    // Send ECDH public key immediately for zero-knowledge Cloud Relay readiness
    this.sendSignal(peerId, { kind: 'ecdh-pub', jwk: pubJwk });
    s.ecdhSent = true;

    this.initPeerConnection(s);
    return s;
  }

  initPeerConnection(s) {
    if (s.pc || typeof RTCPeerConnection === 'undefined') return;
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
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
      } else if (state === 'failed' || state === 'disconnected') {
        if (s.transport === 'CONNECTING' || s.dataChannel?.readyState !== 'open') {
          s.transport = 'CLOUD_RELAY';
          this.emitTransportState(s.peerId);
        }
      }
    };

    if (s.isInitiator) {
      const ctrl = pc.createDataChannel('ctrl', { ordered: true });
      const data = pc.createDataChannel('data', { ordered: true });
      this.wireCtrlChannel(s, ctrl);
      this.wireDataChannel(s, data);

      pc.onnegotiationneeded = async () => {
        try {
          s.makingOffer = true;
          await pc.setLocalDescription();
          this.sendSignal(s.peerId, { kind: 'sdp', description: pc.localDescription.toJSON() });
        } catch {
          // ignore transient negotiation errors
        } finally {
          s.makingOffer = false;
        }
      };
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
        // ignore invalid json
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
      keyId: s.keyId || ''
    });
  }

  async handleSignal(fromPeerId, payload) {
    if (!payload || typeof payload !== 'object') return;
    const s = await this.ensureSession(fromPeerId);

    if (payload.kind === 'ecdh-req') {
      this.sendSignal(fromPeerId, { kind: 'ecdh-pub', jwk: s.pubJwk });
      s.ecdhSent = true;
      return;
    }

    if (payload.kind === 'ecdh-pub' && payload.jwk) {
      try {
        const keyId = await fingerprintJwkPair(s.pubJwk, payload.jwk);
        const alreadyDerived = s.aesKey && s.keyId === keyId;
        if (!alreadyDerived) {
          s.peerPubJwk = payload.jwk;
          s.aesKey = await deriveAesKeyFromPeerJwk(s.ecdhPair.privateKey, payload.jwk);
          s.keyId = keyId;
          // Acknowledge back once so both sides always converge on the exact same AES key
          if (!payload.isReply) {
            this.sendSignal(fromPeerId, { kind: 'ecdh-pub', jwk: s.pubJwk, isReply: true });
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
        // ignore stale ICE candidate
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
    // Always send reliable control messages over WebSocket signaling so offer/accept/complete/ack never stall behind saturated RTC buffers!
    this.sendSignal(peerId, { kind: 'app-ctrl', msg });
  }

  async waitForAesKey(s, timeoutMs = 6000) {
    if (s.aesKey) return s.aesKey;
    this.sendSignal(s.peerId, { kind: 'ecdh-req' });
    this.sendSignal(s.peerId, { kind: 'ecdh-pub', jwk: s.pubJwk });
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

  async sendText(peerId, peerName, text) {
    const cleanText = String(text || '');
    if (!cleanText.trim()) return;
    const s = await this.ensureSession(peerId);
    const tId = safeRandomId();
    const transport =
      s.preferredRoute === 'relay'
        ? 'CLOUD_RELAY'
        : s.transport === 'CONNECTING'
          ? 'CLOUD_RELAY'
          : s.transport;

    this.sendAppControl(peerId, {
      kind: 'text-beam',
      tId,
      text: cleanText,
      transport,
      sentAt: Date.now()
    });

    this.onEvent({
      type: 'text-sent',
      transfer: {
        id: tId,
        peerId,
        peerName,
        direction: 'sent',
        kind: 'text',
        text: cleanText,
        fileName: cleanText.slice(0, 80),
        fileCount: 1,
        totalBytes: new TextEncoder().encode(cleanText).length,
        transport,
        avgSpeedMbps: 0,
        status: 'completed',
        createdAt: Date.now()
      }
    });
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

    // Safely clamp RTC chunk size against pc.sctp.maxMessageSize when reported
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
        {
          tId: meta.tId,
          fIdx: meta.fIdx,
          seq: meta.seq,
          last: meta.last
        },
        plainBuffer
      );
      dc.send(frame);
      return;
    }

    // Encrypted WebSocket Binary Cloud Relay with sliding window & stall detection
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

  handleAppControl(peerId, msg) {
    if (!msg || typeof msg.kind !== 'string') return;

    switch (msg.kind) {
      case 'text-beam': {
        this.onEvent({
          type: 'text-received',
          transfer: {
            id: msg.tId || safeRandomId(),
            peerId,
            direction: 'received',
            kind: 'text',
            text: msg.text || '',
            fileName: String(msg.text || '').slice(0, 80),
            fileCount: 1,
            totalBytes: new TextEncoder().encode(msg.text || '').length,
            transport: msg.transport || 'CLOUD_RELAY',
            avgSpeedMbps: 0,
            status: 'completed',
            createdAt: Date.now()
          }
        });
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

    // Trigger finalization if transfer-complete arrived slightly ahead of trailing binary frames
    if (recv.finalizeRequested) {
      this._tryFinalizeIncoming(s.peerId, recv);
    }
  }

  closePeer(peerId) {
    this.sessionPromises.delete(peerId);
    const s = this.sessions.get(peerId);
    if (s) {
      try {
        s.ctrlChannel?.close();
        s.dataChannel?.close();
        s.pc?.close();
      } catch {
        // ignore
      }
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
    for (const peerId of Array.from(this.sessions.keys())) {
      this.closePeer(peerId);
    }
    this.sessionPromises.clear();
  }
}
