#!/usr/bin/env bash

source "$(dirname "$0")/_journal_common.sh"

TOPICS_DIR="$JOURNAL_VAULT_DIR/10_темы"
TODAY="$(date +%Y-%m-%d)"
YESTERDAY="$(date -v-1d +%Y-%m-%d 2>/dev/null || date -d "yesterday" +%Y-%m-%d)"
YESTERDAY_FILE="$JOURNAL_DIR/$YESTERDAY.md"

yaml_field() {
    local file="$1"
    local field="$2"
    awk -v f="$field" '
        BEGIN { in_fm = 0 }
        /^---$/ { in_fm = (in_fm == 0 ? 1 : 2); if (in_fm == 2) exit; next }
        in_fm == 1 && $1 == f":" {
            sub(/^[^:]*:[[:space:]]*/, "")
            gsub(/^["'\''"]|["'\''"]$/, "")
            print
            exit
        }
    ' "$file"
}

topic_name() {
    local path="$1"
    local base="${path##*/}"
    printf "%s" "${base%.md}"
}

overdue=()
learning=()
audio_ready=()
video_ready=()

if [ -d "$TOPICS_DIR" ]; then
    for file in "$TOPICS_DIR"/*.md; do
        [ -f "$file" ] || continue
        name="$(topic_name "$file")"
        [ "$name" = "_шаблон-темы" ] && continue

        next_review="$(yaml_field "$file" "next_review")"
        status="$(yaml_field "$file" "status")"
        audio_status="$(yaml_field "$file" "nlm_audio_status")"
        audio_listened="$(yaml_field "$file" "nlm_audio_listened")"
        video_status="$(yaml_field "$file" "nlm_video_status")"
        video_watched="$(yaml_field "$file" "nlm_video_watched")"

        if [ -n "$next_review" ] && [ "$next_review" != "null" ] && { [ "$next_review" \< "$TODAY" ] || [ "$next_review" = "$TODAY" ]; }; then
            overdue+=("[[$name]] ($next_review)")
        fi
        if [ "$status" = "learning" ]; then
            learning+=("[[$name]]")
        fi
        if [ "$audio_status" = "ready" ] && [ "$audio_listened" = "false" ]; then
            audio_ready+=("[[$name]]")
        fi
        if [ "$video_status" = "ready" ] && [ "$video_watched" = "false" ]; then
            video_ready+=("[[$name]]")
        fi
    done
fi

IFS=$'\n' overdue=($(printf "%s\n" "${overdue[@]}" | sort | head -5))
unset IFS

if [ -f "$YESTERDAY_FILE" ]; then
    yesterday_summary="$(grep '^- ' "$YESTERDAY_FILE" | tail -1 | sed -E 's/^- //')"
    [ -z "$yesterday_summary" ] && yesterday_summary="пусто"
else
    yesterday_summary="пусто"
fi

if [ "${#overdue[@]}" -gt 0 ]; then
    recommendation="Начни с ${overdue[0]}."
elif [ "${#audio_ready[@]}" -gt 0 ]; then
    recommendation="Послушай ${audio_ready[0]}."
elif [ "${#video_ready[@]}" -gt 0 ]; then
    recommendation="Посмотри ${video_ready[0]}."
elif [ "${#learning[@]}" -gt 0 ]; then
    recommendation="Продолжи ${learning[0]}."
else
    recommendation="Нет обязательного фокуса, можно выбрать следующую queued тему."
fi

print_list() {
    local empty_text="$1"
    shift
    if [ "$#" -eq 0 ]; then
        printf "    - %s\n" "$empty_text"
        return
    fi
    local item
    for item in "$@"; do
        printf "    - %s\n" "$item"
    done
}

cat <<EOF
---
status: ok
command: today
message: |
  Доброе утро.

  Сегодня:
  - Просрочено тем: ${#overdue[@]}
EOF
print_list "нет" "${overdue[@]}"
cat <<EOF
  - В работе:
EOF
print_list "пусто" "${learning[@]}"
cat <<EOF
  - Готово к прослушиванию:
EOF
print_list "пусто" "${audio_ready[@]}"
cat <<EOF
  - Видео к просмотру:
EOF
print_list "пусто" "${video_ready[@]}"
cat <<EOF

  Вчера:
  $yesterday_summary
next_action: "$recommendation"
---
EOF
