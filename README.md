# Blitz Share

**Fast, private, peer-to-peer file sharing — without uploading files to a central server.**

Blitz Share is a browser-based file transfer project built around WebRTC DataChannels. The signaling service coordinates peers; file contents travel directly between browsers whenever network conditions allow.

> Status: early development. Core transfer and verified-resume flows are implemented, but this project is not production-ready and has not completed independent security review or broad real-device testing.

## Project principles

- **Peer-to-peer by design:** signaling services never receive file contents or application encryption keys.
- **Privacy first:** no central file storage, no analytics by default, and minimal signaling metadata.
- **Secure transport:** WebRTC DTLS protects DataChannel traffic; each chunk is additionally encrypted with AES-256-GCM.
- **Integrity:** AES-GCM authenticates each chunk; a chained SHA-256 digest is checked across completed transfers and used to verify resumed source-file prefixes.
- **Honest networking:** direct connectivity depends on LAN, NAT, firewall, and browser behavior. Internet Sharing may use TURN to relay encrypted packets; local board mode must never silently fall back to cloud file relay.

## Current capabilities

- Short, human-readable room codes with sender/receiver reconnect capabilities.
- Sender-side queued sends and automatic transfer start when the receiver becomes ready.
- WebRTC DataChannel transfer with chunking, backpressure, progress, multi-file support, and cancellation.
- AES-256-GCM encryption per chunk with fresh random IVs.
- OPFS disk-backed receive staging and save-to-device flow.
- Durable receiver checkpoints and source-verified resume.
- Bounded signaling-room rejoin and automatic bounded ICE restart attempts.
- Distributed LAN Board foundation: equal-peer board membership, live catalogue metadata, presence leases, replica announcements, IndexedDB-persisted catalogue and deletion history, and targeted signaling.
- Browser-local OPFS file storage with per-chunk SHA-256 manifest verification.
- Selective, local-only WebRTC peer sessions with board-derived AES-GCM keys and bidirectional file requests.
- Receiver-approved replication with verified-copy acknowledgements; per-browser catalogue metadata and deletion history survive signaling restarts.

## Transfer modes

- **Internet Sharing:** room-code signaling with WebRTC and optional TURN fallback for devices on different networks.
- **Distributed LAN Board (active implementation):** equal participants share one live file catalogue; anyone can upload, download, or request deletion. Browsers store verified replicas locally and exchange file bytes directly over WebRTC. The website uses lightweight coordination for board discovery, presence, catalogue metadata, and WebRTC signaling only; no file payloads are uploaded to that service. No dedicated host computer or desktop helper is required. See [Distributed LAN Board architecture](./docs/DISTRIBUTED-LAN-BOARD.md).
- **Legacy Local Wi-Fi prototype:** the feature branch also contains an earlier host/helper implementation. It is a prototype, not the target product architecture, and must not be presented as the final user experience.

## Remaining before v1

- Implement and validate the distributed LAN board protocol, peer discovery/bootstrap, presence, and catalogue reconciliation.
- Complete replica placement/repair, durable catalogue recovery across all peers, and browser-level quota/crash-recovery tests.
- Prove direct same-Wi-Fi WebRTC connectivity on supported browsers and networks without cloud file relay.
- Browser-level cryptographic, resume, quota, crash-recovery, and multi-peer tests.
- Real-device, mobile-browser, network interruption, and 2/10/25/50 participant load testing.
- TURN configuration and deployment hardening for Internet Sharing.
- Accessibility review, privacy notice, and independent security review.

## TURN relay configuration

Blitz Share attempts a direct WebRTC connection first and uses TURN as a relay fallback when NAT or firewall rules prevent a direct route. Files remain end-to-end encrypted; the signaling service does not receive file contents. TURN relays encrypted traffic and the provider's bandwidth quota applies only when relay is used.

For Metered Open Relay, create a TURN credential in the Metered dashboard and copy its credential-scoped API key and app domain. Do not use the account-wide Secret Key. Configure these Vercel environment variables for Production and Preview, then redeploy:

- `NEXT_PUBLIC_METERED_APP_DOMAIN` — for example `yourappname.metered.live` (without `https://`)
- `NEXT_PUBLIC_METERED_API_KEY` — the API key shown for that individual TURN credential

The browser fetches the ICE server list before negotiation. If TURN is unavailable or not configured, Blitz Share falls back to STUN/direct connectivity; restrictive networks may still fail. Check the provider dashboard for current quota and usage. TURN is for Internet Sharing only; the distributed LAN board must not relay file payloads through TURN.

## Repository layout

```
apps/
  web/          Next.js application
  signaling/    Internet room + distributed board signaling service
  local-host/   Legacy LAN companion prototype; not the target architecture
packages/
  protocol/     Shared protocol types and validation
docs/           Architecture, security, resume, and development notes
```

## Development status

See [ROADMAP.md](./ROADMAP.md), [ARCHITECTURE.md](./docs/ARCHITECTURE.md), [DISTRIBUTED-LAN-BOARD.md](./docs/DISTRIBUTED-LAN-BOARD.md), [SECURITY.md](./docs/SECURITY.md), [TRANSFER-RESUME.md](./docs/TRANSFER-RESUME.md), and [DEPLOYMENT.md](./docs/DEPLOYMENT.md).

## Security notice

Do not use this early-development version to transfer sensitive or irreplaceable data. CI verifies dependency audit, typechecking, lint, builds, signaling authorization/rejoin, and source-prefix hash-chain tests, but it does not replace browser crash-recovery testing or an independent security review. Never put TURN credentials or unrelated secrets in source control.

## License

No license has been selected yet. All rights are reserved unless and until a license is added.
