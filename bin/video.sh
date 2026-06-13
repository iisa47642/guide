#!/usr/bin/env bash
# Headless entry для skill video.
# Использование:
#   bin/video.sh "<тема>"

source "$(dirname "$0")/_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: video
message: "укажи имя темы: bin/video.sh \"<тема>\""
---
EOF
    exit 2
fi

run_command "/video" "[[$1]]"
