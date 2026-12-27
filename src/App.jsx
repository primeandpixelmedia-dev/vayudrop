import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Wifi,
  Cloud,
  Laptop,
  Smartphone,
  Tablet,
  Monitor,
  Send,
  FolderUp,
  FileUp,
  Copy,
  Check,
  QrCode,
  Link2,
  ShieldCheck,
  Zap,
  History,
  Volume2,
  VolumeX,
  Sun,
  Moon,
  Pencil,
  Download,
  X,
  HardDriveDownload,
  ArrowUpRight,
  ArrowDownLeft,
  AlertCircle,
  CheckCircle2,
  Sparkles,
  Trash2
} from 'lucide-react';
import { TRANSLATIONS } from './i18n.js';
import {
  formatBytes,
  formatEta,
  formatPinDisplay,
  formatSpeed,
  getOrCreateDeviceIdentity,
  saveDeviceName
} from './utils/device.js';
import { extractFilesFromDataTransfer, normalizeFileList } from './utils/files.js';
import { playDoneChime, playIncomingChime, playPairChime } from './utils/sound.js';
import { TransferEngine } from './engine/TransferEngine.js';

function DeviceIcon({ type, size = 22 }) {
  if (type === 'mobile') return <Smartphone size={size} />;
  if (type === 'tablet') return <Tablet size={size} />;
  if (type === 'desktop') return <Monitor size={size} />;
  return <Laptop size={size} />;
}

function computeOrbitPosition(index, total) {
  if (total <= 0) return { x: 50, y: 50 };
  const startAngle = -Math.PI / 2;
  const step = (Math.PI * 2) / total;
  const angle = startAngle + index * step;
  const rx = total === 1 ? 30 : total <= 3 ? 33 : 37;
  const ry = total === 1 ? 26 : total <= 3 ? 31 : 35;
  return {
    x: 50 + Math.cos(angle) * rx,
    y: 49 + Math.sin(angle) * ry
  };
}

function useSpotlight() {
  const onPointerMove = useCallback((e) => {
    const el = e.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty('--mx', `${e.clientX - rect.left}px`);
    el.style.setProperty('--my', `${e.clientY - rect.top}px`);
  }, []);
  return { onPointerMove };
}

