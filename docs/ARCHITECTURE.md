# Architecture

## Internet Sharing

1. Sender creates a cryptographically random room code and private reconnect capability.
2. Receiver joins the room and receives a separate reconnect capability.
3. Browsers connect to the public signaling service, which authorizes roles and forwards WebRTC offer, answer, and ICE metadata only.
4. Browsers establish a WebRTC DataChannel and exchange the application encryption key over that DTLS-protected channel.
5. File bytes travel directly between browsers in bounded chunks. The signaling service never receives file contents or the application key.
6. TURN may relay encrypted WebRTC packets if direct connectivity fails.

Legacy invite links remain supported. Their key and receiver capability remain in the URL fragment.

## Distributed LAN Board (target Local Wi-Fi architecture)

The target Local Wi-Fi experience is an equal-peer shared board, not a sender/receiver room and not a host/helper session.

1. Every participant opens the normal Blitz Share HTTPS website and joins the same board through a shareable board URL.
2. The website's existing signaling service is extended with a board namespace. It coordinates short-lived membership, peer presence, catalogue metadata, replica advertisements, deletion tombstones, and WebRTC signaling only.
3. No participant has a permanent host role. Every connected participant can upload, download, and request removal.
4. Each browser stores verified file replicas in its own OPFS/IndexedDB storage, subject to browser quota and the device remaining available.
5. Browsers establish selective WebRTC DataChannels. File bytes move directly between peers; the signaling service never receives file payloads. The local-board mode must not silently fall back to TURN or cloud file relay.
6. The replication scheduler aims for at least two verified copies on distinct peers when capacity and peer availability permit. This is a target, not a guarantee.
7. Catalogue updates use versioned records and replicated deletion tombstones. Reconnecting peers reconcile manifests and verify hashes before advertising their copies.

### Browser constraints

A normal website cannot listen on a LAN port, scan local devices, read another browser's storage, or guarantee background execution after a tab closes. Therefore the board URL is the discovery/bootstrap boundary; completely automatic discovery with no link, code, or local helper is not available to ordinary browser JavaScript.

WebRTC LAN-direct behavior depends on browser candidate privacy, mDNS, Wi-Fi multicast, client isolation, firewalls, and network topology. These must be tested on real devices. If direct connectivity fails, the app must report it rather than upload file data to a cloud relay.

A peer's copy is available only while that peer is online and reachable. If every device holding a file is offline, the file is temporarily unavailable. Browser quota exhaustion, site-data clearing, private browsing, and device shutdown can remove or hide replicas.

See [DISTRIBUTED-LAN-BOARD.md](./DISTRIBUTED-LAN-BOARD.md) for the full proposal, consistency model, security requirements, and release gates.

## Legacy Local Wi-Fi prototype (not target UX)

The feature branch contains an earlier prototype in which one computer runs `apps/local-host` for local participant presence, join approval, and peer-addressed signaling. File bytes travel directly between browsers, but the host/helper requirement conflicts with the equal-peer website-only product goal. Keep this prototype isolated until the distributed board replaces it; do not present it as the final Local Wi-Fi design.

## Security layers

- WebRTC DataChannels use DTLS transport encryption.
- The application uses AES-256-GCM chunk encryption and SHA-256 integrity checks.
- Signaling validates authorization, message schemas, SDP/ICE bounds, and per-client rates.
- Board links are membership capabilities and must be treated as secrets; display names are not authentication.
- File bytes must never enter the signaling service. Verify this with protocol tests.
- Replicas are advertised only after content hashes are verified.
- Deletion tombstones must prevent stale offline copies from reappearing in the shared catalogue.
- Internet Sharing and the Distributed LAN Board use separate namespaces and transport policies. The local board must never silently use TURN.

## Release status

The Distributed LAN Board is a design proposal only. The host/helper prototype is not equivalent to this target. Browser discovery, direct LAN connectivity, replication, catalogue consistency, multi-peer load, and real-device behavior remain unimplemented or unverified.
