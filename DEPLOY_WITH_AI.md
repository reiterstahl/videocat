# Deploying VideoCAT with an AI agent

This file is written for an AI agent (Claude, ChatGPT, Gemini, Copilot or any other) that a person asked to install VideoCAT on their server. A person can read it too, but the steps assume someone who runs the commands and checks each result.

**If you are the agent:**

- Talk to the person in the language they wrote to you in. Commands and file contents stay as written here.
- Follow the steps in order.
- Ask before every decision listed in step 2, and do not guess the answers.
- Stop and explain when something does not match what this guide expects.

What a good result looks like: three containers running and healthy, the person signed in at the address they chose, and a backup tested. Pairing the Windows Companion comes after, from the web app, and the person does it.

## What VideoCAT is

A private catalog of videos that live on external drives that are not always connected. The stack has three containers:

| Service | Image | Role |
| --- | --- | --- |
| `postgres` | `postgres:16-alpine` | Database: metadata, relative paths, audit log. |
| `server` | `reiterstahl/videocat-server` | API (Fastify). Runs database migrations on start. Not published to the network. |
| `web` | `reiterstahl/videocat-web` | Nginx with the web app. Proxies `/api/*` and `/thumbnails/*` to the server. **The only service anyone should reach.** |

A one-shot `thumbnails-init` service fixes volume permissions and exits with code 0; that is expected. An optional `scanner` service, under the `s3` profile, reads S3 buckets; leave it off unless the person asks for it.

The videos never reach the server. The **Windows Companion**, a tray app on the PC where the drives get plugged in, reads them and sends only metadata and thumbnails. The server needs no access to any drive and no USB or folder mounts.

Images are published for amd64 and arm64.

## Ground rules

1. **Never print secrets.** Generate passwords and tokens inside the command that writes them to `.env`. Do not show them in your replies, logs or summaries. Tell the person where to read them: `grep ADMIN_PASSWORD .env`, run in their own terminal.
2. **Do not publish anything to the internet that the person did not ask for.** Do not open firewall ports, change router settings or create DNS records without a clear yes. Never publish the `server` port (4000/4001) beyond `127.0.0.1`.
3. **Do not delete Docker volumes, containers or folders you did not create.** If a `videocat` folder, stack or volume already exists, stop and ask: it may hold someone's catalog.
4. **Do not touch other services on the host.** If port 8081 is taken, pick another port for VideoCAT. Do not stop whatever is using it.
5. **Do not pipe remote scripts into a shell** (`curl … | sh`). Download the compose file, read it, then run it.
6. **Do not invent settings.** Every variable in `.env` comes from this guide or from `.env.example` in the repository.

## Step 1: Inspect the host

Run these and keep the results. Do not install anything yet.

```bash
uname -m                                  # x86_64/amd64 or aarch64/arm64; anything else is not supported
docker version --format '{{.Server.Version}}'
docker compose version                    # Compose v2 is required ("docker-compose" v1 is not)
df -h .                                   # a few GB free is enough to start; thumbnails grow with the catalog
ss -ltn 2>/dev/null | grep -E ':(8081|4001)\b' || echo "8081 and 4001 are free"
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}'
```

The last command also tells you whether a reverse proxy is already running: look for Nginx Proxy Manager, Caddy, Traefik, cloudflared or tailscale among the images.

If Docker or Compose v2 is missing, tell the person, point them to Docker's official install instructions for their system, and stop until they confirm it is installed.

