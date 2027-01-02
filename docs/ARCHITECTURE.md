# Architecture

## Internet Sharing

1. Sender creates a cryptographically random room code and private reconnect capability.
2. Receiver joins the room and receives a separate reconnect capability.
3. Browsers connect to the public signaling service, which authorizes roles and forwards WebRTC offer, answer, and ICE metadata only.
4. Browsers establish a WebRTC DataChannel and exchange the application encryption key over that DTLS-protected channel.
5. File bytes travel directly between browsers in bounded chunks. The signaling service never receives file contents or the application key.
6. TURN may relay encrypted WebRTC packets if direct connectivity fails.

Legacy invite links remain supported. Their key and receiver capability remain in the URL fragment.

## Distributed LAN Board (Local Wi-Fi)

The Local Wi-Fi target is an equal-peer shared board, not a sender/receiver room and not a host/helper session.

1. Every participant opens the normal Blitz Share HTTPS website and joins the same board through a shareable board URL.
2. The separate `/board-signal` WebSocket namespace coordinates short-lived membership, peer presence, catalogue metadata, replica advertisements, deletion tombstones, and targeted WebRTC signaling.
3. No participant has a permanent host role. Every connected participant can upload, download, and request removal.
4. Each browser stores file bytes and SHA-256 chunk manifests in its own board-specific OPFS directory. Browser quota and device availability apply.
5. Browsers establish selective WebRTC DataChannels with local-only ICE. File bytes move directly between peers; the signaling service never receives file payloads. The local-board mode must not silently fall back to TURN or cloud file relay.
6. The client attempts a second replica on another suitable online peer, subject to that peer's approval. The sender counts the copy only after the receiver verifies and stores it and the coordinator advertises the replica. Repair after silent storage eviction and quota changes remains incomplete.
7. Catalogue updates use versioned records and deletion tombstones. The signaling process keeps a live in-memory view; each browser persists catalogue metadata and deletion tombstones in IndexedDB. On reconnect, browsers restore tombstones first, then catalogue metadata with zero trusted replica claims, and re-advertise only verified local OPFS copies.

### Browser constraints

A normal website cannot listen on a LAN port, scan local devices, read another browser's storage, or guarantee background execution after a tab closes. Therefore the board URL is the discovery/bootstrap boundary; completely automatic discovery with no link, code, or local helper is not available to ordinary browser JavaScript.

WebRTC LAN-direct behavior depends on browser candidate privacy, mDNS, Wi-Fi multicast, client isolation, firewalls, and network topology. These must be tested on real devices. If direct connectivity fails, the app must report it rather than upload file data to a cloud relay.

A peer's copy is available only while that peer is online and reachable. If every device holding a file is offline, the file is temporarily unavailable. Browser quota exhaustion, site-data clearing, private browsing, and device shutdown can remove or hide replicas.

See [DISTRIBUTED-LAN-BOARD.md](./DISTRIBUTED-LAN-BOARD.md) for the full protocol, consistency model, security requirements, and release gates.

## Legacy Local Wi-Fi prototype (not target UX)

The feature branch contains an earlier prototype in `apps/local-host` that required one computer to run a companion process. The current `/local` route no longer uses that helper.

## Security layers

- WebRTC DataChannels use DTLS transport encryption.
- The application uses AES-256-GCM chunk encryption and SHA-256 integrity checks.
- Board peer keys are derived with HKDF from the board capability and stable peer IDs.
- Signaling validates authorization, message schemas, SDP/ICE bounds, and per-client rates.
- Board links are membership capabilities and must be treated as secrets; display names are not authentication.
- File bytes must never enter the signaling service. Integration tests reject binary frames and unexpected file-payload fields.
- Replicas are advertised only after local chunk-manifest verification.
- Deletion tombstones must prevent stale offline copies from reappearing in the shared catalogue.
- Internet Sharing and the Distributed LAN Board use separate namespaces and transport policies. The local board must never silently use TURN.

## Release status

The distributed-board implementation is in the feature branch and `/local` now uses it. CI covers typechecking, lint, builds, signaling integration tests, and a Chromium two-peer browser flow for upload, verified replication, download, corrupt-copy repair, and offline deletion-tombstone recovery. Per-browser catalogue metadata and deletion history are persisted in IndexedDB and restored on reconnect; the coordinator's live catalogue is reconstructed from returning peers. Real-device same-Wi-Fi WebRTC, cross-browser behavior, mobile lifecycle, comprehensive replica repair, and 2/10/25/50-peer load tests remain outstanding. Do not treat this implementation as production-ready or deploy it to production before those gates pass.
