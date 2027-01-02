# BlitzShare Native App

Cross-platform Flutter application for Android, Windows, and Linux.

This app is separate from the existing browser application in `apps/web`. Offline Sharing uses native platform adapters and the shared Rust core in `packages/native-core`.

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
- A bounded encrypted-record framing layer and a streaming file protocol helper have been added, including 256 KiB chunks, SHA-256 verification, receiver approval callback boundary, and resumable partial-file checkpoints.
- Balanced BLE scan/advertising settings and 10-second BLE peer expiry are implemented.
- Runtime permissions distinguish Android 12+ Bluetooth, Android 13+ Nearby Wi-Fi, and pre-Android-13 location requirements.
- Windows and Linux adapters are not implemented yet.
- Peer identity authentication/TOFU persistence, foreground/background service, Flutter file picker and incoming-approval UI, public Downloads publishing, protocol dispatch, and end-to-end transfer wiring are not implemented yet.

BLE discovery is not a bulk file-transfer transport. Wi-Fi Direct group formation is followed by an encrypted record session, but peer identity is not authenticated yet and the file protocol helper is not wired to the app UI/session dispatcher. Generic Wi-Fi Direct peers are not assumed to be BlitzShare-compatible. No hotspot or internet relay fallback is implemented.

See [Native App Architecture](../../docs/NATIVE-APP-ARCHITECTURE.md).