If the person manages Docker through a web interface (Portainer, Unraid, TrueNAS, Synology Container Manager), see [Platforms with a web interface](#platforms-with-a-web-interface) before step 4.

## Step 2: Ask the person

Ask these together, in one message, with the default in brackets.

1. **How will you open VideoCAT?** Offer the options in step 3, in plain words. Recommend one based on what step 1 found. For example, if Nginx Proxy Manager is running, option B.
2. **Address.** For options B, C and E: the full domain, for example `videocat.example.com`. For option F: confirm the machine is already on their tailnet.
3. **Folder.** [`./videocat` in the current directory]
4. **Admin user name.** [`admin`] The password is generated; they read it from `.env`.
5. **Protected folders.** Folders whose name contains these words need a 4-digit PIN. [`Private,Protected`] The PIN is generated: 4 random digits, not `0000`, `1234`, `2468` or `9284`.
6. **S3 buckets** (MinIO, Garage, RustFS, AWS)? [no] If yes, the `s3` profile is enabled in step 5.

## Step 3: Pick how VideoCAT is reached

The server checks every write against `WEB_ORIGIN`. It also **refuses to start** if `COOKIE_SECURE` is not `true` while `WEB_ORIGIN` is anything other than `localhost` or `127.0.0.1`. So plain `http://192.168.x.x:8081` across the LAN is not a supported setup. Even if it started, browsers withhold secure features from `http://` addresses that are not localhost. For LAN-only use without a domain, option F (Tailscale) gives HTTPS without opening anything.

| Option | When | `WEB_ORIGIN` | `COOKIE_SECURE` | `WEB_BIND_ADDR` | `TRUST_PROXY_CIDRS` |
| --- | --- | --- | --- | --- | --- |
| **A. This machine only** | Trying it out on a desktop or laptop. | `http://localhost:8081` | `false` | `127.0.0.1` | *(empty)* |
| **B. Existing reverse proxy** | Nginx Proxy Manager, Caddy, Traefik or nginx already running. | `https://<domain>` | `true` | `127.0.0.1` if the proxy is on this host and not in Docker, otherwise `0.0.0.0` | *(empty)* when the proxy has a private address |
| **C. New Caddy in front** | A domain pointing at this host, ports 80 and 443 reachable, no proxy yet. | `https://<domain>` | `true` | `127.0.0.1` | *(empty)* |
| **D. Cloudflare Tunnel** | Cloudflare manages the domain; no ports should be opened. | `https://<domain>` | `true` | `127.0.0.1` | *(empty)* |
| **E. Cloudflare proxy (orange cloud) to the public IP** | DNS through Cloudflare's proxy, straight to this host's address. | `https://<domain>` | `true` | as in B or C | `cloudflare` |
| **F. Tailscale** | Only the person's own devices, over their tailnet. | `https://<machine>.<tailnet>.ts.net` | `true` | `127.0.0.1` | *(empty)* |

`WEB_ORIGIN` takes several origins separated by commas. To keep local access too, use for example `https://videocat.example.com,http://localhost:8081`. Leave out any path or trailing slash.

Proxies on private networks are always trusted for the visitor's address: the web container, a proxy on the LAN, a Cloudflare tunnel, Tailscale. `TRUST_PROXY_CIDRS` is only for proxies with a public address. The server prints at start which proxies it trusts.

**Every proxy in front of `web` must pass WebSocket upgrades on `/api/agent/tunnel`.** The Companion uses that path for remote playback. In Nginx Proxy Manager, turn on *Websockets Support* on the proxy host. Caddy, Traefik and Cloudflare Tunnel pass upgrades by default. For nginx, use the example in the README, [Production deployment › Reverse proxy](README.md#reverse-proxy). Set the upload limit to at least 25 MB (`client_max_body_size 25m`): thumbnails are uploaded in batches.

### Option C: Caddy

Add this service to a `compose.override.yml` next to the compose file, then put the domain in a `Caddyfile` in the same folder:

```yaml
services:
  caddy:
    image: caddy:2-alpine
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
    depends_on:
      - web
volumes:
  caddy_data:
```

```caddyfile
videocat.example.com {
  request_body {
    max_size 25MB
  }
  reverse_proxy web:8080
}
```

With this override, also set `COMPOSE_FILE=docker-compose.hub.yml:compose.override.yml` in `.env`. Ask before opening ports 80 and 443 on the firewall (ground rule 2).

### Option D: Cloudflare Tunnel

The person creates the tunnel in the Cloudflare dashboard (*Zero Trust › Networks › Tunnels*) and gives you its token. Store the token in `.env` as `CLOUDFLARE_TUNNEL_TOKEN`; it is a secret, so ground rule 1 applies. Then add to `compose.override.yml`:

```yaml
services:
  cloudflared:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      TUNNEL_TOKEN: ${CLOUDFLARE_TUNNEL_TOKEN:?Set CLOUDFLARE_TUNNEL_TOKEN in .env}
    depends_on:
      - web
```

In the tunnel's *Public hostname*, the service is `http://web:8080`. Set `COMPOSE_FILE` as in option C.

### Option F: Tailscale

Once the stack is running, run `sudo tailscale serve --bg 8081` on the host. Use the `https://…ts.net` address it prints as `WEB_ORIGIN`. If HTTPS certificates are not enabled on the tailnet, Tailscale says so: the person enables them in its admin console under *DNS › HTTPS Certificates*.

## Step 4: Create the folder, compose file and `.env`

```bash
mkdir -p videocat && cd videocat
curl -fsSLO https://raw.githubusercontent.com/reiterstahl/videocat/main/docker-compose.hub.yml
mkdir -p scripts
for f in backup.sh verify-backup.sh restore.sh; do
  curl -fsSL "https://raw.githubusercontent.com/reiterstahl/videocat/main/scripts/$f" -o "scripts/$f"
done
chmod +x scripts/*.sh
```

Read `docker-compose.hub.yml` before going on, and confirm it matches the table in [What VideoCAT is](#what-videocat-is). The compose file pins the current stable version. Write it to `.env` so the install does not change by itself:

```bash
version="$(grep -oE 'videocat-server:\$\{VIDEOCAT_VERSION:-[0-9]+\.[0-9]+\.[0-9]+' docker-compose.hub.yml | head -n1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+$')"
test -n "$version" && echo "VideoCAT $version"
```

Now write `.env`. Replace the four values marked `<…>` with what step 3 decided. Leave the `$(…)` parts as they are: they generate the secrets inside this command, so they are never displayed.

```bash
test ! -e .env || { echo ".env already exists: stop and ask"; exit 1; }
while :; do
  pin="$(printf '%04d' "$(( $(od -An -N2 -tu2 /dev/urandom | tr -d ' ') % 10000 ))")"
  case "$pin" in 0000|1234|2468|9284) ;; *) break ;; esac
done
umask 077
cat > .env <<EOF
COMPOSE_FILE=docker-compose.hub.yml
VIDEOCAT_VERSION=$version
POSTGRES_DB=videocat
POSTGRES_USER=videocat
POSTGRES_PASSWORD=$(openssl rand -hex 32)
WEB_ORIGIN=<origin from step 3>
COOKIE_SECURE=<true or false from step 3>
TRUST_PROXY=true
TRUST_PROXY_CIDRS=<empty or cloudflare>
WEB_BIND_ADDR=<127.0.0.1 or 0.0.0.0>
WEB_PUBLISHED_PORT=8081
SERVER_BIND_ADDR=127.0.0.1
SERVER_PUBLISHED_PORT=4001
JWT_SECRET=$(openssl rand -hex 32)
AGENT_TOKEN=$(openssl rand -hex 32)
STORAGE_SECRET_KEY=$(openssl rand -hex 32)
ADMIN_USER=admin
ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=')
PROTECTED_FOLDER_PIN=$pin
PROTECTED_FOLDER_PATTERNS=Private,Protected
EOF
chmod 600 .env
unset pin
```

Adjust `ADMIN_USER`, `PROTECTED_FOLDER_PATTERNS` and `WEB_PUBLISHED_PORT` if the person chose something else. If you change `WEB_PUBLISHED_PORT`, use the same port in `WEB_ORIGIN` for option A and in `tailscale serve` for option F.

`COMPOSE_FILE` lets plain `docker compose …` and the backup scripts find the stack without `-f`.

Check the file without printing it. This lists only the variable names that are still empty or contain `<`:

```bash
grep -nE '=$|<' .env | cut -d= -f1
```

Only `TRUST_PROXY_CIDRS` may appear, and only when it is meant to be empty.

**`STORAGE_SECRET_KEY` and `.env` as a whole must be kept.** They are in every backup. If `STORAGE_SECRET_KEY` is lost, the secret key of each S3 bucket has to be entered again.

## Step 5: Start

```bash
docker compose pull
docker compose up -d                      # with S3 buckets: docker compose --profile s3 up -d
```

Wait up to two minutes, then:

```bash
docker compose ps -a
```

Expected:
- `postgres`, `server` and `web` are `Up` and `(healthy)`;
- `thumbnails-init` shows `Exited (0)`;
- with the `s3` profile, `scanner` is `Up`.

If `server` keeps restarting, read `docker compose logs server --tail 50`. The usual causes are in [Troubleshooting](#troubleshooting).

For option F, run `tailscale serve` now, as described in step 3.

## Step 6: Verify

Run every check and report each result to the person. Do not report success on the strength of one check.

```bash
# 1. The API answers through the web container (use WEB_PUBLISHED_PORT if it is not 8081 here and below)
curl -fsS http://127.0.0.1:8081/api/health          # → {"ok":true}

# 2. The server trusts the proxies you expect (one line, near the start of the log)
docker compose logs server | grep -m1 'X-Forwarded-For'

# 3. Sign-in works with the configured user. The password goes from .env straight into the request;
#    the response holds only the user name.
origin="$(grep '^WEB_ORIGIN=' .env | cut -d= -f2 | cut -d, -f1)"
jq -n --arg u "$(grep '^ADMIN_USER=' .env | cut -d= -f2-)" --arg p "$(grep '^ADMIN_PASSWORD=' .env | cut -d= -f2-)" '{username:$u,password:$p}' \
  | curl -fsS -H "Origin: $origin" -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:8081/api/auth/login
# → {"user":{"username":"admin"}}
```

If `jq` is missing, skip check 3 and ask the person to sign in from the browser.

For options B to F, also check the public address from this host:

```bash
curl -fsS https://<domain>/api/health                  # → {"ok":true}, with a valid certificate
curl -s --http1.1 --max-time 5 -o /dev/null -w '%{http_code}\n' -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' https://<domain>/api/agent/tunnel
```

The second check must print `101`: the upgrade reached the server. The connection then stays open until `--max-time` cuts it, and the server closes it on its own if no credential arrives. Curl's exit code 28 is expected here. `--http1.1` is required: without it, curl negotiates HTTP/2 and gets `404` even through a correct proxy. Through a proxy, `400`, `404`, `426` or `502` mean it is not passing WebSocket upgrades on that path. Fix that before going on, or remote playback will fail later because the Companion has no remote channel.

Then make a first backup and verify it:

```bash
./scripts/backup.sh ./backups
./scripts/verify-backup.sh "$(ls -d ./backups/videocat-* | tail -n1)"
```

## Step 7: Hand over to the person

Tell the person:

1. **The address** to open.
2. **How to read the password and PIN** in their own terminal: `grep -E '^(ADMIN_PASSWORD|PROTECTED_FOLDER_PIN)=' <folder>/.env`. Suggest they store both in their password manager.
3. **The Companion**, on the Windows PC where they plug in the drives:
   1. Download and install [VideoCAT-Companion-win-Setup.exe](https://github.com/reiterstahl/videocat/releases/latest/download/VideoCAT-Companion-win-Setup.exe). It brings its own FFmpeg.
   2. In the web app, open **Administración › Companions** and generate a pairing code.
   3. In the Companion, open **Settings… › Connection**, enter the server address and the code, and select **Pair**. A LAN address such as `http://192.168.1.30:8081` works there too: the Companion does not use cookies.
   4. Add drives in **Settings… › Paths**. The first scan uploads metadata and thumbnails.
4. **The Android app** (optional): [README › Android app](README.md#android-app). It needs the HTTPS address.
5. **Backups:** `./scripts/backup.sh` from the folder. Copy the result somewhere encrypted and off this machine: it holds private paths and `.env`.
6. **Updates:** download the compose file again (step 4), change `VIDEOCAT_VERSION` in `.env` to the new version, back up, then `docker compose pull && docker compose up -d`. Migrations run on their own. The web app shows a notice when a new version is out. Release notes: [OPERATIONS.md](OPERATIONS.md).

## Platforms with a web interface

The same compose file and the same variables work everywhere. What changes is where they go.

- **Portainer:** *Stacks › Add stack › Web editor*. Paste `docker-compose.hub.yml` and add the variables from step 4 under *Environment variables*, or use *Load variables from .env file*. Generate the secret values in a terminal with `openssl rand -hex 32`. For S3, add `COMPOSE_PROFILES=s3`. To update: change `VIDEOCAT_VERSION` and use *Pull and redeploy*.
- **Other web interfaces** (Unraid with the Compose Manager plugin, TrueNAS, Synology Container Manager, CasaOS and similar): use their "compose" or "project" feature with the same file. If the interface reads a `.env` file next to the compose file, write it as in step 4. If it does not, enter the variables in its environment field. Never put secrets into a compose file that gets committed or shared.
- If the platform has no Compose support, tell the person and stop. Do not convert the stack into separate containers by hand: the health checks and start order matter.

In these interfaces you may not be able to run the step 6 commands. Ask the person to open `http://<host>:8081/api/health` and to sign in, and treat their confirmation as the check.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `server` restarts; log says `COOKIE_SECURE must be true…` | `WEB_ORIGIN` is not localhost while `COOKIE_SECURE=false`. Use HTTPS (step 3, options B to F), or option A for local only. |
| Log says `… must be changed to a strong value…` | A secret is too short or a placeholder. `JWT_SECRET` and `AGENT_TOKEN` need at least 32 characters, `ADMIN_PASSWORD` at least 12. The PIN must be 4 digits and not `0000`, `1234`, `2468` or `9284`. |
| Log says `WEB_ORIGIN contains an invalid origin` | `WEB_ORIGIN` has a path, a trailing slash or no `http(s)://`. |
| `Set … in .env` when starting | The variable is missing from `.env`, or Compose is not reading it. Run the commands from the folder that holds `.env`. |
| Sign-in or saving fails with `Untrusted request origin` | The browser's address is not exactly in `WEB_ORIGIN`: scheme, host and port must all match. |
| Signed in, but the session is lost at once | `COOKIE_SECURE=true` while opening over `http://`. Open the HTTPS address. |
| Too many sign-in attempts from everyone at once | The proxy's address is public and not trusted, so all visitors look like one. Set `TRUST_PROXY_CIDRS` (`cloudflare` or the proxy's address). |
| Playback says the Companion "has no remote channel open", or **Administración › Companions** shows "Sin túnel" while the Companion is online | The proxy is not passing WebSocket upgrades on `/api/agent/tunnel`. See the WebSocket check in step 6. |
| Thumbnail uploads fail with `413` | The proxy's body limit is below 25 MB. |
| Thumbnail uploads fail with `507 Thumbnail storage is not writable` | The thumbnail volume has the wrong owner. `thumbnails-init` normally fixes it: check that it exited with 0. |
| Port 8081 is taken | Set another `WEB_PUBLISHED_PORT` and use the same port in `WEB_ORIGIN` (option A) and in the proxy. |

## Reference

- Every variable, with comments: [`.env.example`](.env.example)
- Production settings and the nginx example: [README › Production deployment](README.md#production-deployment)
- Upgrades, backups and restore: [OPERATIONS.md](OPERATIONS.md)
- Security model: [README › Security and privacy](README.md#security-and-privacy)
