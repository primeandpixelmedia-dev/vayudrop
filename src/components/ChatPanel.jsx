import React, { useEffect, useRef, useState } from 'react';
import {
  Send,
  Lock,
  Flame,
  Paperclip,
  Copy,
  Check,
  CheckCheck,
  Clock
} from 'lucide-react';

function renderMessageWithLinks(text) {
  const urlRegex = /(https?:\/\/[^\s<]+)/g;
  const parts = String(text || '').split(urlRegex);
  return parts.map((part, idx) => {
    if (/^https?:\/\/[^\s<]+$/.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="chat-link"
        >
          {part}
        </a>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export default function ChatPanel({
  t,
  peer,
  messages,
  peerTyping,
  ttlMs,
  onChangeTtl,
  onSendMessage,
  onTyping,
  onBurnChat,
  onAttachFile,
  onOpenSecurity
}) {
  const [draft, setDraft] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const listEndRef = useRef(null);
  const typingTimerRef = useRef(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, peerTyping]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!draft.trim()) return;
    onSendMessage(draft);
    setDraft('');
    clearTimeout(typingTimerRef.current);
    onTyping(false);
  };

  const handleDraftChange = (e) => {
    const val = e.target.value;
    setDraft(val);
    onTyping(Boolean(val.trim()));
    clearTimeout(typingTimerRef.current);
    typingTimerRef.current = setTimeout(() => onTyping(false), 1800);
  };

  const copyMsg = async (id, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 1400);
    } catch {
      // ignore
    }
  };

  const ttlOptions = [
    { value: 0, label: t.chatTtlOff },
    { value: 60 * 1000, label: t.chatTtl1m },
    { value: 5 * 60 * 1000, label: t.chatTtl5m },
    { value: 60 * 60 * 1000, label: t.chatTtl1h }
  ];

  return (
    <div className="chat-panel">
      {/* Compact E2E Controls Bar */}
      <div className="chat-toolbar">
        <button type="button" className="chat-lock-pill" onClick={onOpenSecurity}>
          <Lock size={12} />
          <span>{t.chatEncryptedNotice}</span>
        </button>

        <div className="chat-toolbar-right">
          <label className="ttl-select-wrap" title={t.chatDisappearLabel}>
            <Clock size={12} />
            <select
              className="ttl-select"
              value={ttlMs}
              onChange={(e) => onChangeTtl(Number(e.target.value))}
              aria-label={t.chatDisappearLabel}
            >
              {ttlOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="burn-btn"
            onClick={onBurnChat}
            disabled={messages.length === 0}
            title={t.chatBurnBtn}
          >
            <Flame size={13} />
            <span>{t.chatBurnBtn}</span>
          </button>
        </div>
      </div>

      {/* Messages Stream */}
      <div className="chat-messages">
        {messages.length === 0 ? (
          <div className="chat-empty">
            <div className="chat-empty-icon">
              <Lock size={20} />
            </div>
            <div className="chat-empty-title">{t.chatEmptyTitle}</div>
            <div className="chat-empty-sub">{t.chatEmptySub}</div>
          </div>
        ) : (
          messages.map((msg) => {
            const isSelf = msg.direction === 'sent';
            const remainingSec = msg.expiresAt ? Math.max(0, Math.ceil((msg.expiresAt - Date.now()) / 1000)) : 0;
            return (
              <div key={msg.id} className={`chat-row ${isSelf ? 'self' : 'peer'}`}>
                <div className={`chat-bubble ${isSelf ? 'self' : 'peer'}`}>
                  <div className="chat-text">{renderMessageWithLinks(msg.text)}</div>
                  <div className="chat-meta tabular">
                    <Lock size={10} />
                    <span>{formatTime(msg.sentAt)}</span>
                    {msg.expiresAt > 0 && (
                      <span className="chat-ttl-tag">
                        <Clock size={9} /> {remainingSec > 60 ? `${Math.ceil(remainingSec / 60)}m` : `${remainingSec}s`}
                      </span>
                    )}
                    {isSelf && (
                      <span className={`receipt ${msg.read ? 'read' : ''}`}>
                        {msg.read ? <CheckCheck size={12} /> : <Check size={12} />}
                      </span>
                    )}
                    <button
                      type="button"
                      className="chat-copy-mini"
                      onClick={() => copyMsg(msg.id, msg.text)}
                      title={t.copyTextBtn}
                    >
                      {copiedId === msg.id ? <Check size={11} /> : <Copy size={11} />}
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}

        {peerTyping && (
          <div className="chat-row peer">
            <div className="typing-chip">
              <span>{peer?.name?.split(' ')[0] || 'Peer'}</span> {t.chatTyping}
              <span className="typing-dots">
                <i />
                <i />
                <i />
              </span>
            </div>
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {/* Compose Bar */}
      <form className="chat-compose" onSubmit={handleSubmit}>
        <button
          type="button"
          className="control-btn chat-attach-btn"
          onClick={onAttachFile}
          title={t.chatAttachFile}
          aria-label={t.chatAttachFile}
        >
          <Paperclip size={16} />
        </button>
        <textarea
          className="chat-input"
          rows={1}
          value={draft}
          onChange={handleDraftChange}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSubmit(e);
            }
          }}
          placeholder={t.chatPlaceholder}
        />
        <button
          type="submit"
          className="btn-primary chat-send-btn"
          disabled={!draft.trim()}
          aria-label={t.chatSendBtn}
        >
          <Send size={15} />
          <span>{t.chatSendBtn}</span>
        </button>
      </form>
    </div>
  );
}
