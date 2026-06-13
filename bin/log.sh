#!/usr/bin/env bash

source "$(dirname "$0")/_journal_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: log
message: "укажи текст: bin/log.sh \"<что делал>\""
---
EOF
    exit 2
fi

TEXT="$*"
TOPIC="$(printf "%s" "$TEXT" | sed -nE 's/.*\[\[([^]]+)\]\].*/\1/p' | head -1)"
DESC="$(printf "%s" "$TEXT" | sed -E 's/\[\[[^]]+\]\]//g; s/[[:space:]]+/ /g; s/^[[:space:]]+|[[:space:]]+$//g')"
if [ -z "$DESC" ]; then
    DESC="$TEXT"
fi

if [ -n "$TOPIC" ]; then
    journal_append_event "log" "$TOPIC" "$DESC"
else
    journal_append_event "log" "-" "$DESC"
fi

DAY="$(date +%Y-%m-%d)"

cat <<EOF
---
status: ok
command: log
updated:
  - vault/60_журнал/$DAY.md
message: "записано в журнал: $DAY"
---
EOF
