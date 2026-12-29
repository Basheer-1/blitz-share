# Distributed LAN Board — Implementation and Architecture

## Product goal

Replace the one-host Local Wi-Fi flow with a shared board in which every participant is an equal peer:

- Any participant can publish a file, download it, and request its removal.
- Every connected participant sees the same live catalogue.
- File bytes move directly between browsers over WebRTC DataChannels whenever the LAN permits.
- The website is the only user-facing application. No desktop helper, terminal command, permanent host computer, or file-upload service.
- Each browser may keep durable copies in its own origin storage (OPFS/IndexedDB), subject to browser quota and the user keeping that browser profile/device data.

The first implementation is wired into the `/local` route. The sections below describe the intended design and its current implementation boundary; this is not yet production-ready or validated on real devices.

## Current implementation checkpoint

- The `/local` page uses equal-peer board membership and a shared invitation link; there is no permanent host or sender/receiver role.
- The coordinator keeps the live file catalogue, presence, and tombstones in memory. File contents remain in browser OPFS and are transferred directly over WebRTC.
- Every browser persists the shared file catalogue and deletion tombstones in IndexedDB. On reconnect, it merges the server snapshot with its local metadata, restores tombstones first, then restores catalogue entries and re-advertises only verified local files.
- Second-copy placement asks the receiving user for consent. The sender waits until the receiver verifies and stores the file and the coordinator advertises that replica before counting it as a confirmed copy.
- Failed transfer attempts can be retried, and peer departures trigger another placement pass. On reconnect and before replication, each browser verifies its OPFS manifests and withdraws stale claims for missing or corrupt files. A peer also withdraws its claim when a request proves its local copy is unavailable; a later verified receive can replace corrupt local artifacts under the same file ID. Repair after silent runtime eviction, quota changes, and extended offline periods still needs work.
- A coordinator restart loses its live in-memory catalogue, but returning peers rebuild it from browser-persisted catalogue metadata and verified OPFS manifests, and restore deletion history. If every participant clears its local browser metadata before reconnecting, there is no central durable copy.
- CI validates the signaling protocol, typechecking, lint, builds, and a Chromium two-peer browser flow covering upload, verified replication, download, corrupt-copy repair, and offline deletion-tombstone recovery. Same-Wi-Fi behavior on separate physical devices, mobile/browser lifecycle, and 2/10/25/50-peer behavior are not yet validated on real devices.

This milestone is a durability improvement, not a production-readiness claim.

## Important browser-platform constraints

A normal HTTPS website cannot:
- Open a listening TCP/UDP server on the device's LAN.
- Enumerate nearby devices or scan private IP ranges.
- Read another device's IndexedDB/OPFS.
- Reliably run replication in the background after its tab is closed or device sleeps.
- Create a shared catalogue across devices without a coordination/discovery channel.

Therefore, "website-only, no helper" is feasible, but "zero coordinator, automatic LAN discovery, and guaranteed always-on shared storage" is not. The design must be honest about these limits.

## Proposed v1 topology

### 1. Website and lightweight coordination

All users open the same Blitz Share website and join the same board using a shareable board URL (not a sender/receiver room). The signaling service now exposes a separate `/board-signal` namespace.

The coordinator carries only:
- Ephemeral peer presence and heartbeat/lease data.
- Board membership and peer capabilities.
- File catalogue metadata, replica locations, version numbers, and deletion tombstones.
- WebRTC offer/answer/ICE signaling messages.

It must never accept file payloads, file chunks, or file contents. The coordinator is not a file-storage server. The same board URL is used by every participant; there is no permanent host role and no sender/receiver role.

A public website cannot securely infer that two browsers share the same private Wi-Fi. The board URL is the bootstrap/discovery boundary. Automatic discovery with no link, no code, and no local helper is not available to ordinary browser JavaScript.

### 2. Direct peer transport

- Use WebRTC DataChannels for peer-to-peer file bytes.
- Prefer direct LAN connectivity; do not configure TURN for this mode and never silently relay file bytes through a cloud service.
- Use the existing chunk encryption, integrity verification, backpressure, cancellation, and resumable-transfer primitives where they fit.
- If the browser/network cannot establish a direct peer path, explain the failure. Do not upload the file to the coordinator.
- Keep peer connections selective and scheduled. Do not build a full mesh for every participant.

Browser WebRTC candidate privacy and multicast/mDNS behavior vary by browser and network. LAN-direct connectivity must be proven on actual target browsers and Wi-Fi networks before claiming it works universally.

