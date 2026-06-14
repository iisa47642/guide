#!/usr/bin/env bash
# Setup checker и инициализатор vault/плагина.
#
# Идемпотентно: повторный запуск ничего не ломает, ничего не перезаписывает
# без --force.
#
# Что делает:
#   1. Проверяет в PATH: claude / codex / notebooklm / python3.
#   2. Создаёт vault/ копией vault-template/ если vault ещё не существует.
#   3. Копирует Obsidian-плагин guide-commands в vault/.obsidian/plugins/.
#   4. chmod +x на bin/*.sh.
#   5. Печатает что осталось сделать руками в Obsidian.

set -u

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VAULT="$REPO_ROOT/vault"
TEMPLATE="$REPO_ROOT/vault-template"
PLUGIN_NAME="guide-commands"

FORCE=0
for arg in "$@"; do
    case "$arg" in
        --force) FORCE=1 ;;
        -h|--help)
            sed -n '1,14p' "$0" | sed 's/^# \{0,1\}//'
            exit 0 ;;
        *)
            echo "unknown arg: $arg (use --help)" >&2
            exit 2 ;;
    esac
done

ok()      { printf "  \033[32m[ok]\033[0m    %s\n" "$*"; }
missing() { printf "  \033[33m[--]\033[0m    %s\n" "$*"; }
warn()    { printf "  \033[33m[!]\033[0m     %s\n" "$*"; }
done_()   { printf "  \033[32m[done]\033[0m  %s\n" "$*"; }
skip()    { printf "  \033[2m[skip]\033[0m  %s\n" "$*"; }

section() { printf "\n== %s ==\n" "$*"; }

printf "\nguide — setup checker\n=====================\n"

# ---- 1. Checks --------------------------------------------------------------

section "Зависимости в PATH"

HAS_CLAUDE=0
HAS_CODEX=0

if command -v claude >/dev/null 2>&1; then
    ok "claude: $(command -v claude) ($(claude --version 2>/dev/null | head -n1))"
    HAS_CLAUDE=1
else
    missing "claude (Claude Code CLI). https://docs.claude.com/claude-code"
fi

if command -v codex >/dev/null 2>&1; then
    ok "codex: $(command -v codex)"
    HAS_CODEX=1
else
    missing "codex (OpenAI Codex CLI). https://developers.openai.com/codex/cli"
fi

if [ "$HAS_CLAUDE" -eq 0 ] && [ "$HAS_CODEX" -eq 0 ]; then
    warn "ни claude, ни codex не найдены. Поставь хотя бы один — без runtime агент не запустится."
fi

if command -v notebooklm >/dev/null 2>&1; then
    ok "notebooklm: $(command -v notebooklm)"
else
    missing "notebooklm (опционально, для /podcast /video /slide-deck /infographic /find /mock-interview):"
    printf "          brew install pipx && pipx install 'notebooklm-py[browser]' && notebooklm login\n"
fi

if command -v python3 >/dev/null 2>&1; then
    ok "python3: $(command -v python3) ($(python3 --version 2>&1))"
else
    warn "python3 не найден. Нужен для bin/_nlm_select_sources.py и других утилит."
fi

# ---- 2. Vault init ----------------------------------------------------------

section "Vault"

if [ -d "$VAULT" ]; then
    ok "vault уже существует: $VAULT"
else
    if [ ! -d "$TEMPLATE" ]; then
        warn "vault-template отсутствует, не могу инициализировать. Проверь клон репо."
    else
        cp -R "$TEMPLATE" "$VAULT"
        done_ "vault создан из vault-template: $VAULT"
    fi
fi

# ---- 3. Plugin --------------------------------------------------------------

section "Obsidian-плагин Guide"

PLUGIN_SRC="$TEMPLATE/.obsidian/plugins/$PLUGIN_NAME"
PLUGIN_DST_DIR="$VAULT/.obsidian/plugins"
PLUGIN_DST="$PLUGIN_DST_DIR/$PLUGIN_NAME"

if [ ! -d "$PLUGIN_SRC" ]; then
    warn "плагин в template отсутствует: $PLUGIN_SRC"
elif [ ! -f "$PLUGIN_SRC/main.js" ]; then
    warn "плагин не собран (нет main.js)."
    printf "          Собрать: cd %s && npm install && npm run build\n" "$PLUGIN_SRC"
elif [ ! -d "$VAULT" ]; then
    skip "vault ещё не создан, плагин копировать некуда"
elif [ -d "$PLUGIN_DST" ] && [ "$FORCE" -eq 0 ]; then
    ok "плагин уже установлен: $PLUGIN_DST (для перезаписи: --force)"
else
    mkdir -p "$PLUGIN_DST_DIR"
    [ -d "$PLUGIN_DST" ] && rm -rf "$PLUGIN_DST"
    if command -v rsync >/dev/null 2>&1; then
        rsync -a --exclude=node_modules --exclude=.git "$PLUGIN_SRC/" "$PLUGIN_DST/"
    else
        cp -R "$PLUGIN_SRC" "$PLUGIN_DST"
        rm -rf "$PLUGIN_DST/node_modules" "$PLUGIN_DST/.git" 2>/dev/null || true
    fi
    done_ "плагин установлен: $PLUGIN_DST"
fi

# ---- 4. chmod ---------------------------------------------------------------

section "Права на bin/*.sh"

CHMOD_COUNT=0
for f in "$REPO_ROOT/bin"/*.sh; do
    [ -f "$f" ] || continue
    if [ ! -x "$f" ]; then
        chmod +x "$f"
        CHMOD_COUNT=$((CHMOD_COUNT + 1))
    fi
done
if [ "$CHMOD_COUNT" -gt 0 ]; then
    done_ "chmod +x применён к $CHMOD_COUNT скрипту/ам"
else
    ok "все bin/*.sh уже исполняемые"
fi

# ---- 5. Manual next steps ---------------------------------------------------

section "Что осталось руками"

cat <<EOF
  1. Открой Obsidian → Open folder as vault → выбери:
        $VAULT
  2. Settings → Core plugins → включи Dataview.
  3. Settings → Community plugins → разреши сторонние плагины → найди Guide → включи.
  4. Settings → Guide:
        - Provider: claude или codex.
        - Путь к CLI (если автоопределение не нашло).
        - Модели для ранжирования и обычных операций (опционально).
  5. Заполни профиль:
        $VAULT/00_профиль/profile.md
        $VAULT/00_профиль/areas.md
  6. Для NLM-фич: заполни notebook_id'ы в
        $VAULT/00_профиль/nlm.md

Дальше: в Obsidian Cmd+P → набери "Guide:" → /today.
EOF
