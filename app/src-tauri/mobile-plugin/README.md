# Photos mobile bridge

Local iOS Tauri plugin for pinned, bounded URLSession transport; device-only Keychain sessions; system browser sign-in; and native privacy/activation lifecycle. Only the whitelisted request actions and lifecycle listener are exposed. The Rust media crate owns encrypted originals and range serving.

`native-core` is a Swift package whose policy, streaming, storage and activation tests run on macOS with `swift test --package-path native-core`. The `ios` package supplies UIKit/LocalAuthentication/Tauri bindings. Its generated `.tauri` dependency is created by Tauri during the iOS build. Debug logs accept fixed stage names and never log payloads or library data.
