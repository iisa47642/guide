#!/usr/bin/env bash
# Headless entry для skill find.
# Использование:
#   bin/find.sh "area=<area> <запрос>"
#   bin/find.sh "<запрос>"   # без area — skill вернёт error в headless

source "$(dirname "$0")/_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: find
message: "укажи запрос: bin/find.sh \"area=<X> <вопрос>\""
---
EOF
    exit 2
fi

run_command "/find" "$@"
