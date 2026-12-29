# Architecture

## Internet Sharing

1. Sender creates a cryptographically random room code and private reconnect capability.
2. Receiver joins the room and receives a separate reconnect capability.
3. Browsers connect to the public signaling service, which authorizes roles and forwards WebRTC offer, answer, and ICE metadata only.
4. Browsers establish a WebRTC DataChannel and exchange the application encryption key over that DTLS-protected channel.
5. File bytes travel directly between browsers in bounded chunks. The signaling service never receives file contents or the application key.
6. TURN may relay encrypted WebRTC packets if direct connectivity fails.

Legacy invite links remain supported. Their key and receiver capability remain in the URL fragment.

## Local Wi-Fi Sharing

1. Every device opens the Blitz Share web app from its normal HTTPS website.
2. The host computer runs the small `apps/local-host` companion helper. The helper binds to a LAN port and exposes only a health endpoint and a JSON WebSocket signaling channel.
3. On an explicit user action, the host browser contacts `http://127.0.0.1:<port>/health` to discover the host's private IPv4 addresses, then connects to `ws://127.0.0.1:<port>/local-signal`.
4. The host shares an invitation URL containing the selected private LAN address and a random join capability. Participants open that URL and request admission over `ws://<private-LAN-IP>:<port>/local-signal`.
5. The browser's Local Network Access permission gates the connection from the HTTPS website to the private LAN or loopback address. The helper allowlists exact website origins and the host approves every join request.
6. Approved peers create selective WebRTC connections only when a user chooses a peer. There is no full mesh of all participants.
7. File bytes travel directly between browsers over encrypted WebRTC DataChannels. The local helper forwards only control/signaling messages; it never receives or relays file payloads.

Local Wi-Fi does not use the public room-code signaling service, STUN, TURN, or cloud file storage. If a direct connection cannot be established, the app must report failure rather than silently falling back to the internet.

## Network behavior and limits

- A browser-only website cannot bind a listener on the user's LAN. The local helper provides the host-side signaling endpoint.
- Local Network Access permission support is browser- and version-dependent. Chromium-based browsers are the initial target; Firefox and Safari must be tested separately.
- Wi-Fi client isolation, guest networks, VLANs, firewalls, router/AP capacity, host CPU, and radio contention can prevent or degrade transfers.
- Fifty participants is a load-test target, not a guarantee. The implementation avoids a full mesh; peer connections are created selectively.

## Security layers

- WebRTC DataChannels use DTLS transport encryption.
- The application uses AES-256-GCM chunk encryption and SHA-256 integrity checks.
- Local helper WebSocket upgrades require an exact allowlisted HTTPS Origin.
- Local signaling validates message schemas, SDP/ICE sizes, and per-client signaling rates.
- Local join tokens are random, temporary capabilities. Display names are not authentication; the host must approve join requests.
- The local helper accepts JSON signaling/control messages only. No file payload endpoint exists.
- Do not expose the helper through router port forwarding. Configure the host firewall for the trusted private network only.
- Internet Sharing and Local Wi-Fi use separate transports and state; switching modes must not leak room capabilities, local peer IDs, or transfer keys.

## Current implementation

Internet Sharing supports room-code creation/joining, legacy invite restoration, sender-side queued sends, DataChannel key exchange, encrypted chunked transfer, integrity verification, disk-backed receiving, and verified resume.

Local Wi-Fi supports host discovery, participant join approval, a peer roster, peer-addressed local signaling, selective WebRTC sessions, file consent, encrypted chunked transfer, progress, save-to-device, and verified resume. Automated signaling protocol tests are present. Browser permission compatibility, real-device end-to-end tests, load tests, and independent security review remain outstanding.
