#!/usr/bin/env bash
# Проверка окружения и подсказки по настройке Obsidian-only режима.
# Использование: bin/install.sh

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VAULT="$REPO_ROOT/vault"
TEMPLATE="$REPO_ROOT/vault-template"

ok()   { printf "  \033[32mOK\033[0m  %s\n" "$1"; }
warn() { printf "  \033[33m??\033[0m  %s\n" "$1"; }
fail() { printf "  \033[31mFAIL\033[0m %s\n" "$1"; }

echo
echo "guide — проверка окружения"
echo "=========================="
echo

# 1. claude CLI -------------------------------------------------------------
# Используем locate_claude из _common.sh — тот же поиск, что и в скриптах.
# shellcheck disable=SC1091
source "$REPO_ROOT/bin/_common.sh"

CLAUDE_PATH="$(locate_claude || true)"
if [ -n "$CLAUDE_PATH" ]; then
    CLAUDE_VER="$("$CLAUDE_PATH" --version 2>/dev/null | head -n1 || echo unknown)"
    ok "claude CLI найден: $CLAUDE_PATH ($CLAUDE_VER)"
else
    fail "claude CLI не найден"
    echo "       Искал в: \$CLAUDE_BIN, PATH, /opt/homebrew/bin, /usr/local/bin,"
    echo "       ~/.claude/local, ~/.npm-global/bin, ~/.npm/global/bin, ~/.volta/bin"
    echo "       Установи: https://docs.claude.com/en/docs/claude-code/quickstart"
    echo "       Или задай CLAUDE_BIN=/path/to/claude в окружении Shell Commands."
fi

# 2. vault инициализирован --------------------------------------------------
if [ -d "$VAULT/00_профиль" ] && [ -f "$VAULT/00_профиль/profile.md" ]; then
    ok "vault инициализирован: $VAULT"
elif [ -d "$TEMPLATE/00_профиль" ]; then
    warn "vault не инициализирован, но template есть"
    echo "       Запусти: mkdir -p \"$VAULT\" && cp -R \"$TEMPLATE\"/* \"$VAULT\"/"
else
    fail "vault-template отсутствует — репо повреждён"
fi

# 3. headless skill ---------------------------------------------------------
if [ -f "$REPO_ROOT/.claude/skills/headless/SKILL.md" ]; then
    ok "headless skill на месте"
else
    fail "headless skill не найден (.claude/skills/headless/SKILL.md)"
fi

# 4. права на скрипты -------------------------------------------------------
NON_EXEC=$(find "$REPO_ROOT/bin" -name '*.sh' ! -perm -u+x 2>/dev/null | wc -l | tr -d ' ')
if [ "$NON_EXEC" = "0" ]; then
    ok "bin/*.sh исполняемые"
else
    warn "$NON_EXEC скриптов в bin/ не исполняемые"
    echo "       Запусти: chmod +x \"$REPO_ROOT\"/bin/*.sh"
fi

echo
echo "Следующие шаги для Obsidian-only UX:"
echo
echo "  1. Open folder as vault → $VAULT"
echo "  2. Settings → Community plugins → Browse:"
echo "     - Dataview (обязательно)"
echo "     - Shell Commands by Taitava (для запуска bin/-скриптов из Cmd+P)"
echo "  3. В Shell Commands добавь команды (по одной на каждый скрипт), пример:"
echo
echo "       Alias:    Guide: Quiz current note"
echo "       Shell:    $REPO_ROOT/bin/quiz.sh \"{{file_basename}}\""
echo "       Output:   Notification balloon"
echo
echo "  4. Аналогично для всех bin/*.sh:"
echo "     ежедневное: today, log"
echo "     учебный цикл: grade, learn, review, atomic, reset, project, add-area, decompose"
echo "     NLM-артефакты: podcast, video, slide-deck, infographic, find, mock-interview"
echo
echo "  5. (Опционально) назначь hotkeys в Settings → Hotkeys → Shell Commands:"
echo "       Cmd+Shift+Q → Guide: Quiz"
echo "       Cmd+Shift+G → Guide: Grade"
echo
echo "Альтернатива — Phase B уже реализована: свой плагин guide-commands в"
echo "vault-template/.obsidian/plugins/guide-commands/. Sidebar Guide с кнопками,"
echo "live-сессии Claude/Codex, интерактивные диалоги. См. README раздел 'Phase B'."
echo
