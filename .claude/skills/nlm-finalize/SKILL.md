---
name: nlm-finalize
description: Финализирует готовый durable NLM job после генерации медиа: аккуратно улучшает NLM-секцию темы, обновляет frontmatter и помечает job finalized=true.
---

# Skill: nlm-finalize

## Когда применять

- `/nlm-finalize vault/70_jobs/<job>.md`
- `/nlm-finalize` без аргумента: взять самый старый job из `vault/70_jobs/*.md`, где `status: ready` и `finalized: false`.
- Автозапуск из Obsidian-плагина после `nlm-recover`.

## Задача

Это короткая агентная финализация после долгого локального NLM-worker-а.

Worker уже сделал тяжёлую часть:
- создал медиа в `vault/_медиа/...`
- выставил frontmatter темы
- добавил базовую секцию `## Аудио (NLM)` / `## Видео (NLM)` / `## Слайды (NLM)` / `## Инфографика (NLM)`
- создал job в `vault/70_jobs/`

Твоя задача: довести заметку как агент, не запускать NLM заново.

## Алгоритм

1. Найди job:
   - если путь передан, используй его
   - иначе выбери самый старый `vault/70_jobs/*.md` с `status: ready` и `finalized: false`
2. Прочитай frontmatter job:
   - `artifact_type`
   - `topic`
   - `media_path`
   - `artifact_title`
   - `log`
3. Прочитай `vault/10_темы/<topic>.md`.
4. Убедись, что `media_path` существует и frontmatter темы не `failed`.
5. Обнови соответствующую NLM-секцию в теме:
   - сохрани embed `![[<media_path>]]`
   - сохрани дату и `artifact_title`
   - добавь 2-4 коротких пункта «Фокус при просмотре/прослушивании» на основе самой темы, уровней L1-L5 и prompt из job
   - не выдумывай факты о содержании самого видео/аудио, если нет transcript
6. Добавь или сохрани checklist-поле:
   - audio: `- Прослушано: ☐`
   - video: `- Просмотрено: ☐`
   - slides/infographic: `- Разобрано: ☐`
7. В job выставь:
   - `finalized: true`
   - `finalized_at: <YYYY-MM-DD>`
8. В `## Result` job напиши одну строку: `Finalized: [[10_темы/<topic>]]`.

## Важно

- Не запускай `notebooklm`.
- Не скачивай медиа.
- Не меняй unrelated секции темы.
- Не превращай секцию в длинный конспект. Это entry point к медиа, а не пересказ медиа.
- Если job уже `finalized: true`, верни `status: ok` без изменений.
- Если готовых jobs нет, верни `status: ok`, message: `Нет готовых NLM jobs для финализации`.

## Формат финального ответа

В interactive-режиме верни один JSON:

```json
{
  "status": "ok",
  "command": "nlm-finalize",
  "updated": [
    "vault/10_темы/<topic>.md",
    "vault/70_jobs/<job>.md"
  ],
  "message": "NLM job финализирован: <artifact_type> для [[<topic>]]"
}
```

При ошибке:

```json
{
  "status": "error",
  "command": "nlm-finalize",
  "message": "<коротко что не так>"
}
```
