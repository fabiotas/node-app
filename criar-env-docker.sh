#!/bin/bash
set -eu
umask 077

if [ -e .env.docker ]; then
    echo '.env.docker já existe.' >&2
    exit 1
fi

: "${MONGODB_URI:?Configure MONGODB_URI no ambiente}"
: "${MONGO_ROOT_PASSWORD:?Configure MONGO_ROOT_PASSWORD no ambiente}"
jwt_secret=$(openssl rand -hex 32)
mongo_express_password=$(openssl rand -hex 32)

{
    printf '%s\n' 'NODE_ENV=development' 'PORT=3000' 'JWT_EXPIRES_IN=7d'
    printf 'MONGODB_URI=%s\n' "$MONGODB_URI"
    printf 'MONGO_ROOT_PASSWORD=%s\n' "$MONGO_ROOT_PASSWORD"
    printf 'MONGO_EXPRESS_PASSWORD=%s\n' "$mongo_express_password"
    printf 'JWT_SECRET=%s\n' "$jwt_secret"
} > .env.docker
echo '.env.docker criado. Use docker compose --env-file .env.docker up -d.'
