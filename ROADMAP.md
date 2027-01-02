# Blitz Share Roadmap

This roadmap is directional; features are not complete until implemented and tested.

- [x] Repository initialized.
- [x] Next.js dark interface.
- [x] WebSocket room signaling with origin allowlist and room limits.
- [x] WebRTC peer connection lifecycle and direct-link room joining.
- [x] DataChannel file transfer with chunking, backpressure, progress, and multi-file support.
- [x] AES-256-GCM application-layer chunk encryption; key remains in the share URL fragment.
- [x] Incremental chained SHA-256 verification and OPFS disk-backed receiving.
- [x] Save-to-device flow using the File System Access API where supported.
- [x] In-flight transfer cancellation from either peer, including partial receiver-file cleanup.
- [x] Bounded automatic ICE restart attempts for transient peer-connection failures.
- [x] Versioned OPFS checkpoints, startup validation, interrupted-transfer discovery, and safe discard.
- [x] Resume handshake with sender source-prefix verification and receiver checkpoint validation.
- [x] Per-role signaling reconnect capabilities, five-minute rejoin grace period, and bounded room lifetime.
- [x] Short room codes, receiver-owned reconnect capability, DataChannel-only key exchange, and sender-side queued sends.
- [x] Free Render signaling Blueprint, Vercel frontend deployment guide, secure WSS enforcement, and signaling keepalives.
- [ ] TURN configuration and deployment hardening.
- [x] Automated signaling role-authorization/rejoin tests and source-prefix hash-chain boundary tests.
- [ ] Browser-level cryptographic, resume, and real-device/mobile crash-recovery testing.
- [ ] Accessibility review, privacy documentation, and independent security review.
- [ ] Create the Render signaling service and Vercel frontend project, configure origins/URL, and verify a live transfer.
- [ ] Production deployment and operational monitoring.

## Native application

- [x] Agree on Android, Windows, and Linux targets with Flutter UI and Rust core.
- [x] Document native discovery, transport, security, background, and transfer architecture.
- [x] Add initial Flutter UI shell and Rust domain model scaffold.
- [ ] Generate and validate Android, Windows, and Linux platform projects.
- [ ] Implement Android BLE discovery and Wi-Fi Direct adapter.
- [ ] Implement and test Android-to-Android direct file transfer.
- [ ] Add Windows and Linux native adapters.
- [ ] Investigate isolated Google Quick Share interoperability adapter.
- [ ] Validate background discovery, battery behaviour, resume, and multi-device transfers.

## Milestones

### v0.1 — Foundation
Project structure, initial UI, signaling service, and architecture/security documentation.

### v0.2 — Connected peers
WebRTC negotiation, connection state, room lifecycle, direct-link joining, and bounded signaling rejoin. Implemented; still needs broad real-device validation.

### v0.3 — Transfer engine
Chunked DataChannel transport, progress, backpressure, multi-file transfer, disk-backed receiving, save-to-device flow, and explicit cancellation. Implemented.

### v0.4 — Privacy and resilience
AES-256-GCM chunk encryption, fragment-only key exchange, incremental chained SHA-256 integrity checks, durable receiver checkpoints, and source-verified suffix resume are implemented. Independent security review, automated tamper tests, TURN, and real-world recovery testing remain open.

### v1.0 — Production readiness
TURN deployment, abuse controls, cross-browser/mobile testing, accessibility, privacy documentation, independent security review, and operational monitoring.
