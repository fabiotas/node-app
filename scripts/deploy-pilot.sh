#!/bin/sh
set -eu

cd /opt/areahub-pilot
umask 077
exec 9>.deploy.lock
flock -n 9 || exit 0

image_for_branch() {
    repo=$1
    ref=refs/heads/codex/whatsapp-pilot
    result=$(git ls-remote --exit-code "https://github.com/fabiotas/$repo.git" "$ref")
    sha=$(printf '%s\n' "$result" | cut -f1)
    printf '%s\n' "$sha" | grep -Eq '^[0-9a-f]{40}$'
    printf 'ghcr.io/fabiotas/%s:pilot-%s\n' "$repo" "$sha"
}

api=$(image_for_branch node-app)
frontend=$(image_for_branch react-frontend)
candidate=$(mktemp .deploy-env.XXXXXX)
trap 'rm -f -- "$candidate"' EXIT
printf 'PILOT_API_IMAGE=%s\nPILOT_FRONTEND_IMAGE=%s\n' "$api" "$frontend" > "$candidate"
cmp -s "$candidate" .env && exit 0

# The tag appears after Actions publishes the image. Keep serving the current release while it builds.
docker compose --env-file "$candidate" pull --quiet api frontend
if docker compose --env-file "$candidate" up -d --wait --wait-timeout 120; then
    mv -f -- "$candidate" .env
    printf 'Deployed %s and %s\n' "$api" "$frontend"
else
    docker compose up -d --wait --wait-timeout 120
    exit 1
fi
