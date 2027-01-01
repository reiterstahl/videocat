# Deploying VideoCAT with an AI agent

This file is written for an AI agent (Claude, ChatGPT, Gemini, Copilot or any other) that a person asked to install VideoCAT on their server. A person can read it too, but the steps assume someone who runs the commands and checks each result.

**If you are the agent:**

- Talk to the person in the language they wrote to you in. Commands and file contents stay as written here.
- Follow the steps in order.
- Step 1 is read-only. Change nothing on the host until the person has approved the plan in step 2.
- Ask before every decision listed in step 2, and do not guess the answers.
- Stop and explain when something does not match what this guide expects.

**What a good result looks like:**
- PostgreSQL, the API and the web app running and healthy.
- Nothing published on the host beyond what the chosen access method needs.
- The person signed in at the address they chose.
- A first backup created, with its integrity verified.

Pairing the Windows Companion comes after, from the web app, and the person does it.

## What VideoCAT is

A private catalog of videos that live on external drives that are not always connected. The stack has three containers:

| Service | Image | Role |
| --- | --- | --- |
| `postgres` | `postgres:16-alpine` | Database: metadata, relative paths, audit log. Never published to the host. |
| `server` | `reiterstahl/videocat-server` | API (Fastify). Runs database migrations on start. Only `web` needs to reach it. |
| `web` | `reiterstahl/videocat-web` | Nginx with the web app, listening on port 8080 inside its container. Proxies `/api/*` and `/thumbnails/*` to the server. **The only service anyone should reach.** |

A one-shot `thumbnails-init` service fixes volume permissions and exits with code 0; that is expected. An optional `scanner` service, under the `s3` profile, reads S3 buckets; leave it off unless the person asks for it.

The videos never reach the server. The **Windows Companion**, a tray app on the PC where the drives get plugged in, reads them and sends only metadata and thumbnails. The server needs no access to any drive and no USB or folder mounts.

Images are published for amd64 and arm64.

## Ground rules

1. **Keep secrets out of the chat, logs and command arguments.**
   - Generate passwords and tokens inside the command that writes them to `.env`, so they are never displayed and never appear as a process argument.
   - Never read a secret back, never print it, and never pass one as a parameter to another command.
   - When the person has to enter a secret (a tunnel token, for example), tell them where and how to enter it themselves.
   - When they need to read one (the admin password), tell them the command to run in their own terminal.
2. **Do not publish anything the person did not ask for.**
   - Do not open firewall ports, change router settings or create DNS records without a clear, separate yes.
   - Behind a proxy, publish nothing on the host at all (step 3).
3. **Do not change an existing installation.** If a VideoCAT folder, stack, container or volume already exists, stop the new installation and ask. It may hold someone's catalog. Never run `scripts/restore.sh` against it.
4. **Do not touch other services on the host.** If the port you planned is taken, pick another for VideoCAT. Do not stop whatever is using it.
5. **Do not pipe remote scripts into a shell** (`curl … | sh`). Download files, read them, then run them.
6. **Do not invent settings.** Every variable in `.env` comes from this guide or from `.env.example` at the same revision.

## Step 0: Pin the revision you are following

Every file this guide downloads must come from the same commit as the guide itself. Otherwise `main` could change between your inspection and the deployment.

Look at the URL you read this guide from:
- `https://raw.githubusercontent.com/reiterstahl/videocat/<ref>/DEPLOY_WITH_AI.md`, or
- `https://github.com/reiterstahl/videocat/blob/<ref>/DEPLOY_WITH_AI.md`.

If `<ref>` is a 40-character commit hash, that hash is your revision. If it is a branch such as `main`, resolve it to a commit and read the guide again from that commit, because it may have changed since:

```bash
git ls-remote https://github.com/reiterstahl/videocat refs/heads/main | cut -f1
# or, without git:
curl -fsS -H 'Accept: application/vnd.github.sha' https://api.github.com/repos/reiterstahl/videocat/commits/main
```

