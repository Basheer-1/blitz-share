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

## Run

```sh
npm run dev:local
# or
npm run build:local
npm run start --workspace @blitz-share/local-host
```

Open the local HTTPS hostname on the host computer, then use the Local Wi-Fi page to start the lobby. Other devices must open the same local HTTPS hostname while connected to the same reachable LAN.

## Current limitations

- The local lobby supports one host, join approval, and participant presence.
- Multi-peer WebRTC negotiation and file transfer are not implemented yet.
- Do not expose this service to the public internet.
- The host must remain running for the local lobby to exist.
