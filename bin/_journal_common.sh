#!/usr/bin/env bash
# Helper для дописывания событий в дневной журнал.

JOURNAL_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[1]}")" && pwd)"
JOURNAL_REPO_ROOT="$(cd "$JOURNAL_SCRIPT_DIR/.." && pwd)"
JOURNAL_VAULT_DIR="${NLM_VAULT_DIR:-${VAULT_DIR:-$JOURNAL_REPO_ROOT/vault}}"
JOURNAL_DIR="$JOURNAL_VAULT_DIR/60_журнал"

mkdir -p "$JOURNAL_DIR"

# journal_append_event <тип> <тема-или--> <описание>
# Тема: имя темы без [[]]. Передай "-" если событие без темы.
journal_append_event() {
    local etype="$1"
    local topic="$2"
    local desc="$3"
    local day
    local today_file
    local time_now

    day="$(date +%Y-%m-%d)"
    today_file="$JOURNAL_DIR/$day.md"
    time_now="$(date +%H:%M)"
    desc="$(printf "%s" "$desc" | tr "\n" " " | sed -E 's/[[:space:]]+/ /g; s/^[[:space:]]+|[[:space:]]+$//g')"

    if [ ! -f "$today_file" ]; then
        cat >"$today_file" <<EOF
---
type: journal
date: $day
---

# $day

## События

EOF
    fi

    local topic_part=""
    if [ -n "$topic" ] && [ "$topic" != "-" ]; then
        topic_part=" [[$topic]] ·"
    fi

    printf -- "- \`%s\` **%s**%s %s\n" "$time_now" "$etype" "$topic_part" "$desc" >>"$today_file"
}
