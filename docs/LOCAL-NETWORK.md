# Local Wi-Fi — Distributed Board

## Product goal

Blitz Share's target Local Wi-Fi experience is a shared file board for everyone on the same reachable network:

- All participants are equal; there is no permanent host or sender/receiver role.
- Anyone can upload, download, and request removal.
- Everyone who joins the same board sees the same live file catalogue.
- Browsers keep verified local replicas and exchange file bytes directly over WebRTC.
- No desktop helper, terminal command, or cloud file-storage service is required.

This is a planned architecture, not an implemented feature. See [DISTRIBUTED-LAN-BOARD.md](./DISTRIBUTED-LAN-BOARD.md) for the full design.

## User experience

1. A participant opens Blitz Share and creates/opens a shared board.
2. The website provides one board link to share with the other participants.
3. Every participant opens that link; no user becomes the permanent host.
4. Anyone can upload. Their browser stores the initial verified copy and publishes metadata to the shared catalogue.
5. The app attempts to replicate the file to a second online peer with sufficient storage.
6. Anyone can download from a reachable peer holding the file or request its removal from the board.
7. When a peer disconnects, replica availability is updated. The board remains usable while other peers are present.

The link is a board discovery/bootstrap mechanism, not a host invitation. A browser-only website cannot silently discover all devices on a Wi-Fi network without a link/code or a local helper.

## Network architecture

- The normal HTTPS Blitz Share website is the only user-facing application.
- The existing signaling service is extended for board membership, presence leases, metadata/catalogue updates, deletion tombstones, and WebRTC signaling.
- The signaling service must never accept or store file bytes.
- WebRTC DataChannels carry file payloads directly between browsers. Local-board mode must not silently fall back to TURN or cloud file relay.
- Peer connections are selective and scheduled; do not create a full mesh.
- LAN-direct behavior depends on browser WebRTC candidate privacy/mDNS and router/AP behavior. Validate on actual target browsers and networks.

## Browser storage and availability

- Use OPFS for file blocks and IndexedDB for peer identity, catalogue metadata, replica manifests, and durable transfer state.
- Each peer advertises only verified blocks/files.
- Aim for two independent verified replicas when enough peers and storage are available.
- Browser quotas, private browsing, user-cleared site data, storage eviction, tab suspension, and device shutdown can make a replica unavailable or remove it.
- A peer generally needs its board tab open and active enough to serve data. Do not claim guaranteed background hosting.
- If all peers holding a file are offline, that file is temporarily unavailable.

## Catalogue and deletion

- Use versioned records, deterministic conflict resolution, and replicated tombstones.
- Reconcile manifests and verify hashes when peers reconnect.
- A delete request propagates to the board. Offline peers may retain stale local bytes until they reconnect and process the tombstone; do not claim remote physical erasure from a disconnected device.
- Replica counts represent currently known verified copies, not a durability guarantee.

## Security and release gates

- Board membership and peer signaling authorization must be validated server-side.
- Use random peer IDs and short-lived board capabilities; display names are not identity.
- Bound metadata size, message rates, and peer counts at the protocol/service level based on load tests.
- Test 2, 10, 25, and 50 peers, simultaneous uploads, churn, replication repair, concurrent deletion, and stale-peer recovery.
- Test Chrome desktop/Android, Brave, Edge, Firefox, and Safari separately.
- Test Wi-Fi client isolation, guest networks, VLANs, multicast filtering, storage quota exhaustion, and browser data clearing.
- Prove with tests/inspection that file payloads never reach the signaling service or a cloud relay.

## Legacy host/helper prototype

The earlier `apps/local-host` and `/local` implementation is a prototype that requires one computer to run a companion process. It does not meet the target equal-peer, website-only experience and must not be treated as the final Local Wi-Fi product.
