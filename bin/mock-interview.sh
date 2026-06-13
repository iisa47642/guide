#!/usr/bin/env bash
# Headless entry для skill mock-interview. Только init.
# Использование:
#   bin/mock-interview.sh "<area>"

source "$(dirname "$0")/_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: mock-interview
message: "укажи area: bin/mock-interview.sh \"<area>\""
---
EOF
    exit 2
fi

run_command "/mock-interview" "area=$1"
