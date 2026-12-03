#!/usr/bin/env bash
set +ax
export LC_ALL=C
exec node -- "$(dirname -- "${BASH_SOURCE[0]}")/setup-bot.ts" "$@"
