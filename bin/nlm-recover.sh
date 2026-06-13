#!/usr/bin/env bash
# Восстанавливает frontmatter и NLM-секции тем по уже скачанным media-файлам.
# Использование:
#   bin/nlm-recover.sh              # все темы
#   bin/nlm-recover.sh "<тема>"     # одна тема

source "$(dirname "$0")/_nlm_common.sh"

topics=()
if [ $# -ge 1 ] && [ -n "$1" ]; then
    topics+=("$1")
else
    for file in "$NLM_TOPICS_DIR"/*.md; do
        [ -f "$file" ] || continue
        base="${file##*/}"
        topic="${base%.md}"
        [ "$topic" = "_шаблон-темы" ] && continue
        topics+=("$topic")
    done
fi

updated=()

media_date() {
    local file="$1"
    date -r "$file" +%Y-%m-%d 2>/dev/null || date +%Y-%m-%d
}

strip_ansi() {
    LC_ALL=C perl -pe 's/\e\[[0-9;?]*[ -\/]*[@-~]//g'
}

artifact_title() {
    local log_file="$1"
    local fallback="$2"
    if [ -f "$log_file" ]; then
        local title
        title="$(grep -a "Artifact:" "$log_file" 2>/dev/null | tail -1 | strip_ansi | sed -E 's/^.*Artifact:[[:space:]]*//; s/[[:space:]]*\(only artifact\)[[:space:]]*$//; s/[[:space:]]+$//')"
        if [ -n "$title" ]; then
            printf "%s" "$title"
            return
        fi
    fi
    printf "%s" "$fallback"
}

set_bool_if_empty() {
    local topic_file="$1"
    local field="$2"
    local value="$3"
    current="$(nlm_extract_yaml_field "$topic_file" "$field")"
    if [ -z "$current" ]; then
        nlm_set_frontmatter_field "$topic_file" "$field" "$value"
    fi
}

topic_in_scope() {
    local needle="$1"
    local t
    for t in "${topics[@]}"; do
        [ "$t" = "$needle" ] && return 0
    done
    return 1
}

artifact_status_field() {
    case "$1" in
        audio) printf "nlm_audio_status" ;;
        video) printf "nlm_video_status" ;;
        slide-deck) printf "nlm_slide_status" ;;
        infographic) printf "nlm_infographic_status" ;;
        *) printf "" ;;
    esac
}

artifact_path_field() {
    case "$1" in
        audio) printf "nlm_audio_path" ;;
        video) printf "nlm_video_path" ;;
        slide-deck) printf "nlm_slide_path" ;;
        infographic) printf "nlm_infographic_path" ;;
        *) printf "" ;;
    esac
}

