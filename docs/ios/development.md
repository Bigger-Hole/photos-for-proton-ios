# iOS development

Open the repository folder in VS Code. The mobile interface is in `app/src/mobile`, shared theme tokens are in `app/src/styles/theme.css`, and the existing translation tables are in `app/src/lib/locales`. Mobile builds use the iOS Tauri configuration and the Swift and Rust modules in `app/src-tauri`.

## Prerequisites and builds

Use a Mac with full Xcode and iOS platform support, Node.js and npm, Rust with the iOS targets, CocoaPods, and XcodeGen. On Apple silicon, install the Rust targets with `rustup target add aarch64-apple-ios aarch64-apple-ios-sim`. The build helper selects Xcode and Rust for the current build process.

```sh
npm --prefix app ci
npm --prefix sidecar ci
npm --prefix app run ios:check
npm --prefix app run ios:simulator
npm --prefix app run ios:ipa
```

The helper generates the Xcode project on first use and copies the existing Photos for Proton icons into its asset catalogue. The simulator build uses simulator signing for Keychain access. The device build creates an unsigned arm64 archive and writes `.artifacts/ios/Photos-for-Proton-iOS-<version>-unsigned.ipa` and its matching `.sha256` file. Sign and provision the IPA with your chosen sideload tool before installing. The device build remaps local Rust source paths and checks the executable before packaging. Keep signing materials, device logs and local app data outside source control.

## iOS versioning

The iOS version is set in `app/src-tauri/tauri.ios.conf.json` and starts at `1.0.0`. Update that field for each iOS release. Use `ios-v<version>` for the GitHub tag and include the versioned IPA and checksum from the build. The desktop version continues to come from the base Tauri configuration.

## Verification

```sh
npm --prefix app test
npm --prefix app run build
npm --prefix sidecar test
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift test --package-path app/src-tauri/mobile-plugin/native-core
cargo test --manifest-path app/src-tauri/mobile-media/Cargo.toml
```

Use fixtures or a disposable test library for mutations. On a physical device, check sign-in, cold reopen, app lock and Hidden authentication, supported photo and video playback, progress and cancellation during original downloads, offline reopen, and rename. The deployment target is iOS 16. Test the oldest version you intend to support before release.

## Upstream history

This iOS work starts from `gitakoos/photos-desktop` at `82b09cd130babb3056121907c331f65ba155da86`. Keep that repository as `upstream`. Use `origin` for your GitHub fork after creating it. Shared desktop source and license notices are part of the inherited project. Device builds do not require a desktop installer or Node sidecar bundle.
