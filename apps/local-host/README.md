# Blitz Share Local Host

This small companion helper runs on the sender/host computer. It provides local participant presence, host approval, and peer-addressed signaling only. The browser app itself is loaded from the normal HTTPS Blitz Share website. The helper does not serve the website and never receives file payloads.

## Requirements

- Node.js 22 or newer.
- Host computer and participants connected to the same reachable Wi-Fi/LAN.
- A secure Chromium-based browser with Local Network Access permission support for WebSocket connections (Chrome 147+ is the documented baseline for WebSocket gating). Brave and Edge should be tested on their installed versions; do not assume identical rollout timing. Firefox and Safari are not release targets until separately tested.

## Build

From the repository root:

```sh
npm install
npm run build:local
```

## Configure

Copy `.env.example` to `.env` and set `LOCAL_ALLOWED_ORIGINS` to the exact HTTPS origins permitted to control this helper. The example includes the production website, the current Vercel preview alias, and localhost for development.

Do not use a wildcard origin. Add or remove exact origins deliberately. The local helper uses TCP port `4443` so the website can discover it automatically.

## Run

```sh
npm run dev:local
# or
npm run build:local
npm run start --workspace @blitz-share/local-host
```

Keep the helper running on the host computer. Open the HTTPS Blitz Share website on that computer and select **Find local host**, then **Start local host**. The browser will ask for Local Network/Loopback permission. Allow it so the website can contact the helper.

The host UI displays the private IPv4 address to share. Other devices open the same HTTPS website using the invitation link. Their browsers will ask for Local Network permission before connecting to the host's local WebSocket endpoint.

## Network and security model

- The helper binds to the host's network interfaces on the configured port. Permit that port on the host firewall only for the trusted private network; do not configure router port forwarding.
- The browser connects to `http://127.0.0.1:<port>/health` to discover host addresses, and to `ws://<private-lan-ip>:<port>/local-signal` for the lobby.
- The website must be loaded from HTTPS. The browser's Local Network Access permission gates the HTTP/WebSocket connection to private LAN or loopback addresses; no self-signed certificate installation or browser warning bypass is required.
- The helper accepts only exact origins configured in `LOCAL_ALLOWED_ORIGINS`. The host still approves each join request; invitation tokens are random and temporary.
- The helper accepts JSON signaling/control messages only. File bytes travel over direct browser-to-browser WebRTC DataChannels and are not relayed through this helper.
- Local Network Access support varies by browser and version. If the browser does not support or the user denies the permission, local mode cannot connect. Do not disable browser security to work around this.

## Tests

```sh
npm run test:local-host
```

The unit tests cover signaling-envelope validation, SDP/ICE bounds, and per-client signaling rate limits. End-to-end lobby, browser permission, file-transfer, and multi-participant tests are still required.

## Current limitations

- One host session per helper process.
- No real-device end-to-end transfer or multi-participant load test has passed yet.
- Browser permission prompts and compatibility must be verified on Chrome desktop/Android, Brave, Edge, Firefox, and Safari before widening support.
- Fifty participants remain a load-test target, not a promise for every router/access point.
