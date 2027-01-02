# BlitzShare Native App

Cross-platform Flutter application for Android, Windows, and Linux.

This app is separate from the existing browser application in `apps/web`. Offline Sharing uses native platform adapters and the shared Rust core in `packages/native-core`.

## Bootstrap platform projects

The Flutter/Dart application source and custom Android BLE adapter are tracked. Generated Flutter platform projects are created locally with:

```sh
bash ../../scripts/bootstrap-native-app.sh
flutter run -d <your-device>
```

Run the bootstrap script from the repository checkout. It generates Android, Windows, and Linux platform folders while preserving the tracked app source and custom Android adapter. It requires Flutter stable and platform toolchains.

## Current implementation status

- Flutter Nearby Devices screen and Android BLE scan/advertise adapter are implemented.
- Android peers advertising the BlitzShare service UUID can be listed with their device name and signal strength.
- Balanced BLE scan/advertising settings and 10-second peer expiry are implemented.
- Android runtime permissions are requested based on the Android SDK version.
- Windows and Linux adapters are not implemented yet.
- Background service, Wi-Fi Direct negotiation, secure session, file transfer, resume, and Quick Share interoperability are not implemented yet.

BLE discovery is not a bulk file-transfer transport and does not guarantee that Wi-Fi Direct is available. No hotspot or internet relay fallback is implemented.

See [Native App Architecture](../../docs/NATIVE-APP-ARCHITECTURE.md).
