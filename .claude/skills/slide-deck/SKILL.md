---
name: slide-deck
description: Запускает генерацию slide deck (PDF) по теме через NotebookLM. Долгая операция (10-30 минут), фон. Twin для podcast и video. Embed PDF в заметку темы как нативный viewer Obsidian.
---

# Skill: slide-deck

## Когда применять

- `/slide-deck [[тема]]` — явная команда.
- «Сделай слайды по X», «нужна презентация по теме Y», «cheat-sheet перед собесом по X».
- Универсально для тем где нужен визуальный summary, не только под собес.

**НЕ применяй автоматически** из других skills.

## Вход

Wiki-ссылка `[[тема]]`. Если не передана — спроси через interactive question marker.

## Что делаешь

1. **Запусти `bin/nlm-slide-deck.sh "<тема>"` в foreground** через Bash tool. Никаких `nohup`, никаких `&`, никаких pre-проверок nlm.md / notebook_id / frontmatter — скрипт делает это сам синхронно перед fork'ом.
2. **Прочитай stdout скрипта.** Это YAML. Возможные status'ы:
   - `ok` (`state: queued`) — валидация прошла, NLM-генерация поехала в фоне. Шаблон ниже.
   - `error` — валидация упала. Покажи `message` пользователю как есть.
   - `already_running` — у темы уже `nlm_slide_status: pending`. Покажи `message`.
3. **Если stdout пустой и exit code не 0** — короткое сообщение «не удалось запустить, проверь log_file» + stderr.

## Важно

- **Скрипт сам форкается.** Bash tool вернётся быстро. Не оборачивай в `nohup`.
- **YAML — единственный источник правды.** Не сочиняй статусы.
- **Не дёргай NLM напрямую.** Только через `bin/nlm-slide-deck.sh`.
- **Не повторяй запуск** при `already_running`.
- **Стиль и язык — из `nlm.md`.** Никаких "interview prep" в коде.
- **Не показывай raw stderr / network trace.** Если в YAML `error` — только `message`.

## Headless дефолты

В headless (`bin/slide-deck.sh`) — то же поведение без interactive question.

## Шаблон ответа при `status: ok`

```
🎞️ Запустил генерацию слайдов по [[<тема>]] в фоне.

Это займёт 10-30 минут. Когда будет готово:
- pdf в vault/_медиа/слайды/<тема>.pdf
- секция «## Слайды (NLM)» в заметке темы с встроенным PDF-вьювером
- nlm_slide_status: ready во frontmatter

Лог: vault/.nlm-logs/slide-deck-<тема>.log
```

## Шаблон ответа при `status: error` или `already_running`

Отдай пользователю `message` из YAML напрямую.

## Выход

Structured stdout как описано выше.
