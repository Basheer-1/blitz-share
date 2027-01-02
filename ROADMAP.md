# Blitz Share Roadmap

This roadmap is directional; features are not complete until implemented and tested.

- [x] Repository initialized and dark Next.js interface.
- [x] WebSocket room signaling with origin allowlist and room limits.
- [x] WebRTC peer lifecycle, room joining, and reconnect behavior.
- [x] Chunked DataChannel transfer with backpressure, progress, multi-file support, and cancellation.
- [x] AES-256-GCM chunk encryption and SHA-256 integrity verification.
- [x] OPFS disk-backed receiving, checkpoints, and source-verified resume.
- [x] Internet Sharing room-code flow and optional TURN fallback.
- [x] Legacy Local Wi-Fi host/helper prototype (not the target product experience).
- [x] Distributed LAN Board signaling namespace and shared-link bootstrap (initial in-memory implementation).
- [x] Equal-peer presence leases, peer roster, and live shared file catalogue.
- [x] Selective local-only WebRTC peer transport and bidirectional file requests (real-device LAN validation remains open).
- [x] OPFS browser-local file store, quota checks, and SHA-256 chunk-manifest verification.
- [x] Receiver-approved second-copy transfer with server-visible verified-replica acknowledgement.
- [ ] Complete multi-peer replica repair after silent storage eviction, quota changes, and peer churn (missing/corrupt claims can now be withdrawn and corrupt files can be replaced on verified receive).
- [x] Versioned catalogue updates and deletion tombstones, with per-browser IndexedDB persistence and reconnect restoration.
- [x] Basic Chromium two-peer browser integration test for upload, verified replication, download, corrupt replica repair, and offline deletion-tombstone recovery.
- [ ] Browser permission/compatibility testing on Chrome desktop/Android, Brave, Edge, Firefox, and Safari.
- [ ] Real-device LAN transfer, peer churn, storage eviction, and offline/online recovery tests.
- [ ] Load tests with 2, 10, 25, and 50 participants.
- [ ] TURN deployment hardening and live cross-network Internet Sharing validation.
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

### v0.5 — Legacy Local Wi-Fi prototype
A host/helper-based local prototype exists on the feature branch. It is not the target UX and should not be merged or deployed as the final Local Wi-Fi experience.

### v0.6 — Distributed LAN Board foundation
Implemented the `/local` shared-board UI, board invitation links, equal-peer signaling namespace, presence/catalogue, OPFS local storage, integrity manifests, peer-specific key derivation, selective direct WebRTC transfer, per-browser IndexedDB catalogue/tombstone persistence and restoration, and receiver-approved replication with verified-copy acknowledgements. The coordinator's live view remains in-memory and is reconstructed from browser metadata; robust replication repair, browser automation, and real-device validation remain open.

### v1.0 — Production readiness
Distributed board protocol, replica durability/repair, cross-browser/mobile and 2/10/25/50 peer testing, TURN deployment for Internet Sharing, accessibility, privacy documentation, independent security review, and operational monitoring.
