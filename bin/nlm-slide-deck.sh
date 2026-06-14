#!/usr/bin/env bash
# Генерирует slide deck (PDF) по теме через NotebookLM.
#
# Использование:
#   bin/nlm-slide-deck.sh "<тема>"
#
# Контракт: валидация синхронная (видна агенту), долгий вызов NotebookLM
# в детачнутом subshell. Родитель сразу возвращает YAML и выходит.

source "$(dirname "$0")/_nlm_common.sh"
source "$(dirname "$0")/_journal_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat >&2 <<EOF
---
status: error
command: nlm-slide-deck
message: "укажи имя темы: bin/nlm-slide-deck.sh \"<тема>\""
---
EOF
    exit 2
fi

TOPIC="$1"
TOPIC_FILE="$NLM_TOPICS_DIR/$TOPIC.md"
LOG_FILE="$NLM_LOG_DIR/slide-deck-$TOPIC.log"
SLIDE_DIR="$NLM_MEDIA_DIR/слайды"
SLIDE_REL_BASE="_медиа/слайды"
mkdir -p "$SLIDE_DIR"

# --- Синхронная валидация ---

if [ ! -f "$TOPIC_FILE" ]; then
    cat <<EOF
---
status: error
command: nlm-slide-deck
topic: "$TOPIC"
message: "тема не найдена: $TOPIC_FILE. Создай через /atomic-note."
---
EOF
    exit 1
fi

nlm_require
AREA="$(nlm_resolve_topic_area "$TOPIC_FILE")" || {
    cat <<EOF
---
status: error
command: nlm-slide-deck
topic: "$TOPIC"
message: "area не задана во frontmatter темы. Поправь vault/10_темы/$TOPIC.md."
---
EOF
    exit 1
}
NOTEBOOK_ID="$(nlm_get_notebook_id "$AREA")"
if [ -z "$NOTEBOOK_ID" ]; then
    cat <<EOF
---
status: error
command: nlm-slide-deck
topic: "$TOPIC"
area: $AREA
message: "для area=$AREA не задан notebook_id. Создай notebook в NotebookLM, скопируй id из URL, впиши в vault/00_профиль/nlm.md."
---
EOF
    exit 1
fi

EXISTING_STATUS="$(nlm_extract_yaml_field "$TOPIC_FILE" "nlm_slide_status")"
if [ "$EXISTING_STATUS" = "pending" ]; then
    cat <<EOF
---
status: already_running
command: nlm-slide-deck
topic: "$TOPIC"
message: "Слайды по [[$TOPIC]] уже генерируются. Если процесс умер — удали nlm_slide_status: pending из frontmatter и попробуй снова."
log: "$LOG_FILE"
---
EOF
    exit 0
fi

SLIDE_FORMAT="$(nlm_get_global slide_format)"
SLIDE_LENGTH="$(nlm_get_global slide_length)"
SLIDE_FORMAT="${SLIDE_FORMAT:-detailed}"
SLIDE_LENGTH="${SLIDE_LENGTH:-short}"
SLIDE_LANGUAGE="$(nlm_get_global slide_language)"
[ -z "$SLIDE_LANGUAGE" ] && SLIDE_LANGUAGE="$(nlm_get_global language)"

STYLE_SUFFIX="$(nlm_build_style_suffix slide)"
STYLE_PROMPT="Слайды по теме \"$TOPIC\". Ключевые тезисы, ядро, edge-cases, trade-offs. Включи speaker notes если уместно.${STYLE_SUFFIX}"
JOB_FILE="$(nlm_create_job "slide-deck" "$TOPIC" "$AREA" "$NOTEBOOK_ID" "$STYLE_PROMPT" "$LOG_FILE")"

nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_slide_status" "pending"
nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_slide_started_at" "$(date +%Y-%m-%d)"
nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_slide_job" "${JOB_FILE#$NLM_REPO_ROOT/}"

OUTPUT_PATH="$SLIDE_DIR/$TOPIC.pdf"
REL_PATH="$SLIDE_REL_BASE/$TOPIC.pdf"
JOB_REL="${JOB_FILE#$NLM_REPO_ROOT/}"
LOG_REL="${LOG_FILE#$NLM_REPO_ROOT/}"
LOG_START_LINE=0
[ -f "$LOG_FILE" ] && LOG_START_LINE="$(wc -l < "$LOG_FILE" | tr -d ' ')"

cat <<EOF
---
status: ok
command: nlm-slide-deck
topic: "$TOPIC"
area: $AREA
state: queued
job: "$JOB_REL"
expected_path: "$REL_PATH"
log: "$LOG_REL"
message: "Слайды по [[$TOPIC]] запущены в фоне (10-30 мин). Готовность — по nlm_slide_status во frontmatter."
---
EOF

(
    trap '' HUP
    exec </dev/null >>"$LOG_FILE" 2>&1
    set +e

    echo "=== $(date) start nlm-slide-deck: $TOPIC ==="
    echo "area=$AREA notebook=$NOTEBOOK_ID format=$SLIDE_FORMAT length=$SLIDE_LENGTH"
    echo "prompt: $STYLE_PROMPT"

    SELECTED_OUTPUT="$(nlm_select_sources "$NOTEBOOK_ID" "$TOPIC" "slide-deck" "$LOG_FILE")"
    rc=$?
    if [ $rc -ne 0 ]; then
        nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_slide_status" "failed"
        nlm_mark_job_failed "$JOB_FILE" "NLM source selection failed. See log: $LOG_FILE"
        echo "=== $(date) FAILED source selection ==="
        exit 1
    fi
    NLM_SELECTED_SOURCES=()
    while IFS= read -r source_id; do
        [ -n "$source_id" ] && NLM_SELECTED_SOURCES+=("$source_id")
    done <<< "$SELECTED_OUTPUT"
    printf "selected_sources: %s\n" "${NLM_SELECTED_SOURCES[*]:-}"

    "$NOTEBOOKLM" use "$NOTEBOOK_ID"
    rc=$?
    if [ $rc -eq 0 ]; then
        GEN_ARGS=(generate slide-deck "$STYLE_PROMPT" --format "$SLIDE_FORMAT" --length "$SLIDE_LENGTH" --wait --timeout "${NLM_GEN_TIMEOUT_SEC:-1800}")
        [ -n "$SLIDE_LANGUAGE" ] && GEN_ARGS+=(--language "$SLIDE_LANGUAGE")
        if [ "${#NLM_SELECTED_SOURCES[@]}" -gt 0 ]; then
            for source_id in "${NLM_SELECTED_SOURCES[@]}"; do
                GEN_ARGS+=("-s" "$source_id")
            done
        fi
        "$NOTEBOOKLM" "${GEN_ARGS[@]}"
        rc=$?
    fi
    if [ $rc -eq 0 ]; then
        "$NOTEBOOKLM" download slide-deck "$OUTPUT_PATH"
        rc=$?
    fi

    if [ $rc -ne 0 ] || nlm_log_segment_has_error "$LOG_FILE" "$LOG_START_LINE" || [ ! -s "$OUTPUT_PATH" ]; then
        nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_slide_status" "failed"
        nlm_mark_job_failed "$JOB_FILE" "NLM slide-deck generation failed or media file was not downloaded. See log: $LOG_FILE"
        echo "=== $(date) FAILED ==="
        exit 1
    fi

    NLM_TITLE="$(grep -E "^Artifact:" "$LOG_FILE" 2>/dev/null | tail -1 | sed -E 's/^Artifact:[[:space:]]*//; s/[[:space:]]*\(only artifact\)[[:space:]]*$//')"
    NLM_TITLE="${NLM_TITLE:-$TOPIC}"

    nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_slide_status" "ready"
    nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_slide_path" "$REL_PATH"
    nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_slide_generated_at" "$(date +%Y-%m-%d)"
    nlm_mark_job_ready "$JOB_FILE" "$REL_PATH" "$NLM_TITLE"

    TODAY="$(date +%Y-%m-%d)"
    SECTION_BODY="- Сгенерировано: $TODAY
- Заголовок NLM: $NLM_TITLE

![[$REL_PATH]]"
    nlm_replace_section "$TOPIC_FILE" "Слайды (NLM)" "$SECTION_BODY"

    journal_append_event "slide-deck" "$TOPIC" "сгенерирован: $NLM_TITLE"
    echo "=== $(date) done ==="
) &
WORKER_PID=$!
disown 2>/dev/null || true

# Обновляем worker_pid в job-файле на реальный PID forkнутого subshell'а.
# Без этого nlm-recover видит мёртвый PID родителя и ложно метит job failed.
nlm_set_frontmatter_field "$JOB_FILE" "worker_pid" "$WORKER_PID"

exit 0
