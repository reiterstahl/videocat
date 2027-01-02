# What's new in VideoCAT

What each release of the server and web (the Docker stack), the Android app and the Windows Companion brings, newest first. It is the same list the web shows under **What's new**. How to upgrade, migrations and new settings are in [OPERATIONS.md](OPERATIONS.md). Español: [CHANGELOG.es.md](CHANGELOG.es.md).

## Windows Companion 0.2.32-beta.1 (test release) · 2027-01-02

- A new **scan engine**, on trial: under **Settings → Advanced** you choose which drives use it. Out of the box, all of them stay with the current one.
- You can go back to the current engine at any time, without the videos being read again.
- If the new engine fails, the current one goes on with that same scan and **Activity** explains it.

## Windows Companion 0.2.31 · 2027-01-01

- **Settings** is a new window: four tabs and no Save button. Each change is saved by itself, most apply without a restart, and each can be undone or taken back to its factory value.
- **Activity** is new too: one line for each thing that happened, with filters by topic, warnings and search. Checks that found nothing stay under **Details**, and **Copy** takes the lines you see.
- **Start with Windows**, if you turn it on in General: it is ready by the clock, without opening any window.
- You can pause a drive while it is being scanned, and the scan stops at once.
- A video with a damaged part in the middle is no longer marked as «cut»: the frames of the good part are taken too, and it is read only once until the file changes.
- Copying and checking files in transfers and downloads is faster, and videos just copied to a drive are catalogued without a pause for each one.
- Warnings no longer show as errors, and if Windows has the Companion's port reserved, another one is used and a line says so.

## Server and web 0.2.76 · 2026-12-27

- Damaged videos with few frames are no longer read again on every check of the drive, only when the file changes.
- Videos an earlier Companion marked as cut are read once more by 0.2.31-beta.2 or later, which tells a cut from a damaged part in the middle.
- If the frames of a damaged video are lost or you change their size, the ones that can be made are made again.

## Windows Companion 0.2.31-beta.2 (test release) · 2026-12-27

- A video with a damaged part in the middle is no longer marked as «cut»: the frames of the good part after it are taken too.
- When a frame falls in a damaged part, the first good picture after it is used, with its real time.
- A damaged video is read only once, not on every check, until the file changes.
- **Activity** says it in words («1 of 15 frames could not be read: that part of the video is damaged») and as a warning, not an error.

## Windows Companion 0.2.31-beta.1 (test release) · 2026-12-27

- Transfers and downloads copy files in larger blocks, so checking each copy takes less time.
- Videos you have just copied to a drive are catalogued without a pause for each file.
- **Activity** says how long each part of a scan or a transfer took, and **Copy times** copies the latest ones, without names or paths.
- If the Companion stops, **Activity** says so, shows the latest lines and comes back by itself when it answers.
- Inside, the Companion itself serves its windows, which no longer depend on Electron: one more step towards a lighter version.

## Server and web 0.2.75 · 2026-12-27

- Much faster with large catalogs: with 50,000 videos, the counters and Duplicados answer in a few tenths of a second instead of 4 or 5 s, searching for a name is almost instant, and Carpetas and Uso por carpeta download a tenth of what they did.
- The search for duplicates no longer holds everything else up while it works, and the filters and the recommended drives no longer fail with more than 32,000 videos.
- Changing the PIN of the private folders or removing a protected pattern asks for the current PIN, with at most 6 attempts every 15 minutes. Adding patterns asks for nothing.
- Without the PIN, the names of the private folders and their videos no longer appear in Activity, Auditoría, Traslados, favorites or Administración. A video that is not in the catalog yet shows as «Hidden name» while it is scanned.
- The server withstands malformed addresses and limits connections that do not identify themselves.

## Server and web 0.2.74 · 2026-12-19

- Starred folders can group on their own: with «Agrupar automáticamente», videos whose names carry the folder's name or keywords as whole words join a transfer, both those already on your drives and the ones that arrive later.
- Before turning it on you see how many videos join and which ones don't move on their own: favorites, those in another starred folder, those you ignored and those that match two automatic folders.
- Help hints explain what each option does and how favorite folders differ from starred folders; Uso por carpeta shows how many favorites you have and which ones.

## Server and web 0.2.73 · 2026-12-19

- Changing the PIN of the private folders now closes them in every browser and phone that had them open, not only the one you changed it from.
- Someone else's failed attempts to connect as a Companion no longer keep your Companion from reconnecting for a few minutes.

