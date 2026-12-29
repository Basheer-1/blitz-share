# Local Wi-Fi — Distributed Board

## Product goal

Blitz Share's Local Wi-Fi mode is a shared file board for participants who join the same board link:

- All participants are equal; there is no permanent host or sender/receiver role.
- Anyone can upload, download, and request removal.
- Everyone who joins the same board sees the same live file catalogue.
- Browsers keep verified local replicas and exchange file bytes directly over WebRTC.
- No desktop helper, terminal command, or cloud file-storage service is required.

The first implementation is wired into `/local`. It includes board signaling, shared metadata, local OPFS storage, and selective WebRTC peer transfer. It is still an early implementation; real-device LAN validation and robust replication repair remain release gates.

## User experience

1. A participant opens Blitz Share and creates a shared board.
2. The website provides one board link to share with the other participants.
3. Every participant opens that link; no user becomes the permanent host.
4. Anyone can upload. Their browser stores the initial copy and publishes file metadata to the shared catalogue.
5. The app attempts to replicate the file to a second online peer with sufficient storage; that peer must approve storing the copy.
6. Anyone can download from a reachable peer holding the file or request its removal from the board.
7. When a peer disconnects, its advertised copies become unavailable. The board remains usable while other peers are present.

The link is a board discovery/bootstrap mechanism, not a host invitation. A browser-only website cannot silently discover all devices on a Wi-Fi network without a link/code or a local helper.

## Network architecture

- The normal HTTPS Blitz Share website is the only user-facing application.
- The signaling service exposes a separate `/board-signal` namespace for board membership, presence leases, metadata/catalogue updates, deletion tombstones, and targeted WebRTC signaling.
- The signaling service must never accept or store file bytes. Binary WebSocket frames and unexpected file-payload fields are rejected.
- WebRTC DataChannels carry file payloads directly between browsers. Local-board mode uses local-only ICE and must not silently fall back to TURN or cloud file relay.
- Peer connections are selective and scheduled; do not create a full mesh.
- The signaling process keeps a live in-memory catalogue, while each browser persists catalogue metadata and deletion tombstones in IndexedDB. After a restart, a returning browser restores tombstones first and then catalogue metadata with zero trusted replica claims; verified OPFS copies are re-advertised separately.
- LAN-direct behavior depends on browser WebRTC candidate privacy/mDNS and router/AP behavior. Validate on actual target browsers and networks.

## Browser storage and availability

- File contents and chunk manifests are stored in browser OPFS under a board-specific directory.
- A stable random peer ID is kept in browser local storage.
- Uploads check available browser quota and request persistent storage when supported.
- Files are split into 1 MiB storage chunks. Each chunk is SHA-256 verified, and the manifest hash is checked before a replica is re-advertised or served.
- Aim for two independent verified replicas when enough peers and storage are available. The sender waits for a server-visible acknowledgement after the receiving browser verifies and stores the copy. Missing/corrupt local copies are withdrawn when detected during reconnect, replication scans, or a file request; a later receive can repair corrupt local artifacts. Full repair after silent runtime eviction and quota changes remains open.
- Browser quotas, private browsing, user-cleared site data, storage eviction, tab suspension, and device shutdown can make a replica unavailable or remove it.
- A peer generally needs its board tab open and active enough to serve data. Do not claim guaranteed background hosting.
- If all peers holding a file are offline, that file is temporarily unavailable.

## Catalogue and deletion

- The signaling server keeps the live catalogue and tombstones in memory. Each browser separately persists catalogue metadata and deletion tombstones in IndexedDB and sends them back when joining, so a signaling restart can rebuild the catalogue and deletion history from a returning participant.
- Reconnecting peers reconcile their IndexedDB catalogue and deletion history, then re-advertise only verified OPFS manifests. Restored catalogue entries start with zero replica claims; peers must prove possession again.
- A delete request propagates to the board. Online clients persist the tombstone before deleting local bytes. Offline peers may retain stale local bytes until they reconnect and process the restored tombstone. If every browser that has the deletion history is permanently cleared/offline, there is no central durable copy.
- Replica counts represent currently advertised copies, not a durability guarantee. Server-side peer leases expire after 75 seconds without a heartbeat.

## Security and release gates

- Board links contain a high-entropy membership capability in the URL fragment; treat the link as a secret.
- The server stores only a hash of the board capability and validates board membership before relaying peer signaling.
- Peer-to-peer application keys are derived with HKDF from the board capability and the two peer IDs; DataChannels also use WebRTC DTLS.
- Signaling bounds message sizes/rates, validates metadata envelopes, and rejects file payloads.
- Test 2, 10, 25, and 50 peers, simultaneous uploads, churn, replication repair, concurrent deletion, and stale-peer recovery.
- Test Chrome desktop/Android, Brave, Edge, Firefox, and Safari separately.
- Test Wi-Fi client isolation, guest networks, VLANs, multicast filtering, storage quota exhaustion, and browser data clearing.
- Prove with tests/inspection that file payloads never reach the signaling service or a cloud relay.

## Legacy host/helper prototype

The earlier `apps/local-host` implementation remains in the repository as a legacy prototype. The `/local` route no longer uses it.
