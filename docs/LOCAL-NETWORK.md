# Local Wi-Fi mode

## Goal

Provide a separate roomless file-sharing mode for devices already connected to the same reachable LAN. It must not use public room-code signaling, STUN, TURN, or cloud file storage.

## User experience

1. Every device opens the Blitz Share HTTPS website.
2. The host starts the Local Host helper on one computer and selects **Find local host** in the website.
3. The website contacts the helper on loopback, discovers its private IPv4 addresses, and lets the host select the correct Wi-Fi/LAN interface if multiple addresses exist.
4. The host starts a temporary session and shares an invitation URL. The URL opens the normal Blitz Share website and carries the host's private LAN address plus a temporary join capability.
5. Participants open the link, enter a display name, and request to join. Their browser asks for Local Network permission before opening a WebSocket to the host.
6. The host approves or rejects each join request.
7. A user selects an approved peer and starts a selective direct WebRTC connection. There is no room code and no automatic nearby-device discovery.
8. The sender chooses files. The receiver accepts or declines each file before bytes are sent. Accepted files travel over the encrypted DataChannel; the receiver sees progress and saves completed files.
9. The host can stop sharing; temporary lobby state is cleared.

## Network architecture

- The web application is served from the normal public HTTPS Blitz Share website. Only the host operator runs `apps/local-host`; participants do not install software.
- The helper binds to the host's LAN interfaces and exposes:
  - `GET http://127.0.0.1:<port>/health` for host-side discovery of private IPv4 addresses.
  - `ws://127.0.0.1:<port>/local-signal` for the host browser.
  - `ws://<private-LAN-IP>:<port>/local-signal` for participant browsers.
- The helper allowlists exact HTTPS website origins. WebSocket upgrades from other origins are rejected.
- Current Chromium Local Network Access guidance explicitly describes local WebSocket connections from an HTTPS page to private IP literals and loopback addresses, gated by `local-network` and `loopback-network` permission prompts. The first connection must be initiated from a clear user gesture. The helper does not need to serve the website or provide a browser-trusted certificate.
- File bytes travel directly between browsers over WebRTC DataChannels. The helper handles only presence, join approval, and peer-addressed signaling.
- Local Wi-Fi uses local-only ICE configuration; no STUN/TURN fetch is made. If a direct connection cannot be established, report that clearly. Never silently upload files to Vercel, Render, TURN, or another cloud service.
- Use bounded transfer scheduling, DataChannel backpressure, chunked streaming, cancellation, integrity verification, and resumable checkpoints. Do not add arbitrary user-count, file-count, or file-size caps in application policy.

## Browser and LAN constraints

- Local Network Access permission support and WebSocket mixed-content exceptions vary by browser and version. Chrome 147+ documents LNA permission prompts for WebSocket connections; Chromium-based browsers are the initial target, but Brave/Edge rollout must be verified on actual builds. Firefox and Safari behavior must be tested independently before claiming support.
- The website must be loaded from HTTPS. Insecure top-level pages cannot request Local Network Access permission.
- The host browser needs loopback permission to contact `127.0.0.1`; participant browsers need local-network permission to contact the host's private LAN IP.
- If a permission is denied or unsupported, show an actionable error. Do not bypass browser warnings, disable security, or fall back to cloud signaling.
- Wi-Fi client isolation, guest networks, VLANs, firewall rules, router/AP capacity, host CPU, and radio contention can prevent or degrade transfers.
- Fifty participants is a load-test target, not a guarantee for every router or access point.

## Security and reliability requirements

- Keep Internet Sharing and Local Wi-Fi as separate transports and state machines.
- Use ephemeral peer IDs and random temporary join capabilities. Display names are not authentication; the host approves every participant.
- Validate exact Origin allowlists, message schemas, payload sizes, and signaling rates.
- WebRTC DTLS protects DataChannels. Preserve application AES-GCM and integrity verification.
- Never persist received files on the host in direct mode. Use browser-side disk-backed receiving and verified resume where supported.
- The helper must not expose a file upload/download endpoint. Do not configure router port forwarding; restrict its port to the trusted private network with the host firewall.
- A disconnect should be recoverable where possible. Selective peer sessions avoid a 1,225-connection full mesh at 50 participants.

## Release gates

- Unit tests for signaling envelope validation, SDP/ICE bounds, and per-client signaling rate limits.
- Integration tests for helper discovery, exact Origin allowlist, presence, join approval, peer authorization, signaling isolation, disconnect cleanup, and malformed WebSocket messages.
- Browser permission and connection tests on Chrome desktop/Android, Brave, Edge, Firefox, and Safari.
- Real-device end-to-end transfers with at least 2 participants, then load tests at 10, 25, and 50 participants.
- Verify file payloads never reach the local helper or any cloud service in direct mode.
- Test client-isolated Wi-Fi and show a clear actionable failure message.
- Do not merge to the default branch or deploy as production until these gates pass.

## Current implementation checkpoint

The feature branch now serves the app from the HTTPS Blitz Share website and uses a LAN companion helper for local control. The helper discovers private IPv4 addresses, supports one temporary host, join requests with host approval, participant presence, and peer-addressed signaling. The browser opens the helper through Local Network Access-gated HTTP/WebSocket connections. The `/local` page supports selective peer sessions, per-file receiver approval/decline, encrypted chunked DataChannel transfer, progress, saving, and verified resume. The local helper does not receive file bytes. CI typecheck, lint, dependency audit, signaling tests, local protocol tests, and builds must pass before considering this stage stable. Real-device browser-permission tests, end-to-end LAN transfer tests, and 2/10/25/50-participant load tests remain outstanding.
