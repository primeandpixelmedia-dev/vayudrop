import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  X,
  Copy,
  Check,
  Share2,
  MessageCircle,
  Link2,
  Sparkles,
  Clock
} from 'lucide-react';

export default function InviteModal({
  t,
  open,
  onClose,
  roomCode,
  recentRooms,
  onSetRoom,
  onCopy
}) {
  const [customDraft, setCustomDraft] = useState(roomCode || '');
  const [qrUrl, setQrUrl] = useState('');
  const [copied, setCopied] = useState(false);

  const inviteLink = roomCode
    ? `${window.location.origin}/?room=${encodeURIComponent(roomCode)}`
    : '';

  useEffect(() => {
    setCustomDraft(roomCode || '');
  }, [roomCode, open]);

  useEffect(() => {
    if (!open || !inviteLink) return;
    QRCode.toDataURL(inviteLink, {
      width: 196,
      margin: 1,
      color: { dark: '#050A13', light: '#FFFFFF' }
    })
      .then(setQrUrl)
      .catch(() => {});
  }, [open, inviteLink]);

  if (!open) return null;

  const handleCopyInvite = async () => {
    if (!inviteLink) return;
    await onCopy(inviteLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleNativeShare = async () => {
    if (!inviteLink) return;
    try {
      await navigator.share({
        title: 'VayuDrop — Encrypted P2P Room',
        text: `Join me on VayuDrop for instant encrypted files, chat, video calls & screen share:`,
        url: inviteLink
      });
    } catch {
      // user dismissed
    }
  };

  const whatsappHref = inviteLink
    ? `https://wa.me/?text=${encodeURIComponent(
        `Join me securely on VayuDrop (no signup, E2E encrypted files, chat & video call):\n${inviteLink}`
      )}`
    : '#';

  const handleCustomSubmit = (e) => {
    e.preventDefault();
    const clean = customDraft
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    if (clean.length >= 3) {
      onSetRoom(clean);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="modal-card invite-modal" onClick={(e) => e.stopPropagation()}>
        <div className="sec-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Sparkles size={18} style={{ color: 'var(--accent-bright)' }} />
            <h2 style={{ margin: 0, fontSize: '1.08rem', fontFamily: 'var(--font-display)' }}>
              {t.inviteTitle}
            </h2>
          </div>
          <button type="button" className="control-btn" onClick={onClose} style={{ height: 30, padding: '0 8px' }}>
            <X size={15} />
          </button>
        </div>

        <p className="sec-help">{t.inviteSub}</p>

        {/* Shareable Permanent Room Link */}
        <div className="invite-link-box">
          <Link2 size={15} style={{ color: 'var(--accent-bright)', flexShrink: 0 }} />
          <span className="invite-link-text tabular">{inviteLink}</span>
          <button type="button" className="btn-primary" style={{ height: 32, padding: '0 12px', fontSize: '0.78rem' }} onClick={handleCopyInvite}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? t.copied : t.copyLink}</span>
          </button>
        </div>

        {/* 1-Tap Share Actions */}
        <div className="invite-share-row">
          <a
            className="btn-secondary whatsapp-btn"
            href={whatsappHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            <MessageCircle size={16} />
            <span>{t.inviteWhatsapp}</span>
          </a>

          {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
            <button type="button" className="btn-secondary" onClick={handleNativeShare}>
              <Share2 size={15} />
              <span>{t.inviteShareNative}</span>
            </button>
          )}
        </div>

        {/* QR Code */}
        {qrUrl && (
          <div className="qr-wrap" style={{ padding: 10 }}>
            <img src={qrUrl} alt="Invite Room QR" style={{ width: 172, height: 172 }} />
          </div>
        )}

        {/* Custom Room Slug */}
        <form onSubmit={handleCustomSubmit} className="inline-form">
          <input
            className="field-input"
            value={customDraft}
            onChange={(e) => setCustomDraft(e.target.value)}
            placeholder={t.meshInputPlaceholder}
            minLength={3}
            maxLength={48}
          />
          <button type="submit" className="btn-secondary" disabled={customDraft.trim().length < 3}>
            {t.inviteUpdateRoom}
          </button>
        </form>

        {/* Recent Saved Rooms */}
        {recentRooms && recentRooms.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="mini-label">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <Clock size={12} /> {t.inviteRecentRooms}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {recentRooms.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`control-btn ${r === roomCode ? 'active-chip' : ''}`}
                  style={{ height: 28, fontSize: '0.74rem' }}
                  onClick={() => onSetRoom(r)}
                >
                  #{r}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
