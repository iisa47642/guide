#!/usr/bin/env bash
# Добавляет новую область в vault/00_профиль/areas.md.
# Использование:
#   bin/add-area.sh "rust" "коричневый" "rust" 4
# Параметры (все обязательны):
#   $1 area (короткое имя, ASCII)
#   $2 цвет графа (любая строка, например "коричневый" или "#a0522d")
#   $3 primary_language области (опционально, может быть пустой строкой "")
#   $4 target_level по умолчанию (1-5)

source "$(dirname "$0")/_common.sh"

if [ $# -lt 4 ]; then
    cat <<EOF
---
status: error
command: add-area
message: "нужны 4 параметра: name color language target_level. Пример: bin/add-area.sh \"rust\" \"коричневый\" \"rust\" 4"
---
EOF
    exit 2
fi

NAME="$1"
COLOR="$2"
LANG="$3"
TARGET="$4"

run_command "/add-area" "name=$NAME" "color=$COLOR" "language=$LANG" "target_level=$TARGET"
