#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ ! -f frontend/dist/index.html ] || [ ! -x backend/.venv/bin/python ]; then
  echo 'Сначала соберите интерфейс и окружение по инструкции docs/laboratory.md' >&2
  exit 1
fi
export ONESCALE_DATA_DIR="${ONESCALE_DATA_DIR:-$PWD/data/laboratory}"
umask 077
cd backend
exec .venv/bin/python -m uvicorn app.local:app --host 127.0.0.1 --port "${PORT:-8011}" --no-access-log
