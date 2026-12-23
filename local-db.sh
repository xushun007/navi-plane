#!/bin/sh
set -eu
mkdir -p .local
if [ ! -f .local/db/PG_VERSION ]; then
  initdb -D .local/db -U navi --auth=trust -E UTF8 --locale=C
fi
pg_ctl -D .local/db status >/dev/null || pg_ctl -D .local/db -l .local/postgres.log -o "-p 55437 -h 127.0.0.1 -k $PWD/.local" start
