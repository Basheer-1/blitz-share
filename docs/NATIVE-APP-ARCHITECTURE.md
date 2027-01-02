# Native App Architecture (Android, Windows, Linux)

## Product decisions

- Flutter UI shared across Android, Windows, and Linux.
- Rust owns portable domain models, direct-transport capability policy, and a bounded FIFO outgoing-transfer scheduler. Android file streaming and checkpoint handling remain Kotlin.
- Platform adapters own operating-system discovery, advertising, peer-to-peer connection setup, background execution, permissions, and Downloads integration.
- Nearby discovery starts when the app becomes available; visibility defaults to Everyone and uses the operating-system device name.
- Background discovery uses a Balanced power profile. A peer is removed after 10 seconds without a fresh presence signal.
- Every incoming transfer requires an explicit Accept or Reject. There is no PIN prompt and no auto-accept.
- A Wi-Fi Direct group owner can host multiple authenticated BlitzShare peer sessions, and the UI can select a connected recipient. A client joins one group owner. Transfers are serialized one at a time across the group; concurrent scheduling remains future work.
- Files are saved to the platform Downloads location. Android received files are SHA-256 verified before publishing.
- No hotspot creation, router dependency, internet relay, or cloud file storage is part of Offline Sharing.

## Layering

```
Flutter UI (Dart)
  - Nearby devices, send flow, incoming requests, transfer progress
          |
          | Android MethodChannel / EventChannel
          v
Android adapter (Kotlin)
  - BLE and Wi-Fi Direct discovery service
  - Android Keystore device identity and encrypted socket records
  - File streaming, approval, Downloads integration
          |
          | JNI
          v
Rust core (portable)
  - Device/session domain models
  - Strict direct-transport capability negotiation
  - Bounded FIFO outgoing-transfer scheduler
          |
          | platform adapter interface (planned)
          v
Native platform adapters
  Android: Kotlin + Android BLE / Wi-Fi P2P / foreground service APIs
  Windows: WinRT BLE / Wi-Fi Direct APIs + tray/background lifecycle
  Linux: BlueZ + NetworkManager/nmcli D-Bus integration + desktop lifecycle
```

The Android adapter calls the Rust transport policy and FIFO outgoing-transfer scheduler through JNI. Rust does not yet own the byte-stream implementation, receiver checkpoints, or process-death transfer recovery. Windows and Linux platform adapters are not implemented.

The Rust core must not pretend that an operating-system transport exists. Platform adapters report concrete capabilities and errors; the core selects only a transport actually offered by the current device pair.

## Discovery and connection

1. Start low-power BLE discovery/advertising when visibility is enabled and permissions allow it.
2. Advertise a versioned BlitzShare service identity; do not broadcast filenames or personal data.
3. Discover compatible BlitzShare peers. Other protocol families (including Quick Share) are handled by separate adapters, not treated as generic BLE devices.
4. Negotiate a direct transport supported by both peers. Prefer Wi-Fi Direct where available; evaluate Wi-Fi Aware only where both OS and hardware expose it.
5. Establish an authenticated encrypted session using persistent device identity and ephemeral session keys. No user-visible PIN is required. First-contact trust limitations are disclosed below.
6. Remove stale peers after 10 seconds without a valid presence update.

BLE is a discovery/control channel, not the bulk data path. Large files use a negotiated direct Wi-Fi peer-to-peer transport. Bluetooth-only file transfer is not a substitute for Wi-Fi Direct for large files.

### Rust transport negotiation

The portable core implements and tests a strict capability intersection:
- Wi-Fi Direct wins when both peers advertise it.
- Wi-Fi Aware is selected only when Wi-Fi Direct is not common and both peers advertise Wi-Fi Aware.
- If neither direct transport is common, negotiation fails explicitly.
- Bluetooth file transfer, hotspot, and cloud relay are never silently selected as fallbacks.

Android calls this policy through JNI after verifying the peer's signed capability advertisement. The current Android adapter advertises Wi-Fi Direct only; Wi-Fi Aware remains unavailable until a platform adapter exists.

## Current Android implementation

### Discovery and background lifecycle

- A connected-device foreground service owns balanced BLE scan/advertising and Wi-Fi Direct peer discovery independently of the Flutter Activity.
- The service caches nearby peer details so the Flutter screen can refresh its list after Activity recreation.
- Discovery state is persisted and the service uses sticky restart semantics if Android restarts the process/service. Android force-stop and removal from recents stop discovery.
- The Android app targets compile SDK 36 and minimum SDK 23 for Android Keystore EC signing. Its manifest disables backup so TOFU trust pins cannot be restored without the corresponding non-exportable Keystore key.
- Runtime permissions distinguish Android 12+ Bluetooth permissions, Android 13+ NEARBY_WIFI_DEVICES, and location permission required for pre-Android-13 Wi-Fi Direct discovery.
- Active transfer sockets are still owned by the Activity and are not recovered after process death. Background discovery is implemented; full background transfer recovery is not.

### Device identity and secure session

