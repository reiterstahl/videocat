# VideoCAT Companion in Rust

The Windows Companion, rebuilt one function at a time. The plan, with what each stage may touch, is [COMPANION_RUST_PLAN.es.md](../../COMPANION_RUST_PLAN.es.md). The Companion people install today is still [apps/agent-windows](../agent-windows).

| Folder | What it is |
| --- | --- |
| `core` | Markers, the walk of a drive, `scan-state.json`, metadata, frames and fingerprints. No network, no writes to a drive. |
| `server` | Talks to the server. For now it can only ask: `Question`, in `client.rs`, is the whole list of addresses it knows. It also opens the installed Companion's credential, without changing it. |
| `reader` | **VideoCAT Lector**, stages 1 and 2: a portable program that compares this engine with the installed Companion and forecasts its next scan. |
| `tools` | The test videos, the comparison with the current Companion and the packaging of the reader. |
| `CONTRACT.md` | What the Companion and the server say to each other. |

## Reading stages cannot write to a drive

`clippy.toml` forbids every function that writes, renames, deletes or starts a program. Two files are allowed to: `core/src/own_folder.rs`, which only writes inside the program's own folder, and `core/src/process.rs`, which starts FFmpeg. CI fails when the lint does or when another file asks for the exception. The same file forbids every request to the server that is not a question.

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

Any change to `packages/shared/src/media.ts` has to be made here too: the server uses it for videos in buckets, and CI runs the comparison when either side changes.
