# iOS feature coverage

| Area | Current behavior |
| --- | --- |
| Accounts and protection | Proton browser sign-in, multiple accounts, protected session storage, app lock, and separate Hidden authentication. |
| Library and viewer | Cached Library, filename search, category and date filters, sorting, long-press actions, touch zoom, swipe navigation and dismissal, details, and original download progress in MB or GB. |
| Previews and offline | Account-bound preview storage. Save or remove offline originals and see their status on the grid and in the viewer. |
| Video | Progressive playback and on-demand seeking for compatible originals, landscape fullscreen, and track selection where available. |
| Proton Drive | Optional Drive view with nested folders, a scrollable breadcrumb, filters, and the shared viewer. |
| Albums and organization | Album creation, rename, covers, membership, favorites, labels, photo filename changes, Hidden, and Trash controls. |
| Sharing and export | Photo and album sharing where supported, iOS share sheet for originals, and on-photo text selection and copying. |
| Imports | Explicit local photo import and selection from My files in Proton Drive. Opt-in per-account backup queues new accessible photos and videos during iOS processing opportunities and on unlock. Uploads require an unlocked app and local originals. Screenshots and Apple Hidden items are excluded. Signing out clears the queue. |
| Discovery | Calendar, Collections, Map, on-device object and scene search (Beta), and an exact-duplicate scan. |
| Photo and video tools | Slideshow and collages. Photo edits and date and location corrections can save a copy. Combine an open video with local video files, split, reorder and trim up to 32 clips, change playback speed, crop, filter, adjust contrast and saturation, mute original audio or mix in music before saving a copy. Multi-file exports fit each clip into the first clip’s frame at 30 fps. Crops and filters apply to the combined video. |

## Testing and limitations

Simulator testing with demo accounts covered cached Library restoration, account switching, filter reset, Drive folder paging, and offline and progressive playback. A throttled 90-second Drive fixture started in 2.50–2.56 seconds with about 2% transferred. Forward seeking took 2.37–2.91 seconds in the same two runs and resumed with about 10–12% transferred. Live Proton latency and device performance will vary.

Before broad distribution, retest the current build with live Proton accounts on physical devices. Include sharing and imports, Face ID, a large library, video container compatibility, and the minimum supported iOS version.
