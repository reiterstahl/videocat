# VideoCAT Operations Runbook

This runbook covers normal Docker Compose and Portainer deployments. Backups contain private metadata and paths: store them in an encrypted location controlled by the administrator.

## Upgrade

1. Create and verify a backup before changing the stack.
2. Set `VIDEOCAT_VERSION` to a versioned image tag, or use `latest` only when intentionally tracking current releases.
3. In Portainer, pull and redeploy the stack. Prisma migrations run before the API starts.
4. Confirm `GET /api/health` is healthy and open the web application.

The runtime uses non-root application containers. A one-shot `thumbnails-init` service in both Compose files hands an existing `thumbnails_data` volume (created by root-run releases before 0.2.0) to uid 1000 before the API starts, so no manual step is needed. If you run the server without Compose and thumbnail uploads answer `507 Thumbnail storage is not writable`, run once from the stack directory:

```bash
docker run --rm -v "$(docker volume ls -q --filter label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-videocat} --filter label=com.docker.compose.volume=thumbnails_data | head -n1)":/data alpine:3.21 chown -R 1000:1000 /data
```

The API also logs `THUMBNAILS_DIR ... is not writable` at startup when the volume has the wrong owner.

## Installers and backup scripts (December 2026, no new image)

- `install.sh` and `install.ps1` now write `COMPOSE_FILE=docker-compose.hub.yml` to the `.env` they create, so plain `docker compose …` and the backup scripts find the stack. Before, `scripts/backup.sh` stopped with `no configuration file provided` in folders made by the installers.
- `scripts/backup.sh`, `scripts/backup.ps1` and `scripts/restore.sh` fall back to `docker-compose.hub.yml` when `COMPOSE_FILE` is not set and there is no default compose file, so existing installations need no change. Download the scripts again to get the fix.
- `scripts/restore.sh` works on a running stack. Before, it failed with `function "immutable_unaccent" already exists`, because the server creates its schema on start and the dump was loaded on top of it. Now it stops the services, loads the dump into an emptied schema in one transaction (a failure leaves the database untouched), restores the thumbnails through a staging folder, starts the services again, and reads `POSTGRES_USER`/`POSTGRES_DB` from `.env`.
- The installers no longer generate the protected-folder PINs `1234`, `2468` or `9284`, which the server refuses in production (about 1 installation in 3,000 could not start).
- [DEPLOY_WITH_AI.md](DEPLOY_WITH_AI.md): a step-by-step deployment guide written for an AI agent to follow, linked from the website's **With your AI** tab.
  - The tab points at a fixed commit, and the guide downloads everything from that commit.
  - It inspects read-only first and waits for approval.
  - Behind a proxy it publishes neither the web port nor the API on the host. Docker proxies join the stack's network as `videocat-web`, and Coolify gets its own section.
  - It keeps secrets out of the chat and out of command arguments.
  - It reports a backup as created and integrity-verified, never as restored.
- The restore drill above now runs against a separate stack with its own volumes and nothing published, and compares videos and thumbnails with the backup.

## Upgrading to 0.2.76

No migration and no settings to change: pull and redeploy. It works with any Companion; the second point needs 0.2.31-beta.2 or later.

- `GET /api/agent/disks/:id/fingerprint-repair-queue` leaves out damaged videos already tried: with fewer than 8 frames they have no fingerprint, so they were read again on every scan.
- `GET /api/agent/disks/:id/thumbnail-repair-queue` takes `cuts=1`, sent by Companions that tell a cut video from one with a long damaged stretch: what earlier ones called cut is queued once more. The first scan of a drive with such videos takes a little longer.
- Damaged videos are queued again when all their thumbnails were lost or have another width; before, never.

## Upgrading to 0.2.75

No migration and no settings to change: pull and redeploy. An external database needs PostgreSQL 14 or later (the bundled one is 16).

Security:

- `PATCH /api/profile/security` asks for the current PIN to set a new one or to remove a protected pattern, also while the PIN still comes from `PROTECTED_FOLDER_PIN`. Before, a signed-in browser without the PIN could empty the patterns, or replace a PIN that came from `.env`. Attempts share the unlock's limit: 6 every 15 minutes. A browser that has the folders unlocked may remove patterns; adding them needs nothing.
- Without the PIN, `/api/activity`, `/api/admin/disks/overview`, `/api/audit/actions`, `/api/audit/export`, `/api/transfers…`, tag rules and `/api/folder-favorites` no longer name protected folders or their files, and searching the audit does not confirm a hidden name. A bare filename a Companion reports shows as «Nombre oculto» until the catalog knows where the file is.
- A malformed URL in an `Upgrade` request ended the server process. It needed direct access to the API port; the bundled nginx never passed it on.
- The Companion tunnel keeps at most 10 connections per address, and 200 in all, waiting to authenticate (503 above that), and cuts off whoever sends too much before doing so. Behind a reverse proxy with a public address, list it in `TRUST_PROXY_CIDRS` so visitors are told apart.
- semver 7.8.6.

Speed:

- Duplicates, folders, facets and starred folders are worked out once and kept in the server's memory (tens of MB at most) until the catalog changes. PostgreSQL tells by adding up a hash of the rows, so changes made by the scanner or by hand in the database count too.
- With a large catalog, the search for duplicates runs in its own thread for a few seconds after videos are added or changed.
- The bundled nginx compresses JSON, JavaScript and CSS (not video). If your reverse proxy already compresses, nothing changes.
- `/api/files` and other lists no longer carry `ffprobeJson` and `visualFingerprint`; `GET /api/files/:id` still does.

## Upgrading to 0.2.74

Pull and redeploy. Migration `0037_auto_group` applies itself when the server starts: it adds two columns (`TransferDestination.autoGroup`, `TransferJob.autoGroup`) that default to `false`, so the 0.2.73 image keeps working with the migrated database. Nothing turns on by itself: «Agrupar automáticamente» stays off on every starred folder until you switch it on.

## Upgrading to 0.2.73

No migration and no settings to change: pull and redeploy. Security fixes:

- A protected-folder unlock now counts only while the PIN it was made with is the current one. Changing the PIN used to clear the unlock of the browser that changed it only; every other browser and phone kept the protected folders for up to 12 hours. Unlocks made before the upgrade with the current PIN stay valid.
- The Companion tunnel counts failed authentication attempts per visitor address, with the same `TRUST_PROXY` / `TRUST_PROXY_CIDRS` rule as the rest of the API. It counted by the socket's address, which behind the web container is the same for everyone: twelve bad hellos from anywhere kept every Companion from reconnecting for five minutes. Behind a reverse proxy with a public address, list it in `TRUST_PROXY_CIDRS` (for example `cloudflare`), as for the sign-in limits.

## Upgrading to 0.2.72

No migration and no settings to change: pull and redeploy.

- New `GET /api/playback/next` (signed-in, same filters as `/api/files` plus `currentId` and `direction`): the next or previous video of the grid's view on a connected drive or S3 bucket. It answers `{ file: null, reason: "end" | "outside" }` instead of an error when there is none.
- `GET /api/playback/random` takes the same filters, so random playback opened from the grid stays inside that view. Without filters it behaves as before.
- `/api/files` breaks ties by `id`, so the order of videos with the same sort value no longer changes between pages.
- Clients that play in order (web, Android app with the Companion) now continue to the next video of the view when one ends, and stop at the end of the view. Before 0.2.72, playback in order stopped after each video.

## Upgrading to 0.2.71

Security release, no migration and no settings to change: pull and redeploy. Comes right after 0.2.70: whoever is on 0.2.69 can go straight to 0.2.71.

- **ws 8.23.2** in the server, for the Companion tunnel (`/api/agent/tunnel`):
  - GHSA-rx28-c24h-x234 (high): a peer could make the server hold large buffers with a message sent in small fragments, until memory ran out. The tunnel accepts the upgrade before the Companion authenticates, so this was reachable without credentials during the handshake window.
  - GHSA-w7p6-25gg-jppr (high): crash through an uncaught `TypeError` while parsing frames. Its proof of concept needs compression, which the tunnel already has off (`perMessageDeflate: false`).
