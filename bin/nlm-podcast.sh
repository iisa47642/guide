#!/usr/bin/env bash
# Генерирует audio overview по теме через NotebookLM.
#
# Использование:
#   bin/nlm-podcast.sh "<тема>"
#
# Контракт: всё что можно проверить синхронно (тема, nlm.md, notebook_id,
# дубль-запуск) проверяется в foreground и печатается YAML'ом в stdout.
# Скрипт сам форкается в фон для долгого вызова NotebookLM, после чего
# родитель моментально выходит — агент видит stdout и докладывает пользователю.

source "$(dirname "$0")/_nlm_common.sh"
source "$(dirname "$0")/_journal_common.sh"

if [ $# -lt 1 ] || [ -z "$1" ]; then
    cat >&2 <<EOF
---
status: error
command: nlm-podcast
message: "укажи имя темы: bin/nlm-podcast.sh \"<тема>\""
---
EOF
    exit 2
fi

TOPIC="$1"
TOPIC_FILE="$NLM_TOPICS_DIR/$TOPIC.md"
LOG_FILE="$NLM_LOG_DIR/$TOPIC.log"
AUDIO_DIR="$NLM_MEDIA_DIR/аудио"
AUDIO_REL_BASE="_медиа/аудио"
mkdir -p "$AUDIO_DIR"

# --- Синхронная валидация (видна агенту через stdout) ---

if [ ! -f "$TOPIC_FILE" ]; then
    cat <<EOF
---
status: error
command: nlm-podcast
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
command: nlm-podcast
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
command: nlm-podcast
topic: "$TOPIC"
area: $AREA
message: "для area=$AREA не задан notebook_id. Создай notebook в NotebookLM, скопируй id из URL, впиши в vault/00_профиль/nlm.md."
---
EOF
    exit 1
fi

EXISTING_STATUS="$(nlm_extract_yaml_field "$TOPIC_FILE" "nlm_audio_status")"
if [ "$EXISTING_STATUS" = "pending" ]; then
    cat <<EOF
---
status: already_running
command: nlm-podcast
topic: "$TOPIC"
message: "Подкаст по [[$TOPIC]] уже генерируется. Если процесс умер — удали nlm_audio_status: pending из frontmatter и попробуй снова."
log: "$LOG_FILE"
---
EOF
    exit 0
fi

AUDIO_FORMAT="$(nlm_get_global audio_format)"
AUDIO_LENGTH="$(nlm_get_global audio_length)"
AUDIO_FORMAT="${AUDIO_FORMAT:-deep-dive}"
AUDIO_LENGTH="${AUDIO_LENGTH:-short}"
AUDIO_LANGUAGE="$(nlm_get_global audio_language)"
[ -z "$AUDIO_LANGUAGE" ] && AUDIO_LANGUAGE="$(nlm_get_global language)"

STYLE_SUFFIX="$(nlm_build_style_suffix audio)"
STYLE_PROMPT="Сделай разбор темы \"$TOPIC\" по уровням L1-L4 если есть в источниках, с упором на edge-cases и trade-offs на L3.${STYLE_SUFFIX}"
JOB_FILE="$(nlm_create_job "audio" "$TOPIC" "$AREA" "$NOTEBOOK_ID" "$STYLE_PROMPT" "$LOG_FILE")"

nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_audio_status" "pending"
nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_audio_started_at" "$(date +%Y-%m-%d)"
nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_audio_job" "${JOB_FILE#$NLM_REPO_ROOT/}"

OUTPUT_PATH="$AUDIO_DIR/$TOPIC.mp3"
REL_PATH="$AUDIO_REL_BASE/$TOPIC.mp3"
JOB_REL="${JOB_FILE#$NLM_REPO_ROOT/}"
LOG_REL="${LOG_FILE#$NLM_REPO_ROOT/}"
LOG_START_LINE=0
[ -f "$LOG_FILE" ] && LOG_START_LINE="$(wc -l < "$LOG_FILE" | tr -d ' ')"

# Stdout агенту: всё что можно проверить — проверено, долгое поехало в фон.
cat <<EOF
---
status: ok
command: nlm-podcast
topic: "$TOPIC"
area: $AREA
state: queued
job: "$JOB_REL"
expected_path: "$REL_PATH"
log: "$LOG_REL"
message: "Подкаст по [[$TOPIC]] запущен в фоне (10-30 мин). Готовность — по nlm_audio_status во frontmatter."
---
EOF

# --- Фоновая часть: детачимся и крутим долгий вызов NLM ---
(
    trap '' HUP
    exec </dev/null >>"$LOG_FILE" 2>&1
    set +e

    echo "=== $(date) start nlm-podcast: $TOPIC ==="
    echo "area=$AREA notebook=$NOTEBOOK_ID format=$AUDIO_FORMAT length=$AUDIO_LENGTH lang=${AUDIO_LANGUAGE:-default}"
    echo "prompt: $STYLE_PROMPT"

    SELECTED_OUTPUT="$(nlm_select_sources "$NOTEBOOK_ID" "$TOPIC" "audio" "$LOG_FILE")"
    rc=$?
    if [ $rc -ne 0 ]; then
        nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_audio_status" "failed"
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
        GEN_ARGS=(generate audio "$STYLE_PROMPT" --format "$AUDIO_FORMAT" --length "$AUDIO_LENGTH" --wait --timeout "${NLM_GEN_TIMEOUT_SEC:-1800}")
        [ -n "$AUDIO_LANGUAGE" ] && GEN_ARGS+=(--language "$AUDIO_LANGUAGE")
        if [ "${#NLM_SELECTED_SOURCES[@]}" -gt 0 ]; then
            for source_id in "${NLM_SELECTED_SOURCES[@]}"; do
                GEN_ARGS+=("-s" "$source_id")
            done
        fi
        "$NOTEBOOKLM" "${GEN_ARGS[@]}"
        rc=$?
    fi
    if [ $rc -eq 0 ]; then
        "$NOTEBOOKLM" download audio "$OUTPUT_PATH"
        rc=$?
    fi

    if [ $rc -ne 0 ] || nlm_log_segment_has_error "$LOG_FILE" "$LOG_START_LINE" || [ ! -s "$OUTPUT_PATH" ]; then
        nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_audio_status" "failed"
        nlm_mark_job_failed "$JOB_FILE" "NLM audio generation failed or media file was not downloaded. See log: $LOG_FILE"
        echo "=== $(date) FAILED ==="
        exit 1
    fi

    NLM_TITLE="$(grep -E "^Artifact:" "$LOG_FILE" 2>/dev/null | tail -1 | sed -E 's/^Artifact:[[:space:]]*//; s/[[:space:]]*\(only artifact\)[[:space:]]*$//')"
    NLM_TITLE="${NLM_TITLE:-$TOPIC}"

    nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_audio_status" "ready"
    nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_audio_path" "$REL_PATH"
    nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_audio_generated_at" "$(date +%Y-%m-%d)"
    nlm_set_frontmatter_field "$TOPIC_FILE" "nlm_audio_listened" "false"
    nlm_mark_job_ready "$JOB_FILE" "$REL_PATH" "$NLM_TITLE"

    TODAY="$(date +%Y-%m-%d)"
    SECTION_BODY="- Сгенерировано: $TODAY
- Заголовок NLM: $NLM_TITLE
- Прослушано: ☐

![[$REL_PATH]]"
    nlm_replace_section "$TOPIC_FILE" "Аудио (NLM)" "$SECTION_BODY"

    journal_append_event "podcast" "$TOPIC" "сгенерирован: $NLM_TITLE"
    echo "=== $(date) done ==="
) &
WORKER_PID=$!
disown 2>/dev/null || true

# Обновляем worker_pid в job-файле на реальный PID forkнутого subshell'а.
# Без этого nlm-recover видит мёртвый PID родителя и ложно метит job failed.
nlm_set_frontmatter_field "$JOB_FILE" "worker_pid" "$WORKER_PID"

exit 0
