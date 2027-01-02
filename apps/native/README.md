# BlitzShare Native App

Cross-platform Flutter application for Android, Windows, and Linux. This application is separate from the existing browser app in `apps/web`.

The Android implementation uses Flutter for the UI, Kotlin for Android BLE/Wi-Fi Direct and streaming, and the shared Rust core through JNI for direct-transport negotiation and FIFO outgoing-batch scheduling.

## Bootstrap and run

From `apps/native`:

```sh
bash ../../scripts/bootstrap-native-app.sh
cargo install cargo-ndk --locked
bash ../../scripts/build-native-core-android.sh
flutter run -d <your-android-device>
```

The bootstrap script generates Android, Windows, and Linux Flutter platform projects and preserves the tracked Kotlin adapters. Android builds require Flutter stable, Rust, Android SDK/NDK, and `cargo-ndk`. The Rust build script packages arm64-v8a, armeabi-v7a, and x86_64 libraries into Android `jniLibs`.

## Implemented Android functionality

- Balanced BLE scan/advertising for nearby discovery; BLE is discovery/control only, not the bulk file transport.
- Wi-Fi Direct peer discovery and user-selected group connection; no hotspot or cloud relay fallback.
- A connected-device foreground service owns BLE and Wi-Fi Direct discovery independently of the Flutter Activity. It retains peer snapshots across Activity recreation and uses sticky restart state if Android restarts the service. Force-stop and removal from recents stop discovery.
- Android Keystore holds a persistent per-install signing identity. The app signs ephemeral P-256 ECDH handshake material, derives directional AES-256-GCM record keys with HKDF-SHA256, and pins peer public keys on first use (TOFU). A changed key for a previously trusted device ID is rejected.
- First-contact MITM cannot be detected automatically without a trusted out-of-band check. The app discloses this limitation and displays the SHA-256 fingerprint; no PIN is used.
- Signed peer transport capabilities are passed to the Rust JNI bridge. Rust selects Wi-Fi Direct only when both peers advertise it.
- Sender/receiver modes, incoming Accept/Reject, 256 KiB encrypted streaming chunks, progress events, SHA-256 verification, resumable app-private checkpoints, and collision-safe publishing to public `Downloads/BlitzShare`.
- Multiple selected files are sent sequentially through the Rust FIFO scheduler. A group owner may have multiple authenticated peer sessions, but only one transfer is active at a time.

## Remaining work and limitations

- Concurrent transfer scheduling across peers, Rust-backed checkpoint/resume lifecycle, and process-death transfer recovery remain outstanding.
- Transfer socket ownership is still in the Activity. Discovery can survive Activity recreation, but active transfers are not recovered after process death.
- Rust is integrated for direct-transport negotiation and FIFO outgoing-batch scheduling. The encrypted byte stream, receiver approval, resume checkpoints, and Downloads publishing remain Kotlin.
- Windows and Linux discovery, direct transport, and file-transfer adapters are not implemented.
- Quick Share interoperability is not implemented or claimed. Generic Wi-Fi Direct peers are not assumed to be BlitzShare-compatible.

See [Native App Architecture](../../docs/NATIVE-APP-ARCHITECTURE.md).
