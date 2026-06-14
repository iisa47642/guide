# guide — документация

Подробное описание компонентов движка персональной базы знаний на Obsidian + AI-агент.

Эта папка дополняет корневой [`README.md`](../README.md) (юзер-фасад: что такое и зачем) и [`CLAUDE.md`](../CLAUDE.md) (инварианты для агента). Здесь — внутренняя архитектура, какие куски за что отвечают и как они общаются.

## Карта документов

| Файл | О чём |
|---|---|
| [architecture.md](./architecture.md) | Общая модель: vault как единственное состояние, потоки данных, runtime-провайдеры. С диаграммами. |
| [skills.md](./skills.md) | Все 22 skills: что делает каждый, какие у него входы/выходы, граф зависимостей. |
| [bin.md](./bin.md) | Все bash-скрипты и python-утилиты в `bin/`. Headless mode, NLM-workers, общие хелперы. |
| [plugin.md](./plugin.md) | Obsidian-плагин `guide-commands`: модули, runtime-сессии, маппинг areas → notebook'и. |
| [nlm.md](./nlm.md) | Durable flow для долгих NLM-артефактов: worker → recover → finalize. |

## Уровни понимания

Если хочется быстро понять архитектуру — читать в порядке: `architecture` → `skills` → `nlm`.

Если хочется править код — `bin` + `plugin` после общей картины.

## Главная идея в одной диаграмме

```mermaid
flowchart LR
    User([Пользователь])
    Obsidian[Obsidian + Guide plugin]
    Runtime[Agent runtime<br/>Claude Code / Codex]
    Vault[(vault/<br/>markdown-файлы<br/>единственное состояние)]
    NLM[(NotebookLM<br/>опционально)]

    User -->|Cmd+P команды| Obsidian
    Obsidian -->|spawn| Runtime
    Runtime -->|читает SKILL.md| Engine[CLAUDE.md + skills]
    Runtime <-->|читает / пишет| Vault
    Runtime -.->|запускает bin/-скрипты| Workers[bin/nlm-*.sh]
    Workers <-->|generate, download| NLM
    Workers -->|обновляет .md| Vault
    Vault -->|рендерится| Obsidian
    Obsidian --> User
```

**Ключевая инверсия:** агент не «помнит» состояние, оно всё в `vault/*.md`. Перезапустил агент — продолжил с того же места, потому что состояние не в памяти процесса, а в файлах.
