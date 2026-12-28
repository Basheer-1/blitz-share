# Blitz Share Roadmap

This roadmap is directional; features are not complete until implemented and tested.

- [x] Repository initialized.
- [x] Next.js dark interface scaffold.
- [x] Basic WebSocket room signaling scaffold.
- [x] Initial architecture and security notes.
- [ ] WebRTC peer connection lifecycle.
- [ ] Direct-link room creation and joining.
- [ ] DataChannel file transfer with backpressure.
- [ ] Chunking, progress, cancellation, and multi-file queue.
- [ ] SHA-256 integrity verification.
- [ ] Application-layer AES-GCM design and reviewed key exchange.
- [ ] Large-file streaming and browser download strategy.
- [ ] Reconnect and resumable transfer protocol.
- [ ] TURN configuration and deployment hardening.
- [ ] Automated tests, mobile browser testing, and accessibility review.
- [ ] Production deployment and documentation.

## Milestones

### v0.1 — Foundation
Project structure, initial UI, signaling skeleton, architecture and security documentation.

### v0.2 — Connected peers
Reliable room lifecycle, WebRTC negotiation, connection state, and direct-link receiver flow.

### v0.3 — Transfer engine
Chunked DataChannel transport, progress, cancellation, integrity verification, and memory/backpressure controls.

### v0.4 — Privacy and resilience
Application encryption design, key handling, reconnect behavior, and threat-model review.

### v1.0 — Production readiness
TURN deployment, abuse controls, cross-browser testing, accessibility, privacy documentation, and security review.
