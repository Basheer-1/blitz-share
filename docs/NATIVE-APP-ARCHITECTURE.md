# Native App Architecture (Android, Windows, Linux)

## Product decisions

- Flutter UI shared across Android, Windows, and Linux.
- Rust owns portable transfer orchestration, protocol types, cryptography, integrity, queueing, and resumable-transfer state.
- Platform adapters own operating-system discovery, advertising, peer-to-peer connection setup, background execution, permissions, and Downloads integration.
- Nearby discovery starts when the app becomes available; visibility defaults to Everyone and uses the operating-system device name.
- Background discovery uses a Balanced power profile. A peer is removed after 10 seconds without a fresh presence signal.
- Screen lock does not stop discovery where the OS permits it, but incoming requests wait until the device is unlocked.
- Every incoming transfer requires an explicit Accept or Reject. There is no PIN prompt and no auto-accept.
- Accepted transfers can run independently in parallel. The scheduler applies fair bandwidth/concurrency limits; users do not get manual pause/cancel controls.
- Files are saved to the platform Downloads location. The app keeps sent/received history and verifies completed files.
- No hotspot creation, router dependency, internet relay, or cloud file storage is part of Offline Sharing.

## Layering

```
Flutter UI (Dart)
  - Nearby devices, send flow, incoming requests, transfer progress, history
  - App lifecycle and user preferences
          |
          | typed FFI boundary
          v
Rust core (portable)
  - Device/session models and capability negotiation
  - Secure session state machine
  - Transfer queue, chunk streaming, retry/resume orchestration
  - Integrity verification and history models
          |
          | platform adapter interface
          v
Native platform adapters
  Android: Kotlin + Android BLE / Wi-Fi P2P / foreground service APIs
  Windows: WinRT BLE / Wi-Fi Direct APIs + tray/background lifecycle
  Linux: BlueZ + NetworkManager/nmcli D-Bus integration + desktop lifecycle
```

Current implementation note: the Rust crate is presently a tested domain/transport-policy slice and is not yet bound to Flutter through FFI. The Android prototype currently implements its ECDH/AES-GCM record channel and transfer framing in Kotlin. Consolidating portable protocol/crypto orchestration into Rust and connecting it to Flutter is future integration work; Windows and Linux adapters must not be represented as implemented before that work is complete.

The Rust core must not pretend that an operating-system transport exists. Platform adapters report concrete capabilities and errors; the core selects only a transport actually offered by the current device pair.

## Discovery and connection

1. Start low-power BLE discovery/advertising when visibility is enabled and permissions allow it.
2. Advertise a versioned BlitzShare service identity and ephemeral session metadata; do not broadcast filenames or personal data.
3. Discover compatible BlitzShare peers. Other protocol families (including Quick Share) are handled by separate adapters, not treated as generic BLE devices.
4. Negotiate a direct transport supported by both peers. Prefer Wi-Fi Direct where available; evaluate Wi-Fi Aware only where both OS and hardware expose it.
5. Establish an authenticated encrypted session using ephemeral keys. No user-visible PIN is required; cryptographic authentication and replay protection remain mandatory.
6. Remove stale peers after 10 seconds without a valid presence update.

BLE is a discovery/control channel, not the bulk data path. Large files use a negotiated direct Wi-Fi peer-to-peer transport. Bluetooth-only file transfer is not a substitute for Wi-Fi Direct for large files.

### Rust transport negotiation slice

The portable core now implements and tests a strict capability intersection:
- Wi-Fi Direct wins when both peers advertise it.
- Wi-Fi Aware is selected only when Wi-Fi Direct is not common and both peers advertise Wi-Fi Aware.
- If neither direct transport is common, negotiation fails explicitly.
- Bluetooth file transfer, hotspot, and cloud relay are never silently selected as fallbacks.

This is policy logic only; it does not create an OS-level Wi-Fi Direct or Wi-Fi Aware connection. Platform adapters must report real device capabilities before this function is called.

## Current Android discovery and Wi-Fi Direct slice

The Android adapter advertises and scans for the versioned BlitzShare BLE service UUID using balanced BLE modes. It also uses Android WifiP2pManager to discover Wi-Fi Direct peers, reports peer names/status to Flutter, and lets the user initiate a Wi-Fi Direct connection to a selected P2P peer. Connection-state broadcasts are surfaced to Flutter with group-owner information. After group formation, the group owner opens a temporary TCP listener and the other peer connects to it. Both sides exchange ephemeral P-256 ECDH public keys and nonces, derive directional AES-256-GCM record keys with HKDF-SHA256, then exchange a versioned session hello inside the encrypted channel. This protects records against passive interception and tampering, but it does not authenticate peer identity: an active first-contact MITM remains possible until TOFU/key verification is implemented. BLE peers expire after ten seconds without an update.

