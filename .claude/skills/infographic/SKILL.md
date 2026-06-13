---
name: infographic
description: Запускает генерацию инфографики (PNG one-pager) по теме через NotebookLM. Долгая операция (10-30 минут), фон. Embed PNG в заметку темы.
---

# Skill: infographic

## Когда применять

- `/infographic [[тема]]` — явная команда.
- «Сделай инфографику по X», «нужен one-pager по теме Y», «визуальный summary темы».
- Универсально, не только для собесов.

**НЕ применяй автоматически** из других skills.

## Вход

Wiki-ссылка `[[тема]]`. Если не передана — спроси через interactive question marker.

## Что делаешь

1. **Запусти `bin/nlm-infographic.sh "<тема>"` в foreground** через Bash tool. Никаких `nohup`, никаких `&`, никаких pre-проверок nlm.md / notebook_id / frontmatter — скрипт делает это сам синхронно перед fork'ом.
2. **Прочитай stdout скрипта.** Это YAML. Возможные status'ы:
   - `ok` (`state: queued`) — валидация прошла, NLM-генерация поехала в фоне. Шаблон ниже.
   - `error` — валидация упала. Покажи `message` пользователю как есть.
   - `already_running` — у темы уже `nlm_infographic_status: pending`. Покажи `message`.
3. **Если stdout пустой и exit code не 0** — короткое сообщение «не удалось запустить, проверь log_file» + stderr.

## Важно

- **Скрипт сам форкается.** Bash tool вернётся быстро. Не оборачивай в `nohup`.
- **YAML — единственный источник правды.** Не сочиняй статусы.
- **Не дёргай NLM напрямую.** Только через `bin/nlm-infographic.sh`.
- **Не повторяй запуск** при `already_running`.
- **Стиль и язык — из `nlm.md`.** Никаких "SDI" в коде.
- **Не показывай raw stderr / network trace.** Если в YAML `error` — только `message`.

## Headless дефолты

В headless (`bin/infographic.sh`) — то же поведение без interactive question.

## Шаблон ответа при `status: ok`

```
🖼️ Запустил генерацию инфографики по [[<тема>]] в фоне.

Это займёт 10-30 минут. Когда будет готово:
- png в vault/_медиа/инфографика/<тема>.png
- секция «## Инфографика (NLM)» в заметке темы с inline-изображением
- nlm_infographic_status: ready во frontmatter

Лог: vault/.nlm-logs/infographic-<тема>.log
```

## Шаблон ответа при `status: error` или `already_running`

Отдай пользователю `message` из YAML напрямую.

## Выход

Structured stdout как описано выше.
