#!/usr/bin/env bash
# Создаёт атомарную заметку темы. Принимает имя темы.
# Использование:
#   bin/atomic.sh "Бинарный поиск"
#   bin/atomic.sh "Бинарный поиск" algorithms   # область явно (опционально)

source "$(dirname "$0")/_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: atomic
message: "укажи имя темы: bin/atomic.sh \"<тема>\" [area]"
---
EOF
    exit 2
fi

NAME="$1"
AREA="${2:-}"

if [ -n "$AREA" ]; then
    run_command "/atomic-note" "$NAME" "area=$AREA"
else
    run_command "/atomic-note" "$NAME"
fi
