# Transfer resume design

This document defines the implementation contract for resumable transfers. It is a design note, not a claim that resume is implemented.

## Goals

- Resume an interrupted transfer without uploading file bytes to a server.
- Preserve the existing AES-256-GCM encryption and fragment-only key exchange.
- Never trust a client-provided offset without matching receiver-side durable state.
- Never append bytes to a partial file until the sender proves it is resuming the same file.
- Keep the signaling service limited to room coordination; it must not store file data or encryption keys.

## Staged implementation

### Stage 1 — Durable receiver checkpoints

The receiver stores partial file bytes in OPFS and a small metadata record containing:

- protocol version and random transfer ID;
- original filename, MIME type, and announced byte length;
- committed byte offset (always a chunk boundary, except the final chunk);
- chained SHA-256 state at that offset;
- OPFS storage entry name and checkpoint update time.

A checkpoint is committed only after the file writer has flushed and closed successfully. The metadata record is then replaced atomically (write a new temporary metadata entry, close it, then replace the previous record). On startup, metadata is treated as untrusted: validate every field, confirm the referenced OPFS file exists, and verify its size is at least the committed offset. Discard inconsistent records and orphaned temporary entries.

### Stage 2 — Resume handshake and verified source identity

The sender assigns a cryptographically random transfer ID and includes it in the file-start message. On reconnect, the receiver advertises only its saved transfer ID, offset, and hash-chain checkpoint. The sender must reselect the source file if its original File object is no longer available.

Before sending any suffix bytes, the sender must:
1. match transfer ID and exact file size/name metadata;
2. recompute the chained SHA-256 over the source prefix up to the receiver's committed offset;
3. compare that digest with the receiver's checkpoint digest;
4. send a resume-accept message only after the comparison succeeds.

A mismatch must fail closed. Never append to a checkpoint based only on filename or file size.

### Stage 3 — Reconnection and bounded retry

Signaling reconnect must rejoin the same room without allowing a third peer or silently replacing an active peer. Room membership needs a short-lived reconnect reservation bound to an unguessable peer capability; the capability must not be the encryption key and must not be exposed in logs. A disconnected room must remain reserved only for a bounded grace period, then expire.

After the WebRTC data channel is restored, the peers perform the resume handshake before any file bytes are sent. Retry messages are idempotent and include transfer ID plus offset. A sender may retransmit only from the last receiver-committed offset.

## Protocol invariants

- DataChannel remains ordered and reliable.
- Binary frames remain AES-GCM authenticated; every encrypted chunk uses a fresh random 96-bit IV.
- The receiver advances its advertised offset only after the corresponding OPFS data is durably committed.
- The hash-chain digest is an incremental integrity checkpoint, not a conventional SHA-256(file) digest.
- The signaling server never receives file bytes, file contents, or the application encryption key.
- Cancel and explicit discard remove both partial data and checkpoint metadata.
- Old or malformed protocol versions are rejected rather than guessed.

## Current status

Stage 1 is partially implemented: the receiver writes versioned OPFS checkpoint metadata every 32 chunks (and at file completion), after closing the staged data writer. It then reopens the file for append. The metadata records transfer ID, file details, committed offset, chained hash, storage entry, and timestamp; normal completion and explicit cancellation remove the metadata. Startup checkpoint discovery and validation are still outstanding, so these records are not yet used to resume a transfer. Sender-prefix verification, resume negotiation, signaling reconnection, and real browser/device crash-recovery testing are also outstanding. Do not describe the product as supporting resumable transfers until those stages are complete.