After Wi-Fi Direct group formation, the group owner opens a temporary TCP listener and the other peer connects. Each device signs its ephemeral P-256 ECDH public key, nonce, protocol role, device ID/name, and direct-transport capabilities with a persistent P-256 signing key held in Android Keystore. The peer signature is verified before ECDH-derived directional AES-256-GCM record keys are used. HKDF-SHA256 derives the record keys and nonce prefixes.

The first observed public key is pinned locally using trust-on-first-use (TOFU). A changed signing key for a previously trusted device ID is rejected. No PIN is used. TOFU cannot independently detect an active man-in-the-middle on the very first connection; the app warns about this and displays the SHA-256 identity fingerprint for optional comparison through a separate trusted channel. The signed peer capabilities are passed to the Rust JNI bridge, which selects Wi-Fi Direct only when both peers advertise it. The session protocol is versioned as `blitzshare/2`.

### File transfer

- The receiver explicitly enters receive mode and must approve each file offer before any payload is written.
- Files stream in bounded 256 KiB encrypted chunks and progress is surfaced to Flutter.
- SHA-256 is checked before publishing. Partial files remain in app-private storage for retry, and verified files are published through MediaStore into public Downloads/BlitzShare.
- A Wi-Fi Direct group owner can host multiple authenticated peer sessions, and the UI can select a connected recipient. A client joins one group owner. Multiple selected files are sent sequentially; one transfer is active at a time across the group.
- A generic Wi-Fi Direct peer is not assumed to run BlitzShare; the UI labels app compatibility as unverified.
- Successful Wi-Fi Direct group formation is only a link-layer connection; the signed secure-session handshake must also complete before the app reports a ready session.

## Quick Share interoperability

Quick Share compatibility is an investigation track, not a prerequisite for Blitz-to-Blitz functionality. Google does not provide a general official cross-platform SDK for this product. Any interoperability adapter must be isolated, versioned, legally reviewed, and tested against real devices. Do not claim compatibility based only on BLE advertisement detection. If no interoperable transport can be negotiated, show the peer as unsupported rather than silently falling back to a hotspot or internet relay.

## Transfer behaviour target

- Receiver approval is mandatory for every incoming file or batch.
- If the screen is locked, queue the request for presentation after unlock; do not write file bytes before approval.
- Each accepted receiver gets an independent transfer session and progress state.
- Multiple transfers may run concurrently under bounded scheduling.
- Persist receiver checkpoints and verify the sender's source prefix before resuming.
- Verify final content with SHA-256 before marking a receive as complete.
- Never overwrite an existing Downloads file; resolve name collisions safely.
- History records device name, file name, size, timestamp, direction, and terminal status.

These are product targets, not all implemented Android features. Concurrent transfer scheduling, lock-screen request queueing, persistent transfer history, and process-death transfer recovery remain outstanding. The current Rust scheduler serializes selected files across the active Wi-Fi Direct group, which may contain multiple authenticated peer sessions.

## Background and power

- Balanced is the default discovery profile: OS-appropriate low-power scanning with bounded bursts and event-driven UI updates.
- Android background discovery runs through a connected-device foreground service and respects runtime permissions and notification requirements.
- Windows and Linux background/tray behaviour must be explicit and must not imply that a terminated process remains discoverable.
- Force-stop, process termination, disabled Bluetooth/Wi-Fi, unsupported adapters, and revoked permissions are surfaced as capability/status states.

## Security requirements

- No user-visible PIN does not mean unauthenticated transport.
- The Android implementation signs ephemeral ECDH handshakes with a persistent Android Keystore identity and pins peer keys using TOFU.
- First-contact MITM protection requires a trusted out-of-band fingerprint comparison; TOFU alone only detects key changes after the first trust decision.
- Encrypt transfer data with an AEAD construction; never invent or hand-roll cryptographic primitives.
- Bind approval to the authenticated peer and exact file manifest.
- Validate filenames, sizes, chunk offsets, and all untrusted protocol messages.
- Keep private keys and transfer secrets out of logs, analytics, notifications, and discovery advertisements.

## Milestones

1. Native Flutter shell and Android platform channels. (Implemented)
2. Rust domain models, direct-transport policy, FIFO transfer queue, JNI bridge, and tests. (Implemented for Android transport negotiation and sequential file-batch scheduling)
3. Android BLE discovery and Wi-Fi Direct connection. (Implemented; physical-device validation pending)
4. Android encrypted direct transfer, approval, Downloads, integrity, and resume. (Implemented prototype; physical-device validation pending)
5. Android background discovery service and TOFU device identity. (Implemented; process-death transfer recovery and first-contact out-of-band verification remain)
6. Concurrent transfer scheduling, Rust-backed checkpoint/resume lifecycle, and process-death transfer recovery. (Outstanding)
7. Windows adapter and cross-platform Android/Windows testing. (Outstanding)
8. Linux adapter and Android/Windows/Linux testing. (Outstanding)
9. Quick Share interoperability research and isolated adapter spike. (Future investigation)

## Non-goals for the first implementation slice

- No changes to the existing Next.js web app or Render signaling service.
- No Quick Share compatibility claims until real interoperability tests pass.
- No hotspot fallback, cloud relay, account system, or auto-accept.