- The Companion only uses ws as a client to your own server; it gets 8.23.2 in its next release.

## Upgrading to 0.2.70

Security release, no migration and no settings to change: pull and redeploy.

- **Node.js 24.24.0** in the server, scanner and web build images (was 24.22.1). It brings the November and December 2026 security releases, including several TLS client fixes that apply to the server's connections to S3 buckets and Docker Hub. Checksums are pinned from the release's signed `SHASUMS256.txt`.
- The images' system packages are updated on build: glibc (CVE-2026-136270) in the server and scanner, and dbus (CVE-2026-143951) in the scanner. The web image moves to nginx-unprivileged 1.31.7.
- Fastify 5.12.9 and its cookie, CORS and multipart plugins.

## Windows Companion 0.2.31

- **New settings window.** Each change is written to the settings file by itself and applied without a restart, except the server, the port, FFmpeg's paths, the state folder and the remux: those restart the agent, and wait until it is free or **Apply now** is selected. The tabs are Drives, Connection, General and Advanced; the keys in the file are the same.
- **New setting:** `COMPANION_OPEN_AT_LOGIN` (**Start with Windows**, off by default) adds an entry for the user in Windows' start-up list. The uninstaller removes it.
- **New activity window**, with filters. What the agent warns about is now a warning in it, not an error.
- **The local port.** Windows keeps blocks of ports for itself (Hyper-V, WSL), which change when it starts: `netsh interface ipv4 show excludedportrange protocol=tcp` lists them. When `COMPANION_PORT` is in one, the Companion takes another from its list and the web app tries the same list, so there is nothing to do.
- `scan-state.json` also keeps `scannedAt`, when the last scan that left nothing for later began. Earlier versions ignore it.
- **The agent serves the Companion's windows** (phase 1b of the move to Tauri, `COMPANION_TAURI_PLAN.es.md`), on 127.0.0.1 under `/ui/`. They only open from the tray, through a link that works once and for 30 seconds; the browser's `COMPANION_TOKEN` does not open them. While the agent is down, Activity shows a notice with the latest lines.
- **Times**: a scan that read new videos and a round of transfers end with a line in the activity log saying how long each part took. **Activity › Copy times** copies the latest ones, without names or paths; they are kept in `times.log` in the state folder.
- **Faster scans after a copy**: files copied in the last five minutes no longer cost a 1.5 s pause each. Transfers and downloads read 1 MB at a time instead of 64 KB.
- **FFmpeg 8.1.4** from December's month-end build (`autobuild-2026-12-31-12-43`, SHA-256 pinned).
- Works with any stack from 0.2.63.

## Windows Companion 0.2.30

- **Agent on Node.js 24.24.0**, the December 2026 security release; packaging refuses an older one.
- **Tray on Electron 43.9.2** (embedded Node 24.23.0, with the November fixes). No Electron carries 24.24.0 yet; the tray only shows its own windows and talks to the agent on 127.0.0.1. The requirement rises when Electron catches up.
- **FFmpeg 8.1.4** (FFmpeg-Builds `autobuild-2026-12-12-12-49`, SHA-256 pinned): parser and demuxer fixes for FLAC, JPEG 2000, NSV, Bink and DASH.
- Works with any stack from 0.2.63. Installed Companions update on their own.

## Upgrading to 0.2.69

- **Migration 0036** (applied on start) adds `Disk.lastSeenAt`, empty for every drive. Companions fill it from their heartbeat (at most every 10 minutes); until a drive is connected again its last scan counts.
- **Administration › Drives**: a green «Up to date» chip for drives connected or scanned within the first number of days (30), a red «Reconnect · N days» one from the second (60); nothing in between. Both are set above the drives (`AppSetting` `disk_freshness`, audited as `disks.freshness`).
- A stream that cannot start (409) now says why: no Companion reports the drive connected, its Companion has no remote channel open, or it does not offer remote playback.

## Windows Companion 0.2.29

- **Remote channel at start**: the tunnel opens right after start. Before, it opened only once the first review of every connected drive had finished (and so did the deletion, download and transfer reviews): with thousands of frames to make again, hours without remote playback. Admin › Companions showed «Sin túnel» meanwhile.
- A video is reported as cut short only when at least 10 s of picture are missing (a 2 s clip was reported as cut).
- Works with any stack from 0.2.63.

## Windows Companion 0.2.28

- Stable release, tested on a real PC: installed Companions update on their own. It brings everything below.
- **FFmpeg included**: ffmpeg and ffprobe (FFmpeg 8.1, LGPL build of the FFmpeg-Builds project, pinned by SHA-256) ship in `resources\ffmpeg`. The Companion uses `FFMPEG_PATH`/`FFPROBE_PATH` when set, then its own copy, then what is installed on the PC; the tools are checked again before every scan.
- **A missing tool no longer fails every video**: it is looked for once more, and if still missing the scan leaves the remaining videos for the next check with a single message.
- **Copies in progress**: a file created or modified in the last 5 minutes that changes between two looks 1.5 s apart waits for the next check. While the drive's free space drops faster than 8 MB/s (`COMPANION_BUSY_WRITE_MBPS`), videos are catalogued and their frames and fingerprints wait (the server asks for them on the next scan).
- **Unreadable frames**: after any decoding failure (not a drive that stops answering or a missing codec) a frame is looked for at +2, +10 and +30 s within its own slot, then a little before, never back to the previous frame. Three frames in a row without a picture stop the rest.
- **Cut videos**: when the last frames of a video have no picture, it is stored as incomplete ("no picture after 1:25, although its header says it lasts 2:40") with the frames it has. Stack 0.2.68+ no longer queues its missing frames on every check; it is read again when the file changes.
- Includes everything in 0.2.27. Works with any stack from 0.2.63 (0.2.68 for the cut videos).

## Upgrading to 0.2.68

- No migration and no new setting.
- **Loading**: the page shows the logo's cat closing its eyes while it checks the session (inside the Android app, the same one as its starting screen), and grey shapes of what is coming instead of "Cargando..." texts, in the browser too.
- **Drive at risk** (Administration) is now a shield icon beside the rename pencil, with a tooltip; the "En riesgo" label stays under the name.
- **Cut videos**: a file stored by Companion 0.2.28-beta.2+ as incomplete after its frames ("no picture after 1:25") is no longer queued for frame repair on every check; it is read again when it changes.

## Upgrading to 0.2.67

- **Duplicates** shows every copy's full name and folder (never cut) and marks the words that differ from the other copy.
- **Drive at risk** (Administration, a checkbox per drive): in Duplicates its copies are proposed for deletion and the copy on any other drive is kept, whatever their quality; the assisted mode and the drive plan follow it. A copy already marked Keep stays, and when every copy is on a drive at risk, quality decides as before. Changes are audited (`disk.at-risk`).
- **Migration 0035** (applied on start) adds `Disk.atRisk`, false for every drive.

## Upgrading to 0.2.66

- The browser's player shows its controls while the mouse moves over it (a click no longer hides them; a tap on a phone still toggles them).
- No migration and no new settings.

## Upgrading to 0.2.65

- **The browser's player** now looks like the Android app's (title bar, time bar with mute, previous, play, next, fit, picture in picture and fullscreen) and keeps the size of the detail's picture, which stays as its poster with a loading circle until the first frame.
- No migration and no new settings. The Android app (1.3.0) and the Windows Companion (0.2.27) are unchanged.

## Upgrading to 0.2.64

- **Administration → Captures**: while a disk still has frames at another width, its row says when they are made again (when the disk connects, when the Companion restarts or every 15 minutes; a bucket, on its next scan), and the page refreshes every 15 seconds until they are.
- **Previous in the Android app's player** (app 1.3.0): the page keeps the videos played since the player opened and hands the previous one back (`canPrevious` and the `previous` event, ANDROID_APP_PLAN.es.md). Older apps ignore it.
- No migration and no new settings.

## Android app 1.3.0

