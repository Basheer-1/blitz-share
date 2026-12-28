# Blitz Share

**Fast, private, peer-to-peer file sharing — without uploading files to a central server.**

Blitz Share is a browser-based file transfer project built around WebRTC DataChannels. The signaling service coordinates peers; file contents are intended to travel directly between browsers whenever network conditions allow.

> Status: early development. The transfer flow is implemented, but this project is not yet production-ready and has not completed independent security review or real-device testing.

## Project principles

- **Peer-to-peer by design:** the signaling server must never receive file contents or encryption keys.
- **Privacy first:** no central file storage, no analytics by default, and minimal signaling metadata.
- **Secure transport:** WebRTC DTLS protects DataChannel traffic. Each chunk is additionally encrypted with AES-256-GCM; the key is carried only in the share URL fragment, not in signaling messages.
- **Integrity:** AES-GCM authenticates each chunk; a chained SHA-256 digest is checked across the completed transfer.
- **Honest networking:** direct connectivity depends on NAT/firewall conditions; TURN relaying may be required and can relay encrypted traffic.

## Planned capabilities

1. Direct-link transfers using a temporary signaling room.
2. WebRTC DataChannel transfers with chunking, backpressure, and progress.
3. Multi-file transfer with AES-256-GCM chunk encryption, incremental chained SHA-256 verification, and OPFS disk staging for received files.
4. Responsive dark interface for desktop and mobile.
5. Remaining work: cancellation, resume/retry, TURN configuration, automated security tests, OPFS quota handling, and independent review.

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
