# BlitzShare Native App

Cross-platform Flutter application for Android, Windows, and Linux.

This app is separate from the existing browser application in `apps/web`. Offline Sharing is designed around native platform adapters and a shared Rust core in `packages/native-core`. The Rust crate currently contains tested domain/transport-policy logic but is not yet connected to Flutter through FFI; the Android transfer prototype currently runs in Kotlin.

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
- A connected-device foreground service keeps the process at foreground priority while discovery is active; the scan/P2P callbacks are still Activity-owned and do not recover automatically after process death.
- Runtime permissions distinguish Android 12+ Bluetooth, Android 13+ Nearby Wi-Fi, and pre-Android-13 location requirements.
- Windows and Linux adapters are not implemented yet.
- Persistent Android Keystore device identity with signed ephemeral ECDH and trust-on-first-use (TOFU) key pinning is implemented. A changed signing key for a previously trusted device ID is rejected. The first contact still cannot independently detect a man-in-the-middle attack; the app discloses this and displays the fingerprint for optional out-of-band comparison. Service-owned discovery and full process-death recovery, multi-peer/concurrent transfer scheduling, Rust FFI integration, and Windows/Linux platform adapters remain outstanding. Transfers are currently one-at-a-time, with sender and receiver choosing their respective modes.

BLE discovery is not a bulk file-transfer transport. Wi-Fi Direct group formation is followed by an encrypted record session and a wired streaming transfer path, but peer identity is not authenticated yet. Generic Wi-Fi Direct peers are not assumed to be BlitzShare-compatible. No hotspot or internet relay fallback is implemented.

See [Native App Architecture](../../docs/NATIVE-APP-ARCHITECTURE.md).