The Android manifest declares BLE and Wi-Fi Direct capabilities and API-appropriate nearby-device permissions. Runtime permission requests distinguish Android 12+ Bluetooth permissions, Android 13+ NEARBY_WIFI_DEVICES, and location permission required for pre-Android-13 Wi-Fi Direct discovery. A connected-device foreground service owns balanced BLE scan/advertising and Wi-Fi Direct peer discovery independently of the Activity, retains a peer snapshot across Activity recreation, and requests sticky restart if Android restarts the service. Force-stop and task removal stop discovery. Transfer sockets are still Activity-owned and are not recovered after process death.

The Android foreground Activity now exposes send and receive modes over the encrypted record channel. The receiver is explicitly put into receive mode and must approve each file offer before bytes are written. Files stream in bounded 256 KiB chunks, progress is surfaced to Flutter, SHA-256 is checked before publishing, partial files remain in app-private storage for retry, and verified files are published through MediaStore into public Downloads/BlitzShare. This remains a one-transfer-at-a-time flow; the sender and receiver choose their respective modes. A generic Wi-Fi Direct peer is not assumed to run BlitzShare; the UI labels its app compatibility as unverified. Successful Wi-Fi Direct group formation is only a link-layer connection; the encrypted session hello must also complete before the app reports a ready session.

## Quick Share interoperability

Quick Share compatibility is an investigation track, not a prerequisite for Blitz-to-Blitz functionality. Google does not provide a general official cross-platform SDK for this product. Any interoperability adapter must be isolated, versioned, legally reviewed, and tested against real devices. Do not claim compatibility based only on BLE advertisement detection. If no interoperable transport can be negotiated, show the peer as unsupported rather than silently falling back to a hotspot or internet relay.

## Transfer behaviour

- Receiver approval is mandatory for every incoming file or batch.
- If the screen is locked, queue the request for presentation after unlock; do not write file bytes before approval.
- Each accepted receiver gets an independent transfer session and progress state.
- Multiple transfers may run concurrently under bounded scheduling.
- Persist receiver checkpoints and verify the sender's source prefix before resuming.
- Verify final content with SHA-256 before marking a receive as complete.
- Never overwrite an existing Downloads file; resolve name collisions safely.
- History records device name, file name, size, timestamp, direction, and terminal status.

## Background and power

- Balanced is the default discovery profile: OS-appropriate low-power scanning with bounded bursts and event-driven UI updates.
- Android background discovery must respect runtime permissions, foreground-service types, notification requirements, and vendor battery restrictions.
- Windows and Linux background/tray behaviour must be explicit and must not imply that a terminated process remains discoverable.
- Force-stop, process termination, disabled Bluetooth/Wi-Fi, unsupported adapters, and revoked permissions are surfaced as capability/status states.

## Security requirements

- No user-visible PIN does not mean unauthenticated transport.
- Use authenticated key exchange with ephemeral session keys, replay protection, and forward secrecy where supported.
- Encrypt transfer data with an AEAD construction; never invent or hand-roll cryptographic primitives.
- Bind approval to the authenticated peer and exact file manifest.
- Validate filenames, sizes, chunk offsets, and all untrusted protocol messages.
- Keep private keys and transfer secrets out of logs, analytics, notifications, and discovery advertisements.

## Milestones

1. Native Flutter shell and typed platform/core boundary.
2. Rust domain models and protocol/state-machine tests.
3. Android Blitz-to-Blitz BLE discovery and Wi-Fi Direct connection.
4. Android direct transfer, approval, Downloads, integrity, and resume (wired; physical-device validation pending).
5. Windows adapter and cross-platform Android/Windows testing.
6. Linux adapter and Android/Windows/Linux testing.
7. Quick Share interoperability research and isolated adapter spike.
8. Background, power, interruption, multi-receiver, and security validation.

## Non-goals for the first implementation slice

- No changes to the existing Next.js web app or Render signaling service.
- No Quick Share compatibility claims until real interoperability tests pass.
- No hotspot fallback, cloud relay, account system, or auto-accept.
