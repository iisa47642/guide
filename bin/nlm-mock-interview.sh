#!/usr/bin/env bash
# Mock interview через NotebookLM. Persona-driven chat по корпусу area-notebook'а.
#
# Использование:
#   bin/nlm-mock-interview.sh init <area>
#   bin/nlm-mock-interview.sh continue <area> <conversation_id> <user_answer>

source "$(dirname "$0")/_nlm_common.sh"

MODE="${1:-}"
AREA="${2:-}"

if [ -z "$MODE" ] || [ -z "$AREA" ]; then
    echo "usage: bin/nlm-mock-interview.sh init|continue <area> [args]" >&2
    exit 2
fi

nlm_require
NOTEBOOK_ID="$(nlm_get_notebook_id "$AREA")"
if [ -z "$NOTEBOOK_ID" ]; then
    echo "error: notebook_id не задан для area=$AREA" >&2
    exit 1
fi

LOG_FILE="$NLM_LOG_DIR/mock-interview-$AREA.log"

# Persona / language из конфига. Если пусто, используем нейтральные дефолты.
PERSONA="$(nlm_get_global interview_persona)"
LANGUAGE="$(nlm_get_global interview_language)"
[ -z "$LANGUAGE" ] && LANGUAGE="$(nlm_get_global language)"

PERSONA="${PERSONA:-Действуй как интервьюер, использующий ТОЛЬКО материалы из загруженных источников. Будь требовательным, не подсказывай, оценивай по существу.}"
LANG_HINT=""
[ -n "$LANGUAGE" ] && LANG_HINT=" Отвечай на языке: $LANGUAGE."

select_sources_for_prompt() {
    local query="$1"
    local operation="$2"
    local selected_output
    selected_output="$(nlm_select_sources "$NOTEBOOK_ID" "$query" "$operation" "$LOG_FILE")" || {
        echo "error: source selection failed. See $LOG_FILE" >&2
        exit 1
    }
    SOURCE_ARGS=()
    while IFS= read -r source_id; do
        [ -n "$source_id" ] && SOURCE_ARGS+=("-s" "$source_id")
    done <<< "$selected_output"
}

case "$MODE" in
init)
    PROMPT="${PERSONA}${LANG_HINT}

Это начало интервью по area: $AREA. Задай мне ОДИН конкретный вопрос по материалам из notebook'а. Не давай подсказок. Если уместно, ставь конкретный сценарий из реальной системы. Только сам вопрос, без вступлений."

    echo "=== $(date) mock-interview init area=$AREA ===" >>"$LOG_FILE"
    select_sources_for_prompt "$AREA interview" "mock-interview-init"
    RAW="$("$NOTEBOOKLM" ask --json --new --yes -n "$NOTEBOOK_ID" "${SOURCE_ARGS[@]}" "$PROMPT" 2>>"$LOG_FILE")" || {
        echo "error: notebooklm ask failed. See $LOG_FILE" >&2
        exit 1
    }
    python3 -c "
import sys, json
data = json.loads('''$RAW''')
out = {
    'conversation_id': data.get('conversation_id'),
    'question': data.get('answer', '').strip(),
}
print(json.dumps(out, ensure_ascii=False))
"
    ;;
continue)
    CONV_ID="${3:-}"
    ANSWER="${4:-}"
    [ -z "$CONV_ID" ] || [ -z "$ANSWER" ] && { echo "usage: continue <area> <conv_id> <answer>" >&2; exit 2; }

    PROMPT="${PERSONA}${LANG_HINT}

Мой ответ на твой предыдущий вопрос:
---
$ANSWER
---

Оцени мой ответ по шкале 1-10 (одной фразой), укажи в каких именно местах материалов источника я был силён или слаб. Затем задай СЛЕДУЮЩИЙ вопрос углубляющий или расширяющий тему. Формат ответа:

ОЦЕНКА: <число>/10. <одна фраза>
СЛАБЫЕ МЕСТА: <одно-два>
СИЛЬНЫЕ МЕСТА: <одно-два>

СЛЕДУЮЩИЙ ВОПРОС: <вопрос>"

    echo "=== $(date) mock-interview continue area=$AREA conv=$CONV_ID ===" >>"$LOG_FILE"
    select_sources_for_prompt "$ANSWER" "mock-interview-continue"
    RAW="$("$NOTEBOOKLM" ask --json -c "$CONV_ID" -n "$NOTEBOOK_ID" "${SOURCE_ARGS[@]}" "$PROMPT" 2>>"$LOG_FILE")" || {
        echo "error: notebooklm ask failed. See $LOG_FILE" >&2
        exit 1
    }
    python3 -c "
import sys, json
data = json.loads('''$RAW''')
out = {
    'conversation_id': data.get('conversation_id'),
    'response': data.get('answer', '').strip(),
}
print(json.dumps(out, ensure_ascii=False))
"
    ;;
*)
    echo "unknown mode: $MODE" >&2
    exit 2
    ;;
esac
