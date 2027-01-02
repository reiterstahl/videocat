# VideoCAT Companion in Rust

The Windows Companion, rebuilt one function at a time. The plan, with what each stage may touch, is [COMPANION_RUST_PLAN.es.md](../../COMPANION_RUST_PLAN.es.md). The Companion people install today is still [apps/agent-windows](../agent-windows).

| Folder | What it is |
| --- | --- |
| `core` | Markers, the walk of a drive, `scan-state.json`, metadata, frames and fingerprints. No network, no writes to a drive. |
| `server` | Talks to the server. `Question`, in `client.rs`, is all that can be asked, and `Change`, in `changes.rs`, all that can be changed, which only the engine may use. It also opens the installed Companion's credential, without changing it. |
| `system` | The few things asked of the operating system itself: the space of a drive, long paths. |
| `engine` | **`videocat-engine`**, stage 3: the scan of a drive. The installed Companion starts it for the drives chosen in *Configuración*. |
| `reader` | **VideoCAT Lector**, stages 1 and 2: a portable program that compares this engine with the installed Companion and forecasts its next scan. |
| `companion` | **`videocat-companion`**, stage 4: the icon by the clock, its menu and its windows, in place of Electron. It starts the same agent in Node. Not in any installer yet. |
| `tools` | The test videos, the comparison with the current Companion and the packaging of the reader. |
| `CONTRACT.md` | What the Companion and the server say to each other. |

## None of it can write to a drive

`clippy.toml` forbids every function that writes, renames, deletes or starts a program. Two files are allowed to: `core/src/own_folder.rs`, which only writes inside the program's own folders (its work, and the settings and credential of the Companion), and `core/src/process.rs`, which starts FFmpeg. The same file forbids requests to the server outside `server/src/client.rs`, and changing the catalog outside `engine/src/clerk.rs`. CI fails when the lint does or when another file asks for an exception.

## How the Companion uses the engine

The agent in Node still decides when a drive is scanned. For the drives in `COMPANION_NEW_ENGINE_DISK_IDS` it starts `videocat-engine scan` and writes one line of JSON, the order (`engine/src/order.rs`), on its standard input: the credential goes there, never in the arguments or the environment. The input stays open; when it closes, because the agent ended, the scan stops. The engine answers a JSON object per line:

| Line | What it is |
| --- | --- |
| `{"say":{"text","values"},"level"}` | A line of *Actividad*: the Spanish text and its values apart, so that the agent can translate it |
| `{"reading":{"filename","filesDone","filesTotal"}}` | The video being read |
| `{"times":{…}}` | How long each part took |
| `{"ended":"done"}` | Always the last one. Also `stopped`, `server`, `drive` (it was unplugged) and `fault`, with a `problem` |

After a `fault`, or if the program is missing or dies, the current engine goes on with that scan and does the next ones until the Companion restarts. Both keep the same `scan-state.json`, so a drive can change engine at any time without being read again.

It does a few things differently on purpose: it walks the drive once instead of twice, sends the batches while it keeps reading, replaces `scan-state.json` in one step, splits what goes to Audit in groups of 200 (the server refuses more), and goes around a folder that cannot be read. What it sends is the same.

## The tray

Everything the Companion decides is in `companion/src/app.rs`, which knows nothing of Windows: it asks a `Desk` (`desk.rs`) to show, notify or copy. `companion/src/screen` is the `Desk` of Windows and `examples/headless.rs` the one of the tests, which also runs on Linux.

- **The windows** are the agent's own pages, in WebView2. The page gets no objects or messages from the program, and cannot go to another address, open a window or ask for a permission. Closing the last window ends WebView2.
- **The credential** is kept in the file and the format of the Companion with Electron (`companion-credential.json`, sealed with the key in `Local State`, which DPAPI protects), and only written when pairing. Going from one to the other, and back, never asks to pair again.
- **Only one runs.** It does not start while the Companion with Electron is open: two agents would do the same work.
- **If it fails**, the details stay in `%LOCALAPPDATA%\VideoCAT\companion-error.txt` and a notice says so.
- **Updates** answer that it is not installed: they come with its installer.

## Working on it

Rust is pinned in `rust-toolchain.toml`. Without Rust or Windows at hand, `dev/Dockerfile` has both the compiler and Wine:

```sh
docker build -t videocat-rust dev
dev/cargo.sh test
dev/cargo.sh clippy --all-targets --target x86_64-pc-windows-gnu
dev/cargo.sh build --release --target x86_64-pc-windows-gnu
```

Wine is good for looking at the window, not for deciding what Windows does: there, a tool started by Node ends its lines with `\n`, and in Windows with `\r\n`. The answer that counts is the `windows` job in GitHub.

## Comparing with the current Companion

```sh
npm ci && npm run build -w @videocat/shared      # in the repository's root
dev/cargo.sh build
node tools/compare.mjs --reader target/debug/videocat-reader
```

It makes a folder of small videos (healthy, cut, damaged, without a picture, with odd names and long paths), scans it with the real Companion against a server that only takes notes, reads it with this engine, and tells every difference in dates, sizes, metadata, messages, fingerprints and the bytes of each frame. Then it plants differences on purpose and fails if one goes unseen. It needs FFmpeg and Node 22 or later.

## Comparing a forecast with a scan

```sh
node tools/forecast.mjs --reader target/debug/videocat-reader
```

It forecasts a scan, lets the real Companion do it against a small server with the catalog's rules, and compares what was read, moved, called absent and noted, scan after scan over the same drive: new videos, renamed folders, copies, ties, files at risk, a lost state file, a closed folder. It also fails if the forecast asks the server for anything but its three questions. On Windows, `--sealed` has the real Electron encrypt the credential first, as the installed Companion does.

## Comparing both scans

```sh
node tools/scan.mjs --engine target/debug/videocat-engine     # --only compare, --only faults
```

The real agent scans the same drive with both engines at the same time, each against its own catalog, through the same life of a drive as the forecasts and with the odd videos of the comparison. Everything sent and noted must be the same: records, the bytes of each frame, moves, what is present and missing, Audit, `scan-state.json` and *Actividad*. Then each engine goes on with what the other left. At the same time it breaks the new one: killed in the middle, the Companion closed, the drive unplugged, the server down, a file that never answers, one still being copied, a busy drive, FFprobe missing, no engine at all.

## Using the tray

```sh
dev/cargo.sh build -p videocat-companion --example headless
node tools/tray.mjs --companion target/debug/examples/headless
```

The real agent behind the tray without its screen: the menu, what the pages ask for, pairing, a fallen agent, and that nobody stays behind when the tray is closed by force. On Windows, `--electron` has the real Electron open the credential it kept, and the other way around. `tools/desktop.mjs` uses the program itself on the desktop of GitHub's Windows, with real clicks, and leaves a picture of each step in the `escritorio` artifact.

In Wine the program needs `WebView2Loader.dll` (in the `webview2-com-sys` crate) beside it, and there is no WebView2: only the icon, the menu and the notices can be seen. Built on Windows, it carries that file inside.

Any change to `packages/shared/src/media.ts` has to be made here too: the server uses it for videos in buckets, and CI runs the comparison when either side changes.
