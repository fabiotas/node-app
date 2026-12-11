#!/usr/bin/env bash
set -euo pipefail
name=areahub-regression-mongo
port=27031
case "${1:-start}" in
  stop) docker rm -f "$name" >/dev/null 2>&1 || true; exit ;;
  start) ;;
  *) echo 'Usage: bash scripts/test-mongo.sh [start|stop]' >&2; exit 2 ;;
esac
docker run --rm -d --name "$name" -p "127.0.0.1:$port:27017" mongo:7.0.28 \
  --replSet rs0 --bind_ip_all --setParameter ttlMonitorEnabled=false >/dev/null
for i in $(seq 1 30); do
  if docker exec "$name" mongosh --quiet --eval 'quit(db.adminCommand({ping:1}).ok ? 0 : 1)' >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$name" mongosh --quiet --eval "rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]})" >/dev/null
for i in $(seq 1 30); do
  if docker exec "$name" mongosh --quiet --eval 'quit(db.hello().isWritablePrimary ? 0 : 1)' >/dev/null 2>&1; then exit; fi
  sleep 1
done
echo 'Replica set did not become writable' >&2
exit 1
