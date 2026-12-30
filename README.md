<img src="app/src-tauri/icons/ios/AppIcon-512@2x.png" width="104" alt="" />

# Photos for Proton for iOS

Browse your Proton Photos library and Proton Drive folders on iPhone and iPad. Switch between accounts, organize albums, edit photos and videos, and save originals for offline use.

This is an independent app for iOS 16 and later. You sign in through Proton’s own page, and the app decrypts media on your device.

[Download the latest IPA and checksum](https://github.com/Bigger-Hole/photos-for-proton-ios/releases/latest) · [Installation guide](#install-on-ios) · [Report an issue](https://github.com/Bigger-Hole/photos-for-proton-ios/issues)

**The IPA requires signing before installation.** This project is independent of Proton.

## What's new in 1.0.1

- Find the new app icon on your Home Screen and check your installed version in **Settings**.
- See video thumbnails in albums and seek through streamed videos with less waiting.
- Sort Proton Drive items by date and switch accounts from the profile menu.
- Search for objects and scenes on your device (**Beta**). Results can be incomplete or incorrect.

To copy text, wait for the original photo to load, then press and hold a word. Drag the blue handles on the photo to adjust the selection and tap **Copy**. Choose **More → Text in photo** to select all detected text. Recognition runs on the device.

## Simulated screenshots

| Photo timeline | Albums and Drive | Search results |
| :---: | :---: | :---: |
| <img src="docs/ios/screenshots/photos.png" width="240" alt="Photo timeline" /> | <img src="docs/ios/screenshots/albums.png" width="240" alt="Albums and Drive" /> | <img src="docs/ios/screenshots/search.png" width="240" alt="Search results" /> |

| Photo editor | Sync and backup | Privacy controls |
| :---: | :---: | :---: |
| <img src="docs/ios/screenshots/editor.png" width="240" alt="Photo editor" /> | <img src="docs/ios/screenshots/backup.png" width="240" alt="Sync and backup" /> | <img src="docs/ios/screenshots/privacy.png" width="240" alt="Privacy controls" /> |

Captured from the iOS interface in a mobile browser with a demo account and [NASA sample imagery](https://images.nasa.gov/). Native iOS prompts and system controls may look different.

## Install on iOS

1. Open [GitHub Releases](https://github.com/Bigger-Hole/photos-for-proton-ios/releases) and download the unsigned `.ipa` and matching `.ipa.sha256` file.
2. Verify the download. On macOS, open Terminal in the download folder and run `shasum -a 256 -c Photos-for-Proton-iOS-1.0.1-unsigned.ipa.sha256`. For other versions, substitute the downloaded filename. On Windows, run `Get-FileHash .\Photos-for-Proton-iOS-1.0.1-unsigned.ipa -Algorithm SHA256` in PowerShell and compare the hash with the checksum file. Stop if the values differ.
3. Install [Sideloadly](https://sideloadly.io/) on a Mac or Windows PC. Connect your unlocked device by USB and accept the trust prompt.
4. Select the device in Sideloadly, drag in the IPA and sign it with your Apple Account. Click **Start**. Enter Proton credentials only on Proton’s sign-in page inside the app.
5. If prompted, trust your developer profile under **Settings → General → VPN & Device Management** and enable **Developer Mode** under **Settings → Privacy & Security**.

Free Apple Account signatures last seven days. Set up automatic refresh in Sideloadly or re-sign with the same Apple Account before expiry.

This release has not been verified on a physical iPhone with a live Proton library.

## Using the app

- **Library** — Search by filename, filter by date, swipe between photos and zoom in on details.
- **Proton Drive** — Browse nested folders and open media in the same viewer.
- **Editing** — Crop photos, trim and reorder video clips, adjust playback speed and mix in audio.
- **Privacy** — Set up app lock and separate authentication for Hidden. Hidden keeps references to cloud items and does not remove originals from Proton.
- **Camera backup** — Enable backup for each account in **Settings → Sync**. iOS can queue new photos and videos in the background. Open and unlock that account to upload them.

See [feature coverage and limitations](docs/ios/feature-coverage.md) for details.

## Before you sync

- **Photo access** limits which items the app can back up. Automatic backup uses accessible local originals and skips screenshots and Apple Hidden items. Signing out clears the pending queue.
- **Location privacy** is optional. The viewer can export a still JPEG without metadata. That setting leaves shared Proton links and video exports unchanged.
- **Video editing** supports up to 32 clips. Combined videos use the first clip’s frame at 30 fps. Crop and filter settings apply to the whole export.

## Get help

[Open an issue](https://github.com/Bigger-Hole/photos-for-proton-ios/issues/new) with your iPhone or iPad model, iOS version, app version and steps to reproduce the problem. Remove email addresses, private photos and sign-in details from screenshots and logs.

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
