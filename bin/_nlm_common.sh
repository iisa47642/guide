#!/usr/bin/env bash
# Общая инфраструктура для bin/nlm-*.sh
# Не запускается напрямую — `source` из других скриптов.

set -euo pipefail

NLM_SOURCE_FILE="${BASH_SOURCE[1]:-${BASH_SOURCE[0]}}"
NLM_SCRIPT_DIR="$(cd "$(dirname "$NLM_SOURCE_FILE")" && pwd)"
NLM_REPO_ROOT="$(cd "$NLM_SCRIPT_DIR/.." && pwd)"
NLM_VAULT_DIR="$NLM_REPO_ROOT/vault"
NLM_TOPICS_DIR="$NLM_VAULT_DIR/10_темы"
NLM_CONFIG="$NLM_VAULT_DIR/00_профиль/nlm.md"
NLM_LOG_DIR="$NLM_VAULT_DIR/.nlm-logs"
NLM_MEDIA_DIR="$NLM_VAULT_DIR/_медиа"
NLM_JOBS_DIR="$NLM_VAULT_DIR/70_jobs"

mkdir -p "$NLM_LOG_DIR" "$NLM_MEDIA_DIR" "$NLM_JOBS_DIR"

# Поиск notebooklm CLI. Override через NOTEBOOKLM_BIN.
nlm_locate_cli() {
    if [ -n "${NOTEBOOKLM_BIN:-}" ] && [ -x "$NOTEBOOKLM_BIN" ]; then
        echo "$NOTEBOOKLM_BIN"; return 0
    fi
    if command -v notebooklm >/dev/null 2>&1; then
        command -v notebooklm; return 0
    fi
    for c in "$HOME/.local/bin/notebooklm" "/opt/homebrew/bin/notebooklm" "/usr/local/bin/notebooklm"; do
        if [ -x "$c" ]; then echo "$c"; return 0; fi
    done
    return 1
}

# Гарантирует, что CLI есть и nlm.md существует. Иначе печатает ошибку и exit.
# Устанавливает $NOTEBOOKLM.
nlm_require() {
    NOTEBOOKLM="$(nlm_locate_cli || true)"
    if [ -z "$NOTEBOOKLM" ]; then
        echo "error: notebooklm CLI не найден. Установи: brew install pipx && pipx install 'notebooklm-py[browser]' && notebooklm login" >&2
        exit 127
    fi
    if [ ! -f "$NLM_CONFIG" ]; then
        echo "error: $NLM_CONFIG не существует. Создай по vault-template/00_профиль/nlm.md" >&2
        exit 1
    fi
}

