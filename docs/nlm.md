# NotebookLM-интеграция и durable flow

NotebookLM (Google) — внешний сервис, который умеет генерить audio overview, video, slide deck и инфографику по корпусу источников. Движок использует его опционально: без NLM остальные skill'ы работают, NLM-skill'ы при отсутствии конфига выводят понятную ошибку и не падают.

CLI-обёртка: `notebooklm-py` (`pipx install 'notebooklm-py[browser]'`). Сессия живёт в `~/.notebooklm/` неделями.

## Зачем durable flow

Генерация артефакта в NLM занимает 10-30 минут. Запускать это синхронно из плагина или агента нельзя:

- Sandbox агента имеет таймауты и сетевые ограничения.
- UI плагина не может висеть полчаса.
- Если Obsidian закроется или ноут уйдёт в сон — синхронный wait пропадёт впустую.

Решение — **durable jobs**: состояние операции живёт в `vault/70_jobs/*.md`, worker форкается в фон и обновляет vault сам. Если процесс умер — recover при следующем запуске разберётся по факту: что скачано в `_медиа/`, какой статус NLM отдаёт.

## Конфигурация: nlm.md

`vault/00_профиль/nlm.md` содержит:

1. **Таблицу area → notebook_id**.
   ```md
   | area | notebook_id | заметки |
   |---|---|---|
   | `kafka` | 3e2cf952-... | Kafka Definitive Guide + статьи |
   ```
