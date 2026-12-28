# Local development

## Requirements

- Node.js 22 (Node.js 20.9+ is required by the Next.js app).
- npm.
- Two browser windows/devices for an end-to-end peer test.

## Install

From the repository root:

```sh
npm install
```

## Configure the signaling URL

Copy `apps/web/.env.example` to `apps/web/.env.local` and set:

```dotenv
NEXT_PUBLIC_SIGNALING_URL=ws://localhost:4000/signal
```

For a deployed web app, use the public secure WebSocket URL of the separately deployed signaling service, for example `wss://your-signaling-host.example/signal`. Do not put TURN secrets in this public variable.

On the signaling host, set `ALLOWED_ORIGINS` to the exact frontend origin (scheme + hostname, no path), for example `https://your-blitz-share-domain.example`. Production signaling rejects browser origins that are not on this allowlist.

## Run both services

Terminal 1:

```sh
npm run dev:signaling
```

Terminal 2:

```sh
npm run dev:web
```

Open the web app at the local Next.js address. Select files, create a share link, and open that link in another browser/device. The receiver must join the room; the sender's transfer button becomes available after the DataChannel opens.

## Current behavior and limitations

- Receiver chunks are written sequentially to the browser's Origin Private File System (OPFS), rather than accumulated as a large in-memory Blob. The old 256 MiB application cap has been removed; practical limits now depend on browser storage quota and device space. The receiver must have OPFS available.
- The receiver can export a verified staged file using the browser save picker where supported; browsers without it use a file-backed download fallback. Transfer uses ordered WebRTC DataChannel chunks and backpressure, supports multiple files, and supports explicit cancellation from either peer. Cancellation removes the partial file and checkpoint. A normal session disconnect instead closes the active writer and preserves the last committed checkpoint.
- Receiver checkpoint metadata is committed every 32 chunks. The receiver closes the data writer before writing checkpoint metadata, then reopens the staged file for append. On resume, any bytes beyond the last committed offset are truncated before new bytes are appended. A sudden crash can therefore require retransmitting up to 31 chunks.
- When a DataChannel opens, the receiver advertises validated checkpoint summaries. The sender must reselect the original file, match its name/size/MIME metadata, and recompute the chained SHA-256 over the complete saved prefix. A mismatch is rejected. Only after the receiver confirms the exact transfer ID, offset, and hash-chain value does the sender transmit the remaining suffix. The final chained digest is checked before the file is offered for saving.
- Signaling now reserves separate sender and receiver roles using independent random reconnect capabilities. The sender capability and a copy of the receiver invitation capability are stored in the sender browser; the receiver capability is also carried in the share URL fragment and is pre-registered by the sender when the room is created. The signaling process receives capabilities over the secure WebSocket join flow and stores only SHA-256 hashes of them. Disconnected reservations have a five-minute grace period; rooms also have a fifteen-minute maximum idle lifetime. Reopening the sender's original tab URL or the receiver's original share link can rejoin the room within that grace period.
- Reconnect reservations are in memory only. Restarting the signaling process loses active rooms. A room cannot be resumed after its reconnect grace expires. The sender must use the same browser profile so its local reconnect capability remains available, and the receiver must use the browser profile containing the OPFS checkpoint.
- The sender attempts up to three ICE restarts for transient peer-connection failures while the signaling socket remains available. Each open signaling session sends a 30-second application heartbeat so free hosts that count inbound WebSocket messages can keep an active room awake. Signaling reconnection and bounded room rejoin are supported separately; neither guarantees that every NAT/firewall combination can establish a direct connection.
- Each file chunk is encrypted with AES-256-GCM in the browser. The application encryption key is carried in the share URL fragment and is not sent through signaling. Reconnect capabilities are separate from the encryption key.
- AES-GCM authenticates each encrypted chunk. A chained SHA-256 digest is calculated incrementally while sending/receiving and checked before the staged file is offered. This is a chunk-chain digest, not the conventional SHA-256(file) digest.
- Only a public STUN server is configured. Some networks require TURN; those connections will fail until TURN is configured.
- The signaling server sees room IDs, peer roles, reconnect-capability hashes, and SDP/ICE metadata needed for coordination. It does not receive file bytes or the application encryption key. WebRTC signaling can expose network/IP metadata to the peers and signaling infrastructure; share links and reconnect URLs should be kept private.
- Browser crash recovery, reconnect behavior, and large-file transfers still need real two-device testing across supported browsers. CI typechecks and builds the code but does not simulate OPFS crashes, NAT traversal, or real network interruption.
