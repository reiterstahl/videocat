# What the Companion and the server say to each other

The server does not change while the Companion is rebuilt, so this is fixed. The schemas are the server's: [packages/shared/src/index.ts](../../packages/shared/src/index.ts), [companion-tunnel.ts](../../packages/shared/src/companion-tunnel.ts) and the routes in [apps/server/src/routes](../server/src/routes). `contract/scan.json` has one real request of each kind of a scan, written by `tools/compare.mjs --examples`; the server's answers there are those of the comparison's own server. Each stage adds the examples of what it takes over.

## Every request

- `Authorization: Bearer <credential>`, the paired one or the shared `AGENT_TOKEN` of older setups.
- `X-VideoCat-Companion-Id: <uuid>`. A paired credential only works with its own Companion's id, and the server uses it as the owner of a scan.
- 60 s limit. Three attempts, 0.8 s and 1.6 s apart, for network failures, 408, 429 and 5xx except 507. Any other answer is final.
- `401` with "Invalid agent token" or "Invalid agent credentials": the Companion must be paired again.

## Routes

| Route | For | Changes something | Stage |
| --- | --- | --- | --- |
| `GET /api/agent/disks/:id/scan-index` | What the catalog has of a drive, and files to read again | No | 2 |
| `GET /api/agent/disks/:id/thumbnail-repair-queue?widths=1&cuts=1` | Frames to make again, and their width | No | 2 |
| `GET /api/agent/disks/:id/fingerprint-repair-queue` | Videos without a fingerprint, at most 5,000 | No | 2 |
| `POST /api/agent/register-disk` | The drive, its letter and its space | Catalog | 3 |
| `POST /api/agent/scan/start` | Opens a scan; only one per drive | Catalog | 3 |
| `POST /api/agent/files/batch` | Up to 200 videos, with `movesReported: true` | Catalog | 3 |
| `POST /api/agent/thumbnails/upload` | One frame, as a form | Catalog | 3 |
| `POST /api/agent/scans/:id/relocate` | Up to 100 files that only changed folder | Catalog | 3 |
| `POST /api/agent/errors/batch` | Up to 200 problems, for Audit | Catalog | 3 |
| `POST /api/agent/scans/:id/seen` | Paths present, 500 at a time | Catalog | 3 |
| `POST /api/agent/scan/finish` | Ends the scan. `reconcile: false` after any folder that could not be read: nothing is called missing | Catalog | 3 |
| `POST /api/agent/pair` | Exchanges a code for a credential | Credentials | 4 |
| `POST /api/agent/companion/heartbeat` | Every 15 s: drives, space, activity; brings back commands and names | Status | 5 |
| `POST /api/agent/companion/activity` | What it is doing now | Status | 5 |
| `POST /api/agent/disk-health` | What smartctl said | Status | 5 |
| WebSocket tunnel | Remote playback: `hello`, `ready`, `stream.open`, `stream.range`, `stream.cancel` | No | 5 |
| `GET /api/agent/disks/:id/identity-sample` | 30 files to recognise a drive | No | 5 |
| `GET /api/agent/downloads/queue` | Downloads asked for; with `staleMs`, it also ends the ones without progress | Downloads | 6 |
| `GET /api/agent/downloads/:id/content` | A video of a bucket | No | 6 |
| `PATCH /api/agent/downloads/:id/status` | Progress and result | Downloads | 6 |
| `GET /api/agent/transfers/work` | The next step of each transfer; asking also adds new videos to automatic transfers | Transfers | 7 |
| `POST /api/agent/transfers/lookup` | State of the transfers it has in staging | No | 7 |
| `POST /api/agent/transfers/items/:id/transition` | A step was done | Transfers | 7 |
| `GET /api/agent/disks/:id/delete-queue` | Videos marked to delete | No | 7 |
| `POST /api/agent/files/:id/deletion-result` | Deleted, missing or refused | Catalog | 7 |

In stage 2, a drive is asked for by its marker's `diskId`, which the server also takes as an identifier; `register-disk` is what gives its own, and that one changes the catalog. `404` "Disk not found" means that the server does not know the drive yet.

In stage 3 both engines make the same requests, and the differences are only in when: the new one sends a batch while it goes on reading. Two differences reach Audit: a folder that cannot be read is told once (the current engine tells it twice, because it walks the drive twice), and the system's own words after the code are Windows', not Node's.

"Changes something" was read in the server's own code: asking is not always harmless.