## Server and web 0.2.72 · 2026-12-13

- A video you open from the catalog keeps to what you are viewing: in a folder, or with a search or a filter, the next one (in order or at random) comes from there, among the connected drives.
- In order, when a video ends the next one in the view plays, even if it is on another page, and playback stops at the end.
- On tablets, the «Modo visualización» (display mode) sheet now shows above the thumbnails.

## Server and web 0.2.71 · 2026-12-12

- Security release: fixes two flaws published on 9 December in the remote channel's library (ws) that let someone exhaust the server's memory or bring it down.

## Windows Companion 0.2.30 · 2026-12-12

- Security release: the Companion runs on Node.js 24.24.0, with December's fixes to encrypted connections, and the tray on Electron 43.9.2.
- FFmpeg 8.1.4: reads damaged or unusual FLAC, JPEG 2000, NSV, Bink and DASH files more carefully.

## Server and web 0.2.70 · 2026-12-12

- Security release: Node.js 24.24.0 in the server, with November's and December's fixes (among them, encrypted connections to S3 buckets), plus the images' system updates and Fastify's.

## Server and web 0.2.69 · 2026-12-06

- **Administration › Drives** marks each drive with a chip: «Up to date» in green when it was connected or scanned recently, and «Reconnect» in red when it has been away too long. The days for each are chosen right there (30 and 60 by default).
- When a video cannot be played, the notice says why: no Companion has the drive connected, its remote channel is not open, or it does not offer remote playback.

## Windows Companion 0.2.29 · 2026-12-06

- The remote channel opens as soon as the Companion starts: remote playback no longer waits for the first review of the connected drives, which could last hours with many frames to make again.
- Pending deletions, downloads and transfers no longer wait for that first review either.
- A short clip is no longer reported as a «cut video»: only when at least 10 seconds of picture are missing.

## Windows Companion 0.2.28 · 2026-12-06

- Comes with its own FFmpeg: there is no need to install it separately to read videos and make frames.
- While files are being copied to a drive, the ones still being copied wait for the next check, and frames wait until the drive stops receiving data.
- If a frame cannot be read, it looks for the picture a little further on (2, 10 and 30 s) and then a little before, without repeating the previous frame.
- A video that stops before its header says is reported as such («has no picture after 1:25»), with the frames it does have.
- If FFmpeg is missing, one notice, and the videos wait for the next check instead of one error per video.

## Server and web 0.2.68 · 2026-12-06

- When VideoCAT opens, the logo's cat slowly closes its eyes while the session is checked; in the Android app it is the same one as the starting screen, without a jump.
- What is still loading shows as grey shapes of what is coming (cards, Duplicates groups, rows, the folder map), in the browser too, instead of «Loading…».
- **Drive at risk** becomes a quiet shield beside the rename pencil, in Administration; hovering over it explains what it does.
- A video cut short (shorter than its header says) is marked as incomplete and its frames are no longer retried on every check, until the file changes.

## Windows Companion 0.2.28-beta.1 (test release) · 2026-12-06

- Comes with its own FFmpeg: there is no need to install it separately to read videos and make frames.
- While files are being copied to a drive, the ones still being copied wait for the next check, and frames wait until the drive stops receiving data.
- If FFmpeg is missing, one notice, and the videos wait for the next check instead of one error per video.

## Server and web 0.2.67 · 2026-12-06

- **Duplicates** shows each copy's whole name and folder, and marks what changes between two names that look alike («(copia)», the extension, a date).
- **Drive at risk** (Administration): its copies are proposed for deletion and the one on any other drive is kept, in the assisted mode and in «Connect first» too.

## Server and web 0.2.66 · 2026-12-05

- The web player's controls show as soon as the mouse moves over it, and hide (with the pointer) when it rests or leaves the video.

## Server and web 0.2.65 · 2026-12-05

- **The web player looks like the app's**: title and shuffle on top; at the bottom the time bar with mute, previous, play, next, fit (fit, fill or stretch), picture in picture and full screen.
- Pressing play no longer resizes the video: it takes the picture's place, which stays behind a loading circle until it starts. **Previous** goes back to the start, or within the first 3 seconds to the video you watched before.

## Android app 1.3.0 · 2026-12-05

- **New player**: the title on top with audio track, subtitles and shuffle; at the bottom the time bar with lock, previous, play, next, fit (fit, fill or stretch) and picture in picture.
- **Gestures anywhere on the picture**: sideways seeks; up or down on the right half sets the volume, and on the left half the brightness (back to normal when the player closes). The top and bottom edges stay with the system.
- **Previous** goes back to the start of the video, or within its first 3 seconds to the video you watched before (with server 0.2.64).

