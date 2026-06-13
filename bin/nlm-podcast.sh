#!/usr/bin/env bash
# Генерирует audio overview по теме через NotebookLM.
# Долгая операция (10-30 минут). Запускать в фоне.
#
# Использование:
#   bin/nlm-podcast.sh "<тема>"
#
# Что делает:
#   1. Резолвит area темы из её frontmatter в vault/10_темы/.
#   2. Резолвит notebook_id из vault/00_профиль/nlm.md по area.
#   3. Помечает тему как pending во frontmatter.
#   4. notebooklm use → generate audio --wait → download.
#   5. Помечает тему как ready, прописывает audio_path.
#
# При любой ошибке пишет status: failed в frontmatter и выходит с кодом 1.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
VAULT_DIR="$REPO_ROOT/vault"
TOPICS_DIR="$VAULT_DIR/10_темы"
AUDIO_DIR="$VAULT_DIR/.audio"
NLM_CONFIG="$VAULT_DIR/00_профиль/nlm.md"
LOG_DIR="$VAULT_DIR/.nlm-logs"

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
TOPIC_FILE="$TOPICS_DIR/$TOPIC.md"
LOG_FILE="$LOG_DIR/$TOPIC.log"

mkdir -p "$AUDIO_DIR" "$LOG_DIR"

# --- Валидация окружения -----------------------------------------------------

if [ ! -f "$TOPIC_FILE" ]; then
    echo "error: topic file not found: $TOPIC_FILE" >&2
    exit 1
fi

if [ ! -f "$NLM_CONFIG" ]; then
    echo "error: nlm.md не существует: $NLM_CONFIG. Создай по vault-template/00_профиль/nlm.md" >&2
    exit 1
fi

locate_notebooklm() {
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

NOTEBOOKLM="$(locate_notebooklm || true)"
if [ -z "$NOTEBOOKLM" ]; then
    echo "error: notebooklm CLI не найден. Установи: brew install pipx && pipx install notebooklm-py && notebooklm login" >&2
    exit 127
fi

# --- Парсинг frontmatter темы ------------------------------------------------

extract_yaml_field() {
    local file="$1"
    local field="$2"
    awk -v f="$field" '
        BEGIN { in_fm = 0 }
        /^---$/ { in_fm = (in_fm == 0 ? 1 : 2); if (in_fm == 2) exit; next }
        in_fm == 1 && $1 == f":" { sub(/^[^:]*:[[:space:]]*/, ""); gsub(/^["'\'']|["'\'']$/, ""); print; exit }
    ' "$file"
}

AREA="$(extract_yaml_field "$TOPIC_FILE" "area")"
if [ -z "$AREA" ]; then
    echo "error: area not set in frontmatter of $TOPIC_FILE" >&2
    exit 1
fi

# --- Резолв notebook_id из nlm.md --------------------------------------------

# Формат строки в таблице nlm.md: `| `kafka` | abc123 | заметка |`
NOTEBOOK_ID="$(awk -v area="$AREA" '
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
' "$NLM_CONFIG")"

if [ -z "$NOTEBOOK_ID" ]; then
    echo "error: для area=$AREA не задан notebook_id в $NLM_CONFIG. Создай notebook в NLM, скопируй ID и пропиши в таблицу." >&2
    exit 1
fi

# --- Чтение глобальных дефолтов ---------------------------------------------

read_global() {
    local key="$1"
    awk -v k="$key" '
        /^```yaml$/ { in_block = 1; next }
        /^```$/ && in_block { in_block = 0 }
        in_block && $1 == k":" { sub(/^[^:]*:[[:space:]]*/, ""); print; exit }
    ' "$NLM_CONFIG"
}

AUDIO_FORMAT="$(read_global "audio_format")"
AUDIO_LENGTH="$(read_global "audio_length")"
AUDIO_LANGUAGE="$(read_global "audio_language")"
AUDIO_FORMAT="${AUDIO_FORMAT:-deep-dive}"
AUDIO_LENGTH="${AUDIO_LENGTH:-short}"
AUDIO_LANGUAGE="${AUDIO_LANGUAGE:-ru}"

# --- Хелпер: апдейт поля frontmatter темы -----------------------------------

set_frontmatter_field() {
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

# --- Помечаем pending --------------------------------------------------------

set_frontmatter_field "$TOPIC_FILE" "nlm_audio_status" "pending"
set_frontmatter_field "$TOPIC_FILE" "nlm_audio_started_at" "$(date +%Y-%m-%d)"

# --- Запуск NLM --------------------------------------------------------------

OUTPUT_PATH="$AUDIO_DIR/$TOPIC.mp3"
STYLE_PROMPT="Сделай разбор темы \"$TOPIC\" по уровням L1-L4 если есть в источниках, с упором на edge-cases и trade-offs на L3. Целевая аудитория: senior backend engineer. Язык: $AUDIO_LANGUAGE."

{
    echo "=== $(date) start nlm-podcast: $TOPIC ==="
    echo "area=$AREA notebook=$NOTEBOOK_ID format=$AUDIO_FORMAT length=$AUDIO_LENGTH"

    "$NOTEBOOKLM" use "$NOTEBOOK_ID"
    "$NOTEBOOKLM" generate audio "$STYLE_PROMPT" \
        --format "$AUDIO_FORMAT" \
        --length "$AUDIO_LENGTH" \
        --language "$AUDIO_LANGUAGE" \
        --wait
    "$NOTEBOOKLM" download audio "$OUTPUT_PATH"

    echo "=== $(date) done ==="
} >>"$LOG_FILE" 2>&1 || {
    set_frontmatter_field "$TOPIC_FILE" "nlm_audio_status" "failed"
    echo "error: NLM call failed. See $LOG_FILE" >&2
    exit 1
}

# --- Помечаем ready ----------------------------------------------------------

REL_PATH=".audio/$TOPIC.mp3"
set_frontmatter_field "$TOPIC_FILE" "nlm_audio_status" "ready"
set_frontmatter_field "$TOPIC_FILE" "nlm_audio_path" "$REL_PATH"
set_frontmatter_field "$TOPIC_FILE" "nlm_audio_generated_at" "$(date +%Y-%m-%d)"
set_frontmatter_field "$TOPIC_FILE" "nlm_audio_listened" "false"

cat <<EOF
---
status: ok
command: nlm-podcast
topic: "$TOPIC"
audio_path: "$REL_PATH"
log: "$LOG_FILE"
---
EOF
