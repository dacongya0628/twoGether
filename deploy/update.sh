#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

compose=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)
trap 'printf "Deployment failed. Check: docker compose -f docker-compose.yml -f docker-compose.prod.yml logs --tail=100 server\n" >&2' ERR

for command in docker openssl curl; do
  command -v "$command" >/dev/null || { printf 'Missing command: %s\n' "$command" >&2; exit 1; }
done
docker compose version
sh deploy/fix-web-permissions.sh

# Generate credentials only on first installation; upgrades retain the existing .env.
if [[ ! -f .env ]]; then
  printf '%s\n' \
    'NODE_ENV=production' \
    'PORT=9424' \
    "MYSQL_ROOT_PASSWORD=$(openssl rand -hex 24)" \
    "MYSQL_PASSWORD=$(openssl rand -hex 24)" \
    "JWT_ACCESS_SECRET=$(openssl rand -hex 32)" \
    "JWT_REFRESH_SECRET=$(openssl rand -hex 32)" \
    'SMTP_USER=605756936@qq.com' \
    'SMTP_AUTH_CODE=' > .env
  printf 'Created .env with new credentials. SMTP_AUTH_CODE can be configured later.\n'
fi
# Add management credentials once, preserving existing account and database secrets.
if ! grep -q '^ADMIN_USERNAME=' .env; then printf '\nADMIN_USERNAME=admin\n' >> .env; fi
if ! grep -q '^ADMIN_PASSWORD=' .env; then printf 'ADMIN_PASSWORD=%s\n' "$(openssl rand -hex 16)" >> .env; fi
if ! grep -q '^ADMIN_JWT_SECRET=' .env; then printf 'ADMIN_JWT_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env; fi
"${compose[@]}" config --quiet

backup_dir="${BACKUP_ROOT:-/www/backup/twogether}/$(date +%Y%m%d-%H%M%S)-$$"
mkdir -p -- "$backup_dir"
cp -p -- .env "$backup_dir/.env"

# Build while the old server is still running, then back up MySQL before migrations.
"${compose[@]}" build server
"${compose[@]}" up -d --wait --wait-timeout 180 mysql redis
"${compose[@]}" exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump --single-transaction --routines --triggers -uroot "$MYSQL_DATABASE"' > "$backup_dir/database.sql"
test -s "$backup_dir/database.sql"

# Preserve legacy management files before the first automatic database import.
server_container=$("${compose[@]}" ps --all -q server)
if [[ -n "$server_container" ]]; then
  docker cp "$server_container:/var/lib/twogether/admin" "$backup_dir/admin-data"
fi

# The container entrypoint runs prisma migrate deploy before starting NestJS.
"${compose[@]}" up -d --no-deps --wait --wait-timeout 180 server
curl --fail --silent --show-error http://127.0.0.1:9424/api/v1/health
printf '\nDeployment complete. Database and .env backup: %s\n' "$backup_dir"
printf 'Administrator: https://twogether.dacongya.cn/admin/ (credentials in project .env)\n'