## Server and web 0.2.64 · 2026-12-05

- **Captures** says when each disk's frames are made again (when it connects, when the Companion restarts or every 15 minutes; a bucket, on its next scan) and the progress updates by itself.
- In Android app 1.3.0, **Previous** goes back to the video you watched before.

## Windows Companion 0.2.27 · 2026-12-05

- Makes frames at the size the server asks for (Administration → Captures), and makes again the ones of another size when the disk connects.
- Only video files are opened, deleted or downloaded, never a program found on the drive.
- The activity log follows the Companion's language.

## Server and web 0.2.63 · 2026-12-05

- **Frame size** (Administration → Captures): 480, 640 (the usual one), 960, 1280 (720p), 1920 (1080p) or 3840 px (2160p · 4K), in general or per disk. Before saving it tells how much they would take against the server's free space, and warns when it would not fit.
- Frames are made again when each disk connects (a bucket, on its next scan); the old ones stay until replaced, and a narrower video is never enlarged. Needs Companion 0.2.27.

## Windows Companion 0.2.27-beta.1 (test release) · 2026-12-05

- Makes frames at the size the server asks for, and makes again the ones of another size when the disk connects.

## Server and web 0.2.62 · 2026-12-05

- **Zoom in the frame viewer** (detail and Review): the wheel zooms in and out where the pointer is, a zoomed image can be dragged, a double click toggles 2.5×, and the `+`, `-` and `0` keys work too. On a phone, pinch with two fingers.

## Server and web 0.2.61 · 2026-11-30

- Moving with **Previous** or **Next** takes the list up to the first video of the new page.

## Server and web 0.2.60 · 2026-11-29

- **Private videos** in the More menu: every protected folder in one place, with a search. It opens with the fingerprint in Android app 1.2.0, or with the PIN.
- **Random playback** in the More menu: a random list of the videos on the available drives, without repeats, that starts with 10 and grows to 500 while the first one plays.
- Inside Android app 1.2.0, a protected folder asks for the fingerprint before the PIN. The first time on each phone, the PIN is needed once.

## Android app 1.2.0 · 2026-11-29

- Protected folders open with the fingerprint: the PIN only shows when the fingerprint cannot, and the first time on the phone. Needs server 0.2.60.

## Android app 1.1.1 · 2026-11-29

- While a video loads, the player shows only the loading circle: the buttons in the middle appear once the video starts.

## Server and web 0.2.59 · 2026-11-29

- **What's new**: what each release of the server, the Android app and the Companion brings, in the menu and on GitHub. A notice offers it after every update.

## Server and web 0.2.58 · 2026-11-29

- **Sign in with the fingerprint, without the password**, from Android app 1.1.0: for 60 days, and with the protected folders once their PIN is typed on that phone. **Profile › Fingerprint sign-in** lists those phones and signs any of them out.
- **Folders** view in the catalog, beside grid and list: every folder by name, with an instant search, how many videos each holds and which drives it is on. Inside one, every video shows its drive.
- **Viewing mode** in the More menu of Android app 1.1.0: the screen at the brightness you choose while VideoCAT is open.

## Android app 1.1.0 · 2026-11-29

- With the fingerprint lock on, the fingerprint also replaces VideoCAT's password for 60 days, and opens the protected folders once their PIN is typed on the phone. One prompt unlocks the app and signs in. Needs server 0.2.58.
- **Viewing mode**: keeps the screen at a brightness of your choosing while you use VideoCAT, high for watching videos, say, and remembers it. Leaving the app gives the phone its brightness back.

## Server and web 0.2.57 · 2026-11-28

- The catalog and Review numbers fit the phone, in two rows of two, without sliding sideways.

## Android app 1.0.0 · 2026-11-28

- First stable release for everyone, as an APK in GitHub Releases. It is 0.5.0 without the test mark.

## Server and web 0.2.56 · 2026-11-28

- On phones, the drives are a single line: how many are chosen, their initials and names. **Choose** opens the full list from the bottom, with no sideways scrolling.
- Inside the Android app, grey shapes stand where the data is coming instead of «Loading...» and zeros.

## Android app 0.5.0 (test release) · 2026-11-28

- **Updates from GitHub**: it says when a new version is out and installs it when you confirm, never forced. Every download is checked before the installer opens.
- Swiping to seek shows a thin bar at the bottom instead of a box in the middle of the video.

