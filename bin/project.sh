#!/usr/bin/env bash
# Предлагает мини-проект под темы с подтверждённым прогрессом.
# Использование:
#   bin/project.sh              # сам выберет область
#   bin/project.sh "kafka"      # в рамках области

source "$(dirname "$0")/_common.sh"

if [ $# -ge 1 ] && [ -n "$1" ]; then
    run_command "/project" "area=$1"
else
    run_command "/project"
fi