From here on, `VC_REF` means that 40-character hash. Every download below uses `https://raw.githubusercontent.com/reiterstahl/videocat/$VC_REF/…`.

## Step 1: Inspect the host (read-only)

Run these and keep the results. Do not install, create or change anything yet.

```bash
uname -m                                  # x86_64/amd64 or aarch64/arm64; anything else is not supported
docker version --format '{{.Server.Version}}'
docker compose version --short            # Compose v2.24.4 or later is required (it reads "!reset" in overrides)
df -h .                                   # a few GB free is enough to start; thumbnails grow with the catalog
ss -ltn 2>/dev/null | awk 'NR > 1 {print $4}' | grep -oE '[0-9]+$' | sort -un | tr '\n' ' '; echo   # ports in use
docker ps --format '{{.Names}}\t{{.Image}}\t{{.Ports}}\t{{.Networks}}'

# Existing VideoCAT installation? Any output here means: stop and ask (ground rule 3).
docker compose ls -a 2>/dev/null | grep -i videocat
docker ps -a --format '{{.Names}} {{.Image}}' | grep -i videocat
docker volume ls --format '{{.Name}}' | grep -iE 'videocat|thumbnails_data' | grep -v '^buildx_buildkit_'   # buildx caches are not installs

# Tailscale, if present: its HTTPS name for this machine (needed before starting, for option F)
command -v tailscale >/dev/null && tailscale status --json | jq -r '.Self.DNSName' | sed 's/\.$//'
```

The `docker ps` line also tells you whether a reverse proxy is already running, and on which Docker network: look for Nginx Proxy Manager, Caddy, Traefik, cloudflared or Coolify among the images.

If Docker or Compose v2.24.4+ is missing, tell the person, point them to Docker's official install instructions for their system, and stop until they confirm it is installed.

