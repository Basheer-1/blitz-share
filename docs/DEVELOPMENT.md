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

## Current limitations

- Receiver chunks are written sequentially to the browser's Origin Private File System (OPFS), rather than accumulated as a large in-memory Blob. The old 256 MiB application cap has been removed; practical limits now depend on browser storage quota and device space. The receiver must have OPFS available.
- The receiver can export a verified staged file using the browser save picker where supported; browsers without it use a file-backed download fallback. Transfer uses ordered WebRTC DataChannel chunks and basic backpressure, and supports an explicit in-flight cancellation message from either peer. Cancelling aborts any pending sender backpressure wait, tells the other peer to discard its partial staged file, and clears local progress. The sender now attempts up to three ICE restarts when the peer connection becomes disconnected or failed, using the existing signaling socket. This can recover transient network-path failures while both browser sessions and signaling sockets remain alive. It does not recover a closed signaling socket, a browser reload, or a transfer after the peer connection is permanently lost. The receiver now persists a versioned OPFS checkpoint every 32 chunks (or at file completion): it closes the data writer before writing metadata, then reopens the staged file for append. Checkpoints include transfer ID, file metadata, committed offset, chained hash, storage entry, and update time. Completed transfers and explicit cancellation remove checkpoint metadata. This is still a partial persistence milestone: `listReceiveCheckpoints()` now scans OPFS metadata and validates protocol version, transfer/checkpoint IDs, metadata fields, hash format, and referenced file size. It returns valid checkpoint summaries and the UI now lists interrupted transfers with a discard action. The partial file remains local to this browser; the UI explicitly states that resume is not available yet. Crash-safe metadata replacement, sender-prefix verification, resume negotiation, and signaling reconnection are not implemented yet.
- Each chunk is encrypted with AES-256-GCM in the browser. The key is carried in the share URL fragment and is not sent through signaling.
- AES-GCM authenticates each encrypted chunk. A chained SHA-256 digest is calculated incrementally while sending/receiving and checked before the staged file is offered. This is a chunk-chain digest, not the conventional SHA-256(file) digest.
- Only a public STUN server is configured. Some networks require TURN; those connections will fail until TURN is configured.
- Room IDs are random capability links. Anyone possessing a link can attempt to join the room while it is active. Share links privately.
