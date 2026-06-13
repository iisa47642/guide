#!/usr/bin/env bash
# Headless entry для skill infographic.
source "$(dirname "$0")/_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: infographic
message: "укажи имя темы: bin/infographic.sh \"<тема>\""
---
EOF
    exit 2
fi

run_command "/infographic" "[[$1]]"
