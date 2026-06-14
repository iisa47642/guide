# Архитектура

## Главный принцип: vault это state

Движок не хранит состояние в БД, кеше, JSON-индексе или памяти процесса. **Всё состояние — это markdown-файлы в `vault/`**. Это значит:

- Перезапуск Obsidian, агента, ноутбука — ничего не теряет.
- Версионирование через git (для своего vault, не для template).
- Просмотр и правка любым инструментом, не только агентом.
- Граф связей в Obsidian строится сам по `[[вики-ссылкам]]` и YAML-полям через Dataview.

Если что-то нужно «запомнить между сессиями» — это пишется в `.md`-файл. Никаких других опций.

## Три уровня системы

```mermaid
flowchart TB
    subgraph L1[Уровень 1 — Vault]
        Vault[vault/<br/>markdown-файлы<br/>профиль, темы, журнал, jobs]
    end

    subgraph L2[Уровень 2 — Engine]
        Claude[CLAUDE.md<br/>инварианты]
        Skills[.claude/skills/*/SKILL.md<br/>инструкции по командам]
    end

    subgraph L3[Уровень 3 — Runtime]
        Agent[Claude Code / Codex CLI]
        Bin[bin/*.sh<br/>bash-обёртки]
        Plugin[Obsidian plugin<br/>guide-commands]
    end

    Plugin -->|spawn process| Agent
    Bin -->|claude --print| Agent
    Agent -->|читает| Claude
    Agent -->|читает по нужде| Skills
    Agent <-->|читает / пишет| Vault
```

- **Vault** — портативный, приватный, в `.gitignore` своего форка. Содержимое уникально для пользователя.
- **Engine** — переносимый, общий. `CLAUDE.md` + `.claude/skills/`. Один и тот же engine может работать с разными vault'ами.
- **Runtime** — взаимозаменяемый. Команды через плагин запускают Claude Code или Codex CLI; bin/-скрипты через `claude --print` запускают headless-режим. Vault и engine от выбора runtime не зависят.

## Структура vault

```
vault/
├── 00_профиль/                    # Кто пользователь, какие области, NLM-конфиг
│   ├── profile.md                 # Цели, роль, primary_language, стек
│   ├── areas.md                   # Список областей знаний + цвета графа
│   └── nlm.md                     # area → notebook_id + глобалы NLM (опционально)
├── 10_темы/<тема>.md              # Атомарные темы со всеми уровнями L1-L5
├── 20_пути/<имя>.md               # Маршруты обучения по областям
├── 30_проекты/<имя>/README.md     # Мини-проекты
├── 40_тесты/
│   ├── YYYY-MM-DD-<slug>.md       # Тесты по темам
│   └── решения/<slug>.<ext>       # Заготовки решений на языке профиля
├── 60_журнал/YYYY-MM-DD.md        # Дневные события: grade, review, NLM, log
├── 70_jobs/*.md                   # Durable jobs для долгих NLM-операций
├── _дашборды/*.md                 # Dataview-дашборды
├── _медиа/                        # NLM-артефакты
│   ├── аудио/<тема>.mp3
│   ├── видео/<тема>.mp4
│   ├── слайды/<тема>.pdf
│   └── инфографика/<тема>.png
└── .nlm-logs/*.log                # Dev-логи NLM-запросов (в gitignore)
```

Каждая тема — это **одна заметка**, содержащая все 5 уровней внутри. Уровни L1-L5 (определение → механика → edge-cases → внутреннее устройство → продакшн-опыт) объективны и одинаковы для любой темы. Прогресс пользователя по теме фиксируется YAML-полями во фронтматтере.

## Поток данных: типовая команда

