# Security

## Security posture

Blitz Share is an early-development browser-to-browser transfer project. It has not received independent cryptographic review or broad real-device testing. Do not use it for sensitive or irreplaceable data until those checks are complete.

## Data path and cryptography

- File bytes travel over a WebRTC DataChannel; the signaling service forwards room and WebRTC negotiation messages only.
- WebRTC uses DTLS to encrypt the peer connection.
- Each file chunk is additionally encrypted in the browser with AES-256-GCM. Every chunk uses a fresh random 96-bit IV; the receiver authenticates and decrypts each chunk before writing plaintext to its local OPFS staging file.
- A chained SHA-256 digest is updated incrementally for each plaintext chunk and compared at the end of the transfer. It is also used as a durable resume checkpoint. This is not the conventional SHA-256(file) digest; AES-GCM provides per-chunk authenticated encryption.
- The 256-bit application key is carried in the URL fragment as `#key=...`. The browser does not send URL fragments in HTTP requests, and the application does not include the key in signaling messages.
- The sender reads and encrypts bounded chunks from the selected File object; the receiver writes chunks sequentially to OPFS rather than accumulating the complete file in memory.

## Verified resume and reconnect

- The receiver checkpoints the staged file every 32 chunks. Only the last committed offset and hash-chain state are advertised. Uncommitted tail bytes are truncated before a resume is accepted.
- The sender must reselect the original file and recompute the hash-chain over the entire committed prefix. A name/size match alone is insufficient. The receiver independently validates its checkpoint and confirms the exact transfer ID, offset, and digest before suffix bytes are accepted.
- Sender and receiver use independent random reconnect capabilities. The sender browser stores its own capability and a copy of the receiver invitation capability in local storage; the receiver capability is also carried in the share URL fragment. The sender registers the expected receiver capability when creating the room.
- The signaling server receives capabilities over the secure WebSocket connection to authenticate joins, hashes them with SHA-256, and stores only the hashes in its in-memory room reservations. It does not store the application encryption key or file bytes.
- Reconnect reservations expire after a five-minute disconnection grace period; idle rooms expire after fifteen minutes. Reservations are in memory, so restarting the signaling process loses them.

## What the service and peers can see

The signaling service sees room IDs, peer roles, reconnect capability values during join authentication, capability hashes retained in memory, and WebRTC signaling metadata (including SDP and ICE information). The browser requires WSS when the frontend is served over HTTPS and sends a small signaling heartbeat every 30 seconds while connected. It does not receive file bytes or the application AES key. STUN and network infrastructure may observe connection metadata and IP-related information. A TURN relay, when configured, would relay encrypted WebRTC traffic.

The other peer necessarily receives the file and can observe its name, size, MIME type, and transfer progress. The share link is a bearer credential: anyone who obtains the complete link can join as the intended receiver and has the key needed to decrypt the transfer.

## Key and browser limitations

- URL fragments are accessible to page JavaScript and browser extensions. A compromised frontend deployment, malicious extension, or compromised device can read the application key and reconnect capability.
- The sender reconnect capability and receiver invitation copy are stored in local storage and are accessible to same-origin JavaScript. Treat the sender browser profile as trusted.
- Share links and the sender's original tab URL should be kept private.
- OPFS data is local to the receiver's browser profile and subject to browser storage quota, eviction, and user-clearing behavior. A checkpoint is written every 32 chunks, so a crash may require retransmitting up to 31 chunks.
- Reconnect reservations are not durable across signaling-server restarts and are not available after their grace period expires.
- Only a public STUN server is configured. Some networks require TURN; those connections will fail until TURN is configured.

## Remaining security work

- Independent cryptographic and application security review.
- Automated tests currently cover signaling role authorization/rejoin and source-prefix hash-chain computation/boundaries. Still needed: key parsing, AES-GCM encryption/decryption, malformed frames, checkpoint tampering, and full resume mismatch integration tests.
- Real-device and cross-browser end-to-end testing, including browser crash and signaling restart scenarios.
- Schema validation for SDP and ICE payloads, distributed rate limiting, and abuse protection.
- TURN credential issuance with short TTL and deployment-specific configuration.
- Privacy notice, operational logging policy, and accessibility review.
- Production deployment and operational monitoring.

Report vulnerabilities privately to the repository owner rather than publishing exploit details.