## Server and web 0.2.55 · 2026-11-28

- Buttons grow with their label when the phone uses a large font.
- **App settings** also in the More menu and the sidebar of the Android app.

## Android app 0.4.0 (test release) · 2026-11-28

- The fingerprint works as the app's password: it asks again after closing it, locking the phone, and 0, 1, 5 or 15 minutes away. Settings open from inside the app.
- **Swipe to seek** in the player, as in MX Player, and a cat that closes its eyes while loading.

## Android app 0.3.0 (test release) · 2026-11-27

- **Fingerprint lock** (or face, or the phone's PIN) to open VideoCAT.
- AC3, E-AC3, DTS and TrueHD audio in the player, even when the phone lacks it.

## Server and web 0.2.54 · 2026-11-27

- Inside the Android app, **Play remotely** uses the phone's player: MKV and HEVC, with the screen off and in picture in picture.
- Android's Back button closes the detail, a dialog or a menu before leaving the section.

## Android app 0.2.0 (test release) · 2026-11-27

- **Native player**: MKV, MP4, WebM and more, next and shuffle, picture in picture and playback with the screen off.

## Server and web 0.2.53 · 2026-11-27

- VideoCAT works fully over `http://` at a home network address: changes and **Copy** no longer fail silently.
- Ready for the Android app.

## Android app 0.1.0 (test release) · 2026-11-27

- First release: your own VideoCAT server in an app, with Back, downloads and the theme's color on the system bars.

## Server and web 0.2.52 · 2026-11-27

- Security release after a full review. Sign in again: sessions are now tied to the admin password.
- **Sign out** closes the session for good, not only in that browser, and sign-in and PIN attempt limits can no longer be bypassed.

## Windows Companion 0.2.26-beta.1 (test release) · 2026-11-27

- Only video files are opened, deleted or downloaded, never a program found on the drive.

## Server and web 0.2.51 · 2026-11-22

- Videos can open **full screen**, with their captures large and every detail at once (**Open in**, or `F`). Each browser remembers its choice.

## Windows Companion 0.2.25-beta.1 (test release) · 2026-10-29

- The Companion's activity log follows its language too.

## Windows Companion 0.2.24 · 2026-10-28

- The tray and its windows carry the October 2026 Node.js security fixes too.

## Windows Companion 0.2.23 · 2026-10-24

- **Drive health (SMART)**, and the Companion in English, following Windows' language or the one you choose.

## Server and web 0.2.50 · 2026-10-23

- Security fix in the server (zod 4.6.7).

## Server and web 0.2.49 · 2026-10-23

- **Drive health**: Administration shows each drive's SMART status and warns on every section when one may fail (Companion 0.2.23).

## Server and web 0.2.48 · 2026-10-23

- **Files with a read problem** (bad sectors): a catalog filter, a notice per drive and **Read them again** (Companion 0.2.22).

## Windows Companion 0.2.22 · 2026-10-23

- Reads with a time limit: a drive that stops answering no longer stalls scans, transfers or deletions.

## Server and web 0.2.47 · 2026-10-22

- **S3 buckets** as if they were drives: catalogued, played and downloaded (Administration › S3 storage).

## Server and web 0.2.46 · 2026-10-22

- Duplicates says when the drive selection hides groups, with **See all**.

## Server and web 0.2.45 · 2026-10-22

- Renamed folders are not scanned again, and a copy on the same drive no longer takes the original's entry (Companion 0.2.21).
- Drives are recognized by their marker, never by their letter, and the name you choose in the web reaches the drive.

## Windows Companion 0.2.21 · 2026-10-22

- The agent runs on its own patched Node.js, and downloads videos from S3 buckets.

## Server and web 0.2.44 · 2026-10-21

- Security release: Node.js 24.22.1 in the server and the Companion.

## Server and web 0.2.43 · 2026-10-20

- Beside the number of videos, the total size of every match of the search and filters.

## Server and web 0.2.42 · 2026-10-18

- A file that stops answering no longer stalls the scan: it is marked **At risk** and the rest goes on (Companion 0.2.16). The tray icon's tooltip says what it is doing.

## Server and web 0.2.41 · 2026-10-18

- The Companion's icon animates in the accent color while it works (Companion 0.2.15).

## Server and web 0.2.40 · 2026-10-17

- The header's transfers control becomes an icon.

Stack releases before 0.2.40 are described in [OPERATIONS.md](OPERATIONS.md).
