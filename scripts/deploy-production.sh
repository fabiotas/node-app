#!/bin/sh
set -eu
umask 077
cd /opt/areahub-production
exec 9>.deploy.lock
flock -n 9 || exit 0

image_for_main() {
    repo=$1
    head=$(git ls-remote --exit-code "https://github.com/fabiotas/$repo.git" refs/heads/main)
    sha=$(printf '%s\n' "$head" | cut -f1)
    printf '%s\n' "$sha" | grep -Eq '^[0-9a-f]{40}$'
    printf 'ghcr.io/fabiotas/%s:release-%s\n' "$repo" "$sha"
}

api=$(image_for_main node-app)
frontend=$(image_for_main react-frontend)
uploads=$(grep '^PRODUCTION_UPLOADS_VOLUME=' .env)
candidate=$(mktemp .deploy-env.XXXXXX)
trap 'rm -f -- "$candidate"' EXIT
printf 'PRODUCTION_API_IMAGE=%s\nPRODUCTION_FRONTEND_IMAGE=%s\n%s\n' "$api" "$frontend" "$uploads" > "$candidate"
cmp -s "$candidate" .env && exit 0

docker compose --env-file "$candidate" pull --quiet backend frontend
if docker compose --env-file "$candidate" up -d --no-deps --wait --wait-timeout 120 backend frontend &&
   curl -fsS --max-time 10 'https://api.areahub.com.br/api/areas?limit=1' >/dev/null &&
   curl -fsS --max-time 10 https://areahub.com.br/ >/dev/null; then
    mv -f -- "$candidate" .env
    printf 'Deployed %s and %s\n' "$api" "$frontend"
else
    docker compose up -d --no-deps --wait --wait-timeout 120 backend frontend
    exit 1
fi
