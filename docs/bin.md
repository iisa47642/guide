# bin/ — bash-обёртки и утилиты

Папка `bin/` это «всё что не агент». Headless-вызовы Claude для команд из Shell Commands, NLM-воркеры с durable flow, общие хелперы и setup-скрипт.

## Карта файлов

```mermaid
flowchart TB
    subgraph helpers[Общие хелперы]
        Common[_common.sh<br/>headless wrapper]
        NLMCommon[_nlm_common.sh<br/>NLM utils]
        JCommon[_journal_common.sh<br/>журнал]
        Select[_nlm_select_sources.py<br/>Stage-1 RAG]
    end

    subgraph headless[Headless-обёртки<br/>один claude --print round-trip]
        H1[today.sh]
        H2[log.sh]
        H3[quiz.sh]
        H4[grade.sh]
        H5[learn.sh]
        H6[atomic.sh]
        H7[review.sh]
        H8[project.sh]
        H9[reset.sh]
        H10[add-area.sh]
        H11[journal.sh]
        H12[podcast.sh / video.sh /<br/>slide-deck.sh / infographic.sh /<br/>find.sh / mock-interview.sh<br/>тонкие обёртки над workers]
    end

    subgraph workers[NLM-воркеры<br/>durable, фоновые]
        W1[nlm-podcast.sh]
        W2[nlm-video.sh]
        W3[nlm-slide-deck.sh]
        W4[nlm-infographic.sh]
        W5[nlm-find.sh]
        W6[nlm-mock-interview.sh]
        W7[nlm-library-query.sh]
        W8[nlm-recover.sh]
    end

    Setup[install.sh]

    H1 --> Common
    H2 --> Common
    H3 --> Common
    H12 --> workers
    workers --> NLMCommon
    NLMCommon --> Select
    workers --> JCommon
```

## Общие хелперы

### `_common.sh`
Базовая инфраструктура headless-вызовов Claude.

- `locate_claude()` — ищет CLI в `$CLAUDE_BIN`, `$PATH`, `/opt/homebrew/bin`, `~/.claude/local`, `~/.npm-global/bin`, `~/.volta/bin`. GUI-приложения на macOS не наследуют PATH из `.zshrc`, поэтому fallback на типовые пути критичен.
- `require_claude` / `require_headless_skill` / `require_vault` — fail-fast проверки.
- `claude_headless` — запускает `claude --print --permission-mode acceptEdits --append-system-prompt $(cat .claude/skills/headless/SKILL.md) "$prompt"`.
- `run_command "/quiz" "$@"` — универсальный entrypoint, склеивает аргументы в один промпт.

Каждый из headless-скриптов внизу делает 2 строки:
```bash
source "$(dirname "$0")/_common.sh"
run_command "/<команда>" "$@"
```

### `_nlm_common.sh`
Инфраструктура для всех `nlm-*.sh`:

- `nlm_locate_cli()` / `nlm_require` — поиск `notebooklm` CLI, проверка `nlm.md`.
- `nlm_get_global "key"` — чтение поля из ```yaml-блока в `nlm.md`.
- `nlm_get_notebook_id "area"` — резолв area → notebook_id из таблицы `nlm.md`.
- `nlm_extract_yaml_field "file" "field"` — читает поле из frontmatter заметки.
- `nlm_set_frontmatter_field "file" "field" "value"` — добавляет или обновляет поле.
- `nlm_select_sources "notebook_id" "topic" "operation" "log_file"` — Stage-1 RAG: спрашивает сам NotebookLM, какие из его source'ов релевантны теме, печатает source_id'шники на stdout. Пустой stdout = caller fallback'ит на «весь notebook без `-s` флагов».
- `nlm_mark_job_failed` / `nlm_artifact_error_yaml` — стандартные failure paths для durable jobs.

### `_journal_common.sh`
`journal_append_event "<тип>" "<тема>" "<описание>"` — дописывает событие в `vault/60_журнал/YYYY-MM-DD.md`. Создаёт файл с YAML-шапкой, если его ещё нет.

### `_nlm_select_sources.py`
Stage-1 ранкер для NLM-генераций. Реализует двухступенчатый RAG:

```
notebooklm source list --json
    → (id, title) каждого source'а в notebook'е
        → notebooklm ask --new "вот тема X, какие из этих source'ов релевантны?"
            → NLM возвращает JSON-массив id
                → печатаем id на stdout