export default function App() {
  const [lang, setLang] = useState(() => {
    try {
      return localStorage.getItem('vayudrop_lang') || 'en';
    } catch {
      return 'en';
    }
  });
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('vayudrop_theme') || 'dark';
    } catch {
      return 'dark';
    }
  });
  const [muted, setMuted] = useState(false);

  const t = TRANSLATIONS[lang] || TRANSLATIONS.en;
  const spotlight = useSpotlight();

  const [identity, setIdentity] = useState(() => getOrCreateDeviceIdentity());
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(identity.name);

  const [meshRoom, setMeshRoom] = useState(() => {
    try {
      return localStorage.getItem('vayudrop_mesh_room') || '';
    } catch {
      return '';
    }
  });
  const [meshInput, setMeshInput] = useState(() => {
    try {
      return localStorage.getItem('vayudrop_mesh_room') || '';
    } catch {
      return '';
    }
  });

  const [wsConnected, setWsConnected] = useState(false);
  const [myPin, setMyPin] = useState('');
  const [nearbyPeers, setNearbyPeers] = useState([]);
  const [meshPeers, setMeshPeers] = useState([]);
  const [pairedPeers, setPairedPeers] = useState([]);

  const [selectedPeerId, setSelectedPeerId] = useState(null);
  const [dragOverPeerId, setDragOverPeerId] = useState(null);
  const [globalDragActive, setGlobalDragActive] = useState(false);
  const [dropzoneActive, setDropzoneActive] = useState(false);

  const [pinInput, setPinInput] = useState('');
  const [pairError, setPairError] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const [qrOpen, setQrOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');

  const [dockTab, setDockTab] = useState('cockpit');
  const [textDraft, setTextDraft] = useState('');
  const [autoAcceptPeers, setAutoAcceptPeers] = useState({});
  const [routeModes, setRouteModes] = useState({});
  const [peerTransports, setPeerTransports] = useState({});
  const [peerKeyIds, setPeerKeyIds] = useState({});

  const [transfers, setTransfers] = useState([]);
  const [speedSamples, setSpeedSamples] = useState([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const [incomingOffer, setIncomingOffer] = useState(null);
  const [toasts, setToasts] = useState([]);

  const wsRef = useRef(null);
  const engineRef = useRef(null);
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);
  const pendingPairUrlRef = useRef(null);
  const autoAcceptRef = useRef(autoAcceptPeers);
  const allPeersRef = useRef([]);
  const mutedRef = useRef(muted);
  const identityRef = useRef(identity);
  const meshRoomRef = useRef(meshRoom);
  const langRef = useRef(lang);

  useEffect(() => {
    autoAcceptRef.current = autoAcceptPeers;
  }, [autoAcceptPeers]);
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);
  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);
  useEffect(() => {
    meshRoomRef.current = meshRoom;
  }, [meshRoom]);
  useEffect(() => {
    langRef.current = lang;
  }, [lang]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('vayudrop_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem('vayudrop_lang', lang);
    } catch {
      // ignore
    }
  }, [lang]);

  const pushToast = useCallback((text, tone = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3600);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pairParam = params.get('pair');
    const meshParam = params.get('mesh');
    if (pairParam) {
      pendingPairUrlRef.current = pairParam.replace(/[\s-]/g, '');
    }
    if (meshParam && meshParam.trim().length >= 3) {
      const cleanMesh = meshParam.trim().slice(0, 64);
      setMeshRoom(cleanMesh);
      setMeshInput(cleanMesh);
      meshRoomRef.current = cleanMesh;
      try {
        localStorage.setItem('vayudrop_mesh_room', cleanMesh);
      } catch {
        // ignore
      }
    }
    if (pairParam || meshParam) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const allOnlinePeers = useMemo(() => {
    const map = new Map();
    for (const p of meshPeers) map.set(p.peerId, { ...p, relation: 'mesh' });
    for (const p of nearbyPeers) {
      if (!map.has(p.peerId)) map.set(p.peerId, { ...p, relation: 'nearby' });
    }
    for (const p of pairedPeers) {
      if (!map.has(p.peerId)) map.set(p.peerId, { ...p, relation: 'paired' });
    }
    return Array.from(map.values());
  }, [meshPeers, nearbyPeers, pairedPeers]);

  useEffect(() => {
    allPeersRef.current = allOnlinePeers;
    if (selectedPeerId && !allOnlinePeers.some((p) => p.peerId === selectedPeerId)) {
      setSelectedPeerId(allOnlinePeers[0]?.peerId || null);
    } else if (!selectedPeerId && allOnlinePeers.length > 0) {
      setSelectedPeerId(allOnlinePeers[0].peerId);
    }
  }, [allOnlinePeers, selectedPeerId]);

  const selectedPeer = useMemo(
    () => allOnlinePeers.find((p) => p.peerId === selectedPeerId) || null,
    [allOnlinePeers, selectedPeerId]
  );

  const upsertTransferItem = useCallback((item) => {
    setTransfers((prev) => {
      const idx = prev.findIndex((x) => x.id === item.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], ...item };
        return next;
      }
      return [item, ...prev].slice(0, 40);
    });
  }, []);

  const pushSpeedSample = useCallback((bytesPerSec) => {
    const mbps = Number(((bytesPerSec * 8) / 1_000_000).toFixed(1));
    setSpeedSamples((prev) => [...prev.slice(-15), mbps]);
  }, []);

  // Initialize WebSocket + hardened TransferEngine
  useEffect(() => {
    let closedByCleanup = false;
    let reconnectTimer = null;

    const sendWsJson = (obj) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(obj));
      }
    };

    const engine = new TransferEngine({
      sendSignal: (to, payload) => sendWsJson({ type: 'signal', to, payload }),
      sendBinary: (buf) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(buf);
        } else {
          throw new Error('Connection lost while sending.');
        }
      },
      onEvent: (ev) => {
        const trDict = TRANSLATIONS[langRef.current] || TRANSLATIONS.en;
        const peerLookup = (pid) =>
          allPeersRef.current.find((p) => p.peerId === pid)?.name || 'Remote Device';

        if (ev.type === 'transport-changed') {
          setPeerTransports((prev) => ({ ...prev, [ev.peerId]: ev.transport }));
          if (ev.keyId) {
            setPeerKeyIds((prev) => ({ ...prev, [ev.peerId]: ev.keyId }));
          }
          return;
        }

        if (ev.type === 'engine-error') {
          pushToast(ev.message || 'Connection issue', 'err');
          return;
        }

        if (ev.type === 'text-sent') {
          playDoneChime(mutedRef.current);
          upsertTransferItem(ev.transfer);
          pushToast(trDict.toastTextSent(ev.transfer.peerName), 'ok');
          return;
        }

        if (ev.type === 'text-received') {
          playIncomingChime(mutedRef.current);
          const pName = peerLookup(ev.transfer.peerId);
          const item = { ...ev.transfer, peerName: pName };
          upsertTransferItem(item);
          pushToast(trDict.toastTextReceived(pName), 'ok');
          return;
        }

        if (ev.type === 'incoming-offer') {
          const peerName = peerLookup(ev.offer.peerId);
          const shouldAuto = Boolean(autoAcceptRef.current[ev.offer.peerId]);
          if (shouldAuto) {
            engine.acceptIncoming(ev.offer.id);
          } else {
            playIncomingChime(mutedRef.current);
            setIncomingOffer({ ...ev.offer, peerName });
          }
          return;
        }

        if (ev.type === 'incoming-cleared') {
          setIncomingOffer((cur) => (cur?.id === ev.tId ? null : cur));
          return;
        }

        if (ev.type === 'transfer-progress') {
          upsertTransferItem({
            ...ev.transfer,
            peerName: ev.transfer.peerName || peerLookup(ev.transfer.peerId)
          });
          if (ev.transfer.speedBytesPerSec > 0) {
            pushSpeedSample(ev.transfer.speedBytesPerSec);
          }
          return;
        }

        if (ev.type === 'transfer-finished') {
          const finalItem = {
            ...ev.transfer,
            peerName: ev.transfer.peerName || peerLookup(ev.transfer.peerId)
          };
          upsertTransferItem(finalItem);
          if (finalItem.status === 'completed') {
            playDoneChime(mutedRef.current);
            if (finalItem.avgSpeedMbps > 0) {
              setSpeedSamples((prev) => [...prev.slice(-15), finalItem.avgSpeedMbps]);
            }
            pushToast(
              finalItem.direction === 'sent'
                ? trDict.toastDelivered(finalItem.fileName)
                : trDict.toastReceived(finalItem.fileName),
              'ok'
            );
            if (
              finalItem.direction === 'received' &&
              finalItem.completedFiles?.length === 1 &&
              finalItem.completedFiles[0].url
            ) {
              const f = finalItem.completedFiles[0];
              try {
                const a = document.createElement('a');
                a.href = f.url;
                a.download = f.name;
                document.body.appendChild(a);
                a.click();
                a.remove();
              } catch {
                // fallback button always visible
              }
            }
          } else if (finalItem.status === 'failed') {
            pushToast(trDict.toastFailed(finalItem.reason || 'Error'), 'err');
          }
        }
      }
    });

    engineRef.current = engine;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        ws.send(
          JSON.stringify({
            type: 'hello',
            device: identityRef.current,
            meshKey: meshRoomRef.current || null
          })
        );
        if (pendingPairUrlRef.current) {
          const pin = pendingPairUrlRef.current;
          pendingPairUrlRef.current = null;
          ws.send(JSON.stringify({ type: 'pair-by-pin', pin }));
        }
      };

      ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          engine.handleBinaryRelay(event.data);
          return;
        }
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!msg) return;
        const trDict = TRANSLATIONS[langRef.current] || TRANSLATIONS.en;

        switch (msg.type) {
          case 'welcome':
            setMyPin(msg.pin);
            engine.setSelfPeerId(msg.peerId);
            break;
          case 'roster':
            setNearbyPeers(msg.nearby || []);
            setMeshPeers(msg.mesh || []);
            setPairedPeers(msg.paired || []);
            break;
          case 'pair-success':
            setPairError('');
            setPinInput('');
            playPairChime(mutedRef.current);
            if (msg.peer?.peerId) {
              setSelectedPeerId(msg.peer.peerId);
              engine.ensureSession(msg.peer.peerId);
              pushToast(trDict.toastPaired(msg.peer.name), 'ok');
            }
            break;
          case 'pair-error':
            if (msg.code === 'SELF_PIN') setPairError('SELF_PIN');
            else if (msg.code === 'PIN_NOT_FOUND') setPairError('PIN_NOT_FOUND');
            else setPairError('INVALID_PIN');
            break;
          case 'signal':
            engine.handleSignal(msg.from, msg.payload);
            break;
          case 'peer-offline':
            engine.closePeer(msg.peerId);
            pushToast(trDict.toastPeerOffline, 'info');
            break;
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!closedByCleanup) {
          reconnectTimer = setTimeout(connect, 1800);
        }
      };
    };

    connect();

    return () => {
      closedByCleanup = true;
      clearTimeout(reconnectTimer);
      engine.destroy();
      wsRef.current?.close();
    };
  }, [upsertTransferItem, pushSpeedSample, pushToast]);

  useEffect(() => {
    if (selectedPeerId && engineRef.current) {
      engineRef.current.ensureSession(selectedPeerId);
    }
  }, [selectedPeerId]);

  useEffect(() => {
    const onPaste = (e) => {
      if (!selectedPeer || !engineRef.current) return;
      const tag = document.activeElement?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;

      const items = Array.from(e.clipboardData?.items || []);
      const imageItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
      if (imageItem) {
        const file = imageItem.getAsFile();
        if (file) {
          const named = new File([file], `clipboard-${Date.now()}.png`, {
            type: file.type || 'image/png'
          });
          engineRef.current.sendFiles(selectedPeer.peerId, selectedPeer.name, [
            { file: named, relativePath: named.name }
          ]);
        }
        return;
      }

      const txt = e.clipboardData?.getData('text/plain');
      if (txt && txt.trim()) {
        engineRef.current.sendText(selectedPeer.peerId, selectedPeer.name, txt);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [selectedPeer]);

  const pairLink = useMemo(() => {
    if (!myPin) return window.location.origin;
    return `${window.location.origin}/?pair=${myPin}`;
  }, [myPin]);

  useEffect(() => {
    if (!qrOpen || !pairLink) return;
    QRCode.toDataURL(pairLink, {
      width: 224,
      margin: 1,
      color: { dark: '#050A13', light: '#FFFFFF' }
    })
      .then(setQrDataUrl)
      .catch(() => {});
  }, [qrOpen, pairLink]);

  const handleCopy = async (key, value) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      pushToast(t.toastCopied, 'ok');
      setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      // ignore
    }
  };

  const commitDeviceName = () => {
    const clean = nameDraft.trim().slice(0, 60) || identity.name;
    const updated = { ...identity, name: clean };
    setIdentity(updated);
    setNameDraft(clean);
    setEditingName(false);
    saveDeviceName(clean);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'update-device', device: updated }));
    }
  };

  const handlePairSubmit = (e) => {
    e.preventDefault();
    const clean = pinInput.replace(/[\s-]/g, '').trim();
    if (!/^\d{6,7}$/.test(clean)) {
      setPairError('INVALID_PIN');
      return;
    }
    setPairError('');
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'pair-by-pin', pin: clean }));
    }
  };

  const handleJoinMesh = (e) => {
    e.preventDefault();
    const clean = meshInput.trim().slice(0, 64);
    if (clean.length < 3) return;
    setMeshRoom(clean);
    meshRoomRef.current = clean;
    try {
      localStorage.setItem('vayudrop_mesh_room', clean);
    } catch {
      // ignore
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'join-mesh', meshKey: clean }));
    }
    pushToast(t.toastMeshJoined(clean), 'ok');
  };

  const handleLeaveMesh = () => {
    setMeshRoom('');
    setMeshInput('');
    meshRoomRef.current = '';
    try {
      localStorage.removeItem('vayudrop_mesh_room');
    } catch {
      // ignore
    }
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'join-mesh', meshKey: null }));
    }
  };

  const sendFilesToPeer = async (peer, entries) => {
    if (!peer || !entries.length || !engineRef.current) return;
    setSelectedPeerId(peer.peerId);
    setDockTab('cockpit');
    await engineRef.current.sendFiles(peer.peerId, peer.name, entries);
  };

  const handleSendText = async (e) => {
    e.preventDefault();
    if (!selectedPeer || !textDraft.trim() || !engineRef.current) return;
    const msg = textDraft;
    setTextDraft('');
    await engineRef.current.sendText(selectedPeer.peerId, selectedPeer.name, msg);
  };

  const handleAcceptOffer = async (streamToDisk = false) => {
    if (!incomingOffer || !engineRef.current) return;
    const offer = incomingOffer;
    let writable = null;
    if (streamToDisk && typeof window.showSaveFilePicker === 'function' && offer.files.length === 1) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: offer.files[0].name
        });
        writable = await handle.createWritable();
      } catch (err) {
        if (err?.name === 'AbortError') return;
        writable = null;
      }
    }
    setIncomingOffer(null);
    setDockTab('cockpit');
    await engineRef.current.acceptIncoming(offer.id, { writable });
  };

  const currentRoute = selectedPeer ? routeModes[selectedPeer.peerId] || 'auto' : 'auto';
  const currentTransport = selectedPeer
    ? peerTransports[selectedPeer.peerId] || (currentRoute === 'relay' ? 'CLOUD_RELAY' : 'CONNECTING')
    : 'CONNECTING';
  const currentKeyId = selectedPeer ? peerKeyIds[selectedPeer.peerId] || '' : '';

  const transportLabel = (mode) => {
    if (mode === 'LAN_P2P') return t.transportLan;
    if (mode === 'WAN_P2P') return t.transportWan;
    if (mode === 'CLOUD_RELAY') return t.transportRelay;
    return t.transportConnecting;
  };

  const pairErrorText =
    pairError === 'SELF_PIN'
      ? t.pairSelfError
      : pairError === 'PIN_NOT_FOUND'
        ? t.pairNotFound
        : pairError === 'INVALID_PIN'
          ? t.pairInvalid
          : '';

  const completedHistory = useMemo(
    () => transfers.filter((tr) => tr.status === 'completed'),
    [transfers]
  );

  const activeByPeer = useMemo(() => {
    const map = new Map();
    for (const tr of transfers) {
      if (tr.status === 'sending' || tr.status === 'receiving' || tr.status === 'waiting-accept' || tr.status === 'negotiating') {
        const pct = tr.totalBytes > 0 ? Math.min(100, Math.round(((tr.transferredBytes || 0) / tr.totalBytes) * 100)) : 5;
        map.set(tr.peerId, { ...tr, pct });
      }
    }
    return map;
  }, [transfers]);

  const sparklinePath = useMemo(() => {
    const max = Math.max(10, ...speedSamples);
    const w = 180;
    const h = 28;
    const pts = speedSamples.map((v, idx) => {
      const x = (idx / Math.max(1, speedSamples.length - 1)) * w;
      const y = h - (v / max) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return {
      line: `M ${pts.join(' L ')}`,
      area: `M 0,${h} L ${pts.join(' L ')} L ${w},${h} Z`,
      peak: Math.max(...speedSamples)
    };
  }, [speedSamples]);

  const badgeLabel = (relation) => {
    if (relation === 'nearby') return t.sameWifiBadge;
    if (relation === 'mesh') return t.meshBadge;
    return t.remotePairedBadge;
  };

  const badgeClass = (relation) => {
    if (relation === 'nearby') return 'lan';
    if (relation === 'mesh') return 'mesh';
    return 'paired';
  };

  return (
    <>
      <div className="ambient-canvas" aria-hidden="true" />

      <div className="app-shell">
        {/* Top Brand & Controls Bar */}
        <header className="spotlight-surface topbar reveal-1" {...spotlight}>
          <div className="brand-lockup">
            <div className="brand-logo-wrap">
              <img src="/ppm-logo.png" alt="Prime & Pixel Media" className="brand-logo-img" />
            </div>
            <div>
              <h1 className="brand-title">{t.brandName}</h1>
              <div className="brand-sub">{t.tagline}</div>
            </div>
          </div>

          <div className="topbar-right">
            <div className={`live-chip ${wsConnected ? '' : 'reconnecting'}`}>
              <span className="live-dot" />
              <span>
                {wsConnected ? t.statusConnected : t.statusReconnecting}
                {wsConnected && allOnlinePeers.length > 0 ? ` · ${t.nodesOnline(allOnlinePeers.length)}` : ''}
              </span>
            </div>

            <button
              type="button"
              className="control-btn"
              onClick={() => setLang((l) => (l === 'en' ? 'mr' : 'en'))}
              title="Switch Language"
            >
              {lang === 'en' ? 'मराठी' : 'EN'}
            </button>

            <button
              type="button"
              className="control-btn"
              onClick={() => setMuted((m) => !m)}
              aria-label="Toggle Sound"
            >
              {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>

            <button
              type="button"
              className="control-btn"
              onClick={() => setTheme((th) => (th === 'dark' ? 'light' : 'dark'))}
              aria-label="Toggle Theme"
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>
          </div>
        </header>

        {/* Main Interactive Spatial Stage */}
        <main className="stage-grid">
          {/* LEFT: Live Spatial Radar */}
          <section className="spotlight-surface radar-panel reveal-2" {...spotlight}>
            {/* Self Device & PIN Strip */}
            <div className="self-strip">
              <div className="self-id">
                <div className="self-avatar">
                  <DeviceIcon type={identity.deviceType} size={20} />
                </div>
                <div>
                  <div className="self-meta">
                    {t.thisDevice} · {identity.os} · {identity.browser}
                  </div>
                  <div className="self-name-row">
                    {editingName ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          commitDeviceName();
                        }}
                      >
                        <input
                          className="self-name-input"
                          value={nameDraft}
                          onChange={(e) => setNameDraft(e.target.value)}
                          onBlur={commitDeviceName}
                          placeholder={t.renamePlaceholder}
                          maxLength={60}
                          autoFocus
                        />
                      </form>
                    ) : (
                      <>
                        <span className="self-name">{identity.name}</span>
                        <button
                          type="button"
                          className="control-btn"
                          style={{ height: 24, padding: '0 6px' }}
                          onClick={() => {
                            setNameDraft(identity.name);
                            setEditingName(true);
                          }}
                          aria-label="Rename device"
                        >
                          <Pencil size={12} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="pin-bar">
                <div className="pin-vault">
                  <div>
                    <div className="pin-label">{t.yourPairCode}</div>
                    <div className="pin-digits tabular">{formatPinDisplay(myPin)}</div>
                  </div>
                  <button
                    type="button"
                    className="control-btn"
                    style={{ height: 30, padding: '0 9px' }}
                    onClick={() => handleCopy('pin', myPin)}
                    title={t.copyPin}
                  >
                    {copiedKey === 'pin' ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </div>

                <button
                  type="button"
                  className="control-btn"
                  onClick={() => handleCopy('link', pairLink)}
                >
                  {copiedKey === 'link' ? <Check size={14} /> : <Link2 size={14} />}
                  <span>{copiedKey === 'link' ? t.copied : t.copyLink}</span>
                </button>

                <button type="button" className="control-btn" onClick={() => setQrOpen(true)}>
                  <QrCode size={15} />
                  <span>{t.showQr}</span>
                </button>
              </div>
            </div>

            {/* Interactive Orbital Radar Canvas */}
            <div
              className={`orbital-field ${globalDragActive ? 'global-drag' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setGlobalDragActive(true);
              }}
              onDragLeave={(e) => {
                if (e.currentTarget === e.target) setGlobalDragActive(false);
              }}
              onDrop={async (e) => {
                e.preventDefault();
                setGlobalDragActive(false);
                if (selectedPeer) {
                  const entries = await extractFilesFromDataTransfer(e.dataTransfer);
                  await sendFilesToPeer(selectedPeer, entries);
                }
              }}
            >
              {/* Crisp SVG Concentric Radar + Sweep + Active Energy Beams */}
              <svg className="radar-svg" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid meet">
                <defs>
                  <linearGradient id="sweepGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="rgba(6,182,212,0)" />
                    <stop offset="100%" stopColor="rgba(56,189,248,0.28)" />
                  </linearGradient>
                  <linearGradient id="beamGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#06b6d4" />
                    <stop offset="100%" stopColor="#10b981" />
                  </linearGradient>
                </defs>

                <circle cx="50" cy="49" r="14" fill="none" stroke="var(--radar-line)" strokeWidth="0.28" />
                <circle cx="50" cy="49" r="25" fill="none" stroke="var(--radar-line)" strokeWidth="0.28" strokeDasharray="1.4 1.6" />
                <circle cx="50" cy="49" r="36" fill="none" stroke="var(--radar-line)" strokeWidth="0.28" />
                <circle cx="50" cy="49" r="46" fill="none" stroke="var(--radar-line)" strokeWidth="0.22" strokeDasharray="0.9 2.2" />

                <line x1="4" y1="49" x2="96" y2="49" stroke="var(--radar-line)" strokeWidth="0.18" />
                <line x1="50" y1="3" x2="50" y2="95" stroke="var(--radar-line)" strokeWidth="0.18" />

                <g className="sweep-rotator">
                  <path
                    d="M 50 49 L 50 3 A 46 46 0 0 1 82.5 16.5 Z"
                    fill="url(#sweepGrad)"
                    opacity="0.55"
                  />
                </g>

                {allOnlinePeers.map((peer, idx) => {
                  const pos = computeOrbitPosition(idx, allOnlinePeers.length);
                  const activeTx = activeByPeer.get(peer.peerId);
                  const isSel = selectedPeerId === peer.peerId;
                  return (
                    <g key={`beam-${peer.peerId}`}>
                      <line
                        x1="50"
                        y1="49"
                        x2={pos.x}
                        y2={pos.y}
                        stroke={activeTx ? 'url(#beamGrad)' : isSel ? 'var(--accent-bright)' : 'var(--radar-line)'}
                        strokeWidth={activeTx ? '0.75' : isSel ? '0.45' : '0.24'}
                        className={activeTx ? 'beam-dash' : ''}
                        opacity={activeTx ? 0.95 : isSel ? 0.72 : 0.45}
                      />
                    </g>
                  );
                })}
              </svg>

              {/* Center Hub */}
              <div className="orbital-center">
                <div className={`center-beacon ${allOnlinePeers.length === 0 ? 'pulsing' : ''}`}>
                  <img src="/ppm-logo.png" alt="VayuDrop Hub" />
                </div>
                {(allOnlinePeers.length > 0 || (globalDragActive && selectedPeer)) && (
                  <div className="center-caption">
                    {globalDragActive && selectedPeer
                      ? t.radarDropActive
                      : t.nodesOnline(allOnlinePeers.length)}
                  </div>
                )}
              </div>

              {/* Orbiting Peer Nodes */}
              {allOnlinePeers.map((peer, idx) => {
                const pos = computeOrbitPosition(idx, allOnlinePeers.length);
                const activeTx = activeByPeer.get(peer.peerId);
                const relClass = badgeClass(peer.relation);
                const radius = 37;
                const circ = 2 * Math.PI * radius;
                const dashOffset = activeTx ? circ - (circ * activeTx.pct) / 100 : circ;

                return (
                  <button
                    key={peer.peerId}
                    type="button"
                    className={`orbit-node ${selectedPeerId === peer.peerId ? 'selected' : ''} ${dragOverPeerId === peer.peerId ? 'drag-target' : ''}`}
                    style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                    onClick={() => setSelectedPeerId(peer.peerId)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverPeerId(peer.peerId);
                    }}
                    onDragLeave={() => setDragOverPeerId(null)}
                    onDrop={async (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverPeerId(null);
                      setGlobalDragActive(false);
                      const entries = await extractFilesFromDataTransfer(e.dataTransfer);
                      await sendFilesToPeer(peer, entries);
                    }}
                    title={`${peer.name} (${peer.os} · ${peer.browser})`}
                  >
                    <div className={`node-orb ${relClass}`}>
                      <DeviceIcon type={peer.deviceType} size={24} />
                      <span className={`node-badge-dot ${relClass}`}>{badgeLabel(peer.relation)}</span>
                      {activeTx && (
                        <svg className="node-progress-ring" viewBox="0 0 84 84">
                          <circle
                            cx="42"
                            cy="42"
                            r={radius}
                            fill="none"
                            stroke="rgba(6,182,212,0.2)"
                            strokeWidth="4"
                          />
                          <circle
                            cx="42"
                            cy="42"
                            r={radius}
                            fill="none"
                            stroke="#10b981"
                            strokeWidth="4"
                            strokeLinecap="round"
                            strokeDasharray={circ}
                            strokeDashoffset={dashOffset}
                          />
                        </svg>
                      )}
                    </div>
                    <span className="node-label">{peer.name}</span>
                  </button>
                );
              })}

              {allOnlinePeers.length === 0 && (
                <div className="empty-radar-overlay">
                  <div className="empty-radar-title">{t.radarWaitingTitle}</div>
                  <div className="empty-radar-sub">{t.radarWaitingSub}</div>
                </div>
              )}
            </div>

            {/* Bottom Dual Controls: Remote PIN Pair + Private Mesh Room */}
            <div className="connect-strip">
              <div className="mini-console">
                <div className="mini-label">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Zap size={13} /> {t.pairedSection}
                  </span>
                </div>
                <form className="inline-form" onSubmit={handlePairSubmit}>
                  <input
                    className="field-input mono"
                    type="text"
                    inputMode="numeric"
                    value={pinInput}
                    onChange={(e) => {
                      setPinInput(e.target.value);
                      if (pairError) setPairError('');
                    }}
                    placeholder={t.pairInputPlaceholder}
                  />
                  <button type="submit" className="btn-primary" disabled={!wsConnected}>
                    {t.pairBtn}
                  </button>
                </form>
                {pairErrorText && <div className="error-line">{pairErrorText}</div>}
              </div>

              <div className="mini-console">
                <div className="mini-label">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <Cloud size={13} /> {t.meshSection}
                  </span>
                </div>
                {!meshRoom ? (
                  <form className="inline-form" onSubmit={handleJoinMesh}>
                    <input
                      className="field-input"
                      type="text"
                      value={meshInput}
                      onChange={(e) => setMeshInput(e.target.value)}
                      placeholder={t.meshInputPlaceholder}
                      minLength={3}
                      maxLength={64}
                    />
                    <button
                      type="submit"
                      className="btn-secondary"
                      disabled={meshInput.trim().length < 3}
                    >
                      {t.meshJoinBtn}
                    </button>
                  </form>
                ) : (
                  <div className="mesh-active-bar">
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      #{meshRoom}
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="control-btn"
                        style={{ height: 28, padding: '0 8px' }}
                        onClick={() =>
                          handleCopy(
                            'mesh-link',
                            `${window.location.origin}/?mesh=${encodeURIComponent(meshRoom)}`
                          )
                        }
                      >
                        {copiedKey === 'mesh-link' ? <Check size={13} /> : <Link2 size={13} />}
                      </button>
                      <button
                        type="button"
                        className="control-btn"
                        style={{ height: 28, padding: '0 9px', fontSize: '0.73rem' }}
                        onClick={handleLeaveMesh}
                      >
                        {t.meshLeaveBtn}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* RIGHT: Interactive Beam Deck */}
          <aside className="spotlight-surface dock-panel reveal-3" {...spotlight}>
            <div className="dock-tabs">
              <button
                type="button"
                className={`dock-tab-btn ${dockTab === 'cockpit' ? 'active' : ''}`}
                onClick={() => setDockTab('cockpit')}
              >
                <Sparkles size={14} />
                <span>{t.cockpitTab}</span>
              </button>
              <button
                type="button"
                className={`dock-tab-btn ${dockTab === 'history' ? 'active' : ''}`}
                onClick={() => setDockTab('history')}
              >
                <History size={14} />
                <span>
                  {t.historyTab}
                  {completedHistory.length > 0 ? ` (${completedHistory.length})` : ''}
                </span>
              </button>
            </div>

            {dockTab === 'cockpit' ? (
              <div className="dock-content">
                {selectedPeer ? (
                  <>
                    <div className="target-banner">
                      <div className="target-left">
                        <div className="target-icon">
                          <DeviceIcon type={selectedPeer.deviceType} size={19} />
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="target-name">{selectedPeer.name}</div>
                          <div className="target-sub tabular">
                            <ShieldCheck size={12} style={{ color: 'var(--emerald)' }} />
                            <span>{transportLabel(currentTransport)}</span>
                            {currentKeyId && (
                              <span style={{ color: 'var(--accent-bright)' }}>
                                · {t.keyVerifiedLabel} #{currentKeyId}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="route-pills">
                        <button
                          type="button"
                          className={`route-pill ${currentRoute === 'auto' ? 'active' : ''}`}
                          onClick={() => {
                            setRouteModes((p) => ({ ...p, [selectedPeer.peerId]: 'auto' }));
                            engineRef.current?.setPreferredRoute(selectedPeer.peerId, 'auto');
                          }}
                        >
                          {t.routeAuto}
                        </button>
                        <button
                          type="button"
                          className={`route-pill ${currentRoute === 'relay' ? 'active' : ''}`}
                          onClick={() => {
                            setRouteModes((p) => ({ ...p, [selectedPeer.peerId]: 'relay' }));
                            engineRef.current?.setPreferredRoute(selectedPeer.peerId, 'relay');
                          }}
                        >
                          {t.routeRelay}
                        </button>
                      </div>
                    </div>

                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      style={{ display: 'none' }}
                      onChange={async (e) => {
                        const entries = normalizeFileList(e.target.files);
                        e.target.value = '';
                        await sendFilesToPeer(selectedPeer, entries);
                      }}
                    />
                    <input
                      ref={folderInputRef}
                      type="file"
                      webkitdirectory=""
                      directory=""
                      multiple
                      style={{ display: 'none' }}
                      onChange={async (e) => {
                        const entries = normalizeFileList(e.target.files);
                        e.target.value = '';
                        await sendFilesToPeer(selectedPeer, entries);
                      }}
                    />

                    <div
                      className={`dropzone ${dropzoneActive ? 'active' : ''}`}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDropzoneActive(true);
                      }}
                      onDragLeave={() => setDropzoneActive(false)}
                      onDrop={async (e) => {
                        e.preventDefault();
                        setDropzoneActive(false);
                        const entries = await extractFilesFromDataTransfer(e.dataTransfer);
                        await sendFilesToPeer(selectedPeer, entries);
                      }}
                    >
                      <div className="dropzone-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <FileUp size={15} />
                          <span>{t.pickFilesBtn}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => folderInputRef.current?.click()}
                        >
                          <FolderUp size={15} />
                          <span>{t.pickFolderBtn}</span>
                        </button>
                      </div>
                      <div className="dropzone-hint">{t.dropHint}</div>
                      <div className="crypto-tag">
                        <ShieldCheck size={12} />
                        <span>{t.encryptedBadge}</span>
                      </div>
                    </div>

                    <form className="text-beam-form" onSubmit={handleSendText}>
                      <textarea
                        className="text-beam-area"
                        rows={1}
                        value={textDraft}
                        onChange={(e) => setTextDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSendText(e);
                          }
                        }}
                        placeholder={t.textBeamPlaceholder}
                      />
                      <button
                        type="submit"
                        className="btn-primary"
                        style={{ height: 'auto', minHeight: 44 }}
                        disabled={!textDraft.trim()}
                      >
                        <Send size={14} />
                        <span>{t.sendTextBtn}</span>
                      </button>
                    </form>

                    <div
                      className="toggle-line"
                      onClick={() =>
                        setAutoAcceptPeers((prev) => ({
                          ...prev,
                          [selectedPeer.peerId]: !prev[selectedPeer.peerId]
                        }))
                      }
                    >
                      <span>{t.autoAcceptLabel}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(autoAcceptPeers[selectedPeer.peerId])}
                        className={`switch-track ${autoAcceptPeers[selectedPeer.peerId] ? 'on' : ''}`}
                      >
                        <span className="switch-thumb" />
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="empty-state">
                    <div style={{ fontWeight: 700, color: 'var(--ink)', fontSize: '0.94rem', marginBottom: 4 }}>
                      {t.noPeerSelectedTitle}
                    </div>
                    <div>{t.noPeerSelectedSub}</div>
                  </div>
                )}

                {/* Throughput Sparkline */}
                {sparklinePath.peak > 0 && (
                  <div className="spark-strip">
                    <div style={{ fontSize: '0.72rem', color: 'var(--ink-muted)', fontWeight: 600 }}>
                      <div>Peak Speed</div>
                      <div className="tabular" style={{ color: 'var(--accent-bright)', fontSize: '0.88rem', fontWeight: 700 }}>
                        {sparklinePath.peak} Mbps
                      </div>
                    </div>
                    <svg className="spark-svg" viewBox="0 0 180 28" preserveAspectRatio="none">
                      <defs>
                        <linearGradient id="sparkArea" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="rgba(6,182,212,0.34)" />
                          <stop offset="100%" stopColor="rgba(6,182,212,0)" />
                        </linearGradient>
                      </defs>
                      <path d={sparklinePath.area} fill="url(#sparkArea)" />
                      <path d={sparklinePath.line} fill="none" stroke="var(--accent-bright)" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                  </div>
                )}

                {/* Active Stream Feed */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="mini-label">
                    <span>{t.liveTransfersTitle}</span>
                    {transfers.some((x) => x.status === 'completed' || x.status === 'failed' || x.status === 'cancelled') && (
                      <button
                        type="button"
                        className="control-btn"
                        style={{ height: 22, padding: '0 8px', fontSize: '0.67rem' }}
                        onClick={() =>
                          setTransfers((prev) =>
                            prev.filter((x) => x.status === 'sending' || x.status === 'receiving' || x.status === 'waiting-accept' || x.status === 'negotiating')
                          )
                        }
                      >
                        <Trash2 size={11} />
                        <span>{t.clearDone}</span>
                      </button>
                    )}
                  </div>

                  {transfers.length === 0 ? (
                    <div className="empty-state">{t.historyEmpty}</div>
                  ) : (
                    <div className="feed-list">
                      {transfers.map((tr) => {
                        const pct =
                          tr.totalBytes > 0
                            ? Math.min(100, Math.round(((tr.transferredBytes || 0) / tr.totalBytes) * 100))
                            : tr.status === 'completed'
                              ? 100
                              : 0;
                        const isDone = tr.status === 'completed';
                        const isFailed = tr.status === 'failed';
                        const isActive =
                          tr.status === 'sending' ||
                          tr.status === 'receiving' ||
                          tr.status === 'waiting-accept' ||
                          tr.status === 'negotiating';

                        return (
                          <div key={tr.id} className={`tx-card ${isFailed ? 'failed' : ''}`}>
                            <div className="tx-top">
                              <div style={{ minWidth: 0 }}>
                                <div className="tx-title">
                                  {tr.direction === 'sent' ? (
                                    <ArrowUpRight size={14} style={{ color: 'var(--accent-bright)', flexShrink: 0 }} />
                                  ) : (
                                    <ArrowDownLeft size={14} style={{ color: 'var(--emerald)', flexShrink: 0 }} />
                                  )}
                                  <span>{tr.kind === 'text' ? 'Clipboard Beam' : tr.fileName}</span>
                                </div>
                                <div className="tx-meta tabular">
                                  <span>{tr.peerName}</span>
                                  <span>·</span>
                                  <span>{formatBytes(tr.totalBytes)}</span>
                                  <span>·</span>
                                  <span>{transportLabel(tr.transport)}</span>
                                  {isActive && tr.speedBytesPerSec > 0 && (
                                    <>
                                      <span>·</span>
                                      <span>{formatSpeed(tr.speedBytesPerSec)}</span>
                                      <span>·</span>
                                      <span>{formatEta(tr.etaSeconds)}</span>
                                    </>
                                  )}
                                  {isDone && tr.avgSpeedMbps > 0 && (
                                    <>
                                      <span>·</span>
                                      <span>{tr.avgSpeedMbps} Mbps</span>
                                    </>
                                  )}
                                  {tr.hashVerified === true && (
                                    <span className="mini-badge ok">{t.hashVerified}</span>
                                  )}
                                  {isFailed && <span className="mini-badge err">{tr.reason || t.statusFailed}</span>}
                                  {tr.status === 'cancelled' && <span className="mini-badge warn">{t.statusCancelled}</span>}
                                </div>
                              </div>

                              {isActive && (
                                <button
                                  type="button"
                                  className="control-btn"
                                  style={{ height: 26, padding: '0 7px' }}
                                  onClick={() => engineRef.current?.cancelTransfer(tr.id)}
                                >
                                  <X size={13} />
                                </button>
                              )}
                            </div>

                            {tr.kind === 'text' ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <div className="text-bubble">{tr.text}</div>
                                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                  <button
                                    type="button"
                                    className="control-btn"
                                    style={{ height: 28 }}
                                    onClick={() => handleCopy(`txt-${tr.id}`, tr.text)}
                                  >
                                    {copiedKey === `txt-${tr.id}` ? <Check size={13} /> : <Copy size={13} />}
                                    <span>{copiedKey === `txt-${tr.id}` ? t.copied : t.copyTextBtn}</span>
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div className="bar-track">
                                  <div
                                    className={`bar-fill ${isDone ? 'done' : isFailed ? 'failed' : tr.status === 'negotiating' || tr.status === 'waiting-accept' ? 'indeterminate' : ''}`}
                                    style={
                                      tr.status === 'negotiating' || tr.status === 'waiting-accept'
                                        ? undefined
                                        : { width: `${pct}%` }
                                    }
                                  />
                                </div>
                                {tr.status === 'negotiating' && (
                                  <div style={{ fontSize: '0.73rem', color: 'var(--accent-bright)' }}>
                                    {t.statusNegotiating}
                                  </div>
                                )}
                                {tr.status === 'waiting-accept' && (
                                  <div style={{ fontSize: '0.73rem', color: 'var(--amber)' }}>
                                    {t.statusWaitingAccept}
                                  </div>
                                )}
                                {tr.completedFiles?.some((f) => f.url) && (
                                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    {tr.completedFiles.map((f, i) =>
                                      f.url ? (
                                        <a
                                          key={i}
                                          href={f.url}
                                          download={f.name}
                                          className="btn-secondary"
                                          style={{ height: 30, fontSize: '0.75rem', textDecoration: 'none' }}
                                        >
                                          <Download size={13} />
                                          <span>{f.name}</span>
                                        </a>
                                      ) : null
                                    )}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="dock-content">
                {completedHistory.length === 0 ? (
                  <div className="empty-state">{t.historyEmpty}</div>
                ) : (
                  <div className="feed-list" style={{ maxHeight: 520 }}>
                    {completedHistory.map((item) => (
                      <div key={item.id} className="tx-card">
                        <div className="tx-title">
                          {item.direction === 'sent' ? (
                            <ArrowUpRight size={14} style={{ color: 'var(--accent-bright)' }} />
                          ) : (
                            <ArrowDownLeft size={14} style={{ color: 'var(--emerald)' }} />
                          )}
                          <span>{item.kind === 'text' ? 'Clipboard Beam' : item.fileName}</span>
                        </div>
                        <div className="tx-meta tabular">
                          <span>{item.peerName}</span>
                          <span>·</span>
                          <span>{t.filesCount(item.fileCount || 1)}</span>
                          <span>·</span>
                          <span>{formatBytes(item.totalBytes || 0)}</span>
                          <span>·</span>
                          <span>{transportLabel(item.transport)}</span>
                          {item.avgSpeedMbps > 0 && (
                            <>
                              <span>·</span>
                              <span>{item.avgSpeedMbps} Mbps</span>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </aside>
        </main>

        {/* Branded Production Credits Footer */}
        <footer className="spotlight-surface studio-footer reveal-4" {...spotlight}>
          <div className="credit-brand">
            <img src="/ppm-logo.png" alt="Prime & Pixel Media Logo" className="credit-logo" />
            <div className="credit-line">
              <div className="credit-item">
                <span className="credit-key">{t.designByLabel}</span>
                <span className="credit-val">{t.designerName}</span>
              </div>
              <span className="credit-divider" aria-hidden="true" />
              <div className="credit-item">
                <span className="credit-key">{t.productionLabel}</span>
                <span className="credit-val">{t.productionName}</span>
              </div>
            </div>
          </div>

          <div className="crypto-tag">
            <ShieldCheck size={12} />
            <span>VayuDrop v2.0 · Zero-Knowledge P2P</span>
          </div>
        </footer>
      </div>

      {/* Incoming Offer Modal */}
      {incomingOffer && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: '1.1rem', fontFamily: 'var(--font-display)' }}>
                {t.incomingTitle}
              </h2>
              <span className="mini-badge ok">{transportLabel(incomingOffer.transport)}</span>
            </div>
            <div style={{ fontSize: '0.88rem', color: 'var(--ink-secondary)' }}>
              <strong>{incomingOffer.peerName}</strong> · {t.filesCount(incomingOffer.files.length)} ·{' '}
              <span className="tabular">{formatBytes(incomingOffer.totalBytes)}</span>
            </div>
            <div
              style={{
                maxHeight: 140,
                overflowY: 'auto',
                padding: 10,
                borderRadius: 12,
                background: 'var(--surface-muted)',
                border: '1px solid var(--hairline)',
                fontSize: '0.8rem'
              }}
            >
              {incomingOffer.files.map((f, idx) => (
                <div
                  key={idx}
                  style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '2px 0' }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {f.relativePath || f.name}
                  </span>
                  <span className="tabular" style={{ color: 'var(--ink-muted)', flexShrink: 0 }}>
                    {formatBytes(f.size)}
                  </span>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => engineRef.current?.declineIncoming(incomingOffer.id)}
              >
                {t.declineBtn}
              </button>
              {typeof window.showSaveFilePicker === 'function' && incomingOffer.files.length === 1 && (
                <button type="button" className="btn-secondary" onClick={() => handleAcceptOffer(true)}>
                  <HardDriveDownload size={15} />
                  <span>{t.streamDiskBtn}</span>
                </button>
              )}
              <button type="button" className="btn-primary" onClick={() => handleAcceptOffer(false)}>
                <Download size={15} />
                <span>{t.acceptBtn}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* QR Pairing Modal */}
      {qrOpen && (
        <div className="modal-backdrop" onClick={() => setQrOpen(false)} role="dialog" aria-modal="true">
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h2 style={{ margin: 0, fontSize: '1.08rem', fontFamily: 'var(--font-display)' }}>
                {t.showQr} · <span className="tabular">{formatPinDisplay(myPin)}</span>
              </h2>
              <button type="button" className="control-btn" onClick={() => setQrOpen(false)}>
                <X size={15} />
              </button>
            </div>
            {qrDataUrl && (
              <div className="qr-wrap">
                <img src={qrDataUrl} alt="Pair QR Code" />
              </div>
            )}
            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--ink-secondary)', textAlign: 'center', lineHeight: 1.5 }}>
              {t.scanNote}
            </p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
              <button type="button" className="btn-primary" onClick={() => handleCopy('modal-link', pairLink)}>
                {copiedKey === 'modal-link' ? <Check size={15} /> : <Copy size={15} />}
                <span>{copiedKey === 'modal-link' ? t.copied : t.copyLink}</span>
              </button>
              <button type="button" className="btn-secondary" onClick={() => setQrOpen(false)}>
                {t.close}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tactile Toast Notifications */}
      <div className="toast-stack" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.tone}`}>
            {toast.tone === 'ok' ? (
              <CheckCircle2 size={15} style={{ color: 'var(--emerald)', flexShrink: 0 }} />
            ) : toast.tone === 'err' ? (
              <AlertCircle size={15} style={{ color: 'var(--danger)', flexShrink: 0 }} />
            ) : (
              <Zap size={15} style={{ color: 'var(--accent-bright)', flexShrink: 0 }} />
            )}
            <span>{toast.text}</span>
          </div>
        ))}
      </div>
    </>
  );
}
