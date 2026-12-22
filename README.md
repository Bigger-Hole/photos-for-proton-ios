# Photos for Proton for iOS

Browse your Proton Photos library and Proton Drive folders on iPhone and iPad. Switch between accounts, organize albums, edit photos and videos, and save originals for offline use.

This is an independent app for iOS 16 and later. You sign in through Proton’s own page, and the app decrypts media on your device.

## Install on iOS

1. Open [GitHub Releases](https://github.com/Bigger-Hole/photos-for-proton-ios/releases) and download the unsigned `.ipa` and matching `.ipa.sha256` file.
2. In the download folder, run `shasum -a 256 -c Photos-for-Proton-iOS-1.0.0-unsigned.ipa.sha256`. Check that it prints `OK`.
3. Use your sideloading tool to sign and provision the IPA for your device, then install it.

This release has not been verified on a physical iPhone with a live Proton library.

## Using the app

- **Library** — Search by filename, filter by date, swipe between photos and zoom in on details.
- **Proton Drive** — Browse nested folders and open media in the same viewer.
- **Editing** — Crop photos, trim and reorder video clips, adjust playback speed and mix in audio.
- **Privacy** — Set up app lock and separate authentication for Hidden. Hidden keeps references to cloud items and does not remove originals from Proton.
- **Camera backup** — Enable backup for each account in **Settings → Sync**. iOS can queue new photos and videos in the background. Open and unlock that account to upload them.

See [feature coverage and limitations](docs/ios/feature-coverage.md) for details.

## Build from source

Follow the [iOS development guide](docs/ios/development.md) to set up Xcode, Node.js, Rust, CocoaPods and XcodeGen on a Mac. From the repository root, run

```sh
npm --prefix app ci
npm --prefix sidecar ci
npm --prefix app run ios:check
npm --prefix app test
npm --prefix app run ios:ipa
```

The build writes the IPA and checksum to `.artifacts/ios/`. The mobile interface lives in `app/src/mobile`. The native services live in `app/src-tauri/mobile-plugin` and `app/src-tauri/mobile-media`.

## Credits and license

Based on [Photos for Proton Desktop](https://github.com/gitakoos/photos-desktop) by Akoos and contributors, with design inspiration from [Photos for Proton for Android](https://github.com/gitakoos/proton-photos).

Distributed under the [GNU GPL v3](LICENSE). See [third-party notices](THIRD-PARTY-NOTICES.txt) and the [Inter font license](app/public/licenses/Inter-OFL.txt).
