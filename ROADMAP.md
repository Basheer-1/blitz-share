# Blitz Share Roadmap

This roadmap is directional; features are not complete until implemented and tested.

- [x] Repository initialized and dark Next.js interface.
- [x] WebSocket room signaling with origin allowlist and room limits.
- [x] WebRTC peer lifecycle, room joining, and reconnect behavior.
- [x] Chunked DataChannel transfer with backpressure, progress, multi-file support, and cancellation.
- [x] AES-256-GCM chunk encryption and SHA-256 integrity verification.
- [x] OPFS disk-backed receiving, checkpoints, and source-verified resume.
- [x] Internet Sharing room-code flow and optional TURN fallback.
- [x] Local Wi-Fi host/participant lobby, join approval, and peer-addressed signaling.
- [x] Selective direct WebRTC sessions for Local Wi-Fi; no full mesh.
- [x] Per-file receiver consent, transfer progress, and verified resume UI.
- [x] Local helper signaling validation, message bounds, and per-client rate limiting.
- [ ] Browser Local Network Access permission behavior and compatibility testing.
- [ ] Real-device Local Wi-Fi transfer testing on desktop and mobile.
- [ ] Local Wi-Fi load tests with 2, 10, 25, and 50 participants.
- [ ] Automated local lobby lifecycle, peer authorization, disconnect, and transfer integration tests.
- [ ] TURN deployment hardening and live cross-network transfer validation.
- [ ] Accessibility review, privacy documentation, independent security review, and production monitoring.

## Milestones

### v0.1 — Foundation
Project structure, initial UI, signaling service, and architecture/security documentation.

### v0.2 — Connected peers
WebRTC negotiation, connection state, room lifecycle, direct-link joining, and bounded signaling rejoin. Implemented; broad real-device validation remains open.

### v0.3 — Transfer engine
Chunked DataChannel transport, progress, backpressure, multi-file transfer, disk-backed receiving, and save-to-device flow. Implemented.

### v0.4 — Privacy and resilience
AES-256-GCM chunk encryption, SHA-256 integrity checks, durable receiver checkpoints, and source-verified suffix resume. Independent security review and real-world recovery testing remain open.

### v0.5 — Local Wi-Fi
The first local implementation is in the feature branch. The website is served over HTTPS; a host-side companion helper handles local presence and signaling through browser Local Network permissions. File payloads remain direct between browsers. Browser compatibility and real-device tests are release gates.

### v1.0 — Production readiness
TURN deployment, abuse controls, cross-browser/mobile testing, accessibility, privacy documentation, independent security review, and operational monitoring.
