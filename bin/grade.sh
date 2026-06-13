#!/usr/bin/env bash
# Оценивает тест из 40_тесты/. Опциональный аргумент — basename файла теста.
# Без аргумента берёт самый старый pending.
# Использование:
#   bin/grade.sh                              # самый старый pending
#   bin/grade.sh "2026-06-12-бинпоиск"        # конкретный тест

source "$(dirname "$0")/_common.sh"

if [ $# -ge 1 ] && [ -n "$1" ]; then
    run_command "/grade" "[[$1]]"
else
    run_command "/grade"
fi
