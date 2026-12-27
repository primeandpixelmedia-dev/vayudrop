<div align="center">
  <img src="./public/ppm-logo.png" alt="Prime & Pixel Media" width="96" height="96" />
  <h1>VayuDrop</h1>
  <p><strong>Zero-Signup Spatial AirDrop &amp; E2E Encrypted Cloud Mesh P2P File Transfer</strong></p>
  <p>
    <a href="https://vayudrop-share.cloud.run"><strong>Live App → vayudrop-share.cloud.run</strong></a>
  </p>
</div>

---

VayuDrop is an instant, browser-based AirDrop alternative built for both **nearby Wi-Fi sharing** and **cross-network computer-to-computer transfers**—with **zero signup, zero installation, and end-to-end encryption**.

## Key Features

- **Nearby Wi-Fi Orbital Radar:** Devices on the same Wi-Fi/LAN appear automatically as interactive orbiting nodes. Click any node or drag and drop files/folders directly onto it.
- **6-Digit Magic PIN, QR Code &amp; 1-Click Pair Links:** Connect any remote computer or phone across networks instantly via PIN (`XXX XXX`), QR scan, or `/?pair=XXXXXX`.
- **Private Mesh Rooms (Zero-Signup Cross-Network):** Enter the same shared room code (e.g. `studio-desk`) or open `/?mesh=studio-desk` on your home PC, office laptop, and phone to auto-discover each other worldwide—no login required.
- **Hybrid Turbo Transfer Engine:**
  - **Direct LAN / WAN WebRTC P2P (`RTCDataChannel`):** Transfers flow straight between devices using safe `32 KB` SCTP-clamped chunks and `3 MB` sliding-window backpressure.
  - **Auto-Fallback E2E Encrypted Cloud Relay:** When strict firewalls or symmetric NAT block direct P2P, VayuDrop seamlessly switches to a WebSocket binary relay encrypted client-side with **ECDH P-256 + AES-256-GCM** (`48 KB` chunks with sliding-window ACKs). Both peers display a matching symmetric key fingerprint (`Key #XXXXXXXX`).
- **Integrity &amp; Large File Support:** Automatic **SHA-256** verification for files up to `250 MB`, direct-to-disk streaming (`showSaveFilePicker`) on supported desktop browsers, recursive folder drag-and-drop, and `Ctrl+V` clipboard text/screenshot beaming.
- **Interactive UI &amp; Bilingual Support:** Fluid spring-motion orbital radar, live energy-beam transfer rings, throughput sparkline chart, dark/light themes, subtle Web Audio chimes, and instant **English / मराठी** switching.

## Architecture

```mermaid
flowchart LR
  A["Sender Browser"] -- "Signaling + Presence (/ws)" --> S["Node.js + Express + ws"]
  B["Receiver Browser"] -- "Signaling + Presence (/ws)" --> S
  A <-- "1. Direct LAN / WAN WebRTC (DTLS)" --> B
  A -. "2. Fallback: ECDH P-256 + AES-256-GCM Binary Relay" .-> S
  S -. "Ciphertext Only (Zero-Knowledge)" .-> B
```

- **Backend ([`server.js`](./server.js)):** Stateless Express + `ws` signaling server, IP/network signature grouping for local radar discovery, SHA-256-hashed Private Mesh room keys, PIN registry, backpressure-aware binary relay, and `/api/health` telemetry.
- **Transfer Engine ([`src/engine/TransferEngine.js`](./src/engine/TransferEngine.js)):** Single-flight ECDH session locking (`sessionPromises`), WebRTC offer/answer collision handling (polite peer pattern), SCTP `maxMessageSize` clamping, reliable WS control channel separation, stall detection, and out-of-order completion protection.
- **Crypto ([`src/utils/crypto.js`](./src/utils/crypto.js)):** Native Web Crypto API (`ECDH P-256`, `AES-256-GCM`, symmetric public-key fingerprint, `SHA-256` integrity hash).
- **UI ([`src/App.jsx`](./src/App.jsx), [`src/styles.css`](./src/styles.css), [`src/i18n.js`](./src/i18n.js)):** React 18 + Vite 6 + custom obsidian-navy &amp; cyan-teal design system with `prefers-reduced-motion` support.

## Project Structure

```text
vayudrop/
├── public/
│   ├── ppm-logo.png          # Prime & Pixel Media emblem
│   └── favicon.png
├── src/
│   ├── engine/
│   │   └── TransferEngine.js # Hybrid WebRTC P2P + E2E Relay engine
│   ├── utils/
│   │   ├── crypto.js         # ECDH P-256, AES-256-GCM, SHA-256 helpers
│   │   ├── device.js         # Device identity & formatters
│   │   ├── files.js          # Recursive folder & drag-drop loader
│   │   └── sound.js          # Subtle Web Audio chimes
│   ├── App.jsx               # Spatial radar UI & Beam Deck
│   ├── i18n.js               # English & Marathi translations
│   ├── main.jsx
│   └── styles.css            # Design tokens & fluid motion CSS
├── index.html
├── package.json
├── server.js                 # Express + WebSocket signaling/relay server
└── vite.config.js
```

## Run Locally

Requires **Node.js 20+** (tested on Node.js 22).

```bash
npm install
npm run build
npm start
```

Open `http://localhost:8080`. For hot-reload frontend development alongside the backend:

```bash
# Terminal 1
npm start

# Terminal 2
npm run dev
```

Health check endpoint:

```bash
curl http://localhost:8080/api/health
```

> **Note:** End-to-end Web Crypto (`crypto.subtle`) works on `http://localhost` and over `https://`. When testing across phones/LAN devices, deploy behind HTTPS (e.g. Cloud Run, Render, Fly.io, or a reverse proxy with TLS).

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
  --allow-unauthenticated
```

*(Note: Keep `--max=1` or configure sticky/Redis-backed signaling if you scale beyond 1 instance, since peer presence and PIN mappings are held in memory.)*

## Credits

- **Design by:** Mr. Deepak Dinesh Kapadnis
- **Production:** Prime &amp; Pixel Media
- **Live Demo:** [https://vayudrop-share.cloud.run](https://vayudrop-share.cloud.run)

---

*Built with precision — zero signup, zero clutter, zero-knowledge relay.*
