#!/usr/bin/env bash
# Генерирует тест по теме. Принимает имя темы (basename файла из vault/10_темы/).
# Использование:
#   bin/quiz.sh "Бинарный поиск"
# Из Obsidian Shell Commands: bin/quiz.sh "{{file_basename}}"

source "$(dirname "$0")/_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat <<EOF
---
status: error
command: quiz
message: "укажи тему: bin/quiz.sh \"<имя темы>\""
---
EOF
    exit 2
fi

TOPIC="$1"
run_command "/quiz" "[[$TOPIC]]"