### 3. Browser-local storage and replication

Each browser gets a random persistent peer ID and stores received file bytes plus JSON manifests in board-specific OPFS directories. The peer ID is held in browser local storage. The catalogue distinguishes:
- available: this peer has verified all blocks for the file.
- partial: this peer has verified only specific blocks.
- online: this peer currently has an active lease/heartbeat.
- replicaCount: number of currently known verified copies, not a guarantee of future availability.

Replication policy:
- Target at least 2 verified copies on distinct peers when capacity permits.
- Prefer peers with available quota, stable connectivity, and enough free storage.
- Replicate in bounded background/foreground tasks with user-visible progress and pause controls.
- Do not promise unlimited storage: browser quotas, eviction, private browsing, user-cleared site data, and device shutdown are outside the app's control.
- If fewer than two copies exist, show a clear single-copy warning.
- A file remains downloadable only while at least one peer holding its verified data is online and reachable. A disconnected peer's copy becomes available again when it reconnects and re-advertises.

### 4. Catalogue consistency and deletion

- Use versioned file records and deterministic conflict resolution (monotonic version + stable peer ID tie-break).
- Use replicated deletion tombstones, not a local-only delete. Tombstones must be retained long enough to prevent an offline stale replica from resurrecting a deleted file.
- Removal deletes local bytes only after the tombstone is committed/acknowledged according to the chosen consistency policy.
- Reconcile manifests when peers reconnect; verify hashes before advertising a replica.
- A delete request should be visible to all peers. The UI must explain that an offline device may retain an inaccessible stale copy until it reconnects and processes the tombstone.

### 5. Presence and lifecycle

- Peers advertise presence while the board is open and visible; heartbeat leases expire after a bounded timeout.
- Browser tabs may be suspended, closed, or killed. No peer should be shown as online after its lease expires.
- The app should not claim background availability when the browser cannot guarantee background execution.
- A participant leaving does not stop the board if other peers remain.

## User experience

1. User opens Blitz Share and creates/opens a shared board.
2. Website provides one board link to share with people on the same Wi-Fi.
3. All participants see the same live file catalogue.
4. Anyone can upload; the browser stores its local copy and announces the verified file metadata.
5. The system attempts to create a second replica on another available peer.
6. Anyone can download from a reachable replica or request deletion from the shared board.
7. A peer disconnecting changes availability/replica status; the board continues with remaining peers.

The board link is only a discovery/bootstrap mechanism. It is not a host invitation and does not assign ownership or privileged roles.

## Security requirements

- Treat every peer, filename, metadata field, and signaling message as untrusted.
- Validate board membership and peer-to-peer signaling authorization server-side.
- Use random peer IDs and short-lived board membership capabilities; do not use display names as identity.
- Keep file bytes out of the signaling service and add tests proving no binary/file payload is accepted there.
- Preserve authenticated encryption and content hashes; verify every block before marking a replica available.
- Prevent unauthorized catalogue mutation, replayed tombstones, and stale-manifest resurrection.
- Enforce per-peer signaling/presence rate limits and bounded metadata sizes.
- Document that board links grant access to that board and should be shared only with intended participants.

## Key decisions and release gates

Before implementation is called complete, validate:
- Same-Wi-Fi direct WebRTC on Chrome desktop and Android, then Brave and Edge; Firefox/Safari are separate compatibility gates.
- 2, 10, 25, and 50 connected peers, including churn and simultaneous uploads.
- Replication when uploader disconnects, replica disconnects, or a tab is suspended.
- Browser quota exhaustion, OPFS failure, private browsing, site-data clearing, and device storage eviction.
- Conflicting uploads, simultaneous deletes, tombstone propagation, reconnect reconciliation, and hash mismatch.
- Router client isolation, guest Wi-Fi, VLANs, and multicast filtering.
- That the signaling service never receives file bytes and that local mode never falls back to TURN/cloud file relay.

## Honest product limitations

- Users need a shared board link to discover the same board; a website alone cannot silently discover every device on a Wi-Fi network.
- A peer's browser must be open/active enough to serve its copy. There is no guarantee of always-on availability.
- Two replicas are a target, not a guarantee when too few peers are online or storage is insufficient.
- If every device holding a file is offline, the file is temporarily unavailable.
- A user clearing browser storage can remove their replica without warning to other peers; periodic re-verification and replica repair are required.
- Direct LAN transfer is browser/network dependent. If it cannot connect, the product must report that instead of secretly sending files through the internet.
