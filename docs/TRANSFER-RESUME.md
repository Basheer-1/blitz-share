# Transfer resume

This document records the resumable-transfer implementation and its remaining operational limits.

## Goals

- Resume an interrupted transfer without uploading file bytes to a server.
- Preserve AES-256-GCM chunk encryption and fragment-only application-key exchange.
- Never trust a client-provided offset without matching receiver-side durable state.
- Never append bytes to a partial file until the sender proves it has the same source prefix.
- Keep signaling limited to room coordination; it never stores file data or the application encryption key.

## Stage 1 — Durable receiver checkpoints

Implemented in `apps/web/src/lib/p2p.ts`.

The receiver stores partial bytes in OPFS and a versioned metadata record containing:

- protocol version and random transfer ID;
- original filename, MIME type, and announced byte length;
- committed byte offset;
- chained SHA-256 state at that offset;
- OPFS storage entry name and checkpoint update time.

A checkpoint is committed after the data writer is closed. Metadata is written through a File System Access writable stream and closed before the data file is reopened for append. Checkpoints are written every 32 chunks. On discovery, metadata is treated as untrusted: fields, identifiers, filename, digest, and referenced OPFS file size are validated. Invalid records are rejected and cleaned up. A normal session disconnect closes the active writer but preserves the last committed checkpoint; explicit cancellation and discard remove both partial bytes and metadata. Any uncommitted tail is truncated to the last committed offset before a resume is accepted.

## Stage 2 — Resume handshake and verified source identity

Implemented in `apps/web/src/lib/p2p.ts` and `apps/web/src/app/page.tsx`.

When the DataChannel opens, the receiver advertises validated checkpoint summaries (transfer ID, file metadata, committed offset, chained hash, and timestamp). It does not send its OPFS storage name.

The sender must reselect the original file. Before sending a resume request, it:
1. matches exact filename, file size, and MIME type;
2. recomputes the chained SHA-256 over the source prefix up to the committed offset;
3. compares that digest with the receiver's saved checkpoint;
4. refuses resume on any mismatch.

The receiver independently reloads and validates the stored checkpoint, compares the transfer ID, metadata, offset, and digest, truncates uncommitted tail bytes, restores the hash-chain state, and only then confirms the resume request. The sender waits for that confirmation before sending the suffix. The final file-end message is bound to the transfer ID and the complete chained digest is checked before the file is offered for saving.

## Stage 3 — Signaling reconnect and bounded peer rejoin

Implemented with bounded in-memory reservations.

- Sender and receiver have independent random 256-bit reconnect capabilities.
- The sender capability and a copy of the receiver invitation capability are stored in the sender browser's local storage; the sender capability is not included in the share link.
- The receiver capability is carried in the share URL fragment, alongside (but separate from) the application encryption key. The sender pre-registers its hash when creating the room, so a third party cannot claim an unreserved receiver role just by knowing the room ID.
- The signaling service receives capabilities over the secure WebSocket join flow, hashes each with SHA-256, and stores only the hash in the room reservation. It enforces one connection per role, a maximum of two peers, a five-minute reconnect grace period, and a fifteen-minute idle room lifetime.
- Rejoining the same room triggers a fresh WebRTC negotiation. Each open signaling socket sends a 30-second heartbeat; once the DataChannel is open, the receiver advertises checkpoints and the verified resume handshake runs before suffix bytes are sent.

Reservations are in memory only. A signaling process restart loses room state, and a room cannot be rejoined after the grace period expires. The sender must reopen the original sender tab URL in the same browser profile; the receiver must reopen the original share link in the browser profile holding its OPFS data.

## Protocol invariants

- DataChannel remains ordered and reliable.
- Binary frames remain AES-GCM authenticated; every encrypted chunk uses a fresh random 96-bit IV.
- The receiver advertises only the last committed offset. It may have an uncommitted tail on disk, which is truncated before resume.
- The chained digest is an incremental checkpoint, not a conventional SHA-256(file) digest.
- The signaling server never receives file bytes or the application encryption key.
- Reconnect capabilities are independent of the encryption key. The server stores only their SHA-256 hashes.
- Cancel and explicit discard remove both partial data and checkpoint metadata.
- A source-prefix mismatch or checkpoint mismatch fails closed; no suffix bytes are appended.

## Remaining validation

The source-prefix hash-chain helper has automated tests for committed chunk boundaries, final partial chunks, empty files, and invalid offsets; signaling role authorization/rejoin is also tested in CI. The full resume handshake and OPFS behavior have not yet been proven on real browsers/devices. Required tests include: interrupt after a committed checkpoint, reload either peer, rejoin within five minutes, select the exact source file, resume and compare the final file byte-for-byte; repeat with a modified source file of the same name/size, stale or corrupt metadata, a signaling restart, expired reservation, low storage quota, and network loss during the resumed suffix. TURN configuration and cross-browser OPFS behavior remain open.
