#!/usr/bin/env bash
# Спрашивает NLM, какие загруженные источники релевантны теме.
# Использование:
#   bin/nlm-library-query.sh "<area>" "<topic name>"
#
# Stdout: markdown bullet-list без заголовка. Пустой stdout значит fallback.

source "$(dirname "$0")/_nlm_common.sh"

if [ $# -lt 2 ] || [ -z "$1" ] || [ -z "$2" ]; then
    echo "usage: bin/nlm-library-query.sh <area> <topic>" >&2
    exit 2
fi

AREA="$1"
TOPIC="$2"
LOG_FILE="$NLM_LOG_DIR/library-query-$(date +%Y%m%d-%H%M%S)-$$.log"

log_dev() {
    printf "%s\n" "$*" >>"$LOG_FILE"
}

log_dev "=== $(date '+%Y-%m-%d %H:%M:%S') nlm-library-query start ==="
log_dev "area=$AREA"
log_dev "topic=$TOPIC"

NOTEBOOK_ID="$(nlm_get_notebook_id "$AREA")"
if [ -z "$NOTEBOOK_ID" ]; then
    log_dev "status=skip"
    log_dev "reason=no_notebook_id"
    exit 0
fi

NOTEBOOKLM="$(nlm_locate_cli || true)"
if [ -z "$NOTEBOOKLM" ]; then
    log_dev "status=skip"
    log_dev "reason=notebooklm_cli_not_found"
    exit 0
fi
if [ ! -f "$NLM_CONFIG" ]; then
    log_dev "status=skip"
    log_dev "reason=nlm_config_not_found"
    log_dev "config=$NLM_CONFIG"
    exit 0
fi
log_dev "notebook_id=$NOTEBOOK_ID"
log_dev "notebooklm=$NOTEBOOKLM"

PROMPT="Среди загруженных в notebook источников найди 3-5 самых релевантных для темы \"$TOPIC\". Для каждого источника верни:
- название источника (книга/статья/видео)
- 1-2 предложения зачем он нужен для этой темы
- если можешь, главу или раздел

Формат строго: markdown bullet-list, каждый источник одним bullet. Без вступления, без заключения, только список."

log_dev "--- prompt ---"
log_dev "$PROMPT"
log_dev "--- raw json ---"

set +e
RAW="$("$NOTEBOOKLM" ask --json --new --yes -n "$NOTEBOOK_ID" "$PROMPT" 2>>"$LOG_FILE")"
CODE=$?
set -e
printf "%s\n" "$RAW" >>"$LOG_FILE"
log_dev "--- parse ---"

if [ "$CODE" -ne 0 ]; then
    log_dev "status=fallback"
    log_dev "reason=notebooklm_exit_$CODE"
    exit 0
fi

PARSED="$(printf "%s" "$RAW" | python3 -c '
import json
import sys

try:
    data = json.load(sys.stdin)
except Exception as e:
    print(f"status=fallback\nreason=parse_error\nerror={e}", file=sys.stderr)
    sys.exit(0)

if data.get("error"):
    print("status=fallback", file=sys.stderr)
    print("reason=notebooklm_error_json", file=sys.stderr)
    print("code=" + str(data.get("code", "")), file=sys.stderr)
    print("message=" + str(data.get("message", "")), file=sys.stderr)
    sys.exit(0)

answer = (data.get("answer") or "").strip()
if not answer:
    print("status=fallback\nreason=empty_answer", file=sys.stderr)
    sys.exit(0)

print("status=ok", file=sys.stderr)
print("answer_chars=" + str(len(answer)), file=sys.stderr)
print(answer)
' 2>>"$LOG_FILE")"

if [ -n "$PARSED" ]; then
    log_dev "status=ok_stdout_emitted"
    printf "%s\n" "$PARSED"
fi
