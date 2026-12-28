# Security

## Current implementation

Blitz Share is an early-development browser-to-browser transfer project. Do not use it for sensitive or irreplaceable data until the implementation has received independent review and real-device testing.

- File bytes travel over a WebRTC DataChannel; the signaling service forwards room and WebRTC negotiation messages only.
- WebRTC DTLS encrypts the transport.
- Each file chunk is additionally encrypted with AES-256-GCM in the browser. Each chunk uses a fresh random 96-bit IV; the receiver authenticates and decrypts chunks before assembling the file.
- A chained SHA-256 digest is updated incrementally for each plaintext chunk and compared at the end of the transfer. This avoids buffering the entire file for a conventional one-shot SHA-256 calculation; it is not the standard SHA-256(file) digest. AES-GCM remains the per-chunk authenticity check.
- The 256-bit AES key is placed in the URL fragment (#key=...). Browsers do not send URL fragments in HTTP requests, and the application does not include the key in signaling messages.
- The receiver processes incoming DataChannel messages sequentially so asynchronous decryption does not reorder chunks.

## What the service can and cannot see

The signaling service needs to see the room ID and WebRTC signaling metadata (including SDP and ICE information) to connect peers. Network infrastructure and STUN services may observe connection metadata and IP-related information. A TURN relay, when configured, would relay encrypted WebRTC traffic.

The signaling service is not given the application AES key or plaintext file contents by the transfer protocol. This is not a guarantee against a compromised frontend, malicious browser extension, compromised device, or a malicious peer. The share link is a bearer credential: anyone who obtains the complete link can attempt to join the active room and has the key needed to decrypt its transfer.

## Key handling and browser limitations

- Never send an application encryption key to the signaling server.
- The URL fragment is accessible to page JavaScript and browser extensions. A compromised frontend deployment can read it.
- Anyone with the complete share link can decrypt the transfer. Share links privately and only with the intended receiver.
- The current implementation keeps received file chunks in browser memory and caps each file at 256 MiB.
- The sender currently reads each selected file into memory to calculate SHA-256 before sending.
- SHA-256 detects unexpected file-content changes; AES-GCM provides per-chunk authenticated encryption. SHA-256 is not a substitute for authentication of the sender's identity.

## Remaining security work

- Independent cryptographic and application security review.
- Automated tests for key parsing, encryption/decryption, malformed frames, and tampering.
- Real-device and cross-browser end-to-end testing.
- Schema validation for SDP and ICE payloads, distributed rate limiting, and abuse protection.
- TURN credential issuance with short TTL and deployment-specific configuration.
- Privacy notice and operational logging policy.
- Transfer cancellation, OPFS quota preflight/cleanup, and robust disconnect/retry behavior.

Report vulnerabilities privately to the repository owner rather than publishing exploit details.