If the person manages Docker through Coolify, Portainer or another web interface, read [Coolify](#coolify) or [Other web interfaces](#other-web-interfaces) before step 4.

## Step 2: Ask the person, then wait for approval

Ask these together, in one message, with the default in brackets:

1. **Target host.** Confirm that this machine is the one to install on.
2. **Access method.** Offer the options in step 3, in plain words. Recommend one based on what step 1 found: for example, option B2 if Nginx Proxy Manager runs in Docker, or option F if Tailscale is present.
3. **Address.**
   - Options B, C, D and E: the full domain, for example `videocat.example.com`.
   - Option F: show the Tailscale name step 1 found and ask them to confirm it.
4. **Folder.** [`videocat`, in the current directory] It must not exist yet, or be empty.
5. **Port.** Options A, B1 and F only: the host port for the web app, on `127.0.0.1` [`8081`, or the first free one above it]. The other options publish no port.
6. **Admin user name.** [`admin`] The password is generated; they read it from `.env` themselves.
7. **Protected folders.** Folders whose name contains these words need a 4-digit PIN. [`Private,Protected`] The PIN is generated.
8. **S3 buckets** (MinIO, Garage, RustFS, AWS)? [no] If yes, the `s3` profile is enabled in step 5.

Then **summarize the plan** and **wait for an explicit yes** before step 4:
- the folder;
- the files you will create;
- the variables, without secret values;
- what will listen on the host, and where;
- anything that needs a separate yes: firewall, DNS, Tailscale Serve.

From here on, `VC_DIR` is the approved folder and `VC_PORT` the approved port. Use them everywhere: commands, `.env`, proxy and checks.

## Step 3: Pick how VideoCAT is reached

The server checks every write against `WEB_ORIGIN`. It also **refuses to start** if `COOKIE_SECURE` is not `true` while `WEB_ORIGIN` is anything other than `localhost` or `127.0.0.1`. So plain `http://192.168.x.x:8081` across the LAN is not a supported setup. For LAN-only use without a domain, option F (Tailscale) gives HTTPS without opening anything.

**Where the web app listens:**
- **Option A** (this machine only), plus options **B1** and **F**, where something on the host itself forwards to VideoCAT: the web app listens on `127.0.0.1:$VC_PORT`. That address only works from inside this host.
- **Every other option**: the proxy reaches the `web` container over a Docker network, and **nothing is published on the host**.

In every option the API (`server`) is not published either. Both go in a `compose.override.yml` next to the compose file (step 4).

| Option | When | `WEB_ORIGIN` | `COOKIE_SECURE` | `web` on the host | Proxy points at |
| --- | --- | --- | --- | --- | --- |
| **A. This machine only** | Trying it out on a desktop or laptop. | `http://localhost:$VC_PORT` | `false` | `127.0.0.1:$VC_PORT` | — |
| **B1. Proxy installed on the host** | nginx or Caddy installed as a system package, not in Docker. | `https://<domain>` | `true` | `127.0.0.1:$VC_PORT` | `http://127.0.0.1:$VC_PORT` |
| **B2. Proxy in Docker** | Nginx Proxy Manager, Traefik or Caddy running as a container. | `https://<domain>` | `true` | not published | `http://videocat-web:8080` on the proxy's network |
| **C. New Caddy in this stack** | A domain pointing at this host, ports 80 and 443 reachable, no proxy yet. | `https://<domain>` | `true` | not published | `web:8080` |
| **D. Cloudflare Tunnel** | Cloudflare manages the domain; no ports should be opened. | `https://<domain>` | `true` | not published | `http://web:8080` |
| **E. Cloudflare proxy (orange cloud) to the public IP** | DNS through Cloudflare's proxy, straight to this host. | `https://<domain>` | `true` | as in B1, B2 or C | as in B1, B2 or C |
| **F. Tailscale Serve** | Only the person's own devices, over their tailnet. | `https://<machine>.<tailnet>.ts.net` | `true` | `127.0.0.1:$VC_PORT` | `tailscale serve` to `$VC_PORT` |
| **Coolify** | The person deploys with Coolify. | `https://<domain>` | `true` | not published | see [Coolify](#coolify) |

`WEB_ORIGIN` takes several origins separated by commas, for example `https://videocat.example.com,http://localhost:8081`. Leave out any path or trailing slash. Add a `localhost` origin only in options A, B1 and F, where a host port exists.

`TRUST_PROXY_CIDRS` stays empty in every option except **E**, which needs `cloudflare`. Proxies on private networks are always trusted for the visitor's address: Docker networks, a proxy on the LAN, a Cloudflare tunnel, Tailscale. The server prints at start which proxies it trusts.

**Every proxy in front of `web` must:**
- **Pass WebSocket upgrades on `/api/agent/tunnel`.** The Companion uses that path for remote playback.
  - Nginx Proxy Manager: turn on *Websockets Support* on the proxy host.
  - Caddy, Traefik, Coolify and Cloudflare Tunnel pass upgrades by default.
  - nginx: use the example in the README, [Production deployment › Reverse proxy](README.md#reverse-proxy).
- **Accept uploads of at least 25 MB** (`client_max_body_size 25m` in nginx). Thumbnails are uploaded in batches.

### The override file

Write `compose.override.yml` in `$VC_DIR` with the block for the chosen option. `!reset []` removes the `ports:` that `docker-compose.hub.yml` declares.

**A, B1, F** (web on `127.0.0.1:$VC_PORT`, API internal):

```yaml
services:
  server:
    ports: !reset []
```

**B2** (no host ports; `web` joins the proxy's network as `videocat-web`). Find the proxy's network in the `docker ps` output of step 1, or with `docker inspect <proxy container> --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}'`:

```yaml
services:
  server:
    ports: !reset []
  web:
    ports: !reset []
    networks:
      default:
      proxy:
        aliases: [videocat-web]
networks:
  proxy:
    external: true
    name: <proxy network name>
```

In the proxy, the target is `http://videocat-web:8080`. Behind the orange cloud (E), keep this block and set `TRUST_PROXY_CIDRS=cloudflare`.

**C** (Caddy in this stack, publishing only 80 and 443):

```yaml
services:
  server:
    ports: !reset []
  web:
    ports: !reset []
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

And a `Caddyfile` next to it:

```caddyfile
videocat.example.com {
  request_body {
    max_size 25MB
  }
  reverse_proxy web:8080
}
```

Ports 80 and 443 also have to be reachable from the internet, so Caddy can get its certificate. Ask before opening them on the firewall (ground rule 2).

**D** (Cloudflare Tunnel in this stack, no host ports):

```yaml
services:
  server:
    ports: !reset []
  web:
    ports: !reset []
  cloudflared:
    image: cloudflare/cloudflared:latest
    restart: unless-stopped
    command: tunnel --no-autoupdate run
    environment:
      TUNNEL_TOKEN: ${CLOUDFLARE_TUNNEL_TOKEN:?Set CLOUDFLARE_TUNNEL_TOKEN in .env}
    depends_on:
      - web
```

The person creates the tunnel in the Cloudflare dashboard (*Zero Trust › Networks › Tunnels*). Its *Public hostname* is the approved domain, and its service is `http://web:8080`.

The tunnel token is a secret: **do not ask the person to paste it into the chat.** After step 4 has created `.env`, ask them to run this in their own terminal, in `$VC_DIR`. It reads the token without showing it and appends it to `.env`; `printf` is a shell builtin, so the token never becomes a process argument:

```bash
read -rsp 'Cloudflare tunnel token: ' t && printf 'CLOUDFLARE_TUNNEL_TOKEN=%s\n' "$t" >> .env && unset t; echo
```

Then confirm it is there without reading it: `grep -c '^CLOUDFLARE_TUNNEL_TOKEN=.' .env` must print `1`.

**F** (Tailscale Serve): write the HTTPS name confirmed in step 2 into `WEB_ORIGIN` before starting. After step 5, and after a separate yes, run `sudo tailscale serve --bg $VC_PORT`. If HTTPS certificates are not enabled on the tailnet, Tailscale says so; the person enables them in its admin console under *DNS › HTTPS Certificates*.

## Step 4: Create the folder, files and `.env`

Only after the explicit yes from step 2.

```bash
VC_REF=<the 40-character commit from step 0>
VC_DIR=<approved folder>
base="https://raw.githubusercontent.com/reiterstahl/videocat/$VC_REF"

test ! -e "$VC_DIR" || [ -z "$(ls -A "$VC_DIR")" ] || { echo "$VC_DIR is not empty: stop and ask"; exit 1; }
mkdir -p "$VC_DIR/scripts" && cd "$VC_DIR"
curl -fsSLO "$base/docker-compose.hub.yml"
for f in backup.sh verify-backup.sh restore.sh; do curl -fsSL "$base/scripts/$f" -o "scripts/$f"; done
chmod +x scripts/*.sh
```

Read `docker-compose.hub.yml` and confirm it matches the table in [What VideoCAT is](#what-videocat-is). The compose file at this revision pins a stable version. Write it to `.env` so the install does not change by itself:

```bash
version="$(grep -oE 'videocat-server:\$\{VIDEOCAT_VERSION:-[0-9]+\.[0-9]+\.[0-9]+' docker-compose.hub.yml | head -n1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+$')"
test -n "$version" && echo "VideoCAT $version"
```

Write `compose.override.yml` (and the `Caddyfile` for C) from step 3.

Now write `.env`. Replace the values marked `<…>` with what step 2 and step 3 decided:
- For options **B2, C, D and Coolify**, which publish no web port, delete the `WEB_BIND_ADDR` and `WEB_PUBLISHED_PORT` lines.
- Leave the `$(…)` parts as they are. They generate the secrets inside this command, so the secrets are never displayed and never passed as an argument.

```bash
test ! -e .env || { echo ".env already exists: stop and ask"; exit 1; }
while :; do
  pin="$(printf '%04d' "$(( $(od -An -N2 -tu2 /dev/urandom | tr -d ' ') % 10000 ))")"
  case "$pin" in 0000|1234|2468|9284) ;; *) break ;; esac
done
umask 077
cat > .env <<EOF
COMPOSE_FILE=docker-compose.hub.yml:compose.override.yml
VIDEOCAT_VERSION=$version
POSTGRES_DB=videocat
POSTGRES_USER=videocat
POSTGRES_PASSWORD=$(openssl rand -hex 32)
WEB_ORIGIN=<origin from step 3>
COOKIE_SECURE=<true or false from step 3>
TRUST_PROXY=true
TRUST_PROXY_CIDRS=<empty, or cloudflare for option E>
WEB_BIND_ADDR=127.0.0.1
WEB_PUBLISHED_PORT=<VC_PORT>
JWT_SECRET=$(openssl rand -hex 32)
AGENT_TOKEN=$(openssl rand -hex 32)
STORAGE_SECRET_KEY=$(openssl rand -hex 32)
ADMIN_USER=<approved user name>
ADMIN_PASSWORD=$(openssl rand -base64 18 | tr -d '/+=')
PROTECTED_FOLDER_PIN=$pin
PROTECTED_FOLDER_PATTERNS=<approved patterns>
EOF
chmod 600 .env
unset pin
```

`COMPOSE_FILE` lets plain `docker compose …` and the backup scripts use both files without `-f`.

Check the file without printing it. This lists only the names of variables that are still empty or contain `<`:

```bash
grep -nE '=$|<' .env | cut -d= -f1
```

Only `TRUST_PROXY_CIDRS` may appear, and only when it is meant to be empty. For option D, ask the person to add the tunnel token now (step 3).

Check what will be published **before** starting:

```bash
docker compose config --format json | jq -r '.services | to_entries[] | select(.value.ports) | "\(.key): \([.value.ports[] | "\(.host_ip // "0.0.0.0"):\(.published)"] | join(", "))"'
```

Expected:

| Option | What may be published |
| --- | --- |
| A, B1, F | Only `web: 127.0.0.1:<VC_PORT>` |
| B2, D | Nothing at all |
| C | Only `caddy: 0.0.0.0:80, 0.0.0.0:443` |

If `server` or `postgres` appear, or `web` appears with `0.0.0.0` or in B2/C/D, fix the override before going on. Without `jq`, read the `ports:` sections of `docker compose config` instead.

**Keep `.env`.** It is in every backup. If `STORAGE_SECRET_KEY` is lost, the secret key of each S3 bucket has to be entered again.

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
- `caddy`, `cloudflared` or `scanner` are `Up` if the plan includes them.

If `server` keeps restarting, read `docker compose logs server --tail 50`. The usual causes are in [Troubleshooting](#troubleshooting).

For option F, run `tailscale serve` now (step 3), after its separate yes.

## Step 6: Verify

Run every check and report each result to the person. Do not report success on the strength of one check.

```bash
# 1. The API answers through the web container (works in every option: it runs inside the stack)
docker compose exec -T web wget -qO- http://127.0.0.1:8080/api/health    # → {"ok":true}

# 2. The server trusts the proxies you expect (one line, near the start of the log)
docker compose logs server | grep -m1 'X-Forwarded-For'

# 3. Nothing is listening on the host that the plan did not include
ss -ltn | grep -E ":(${VC_PORT:-8081}|4001)\b" || echo "neither the web port nor 4001 is open"
```

Check 3: in options A, B1 and F, only `127.0.0.1:$VC_PORT` may show. In B2, C, D and Coolify, neither port may show.

For option D, the tunnel log must show a registered connection, without the token being read:

```bash
docker compose logs cloudflared | grep -m1 -i 'registered tunnel connection'
```

For every option except A, also check the public address:

```bash
curl -fsS https://<domain>/api/health                  # → {"ok":true}, with a valid certificate
curl -s --http1.1 --max-time 5 -o /dev/null -w '%{http_code}\n' -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' https://<domain>/api/agent/tunnel
```

The second check must print `101`:
- The upgrade reached the server. The connection then stays open until `--max-time` cuts it, and the server closes it on its own if no credential arrives. Curl's exit code 28 is expected here.
- `--http1.1` is required: without it, curl negotiates HTTP/2 and gets `404` even through a correct proxy.
- Through a proxy, `400`, `404`, `426` or `502` mean it is not passing WebSocket upgrades on that path. Fix that before going on, or remote playback will fail later because the Companion has no remote channel.

**Sign-in.** Ask the person to open the address, sign in with the admin user and the password they read from `.env` (step 7, item 2), and tell you whether it worked. Their confirmation is the check: do not test the sign-in yourself, because that would put the password in a command.

**First backup.** Create it and verify its integrity:

```bash
./scripts/backup.sh ./backups
./scripts/verify-backup.sh "$(ls -d ./backups/videocat-* | tail -n1)"
```

`verify-backup.sh` checks the checksums and that both archives are readable. Report this as "backup created and integrity verified", not as "backup tested": it does not prove the backup restores.

A real restore replaces the catalog. Never run it against this installation as part of the setup. To prove the backup restores, the person can run the restore drill in [OPERATIONS.md › Restore drill](OPERATIONS.md#restore-drill) later. The drill restores into a separate stack with its own volumes.

## Step 7: Hand over to the person

Tell the person:

1. **The address** to open.
2. **How to read the password and PIN** in their own terminal: `grep -E '^(ADMIN_PASSWORD|PROTECTED_FOLDER_PIN)=' <VC_DIR>/.env`. Suggest they store both in their password manager.
3. **The Companion**, on the Windows PC where they plug in the drives:
   1. Download and install [VideoCAT-Companion-win-Setup.exe](https://github.com/reiterstahl/videocat/releases/latest/download/VideoCAT-Companion-win-Setup.exe). It brings its own FFmpeg.
   2. In the web app, open **Administración › Companions** and generate a pairing code.
   3. In the Companion, open **Settings… › Connection**, enter the server's HTTPS address and the code, and select **Pair**.
   4. Add drives in **Settings… › Drives**. The first scan uploads metadata and thumbnails.
4. **The Android app** (optional): [README › Android app](README.md#android-app). It needs the HTTPS address.
5. **Backups:** `./scripts/backup.sh` from the folder. Copy the result somewhere encrypted and off this machine: it holds private paths and `.env`. Run the restore drill now and then.
6. **Updates:**
   1. Make a backup.
   2. Download the compose file and scripts again from the new release's commit (step 4).
   3. Set the new version in `VIDEOCAT_VERSION` in `.env`.
   4. Run `docker compose pull && docker compose up -d`.

   Migrations run on their own. The web app shows a notice when a new version is out. Release notes: [OPERATIONS.md](OPERATIONS.md).

## Coolify

Coolify routes by domain through its own proxy, so nothing needs a host port.

1. Create a resource of type **Docker Compose** (empty compose) and paste `docker-compose.hub.yml` from `VC_REF`.
2. **Delete the two `ports:` blocks**, under `server` and under `web`. Coolify does not remove them, and a published port bypasses its proxy.
3. Fill the variables Coolify lists from the compose file. `${VAR:?}` entries are required.
   - Values: the table in step 3 (Coolify row), plus `ADMIN_USER` and `PROTECTED_FOLDER_PATTERNS`.
   - Secrets: `POSTGRES_PASSWORD`, `JWT_SECRET`, `AGENT_TOKEN` and `STORAGE_SECRET_KEY`. The person generates each one with `openssl rand -hex 32` on their own machine and pastes it straight into Coolify, never into the chat.
   - `ADMIN_PASSWORD` needs at least 12 characters. `PROTECTED_FOLDER_PIN` needs 4 digits, not `0000`, `1234`, `2468` or `9284`.
   - Suggest **Lock** on each secret. Locking is permanent, so they keep a copy in their password manager first.
4. Under **Domains**, choose the `web` service and enter `https://<domain>:8080`. The `:8080` tells Coolify's proxy which container port receives the requests. Leave `server` and `postgres` without a domain.
5. Deploy. `thumbnails-init` exits with code 0 by design. If Coolify reports it as failed or refuses its `network_mode: none`, tell the person; deleting that one line is safe, because the service only changes file owners.
6. Verify as in step 6: health and WebSocket checks against the domain, and sign-in confirmed by the person. Backups: the scripts need a shell on the Coolify server, in the folder Coolify uses for this resource. Otherwise, use Coolify's own backup of the PostgreSQL volume and the `thumbnails_data` volume.

## Other web interfaces

The same compose file and variables work in Portainer, Unraid with the Compose Manager plugin, TrueNAS, Synology Container Manager, CasaOS and similar. What changes is where they go.

- **Portainer:**
  - Go to *Stacks › Add stack › Web editor* and paste `docker-compose.hub.yml` from `VC_REF`.
  - Remove the `ports:` block under `server`. Remove the one under `web` too if the proxy reaches it over a Docker network: same rule as step 3.
  - Add the variables from step 4 under *Environment variables*, or use *Load variables from .env file*. The person generates the secret values with `openssl rand -hex 32` and enters them there.
  - For S3, add `COMPOSE_PROFILES=s3`.
  - To update: change `VIDEOCAT_VERSION` and use *Pull and redeploy*.
- **Interfaces that read a `.env` and an override file next to the compose file:** write them as in step 4. If an interface does not read them, apply the same changes in its editor: remove the `ports:` blocks the chosen option does not need, and enter the variables in its environment field. Never put secrets into a compose file that gets committed or shared.
- If the platform has no Compose support, tell the person and stop. Do not convert the stack into separate containers by hand: the health checks and start order matter.

When you cannot run commands on the host:
- Ask the person to open `https://<domain>/api/health` and to sign in. Their confirmation counts as the check.
- The WebSocket check still works from any machine with `curl`.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `server` restarts; log says `COOKIE_SECURE must be true…` | `WEB_ORIGIN` is not localhost while `COOKIE_SECURE=false`. Use HTTPS (step 3), or option A for local only. |
| Log says `… must be changed to a strong value…` | A secret is too short or a placeholder. `JWT_SECRET` and `AGENT_TOKEN` need at least 32 characters, `ADMIN_PASSWORD` at least 12. The PIN must be 4 digits and not `0000`, `1234`, `2468` or `9284`. |
| Log says `WEB_ORIGIN contains an invalid origin` | `WEB_ORIGIN` has a path, a trailing slash or no `http(s)://`. |
| `Set … in .env` when starting | The variable is missing from `.env`, or Compose is not reading it. Run the commands from `$VC_DIR`. |
| `!reset` is not understood | Compose is older than v2.24.4. Update it, or remove the `ports:` blocks from a copy of the compose file instead of using the override. |
| Sign-in or saving fails with `Untrusted request origin` | The browser's address is not exactly in `WEB_ORIGIN`: scheme, host and port must all match. |
| Signed in, but the session is lost at once | `COOKIE_SECURE=true` while opening over `http://`. Open the HTTPS address. |
| Too many sign-in attempts from everyone at once | The proxy's address is public and not trusted, so all visitors look like one. Set `TRUST_PROXY_CIDRS` (`cloudflare` or the proxy's address). |
| The proxy in Docker answers `502` | `web` is not on the proxy's network, or the target is not `http://videocat-web:8080`. Check the B2 override and `docker network inspect <proxy network>`. |
| Playback says the Companion "has no remote channel open", or **Administración › Companions** shows "Sin túnel" while the Companion is online | The proxy is not passing WebSocket upgrades on `/api/agent/tunnel`. See the WebSocket check in step 6. |
| Thumbnail uploads fail with `413` | The proxy's body limit is below 25 MB. |
| Thumbnail uploads fail with `507 Thumbnail storage is not writable` | The thumbnail volume has the wrong owner. `thumbnails-init` normally fixes it: check that it exited with 0. |

## Reference

All at the same revision as this guide:

- Every variable, with comments: [`.env.example`](.env.example)
- Production settings and the nginx example: [README › Production deployment](README.md#production-deployment)
- Upgrades, backups, the restore drill: [OPERATIONS.md](OPERATIONS.md)
- Security model: [README › Security and privacy](README.md#security-and-privacy)
