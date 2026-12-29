# Blitz Share

**Fast, private, peer-to-peer file sharing — without uploading files to a central server.**

Blitz Share is a browser-based file transfer project built around WebRTC DataChannels. The signaling service coordinates peers; file contents travel directly between browsers whenever network conditions allow.

> Status: early development. The core transfer and verified-resume flows are implemented, but this project is not production-ready and has not completed independent security review or broad real-device testing.

## Project principles

- **Peer-to-peer by design:** the signaling server never receives file contents or the application encryption key. In room-code mode, the sender transfers the key only over the DTLS-protected WebRTC DataChannel after the peers connect.
- **Privacy first:** no central file storage, no analytics by default, and minimal signaling metadata.
- **Secure transport:** WebRTC DTLS protects DataChannel traffic. Each chunk is additionally encrypted with AES-256-GCM; in room-code mode, the application key is exchanged over the DTLS-protected DataChannel; legacy invite links keep it in the URL fragment, never in signaling messages.
- **Integrity:** AES-GCM authenticates each chunk; a chained SHA-256 digest is checked across the completed transfer and used to verify a resumed source-file prefix.
- **Honest networking:** direct connectivity depends on NAT/firewall conditions. TURN relaying may be required and can relay encrypted traffic.

## Current capabilities

- Short, human-readable room codes with sender/receiver reconnect capabilities.
- Sender-side queued sends: select files and start sending before the receiver joins; transfer begins automatically once the secure channel is ready.
- WebRTC DataChannel transfer with chunking, backpressure, progress, multi-file support, and cancellation.
- AES-256-GCM encryption per chunk with a fresh random IV.
- OPFS disk-backed receive staging and save-to-device flow.
- Durable receiver checkpoints and source-verified resume from the last committed offset.
- Bounded signaling-room rejoin within a five-minute grace period, provided the signaling process retains its in-memory room state.
- Automatic bounded ICE restart attempts for transient peer-connection failures.

## Transfer modes\n\n- **Internet Sharing:** the existing room-code + public signaling + WebRTC/TURN path for devices on different networks.\n- **Local Wi-Fi Sharing:** planned as a separate LAN-hosted mode with no room codes, no cloud signaling, and direct browser-to-browser file transfer on the local network. See [Local Wi-Fi mode](./docs/LOCAL-NETWORK.md). The temporary host is for local website delivery and signaling only; it must not receive file payloads in the normal direct path.\n\n## Remaining before v1

- TURN configuration and deployment hardening.
- Automated cryptographic and browser-level resume tests.
- Real-device, mobile-browser, network interruption, and crash-recovery testing.
- Accessibility review, privacy notice, and independent security review.
- Production deployment and operational monitoring.

## TURN relay configuration

Blitz Share attempts a direct WebRTC connection first and uses TURN as a relay fallback when NAT or firewall rules prevent a direct route. Files remain end-to-end encrypted; the signaling service does not receive file contents. TURN relays encrypted traffic and its provider's bandwidth quota applies only when relay is used.

For Metered Open Relay, create a TURN credential in the Metered dashboard and copy its credential-scoped API key and app domain (yourappname.metered.live). Do not use the account-wide Secret Key. Configure these Vercel environment variables for Production and Preview, then redeploy:

- NEXT_PUBLIC_METERED_APP_DOMAIN — for example yourappname.metered.live (without https://)
- NEXT_PUBLIC_METERED_API_KEY — the API key shown for that individual TURN credential

The browser fetches the ICE server list before negotiation. If the TURN provider is unavailable or not configured, Blitz Share falls back to STUN/direct connectivity and reports that TURN is unavailable; restrictive networks may still fail. Metered documents a free 20 GB/month TURN relay allowance; check the provider dashboard for current quota and usage.
## Repository layout

```
apps/
  web/          Next.js application
  signaling/    Internet room signaling service
  local-host/   HTTPS LAN host and local peer signaling service
packages/
  protocol/     Shared protocol types and validation
docs/           Architecture, security, resume, and development notes
```

## Development status

See [ROADMAP.md](./ROADMAP.md), [ARCHITECTURE.md](./docs/ARCHITECTURE.md), [SECURITY.md](./docs/SECURITY.md), [TRANSFER-RESUME.md](./docs/TRANSFER-RESUME.md), and [DEPLOYMENT.md](./docs/DEPLOYMENT.md).

## Security notice

Do not use this early-development version to transfer sensitive or irreplaceable data. CI verifies dependency audit, typechecking, lint, builds, signaling authorization/rejoin, and source-prefix hash-chain tests, but it does not replace browser crash-recovery testing or an independent security review. Never put TURN credentials or unrelated secrets in source control.

## License

No license has been selected yet. All rights are reserved unless and until a license is added.
