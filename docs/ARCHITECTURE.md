# Architecture

## High-level flow

1. Sender creates a cryptographically random, 10-character room code and a private sender reconnect token.
2. Sender selects files and may queue the transfer immediately; the sender waits for a receiver without requiring a pre-connected peer.
3. Receiver enters the room code and creates a private receiver reconnect token.
4. Both browsers connect to the signaling service. It authorizes the sender/receiver roles and forwards WebRTC offer, answer, and ICE messages only.
5. Browsers establish a WebRTC DataChannel. The sender sends the application AES-256-GCM key over that DTLS-protected channel; the receiver acknowledges that it is ready.
6. File bytes travel directly between browsers in bounded chunks. The signaling service never receives file contents or the application key.

Legacy invite links remain supported for existing rooms. Their key and receiver capability remain in the URL fragment.

## Network behavior

WebRTC ICE attempts direct connectivity and can select local host candidates when both browsers are on the same LAN and the browser/network exposes usable candidates. STUN helps discover reachable addresses. Some NAT and firewall combinations prevent a direct connection; a TURN server may then relay encrypted WebRTC packets.

Browser APIs do not provide unrestricted LAN device discovery. A browser-only website cannot silently discover every receiver on the same Wi-Fi or guarantee a no-code local pairing flow. The receiver must open Blitz Share and join the sender's room code. Once paired, the browser attempts the best available direct route; on the same WLAN this is commonly a local peer-to-peer path. The signaling server coordinates setup only.

## Security layers

- WebRTC DataChannels use DTLS transport encryption.
- The application AES-256-GCM key is sent only inside the established DataChannel in room-code mode; it is not sent through the signaling WebSocket.
- Room codes are random and short-lived. Sender and receiver reconnect capabilities are separate and never displayed as room codes.
- The receiver can claim the receiver role only after a sender has created the room.
- Signaling payload limits, origin restrictions, room limits, rate limits, and expiry bound the public signaling service.
- Room codes are invitations: only share them with the intended receiver. Do not use this early-development version for sensitive or irreplaceable data before independent security review.

## Current implementation

The web app supports short room-code creation/joining, legacy invite-link restoration, sender-side queued file sending, DataChannel key exchange, chunked encrypted transfer, integrity verification, disk-backed receiving, and verified resume. Signaling forwards connection metadata only; it does not store or relay file contents.
\n\n## Separate transfer modes\n\nInternet Sharing continues to use the public room-code signaling service and optional TURN fallback. Local Wi-Fi Sharing is a separate transport: a temporary LAN host serves the local app and coordinates peer presence/signaling without room codes. File payloads must remain on direct browser-to-browser WebRTC DataChannels and must not pass through the host or cloud. The local-mode design and browser/LAN constraints are specified in [LOCAL-NETWORK.md](./LOCAL-NETWORK.md).\n