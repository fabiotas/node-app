#!/usr/bin/env bash
set -euo pipefail
compose=(docker compose -f test/stack/compose.yml)
cleanup() {
  local status=$?
  if (( status != 0 )); then "${compose[@]}" logs --no-color --tail 50 || true; fi
  "${compose[@]}" down -v --remove-orphans || true
}
trap cleanup EXIT
"${compose[@]}" up -d
for i in $(seq 1 50); do
  if curl -fsS --max-time 3 http://127.0.0.1:4174/api/health >/dev/null 2>&1; then
    npm run test:integration
    exit
  fi
  sleep 2
done
echo 'The paired test stack did not become healthy' >&2
exit 1
