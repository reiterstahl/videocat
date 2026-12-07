#!/usr/bin/env bash
set -euo pipefail

# Restores a backup made by scripts/backup.sh into the running stack of the current folder.
# It replaces the database and the thumbnails, so it asks for an explicit --confirm.
#
# The server creates its schema when it starts, so the database is never empty: the dump is
# loaded into a freshly emptied schema, in one transaction. If anything in it fails, the
# database stays exactly as it was. The services that use the database are stopped meanwhile
# and started again at the end, whether the restore worked or not.
backup_dir="${1:?Usage: ./scripts/restore.sh <backup-directory> --confirm}"
test "${2:-}" = "--confirm" || { echo "Refusing to restore without --confirm." >&2; exit 2; }
"$(dirname "$0")/verify-backup.sh" "$backup_dir"
backup_dir="$(cd "$backup_dir" && pwd)"

project="${COMPOSE_PROJECT_NAME:-$(basename "$(pwd)")}"
# Installs made by install.sh before it wrote COMPOSE_FILE to .env only have docker-compose.hub.yml,
# which "docker compose" does not pick up by itself.
if [[ -z "${COMPOSE_FILE:-}" && -f docker-compose.hub.yml ]] && ! grep -qs '^COMPOSE_FILE=' .env; then
  default_compose_found=false
  for candidate in compose.yaml compose.yml docker-compose.yaml docker-compose.yml; do
    [[ -f "$candidate" ]] && default_compose_found=true
  done
  [[ "$default_compose_found" == true ]] || export COMPOSE_FILE=docker-compose.hub.yml
fi

# Read only the two names needed from .env (never source it: Compose accepts values bash would run).
env_value() {
  local value
  value="$(grep -E "^$1=" .env 2>/dev/null | tail -n 1 | cut -d= -f2- || true)"
  printf '%s' "${value:-$2}"
}
postgres_user="${POSTGRES_USER:-$(env_value POSTGRES_USER videocat)}"
postgres_db="${POSTGRES_DB:-$(env_value POSTGRES_DB videocat)}"

postgres_container="$(docker compose ps -q postgres)"
test -n "$postgres_container" || { echo "PostgreSQL is not running for this Compose project." >&2; exit 1; }
thumbnail_volume="$(docker volume ls -q --filter "label=com.docker.compose.project=${project}" --filter "label=com.docker.compose.volume=thumbnails_data" | head -n 1)"
test -n "$thumbnail_volume" || { echo "Could not locate thumbnails_data." >&2; exit 1; }

# Everything running except PostgreSQL (server, web, the S3 scanner, a proxy in an override…).
stopped_services=()
while IFS= read -r service; do
  [[ -n "$service" && "$service" != "postgres" ]] && stopped_services+=("$service")
done < <(docker compose ps --services --status running)

stage="checks"
finish() {
  local status=$?
  if ((status != 0)); then
    case "$stage" in
      database) echo "Restore failed while loading the database: it was left exactly as it was before." >&2 ;;
      thumbnails) echo "The database was restored, but restoring the thumbnails failed. Run the restore again once the cause is fixed." >&2 ;;
      *) echo "Restore stopped before changing anything." >&2 ;;
    esac
  fi
  if ((${#stopped_services[@]} > 0)); then
    echo "Starting ${stopped_services[*]} again"
    docker compose start "${stopped_services[@]}"
  fi
}
trap finish EXIT

if ((${#stopped_services[@]} > 0)); then
  echo "Stopping ${stopped_services[*]} while the database is replaced"
  docker compose stop "${stopped_services[@]}"
fi

stage="database"
echo "Restoring the database from $backup_dir"
{
  # pg_database_owner owns "public" by default from PostgreSQL 15; the dump only recreates what is inside it.
  printf 'SET client_min_messages = warning;\nDROP SCHEMA public CASCADE;\nCREATE SCHEMA public AUTHORIZATION pg_database_owner;\n'
  gzip -dc "$backup_dir/database.sql.gz"
} | docker compose exec -T postgres psql --quiet --single-transaction -v ON_ERROR_STOP=1 -U "$postgres_user" -d "$postgres_db" >/dev/null

stage="thumbnails"
echo "Restoring thumbnails"
# Unpacked into a staging folder first: if the archive cannot be read, the current thumbnails stay.
docker run --rm --network none -v "${thumbnail_volume}:/target" -v "${backup_dir}:/backup:ro" alpine:3.21 sh -euc '
  rm -rf /target/.restore-staging
  mkdir /target/.restore-staging
  tar -C /target/.restore-staging -xzf /backup/thumbnails.tar.gz
  find /target -mindepth 1 -maxdepth 1 ! -name .restore-staging -exec rm -rf {} +
  find /target/.restore-staging -mindepth 1 -maxdepth 1 -exec mv {} /target/ \;
  rmdir /target/.restore-staging
  chown -R 1000:1000 /target
'

stage="done"
echo "Restore completed from $backup_dir"