process_alive() {
    local pid="$1"
    [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

recover_one() {
    local topic="$1"
    local topic_file="$NLM_TOPICS_DIR/$topic.md"
    [ -f "$topic_file" ] || return 0

    local path rel date title body log

    path="$NLM_MEDIA_DIR/аудио/$topic.mp3"
    if [ -s "$path" ]; then
        rel="_медиа/аудио/$topic.mp3"
        date="$(media_date "$path")"
        log="$NLM_LOG_DIR/$topic.log"
        title="$(artifact_title "$log" "$topic")"
        nlm_set_frontmatter_field "$topic_file" "nlm_audio_status" "ready"
        nlm_set_frontmatter_field "$topic_file" "nlm_audio_path" "$rel"
        nlm_set_frontmatter_field "$topic_file" "nlm_audio_generated_at" "$date"
        set_bool_if_empty "$topic_file" "nlm_audio_listened" "false"
        body="- Сгенерировано: $date
- Заголовок NLM: $title
- Прослушано: ☐

![[$rel]]"
        nlm_replace_section "$topic_file" "Аудио (NLM)" "$body"
        updated+=("vault/10_темы/$topic.md")
    fi

    path="$NLM_MEDIA_DIR/видео/$topic.mp4"
    if [ -s "$path" ]; then
        rel="_медиа/видео/$topic.mp4"
        date="$(media_date "$path")"
        log="$NLM_LOG_DIR/video-$topic.log"
        title="$(artifact_title "$log" "$topic")"
        nlm_set_frontmatter_field "$topic_file" "nlm_video_status" "ready"
        nlm_set_frontmatter_field "$topic_file" "nlm_video_path" "$rel"
        nlm_set_frontmatter_field "$topic_file" "nlm_video_generated_at" "$date"
        set_bool_if_empty "$topic_file" "nlm_video_watched" "false"
        body="- Сгенерировано: $date
- Заголовок NLM: $title
- Просмотрено: ☐

![[$rel]]"
        nlm_replace_section "$topic_file" "Видео (NLM)" "$body"
        updated+=("vault/10_темы/$topic.md")
    fi

    path="$NLM_MEDIA_DIR/слайды/$topic.pdf"
    if [ -s "$path" ]; then
        rel="_медиа/слайды/$topic.pdf"
        date="$(media_date "$path")"
        log="$NLM_LOG_DIR/slide-deck-$topic.log"
        title="$(artifact_title "$log" "$topic")"
        nlm_set_frontmatter_field "$topic_file" "nlm_slide_status" "ready"
        nlm_set_frontmatter_field "$topic_file" "nlm_slide_path" "$rel"
        nlm_set_frontmatter_field "$topic_file" "nlm_slide_generated_at" "$date"
        body="- Сгенерировано: $date
- Заголовок NLM: $title

![[$rel]]"
        nlm_replace_section "$topic_file" "Слайды (NLM)" "$body"
        updated+=("vault/10_темы/$topic.md")
    fi

    path="$NLM_MEDIA_DIR/инфографика/$topic.png"
    if [ -s "$path" ]; then
        rel="_медиа/инфографика/$topic.png"
        date="$(media_date "$path")"
        log="$NLM_LOG_DIR/infographic-$topic.log"
        title="$(artifact_title "$log" "$topic")"
        nlm_set_frontmatter_field "$topic_file" "nlm_infographic_status" "ready"
        nlm_set_frontmatter_field "$topic_file" "nlm_infographic_path" "$rel"
        nlm_set_frontmatter_field "$topic_file" "nlm_infographic_generated_at" "$date"
        body="- Сгенерировано: $date
- Заголовок NLM: $title

![[$rel]]"
        nlm_replace_section "$topic_file" "Инфографика (NLM)" "$body"
        updated+=("vault/10_темы/$topic.md")
    fi
}

for topic in "${topics[@]}"; do
    recover_one "$topic"
done

for job_file in "$NLM_JOBS_DIR"/*.md; do
    [ -f "$job_file" ] || continue
    status="$(nlm_extract_yaml_field "$job_file" "status")"
    [ "$status" = "running" ] || continue

    topic="$(nlm_extract_yaml_field "$job_file" "topic")"
    artifact_type="$(nlm_extract_yaml_field "$job_file" "artifact_type")"
    worker_pid="$(nlm_extract_yaml_field "$job_file" "worker_pid")"
    started_at="$(nlm_extract_yaml_field "$job_file" "started_at")"
    topic_in_scope "$topic" || continue

    if process_alive "$worker_pid"; then
        continue
    fi

    if [ -z "$worker_pid" ] && [ "$started_at" = "$(date +%Y-%m-%d)" ]; then
        continue
    fi

    topic_file="$NLM_TOPICS_DIR/$topic.md"
    [ -f "$topic_file" ] || continue
    status_field="$(artifact_status_field "$artifact_type")"
    path_field="$(artifact_path_field "$artifact_type")"
    [ -n "$status_field" ] && [ -n "$path_field" ] || continue

    topic_status="$(nlm_extract_yaml_field "$topic_file" "$status_field")"
    media_path="$(nlm_extract_yaml_field "$topic_file" "$path_field")"
    if [ "$topic_status" = "ready" ] && [ -n "$media_path" ]; then
        title="$(nlm_extract_yaml_field "$job_file" "artifact_title")"
        [ -n "$title" ] && [ "$title" != "null" ] || title="$topic"
        nlm_mark_job_ready "$job_file" "$media_path" "$title"
        updated+=("${job_file#$NLM_REPO_ROOT/}")
    else
        nlm_set_frontmatter_field "$topic_file" "$status_field" "failed"
        nlm_mark_job_interrupted "$job_file" "Worker process is not running and no media file was recovered."
        updated+=("vault/10_темы/$topic.md")
        updated+=("${job_file#$NLM_REPO_ROOT/}")
    fi
done

cat <<EOF
---
status: ok
command: nlm-recover
message: "NLM media recovery complete"
EOF
if [ "${#updated[@]}" -gt 0 ]; then
    printf "updated:\n"
    printf "%s\n" "${updated[@]}" | sort -u | sed 's/^/  - /'
fi
cat <<EOF
---
EOF
