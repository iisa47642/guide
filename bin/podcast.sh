#!/usr/bin/env bash
# Headless entry для skill podcast.
# Использование:
#   bin/podcast.sh "<тема>"
#
# Запускает skill, который сам делает все проверки и фоном дёргает bin/nlm-podcast.sh.

source "$(dirname "$0")/_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: podcast
message: "укажи имя темы: bin/podcast.sh \"<тема>\""
---
EOF
    exit 2
fi

run_command "/podcast" "[[$1]]"
