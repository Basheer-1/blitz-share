# BlitzShare Native App

Cross-platform Flutter application for Android, Windows, and Linux.

This app is separate from the existing browser application in `apps/web`. Offline Sharing is designed around native platform adapters and a shared Rust core in `packages/native-core`. The Rust crate contains the shared domain/transport-policy logic and is connected to the Android adapter through a small JNI bridge; Android transfer streaming remains in Kotlin while transport negotiation is delegated to Rust.

## Bootstrap platform projects

The Flutter/Dart application source and custom Android BLE + Wi-Fi Direct discovery adapter are tracked. Generated Flutter platform projects are created locally with:

```sh
bash ../../scripts/bootstrap-native-app.sh
flutter run -d <your-device>
```

Run the bootstrap script from the repository checkout. It generates Android, Windows, and Linux platform folders while preserving the tracked app source and custom Android adapter. It requires Flutter stable and platform toolchains.

## Current implementation status

- Flutter Nearby Devices screen and Android BLE scan/advertise adapter are implemented.
- Android peers advertising the BlitzShare BLE service can be listed with name and signal strength.
- Android Wi-Fi Direct peer discovery is wired through WifiP2pManager; discovered P2P peers are listed separately and can be selected to initiate group negotiation.
- Wi-Fi Direct connection-state events and group-owner address are surfaced to Flutter.
- A versioned app-session handshake now derives directional AES-256-GCM record keys using ephemeral P-256 ECDH and HKDF-SHA256.
- Android send/receive UI is wired to the encrypted channel. The receiver explicitly enters receive mode and approves each incoming file before any payload is written.
- Files stream in 256 KiB encrypted chunks with progress events, SHA-256 verification, resumable app-private checkpoints, and collision-safe publishing to public Downloads/BlitzShare.
- Balanced BLE scan/advertising settings and 10-second BLE peer expiry are implemented.
- A connected-device foreground service owns balanced BLE scan/advertising and Wi-Fi Direct peer discovery, independent of the Flutter Activity. It retains peer snapshots across Activity recreation and uses sticky restart state if Android restarts the service; force-stop and removal from recents stop discovery.
- Android uses a persistent signing key in Android Keystore. Signed ephemeral ECDH is verified against a TOFU-pinned peer key; changed keys for a known device ID are rejected. The first contact still cannot independently detect a MITM, and the UI displays this limitation plus the SHA-256 fingerprint.
- The Rust native core is compiled for Android arm64-v8a, armeabi-v7a, and x86_64 and loaded through JNI. Signed peer capabilities are passed to the Rust transport negotiator; Wi-Fi Direct is selected only when both peers advertise it.
- Runtime permissions distinguish Android 12+ Bluetooth, Android 13+ Nearby Wi-Fi, and pre-Android-13 location requirements.
- Windows and Linux adapters are not implemented yet.
- Persistent Android Keystore device identity with signed ephemeral ECDH and trust-on-first-use (TOFU) key pinning is implemented. A changed signing key for a previously trusted device ID is rejected. The first contact still cannot independently detect a man-in-the-middle attack; the app discloses this and displays the fingerprint for optional out-of-band comparison. Service-owned discovery and full process-death recovery, multi-peer/concurrent transfer scheduling, Rust FFI integration, and Windows/Linux platform adapters remain outstanding. Transfers are currently one-at-a-time, with sender and receiver choosing their respective modes.

BLE discovery is not a bulk file-transfer transport. Wi-Fi Direct group formation is followed by an encrypted record session and a wired streaming transfer path, but peer identity is not authenticated yet. Generic Wi-Fi Direct peers are not assumed to be BlitzShare-compatible. No hotspot or internet relay fallback is implemented.

See [Native App Architecture](../../docs/NATIVE-APP-ARCHITECTURE.md).
