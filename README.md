# Blitz Share

**Fast, private, peer-to-peer file sharing — without uploading files to a central server.**

Blitz Share is a browser-based file transfer project built around WebRTC DataChannels. The signaling service coordinates peers; file contents travel directly between browsers whenever network conditions allow.

> Status: early development. The core transfer and verified-resume flows are implemented, but this project is not production-ready and has not completed independent security review or broad real-device testing.

## Project principles

- **Peer-to-peer by design:** the signaling server never receives file contents or the application encryption key.
- **Privacy first:** no central file storage, no analytics by default, and minimal signaling metadata.
- **Secure transport:** WebRTC DTLS protects DataChannel traffic. Each chunk is additionally encrypted with AES-256-GCM; the application key is carried in the share URL fragment, not in signaling messages.
- **Integrity:** AES-GCM authenticates each chunk; a chained SHA-256 digest is checked across the completed transfer and used to verify a resumed source-file prefix.
- **Honest networking:** direct connectivity depends on NAT/firewall conditions. TURN relaying may be required and can relay encrypted traffic.

## Current capabilities

- Direct-link rooms with separate sender and receiver reconnect capabilities.
- WebRTC DataChannel transfer with chunking, backpressure, progress, multi-file support, and cancellation.
- AES-256-GCM encryption per chunk with a fresh random IV.
- OPFS disk-backed receive staging and save-to-device flow.
- Durable receiver checkpoints and source-verified resume from the last committed offset.
- Bounded signaling-room rejoin within a five-minute grace period, provided the signaling process retains its in-memory room state.
- Automatic bounded ICE restart attempts for transient peer-connection failures.

## Remaining before v1

- TURN configuration and deployment hardening.
- Automated cryptographic and browser-level resume tests.
- Real-device, mobile-browser, network interruption, and crash-recovery testing.
- Accessibility review, privacy notice, and independent security review.
- Production deployment and operational monitoring.

## Repository layout

```
apps/
  web/          Next.js application
  signaling/    WebSocket signaling service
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
