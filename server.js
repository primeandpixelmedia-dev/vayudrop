import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'vayudrop',
    version: '3.5.0',
    peersOnline: peersById.size,
    relayedFrames,
    relayedBytes,
    hasServerTurn: Boolean(process.env.TURN_URL),
    timestamp: Date.now()
  });
});

app.get('/api/rtc-config', (_req, res) => {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' }
  ];
  if (process.env.TURN_URL) {
    const urls = process.env.TURN_URL.split(',').map((u) => u.trim()).filter(Boolean);
    if (urls.length > 0) {
      const turnEntry = { urls };
      if (process.env.TURN_USERNAME) turnEntry.username = process.env.TURN_USERNAME;
      if (process.env.TURN_CREDENTIAL) turnEntry.credential = process.env.TURN_CREDENTIAL;
      iceServers.push(turnEntry);
    }
  }
  res.json({ iceServers, hasServerTurn: Boolean(process.env.TURN_URL) });
});

const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir, { maxAge: '1h', index: false }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
      return next();
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.status(200).send('VayuDrop v3.5 backend running. Build frontend with `npm run build`.');
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 12 * 1024 * 1024 });

const peersById = new Map();
const peerByPin = new Map();
let relayedFrames = 0;
let relayedBytes = 0;

function normalizeNetworkSignature(req) {
  const xff = req.headers['x-forwarded-for'];
  let ip = Array.isArray(xff) ? xff[0] : (xff || req.socket.remoteAddress || '127.0.0.1');
  ip = String(ip).split(',')[0].trim();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (
    ip === '::1' ||
    ip === '127.0.0.1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  ) {
    return crypto
      .createHash('sha256')
      .update(`local:${ip === '::1' ? '127.0.0.1' : ip}`)
      .digest('hex')
      .slice(0, 16);
  }
  if (ip.includes(':')) {
    const prefix = ip.split(':').slice(0, 4).join(':');
    return crypto.createHash('sha256').update(`v6:${prefix}`).digest('hex').slice(0, 16);
  }
  return crypto.createHash('sha256').update(`v4:${ip}`).digest('hex').slice(0, 16);
}

function hashMeshKey(rawKey) {
  if (typeof rawKey !== 'string') return null;
  const normalized = rawKey.trim().toLowerCase().slice(0, 64);
  if (normalized.length < 3) return null;
  return crypto.createHash('sha256').update(`mesh:${normalized}`).digest('hex').slice(0, 24);
}

function generateUniquePin() {
  for (let i = 0; i < 40; i++) {
    const num = crypto.randomInt(100000, 999999);
    const pin = String(num);
    if (!peerByPin.has(pin)) return pin;
  }
  return String(crypto.randomInt(1000000, 9999999));
}

function sanitizeText(val, maxLen = 60, fallback = 'Unknown Device') {
  if (typeof val !== 'string') return fallback;
  const cleaned = val.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, maxLen);
  return cleaned || fallback;
}

function sanitizeDeviceInfo(raw = {}) {
  const allowedTypes = new Set(['desktop', 'laptop', 'mobile', 'tablet']);
  const type = allowedTypes.has(raw.deviceType) ? raw.deviceType : 'laptop';
  return {
    name: sanitizeText(raw.name, 60, 'Unnamed Device'),
    deviceType: type,
    os: sanitizeText(raw.os, 40, 'Web'),
    browser: sanitizeText(raw.browser, 40, 'Browser'),
    autoAccept: Boolean(raw.autoAccept),
    deviceId:
      typeof raw.deviceId === 'string'
        ? raw.deviceId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
        : ''
  };
}

function toPublicPeer(peer, relation) {
  return {
    peerId: peer.peerId,
    pin: relation === 'paired' ? peer.pin : undefined,
    name: peer.device.name,
    deviceType: peer.device.deviceType,
    os: peer.device.os,
    browser: peer.device.browser,
    autoAccept: peer.device.autoAccept,
    deviceId: peer.device.deviceId,
    relation
  };
}

