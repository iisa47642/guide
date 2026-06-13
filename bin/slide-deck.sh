#!/usr/bin/env bash
# Headless entry для skill slide-deck.
source "$(dirname "$0")/_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: slide-deck
message: "укажи имя темы: bin/slide-deck.sh \"<тема>\""
---
EOF
    exit 2
fi

run_command "/slide-deck" "[[$1]]"
