# Blitz Share

**Fast, private, peer-to-peer file sharing — without uploading files to a central server.**

Blitz Share is a browser-based file transfer project built around WebRTC DataChannels. The signaling service coordinates peers; file contents travel directly between browsers whenever network conditions allow.

> Status: early development. Core transfer and verified-resume flows are implemented, but this project is not production-ready and has not completed independent security review or broad real-device testing.

## Project principles

- **Peer-to-peer by design:** signaling services never receive file contents or application encryption keys.
- **Privacy first:** no central file storage, no analytics by default, and minimal signaling metadata.
- **Secure transport:** WebRTC DTLS protects DataChannel traffic; each chunk is additionally encrypted with AES-256-GCM.
- **Integrity:** AES-GCM authenticates each chunk; a chained SHA-256 digest is checked across completed transfers and used to verify resumed source-file prefixes.
- **Honest networking:** direct connectivity depends on LAN, NAT, firewall, and browser behavior. Internet Sharing may use TURN to relay encrypted packets; Local Wi-Fi never silently falls back to cloud relays.

## Current capabilities

- Short, human-readable room codes with sender/receiver reconnect capabilities.
- Sender-side queued sends and automatic transfer start when the receiver becomes ready.
- WebRTC DataChannel transfer with chunking, backpressure, progress, multi-file support, and cancellation.
- AES-256-GCM encryption per chunk with fresh random IVs.
- OPFS disk-backed receive staging and save-to-device flow.
- Durable receiver checkpoints and source-verified resume.
- Bounded signaling-room rejoin and automatic bounded ICE restart attempts.

## Transfer modes

- **Internet Sharing:** room-code signaling with WebRTC and optional TURN fallback for devices on different networks.
- **Local Wi-Fi Sharing:** a separate roomless LAN mode. The web app is loaded from the normal HTTPS Blitz Share website; one computer runs the Local Host companion helper for local participant approval and signaling. File bytes travel directly between browsers over WebRTC DataChannels. No cloud file storage, public signaling service, STUN, or TURN is used in this mode. See [Local Wi-Fi mode](./docs/LOCAL-NETWORK.md).

## Remaining before v1

- TURN configuration and deployment hardening.
- Browser-level cryptographic, resume, and crash-recovery tests.
- Real-device, mobile-browser, network interruption, and multi-participant testing.
- Accessibility review, privacy notice, and independent security review.
- Production deployment and operational monitoring.

## TURN relay configuration

Blitz Share attempts a direct WebRTC connection first and uses TURN as a relay fallback when NAT or firewall rules prevent a direct route. Files remain end-to-end encrypted; the signaling service does not receive file contents. TURN relays encrypted traffic and the provider's bandwidth quota applies only when relay is used.

For Metered Open Relay, create a TURN credential in the Metered dashboard and copy its credential-scoped API key and app domain. Do not use the account-wide Secret Key. Configure these Vercel environment variables for Production and Preview, then redeploy:

- `NEXT_PUBLIC_METERED_APP_DOMAIN` — for example `yourappname.metered.live` (without `https://`)
- `NEXT_PUBLIC_METERED_API_KEY` — the API key shown for that individual TURN credential

The browser fetches the ICE server list before negotiation. If TURN is unavailable or not configured, Blitz Share falls back to STUN/direct connectivity; restrictive networks may still fail. Check the provider dashboard for current quota and usage.

## Repository layout

```
apps/
  web/          Next.js application
  signaling/    Internet room signaling service
  local-host/   LAN companion helper for local presence and peer signaling
packages/
  protocol/     Shared protocol types and validation
docs/           Architecture, security, resume, and development notes
```

## Development status

See [ROADMAP.md](./ROADMAP.md), [ARCHITECTURE.md](./docs/ARCHITECTURE.md), [SECURITY.md](./docs/SECURITY.md), [TRANSFER-RESUME.md](./docs/TRANSFER-RESUME.md), [DEPLOYMENT.md](./docs/DEPLOYMENT.md), and [LOCAL-NETWORK.md](./docs/LOCAL-NETWORK.md).

## Security notice

Do not use this early-development version to transfer sensitive or irreplaceable data. CI verifies dependency audit, typechecking, lint, builds, signaling authorization/rejoin, and source-prefix hash-chain tests, but it does not replace browser crash-recovery testing or an independent security review. Never put TURN credentials or unrelated secrets in source control.

## License

No license has been selected yet. All rights are reserved unless and until a license is added.
