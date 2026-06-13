#!/usr/bin/env bash
# Строит маршрут обучения по области. Принимает имя области (area из areas.md).
# Использование:
#   bin/learn.sh "kafka"
#   bin/learn.sh "kafka" 5   # с целевым уровнем (опционально)

source "$(dirname "$0")/_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: learn
message: "укажи область: bin/learn.sh \"<area>\" [target_level]"
---
EOF
    exit 2
fi

AREA="$1"
TARGET="${2:-}"

if [ -n "$TARGET" ]; then
    run_command "/learn" "[[$AREA]]" "target_level=$TARGET"
else
    run_command "/learn" "[[$AREA]]"
fi
