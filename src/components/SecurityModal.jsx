import React, { useState } from 'react';
import {
  ShieldCheck,
  X,
  RefreshCw,
  CheckCircle2,
  Lock,
  Server,
  Volume2
} from 'lucide-react';
import { hasRtpScriptTransform } from '../utils/crypto.js';
import { previewRingtone } from '../utils/sound.js';

export default function SecurityModal({
  t,
  open,
  onClose,
  peer,
  safety,
  isVerified,
  onToggleVerified,
  onRotateKeys,
  transportLabel,
  turnConfig,
  onSaveTurn
}) {
  const [rotating, setRotating] = useState(false);
  const [turnUrl, setTurnUrl] = useState(turnConfig?.urls || '');
  const [turnUser, setTurnUser] = useState(turnConfig?.username || '');
  const [turnPass, setTurnPass] = useState(turnConfig?.credential || '');

  if (!open) return null;

  const canFrame = Boolean(hasRtpScriptTransform() && (!safety || safety.peerHasFrameTransform));

  const handleRotate = async () => {
    if (!onRotateKeys) return;
    setRotating(true);
    try {
      await onRotateKeys();
    } finally {
      setRotating(false);
    }
  };

  const handleTurnSubmit = (e) => {
    e.preventDefault();
    if (!turnUrl.trim()) {
      onSaveTurn(null);
      return;
    }
    onSaveTurn({
      urls: turnUrl.trim(),
      username: turnUser.trim(),
      credential: turnPass
    });
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card security-modal" onClick={(e) => e.stopPropagation()}>
        <div className="sec-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={19} style={{ color: 'var(--emerald)' }} />
            <h2 style={{ margin: 0, fontSize: '1.08rem', fontFamily: 'var(--font-display)' }}>
              {t.secTitle}
            </h2>
          </div>
          <button type="button" className="control-btn" onClick={onClose} style={{ height: 30, padding: '0 8px' }}>
            <X size={15} />
          </button>
        </div>

        {peer && safety && (
          <div className="sec-block">
            <div className="sec-row-between">
              <span className="sec-peer-name">{peer.name}</span>
              <span className="mini-badge ok">
                <Lock size={11} /> #{safety.keyId} · {t.secEpochLabel} {safety.epoch}
              </span>
            </div>

            <div className="sec-codes-grid">
              <div className="sec-code-card">
                <div className="sec-label">{t.secEmojiMatch}</div>
                <div className="sec-emojis">{safety.emojis}</div>
              </div>
              <div className="sec-code-card">
                <div className="sec-label">{t.secSafetyCode}</div>
                <div className="sec-numeric tabular">{safety.numericCode}</div>
              </div>
            </div>

            <p className="sec-help">{t.secHelp}</p>

            <div className="sec-layers">
              <div className="sec-layer-row">
                <span>{t.secChatLayer}</span>
                <span className="mini-badge ok">ECDH P-256 + AES-256-GCM</span>
              </div>
              <div className="sec-layer-row">
                <span>{t.secMediaLayer}</span>
                <span className="mini-badge ok">
                  {canFrame ? 'DTLS-SRTP + AES-256 Frame E2E' : 'DTLS-SRTP P2P E2E'}
                </span>
              </div>
              <div className="sec-layer-row">
                <span>Route</span>
                <span className="tabular" style={{ fontSize: '0.74rem', color: 'var(--ink-secondary)' }}>
                  {transportLabel}
                </span>
              </div>
            </div>

            <div className="sec-actions">
              <button
                type="button"
                className={isVerified ? 'btn-secondary' : 'btn-primary'}
                onClick={onToggleVerified}
              >
                <CheckCircle2 size={15} style={isVerified ? { color: 'var(--emerald)' } : undefined} />
                <span>{isVerified ? t.secMarkedVerified : t.secMarkVerified}</span>
              </button>

              <button
                type="button"
                className="btn-secondary"
                onClick={handleRotate}
                disabled={rotating}
              >
                <RefreshCw size={14} className={rotating ? 'spin-icon' : ''} />
                <span>{rotating ? t.secRotating : t.secRotateKeys}</span>
              </button>
            </div>
          </div>
        )}

        <form className="sec-block" onSubmit={handleTurnSubmit}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontWeight: 700, fontSize: '0.84rem' }}>
            <Server size={15} style={{ color: 'var(--accent-bright)' }} />
            <span>{t.secTurnTitle}</span>
          </div>
          <p className="sec-help" style={{ marginTop: 2 }}>{t.secTurnHint}</p>
          <input
            className="field-input"
            type="text"
            value={turnUrl}
            onChange={(e) => setTurnUrl(e.target.value)}
            placeholder={t.secTurnUrl}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <input
              className="field-input"
              type="text"
              value={turnUser}
              onChange={(e) => setTurnUser(e.target.value)}
              placeholder={t.secTurnUser}
            />
            <input
              className="field-input"
              type="password"
              value={turnPass}
              onChange={(e) => setTurnPass(e.target.value)}
              placeholder={t.secTurnPass}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-secondary"
              style={{ height: 34, fontSize: '0.78rem' }}
              onClick={() => previewRingtone()}
            >
              <Volume2 size={14} />
              <span>{t.secPreviewRing}</span>
            </button>
            <div style={{ display: 'flex', gap: 8 }}>
              {turnConfig?.urls && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setTurnUrl('');
                    setTurnUser('');
                    setTurnPass('');
                    onSaveTurn(null);
                  }}
                >
                  {t.secTurnClear}
                </button>
              )}
              <button type="submit" className="btn-primary">
                {t.secTurnSave}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
