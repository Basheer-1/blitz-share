# Blitz Share

**Fast, private, peer-to-peer file sharing — without uploading files to a central server.**

Blitz Share is a browser-based file transfer project built around WebRTC DataChannels. The signaling service coordinates peers; file contents are intended to travel directly between browsers whenever network conditions allow.

> Status: early development. The initial repository scaffold is not a production-ready transfer service.

## Project principles

- **Peer-to-peer by design:** the signaling server must never receive file contents or encryption keys.
- **Privacy first:** no central file storage, no analytics by default, and minimal signaling metadata.
- **Secure transport:** WebRTC DTLS protects DataChannel traffic. An additional application-layer encryption layer is planned.
- **Integrity:** transfers will include cryptographic integrity verification.
- **Honest networking:** direct connectivity depends on NAT/firewall conditions; TURN relaying may be required and can relay encrypted traffic.

## Planned capabilities

1. Direct-link transfers using a short-lived room.
2. Same-network-friendly connection establishment where browser networking permits it.
3. Chunked transfer with progress, cancellation, and large-file support.
4. Multi-file transfers and integrity checks.
5. Reconnection/resume and hardened signaling.
6. Responsive dark interface for desktop and mobile.

## Repository layout

```
apps/
  web/          Next.js application
  signaling/    WebSocket signaling service
packages/
  protocol/     Shared protocol types and validation
docs/           Architecture, security, threat model, deployment
```

## Development status

See [ROADMAP.md](./ROADMAP.md), [ARCHITECTURE.md](./docs/ARCHITECTURE.md), and [SECURITY.md](./docs/SECURITY.md).

## Security notice

Do not use this early-development version to transfer sensitive or irreplaceable data. Security claims will only be made for features that have been implemented, reviewed, and tested. Never put private keys, TURN credentials, or other secrets in source control.

## License

No license has been selected yet. All rights are reserved unless and until a license is added.