function sendJson(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function isAuthorizedPair(source, target) {
  if (!source || !target || source.peerId === target.peerId) return false;
  if (source.netSig === target.netSig) return true;
  if (source.meshHash && target.meshHash && source.meshHash === target.meshHash) return true;
  if (source.pairedPeers.has(target.peerId) && target.pairedPeers.has(source.peerId)) return true;
  return false;
}

function broadcastPresenceFor(peer, extraMeshHash = null) {
  for (const other of peersById.values()) {
    if (
      other.peerId === peer.peerId ||
      other.netSig === peer.netSig ||
      (peer.meshHash && other.meshHash === peer.meshHash) ||
      (extraMeshHash && other.meshHash === extraMeshHash) ||
      other.pairedPeers.has(peer.peerId)
    ) {
      sendRosterTo(other);
    }
  }
}

function sendRosterTo(client) {
  const nearby = [];
  const mesh = [];
  const paired = [];
  const seen = new Set();

  for (const other of peersById.values()) {
    if (other.peerId === client.peerId) continue;

    if (client.meshHash && other.meshHash && other.meshHash === client.meshHash) {
      mesh.push(toPublicPeer(other, 'mesh'));
      seen.add(other.peerId);
    }
    if (other.netSig === client.netSig) {
      nearby.push(toPublicPeer(other, 'nearby'));
      seen.add(other.peerId);
    }
    if (client.pairedPeers.has(other.peerId) && !seen.has(other.peerId)) {
      paired.push(toPublicPeer(other, 'paired'));
      seen.add(other.peerId);
    }
  }

  sendJson(client.ws, {
    type: 'roster',
    nearby,
    mesh,
    paired
  });
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws, req) => {
  const peerId = crypto.randomUUID();
  const pin = generateUniquePin();
  const netSig = normalizeNetworkSignature(req);

  const client = {
    peerId,
    pin,
    netSig,
    ws,
    meshHash: null,
    pairedPeers: new Set(),
    device: sanitizeDeviceInfo({}),
    isAlive: true
  };

  peersById.set(peerId, client);
  peerByPin.set(pin, client);

  sendJson(ws, {
    type: 'welcome',
    peerId,
    pin,
    netSig
  });

  ws.on('pong', () => {
    client.isAlive = true;
  });

  ws.on('error', () => {
    // prevent unhandled ws error from crashing server
  });

  ws.on('message', (rawData, isBinary) => {
    if (isBinary) {
      const buf = Buffer.isBuffer(rawData) ? rawData : Buffer.from(rawData);
      if (buf.length < 8) return;
      const headerLen = buf.readUInt32BE(0);
      if (headerLen <= 0 || headerLen > 4096 || 4 + headerLen > buf.length) return;

      let header;
      try {
        header = JSON.parse(buf.subarray(4, 4 + headerLen).toString('utf8'));
      } catch {
        return;
      }

      const target = peersById.get(header.to);
      if (!target || target.ws.readyState !== WebSocket.OPEN) {
        sendJson(ws, { type: 'peer-offline', peerId: header.to });
        return;
      }
      if (!isAuthorizedPair(client, target)) {
        sendJson(ws, { type: 'signal-denied', to: header.to });
        return;
      }

      if (target.ws.bufferedAmount > 16 * 1024 * 1024) {
        sendJson(ws, { type: 'relay-backpressure', to: target.peerId, tId: header.tId });
        return;
      }

      const outHeaderObj = {
        from: client.peerId,
        tId: header.tId,
        fIdx: header.fIdx,
        seq: header.seq,
        iv: header.iv,
        keyId: header.keyId || '',
        last: Boolean(header.last)
      };
      const outHeaderBuf = Buffer.from(JSON.stringify(outHeaderObj), 'utf8');
      const lenBuf = Buffer.allocUnsafe(4);
      lenBuf.writeUInt32BE(outHeaderBuf.length, 0);
      const payloadSlice = buf.subarray(4 + headerLen);
      const outFrame = Buffer.concat([lenBuf, outHeaderBuf, payloadSlice]);

      relayedFrames += 1;
      relayedBytes += payloadSlice.length;

      target.ws.send(outFrame, { binary: true });
      return;
    }

    let msg;
    try {
      msg = JSON.parse(rawData.toString('utf8'));
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'hello': {
        client.device = sanitizeDeviceInfo(msg.device);
        // Reclaim tab's preferred 6-digit PIN across brief disconnects if free
        if (typeof msg.preferredPin === 'string') {
          const wanted = msg.preferredPin.replace(/\D/g, '');
          if (/^\d{6}$/.test(wanted) && wanted !== client.pin && !peerByPin.has(wanted)) {
            peerByPin.delete(client.pin);
            client.pin = wanted;
            peerByPin.set(wanted, client);
            sendJson(ws, { type: 'pin-updated', pin: wanted });
          }
        }
        if (typeof msg.meshKey === 'string') {
          client.meshHash = hashMeshKey(msg.meshKey);
        }
        sendRosterTo(client);
        broadcastPresenceFor(client);
        break;
      }

      case 'update-device': {
        client.device = sanitizeDeviceInfo(msg.device);
        sendRosterTo(client);
        broadcastPresenceFor(client);
        break;
      }

      case 'join-mesh': {
        const prevHash = client.meshHash;
        client.meshHash = hashMeshKey(msg.meshKey);
        sendJson(ws, { type: 'mesh-status', active: Boolean(client.meshHash) });
        sendRosterTo(client);
        broadcastPresenceFor(client, prevHash);
        break;
      }

      case 'pair-by-pin': {
        const cleanPin = String(msg.pin || '').replace(/[\s-]/g, '').trim();
        if (!cleanPin) {
          sendJson(ws, { type: 'pair-error', code: 'EMPTY_PIN' });
          break;
        }
        if (cleanPin === client.pin) {
          sendJson(ws, { type: 'pair-error', code: 'SELF_PIN' });
          break;
        }
        const target = peerByPin.get(cleanPin);
        if (!target || target.ws.readyState !== WebSocket.OPEN) {
          sendJson(ws, { type: 'pair-error', code: 'PIN_NOT_FOUND', pin: cleanPin });
          break;
        }

        client.pairedPeers.add(target.peerId);
        target.pairedPeers.add(client.peerId);

        sendRosterTo(client);
        sendRosterTo(target);

        sendJson(ws, {
          type: 'pair-success',
          peer: toPublicPeer(target, target.netSig === client.netSig ? 'nearby' : 'paired')
        });
        sendJson(target.ws, {
          type: 'pair-success',
          peer: toPublicPeer(client, target.netSig === client.netSig ? 'nearby' : 'paired'),
          initiatedByRemote: true
        });
        break;
      }

      case 'signal': {
        const target = peersById.get(msg.to);
        if (!target || target.ws.readyState !== WebSocket.OPEN) {
          sendJson(ws, { type: 'peer-offline', peerId: msg.to });
          break;
        }
        if (!isAuthorizedPair(client, target)) {
          sendJson(ws, { type: 'signal-denied', to: msg.to });
          break;
        }
        sendJson(target.ws, {
          type: 'signal',
          from: client.peerId,
          payload: msg.payload
        });
        break;
      }

      case 'ping': {
        sendJson(ws, { type: 'pong', ts: Date.now() });
        break;
      }
    }
  });

  ws.on('close', () => {
    const prevNet = client.netSig;
    const prevMesh = client.meshHash;
    const prevPaired = Array.from(client.pairedPeers);

    peersById.delete(peerId);
    if (peerByPin.get(pin) === client) {
      peerByPin.delete(pin);
    }
    // Clean reclaimed pin too if different
    if (peerByPin.get(client.pin) === client) {
      peerByPin.delete(client.pin);
    }

    for (const pId of prevPaired) {
      const other = peersById.get(pId);
      if (other) {
        other.pairedPeers.delete(peerId);
        sendJson(other.ws, { type: 'peer-offline', peerId });
        sendRosterTo(other);
      }
    }
    for (const other of peersById.values()) {
      if (other.netSig === prevNet || (prevMesh && other.meshHash === prevMesh)) {
        sendRosterTo(other);
      }
    }
  });
});

const heartbeat = setInterval(() => {
  for (const client of peersById.values()) {
    if (!client.isAlive) {
      client.ws.terminate();
      continue;
    }
    client.isAlive = false;
    client.ws.ping();
  }
}, 25000);

wss.on('close', () => clearInterval(heartbeat));

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

server.listen(PORT, HOST, () => {
  console.log(`VayuDrop v3.5 server listening at http://localhost:${PORT}`);
});