# Читает поле из ```yaml блока в nlm.md.
# Возвращает пустую строку если поле отсутствует или пусто.
nlm_get_global() {
    local key="$1"
    awk -v k="$key" '
        /^```yaml$/ { in_block = 1; next }
        /^```$/ && in_block { exit }
        in_block && $1 == k":" {
            sub(/^[^:]*:[[:space:]]*/, "")
            sub(/[[:space:]]*#.*$/, "")   # удалить inline-комментарии
            sub(/[[:space:]]+$/, "")
            print
            exit
        }
    ' "$NLM_CONFIG"
}

# Резолв notebook_id по area из таблицы nlm.md.
# Возвращает пустую строку если не найдено.
nlm_get_notebook_id() {
    local area="$1"
    awk -v area="$area" '
        /^\|/ {
            line = $0
            gsub(/`/, "", line)
            n = split(line, cols, "|")
            if (n < 3) next
            gsub(/^[[:space:]]+|[[:space:]]+$/, "", cols[2])
            gsub(/^[[:space:]]+|[[:space:]]+$/, "", cols[3])
            if (cols[2] == area && cols[3] != "" && cols[3] !~ /^-+$/) {
                print cols[3]
                exit
            }
        }
    ' "$NLM_CONFIG"
}

# Извлекает значение поля из YAML frontmatter заметки.
nlm_extract_yaml_field() {
    local file="$1"
    local field="$2"
    awk -v f="$field" '
        BEGIN { in_fm = 0 }
        /^---$/ { in_fm = (in_fm == 0 ? 1 : 2); if (in_fm == 2) exit; next }
        in_fm == 1 && $1 == f":" {
            sub(/^[^:]*:[[:space:]]*/, "")
            gsub(/^["'\'']|["'\'']$/, "")
            print
            exit
        }
    ' "$file"
}

# Обновляет одно поле во frontmatter заметки. Добавляет, если поля нет.
nlm_set_frontmatter_field() {
    local file="$1"
    local field="$2"
    local value="$3"
    python3 - "$file" "$field" "$value" <<'PYEOF'
import sys, re
path, field, value = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, encoding="utf-8") as f:
    text = f.read()
m = re.match(r"^---\n(.*?)\n---\n", text, re.DOTALL)
if not m:
    sys.exit("no frontmatter in " + path)
body = m.group(1)
lines = body.split("\n")
key_re = re.compile(rf"^{re.escape(field)}:\s*")
replaced = False
for i, line in enumerate(lines):
    if key_re.match(line):
        lines[i] = f"{field}: {value}"
        replaced = True
        break
if not replaced:
    lines.append(f"{field}: {value}")
new_body = "\n".join(lines)
text = text.replace(m.group(0), f"---\n{new_body}\n---\n", 1)
with open(path, "w", encoding="utf-8") as f:
    f.write(text)
PYEOF
}

# Перезаписывает или дописывает секцию `## <header>` в заметке темы.
# Аргументы: <file> <header без ##> <body>
nlm_replace_section() {
    local file="$1"
    local header="$2"
    local body="$3"
    python3 - "$file" "$header" "$body" <<'PYEOF'
import sys, re
path, header, body = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, encoding="utf-8") as f:
    text = f.read()
section_header = f"## {header}"
new_section = f"\n{section_header}\n{body}\n"
pattern = re.compile(r"\n" + re.escape(section_header) + r"\n.*?(?=\n## |\Z)", re.DOTALL)
if pattern.search(text):
    text = pattern.sub(new_section.rstrip("\n"), text)
else:
    text = text.rstrip() + "\n" + new_section
with open(path, "w", encoding="utf-8") as f:
    f.write(text)
PYEOF
}

# Возвращает area темы или 1 + error на stderr.
nlm_resolve_topic_area() {
    local topic_file="$1"
    if [ ! -f "$topic_file" ]; then
        echo "error: topic file not found: $topic_file" >&2
        return 1
    fi
    local area
    area="$(nlm_extract_yaml_field "$topic_file" "area")"
    if [ -z "$area" ] || [ "$area" = "<area из areas.md>" ]; then
        echo "error: area не задана в frontmatter $topic_file" >&2
        return 1
    fi
    echo "$area"
}

# Собирает opt-фрагмент style prompt'а из nlm.md (audience, language).
# Эти фрагменты опциональны: пусто = пропускаем.
# Аргумент: префикс артефакта (audio | video | slide | infographic | interview)
nlm_build_style_suffix() {
    local prefix="$1"
    local audience language
    audience="$(nlm_get_global audience)"
    language="$(nlm_get_global "${prefix}_language")"
    if [ -z "$language" ]; then
        language="$(nlm_get_global language)"
    fi
    local parts=""
    if [ -n "$audience" ]; then
        parts+=" Целевая аудитория: $audience."
    fi
    if [ -n "$language" ]; then
        parts+=" Язык: $language."
    fi
    echo "$parts"
}

nlm_select_sources() {
    # Stage-1 ранкер: спрашивает NLM список загруженных source'ов и просит LLM
    # выбрать top-K релевантных по title'ам. Печатает source_id на stdout.
    # Пустой stdout -> caller fallback'ит на «весь notebook без -s флагов».
    local notebook_id="$1"
    local topic="$2"
    local _operation="$3"
    local log_file="$4"
    [ -n "$log_file" ] && printf "nlm_select_sources: notebook=%s topic=%s\n" "$notebook_id" "$topic" >>"$log_file"
    python3 "$NLM_REPO_ROOT/bin/_nlm_select_sources.py" "$notebook_id" "$topic" 2>>"$log_file"
}

# Проверяет только новый участок лога текущего запуска.
# start_line: количество строк в логе до запуска.
nlm_log_segment_has_error() {
    local log_file="$1"
    local start_line="$2"
    [ -f "$log_file" ] || return 1
    tail -n +"$((start_line + 1))" "$log_file" | grep -Eiq 'Unexpected error|Traceback|UNEXPECTED_ERROR|nodename nor servname|error:'
}

nlm_artifact_error_yaml() {
    local command="$1"
    local topic="$2"
    local message="$3"
    local log_file="$4"
    cat <<EOF
---
status: error
command: $command
topic: "$topic"
message: "$message"
log: "$log_file"
---
EOF
}

nlm_job_slug() {
    local raw slug hash
    raw="$1"
    slug="$(printf "%s" "$raw" | tr ' /:' '---' | tr -cd '[:alnum:]_.()-' | sed -E 's/^-+|-+$//g')"
    hash="$(printf "%s" "$raw" | cksum | awk '{print $1}')"
    if ! printf "%s" "$slug" | grep -Eq '[[:alnum:]]'; then
        slug="topic-$hash"
    fi
    printf "%s" "$slug"
}

nlm_create_job() {
    local artifact_type="$1"
    local topic="$2"
    local area="$3"
    local notebook_id="$4"
    local prompt="$5"
    local log_file="$6"
    local now slug job_file
    now="$(date +%Y%m%d-%H%M%S)"
    slug="$(nlm_job_slug "$topic")"
    job_file="$NLM_JOBS_DIR/$now-$artifact_type-$slug.md"
    cat >"$job_file" <<EOF
---
type: nlm-job
status: running
artifact_type: $artifact_type
topic: "$topic"
area: $area
notebook_id: $notebook_id
created_at: $(date +%Y-%m-%d)
started_at: $(date +%Y-%m-%d)
finished_at: null
media_path: null
artifact_title: null
log: "$log_file"
worker_pid: $$
finalized: false
---

# NLM job: $artifact_type / $topic

## Prompt

$prompt

## Result

Pending.
EOF
    printf "%s" "$job_file"
}

nlm_mark_job_ready() {
    local job_file="$1"
    local media_path="$2"
    local artifact_title="$3"
    [ -n "$job_file" ] && [ -f "$job_file" ] || return 0
    nlm_set_frontmatter_field "$job_file" "status" "ready"
    nlm_set_frontmatter_field "$job_file" "finished_at" "$(date +%Y-%m-%d)"
    nlm_set_frontmatter_field "$job_file" "media_path" "$media_path"
    nlm_set_frontmatter_field "$job_file" "artifact_title" "\"$artifact_title\""
    nlm_set_frontmatter_field "$job_file" "finalized" "false"
    nlm_replace_section "$job_file" "Result" "Ready: [[$media_path]]"
}

nlm_mark_job_failed() {
    local job_file="$1"
    local message="$2"
    [ -n "$job_file" ] && [ -f "$job_file" ] || return 0
    nlm_set_frontmatter_field "$job_file" "status" "failed"
    nlm_set_frontmatter_field "$job_file" "finished_at" "$(date +%Y-%m-%d)"
    nlm_replace_section "$job_file" "Result" "$message"
}

nlm_mark_job_interrupted() {
    local job_file="$1"
    local message="$2"
    [ -n "$job_file" ] && [ -f "$job_file" ] || return 0
    nlm_set_frontmatter_field "$job_file" "status" "failed"
    nlm_set_frontmatter_field "$job_file" "finished_at" "$(date +%Y-%m-%d)"
    nlm_replace_section "$job_file" "Result" "$message"
}
