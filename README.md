<div align="center">
  <img src="./public/ppm-logo.png" alt="Prime & Pixel Media" width="104" height="104" />
  <h1>VayuDrop v3.5</h1>
  <p><strong>Zero-Signup Spatial AirDrop, E2E Encrypted Chat, HD Calls &amp; Screen Share</strong></p>
  <p>
    <a href="https://vayudrop-share.cloud.run"><strong>Live App → vayudrop-share.cloud.run</strong></a>
    &nbsp;·&nbsp;
    <a href="#about-the-creator--mr-deepak-dinesh-kapadnis"><strong>Creator</strong></a>
    &nbsp;·&nbsp;
    <a href="#about-prime--pixel-media"><strong>Prime &amp; Pixel Media</strong></a>
  </p>
</div>

---

**VayuDrop** is a fast, zero-signup, browser-first AirDrop alternative crafted by **Mr. Deepak Dinesh Kapadnis** and produced by **Prime & Pixel Media**. Built for real studio workflows where heavy files, quick messages, screen reviews, and client calls need to happen instantaneously—both on the same local Wi-Fi and across cities—without creating accounts, installing software, or handing plaintext data to a server.

## What's New in v3.5

- **1-Click Invite Friend (`?room=...`):** Send a reusable room link via **Copy Link**, **WhatsApp**, **Native Share**, or **QR Code**—no reading 6-digit PINs over a phone call. Includes custom room slugs, recent rooms history, and automatic `preferredPin` reclaim across brief reconnects.
- **Reliable Web Screen Sharing:** Negotiates **VP8** first when `RTCRtpScriptTransform` frame encryption is active, queues renegotiations cleanly to avoid offer-collision drops, applies `contentHint = 'detail'`, gracefully falls back when system-audio constraints fail, and displays a live **`Presenting Screen`** badge on the receiver side.
- **Selectable HD Call Quality:** Switch mid-call between **`1080p HD`** (`4.5 Mbps` default), **`Auto 720p`** (`2.5 Mbps`), **`720p 60fps`** (`3.5 Mbps`), and **`480p Saver`** (`700 kbps`). Screen sharing automatically maintains sharp resolution at `>= 4.5 Mbps`.
- **Orientation-Matched Video Previews:** Self-video PiP dynamically reads track and frame dimensions (`videoWidth / videoHeight`) so portrait phones stay portrait and laptops stay landscape—while remote streams use `object-fit: contain` so nothing gets cropped.
- **In-Call Chat &amp; File Sharing Drawer:** Open **Chat** or **Files** right inside an active audio/video/screen call (with unread and active-transfer badges), or drag and drop files/folders directly onto the call stage to beam them mid-conversation.
- **Subtle Ringtone &amp; Caller Ringback:** Low-pass-filtered **Dmaj9 marimba** incoming ringtone (with gentle haptic vibrate), instant `call-ringing` acknowledgment showing **`Ringing...`** to the caller with a warm filtered ringback tone, and a **Test Ringtone** button inside Security settings.

## Core Features

- **Nearby Wi-Fi Orbital Radar:** Devices sharing the same local network appear automatically as interactive orbiting nodes. Drag files or entire folders straight onto any device orb, or drop anywhere on the radar.
- **Zero-Signup Cross-Network Pairing:**
  - **Invite Friend / Private Mesh Rooms:** Reusable room links (`/?room=your-room` or `/?mesh=your-room` / `/?invite=your-room`) let phones, studio workstations, and remote friends meet on the same radar worldwide.
  - **6-Digit Magic PIN &amp; QR Pair:** Quick local or ad-hoc pairing via `XXX XXX` PIN (persisted per tab across brief disconnects) or `/?pair=XXXXXX`.
- **Hybrid Turbo File Engine:**
  - **Direct LAN / WAN WebRTC P2P (`RTCDataChannel`):** Safe `32 KB` SCTP-clamped chunks with `3 MB` sliding-window backpressure.
  - **Auto-Fallback E2E Encrypted Cloud Relay:** When strict firewalls/CGNAT block direct P2P, transfers switch cleanly to a WebSocket binary relay encrypted client-side with **ECDH P-256 + AES-256-GCM** (`48 KB` chunks, sliding-window ACKs, SHA-256 integrity verification, and direct-to-disk streaming via `showSaveFilePicker` on supported desktop browsers).
- **Zero-Knowledge Ephemeral E2E Chat:** Client-side **AES-256-GCM** encrypted messaging stored strictly in RAM, with live typing indicators, read receipts, optional auto-delete timers (`1m`, `5m`, `1h`), `Ctrl+V` text/screenshot beaming, and one-tap **Burn** to wipe both sides instantly.
- **Audio, Video &amp; Screen Calls with Verification:**
  - End-to-end **DTLS-SRTP** media encryption, upgraded to **DTLS-SRTP + AES-256 Frame E2E** via W3C `RTCRtpScriptTransform` (`public/e2e-worker.js`) when both browsers support it.
  - Matching **Safety Number**, **4-Emoji Fingerprint**, manual device verification badges, one-click **Key Rotation**, and optional custom **TURN server** settings (stored locally in the browser only).