```

Caller (любой `nlm-*.sh`) собирает stdout в `NLM_SELECTED_SOURCES` и подставляет в `notebooklm generate -s <id> -s <id> ...`. Если sources ≤ top_k — короткий путь без LLM-вызова, возвращаем все. Если selector упал или вернул пусто — caller продолжает без `-s`, NLM работает по всему notebook'у.

Конфиг через env: `NLM_SELECT_TOP_K`, `NLM_SELECT_TIMEOUT_ASK`.

## Headless-обёртки

Все они идентичны по структуре. Их назначение — дать «один скрипт = одна команда» для запуска из Shell Commands plugin или из Cmd+P напрямую, без долгой live-сессии плагина.

| Скрипт | Команда |
|---|---|
| `today.sh` | `/today` |
| `log.sh "<текст>"` | `/log <текст>` |
| `quiz.sh "<тема>"` | `/quiz [[<тема>]]` |
| `grade.sh ["<тест>"]` | `/grade [[<тест>]]` |
| `learn.sh "<area>"` | `/learn [[<area>]]` |
| `atomic.sh "<тема>"` | `/atomic-note <тема>` |
| `review.sh "<тема>"` | `/review [[<тема>]]` (ограничено: нужен интерактив) |
| `project.sh` | `/project` |
| `reset.sh [args]` | `/reset` |
| `add-area.sh args` | `/add-area` |
| `journal.sh` | helper для журнала |

Каждый скрипт получает `--print`-результат как YAML-блок: `status`, `message`, `created` (пути новых файлов), `decisions`, `warnings`, `next_action`. Skill `headless` обеспечивает этот формат.

## NLM-воркеры

Тонкие headless-обёртки (`podcast.sh`, `video.sh`, ...) внутри запускают агент с командой `/podcast [[тема]]`, который читает `nlm.md`, делает валидации и в свою очередь forks `bin/nlm-<тип>.sh` в фон. Это и есть durable worker.

Подробнее: [nlm.md](./nlm.md). Здесь короткий конспект.

### `nlm-podcast.sh` / `nlm-video.sh` / `nlm-slide-deck.sh` / `nlm-infographic.sh`
Долгие генерации. Стандартный flow:

1. Создаёт job в `vault/70_jobs/YYYYMMDD-HHMMSS-<тип>-...md` со `status: pending`.
2. `nlm_select_sources` Stage-1 → массив source_id.
3. `notebooklm generate <тип> --wait --timeout 1800 -s <id> -s <id> ...` (30-минутное окно).
4. `notebooklm download <тип>` → файл в `vault/_медиа/<тип>/<тема>.<ext>`.
5. Обновляет frontmatter темы: `nlm_<тип>_status: ready`, `_path`, `_generated_at`.
6. Дописывает в заметку темы секцию `## Аудио (NLM)` / `## Видео (NLM)` / etc с embed-плеером.
7. Помечает job `status: ready, finalized: false` → ждёт агентной финализации.

### `nlm-find.sh`
Синхронный grounded chat. Stage-1 ранкер → `notebooklm ask --json --new --yes -n <nb> -s <id> ...` → парсинг ответа и references → markdown с цитатами.

### `nlm-mock-interview.sh`
Многоходовая live-сессия. Live persona-driven диалог через NotebookLM. Используется skill'ом `mock-interview` плагина.

### `nlm-library-query.sh`
Отдельная утилита: спрашивает NLM «какие источники релевантны теме?», возвращает markdown bullet-list. Используется skill'ом `resources`, **не** для отсечения генерации. Это другая ветка.

### `nlm-recover.sh`
Идемпотентный синхронизатор. Сканирует темы, сверяет файлы в `_медиа/` с frontmatter'ом, восстанавливает поля и секции по факту. Запускается Obsidian-плагином на старте и раз в минуту, плюс может вызываться вручную.

## install.sh

Setup-скрипт. Проверяет окружение и инициализирует vault/плагин.

```mermaid
flowchart LR
    Start([запуск install.sh])
    Check{зависимости в PATH?}
    Vault{vault/ есть?}
    Plugin{плагин стоит?}
    Chmod[chmod +x bin/*.sh]
    Done([вывод чек-листа<br/>что осталось руками])

    Start --> Check
    Check -->|claude / codex / notebooklm / python3| Vault
    Vault -->|нет → cp -R vault-template| Plugin
    Vault -->|есть → skip| Plugin
    Plugin -->|нет → копировать из template| Chmod
    Plugin -->|есть, без --force → skip| Chmod
    Chmod --> Done
```

Опции:
- `--force` — переустановить плагин даже если уже стоит (для обновления после `npm run build`).
- `--help` — usage.

Идемпотентно: повторный запуск ничего не ломает. Печатает чек-лист для ручных шагов в Obsidian (включить Dataview, включить Guide, выбрать provider, заполнить профиль).

## Кто кого вызывает

```mermaid
flowchart LR
    User([Пользователь])
    Shell[Shell Commands plugin<br/>или прямой CLI]
    PluginUI[Guide plugin sidebar]

    User -->|Cmd+P / hotkey| Shell
    User -->|Cmd+P 'Guide:'| PluginUI

    subgraph BinHeadless[bin/-headless обёртки]
        Q[quiz.sh, grade.sh,<br/>learn.sh, today.sh, ...]
    end
    subgraph BinWorkers[bin/-NLM воркеры]
        W[nlm-podcast.sh,<br/>nlm-video.sh,<br/>nlm-recover.sh, ...]
    end

    Shell --> Q
    Q -->|claude --print| Agent[Claude Code CLI]
    Agent -->|/podcast → forks worker| W
    PluginUI -->|stream-json или JSON-RPC| Agent
    PluginUI -->|spawnSync nlm-recover.sh<br/>каждую минуту| W
    W <-->|notebooklm generate/download| NLM[(NotebookLM)]
    W -->|пишет .md / .mp3 / .pdf| Vault[(vault/)]
    Agent -->|читает / пишет| Vault
```

Логика: bin/-скрипты это публичный CLI движка. Плагин знает про них и зовёт где нужно (recover, finalize), но в основном пускает Agent runtime, который сам берёт инициативу.
