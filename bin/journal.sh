#!/usr/bin/env bash
# Alias для ручной записи в журнал.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec "$SCRIPT_DIR/log.sh" "$@"
