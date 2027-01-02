# BlitzShare Native App

Cross-platform Flutter application for Android, Windows, and Linux.

This app is separate from the existing browser application in `apps/web`. Offline Sharing is designed around native platform adapters and the shared Rust core in `packages/native-core`.

## Current status

Foundation scaffold only. Device discovery, Wi-Fi Direct, Quick Share interoperability, and file transfer are not implemented yet.

## Planned commands

After Flutter is installed:

```sh
flutter create . --project-name blitzshare --platforms=android,windows,linux
flutter pub get
flutter run -d linux
```

The generated platform folders must be reviewed before committing. Do not overwrite this directory's Dart source or add generated build output.

See [Native App Architecture](../../docs/NATIVE-APP-ARCHITECTURE.md).