2. **Глобалы в ```yaml-блоке**: `language`, `audience`, `notebook_source_limit`, выбор моделей для рангера и обычных операций (`source_rank_claude_model`, `smart_claude_model` и аналоги для codex), стилевые дефолты per-artifact (audio_format, video_style, slide_length, infographic_orientation, interview_persona).
3. **`notebook_source_limit`** — потолок источников в одном notebook'е (NotebookLM Pro = 300).

Плагин (Settings → NotebookLM) читает/пишет этот файл. Bin/-скрипты читают через `_nlm_common.sh::nlm_get_global` и `nlm_get_notebook_id`.

## Двухступенчатый RAG

NotebookLM сам по себе делает RAG поверх всех своих source'ов. Но если в notebook'е загружено 50+ книг, запрос «расскажи про X» получит слишком широкий контекст. Решение — pre-фильтрация source'ов на стороне самого NLM.

```mermaid
flowchart LR
    Query["/find Что такое реплика"]
    Stage1[Stage 1: select sources]
    Stage2[Stage 2: ask / generate]
    SrcList[notebooklm source list --json<br/>id, title всех источников]
    AskNLM[notebooklm ask --new<br/>'Какие из этих source'ов<br/>релевантны теме?']
    Ids["JSON-массив id"]
    Run[notebooklm ask -s id1 -s id2 ...<br/>или generate -s id1 -s id2 ...]
    Result[Ответ или артефакт]

    Query --> Stage1
    Stage1 --> SrcList
    SrcList --> AskNLM
    AskNLM --> Ids
    Ids --> Stage2
    Stage2 --> Run
    Run --> Result
```

Stage-1 реализован в `bin/_nlm_select_sources.py`. Stage-2 — это уже исходная команда (`/find`, `/podcast`, ...) с `-s` флагами по выбранным id.

Поведение при граничных случаях:
- В notebook'е 0 source'ов — Stage-1 печатает пусто → Stage-2 запускается без `-s` (NLM скажет «корпус пустой» — это уже его дело).
- Source'ов ≤ top_k (default 5) — короткий путь: возвращаем все id без ask-запроса.
- Stage-1 упал по таймауту или парсингу — пусто → Stage-2 fallback на весь notebook.

## Job lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: создаётся при запуске worker'а
    pending --> running: notebooklm generate стартанул
    running --> ready: файл скачан, frontmatter обновлён
    running --> failed: NLM error / timeout / network
    ready --> finalized: агентный nlm-finalize прогнал
    failed --> [*]
    finalized --> [*]
```

Каждый переход — это конкретный write в `vault/70_jobs/<имя>.md` и/или `vault/10_темы/<тема>.md`.

Job-файл выглядит так:

```yaml
---
type: nlm-job
status: ready
artifact_type: slide-deck
topic: "Что такое брокер сообщений"
area: kafka
notebook_id: 3e2cf952-...
created_at: 2026-06-15
started_at: 2026-06-15
finished_at: 2026-06-15
media_path: vault/_медиа/слайды/Что такое брокер сообщений.pdf
artifact_title: "Брокер сообщений: тезисы"
log: /Users/.../slide-deck-Что такое брокер сообщений.log
worker_pid: 69049
finalized: false
---

# NLM job: slide-deck / Что такое брокер сообщений

## Prompt
<стилевой prompt>

## Result
<что ушло, что вернулось, в т.ч. ошибка если есть>
```

Финализированный job (`finalized: true`) больше не трогается. Worker-логи пишутся в `vault/.nlm-logs/<artifact>-<тема>.log` и не комитятся (в gitignore).

## End-to-end flow

```mermaid
sequenceDiagram
    actor U as Пользователь
    participant View as Guide plugin
    participant Agent as Claude / Codex
    participant Bin as bin/nlm-podcast.sh
    participant W as fork-subshell
    participant Sel as _nlm_select_sources.py
    participant NLM as NotebookLM
    participant V as vault/

    U->>View: /podcast [[Раннер]]
    View->>Agent: spawn + prompt
    Agent->>V: проверка темы и nlm.md
    Agent->>Bin: запуск foreground
    Bin->>V: создаёт 70_jobs/<id>.md (pending)
    Bin->>V: тема: nlm_audio_status: pending
    Bin->>W: fork (), detach
    Bin-->>Agent: YAML status ok queued
    Agent-->>View: «запущен в фоне»
    View-->>U: ack
    Note over W: фон, может жить дольше Obsidian
    W->>Sel: select sources stage-1
    Sel->>NLM: source list --json
    Sel->>NLM: ask --new "релевантные?"
    NLM-->>Sel: JSON ids
    W->>NLM: generate audio --wait --timeout 1800 -s id1 ...
    Note over W,NLM: 10-30 минут
    NLM-->>W: готово
    W->>NLM: download audio
    W->>V: mp3 в _медиа/аудио/
    W->>V: тема: nlm_audio_status: ready + секция ## Аудио (NLM)
    W->>V: 70_jobs job: status ready, finalized false
    Note over View: интервальный nlm-recover.sh видит ready+unfinalized
    View->>Agent: /nlm-finalize <job>
    Agent->>V: улучшает секцию темы (ключевые тезисы из аудио)
    Agent->>V: job: finalized true
    Agent-->>View: финальная карточка
    View-->>U: уведомление о готовности
```

## Recover как идемпотентный sync

`bin/nlm-recover.sh` — это safety net. Запускается:
- Плагином автоматически на старте и раз в минуту.
- Вручную: `bin/nlm-recover.sh "<тема>"` или из Cmd+P: `Guide: Recover NLM media`.

Что делает:
1. Сканирует темы (или одну, если передана).
2. Для каждой проверяет: есть ли файл в `_медиа/<тип>/<тема>.<ext>` для каждого artifact_type.
3. Если файл есть, а во фронтматтере нет `nlm_<тип>_status: ready` — выставляет, пишет `_path`, `_generated_at`.
4. Если в заметке темы ещё нет секции `## Аудио (NLM)` / `## Видео (NLM)` — добавляет с embed.
5. Парсит worker-log (если есть) — вытаскивает `artifact_title`, пишет в job.
6. Если job существует и файл скачан — выставляет job.status=ready.

Recover **не** делает: не скачивает файлы (это работа worker'а), не зовёт NLM API, не финализирует. Только сверка vault'а с фактическими файлами.

## Финализация

`/nlm-finalize` — короткая агентная задача, которую плагин запускает автоматически при появлении ready+unfinalized job. Что она делает:

1. Читает job-frontmatter, заметку темы, путь к артефакту.
2. (Опционально) Запрашивает контент артефакта — например, для аудио это может быть текстовая транскрипция через NLM.
3. Аккуратно улучшает NLM-секцию заметки темы: добавляет 3-5 ключевых тезисов, важные edge-cases из артефакта.
4. Обновляет frontmatter темы (например, проставляет `_listened: false`).
5. Помечает job `finalized: true`.

Это последний шаг: после него job больше никто не трогает.

## Обработка ошибок

| Случай | Что происходит |
|---|---|
| Нет `notebooklm` CLI | `nlm_require` exit 127 с инструкцией установки |
| `nlm.md` не существует | Тот же exit 1 с инструкцией скопировать template |
| Нет notebook_id для area | Worker отказывает с понятным сообщением, job не создаётся |
| Stage-1 selector упал | Пустой stdout, Stage-2 идёт без `-s` (по всему notebook'у) |
| `notebooklm generate --wait` timeout (default 1800s) | Worker помечает job `status: failed`. NLM на своей стороне может всё-таки досчитать, тогда recover при следующем запуске подберёт файл и job можно переоформить вручную |
| `notebooklm download` ошибка | job: failed, файла нет |
| Worker умер посреди работы | recover видит pending+job без файла → оставляет как есть. Можно перезапустить генерацию |

## Логи

`vault/.nlm-logs/<тип>-<тема>.log` — полный stdout/stderr worker-запуска. Включает:
- `nlm_select_sources` prompt + raw JSON ответ
- `notebooklm generate` события (создание задачи, progress, task_id)
- `notebooklm download` исход
- Парсинг ошибки если была

Логи не комитятся (`.gitignore`), помогают диагностировать. Открываются прямо в Obsidian.

## Лимиты

- ~50 запросов в день на аккаунт NotebookLM.
- 300 источников на notebook (Plus).
- Audio/video генерация 10-30 минут (`--wait --timeout 1800` в worker'ах).

Эти лимиты движок сам не контролирует — выходит за пределы, NLM отвечает 429 / error, worker помечает job failed.
