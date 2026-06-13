#!/usr/bin/env bash
# Сбрасывает прогресс vault. Деструктивно — требует флаг --confirm.
# Использование:
#   bin/reset.sh                       # dry-run: покажет что будет удалено
#   bin/reset.sh --confirm             # удалит всё (темы/пути/тесты/проекты)
#   bin/reset.sh "kafka"               # dry-run для области
#   bin/reset.sh "kafka" --confirm     # удалит область

source "$(dirname "$0")/_common.sh"

CONFIRM=""
AREA=""

for arg in "$@"; do
    if [ "$arg" = "--confirm" ]; then
        CONFIRM="--confirm"
    else
        AREA="$arg"
    fi
done

if [ -n "$AREA" ]; then
    if [ -n "$CONFIRM" ]; then
        run_command "/reset" "[[$AREA]]" "--confirm"
    else
        run_command "/reset" "[[$AREA]]"
    fi
else
    if [ -n "$CONFIRM" ]; then
        run_command "/reset" "--confirm"
    else
        run_command "/reset"
    fi
fi
