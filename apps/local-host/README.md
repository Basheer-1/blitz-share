# Blitz Share Local Host

This helper serves the static Blitz Share web export and provides local-only participant presence/signaling. It does not accept file payloads.

## Build

From the repository root:

```sh
npm install
npm run build:local-app
```

## Configure

Copy `.env.example` to `.env`, then provide:

- `LOCAL_TLS_KEY`: path to the HTTPS private key.
- `LOCAL_TLS_CERT`: path to the matching certificate, trusted by every participating device and valid for the hostname used to open the local site.
- `LOCAL_PORT`: optional, defaults to `4443`.
- `LOCAL_WEB_ROOT`: optional, defaults to `../../web/out` relative to this workspace.

The certificate must be trusted by the browsers on all participating devices. A self-signed certificate warning or a plain HTTP fallback is not an acceptable setup. Certificate issuance and trust distribution are not yet automated; this is a release blocker.

## Tests

```sh
npm run test:local-host
```

The current unit tests cover signaling-envelope validation, SDP/ICE bounds, and per-client signaling rate limits. End-to-end lobby and transfer tests are still required.

## Run

```sh
npm run dev:local
# or
npm run build:local
npm run start --workspace @blitz-share/local-host
```

Open the local HTTPS hostname on the host computer, then use the Local Wi-Fi page to start the lobby. Other devices must open the same local HTTPS hostname while connected to the same reachable LAN.

## Current limitations

- The local lobby supports one host, join approval, participant presence, and peer-addressed signaling.
- The `/local` page now creates selective WebRTC peer sessions and supports encrypted direct file transfer with per-file receiver approval, progress, and saving received files.
- The Local Wi-Fi UI exposes interrupted-transfer checkpoints and verified resume, with receiver approval before restoring a checkpoint.
- Trusted TLS certificate issuance for private LAN addresses is unresolved. The helper will not start without a certificate trusted by every participating browser; this is a release blocker.
- Real-device end-to-end transfer and multi-participant load tests have not yet passed.
- Do not expose this service to the public internet.
- The host must remain running for the local lobby to exist.
