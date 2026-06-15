#!/usr/bin/env bash
# Grounded chat: спрашивает NLM по корпусу источников area-notebook'а.
# Использование:
#   bin/nlm-find.sh "<area>" "<вопрос>"

source "$(dirname "$0")/_nlm_common.sh"

if [ $# -lt 2 ] || [ -z "$1" ] || [ -z "$2" ]; then
    cat >&2 <<EOF
---
status: error
command: nlm-find
message: "укажи area и вопрос: bin/nlm-find.sh \"<area>\" \"<вопрос>\""
---
EOF
    exit 2
fi

AREA="$1"
QUERY="$2"
LOG_FILE="$NLM_LOG_DIR/find-$(date +%s).log"

nlm_require
NOTEBOOK_ID="$(nlm_get_notebook_id "$AREA")"
if [ -z "$NOTEBOOK_ID" ]; then
    echo "error: notebook_id не задан для area=$AREA" >&2
    exit 1
fi

export NOTEBOOKLM_BIN="$NOTEBOOKLM"
SELECTED_OUTPUT="$(nlm_select_sources "$NOTEBOOK_ID" "$QUERY" "find" "$LOG_FILE")" || {
    echo "error: source selection failed. See $LOG_FILE" >&2
    exit 1
}
SOURCE_ARGS=()
while IFS= read -r source_id; do
    [ -n "$source_id" ] && SOURCE_ARGS+=("-s" "$source_id")
done <<< "$SELECTED_OUTPUT"

if [ "${#SOURCE_ARGS[@]}" -gt 0 ]; then
    RAW_JSON="$("$NOTEBOOKLM" ask --json --new --yes -n "$NOTEBOOK_ID" "${SOURCE_ARGS[@]}" "$QUERY" 2>>"$LOG_FILE")" || {
        echo "error: notebooklm ask failed. See $LOG_FILE" >&2
        exit 1
    }
else
    RAW_JSON="$("$NOTEBOOKLM" ask --json --new --yes -n "$NOTEBOOK_ID" "$QUERY" 2>>"$LOG_FILE")" || {
        echo "error: notebooklm ask failed. See $LOG_FILE" >&2
        exit 1
    }
fi

source "$(dirname "$0")/_journal_common.sh"
journal_append_event "find" "-" "запрос: $(printf "%s" "$QUERY" | head -c 100)"

RAW_JSON_ENV="$RAW_JSON" python3 - <<'PYEOF'
import os
import sys
import json

raw = os.environ.get("RAW_JSON_ENV", "")
try:
    data = json.loads(raw)
except Exception as e:
    print(f"error: parse failed: {e}", file=sys.stderr)
    sys.exit(1)

answer = data.get("answer", "").strip()
refs = data.get("references", [])

print("### Ответ")
print(answer)
print()
if refs:
    print("### Источники")
    for r in refs:
        n = r.get("citation_number")
        cited = (r.get("cited_text") or "").strip()
        cited_one_line = " ".join(cited.split())
        if len(cited_one_line) > 280:
            cited_one_line = cited_one_line[:277] + "…"
        print(f"[{n}] {cited_one_line}")
PYEOF