```mermaid
sequenceDiagram
    actor U as Пользователь
    participant Plugin as Guide plugin
    participant Runtime as claude / codex
    participant Skill as SKILL.md
    participant Vault as vault/*.md
    U->>Plugin: Cmd+P → Guide: Quiz
    Plugin->>Runtime: spawn + prompt /quiz [[тема]]
    Runtime->>Vault: читает 00_профиль/, нужную тему
    Runtime->>Skill: читает .claude/skills/quiz/SKILL.md
    Runtime->>Vault: создаёт 40_тесты/YYYY-MM-DD-<slug>.md
    Runtime->>Vault: создаёт 40_тесты/решения/<slug>.kt
    Runtime-->>Plugin: финальный JSON с путями и решением
    Plugin-->>U: карточка результата + ссылки на файлы
```

Ключевое: агент **не помнит контекст между командами** в Obsidian-плагине. Каждая команда — новая short-lived сессия. Контекст пересобирается из `vault/00_профиль/` и читаемых на лету заметок.

## Runtime-провайдеры

Один движок (CLAUDE.md + skills) умеет работать через два разных AI-провайдера.

```mermaid
flowchart LR
    Plugin[guide-commands plugin]
    Factory[session-factory.ts]
    Claude[ClaudeSession<br/>runner.ts]
    Codex[CodexSession<br/>codex-runner.ts]
    CC[claude --print<br/>stream-json]
    CX[codex app-server<br/>JSON-RPC stdio]

    Plugin -->|GuideSessionOptions| Factory
    Factory -->|provider=claude-code| Claude
    Factory -->|provider=codex-cli| Codex
    Claude --> CC
    Codex --> CX
```

В Settings → Guide выбирается provider. Vault и SKILL.md не различаются. Различия:

- **Claude Code**: `claude -p --input-format stream-json --output-format stream-json --brief`. События stdout парсятся как поток JSON-сообщений (tool_use, text, result).
- **Codex CLI**: `codex app-server --listen stdio://`, JSON-RPC поверх stdio. Поддерживает live thread + turn, выбор модели через `codex debug models`.

В bin/-скриптах (headless-режим вне плагина) используется только Claude через `claude --print --append-system-prompt` (см. `bin/_common.sh`).

## Headless vs Interactive

Engine знает два режима работы:

| | Headless | Interactive |
|---|---|---|
| Кто запускает | `bin/<команда>.sh` | Obsidian-плагин |
| Provider | claude --print (один round-trip) | claude stream-json или codex app-server (live thread) |
| Skill-инструктаж | `.claude/skills/headless/SKILL.md` | `.claude/skills/interactive/SKILL.md` |
| Интерактив | Запрещён, агент принимает дефолты | Разрешён через JSON-маркер `type: question` |
| Выход | YAML-блок на stdout | Финальный JSON с карточкой результата |
| Назначение | Внешние интеграции, NLM-workers | Основной UX в Obsidian |

Когда агент в `interactive`-режиме упирается в выбор, он печатает JSON-маркер, плагин рендерит кнопки, пользователь нажимает, ответ возвращается агенту — и сессия продолжается без перезапуска.

## Что строится поверх vault'а

`_дашборды/` это просто `.md`-файлы с Dataview-запросами. Они показывают актуальное состояние vault'а в Obsidian: что просрочено, что в работе, какие медиа готовы. Никакой внешней БД для этого не нужно — Dataview сканирует frontmatter всех `.md` и собирает таблицы на лету.

Граф Obsidian раскрашивает узлы по полю `area` из фронтматтера, цвета берутся из `vault/.obsidian/graph.json` (генерируется по `areas.md`).

## Что НЕ делает движок

- Не строит свой UI вне Obsidian.
- Не использует sqlite/JSON/Redis для индексации vault'а — этого хватает grep/Dataview.
- Не оптимизирует структуру vault'а на лету (она зафиксирована).
- Не выдумывает контент для пустых тем (лучше `TODO: уточнить`).
- Не зашивает в skills имена конкретных областей, языков, технологий — всё через профиль.
- Не управляет NotebookLM-источниками автоматически. Пользователь сам решает что заливать.
