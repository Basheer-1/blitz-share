# Security

## Current status

This repository is an early development scaffold. The UI does not transfer files yet. The signaling service is not production hardened. Do not use it for sensitive data.

## Implemented safeguards in the initial signaling scaffold

- WebSocket message size cap.
- Binary messages rejected.
- Basic per-connection message rate cap.
- Room ID format validation.
- Two peers per room.
- Room capacity and inactivity expiry.
- Signaling payload size cap.
- No file-transfer endpoint or file persistence.

## Required before public production use

- Strict allowed-origin policy and deployment-specific host validation.
- Schema validation for SDP and ICE payloads, not just object checks.
- Distributed rate limiting and abuse protection.
- Room creation/join authorization and anti-enumeration controls.
- Connection and handshake timeouts.
- TURN credential issuance with short TTL.
- Dependency auditing, automated tests, and security review.
- Application-level encryption and key handling review.
- Privacy notice and operational logging policy.

## Key handling principles

Never send an application encryption key to the signaling server. If a URL fragment is used to carry a key, remember that fragments are available to page JavaScript and can be exposed by browser extensions or compromised frontend code. Do not claim end-to-end security until the complete key exchange, implementation, and threat model have been reviewed.

Report vulnerabilities privately to the repository owner rather than publishing exploit details.