- New player controls (title bar with audio track, subtitles and shuffle; lock, previous, play, next, fit and picture in picture at the bottom) and gestures anywhere on the picture: sideways seeks, up or down sets the volume (right half) and the brightness (left half).
- Previous restarts the video, or within its first 3 seconds plays the one watched before; that second part needs stack 0.2.64.

## Windows Companion 0.2.27

- Stable release of the 0.2.27 beta, tested on a real PC: installed Companions update on their own. It brings frames at the width set in Administration → Captures, and everything in the 0.2.26 and 0.2.25 betas (only video files are opened, deleted or downloaded; the tray asks the agent; the activity log in the Companion's language).

## Upgrading to 0.2.63

- **Frame size** (Administration → Captures): the width frames are stored at, in general or per disk: 480, 640 (the default, as before), 960, 1280, 1920 or 3840 px. Before saving, the page estimates what the frames would take against the free space of the volume behind `THUMBNAILS_DIR`, and asks for a confirmation when they would not fit. A video narrower than the chosen width keeps its own width.
- Nothing is made again at once: each disk's frames are redone the next time it connects (a bucket, on its next scan), and every old frame stays until its replacement arrives. Going back to a smaller size frees the space the same way, disk by disk.
- **Migration 0034** (applied on start) only adds columns. After the upgrade the server measures the frames it already has in the background (size and width read from each file, 200 at a time), so on a large catalog the page shows that progress for a while and its estimates are extrapolated until it ends.
- **Windows Companion 0.2.27 is needed** to make frames at another width; older Companions keep making 640 px frames, and the page lists them. S3 buckets need nothing else.
- The Android app (1.2.0) is unchanged.

## Windows Companion 0.2.27 (beta)

- Makes frames at the width the server asks for, and at the start of each scan also redoes the ones stored at another width.
- Includes everything in 0.2.26 (beta) and 0.2.25 (beta), below.

## Upgrading to 0.2.62

- **Zoom in the frame viewer** (detail and Review): wheel, drag, double click, `+`/`-`/`0` and pinch on phones.
- No migration and no new settings. The Android app (1.2.0) and the Windows Companion are unchanged.

## Upgrading to 0.2.61

- **Anterior / Siguiente** take the catalog up to the first video of the new page (on a phone the buttons sit below the whole page).
- No migration and no new settings. The Android app (1.2.0) and the Windows Companion are unchanged.

## Upgrading to 0.2.60

- **Videos privados** (More menu and sidebar, `/privados`): every protected folder in one place, behind the PIN, or the fingerprint inside Android app 1.2.0.
- **Reproducción aleatoria** (More menu and sidebar): a random queue of the videos that can play now (connected drives and S3 buckets), without repeats, from 10 up to 500 (`POST /api/playback/shuffle`).
- **Android app 1.2.0**: a protected folder asks for the fingerprint before the PIN (bridge v6). The first time on each phone the PIN is still needed once.
- Update the stack before the app. No migration and no new settings. The Windows Companion is unchanged.

## Upgrading to 0.2.59

- **Novedades** (More menu and sidebar, `/novedades`): what each release of the stack, the Android app and the Companion brings, also as `CHANGELOG.md` / `CHANGELOG.es.md` on GitHub. After each update the web offers it once.
- **Android app 1.1.1**: while a video loads, the player shows only the loading circle.
- No migration and no new settings. The Windows Companion is unchanged.

## Upgrading to 0.2.58

- **The Android app's fingerprint signs in without the password** (app 1.1.0). With its lock on, after the password is typed once, the fingerprint opens a new session for 60 days, and the protected folders once their PIN was typed on that phone (never with the password alone). **Perfil › Acceso con huella** lists those phones and signs any of them out; Salir in the app, a new `ADMIN_PASSWORD`, turning the lock off or adding a fingerprint to the phone also end it, and a new PIN takes the protected folders away. Migration `0033_app_devices` (a new table, `AppDevice`) runs by itself at start; the server keeps only a hash of each phone's token.
- **Viewing mode** (app 1.1.0): «Modo visualización» in the More menu keeps the screen at a chosen brightness while the app is open, and remembers it.
- **Folders view** in the catalog, beside grid and list: every folder by name with an instant search, its videos, size and drives; a folder opens its videos, each with its drive as a chip.
- Update the stack before the app: app 1.1.0 against an older stack works as 1.0.0 did. The Windows Companion is unchanged.

## Upgrading to 0.2.57

- **The catalog and Review numbers fit the phone.** Up to 640 px wide they scrolled sideways and the third one showed cut off; they are now a 2 × 2 grid.
- **Android app 1.0.0**, the first stable release (APK in GitHub Releases, see «Android app» in the README). Its native player needs stack 0.2.54 or later, and App settings in the menu 0.2.55 or later.
- No migration and no new settings. The Windows Companion is unchanged.

## Upgrading to 0.2.56

- **Disks on phones as one line and a sheet.** Up to 900 px wide, the disks panel no longer scrolls sideways: it shows how many disks are chosen, their initials and names, and **Elegir** opens every disk as a vertical list in a sheet from the bottom (name, letter, size and use, with Mostrar conectados, Todos and Ninguno). The desktop strip is unchanged.
- **Loading shapes inside the Android app.** While the catalog, the numbers and the other sections load, the app shows grey shapes where they will appear instead of «Cargando...» and zeros. In a browser the page keeps its loading text.
- No migration and no new settings. The Windows Companion is unchanged.

## Upgrading to 0.2.55

- **Buttons grow with their label.** With a larger font on the phone (Android passes its font size to the browser and to the app), some labels wrapped and spilled over the button's border; buttons now get taller instead.
- **Ajustes de la app in the More sheet and the sidebar** inside the Android app (app 0.3.0 or later, `ANDROID_APP_PLAN.es.md`), not only in Perfil: the fingerprint lock and the server.
- No migration and no new settings. The Windows Companion is unchanged.

## Upgrading to 0.2.54

- **Remote playback in the Android app's native player** (app 0.2.0 or later, `ANDROID_APP_PLAN.es.md`): inside the app, **Reproducir remotamente** hands the stream session to the phone's player, which reads MKV and HEVC, keeps playing with the screen off and in picture in picture. In a browser, and with the app 0.1.0, playback stays in the page as before.
- **Android's Back button** closes the video's detail, a dialog or a menu before leaving the section.
- The codec notice in the detail is now translated to English.
- No migration and no new settings. The Windows Companion is unchanged.

## Upgrading to 0.2.53

- **VideoCAT works fully at `http://` with a LAN address.** Browsers leave out `crypto.randomUUID` and the clipboard there (they need HTTPS or localhost): changes failed without a word and **Copiar** copied nothing. Both now have a fallback.
- **Ready for the Android app** (`ANDROID_APP_PLAN.es.md`): the web recognizes the app's bridge, counts as installed inside it, and hides Chromecast until the app casts natively.
- No migration and no new settings. The Windows Companion is unchanged.

## Upgrading to 0.2.52

Security release, after a review of the whole system.

- **Sign in again after upgrading**: sessions are now tied to the admin password, so the ones opened with earlier versions close.
- **Visitors can no longer choose their address.** The sign-in and PIN attempt limits count per address, and the server used to take it from any `X-Forwarded-For`, which a visitor can write themselves. Now only proxies on private networks pass it on: the web container, a reverse proxy on your LAN (Nginx Proxy Manager, Caddy, Traefik) and a Cloudflare tunnel need nothing. **Behind a proxy with a public address** (Cloudflare's orange cloud pointing at your IP, a VPS in front), set `TRUST_PROXY_CIDRS=cloudflare` or that proxy's addresses; otherwise every visitor shares that proxy's address and its attempt limit. The server log says at start which proxies it trusts.
- **Salir closes the session for good**, not only in that browser (migration 0032, applied on start), and changing `ADMIN_PASSWORD` closes every open session.
- Audit errors inside a protected folder hide their path and message until the PIN is entered.
- A Chromecast's stream token no longer appears in the server log; backups made with `scripts/backup.sh` are readable only by their owner; fast-uri 3.1.9 and 4.2.4.
- GitHub Actions are pinned to their commits.

## Windows Companion 0.2.26 (beta)

- **Only videos are opened, deleted or downloaded.** Opening a file hands it to Windows, which would run a program or a script found on the drive: the web page's open and delete actions, the server's deletion queue and the downloads folder now accept video files only.
- Includes everything in 0.2.25 (beta), below.

## Upgrading to 0.2.51

- **Videos can open full screen**: the catalog's new **Open in** control (next to grid/list) chooses between the side panel and a full-screen view that shows the video large with all its captures, and every detail at once (location, technical data, duplicates). Each browser remembers its choice, so a phone and a PC can differ. On an open video, the full-screen button or `F` switches between both without changing the choice. In the full-screen view a remote video plays in place, without taking the browser's fullscreen; its fullscreen button still does.
- No migration and no new settings. The Windows Companion is unchanged.

## Upgrading to 0.2.50

- Security: zod 4.6.7 in the server (and the shared package) for [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), high severity: validating an oversized collection could exhaust the server's memory. Zod 3 has no patched release; the schemas VideoCAT uses behave the same in 4. No migration and no new settings.
- The Windows Companion is unchanged (0.2.23-beta.1); it picks up zod 4 in its next release.

## Windows Companion 0.2.25 (beta)

- **The Companion's activity log follows its language too**: the agent's own lines (scans, downloads, deletions, transfers, drive health, the video pipeline) are written in Spanish or English like the rest of the Companion. Error details that come from the system or the server stay as they arrive.
- CI runs the browser tests in Playwright's image, so a slow apt mirror no longer fails pull requests.
- **The agent owns the Companion's settings, drives, pairing call and drive health** (phase 1a of the move to Tauri, `COMPANION_TAURI_PLAN.es.md`). The Electron tray asks for them through the agent's local API under `/tray/`, with a token it makes at each start and never stores; the browser's `COMPANION_TOKEN` cannot reach that API, and neither can any request carrying an `Origin` header. Nothing changes on screen. The tray keeps encrypting the credential, the activity log and the on-demand tasks.

## Windows Companion 0.2.24

- **Electron 43.8.4, with Node.js 24.22.1**: the tray and its windows now carry the October 2026 Node.js security fixes too, like the agent since 0.2.21. The `tray_node_exception` input is gone from the release workflow, betas included: packaging checks both runtimes again and refuses an unpatched one.
- No other changes; installed Companions update on their own.

## Windows Companion 0.2.23

- Drive health (SMART), described under 0.2.49 below; tried on a real PC as 0.2.23-beta.1 and beta.2 before going stable.
- **The Companion speaks English**: its tray menu, settings and activity windows, notifications and tooltip follow Windows' display language, or **Advanced › Language** (`COMPANION_LANGUAGE`: `auto`, `es`, `en`). The agent's own log lines stay in Spanish.
- A hidden button in the Companion settings (for example **Check now** while drive health is off) no longer shows.
- Built like 0.2.21 and 0.2.22, with the tray on Electron's Node 24.22.0 (no Electron release has the October 2026 fixes yet) and the agent on its own patched Node. Installed Companions update on their own.

## Upgrading to 0.2.49 (Companion 0.2.23)

- **Drive health (SMART)**: Companion › Configuración › Salud de discos installs, with one Windows administrator prompt, smartctl 7.5 (smartmontools, pinned by SHA-256) and its collector in `C:\Program Files\VideoCAT SMART`, a results folder in `C:\ProgramData\VideoCAT\smart` that users can only read, and the scheduled task `\VideoCAT\Salud de discos` (S4U, highest privileges, fixed arguments). The Companion, never elevated, starts it when a drive connects and every 6 hours and sends each drive's compact report to `POST /api/agent/disk-health`; the server evaluates it (`evaluateSmartReport`, so the rules change without a new Companion) against the previous check.
- Administración › Discos shows each drive's health; a probable failure (SMART FAILED, uncorrectable sectors, an NVMe critical warning or damaged sectors that grew) shows a notice on every section that can be dismissed until the drive gets worse.
- Migration `0031_disk_health` adds the `DiskHealth` table.
- Turn it off in the Companion before uninstalling it: the task and the Program Files folder are not removed by the uninstaller.
- Drive health needs Companion 0.2.23; with 0.2.22 or earlier nothing changes and each drive says its health was not checked.

## Upgrading to 0.2.48 (Companion 0.2.22)

- **Files with a read problem** (a read that did not answer or failed with an I/O error on a connected drive, usually bad sectors): Companion reads have 30 s and are never retried, and a frame that does not answer leaves the whole file at once; transfers and deletions give up on a drive that stops answering. In the web, the catalog filter **Con problema de lectura**, a notice per drive in Administración › Discos with **Ver archivos** and **Volver a leerlos**, and the same notice in each file's detail.
- **Read again** marks the files (`VideoFile.readRetryAt`, migration `0030_read_retry`); the scan index the Companion asks for at the start of each scan lists them, and it takes them off its list of files at risk. Needs Companion 0.2.22; older ones ignore the list.
- Migration `0030_read_retry` runs on start; it only adds a column.
- Server dependencies: Fastify 5.12.7 (security release 5.12.6, low severity: a `propertyNames` rule on header names; VideoCAT uses none) and @fastify/multipart 10.1.4.
- **Companion 0.2.22** is built like 0.2.21, with the tray on Electron's Node 24.22.0 (no Electron release has the October 2026 fixes yet) and the agent on its own patched Node. Installed Companions update on their own.

## Windows Companion 0.2.21

- Includes everything from 0.2.21-beta.1 and beta.2: drives pinned by marker, renamed folders that are not scanned again, names chosen in the web written to the marker, and downloads of S3 bucket videos through the server (stack 0.2.47).
- **The agent runs as its own executable on a patched Node.js** (`resources/videocat-agent.exe`, Node SEA, 24.22.1): scans, the playback tunnel, uploads, downloads, deletions, transfers and the local listener. **The tray and its windows still run on Electron's Node 24.22.0**, because no Electron release carries the October 2026 Node.js fixes yet; their only network calls are pairing and the drive identity check against your own server. It is published anyway because 0.2.20 runs everything, agent included, on Node 24.19.0.
- Built with the release workflow's `tray_node_exception` input. The packaging check accepts it only while the agent runs a patched Node and no stable Electron release has the fixes; once one does, packaging fails until the Companion moves to it, and the next release drops the exception.
- Installed Companions update on their own, betas included.

## Upgrading to 0.2.47

- **S3 buckets** (Administration › S3 storage): S3-compatible buckets, or a prefix inside them, are catalogued like drives. The optional `videocat-scanner` image (the server's code plus FFmpeg) scans them, serves nothing over HTTP and starts only with the `s3` profile: `docker compose -f docker-compose.hub.yml --profile s3 up -d`, or `COMPOSE_PROFILES=s3` in a Portainer stack. The server plays bucket videos by ranges, the scanner deletes marked ones when *Process pending* asks for it (after checking size and ETag), and Companion 0.2.21 or later downloads them through the server.
- **New setting `STORAGE_SECRET_KEY`** (64 hexadecimal characters, `openssl rand -hex 32`): it encrypts the buckets' secret keys. New installations get it from the installers; add it to existing ones before adding a bucket, and keep it with your backups (the backup scripts already save `.env`). Missing or malformed, the server starts normally and only S3 is disabled.
- **Privacy:** for buckets the server holds an encrypted key and reads the videos (temporary frames are deleted at once). Use a key limited to that bucket or prefix, with delete permission only if you delete from Review.
- Migrations `0027_storage_buckets`, `0028_storage_scans` and `0029_stream_sessions_from_buckets` run on start; they only add tables and columns.
- Lighter images: the server image no longer carries a second copy of Node.js or the development tools (768 → 633 MB).
- Companion 0.2.20 keeps working; bucket downloads need 0.2.21.

## Upgrading to 0.2.46

- **Duplicados** says when the drive selection hides groups: with only some drives selected, a group shows only when every copy is on them, so the list could be empty while the *Duplicados probables* card counts every drive. The empty list now reads *No hay duplicados dentro de los discos seleccionados (1 de 22). Hay 562 grupos en todos los discos.* with **Ver todos**.
- No migrations or configuration changes; Companion 0.2.20 and 0.2.21-beta.1 both work with it.

## Windows Companion 0.2.21-beta.1

- **The agent runs as its own executable on Node.js 24.22.1** (`resources/videocat-agent.exe`, Node SEA): scans, the playback tunnel, uploads, deletions, transfers and the local listener no longer run on Electron's Node. Electron (still Node 24.22.0) keeps only the tray and its windows, whose only network calls are pairing and the drive identity check against your own server; updates are downloaded by Velopack.
- Published as a **GitHub prerelease** for testing: installed Companions do not update to it. Install it with its Setup.exe over the current one (settings, pairing and drives are kept); it updates to 0.2.21 when that is published.
- The agent's log starts with `Agente con Node 24.22.1 (videocat-agent.exe)`.

## Upgrading to 0.2.45 (Companion 0.2.21)

- **Renamed folders are not scanned again**: Companion 0.2.21 recognizes a folder renamed or a file moved on the same drive (same size, modification time and extension, and the old path is gone) and moves its catalog entry with `POST /api/agent/scans/:id/relocate`, keeping tags, review, thumbnails and fingerprint. Ambiguous cases (a folder renamed and also copied, two files that fit equally) are scanned as new, as before. Each scan that moves entries leaves a `scan.relocate` action in Auditoría.
- **A copy no longer takes the original's catalog entry**: the server used to guess moves by name, size and time even when the original was still on the drive, so copying a video on the same drive could drop one of the two from the catalog. Companion 0.2.21 decides moves itself (`movesReported`) and the server stops guessing for it; for older Companions the guess skips entries the current scan already saw in place.
- **Drives are pinned by marker, never by letter**: *Añadir unidad… › Convertir…* writes the `.videocat-disk.json`. Routes by letter saved by older Companions show *sigue la letra* and *Fijar identidad…*, which compares a random sample of that catalog (`GET /api/agent/disks/:id/identity-sample`) with the chosen drive before writing the marker with the same id.
- **Names chosen in the web reach the marker**: the heartbeat returns them for the connected drives and the Companion rewrites only `diskName`, atomically.
- No migrations or configuration changes. Server 0.2.45 works with Companion 0.2.20; the new behaviour needs 0.2.21. **Companion 0.2.21 is published once Electron ships the October 2026 Node.js security release** (every Electron release so far embeds Node 24.22.0 and packaging refuses it); until then 0.2.20 keeps working.

## Windows Companion 0.2.20

- Built on Node.js 24.22.1. Companions 0.2.18 (Node 24.21.0) and 0.2.19 (Node 24.22.0) did not carry the security release: the build runner resolved an older Node 24. The release workflow now pins 24.22.1 and fails if the embedded Node differs.
- **Correction:** only the build ran on Node 24.22.1. The installed Companion runs its agent and tray on the Node embedded in Electron 42.11.12, 24.19.0, which does not have the October 2026 fixes. 0.2.21 moves the agent to its own patched Node.
- The server stays on 0.2.44; no migrations or configuration changes.

## Upgrading to 0.2.44 (Companion 0.2.18)

- **Security release**: the server image runs Node.js 24.22.1 and the Companion carries it too ([October 2026 Node.js security releases](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases): Brotli decoder out-of-bounds write, TLS hostname checks, keep-alive response smuggling). No functional changes.
- No migrations or configuration changes. Companion 0.2.18 updates itself.

## Upgrading to 0.2.43

- **Catálogo**: beside the number of videos, the total size of every match of the current search and filters (not just the page shown), for example *12 videos 340 GB*. It follows each change of search, drive, folder, tag or filter.
- No migrations or configuration changes; the Windows Companion is 0.2.17.

## Windows Companion 0.2.17

- **No more orphan agents**: the agent started by the tray now closes on its own when its tray is gone (closed by force, an installer, a crash), instead of running on and blocking the next update.
- A file found at risk is written to the local scan state at once, so closing the Companion right after never makes the next start read it again.
- If the installer says *Failed to stop application (Access is denied)* and Task Manager shows several *VideoCAT Companion* processes that `taskkill` cannot end, they are stuck in a read on a damaged drive: Windows cannot end a process until that read returns. **Unplug that drive** (they close within seconds) or restart Windows, then run the installer again.
- The server stays on 0.2.42; no migrations or configuration changes.

## Upgrading to 0.2.42 (Companion 0.2.16)

- **Scans no longer stay forever on a file that stops answering** (bad sectors on a connected drive: Windows keeps retrying the read). Every file has a deadline, **Tiempo máximo por archivo** in Companion › Configuración › Avanzado (`COMPANION_FILE_TIMEOUT_SECONDS`, 180 s by default, 30–3600). Past it, the file's FFmpeg/FFprobe processes are stopped and the scan moves on. Each frame extraction also has its own 2-minute limit now.
- The file is catalogued **En riesgo** (badge in the catalog, reason in the detail, category `at_risk_file` in Auditoría) and noted in the Companion's local scan state: later scans skip it without touching it, not even its size, for 30 days, and it still counts as present. After that it is read once more, in case the drive recovered. A file whose basic information (size, date) does not come back within 30 s gets the same treatment. Copy what you can from that drive and check it.
- The agent runs with 16 I/O threads (`UV_THREADPOOL_SIZE`), so one read stuck in the drive never freezes the rest of the Companion.
- **Tray tooltip**: hovering the Companion icon shows what it is doing, the file, how far it got and about how long is left (the same wording as the web's activity panel), for example *VideoCAT · Copiando a la carpeta temporal 63 %*.
- Companion 0.2.16 updates itself. No migrations or configuration changes on the server.

## Upgrading to 0.2.41 (Companion 0.2.15)

- **The tray icon shows when the Companion works**: while it copies, verifies, downloads, scans or deletes, the accent chosen in the web (Tema) travels around the cat's white outline, fading back to white behind it (24 frames, a turn every 1.8 s). Idle, or right after it starts, the icon is white and still as before. The frames are built from the icon itself, at the screen's scale.
- The web sends its accent to the server when it changes and once per visit (`PUT /api/profile/appearance`); the server passes it to the Companion in its heartbeat. Until then the Companion uses Naranja CAT.
- Companion 0.2.15 updates itself. No migrations or configuration changes.

## Upgrading to 0.2.40

- The header's transfers control is now an icon only, the size of the theme button: pause while transfers run, play once stopped, pulsing while the Companion confirms. Its name stays in the tooltip and for screen readers.
- No migrations or configuration changes; the Windows Companion is 0.2.14.

## Upgrading to 0.2.39 (Companion 0.2.14)

- **Detener traslados** in the header, beside the activity indicator (shown while a Companion is connected and there are transfers, or they are stopped). The Companion gets the order with its next heartbeat (about 15 s), finishes the file in progress and starts no other transfer; downloads go on. The button shows *Deteniendo…* until that file is done, then **Reanudar traslados**; Traslados shows a notice with the same button.
- The stop lives only in the running Companion: restarting it goes back to normal transfers, so a forgotten stop never leaves files waiting. Orders given before the Companion started are ignored.
- Needs Companion 0.2.14 (updates itself); an older Companion ignores the order and the button goes back after two minutes. Every stop and resume is recorded in Auditoría (`transfers.stop`, `transfers.resume`).
- No migrations or configuration changes.

## Upgrading to 0.2.38 (Companion 0.2.13)

- **Traslados says when transfers wait for downloads**: while the Companion runs its *A descargar* queue (downloads come first since Companion 0.2.12), Traslados shows *Traslados en espera: el Companion está descargando* with a button to *A descargar*, and the Actividad panel says so too. It disappears as soon as transfers continue.
- Companion 0.2.13 (updates itself) reports that state with its live activity and heartbeat; older servers ignore it.
- No migrations or configuration changes.

## Windows Companion 0.2.12

- **Downloads come before transfers.** When the *A descargar* queue has files for a connected drive, the transfer in progress finishes its current file, then the whole download queue (every connected drive, in one turn) runs before transfers go on. Transfers resume on their own as soon as the queue is empty or paused in the web. Checking an empty queue never interrupts transfers.
- A download requested from the web no longer holds the heartbeat while the queue runs, so the Companion keeps showing as connected during long downloads.
- The server stays on 0.2.37; no migrations or configuration changes.

## Upgrading to 0.2.37 (Companion 0.2.11)

- **Damaged or unfinished videos** (for example an MP4 whose recording or copy stopped before the end: FFmpeg says *moov atom not found* or *Invalid data found when processing input*) are no longer a cryptic metadata error repeated on every scan:
  - Companion 0.2.11 (updates itself) logs *Archivo dañado* with the reason and stores it in the catalog, keeping the tool output as detail;
  - the catalog card shows a **Dañado** badge and the detail shows the reason;
  - Auditoría groups them under the category `damaged_file`;
  - the server no longer offers them for thumbnail repair, so they are only read again when the file changes (a copy that finishes, a repaired file).
- Files already in the catalog with the old error are read once more by the next scan with Companion 0.2.11, get the new message and stop being retried. Nothing is deleted: decide in the catalog what to do with them.
- No migrations or configuration changes.

## Upgrading to 0.2.36 (Companion 0.2.10)

- **Uso por carpeta** shows each selected drive's free space on the map, always in the same color (dashed, not explorable), and the total in the header, so the room left is always in view. It uses the drive's last scan or live report; drives without a measurement are left out. The free blocks hide while searching.
- **Traslados: files leave their drives first.** The server now hands the Companion, in this order: staging copies to clear, files already on their way to staging, files that fit in the staging room left (by the Companion's last report), deliveries, and last the files that did not fit. Companion 0.2.10 (updates itself) stops each file once it is off its drive and delivers in the next round of the same review, so a drive that is both a source and a destination frees room before receiving files. When the staging folder is full, deliveries go first. Companion 0.2.9 keeps working with the new order, delivering each file right after staging it.
- No migrations or configuration changes.

## Upgrading to 0.2.35

- Actividad › Con los discos conectados: each drive is marked with a straight vertical line inset from the corners, instead of a line that curved with the rounded row.
- No migrations or configuration changes; the Windows Companion is 0.2.9.

## Upgrading to 0.2.34

- **New sign-in screen**: a decorative contact sheet of frames beside the form (on a phone, a strip on top), the VideoCAT mark in the chosen accent, ES/EN and theme switches, a show-password button and clear messages for empty fields, a wrong password and too many attempts. It follows light, dark, OLED and the six accents. Nothing from the catalog is shown before signing in: the frames and drives on that screen are illustrations.
- No migrations or configuration changes; the Windows Companion is 0.2.9.

## Upgrading to 0.2.33

- **Actividad › Con los discos conectados**, at the top of the panel: *Faltan x de y por mover* with a progress bar, overall and per connected drive, and a badge per drive: **Puedes desconectarlo** or **Espera** (files still to leave it, files that can arrive now, queued downloads). "y" counts what was done with that drive since it was connected; the connection time is kept in server memory, so after a server restart it starts again at the next heartbeat. Files waiting for room on a drive do not hold it: they stay safe in the staging folder.
- **Palabras clave** of starred folders now match exactly, as whole words of the file name, ignoring case, accents and separators (`GATO`, `.gato.`, `mi_gato_2024` match; `gatos`, `gatito`, `gatoo` do not). The folder name itself keeps the broad search (contained, one letter of difference). Saved keywords keep working; some files that matched before may no longer be offered.
- No migrations or configuration changes; the Windows Companion is 0.2.9.

## Upgrading to 0.2.32

- **Traslados › Para continuar** in two groups, side by side: *Reciben material* (drives that files are copied onto from the staging folder, including *Faltará espacio* and *Libera espacio*) first, and *Copian a la carpeta temporal* (drives whose files still have to leave). Each group shows how many drives and how much data.
- By default the drive that still has to receive the most data comes first; its notices stay together. *Conectados* and *Nombre* are the other orders; the choice is remembered in that browser.
- No migrations or configuration changes; the Windows Companion is 0.2.9.

## Upgrading to 0.2.31

- The drive strip lists the drives connected to the Companion first (each group keeps its alphabetical order) and scrolls back to the start when they are detected, so *Mostrar conectados* never leaves one out of view.
- No migrations or configuration changes; the Windows Companion is 0.2.9.

## Upgrading to 0.2.30

- **Eliminar unidad** in Administración, for drives that no longer exist (shown only while the drive is disconnected; typing ELIMINAR confirms). It removes the drive with its catalog, thumbnails, scans, errors and starred or favorite folders, cancels pending transfers to or from it and closes their jobs. No file on any drive is touched; the deletion history keeps the drive name, and the action is recorded in Auditoría (`disk.remove`). It is refused while the drive is connected (the next scan would add it back) or while files from or to it wait in the Companion staging folder.
- **Uso por carpeta**: instant search on the map (shortcut `/`, Esc clears). Blocks that do not match leave and the rest grow; folders that only lead to a match shrink to it. Case and accents are ignored; at the last level it filters the videos.
- The rename pencil in Administración now sits right after the drive name.
- No migrations or configuration changes; the Windows Companion is 0.2.9.

## Upgrading to 0.2.29 (Companion 0.2.9)

- **Smoother remote playback (4K)**: a playback request used to get 512 KB per round trip, one at a time per Companion, so high-bitrate videos stalled on *cargando* and started slowly. Now each request streams to the end with read-ahead: the server keeps up to 8 chunks in flight with the Companion and holds the amount chosen in **Perfil › Reproducción › Lectura anticipada** (8–128 MB, 32 MB by default) ahead of the browser. nginx no longer buffers `/api/streams/` (no video copies on the web container's disk, and the browser's pace reaches the server).
- Windows Companion 0.2.9 (updates itself) keeps the file open while it plays instead of opening it for every chunk, and lets go of it after 30 s without reads so the drive can be ejected. The server works with Companion 0.2.8 too.
- Opening VideoCAT through a public domain (Cloudflare Tunnel) sends the video out and back through the internet connection, even on the LAN: its upload speed caps playback.
- No migrations or configuration changes.

## Upgrading to 0.2.28

- **Drive names**: Administración lets you rename a drive (pencil next to its name). The chosen name is what everyone sees in VideoCAT and scans keep it; *Usar el nombre detectado* goes back to the Companion's name on the next scan. Useful for drives added by path, which are detected as `H:\`.
- **Favorite folders win**: verified and covered by tests; a favorite is never queued by a tag rule, and marking it afterwards withdraws what had not left its drive.
- **Traslados**: Consolidar, Agrupar and Mover por etiqueta now sit side by side; every transfer is listed in one grid (*Traslados en curso*) with filters by kind. Hovering (or focusing) a card in *Para continuar* shows what is still due on that drive: files to copy onto it in green, files that will leave it in red, with some names.
- Migration `0026_disk_name_locked` runs automatically. No configuration changes; the Windows Companion is 0.2.8.

## Upgrading to 0.2.27

- **Mover por etiqueta** in Traslados: a standing rule "tag → starred folder". Every video with the tag, including the ones tagged later, joins the rule's transfer and moves through the Companion staging folder when its drive is connected. Removing the tag from a video, or removing the rule, withdraws what has not left its drive yet. One folder per tag; "Marcado para borrar" cannot be used. Favorite folders, protected folders, files already in the folder and identical files at the destination are left alone.
- Migration `0025_transfer_tag_rules` runs automatically. No configuration changes; the Windows Companion is 0.2.8.

## Upgrading to 0.2.26

- Transfers no longer wait forever for a file that was moved or deleted by hand: when a scan no longer finds it, its transfers that had not started are cancelled with the reason ("El archivo ya no estaba en su disco en el último escaneo"). Files already in the staging folder are never touched. Existing stuck items are cleared the next time Traslados is opened.
- Checked against production data: transfers do not affect duplicate detection (no duplicate group involved a file in transit, and every finished transfer points to its destination). Duplicates only count files that the last scan of their drive found.
- No migrations or configuration changes; the Windows Companion is 0.2.8.

## Upgrading to 0.2.25

- **Access proxies (Cloudflare Access and similar)**: when the proxy session expired, the installed app opened from its cached shell and every API call failed with "Failed to fetch" (the proxy redirects to its sign-in on another domain, which the CSP blocks). Now:
  - opening or reloading the app asks the network first (the cached shell is only the offline fallback), so the proxy can show its sign-in;
  - if an API call is redirected by a proxy, VideoCAT shows *Tu sesión de acceso expiró* with **Volver a iniciar sesión**, which goes through `/api/session/return` (same-site paths only) and comes back to the same page.
  - Until the new version is installed, press **Ctrl+Shift+R** (Cmd+Shift+R on macOS) on the site to sign in to the proxy again.
- A blocked inline script reported by the browser on a Cloudflare-proxied site comes from scripts Cloudflare injects (for example JavaScript detections); VideoCAT's CSP blocks it on purpose and nothing breaks. It can be turned off in Cloudflare › Security › Bots for that hostname.
- No migrations or configuration changes; the Windows Companion is 0.2.8.

## Upgrading to 0.2.24

- **Uso por carpeta** is now an explorer: a click enters a block and shows that folder's whole distribution (any depth); at the last level the videos themselves appear as blocks sized by file size, with their thumbnail, and a click opens the video. A trail and **Subir** (or Backspace) go back. *Ir al catálogo* moved to the right click menu.
- No migrations or configuration changes; the Windows Companion is 0.2.8.

## Upgrading to 0.2.23

- **Carpetas favoritas** in Uso por carpeta: right click a block (or use the heart in Carpetas repetidas) to mark it as a favorite. Its videos, subfolders included, are never offered to move: they are left out of consolidations, Agrupar archivos and new transfers. Marking a favorite takes its files out of transfers that had not started for them; files already in staging finish their way. A favorite can still receive files if it is also starred.
- Migration `0024_folder_favorites` runs automatically. No configuration changes; the Windows Companion is 0.2.8.

## Upgrading to 0.2.22

- **Palabras clave** for each starred folder (Traslados › Carpetas con estrella): optional extra words that *Agrupar archivos* also looks for, with the same rules as the folder name. The session shows which keyword matched each file.
- Migration `0023_transfer_group_keywords` runs automatically. No configuration changes; the Windows Companion is 0.2.8.

## Upgrading to 0.2.21

- Visual only: Traslados drops the coloured top and left borders that curved with rounded corners; kinds are marked with the house straight vertical line (`vc-accent-bar`). The rule is written in AGENTS.md › UI Conventions.
- No migrations or configuration changes; the Windows Companion is 0.2.8.

## Windows Companion 0.2.8

- **Configuración › Avanzado › Clic en el ícono** (`TRAY_CLICK_ACTION`): a click or double click on the tray icon opens VideoCAT (default), shows the activity window or opens the settings. One action per gesture. Applies as soon as it is saved. The server stays on 0.2.20.

## Upgrading to 0.2.20 (Companion 0.2.7)

- New **activity indicator** in the header, next to the theme button: it shows what the Companion is doing right now (copying to or from the staging folder, verifying, downloading, scanning or deleting) and opens a live panel with progress, speed, ETA, a speed chart, what is waiting and the latest movements.
- Windows Companion 0.2.7 (updates itself) reports that activity about once a second while busy, and the live free space of every connected drive in each heartbeat, so "Faltará espacio" and "Libera espacio" follow what you delete without waiting for a rescan.
- Live activity is kept in server memory only and expires 30 s after a Companion stops reporting. No migrations or configuration changes.

## Upgrading to 0.2.19

- Transfers no longer refuse a destination without room (by its last scan): consolidations and grouped files are created anyway, leave their drives and wait in the Companion staging folder. Traslados shows *Faltará espacio en…* with how much to free; the Companion measures again when the destination is connected and delivers once there is room.
- Release builds compile the web bundle once on the native platform (less memory and time for multi-arch images).
- No migrations or configuration changes; the Windows Companion stays on 0.2.6.

## Upgrading to 0.2.18

- **Traslados** redesigned: summary with the staging folder at the top, a compact "Para continuar" block (drives to connect, space to free, missing staging folder), starred folders as cards with their size, free space and namesakes, and direct **Consolidar** and **Agrupar archivos** buttons. Consolidar and Agrupar now live in two columns with their own colour and their own transfers.
- No migrations or configuration changes; the Windows Companion stays on 0.2.6.

## Upgrading to 0.2.17

- Image hardening after a vulnerability scan of 0.2.16 (Docker Scout / Trivy):
  - Server image moves from Debian 12 (bookworm) to **Debian 13 (trixie)** and installs the latest security updates on every build. Critical findings go from 4 to 0; the remaining ones are Debian advisories without a published fix, in system tools the server does not use.
  - The server image no longer ships `npm`, `npx`, `corepack` or `yarn` (the Node base image bundles them with their own vulnerable dependencies). Migrations run with the Prisma CLI directly. If you ran `npx` inside the container by hand, use `./node_modules/.bin/prisma` instead.
  - Web image applies Alpine security updates on every build.
  - CI scans both images with Trivy and fails on critical or high findings that already have a fix.
- No configuration changes; the Windows Companion stays on 0.2.6.

## Upgrading to 0.2.16

- Transfers: every state change reported by a Companion is now applied atomically against the state and holder it was based on, so a cancel from the web or two Companions at the same moment can never overwrite each other.
- The catalog folder tree has an **Agrupar archivos** shortcut on every folder.
- No migrations or configuration changes; the Windows Companion stays on 0.2.6.

## Upgrading to 0.2.15

- **Agrupar archivos** in Traslados: pick a folder (it gets a star) and decide, file by file like in Review, which files with a similar name on any drive move into it (`F` group, `J` ignore, `Z` undo). Files travel through the Companion staging folder exactly like a consolidation.
- Migration `0022_transfer_group_ignores` runs automatically. No configuration changes; the Windows Companion stays on 0.2.6.

## Upgrading to 0.2.14 (Companion 0.2.6)

- New section **Traslados** (`/traslados`) and **Consolidar** in Uso por carpeta: star the folder that should receive the contents of its namesakes; files move through a local staging folder of the Companion and are only removed from a place after their copy in the next one is verified with SHA-256.
- Migration `0021_transfers` runs automatically when the server starts.
- Windows Companion 0.2.6 (updates itself): set **Configuración › Archivos › Carpeta temporal de traslados** (`COMPANION_STAGING_DIR`). Without it transfers wait; the Companion always leaves 5 % of that drive free. `COMPANION_TRANSFER_POLL_MS` (default 60000) sets how often it checks for transfer work.

## Upgrading to 0.2.13

- New section **Uso por carpeta** (`/uso-por-carpeta`): folders with the same name are merged across drives and levels; exclusions are stored on the server. No configuration changes; the Windows Companion stays on 0.2.5.

## Upgrading to 0.2.12 (Companion 0.2.5)

- Dependency maintenance: nginx 1.31.6, @fastify/multipart, cookie and cors, ws and Vite updates. Prisma stays on 6.12 because 6.13 through 7.x pull a vulnerable deepmerge-ts into the migration CLI.
- Windows Companion 0.2.5 moves to Electron 42.11.12 (Chromium security fixes); installed Companions update themselves.
- No configuration changes.

## Upgrading to 0.2.11 (Companion 0.2.4)

- Fixes Companion heartbeats failing with `400 Invalid uuid` on `mountedDiskIds`. Folders added by hand in the tray had non-UUID ids; the server now accepts them, so those Companions show as online again and their delete and download queues are processed. Deploy the server first: it fixes existing installations without touching the Companion.
- Windows Companion 0.2.4 gives newly added folders real UUIDs. Installed Companions update themselves; existing folders keep their ids and catalog.

## Upgrading to 0.2.10

- Review shows vertical videos whole: a vertical canvas on phones, a blurred fill instead of black bars, and 9:16 gallery tiles. No configuration changes.

## Upgrading to 0.2.9

- The "new version" prompt of the installed app always reloads into the new version. If an older prompt does nothing, close every VideoCAT window and tab and open it again. No configuration changes.

## Upgrading to 0.2.8

- Review shortcuts changed: `Space` now toggles a privacy mode (black screen, decisions disabled) and `Enter` plays the frames. Decisions show a short confirmation at every screen size. No configuration changes; the Windows Companion stays on 0.2.3.

## Upgrading to 0.2.7

- VideoCAT is now an installable web app (PWA). Browsers only offer installation over HTTPS (or `localhost`); keep the reverse proxy forwarding every path to the `web` container so `/sw.js` and `/manifest.webmanifest` are served with their own cache headers.
- Security fix in the `web` image: the HTML and static files were served without CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` and HSTS because nginx drops server-level headers in locations that set their own. Every route now sends them. If your reverse proxy adds its own CSP, make sure it allows `worker-src 'self'` and `manifest-src 'self'`.
- No configuration changes; the Windows Companion stays on 0.2.3.

## Upgrading to 0.2.6

- Security update: `@fastify/busboy` 3.2.2 fixes a high-severity denial of service through malformed multipart uploads (GHSA-xjh9-v7x6-24jw, GHSA-x8mw-p69m-v3mx), and `fastify` 5.12.5 / `fast-uri` fix two moderate advisories. Upgrade from 0.2.5 or earlier; no configuration changes.

## Upgrading to 0.2.5

- On phones and tablets, the fullscreen frame gallery (Review and file detail) moves between frames with horizontal swipes. No configuration changes; the Windows Companion stays on 0.2.3.

## Upgrading to 0.2.4

- The Duplicates badge in the menu now counts only groups that still need a decision (two or more copies not marked for deletion), using the same detection as the Duplicates view. No configuration changes; the Windows Companion stays on 0.2.3.

## Upgrading to 0.2.3

- Docker stack: the mobile Review confirms each decision with a short animation, keeps the file name pinned at the top and returns to the top after every decision. No configuration changes.
- The Windows Companion now ships as `VideoCAT-Companion-win-Setup.exe` and updates itself from GitHub Releases. On each PC, close the portable `.exe` (0.2.2 or earlier), run Setup.exe once and delete the portable file; settings and pairing in `%APPDATA%\@videocat\agent-windows` are kept.

## Upgrading to 0.2.2

- Review shortcuts changed: `F` keeps, `J` marks for deletion and `P` toggles full screen.
- Install Windows Companion 0.2.2 for the paged settings window.

## Upgrading to 0.2.1

- Update the stack's Compose file from `docker-compose.hub.yml`: it adds the one-shot `thumbnails-init` service that repairs thumbnail uploads failing after 0.2.0 on existing volumes.
- Install Windows Companion 0.2.1 for the redesigned settings window and clearer upload error logs.

## Upgrading to 0.2.0

- Install Windows Companion 0.2.0 on every PC. On first start it generates `COMPANION_TOKEN` if none exists.
- Open the Companion settings, use **Copiar token** and paste it in VideoCAT › Profile › Local Companion in each browser that opens, copies or deletes files on that PC. Until then, those local actions answer "token missing or invalid"; remote playback, scans and queues through the server keep working.
- Theme, density and language preferences are stored per browser; earlier light/dark choices are kept.

## Backup

```bash
./scripts/backup.sh
./scripts/verify-backup.sh ./backups/videocat-YYYYMMDDTHHMMSSZ
```

PowerShell:

```powershell
.\scripts\backup.ps1
```

The backup includes a PostgreSQL dump, `thumbnails_data`, checksums and `.env` when it exists. Protect the generated directory with filesystem permissions and encryption. Do not commit it.

## Restore Drill

`verify-backup.sh` only proves that a backup is complete and readable: checksums, gzip and tar. The drill proves it restores. It restores the backup into a **separate stack, with its own volumes and nothing published**, and compares the result with the backup. The running catalog is never touched.

Run it from the stack folder, right after a backup, so the counts match:

```bash
backup="$(cd "$(ls -d ./backups/videocat-* | tail -n1)" && pwd)"   # absolute: the drill runs from another folder
drill="$(cd .. && pwd)/videocat-restore-drill"
test ! -e "$drill" || { echo "$drill already exists"; exit 1; }
mkdir -p "$drill/scripts"
cp docker-compose.hub.yml "$drill/" && cp scripts/restore.sh scripts/verify-backup.sh "$drill/scripts/"

# The drill's own project name, no published ports, no S3 scanner and no proxy or tunnel.
# Copying the stack's override could start a second Caddy or tunnel connector.
grep -vE '^(COMPOSE_FILE|COMPOSE_PROJECT_NAME|COMPOSE_PROFILES)=' .env > "$drill/.env"
printf 'COMPOSE_PROJECT_NAME=videocat-restore-drill\nCOMPOSE_FILE=docker-compose.hub.yml:compose.override.yml\n' >> "$drill/.env"
chmod 600 "$drill/.env"
printf 'services:\n  server:\n    ports: !reset []\n  web:\n    ports: !reset []\n' > "$drill/compose.override.yml"

cd "$drill"
docker compose up -d --wait                       # an empty VideoCAT, migrated by its server
./scripts/restore.sh "$backup" --confirm
docker compose up -d --wait

# Compare with the backup
docker compose exec -T web wget -qO- http://127.0.0.1:8080/api/health; echo
docker compose exec -T postgres psql -U videocat -d videocat -tAc 'SELECT count(*) FROM "VideoFile"'
docker compose exec -T server sh -c 'find /data/video-catalog/thumbnails -type f | wc -l'
tar -tzf "$backup/thumbnails.tar.gz" | grep -vc '/$'
```

Expected:
- `{"ok":true}`.
- The number of videos equals what the stack's own database reports (run the same `psql` line in the stack folder).
- The two thumbnail counts are equal.

Then remove the drill, from its folder only:

```bash
docker compose down -v && cd .. && rm -rf videocat-restore-drill
```

`down -v` deletes the drill's volumes. Run it only inside the drill folder, where `docker compose ls` shows the project as `videocat-restore-drill`.

### Restoring for real

`scripts/restore.sh` replaces the database and thumbnails of the stack in the current folder. Run it from that folder, with PostgreSQL running:

```bash
./scripts/restore.sh ./backups/videocat-YYYYMMDDTHHMMSSZ --confirm
```

The script:
1. verifies the backup;
2. stops every running service except PostgreSQL;
3. loads the dump into an emptied `public` schema in a single transaction. If any statement fails, the database is left exactly as it was;
4. replaces the thumbnails, unpacking them first into a staging folder;
5. starts the stopped services again, whether the restore worked or not.

Migrations newer than the backup run when the server starts.

## Proxy And Retention

- Set `TRUST_PROXY_CIDRS` to the reverse proxy IP or CIDR whenever possible, for example `172.16.0.0/12,192.168.1.30`.
- Keep `COOKIE_SECURE=true` for HTTPS deployments.
- Retention is configured by `AGENT_ERROR_RETENTION_DAYS`, `ACTION_AUDIT_RETENTION_DAYS` and `SCAN_RETENTION_DAYS`.
- Invoke `POST /api/admin/maintenance/prune` as an authenticated administrator to remove eligible historical records. It never deletes catalogued videos or thumbnails.

## Release Evidence

Tags run the SBOM workflow and attach a GitHub artifact attestation. Docker image signing requires a configured publishing workflow and registry credentials; until then, use immutable version tags and verify the Companion SHA-256 release asset.
