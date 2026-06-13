#!/usr/bin/env bash
# Review интерактивный по своей природе (один вопрос — один ответ).
# В headless режиме невозможен. Скрипт выводит понятную ошибку.
# Использование:
#   bin/review.sh "Бинарный поиск"   # вернёт error и предложит /quiz

cat <<EOF
---
status: error
command: review
message: "review требует интерактивного диалога. Используй bin/quiz.sh \"$1\" для headless проверки, или открой Claude Code напрямую для интерактивного review."
next_action: "bin/quiz.sh \"$1\""
---
EOF
exit 0