- **Interactive Motion &amp; Bilingual UI:** Custom obsidian-navy &amp; cyan-teal spotlight aesthetic, crisp light and dark themes, live call telemetry (`RTT ms`, resolution, `fps`, `kbps`), throughput sparkline, and instant **English / मराठी** switching.

## Architecture &amp; Security Model

```mermaid
flowchart LR
  A["Sender Browser"] -- "Signaling + Presence (/ws)" --> S["Node.js + Express + ws"]
  B["Receiver Browser"] -- "Signaling + Presence (/ws)" --> S
  A <-- "1. Direct LAN / WAN WebRTC (DTLS-SRTP)" --> B
  A <-- "   Optional AES-256-GCM Frame E2E (VP8/Opus)" --> B
  A -. "2. Fallback: ECDH P-256 + AES-256-GCM Relay" .-> S
  S -. "Ciphertext Only (Zero-Knowledge)" .-> B
```

| Layer | Mechanism |
| --- | --- |
| **Key Exchange** | Ephemeral **ECDH P-256** per session with single-flight locking, HKDF-SHA-256 derivation, and manual **Key Rotation** |
| **File &amp; Chat Encryption** | **AES-256-GCM** in-browser (`Web Crypto API`) with unique random IV per chunk/message and **SHA-256** file integrity verification |
| **Media Call Encryption** | **DTLS-SRTP** P2P encryption + **AES-256-GCM Frame E2E** via `public/e2e-worker.js` (`RTCRtpScriptTransform`) when supported by both browsers |
| **Identity Verification** | Matching numeric **Safety Number**, **4-Emoji Fingerprint**, and key-epoch tracking |
| **Server Knowledge** | Stateless Express + `ws` server holds ephemeral in-memory presence, hashed room codes, and PINs; forwards ciphertext only |

### Browser &amp; Network Notes

- **Screen Sharing (`getDisplayMedia`)** is supported on desktop browsers (Chrome, Edge, Safari, Firefox); mobile OS browsers generally restrict web screen capture.
- **Frame-Level Media E2E (`RTCRtpScriptTransform`)** activates automatically when both peers' browsers support it (using VP8 codec preference); otherwise calls remain protected by standard WebRTC **DTLS-SRTP P2P E2E**.
- **Strict Corporate Firewalls / CGNAT:** Supply a TURN server via environment variables (`TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`) or per-browser inside the **Security** modal.

## Project Structure

```text
vayudrop/
├── public/
│   ├── e2e-worker.js         # RTCRtpScriptTransform AES-256-GCM frame worker
│   ├── ppm-logo.png          # Prime & Pixel Media emblem (256x256 alpha)
│   └── favicon.png           # App favicon (64x64)
├── src/
│   ├── components/
│   │   ├── CallStage.jsx     # HD call stage, dynamic aspect PiP, in-call Chat/Files drawer
│   │   ├── ChatPanel.jsx     # Ephemeral E2E chat, TTL timer, typing, read receipts, Burn
│   │   ├── InviteModal.jsx   # 1-click ?room= invite link, WhatsApp/native share, QR, recents
│   │   └── SecurityModal.jsx # Safety number/emojis, key rotation, Ringtone test, TURN config
│   ├── engine/
│   │   └── TransferEngine.js # Hybrid WebRTC P2P, E2E relay, call/screen engine & QUALITY_PRESETS
│   ├── utils/
│   │   ├── crypto.js         # ECDH P-256, HKDF, AES-256-GCM, safety fingerprint, SHA-256
│   │   ├── device.js         # Device identity & speed/size/PIN formatters
│   │   ├── files.js          # Recursive folder drag-and-drop loader
│   │   └── sound.js          # Dmaj9 marimba ringtone, caller ringback & soft UI chimes
│   ├── App.jsx               # Spatial orbital radar, connect strip, unified action hub
│   ├── i18n.js               # Bilingual English & मराठी translations
│   ├── main.jsx
│   └── styles.css            # Design tokens, fluid motion, dark/light themes, responsive rules
├── index.html
├── package.json
├── server.js                 # Express + WebSocket signaling, /api/health, /api/rtc-config
└── vite.config.js
```

## Run Locally

Requires **Node.js 20+** (built and verified on Node.js 22).

```bash
npm install
npm run build
npm start
```

Open `http://localhost:8080`. Useful endpoints:

```bash
curl http://localhost:8080/api/health
curl http://localhost:8080/api/rtc-config
```

For hot-reload frontend development alongside the backend:

```bash
# Terminal 1
npm start

# Terminal 2
npm run dev
```

## Deploy to Google Cloud Run

