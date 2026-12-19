#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
umask 077
file=.env.cloud
keys='POSTGRES_PASSWORD APPLICATION_PASSWORD EXAM_PASSWORD EVALUATION_PASSWORD PUBLICATION_PASSWORD RABBITMQ_PASSWORD MINIO_ROOT_PASSWORD DEMO_CANDIDATE_PASSWORD'
fail() { echo "$1" >&2; exit 1; }
valid_origin() {
  printf '%s\n' "$1" | grep -Eq '^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' &&
    [ "$1" != https://your-host.example ] || fail 'Provide a lowercase public DNS hostname without scheme, port or path'
}
if [ "${1:-}" = init ]; then
  [ "$#" = 2 ] || fail 'Usage: sh infrastructure/cloud.sh init public.hostname'
  valid_origin "https://$2"
  [ ! -e "$file" ] || fail 'Existing .env.cloud preserved'
  command -v openssl >/dev/null || fail 'Install openssl'
  set -C
  {
    echo "CARD_ORIGIN=https://$2"
    for key in $keys; do
      value=$(openssl rand -hex 24)
      echo "$key=$value"
    done
  } > "$file"
  exit 0
fi
[ -f "$file" ] && [ ! -L "$file" ] || fail 'Missing private .env.cloud'
[ "$(stat -c %a "$file")" = 600 ] || fail 'Run chmod 600 .env.cloud'
# Never evaluate shell code from the file. Prevent inherited variables overriding it.
unset CARD_ORIGIN RABBITMQ_USER MINIO_ROOT_USER COMPOSE_PROFILES
[ "$(awk 'END {print NR}' "$file")" = 9 ] || fail 'Unexpected .env.cloud entries'
valid_origin "$(sed -n 's/^CARD_ORIGIN=//p' "$file")"
for key in $keys; do
  unset "$key"
  grep -Eq "^$key=[0-9a-f]{48}$" "$file" || fail "Missing or invalid $key"
done
[ "$(cut -d= -f2 "$file" | sort -u | wc -l)" -eq 9 ] || fail 'Credentials must be distinct'
exec docker compose --project-name parikshahub-cloud --env-file "$file" -f compose.yaml -f compose.cloud.yaml "$@"
