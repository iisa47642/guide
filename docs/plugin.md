# Obsidian-плагин guide-commands

Плагин — это UI-фасад движка. Сам логики команд не знает, только запускает agent runtime со ссылкой на нужный SKILL и показывает прогресс/результат. Это сознательное разделение: вся семантика — в `.claude/skills/*/SKILL.md`, плагин — тонкий клиент.

Живёт в `vault-template/.obsidian/plugins/guide-commands/`. Поставляется в собранном виде (`main.js` + `manifest.json`). Для разработки — `npm run build`/`dev`.

## Модули src/

```mermaid
flowchart TB
    Main[main.ts<br/>Plugin lifecycle, settings]
    View[view.ts<br/>Sidebar UI: чат, прогресс]
    Commands[commands.ts<br/>22 GuideCommand: id, prompt builder]
    Factory[session-factory.ts<br/>выбор runtime по provider]
    Claude[runner.ts<br/>ClaudeSession: stream-json]
    Codex[codex-runner.ts<br/>CodexSession: app-server JSON-RPC]
    Types[types.ts<br/>интерфейсы]
    Repo[repo.ts<br/>поиск repoRoot, CLI binaries]
    NLM[nlm.ts<br/>notebooklm CLI wrapper +<br/>чтение/запись nlm.md]

    Main --> View
    Main --> Commands
    Main --> Repo
    Main --> NLM
    View --> Factory
    View --> Commands
    Factory --> Claude
    Factory --> Codex
    Claude --> Types
    Codex --> Types
    Commands --> Types
```

### `main.ts` — entry point
Класс `GuidePlugin extends Plugin`. Отвечает за:

- **Settings.** `provider`, пути к `claude`/`codex`/`notebooklm`, выбор моделей (ranking + smart, отдельно для Claude и Codex), `repoRootOverride`, кэш notebook'ов.
- **Регистрация view.** `GUIDE_VIEW_TYPE` справа в workspace, ribbon icon `sparkles`.
- **Регистрация команд.** Все из `GUIDE_COMMANDS` (см. `commands.ts`) добавляются в Cmd+P.
- **Status bar** с индикатором `Guide: <provider>` / `not configured`.
- **Settings tab** `GuideSettingTab` — выбор provider, моделей, NotebookLM-секция (auth check, refresh кэша notebook'ов, маппинг area → notebook, глобальные стилевые дефолты для подкастов/видео/слайдов).
- **NLM-maintenance loop.** На старте (`onLayoutReady`) и раз в 60 секунд (`registerInterval`) вызывает `bin/nlm-recover.sh`. Если recover находит готовый unfinalized job — открывает Guide-панель и запускает `view.maybeFinalizeReadyNlmJob`.
- **`guideProcessEnv()`** — окружение для child-процессов: расширенный PATH (homebrew + `.local/bin`), `NOTEBOOKLM_BIN`, `CLAUDE_BIN`, `CODEX_BIN`, `GUIDE_PROVIDER`, `SOURCE_RANK_MODEL`.

### `view.ts` — sidebar
`GuideView extends ItemView`. Чат-подобный UI:

- Шапка с названием активной команды, статусом, таймером и кнопкой «Стоп».
- Тёплый action-индикатор «что агент делает сейчас» (Read tool, Bash, Edit, etc).
- Поток сообщений: user, agent text, tool_use, final card.
- Поле ввода для последующих вопросов от агента (`interactive`-режим).
- Local forms для команд, которые требуют структурированного ввода (add-area, learn, atomic, decompose, find, log, mock-interview) — вместо одного промпта плагин ведёт пошаговый wizard.
- Кнопки опций в `pendingQuestion`-режиме (агент задал вопрос с вариантами).
- Финализация NLM-job: при появлении ready+unfinalized job — автоматически открывает view и запускает `/nlm-finalize`.

### `commands.ts` — каталог команд
Массив `GUIDE_COMMANDS: GuideCommand[]`. Каждая команда:

```typescript
{
  id: "guide-quiz",
  name: "Guide: Quiz current note",
  slashCommand: "/quiz",
  icon: "circle-help",
  needsActiveFile: false,
  description: "...",
  buildPrompt: ({ activeFileBasename, activeFilePath }) => `/quiz [[${activeFileBasename}]]`
}
```

`buildPrompt` — функция, превращающая контекст (активный файл, переданные значения формы) в строку команды для агента. Это весь объём плагинного знания о команде. Семантика — в SKILL.md.

### `session-factory.ts`
Фабрика. По `provider` из settings возвращает `ClaudeSession` или `CodexSession`. Обе реализуют общий интерфейс `GuideSession`.

### `runner.ts` — ClaudeSession
Запускает `claude -p --input-format stream-json --output-format stream-json --brief`. Парсит поток stdout как JSON-сообщения: `tool_use`, `text`, `result`, `error`. Промптит через stdin. Поддерживает SendUserMessage для продолжения диалога (после `type: question`).

### `codex-runner.ts` — CodexSession
Запускает `codex app-server --listen stdio://`. Использует JSON-RPC поверх stdio с live thread + turn семантикой. Преобразует события Codex в общий `SessionEvent`. Поддерживает выбор модели (`--model` для разовых вызовов или указание в thread setup).

### `repo.ts`
Утилиты поиска: `resolveRepoRoot(vault)` (vault находится внутри репо или рядом), `locateClaude(override?)`, `locateCodex(override?)`, `locateNotebooklm(override?)`. То же что в bash `_common.sh`, но в TypeScript.

### `nlm.ts`
Обёртка над `notebooklm` CLI и парсер/писатель `vault/00_профиль/nlm.md`:

- `nlmAuthCheck(path)` — проверяет залогинен ли пользователь.
- `nlmListNotebooks(path)` — получает список notebook'ов с titles.
- `nlmLoginSpawn(path, browser)` — запускает интерактивный login в браузере.
- `readAreas(repoRoot)` — список area из `areas.md`.
- `readNlmConfig(repoRoot)` / `writeNlmConfig(repoRoot, cfg)` — маппинг area → notebook + globals (audio_format, slide_format, persona, etc).

Используется Settings tab'ом для рендера маппинга и формы глобальных дефолтов.

## Жизненный цикл команды

```mermaid
sequenceDiagram
    actor U as Пользователь
    participant CP as Cmd+P
    participant Plug as GuidePlugin
    participant View as GuideView
    participant Fact as session-factory
    participant Sess as ClaudeSession / CodexSession
    participant CLI as claude / codex
    participant V as vault/

    U->>CP: "Guide: Quiz"
    CP->>Plug: callback команды
    Plug->>View: activateView()
    Plug->>View: runCommand(cmd)
    View->>View: cmd.buildPrompt({activeFile})
    View->>Fact: createGuideSession(options)
    Fact->>Sess: new ClaudeSession({...})
    Sess->>CLI: spawn process
    CLI->>V: читает SKILL.md, vault/*.md
    CLI-->>Sess: tool_use событие
    Sess-->>View: SessionEvent (показ Read tool)
    CLI->>V: создаёт 40_тесты/*.md
    CLI-->>Sess: type: question (агент спрашивает)
    Sess-->>View: pendingQuestion
    View-->>U: кнопки опций
    U->>View: клик опции
    View->>Sess: sendUserMessage(answer)
    Sess->>CLI: stdin
    CLI-->>Sess: final result JSON
    Sess-->>View: SessionEvent: result
    View-->>U: карточка результата + ссылки на файлы
    Sess->>CLI: terminate
```

После финального результата процесс закрывается. Следующая команда стартует новый процесс — контекст не накапливается. Это by design: каждая команда самостоятельна, состояние читается из vault'а.

## Settings flow

```mermaid
flowchart LR
    Open[Settings → Guide]
    Provider{provider?}
    ClaudeCfg[claude path + models<br/>haiku / sonnet / default]
    CodexCfg[codex path + models<br/>auto + slugs из codex debug models]
    NLM[NotebookLM секция:<br/>auth, refresh notebooks, mapping]
    Save[(plugin data.json)]
    NlmMd[vault/00_профиль/nlm.md]

    Open --> Provider
    Provider -->|claude-code| ClaudeCfg
    Provider -->|codex-cli| CodexCfg
    ClaudeCfg --> Save
    CodexCfg --> Save
    Open --> NLM
    NLM -->|маппинг area→nb, globals| NlmMd
    NLM -->|кэш notebook'ов| Save
```

Главное наблюдение: настройки **разделены** между plugin data (личные для устройства: пути CLI, выбор моделей) и `nlm.md` (часть vault, шарится: маппинг и стилевые дефолты).

## Maintenance: NLM recover loop

Каждую минуту плагин запускает `bin/nlm-recover.sh` синхронно. Это не мешает UI, потому что recover быстрый (читает frontmatter и сверяет с файлами в `_медиа/`). Если recover находит готовый unfinalized job — плагин активирует view и запускает `/nlm-finalize`. Этот цикл переживает закрытие Obsidian: NLM-генерация всё равно завершится на стороне сервиса, файлы скачаются при следующем активном `nlm-recover` (или скрипт можно дёрнуть руками).

## Что плагин НЕ делает

- Не парсит ответы агента сам — только показывает поток событий. Семантика результата приходит финальным JSON.
- Не хранит свою копию vault'а — Obsidian уже даёт API чтения файлов.
- Не управляет процессом NLM-генерации напрямую — это делают bin/-воркеры.
- Не зависит от Claude — Codex CLI работает наравне.

## Разработка

```bash
cd vault-template/.obsidian/plugins/guide-commands
npm install
npm run dev          # watch, пересборка при сохранении
# main.js перезаписывается в текущей папке
```

Для тестирования в реальном Obsidian:

```bash
# из корня репо
bin/install.sh --force
# повторно копирует обновлённый main.js в vault/.obsidian/plugins/guide-commands/
```

В Obsidian: Settings → Community plugins → reload Guide.