```bash
npm install
npm run build
npm prune --omit=dev
gcloud alpha run deploy vayudrop \
  --source . \
  --no-build \
  --base-image=nodejs22 \
  --run-upload \
  --region=asia-south1 \
  --allow-unauthenticated \
  --max=1 \
  --no-cpu-boost
```

Optional environment variables for server-managed TURN relay:

```text
TURN_URL=turn:your-turn-server:3478
TURN_USERNAME=your-username
TURN_CREDENTIAL=your-credential
```

*(Note: Keep `--max=1` unless you add a shared pub/sub store such as Redis, since live peer presence and PIN mappings are held in memory.)*

---

## About the Creator — Mr. Deepak Dinesh Kapadnis

**Mr. Deepak Dinesh Kapadnis** (also known as **Deepak Kapadnis / Aditya**) is a creator, visual designer, filmmaker, and creative technologist based in **Dhule, Maharashtra, India**, working at the intersection of **Tech, Engineering, and Design**.

- **YouTube:** [Deepak Kapadnis (Aditya) — `@deepak_d_kapadnis`](https://www.youtube.com/@deepak_d_kapadnis)
- **Editorial &amp; Content Focus:**
  - **16:9 Long-Form Hindi / Hinglish Documentaries:** Science, applied engineering, and industrial/geopolitical history told with clarity, sharp pacing, and verified research.
  - **9:16 Vertical Micro-Documentaries &amp; Explainers:** High-retention fact-checks and visual breakdowns spanning space exploration, AI developments, engineering principles, and technology architecture.
- **Design &amp; Engineering Philosophy:** Rather than relying on generic templates, Deepak pairs crisp motion design, bespoke HTML5/vector interfaces, and reliable sound craft with practical software tooling. **VayuDrop** reflects that approach directly—designed to solve an everyday creative-studio problem (moving large files, chatting securely, and jumping onto quick screen reviews with clients and collaborators) with zero friction, zero signup, and bilingual **English / मराठी** accessibility.

---

## About Prime &amp; Pixel Media

<div align="left">
  <img src="./public/ppm-logo.png" alt="Prime & Pixel Media Logo" width="56" height="56" align="right" />
</div>

**Prime &amp; Pixel Media** (`@primeandpixelmedia`) is an independent creative production studio and digital advertising agency based in **Dhule, Maharashtra, India** (operating alongside **Studio Dinesh**, Parola Road, Dhule — `424001`). The studio blends broadcast-grade visual storytelling with modern motion engineering and browser-based software craft.

### What Prime &amp; Pixel Media Builds &amp; Produces

- **Commercial Advertising &amp; Event Films:** TV-style product commercials, brand ad campaigns, storytelling-led event and anniversary films, and documentary production tailored for product and service businesses.
- **SaaS Launch Engines &amp; Product Demo Reels:** B2B product launch videos, interactive demo workflows, clean HTML5/vector UI reconstructions (built from scratch for razor-sharp clarity), continuous virtual camera choreography, and unified `16:9` master + `9:16` vertical feature-drop packages.
- **Multi-Channel Media Ecosystem:**
  - **Deepak Kapadnis (Aditya) (`@deepak_d_kapadnis`):** Science, applied engineering, AI, and documentary explainers in Hindi/Hinglish.
  - **NEEV MINDSET (`@neevmindset`):** Dark-luxury vertical Hindi/Hinglish mindset Shorts and Reels built around atmospheric piano/cello scoring and minimalist typography.
  - **Dhule 18 News (धुळे न्यूज १८):** Hyper-local Marathi broadcast Shorts with rapid fact-checked reporting and custom Devanagari motion graphics.
  - **Studio Dinesh (Dhule, Maharashtra):** Regional Marathi/Hindi commercial, event, and devotional media production.
- **In-House Web Tools &amp; Product Engineering:** Privacy-first utilities like **VayuDrop** built to support fast, dependable real-world collaboration across studio systems and remote clients.

### Client Feedback &amp; Reputation

Across public business listings in Dhule (**5.0 / 5** on magicpin across 9 reviews; **4.8–5.0 / 5** across Justdial listings), clients consistently highlight Prime &amp; Pixel Media for:

- **Premium, TV-grade video quality and storytelling**
- **On-time project delivery**
- **Fast, supportive handling of last-minute edits and revisions**
- **Professional communication and fair, reasonable pricing**

---

## Credits &amp; Links

- **Design by:** Mr. Deepak Dinesh Kapadnis ([`@deepak_d_kapadnis`](https://www.youtube.com/@deepak_d_kapadnis))
- **Production:** Prime &amp; Pixel Media (Dhule, Maharashtra, India · `@primeandpixelmedia`)
- **Live App:** [https://vayudrop-share.cloud.run](https://vayudrop-share.cloud.run)
- **GitHub:** [https://github.com/primeandpixelmedia-dev/vayudrop](https://github.com/primeandpixelmedia-dev/vayudrop)

---

*Built with precision — zero signup, zero clutter, zero-knowledge E2E.*
