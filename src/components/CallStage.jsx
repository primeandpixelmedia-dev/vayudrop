import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  MonitorUp,
  MonitorOff,
  PhoneOff,
  Phone,
  Maximize2,
  RefreshCw,
  ShieldCheck,
  PictureInPicture2,
  MessageSquare,
  FileUp,
  FolderUp,
  X,
  Download,
  ArrowUpRight,
  ArrowDownLeft
} from 'lucide-react';
import ChatPanel from './ChatPanel.jsx';
import { formatBytes, formatEta, formatSpeed } from '../utils/device.js';
import { extractFilesFromDataTransfer } from '../utils/files.js';

function formatCallDuration(startedAt) {
  if (!startedAt) return '00:00';
  const total = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function clampAspect(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return 16 / 9;
  return Math.max(0.5, Math.min(1.95, raw));
}

export default function CallStage({
  t,
  call,
  safetyKeyId,
  stats,
  minimized,
  onToggleMinimize,
  onToggleMic,
  onToggleCamera,
  onToggleScreen,
  onSwitchCamera,
  onChangeQuality,
  onAcceptAudio,
  onAcceptVideo,
  onDecline,
  onEnd,
  onOpenSecurity,
  // In-call Chat & Files props
  peer,
  messages,
  unreadCount,
  peerTyping,
  ttlMs,
  onChangeTtl,
  onSendMessage,
  onTyping,
  onBurnChat,
  onClearUnread,
  onPickFiles,
  onPickFolder,
  onDropEntries,
  peerTransfers,
  onCancelTransfer
}) {
  const remoteVideoRef = useRef(null);
  const localVideoRef = useRef(null);
  const containerRef = useRef(null);
  const [elapsed, setElapsed] = useState('00:00');
  const [audioLevel, setAudioLevel] = useState(0);
  const [sideDrawer, setSideDrawer] = useState(null); // null | 'chat' | 'files'
  const [dragActive, setDragActive] = useState(false);

  // Dynamic orientation-matched aspect ratios (never crops portrait phones sideways!)
  const [localAspect, setLocalAspect] = useState(() =>
    typeof window !== 'undefined' && window.innerHeight > window.innerWidth ? 9 / 16 : 16 / 9
  );
  const [remoteAspect, setRemoteAspect] = useState(16 / 9);

  // Bind remote video stream cleanly (refreshes whenever remoteStreamVersion bumps!)
  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el || !call?.remoteStream) return;
    if (el.srcObject !== call.remoteStream) {
      el.srcObject = call.remoteStream;
    }
    el.play?.().catch(() => {});
  }, [call?.remoteStream, call?.remoteStreamVersion, minimized, call?.state]);

  // Bind local video/screen stream cleanly
  useEffect(() => {
    const el = localVideoRef.current;
    const src = call?.screenSharing && call?.screenStream ? call.screenStream : call?.localStream;
    if (!el || !src) return;
    if (el.srcObject !== src) {
      el.srcObject = src;
    }
    el.play?.().catch(() => {});

    // Read immediate track settings as initial aspect hint
    const vTrack = src.getVideoTracks()[0];
    if (vTrack?.getSettings) {
      const st = vTrack.getSettings();
      if (st.width && st.height) {
        setLocalAspect(clampAspect(st.width / st.height));
      }
    }
  }, [call?.localStream, call?.screenStream, call?.screenSharing, call?.camOff, call?.state, minimized]);

  // Call duration clock
  useEffect(() => {
    if (!call || call.state === 'ringing' || call.state === 'calling' || call.state === 'remote-ringing') {
      setElapsed('00:00');
      return;
    }
    const tick = () => setElapsed(formatCallDuration(call.startedAt));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [call?.startedAt, call?.state]);

  // Clear unread when opening in-call Chat drawer
  useEffect(() => {
    if (sideDrawer === 'chat' && unreadCount > 0) {
      onClearUnread?.();
    }
  }, [sideDrawer, unreadCount, onClearUnread]);

  // Close drawer when call ends
  useEffect(() => {
    if (!call) setSideDrawer(null);
  }, [call]);

  // Live audio level visualizer
  useEffect(() => {
    const stream = call?.remoteStream?.getAudioTracks().length ? call.remoteStream : call?.localStream;
    if (!call || !stream || !stream.getAudioTracks().length || typeof AudioContext === 'undefined') {
      setAudioLevel(0);
      return;
    }
    let ctx;
    let rafId;
    try {
      ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      const src = ctx.createMediaStreamSource(stream);
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const loop = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        setAudioLevel(Math.min(1, sum / (data.length * 140)));
        rafId = requestAnimationFrame(loop);
      };
      loop();
    } catch {}
    return () => {
      cancelAnimationFrame(rafId);
      ctx?.close?.().catch(() => {});
    };
  }, [call?.callId, call?.remoteStream, call?.localStream]);

  if (!call) return null;

  const isIncomingRing = call.state === 'ringing';
  const isOutgoingWait = call.state === 'calling' || call.state === 'remote-ringing';
  const hasRemoteVideo = Boolean(call.remoteStream?.getVideoTracks().length);
  const showLocalPreview = Boolean(
    (!call.camOff && call.localStream?.getVideoTracks().length) || call.screenSharing
  );

  const activeFileCount = (peerTransfers || []).filter(
    (x) => x.status === 'sending' || x.status === 'receiving' || x.status === 'waiting-accept' || x.status === 'negotiating'
  ).length;

  const statusText =
    call.state === 'calling'
      ? t.callCalling
      : call.state === 'remote-ringing'
        ? t.callRinging
        : call.state === 'connecting'
          ? t.callConnecting
          : elapsed;

  // Incoming Call Ringing Card
  if (isIncomingRing) {
    const title =
      call.mode === 'screen'
        ? t.callIncomingScreen
        : call.mode === 'audio'
          ? t.callIncomingAudio
          : t.callIncomingVideo;
    return (
      <div className="modal-backdrop" role="dialog" aria-modal="true">
        <div className="modal-card ring-card">
          <div className="ring-avatar-wrap">
            <span className="ring-wave" />
            <span className="ring-wave w2" />
            <div className="ring-avatar-core">
              {call.mode === 'screen' ? (
                <MonitorUp size={28} />
              ) : call.mode === 'video' ? (
                <Video size={28} />
              ) : (
                <Phone size={28} />
              )}
            </div>
          </div>

          <div style={{ textAlign: 'center' }}>
            <h2 className="ring-title">{call.peerName || 'Remote Device'}</h2>
            <div className="ring-sub">{title}</div>
          </div>

          <button type="button" className="call-e2e-chip" onClick={onOpenSecurity}>
            <ShieldCheck size={13} />
            <span>
              {call.e2eLabel}
              {safetyKeyId ? ` · #${safetyKeyId}` : ''}
            </span>
          </button>

          <div className="ring-actions">
            <button type="button" className="call-btn end" onClick={onDecline}>
              <PhoneOff size={18} />
              <span>{t.declineBtn}</span>
            </button>
            <button type="button" className="call-btn accept-audio" onClick={onAcceptAudio}>
              <Phone size={18} />
              <span>{t.callAcceptAudio}</span>
            </button>
            {(call.mode === 'video' || call.mode === 'screen') && (
              <button type="button" className="call-btn accept-video" onClick={onAcceptVideo}>
                <Video size={18} />
                <span>{t.callAcceptVideo}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const handleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else el.requestFullscreen?.().catch(() => {});
  };

  // Minimized Floating PiP Widget
  if (minimized) {
    return (
      <div className="call-pip-dock" ref={containerRef}>
        <div className="call-pip-preview" onClick={onToggleMinimize}>
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className="call-pip-video"
            style={{
              opacity: hasRemoteVideo ? 1 : 0,
              objectFit: call.remoteScreenSharing ? 'contain' : 'cover'
            }}
          />
          {!hasRemoteVideo && (
            <div className="call-pip-avatar">
              <Phone size={20} />
            </div>
          )}
          <div className="call-pip-meta">
            <span className="call-pip-name">{call.peerName}</span>
            <span className="tabular call-pip-time">{statusText}</span>
          </div>
        </div>

        <div className="call-pip-controls">
          <button
            type="button"
            className={`call-icon-mini ${call.micMuted ? 'off' : ''}`}
            onClick={onToggleMic}
            title={call.micMuted ? t.callUnmute : t.callMute}
          >
            {call.micMuted ? <MicOff size={15} /> : <Mic size={15} />}
          </button>
          <button
            type="button"
            className="call-icon-mini"
            onClick={() => {
              onToggleMinimize();
              setSideDrawer('chat');
            }}
            title={t.callChatBtn}
          >
            <MessageSquare size={15} />
          </button>
          <button type="button" className="call-icon-mini" onClick={onToggleMinimize} title={t.callExpand}>
            <Maximize2 size={15} />
          </button>
          <button type="button" className="call-icon-mini end" onClick={onEnd} title={t.callEnd}>
            <PhoneOff size={15} />
          </button>
        </div>
      </div>
    );
  }

  // Self-PiP dynamic sizing based on natural orientation (portrait mobile vs landscape laptop!)
  const isLocalPortrait = localAspect < 0.9;
  const selfPipStyle = {
    aspectRatio: `${localAspect}`,
    width: isLocalPortrait ? 'min(118px, 26vw)' : 'min(220px, 34%)',
    maxHeight: isLocalPortrait ? '210px' : '160px'
  };

  return (
    <div className="call-overlay-backdrop">
      <div
        className={`call-stage-card ${sideDrawer ? 'with-drawer' : ''} ${dragActive ? 'drag-over-call' : ''}`}
        ref={containerRef}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragActive(false);
        }}
        onDrop={async (e) => {
          e.preventDefault();
          setDragActive(false);
          const entries = await extractFilesFromDataTransfer(e.dataTransfer);
          if (entries.length) {
            setSideDrawer('files');
            await onDropEntries?.(entries);
          }
        }}
      >
        {/* Stage Header */}
        <div className="call-stage-header">
          <div className="call-header-left">
            <span className={`live-dot ${isOutgoingWait ? 'ringing-dot' : ''}`} style={{ color: isOutgoingWait ? 'var(--amber)' : 'var(--emerald)' }} />
            <div>
              <div className="call-peer-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>{call.peerName || 'Remote Device'}</span>
                {call.remoteScreenSharing && (
                  <span className="presenting-pill">{t.callPresenting}</span>
                )}
              </div>
              <div className="call-peer-sub tabular">
                {statusText}
                {stats?.rttMs !== null && stats?.rttMs !== undefined ? ` · ${stats.rttMs} ms` : ''}
                {stats?.width ? ` · ${stats.width}×${stats.height}` : ''}
                {stats?.fps ? ` · ${stats.fps} fps` : ''}
                {stats?.kbps ? ` · ${stats.kbps} kbps` : ''}
              </div>
            </div>
          </div>

          <div className="call-header-right">
            {/* HD Video Quality Picker */}
            <select
              className="quality-select"
              value={call.quality || 'hd1080'}
              onChange={(e) => onChangeQuality?.(e.target.value)}
              aria-label={t.callQualityLabel}
              title={t.callQualityLabel}
            >
              <option value="hd1080">{t.qHd1080}</option>
              <option value="auto">{t.qAuto}</option>
              <option value="smooth60">{t.qSmooth60}</option>
              <option value="saver">{t.qSaver}</option>
            </select>

            <button type="button" className="call-e2e-chip" onClick={onOpenSecurity}>
              <ShieldCheck size={13} />
              <span className="hide-xs">
                {call.e2eLabel}
                {safetyKeyId ? ` · #${safetyKeyId}` : ''}
              </span>
            </button>

            <button type="button" className="control-btn call-hdr-btn" onClick={onToggleMinimize} title={t.callMinimize}>
              <PictureInPicture2 size={15} />
            </button>

            <button type="button" className="control-btn call-hdr-btn" onClick={handleFullscreen} title={t.callFullscreen}>
              <Maximize2 size={15} />
            </button>
          </div>
        </div>

        {/* Body: Video Area + Optional In-Call Slide-Over Chat/Files Drawer */}
        <div className="call-body-split">
          <div className="call-media-area">
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className="call-remote-video"
              style={{
                opacity: hasRemoteVideo ? 1 : 0,
                objectFit: 'contain'
              }}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth && v.videoHeight) setRemoteAspect(clampAspect(v.videoWidth / v.videoHeight));
              }}
              onResize={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth && v.videoHeight) setRemoteAspect(clampAspect(v.videoWidth / v.videoHeight));
              }}
            />

            {!hasRemoteVideo && (
              <div className="call-audio-canvas">
                <div
                  className={`voice-orb ${isOutgoingWait ? 'calling-orb' : ''}`}
                  style={{
                    transform: isOutgoingWait ? undefined : `scale(${1 + audioLevel * 0.28})`,
                    boxShadow: isOutgoingWait
                      ? undefined
                      : `0 0 0 ${14 + audioLevel * 28}px rgba(6, 182, 212, ${0.14 + audioLevel * 0.16})`
                  }}
                >
                  <span className="voice-initials">{(call.peerName || 'P').slice(0, 2).toUpperCase()}</span>
                </div>
                <div className="voice-name">{call.peerName}</div>
                <div className="voice-status">{isOutgoingWait ? statusText : `${call.e2eLabel} · ${elapsed}`}</div>
              </div>
            )}

            {showLocalPreview && (
              <div className="call-self-pip" style={selfPipStyle}>
                <video
                  ref={localVideoRef}
                  autoPlay
                  muted
                  playsInline
                  className={`call-self-video ${call.screenSharing || call.facingMode === 'environment' ? '' : 'mirrored'}`}
                  style={{ objectFit: call.screenSharing ? 'contain' : 'cover' }}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    if (v.videoWidth && v.videoHeight) setLocalAspect(clampAspect(v.videoWidth / v.videoHeight));
                  }}
                  onResize={(e) => {
                    const v = e.currentTarget;
                    if (v.videoWidth && v.videoHeight) setLocalAspect(clampAspect(v.videoWidth / v.videoHeight));
                  }}
                />
                {call.screenSharing && <span className="self-pip-tag">Sharing</span>}
              </div>
            )}

            {dragActive && (
              <div className="call-drop-banner">
                <FileUp size={22} />
                <span>{t.callDropHint}</span>
              </div>
            )}
          </div>

          {/* In-Call Side Drawer for Chat & File Sharing */}
          {sideDrawer && (
            <div className="call-side-drawer">
              <div className="call-drawer-head">
                <div className="call-drawer-tabs">
                  <button
                    type="button"
                    className={`call-dtab ${sideDrawer === 'chat' ? 'active' : ''}`}
                    onClick={() => setSideDrawer('chat')}
                  >
                    <MessageSquare size={14} />
                    <span>{t.callChatBtn}</span>
                    {unreadCount > 0 && sideDrawer !== 'chat' && <span className="tab-dot">{unreadCount}</span>}
                  </button>
                  <button
                    type="button"
                    className={`call-dtab ${sideDrawer === 'files' ? 'active' : ''}`}
                    onClick={() => setSideDrawer('files')}
                  >
                    <FileUp size={14} />
                    <span>{t.callFilesBtn}</span>
                    {activeFileCount > 0 && <span className="tab-dot">{activeFileCount}</span>}
                  </button>
                </div>
                <button
                  type="button"
                  className="control-btn call-hdr-btn"
                  onClick={() => setSideDrawer(null)}
                  aria-label="Close drawer"
                >
                  <X size={14} />
                </button>
              </div>

              {sideDrawer === 'chat' ? (
                <ChatPanel
                  t={t}
                  peer={peer}
                  messages={messages || []}
                  peerTyping={Boolean(peerTyping)}
                  ttlMs={ttlMs}
                  onChangeTtl={onChangeTtl}
                  onSendMessage={onSendMessage}
                  onTyping={onTyping}
                  onBurnChat={onBurnChat}
                  onAttachFile={() => {
                    setSideDrawer('files');
                    onPickFiles?.();
                  }}
                  onOpenSecurity={onOpenSecurity}
                />
              ) : (
                <div className="call-files-body">
                  <div className="call-files-actions">
                    <button type="button" className="btn-primary" onClick={onPickFiles}>
                      <FileUp size={15} />
                      <span>{t.pickFilesBtn}</span>
                    </button>
                    <button type="button" className="btn-secondary" onClick={onPickFolder}>
                      <FolderUp size={15} />
                      <span>{t.pickFolderBtn}</span>
                    </button>
                  </div>

                  <div className="sec-help" style={{ textAlign: 'center' }}>{t.callDropHint}</div>

                  <div className="feed-list" style={{ flex: 1, maxHeight: 'none' }}>
                    {(!peerTransfers || peerTransfers.length === 0) ? (
                      <div className="empty-state">{t.historyEmpty}</div>
                    ) : (
                      peerTransfers.map((tr) => {
                        const pct =
                          tr.totalBytes > 0
                            ? Math.min(100, Math.round(((tr.transferredBytes || 0) / tr.totalBytes) * 100))
                            : tr.status === 'completed'
                              ? 100
                              : 0;
                        const isDone = tr.status === 'completed';
                        const isActive =
                          tr.status === 'sending' ||
                          tr.status === 'receiving' ||
                          tr.status === 'waiting-accept' ||
                          tr.status === 'negotiating';
                        return (
                          <div key={tr.id} className="tx-card">
                            <div className="tx-top">
                              <div style={{ minWidth: 0 }}>
                                <div className="tx-title">
                                  {tr.direction === 'sent' ? (
                                    <ArrowUpRight size={13} style={{ color: 'var(--accent-bright)' }} />
                                  ) : (
                                    <ArrowDownLeft size={13} style={{ color: 'var(--emerald)' }} />
                                  )}
                                  <span>{tr.fileName}</span>
                                </div>
                                <div className="tx-meta tabular">
                                  <span>{formatBytes(tr.totalBytes)}</span>
                                  {isActive && tr.speedBytesPerSec > 0 && (
                                    <>
                                      <span>·</span>
                                      <span>{formatSpeed(tr.speedBytesPerSec)}</span>
                                      <span>·</span>
                                      <span>{formatEta(tr.etaSeconds)}</span>
                                    </>
                                  )}
                                  {isDone && tr.avgSpeedMbps > 0 && <span>· {tr.avgSpeedMbps} Mbps</span>}
                                </div>
                              </div>
                              {isActive && (
                                <button type="button" className="control-btn" style={{ height: 24, padding: '0 6px' }} onClick={() => onCancelTransfer?.(tr.id)}>
                                  <X size={12} />
                                </button>
                              )}
                            </div>
                            <div className="bar-track">
                              <div
                                className={`bar-fill ${isDone ? 'done' : ''}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            {tr.completedFiles?.some((f) => f.url) && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                                {tr.completedFiles.map((f, idx) =>
                                  f.url ? (
                                    <a key={idx} href={f.url} download={f.name} className="btn-secondary" style={{ height: 28, fontSize: '0.73rem', textDecoration: 'none' }}>
                                      <Download size={12} />
                                      <span>{f.name}</span>
                                    </a>
                                  ) : null
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Controls Bar with In-Call Chat & Files Buttons! */}
        <div className="call-controls-bar">
          <button type="button" className={`call-ctrl-btn ${call.micMuted ? 'off' : ''}`} onClick={onToggleMic}>
            {call.micMuted ? <MicOff size={18} /> : <Mic size={18} />}
            <span className="hide-xs">{call.micMuted ? t.callUnmute : t.callMute}</span>
          </button>

          <button type="button" className={`call-ctrl-btn ${call.camOff ? 'off' : ''}`} onClick={onToggleCamera}>
            {call.camOff ? <VideoOff size={18} /> : <Video size={18} />}
            <span className="hide-xs">{call.camOff ? t.callCamOn : t.callCamOff}</span>
          </button>

          <button type="button" className={`call-ctrl-btn ${call.screenSharing ? 'active-share' : ''}`} onClick={onToggleScreen}>
            {call.screenSharing ? <MonitorOff size={18} /> : <MonitorUp size={18} />}
            <span className="hide-xs">{call.screenSharing ? t.callStopScreen : t.callShareScreen}</span>
          </button>

          {!call.camOff && !call.screenSharing && (
            <button type="button" className="call-ctrl-btn" onClick={onSwitchCamera} title={t.callSwitchCam}>
              <RefreshCw size={17} />
            </button>
          )}

          <button
            type="button"
            className={`call-ctrl-btn ${sideDrawer === 'chat' ? 'active-drawer' : ''}`}
            onClick={() => setSideDrawer((d) => (d === 'chat' ? null : 'chat'))}
          >
            <MessageSquare size={18} />
            <span className="hide-xs">{t.callChatBtn}</span>
            {unreadCount > 0 && sideDrawer !== 'chat' && <span className="qa-unread">{unreadCount}</span>}
          </button>

          <button
            type="button"
            className={`call-ctrl-btn ${sideDrawer === 'files' ? 'active-drawer' : ''}`}
            onClick={() => setSideDrawer((d) => (d === 'files' ? null : 'files'))}
          >
            <FileUp size={18} />
            <span className="hide-xs">{t.callFilesBtn}</span>
            {activeFileCount > 0 && sideDrawer !== 'files' && <span className="qa-unread">{activeFileCount}</span>}
          </button>

          <button type="button" className="call-ctrl-btn end" onClick={onEnd}>
            <PhoneOff size={18} />
            <span>{t.callEnd}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
