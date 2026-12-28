# Architecture

## High-level flow

1. Sender creates a high-entropy room identifier in the browser.
2. Both browsers connect to the signaling service and join that room.
3. The signaling service forwards WebRTC offer, answer, and ICE messages only.
4. Browsers establish a WebRTC DataChannel.
5. File bytes are sent over the DataChannel in bounded chunks.

The signaling service must never accept file bytes, file blobs, encryption keys, or download URLs.

## Network behavior

WebRTC attempts direct connectivity using ICE candidates. STUN can help discover reachable addresses. Some NAT and firewall combinations prevent a direct connection; a TURN server may then relay encrypted WebRTC packets. A relay is not the same as a file-storage service, but it does carry traffic and may observe connection metadata.

Browser APIs do not provide unrestricted LAN device discovery. The product can benefit from local ICE candidates when available, but must not promise automatic discovery of every device on the same Wi-Fi.

## Security layers

- WebRTC DataChannels use DTLS for transport encryption.
- A separate application-layer encryption design is planned; it must use authenticated encryption and a reviewed key exchange.
- Room identifiers are capabilities and must be generated with cryptographically secure randomness.
- Room expiry, payload limits, rate limits, origin restrictions, and abuse controls are required before public deployment.

## Current implementation

The initial web page is a visual shell with local file selection only. The signaling server supports room join and offer/answer/ICE forwarding. There is not yet a complete browser peer connection or file transfer implementation.
