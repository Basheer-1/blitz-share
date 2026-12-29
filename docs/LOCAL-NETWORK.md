# Local Wi-Fi mode

## Goal

Add a second, independent transfer mode alongside Internet Sharing. Local Wi-Fi mode is intended for people whose devices are already connected to the same LAN. It must not use the public room-code signaling service, TURN, or cloud file storage.

## User experience

1. One computer starts the temporary Blitz Share Local Host.
2. The host displays a local invitation link (a QR code can be added later). This is a link to the local website, not a room code or device-discovery prompt.
3. Every participant opens that same local website and chooses a display name.
4. Participants appear in a local participant list. No room code is created or entered.
5. A host or participant selects one approved peer and starts a selective direct WebRTC connection.
6. The sender chooses files. The receiver explicitly accepts or declines each file offer before any file bytes are sent. Accepted files travel over the encrypted, chunked DataChannel; the receiver sees progress and saves completed files.
7. The host can stop local sharing; the local session and temporary signaling state are cleared.

## Network architecture

- The browser application is served from the normal public HTTPS Blitz Share website. The host computer runs a small Node.js LAN companion helper (`apps/local-host`) for presence, join approval, and signaling only. Participants do not install software.
- The host service provides LAN-only participant presence, host approval, and local signaling addressed by ephemeral peer IDs. It is not a public internet room service.
- File bytes should travel over a direct browser-to-browser WebRTC DataChannel whenever the LAN and browser permit it. The local host must not receive, persist, or relay file contents in the normal path.
- Use a bounded transfer scheduler on each peer, DataChannel backpressure, chunked streaming, cancellation, integrity verification, and resumable checkpoints. Do not add arbitrary user-count, file-count, or file-size caps in application policy.
- If a direct connection cannot be established, report that clearly. Do not silently upload files to Vercel, Render, TURN, or another cloud service. A future optional LAN-host relay would need to be separately disclosed and explicitly enabled.

## Important browser and LAN constraints

- A browser-only page hosted on Vercel cannot bind a listener on a user's Wi-Fi network or accept inbound LAN connections. A host helper is still required for local presence and signaling.
- The website remains on HTTPS. From that secure origin, the browser connects to `ws://127.0.0.1:<port>` on the host computer and `ws://<private-LAN-IP>:<port>` on participant devices. Current Chromium Local Network Access guidance explicitly permits these local WebSocket destinations after the user grants the relevant Loopback Network or Local Network permission. The helper does not need to serve the website or provide a publicly trusted LAN certificate.
- Local-network client isolation, guest Wi-Fi, VLANs, firewall rules, router multicast policies, and access-point capacity can prevent devices from reaching one another. Fifty connected clients is a target for load testing, not a guarantee for every router.
- A LAN page served as plain `http://192.168.x.x` is not a secure context. The existing app uses Web Crypto, which is restricted to secure contexts; browsers also gate local-network requests behind secure-context rules. Therefore, do not ship an HTTP-only LAN origin or disable encryption as a workaround.
- Local Network Access is browser- and version-dependent. Chromium-based browsers are the initial target; Firefox and Safari behavior must be tested independently. The app must explain the permission request and only trigger the first local request from a user gesture. If the permission is unavailable or denied, show an actionable error instead of falling back to cloud signaling.\n- Do not weaken cryptography or tell users to disable browser protections to make the mode work.
- The LAN URL is an access capability: anyone on a reachable network who knows it may attempt to join. The host must display a short-lived join approval/host approval control and use unpredictable session and peer capabilities. Do not treat a display name as authentication.

## Security and reliability requirements

- Keep Internet Sharing and Local Wi-Fi as separate transports and state machines. Switching modes must close only the active mode and must never leak room tokens, local peer IDs, or transfer keys between modes.
- Use ephemeral peer IDs and short-lived host session capabilities. Validate origin/host, message schemas, payload sizes, and signaling rates.
- WebRTC DTLS protects the DataChannel. Preserve the existing application-layer AES-GCM and integrity verification where the secure browser APIs are available.
- Never persist received files on the host in direct mode. Use browser-side disk-backed receiving and verified resume where supported.
- A disconnect must be recoverable without restarting the entire application where possible. Queue transfers fairly so one sender cannot starve the other participants.
- Report natural limits honestly: throughput depends on the slowest Wi-Fi link, access point, host CPU, browser memory/storage, and simultaneous transfers. "No artificial caps" does not mean unlimited physical capacity.

## Release gates

- Added unit tests for local signaling envelope validation, SDP/ICE payload bounds, and per-client signaling rate limits. Automated integration tests for presence, join approval, peer authorization, signaling isolation, disconnect cleanup, transfer queue fairness, and malformed WebSocket messages remain outstanding.
- Typecheck, lint, production build, dependency audit, and protocol tests.
- Real-device tests with at least 2, 10, 25, and 50 participants across desktop and mobile browsers.
- Verify that file payloads never reach the local host service or any cloud service in direct mode.
- Test on a router with client isolation enabled and document the expected, actionable failure message.
- Do not merge to the default branch or deploy as production until these gates pass.

## Current implementation checkpoint

`apps/local-host` is an HTTP LAN companion service (no file payload endpoint) that reports private IPv4 addresses, supports one temporary host, join requests with host approval, participant roster updates, and peer-addressed signaling. The browser application itself is served from the HTTPS Blitz Share website; the browser Local Network permission gates access to the helper. The `/local` page provides the host/participant lobby UI and invitation link. The shared P2P engine supports injected local signaling and local-only ICE configuration (no STUN/TURN fetch). `local-transfer.ts` creates selective peer sessions; the UI supports file selection, per-file receiver approval/decline, encrypted chunked DataChannel transfer, progress, and saving received files. File payloads are not sent through the local host. Resume/checkpoint UI now lists interrupted receiver checkpoints, verifies the selected source file against the saved hash chain, and asks the receiver to approve before restoring and resuming. Real-device end-to-end tests remain outstanding. Browser Local Network permission behavior and cross-browser compatibility remain unverified on real devices and block release. The local signaling control channel is limited to 64 KiB per message; this is a protocol safety bound, not a file-size limit. The helper binds to the LAN port and must not be exposed through router port forwarding; configure the host firewall for the trusted private network only.
