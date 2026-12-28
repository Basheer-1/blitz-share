# Blitz Share Roadmap

This roadmap is directional; features are not complete until implemented and tested.

- [x] Repository initialized.
- [x] Next.js dark interface.
- [x] WebSocket room signaling.
- [x] WebRTC peer connection lifecycle and direct-link room joining.
- [x] DataChannel file transfer with chunking, backpressure, progress, and multi-file support.
- [x] AES-256-GCM application-layer chunk encryption; key remains in the share URL fragment.
- [x] Incremental chained SHA-256 verification and OPFS disk-backed receiving.
- [x] Save-to-device flow using the File System Access API where supported.
- [x] In-flight transfer cancellation from either peer, including partial receiver-file cleanup.
- [x] Bounded automatic ICE restart attempts for transient peer-connection failures.
- [ ] Stage 1: finish durable OPFS receiver checkpoints, including crash-safe metadata replacement and recovery cleanup. Checkpoint writes plus startup discovery/field validation are implemented; recovery/resume is not.
- [ ] Stage 2: source-identity verification and resume handshake from the last committed chunk.
- [ ] Stage 3: signaling reconnect reservations and bounded peer rejoin.
- [ ] TURN configuration and deployment hardening.
- [ ] Automated cryptographic/protocol tests, real-device and mobile browser testing.
- [ ] Accessibility review, privacy documentation, and independent security review.
- [ ] Production deployment and operational monitoring.

## Milestones

### v0.1 — Foundation
Project structure, initial UI, signaling service, and architecture/security documentation.

### v0.2 — Connected peers
WebRTC negotiation, connection state, room lifecycle, and direct-link receiver flow. Implemented; still needs broad real-device validation.

### v0.3 — Transfer engine
Chunked DataChannel transport, progress, backpressure, multi-file transfer, disk-backed receiving, save-to-device flow, and explicit cancellation. Implemented; signaling reconnect and transfer resume are still open.

### v0.4 — Privacy and resilience
AES-256-GCM chunk encryption, fragment-only key exchange, and incremental chained SHA-256 integrity check are implemented. Independent review, automated tamper tests, TURN, signaling reconnect, and transfer resume remain open.

### v1.0 — Production readiness
TURN deployment, abuse controls, cross-browser/mobile testing, accessibility, privacy documentation, and independent security review.
