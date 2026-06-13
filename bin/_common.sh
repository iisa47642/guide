#!/usr/bin/env bash
# Общая логика для bin/<команда>.sh. Не запускается напрямую — `source` из других скриптов.

set -euo pipefail

# Корень репо: bin/ лежит в корне, идём вверх от расположения скрипта
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[1]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

HEADLESS_SKILL="$REPO_ROOT/.claude/skills/headless/SKILL.md"
VAULT_DIR="$REPO_ROOT/vault"

# --- Проверки окружения ------------------------------------------------------

# Ищем claude в типичных местах. GUI-приложения на macOS (Obsidian, запущенный
# из Dock) не наследуют PATH из ~/.zshrc, поэтому command -v часто не находит.
# Override: задать CLAUDE_BIN=/path/to/claude перед запуском скрипта.
locate_claude() {
    if [ -n "${CLAUDE_BIN:-}" ] && [ -x "$CLAUDE_BIN" ]; then
        echo "$CLAUDE_BIN"
        return 0
    fi
    if command -v claude >/dev/null 2>&1; then
        command -v claude
        return 0
    fi
    local candidates=(
        "/opt/homebrew/bin/claude"
        "/usr/local/bin/claude"
        "$HOME/.claude/local/claude"
        "$HOME/.npm-global/bin/claude"
        "$HOME/.npm/global/bin/claude"
        "$HOME/.volta/bin/claude"
        "$HOME/.nvm/current/bin/claude"
    )
    for c in "${candidates[@]}"; do
        if [ -x "$c" ]; then
            echo "$c"
            return 0
        fi
    done
    return 1
}

CLAUDE=""

require_claude() {
    CLAUDE="$(locate_claude || true)"
    if [ -z "$CLAUDE" ]; then
        cat >&2 <<EOF
---
status: error
command: $(basename "$0" .sh)
message: "claude CLI не найден. Искал: \$CLAUDE_BIN, PATH, /opt/homebrew/bin, /usr/local/bin, ~/.claude/local, ~/.npm-global/bin. Установи (https://docs.claude.com/en/docs/claude-code/quickstart) или задай CLAUDE_BIN."
---
EOF
        exit 127
    fi
}

require_headless_skill() {
    if [ ! -f "$HEADLESS_SKILL" ]; then
        cat >&2 <<EOF
---
status: error
command: $(basename "$0" .sh)
message: "headless skill не найден: $HEADLESS_SKILL. Репо повреждён или скрипт запущен не из корня репо guide."
---
EOF
        exit 1
    fi
}

require_vault() {
    if [ ! -d "$VAULT_DIR/00_профиль" ]; then
        cat >&2 <<EOF
---
status: error
command: $(basename "$0" .sh)
message: "vault не инициализирован: $VAULT_DIR/00_профиль не существует. Запусти bin/install.sh"
---
EOF
        exit 1
    fi
}

# --- Главный запуск claude в headless ---------------------------------------

# Использование:
#   claude_headless "/quiz [[Бинарный поиск]]"
#
# Внутри:
#   - Инжектит headless skill в системный промпт
#   - --print: non-interactive, один round-trip
#   - --permission-mode acceptEdits: разрешает Read/Write/Edit без подтверждения
#   - cwd = корень репо, чтобы Claude видел vault/ и .claude/
claude_headless() {
    cd "$REPO_ROOT"
    "$CLAUDE" \
        --print \
        --permission-mode acceptEdits \
        --append-system-prompt "$(cat "$HEADLESS_SKILL")" \
        "$@"
}

# Универсальный entrypoint: все скрипты bin/*.sh делают
#   source "$(dirname "$0")/_common.sh"
#   run_command "/quiz" "$@"
#
# Аргументы $@ конкатенируются в один промпт, экранирование через printf %q.
run_command() {
    local cmd="$1"
    shift
    require_claude
    require_headless_skill
    require_vault

    # Склеиваем аргументы. Имена тем могут содержать пробелы и кириллицу,
    # поэтому передаём как есть в одну строку. Если в args есть [[...]] —
    # они идут как часть промпта.
    local prompt="$cmd"
    for arg in "$@"; do
        prompt="$prompt $arg"
    done

    claude_headless "$prompt"
}
