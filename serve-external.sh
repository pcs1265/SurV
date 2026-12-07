#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$(realpath "$0")")"

if [[ ! -x node_modules/.bin/vite ]]; then
  npm ci
fi

npm run build

port="${PORT:-4173}"
printf 'Listening on all network interfaces at http://0.0.0.0:%s\n' "$port"
exec ./node_modules/.bin/vite preview --host 0.0.0.0 --port "$port" --strictPort
