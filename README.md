# guide — движок персональной базы знаний на Obsidian + AI-агент

Локальный движок самообучения. Вместо «приложения» — папка markdown-файлов: профиль, темы, прогресс, тесты, решения. Состояние обновляет агент (Claude Code или OpenAI Codex CLI), визуализирует Obsidian (граф, дашборды).

Движок (`.claude/skills/` + `CLAUDE.md`) универсальный — не привязан к конкретному пользователю, языку, домену. Персонализация целиком в `vault/00_профиль/` (профиль, области, языки). Vault приватный, в `.gitignore`.

## Что внутри

```
.
├── CLAUDE.md            # инварианты движка и протокол сессии
├── .claude/skills/      # skills: decompose, atomic-note, review, quiz, grade, resources, project, reset, add-area, learn, log, today, headless, interactive + NLM
├── bin/                 # bash-обёртки для запуска из Obsidian: учебный цикл + NLM-артефакты
├── vault-template/      # переносимый скелет vault со стартовыми файлами + .obsidian/plugins/guide-commands
└── vault/               # твой приватный vault, в .gitignore
```

Структура vault:

```
vault/
├── 00_профиль/
│   ├── profile.md       # кто ты, цели, стек, primary_language
│   ├── areas.md         # твои области знаний + раскраска
│   ├── nlm.md           # опционально: маппинг area → NotebookLM notebook_id + стилевые дефолты
│   └── nlm-sources.md   # реестр источников NotebookLM по областям
├── 10_темы/             # атомарные темы
├── 20_пути/             # маршруты обучения
├── 30_проекты/          # мини-проекты
├── 40_тесты/            # тесты + решения
│   └── решения/         # .kt/.py/.go/etc заготовки для IDE
├── 60_журнал/           # дневные события: grade/review/NLM/log
├── 70_jobs/             # durable jobs для долгих NLM-артефактов
├── _дашборды/           # Dataview-дашборды
└── _медиа/              # NLM-артефакты (аудио, видео, слайды, инфографика), embed в заметках темы
```

## Архитектура

Vault — единственное состояние. Всё остальное (плагин, agent runtime, скрипты, NLM) работает поверх него.

```mermaid
flowchart TB
    User([Пользователь])
    subgraph obs[Obsidian]
        Plugin[Guide plugin sidebar]
        VaultUI[Граф / заметки / Dataview]
    end
    Agent[Claude Code или Codex CLI]
    Skills[.claude/skills/*<br/>SKILL.md]
    CLAUDE[CLAUDE.md инварианты]
    subgraph vault[vault/ — единственное состояние]
        Profile[00_профиль/]
        Topics[10_темы/]
        Tests[40_тесты/]
        Journal[60_журнал/]
        Jobs[70_jobs/]
        Media[_медиа/]
    end
    subgraph bin[bin/*.sh long-running workers]
        Podcast[nlm-podcast.sh]
        Video[nlm-video.sh]
        Slide[nlm-slide-deck.sh]
        Info[nlm-infographic.sh]
        Recover[nlm-recover.sh]
    end
    NLM[(NotebookLM<br/>Google)]

    User -->|кликает команды| Plugin
    Plugin -->|spawn stream-json| Agent
    Agent -->|читает| CLAUDE
    Agent -->|читает SKILL по команде| Skills
    Agent -->|читает / пишет .md| vault
    Agent -->|синхронно запускает| bin
    bin -->|долго: 10-30 мин| NLM
    NLM -->|mp3 / mp4 / pdf / png| bin
    bin -->|обновляет frontmatter и секции| vault
    vault -->|рендерится| VaultUI
    VaultUI --> User
    Plugin -->|интервал| Recover
    Recover --> vault
```

Ключевые роли:

- **Vault** — markdown-файлы. Профиль, темы, тесты, журнал. Граф связей через `[[вики-ссылки]]`. Никакой другой БД нет.
- **`CLAUDE.md` + skills** — переносимый движок: инварианты протокола сессии и инструкция «что делать на каждую команду».
- **Guide plugin** — sidebar в Obsidian, который вызывает agent runtime и показывает прогресс. Сам логики не знает, всё в skills.
- **Agent runtime** (Claude Code или Codex CLI) — читает SKILL.md, читает/пишет vault, возвращает структурированный JSON-результат.
- **bin/*.sh** — bash-обёртки для долгих операций. NLM-скрипты валидируют синхронно, форкаются в фон и сами обновляют vault когда NotebookLM закончит.
- **NotebookLM** — внешний сервис, опционально. Без него движок работает, NLM-команды отказывают понятным сообщением.

## Flow: ежедневная рутина

```mermaid
sequenceDiagram
    actor U as Ты
    participant P as Guide plugin
    participant A as Claude / Codex
    participant V as vault
    U->>P: клик /today
    P->>A: spawn + prompt /today
    A->>V: читает next_review, _медиа/, журнал вчера
    A-->>P: карточка: просрочка / готовое медиа / рекомендация
    P-->>U: вижу что делать
    U->>P: клик /quiz по теме
    P->>A: spawn + prompt /quiz [[тема]]
    A->>V: чтение темы, проверка prereqs gate
    A->>V: создаёт 40_тесты/<дата>-<slug>.md и заглушку решения
    A-->>P: ссылка на тест
    U->>V: решает прямо в Obsidian + IDE
    U->>P: клик /grade
    P->>A: spawn + prompt /grade
    A->>V: читает ответы, оценивает
    A->>V: апдейт confidence / level / next_review<br/>авто-заглушки по пробелам
    A-->>P: разбор и next_quiz
```

## Flow: фоновая генерация NLM-артефакта

```mermaid
sequenceDiagram
    actor U as Ты
    participant P as Guide plugin
    participant A as Claude / Codex
    participant S as bin/nlm-podcast.sh
    participant W as subshell (fork)
    participant V as vault
    participant N as NotebookLM
    U->>P: клик /podcast [[тема]]
    P->>A: spawn + prompt
    A->>S: запуск foreground
    Note over S: синхронная валидация:<br/>тема, nlm.md, notebook_id, area
    S->>V: создаёт job в 70_jobs/<br/>frontmatter nlm_audio_status: pending
    S->>W: fork (), detach
    S-->>A: YAML status: ok, state: queued
    A-->>P: «запущен в фоне»
    P-->>U: видимый ответ
    W->>N: notebooklm generate audio --wait
    Note over W,N: 10-30 минут
    N-->>W: mp3
    W->>V: качает mp3 в _медиа/аудио/<br/>обновляет frontmatter: ready<br/>дописывает секцию ## Аудио (NLM)
    Note over P: периодический /nlm-recover<br/>+ /nlm-finalize если job ready
```

## Что даёт

- **Атомарные темы** с явным `confidence`, `status`, `next_review`. Никаких простыней.
- **Маршруты обучения** по графу зависимостей (`prereqs` → топологический порядок).
- **Тесты с разбором**: текст + inline-код + код в IDE. Решаешь, агент проверяет, обновляет vault.
- **Spaced repetition** через `next_review` и Dataview-дашборды.
- **Граф vault** в Obsidian, раскрашен по областям и статусам — сразу видно где пробелы, что повторять.

## Setup

### Требования

- [Obsidian](https://obsidian.md) (десктоп). Бесплатно.
- Один из agent runtime:
  - [Claude Code CLI](https://docs.claude.com/claude-code)
  - [OpenAI Codex CLI](https://developers.openai.com/codex/cli)
- Опционально: компилятор твоего языка для inline-кода в тестах (например `brew install kotlin` если работаешь на Kotlin).

### Установка

```bash
git clone <repo-url> guide
cd guide
cp -R vault-template/* vault/
```

`vault/` уже в `.gitignore` — твои заметки в репо не уйдут.

### Obsidian

1. Open folder as vault → выбери `vault/`.
2. Settings → Core plugins → включи **Dataview** (обязательно, без него не работают дашборды).
3. Settings → Community plugins → Browse → рекомендуется:
   - **Execute Code** (twibiral) — кнопка Run над code-блоками. Для каждого языка пропиши путь к компилятору в настройках плагина.
   - **Spaced Repetition** — интервальное повторение по `next_review`.
   - **Templater** — авто-дата, авто-имя файла.
   - **Excalidraw** — ручные схемы.

### Profile

`vault/00_профиль/profile.md` — твой профиль. Минимум:
- Кто ты, чем занимаешься, цели (кратко-/средне-/долгосрочные)
- `primary_language` — основной язык программирования (для тестов с кодом)
- `stack` — твой технологический стек
- `language` — язык контента заметок (`ru` / `en` / любой)
- Стиль обучения, источники, что НЕ работает

`vault/00_профиль/areas.md` — твои области знаний. Каждая `area` со своим цветом на графе. Skills читают этот список и не создают темы вне него без явной нужды.

### Agent runtime

```bash
cd guide
claude
```

В CLI-режиме агент сам прочитает `CLAUDE.md` и `vault/00_профиль/`, пойдёт по протоколу. В Obsidian-плагине runtime выбирается в Settings → Guide.

## Obsidian-only режим (без открытия CLI)

Цель: пользователь живёт в Obsidian, движок невидим. Команды запускаются из палитры Obsidian, результат — Notice + новые файлы в графе.

### Проверка окружения

```bash
bin/install.sh
```

Покажет: есть ли `claude` в PATH, инициализирован ли vault, на месте ли headless skill, права на скрипты, и следующие шаги.

### Запуск из Obsidian (Phase A — через Shell Commands plugin)

1. Settings → Community plugins → Browse → установи **Shell Commands** (Taitava).
2. В Shell Commands → New shell command. **Используй абсолютный путь до `bin/`** (Shell Commands запускает из cwd=корень vault, относительные `bin/...` не найдутся). Замени `<repo>` на свой абсолютный путь до клона репо (узнать: `bin/install.sh` печатает его).

   | Alias | Shell | Output |
   |---|---|---|
   | Guide: Quiz current note | `<repo>/bin/quiz.sh "{{file_basename}}"` | Notification balloon |
   | Guide: Grade pending | `<repo>/bin/grade.sh` | Notification balloon |
   | Guide: Grade current test | `<repo>/bin/grade.sh "{{file_basename}}"` | Notification balloon |
   | Guide: Learn area | `<repo>/bin/learn.sh "{{file_basename}}"` | Notification balloon |
   | Guide: Atomic note | `<repo>/bin/atomic.sh "{{file_basename}}"` | Notification balloon |
   | Guide: Project | `<repo>/bin/project.sh` | Notification balloon |
   | Guide: Reset (preview) | `<repo>/bin/reset.sh` | Notification balloon |
   | Guide: Add area | (см. ниже) | Notification balloon |
   | Guide: Today | `<repo>/bin/today.sh` | Notification balloon |
   | Guide: Log event | `<repo>/bin/log.sh "прослушал [[Репликация]]"` | Notification balloon |
   | Guide: Podcast | `<repo>/bin/podcast.sh "{{file_basename}}"` | Notification balloon |
   | Guide: Video | `<repo>/bin/video.sh "{{file_basename}}"` | Notification balloon |
   | Guide: Slides | `<repo>/bin/slide-deck.sh "{{file_basename}}"` | Notification balloon |
   | Guide: Infographic | `<repo>/bin/infographic.sh "{{file_basename}}"` | Notification balloon |
   | Guide: Find (нужен area+query) | `<repo>/bin/find.sh "area=distributed-systems your question"` | Notification balloon |

   Альтернатива абсолютному пути — если vault это `<repo>/vault`, можно через `{{vault_path}}/../bin/quiz.sh "{{file_basename}}"`. Хрупко если vault лежит вне репо, но избавляет от хардкода.

   `{{file_basename}}` — имя активной заметки без `.md`. Плагин подставит автоматически.

3. (Опционально) Settings → Hotkeys → назначь:
   - `Cmd+Shift+Q` → Guide: Quiz current note
   - `Cmd+Shift+G` → Guide: Grade pending

### Как это работает

Каждый `bin/<команда>.sh` запускает:

```bash
claude --print \
    --permission-mode acceptEdits \
    --append-system-prompt "$(cat .claude/skills/headless/SKILL.md)" \
    "/<команда> <аргументы>"
```

Skill `headless` запрещает интерактив (`AskUserQuestion` и т.п.), фиксирует разумные дефолты, выводит результат как YAML-блок. Notice в Obsidian показывает `message:` поле. Файлы (тесты, заметки) появляются в vault → сразу видны в графе.

### Troubleshooting

- **«bin/quiz.sh: No such file»** — Shell Commands запускает из cwd=корень vault, относительные пути не работают. Используй абсолютный путь или `{{vault_path}}/../bin/...`.
- **«claude CLI не найден»** — GUI-приложения на macOS не наследуют PATH из `~/.zshrc`. `_common.sh` ищет в `$CLAUDE_BIN`, PATH, `/opt/homebrew/bin`, `/usr/local/bin`, `~/.claude/local`, `~/.npm-global/bin`, `~/.volta/bin`. Если у тебя нестандартное место — в Shell Commands plugin Settings → Environment variables добавь `CLAUDE_BIN=/path/to/claude`.
- **Скрипт молча зависает на минуту-две** — это нормально, claude обрабатывает запрос. Notification появится в конце. Если хочешь видеть прогресс — поставь Output: `Open in modal` вместо `Notification balloon`.
- **YAML stdout не парсится** — модель иногда оборачивает в markdown-блок. Открой результат в modal, скопируй текст, ужесточи формулировку в `.claude/skills/headless/SKILL.md`.

### Что недоступно в Obsidian-only (headless через Shell Commands)

- **`/review`** — фундаментально интерактивный (один вопрос — один ответ). `bin/review.sh` отказывает и предлагает `bin/quiz.sh` (квиз создаёт файл, ты решаешь оффлайн, потом grade).
- **`/decompose`** в headless требует переданной задачи аргументом, калибровочного интервью нет. В плагине (Phase B) форма спрашивает описание задачи и дальше работает полноценно.
- **`/mock-interview`** в headless только init (первый вопрос). Для многоходовых mock'ов используй сайдбар плагина.
- **`/quiz` без аргумента** — нельзя выбирать из списка без интерактива.
- **`/reset` без `--confirm`** — деструктивно. В headless всегда dry-run; для удаления добавь `--confirm` в Shell args.

Все остальные ежедневные команды работают полностью оффлайн от CLI.

### Phase B (реализовано): свой Obsidian plugin

Плагин `guide-commands` живёт в `vault-template/.obsidian/plugins/guide-commands/`. Уже собран — `main.js` лежит рядом, npm не нужен.

**Установка:**

1. Скопируй плагин из шаблона в свой vault (один раз):
   ```bash
   cp -R vault-template/.obsidian/plugins/guide-commands vault/.obsidian/plugins/
   ```
2. Открой Obsidian → Settings → Community plugins:
   - Включи **Community plugins** (Obsidian спросит подтверждение про сторонние плагины).
   - Найди в списке **Guide** → toggle на on.
3. Settings → Guide:
   - `Provider`: выбери `Claude Code` или `OpenAI Codex CLI`.
   - Для Claude укажи путь к `claude`, если автоопределение не сработало.
   - Для Codex укажи путь к `codex`, если автоопределение не сработало.
   - `Codex model` опционален: пусто значит брать модель из конфигурации Codex CLI.
4. Готово: справа появится sidebar Guide (или открой через ribbon `✨` слева), команды доступны в Cmd+P → начинай печатать `Guide:`.

**Что умеет:**

- **Выбор runtime.** Один UI умеет запускать команды через `claude` или `codex app-server`; vault и `.claude/skills` общие.
- **Live-сессии только для интерактива.** Claude Code и Codex CLI providers держат процесс живым, пока команда работает или ждёт уточняющий ответ. После финального результата процесс закрывается автоматически.
- **Интерактивный диалог.** Запускаешь `/quiz` — агент может задать уточняющий вопрос прямо в чате плагина (например «какой target_level?» с кнопками L3/L4/L5).
- **Прогресс в реальном времени.** Видно что агент делает прямо сейчас: чтение файлов, shell-команды, изменения vault. Таймер показывает сколько идёт операция.
- **Структурированный результат.** Финальное сообщение — карточка с `created`/`updated`/`decisions`/`warnings`/`next_action`. Файлы кликабельны, открываются в Obsidian.
- **Короткая сессия на команду.** Каждая команда стартует отдельный provider-процесс/thread. Контекст не копится между завершёнными командами.
- **Stop в любой момент.** Кнопка «Стоп» в шапке прерывает текущий turn и закрывает процесс выбранного runtime, если команда ещё идёт или ждёт ответ.

**Команды:**

| Cmd+P | Что делает |
|---|---|
| Guide: Today (focus) | Утренний focus: просрочка, готовые медиа, рекомендация |
| Guide: Log event | Запись ручного события в журнал дня |
| Guide: Quiz current note | Тест по активной заметке темы |
| Guide: Grade pending test | Оценить решённый тест (активный или старейший pending) |
| Guide: Learn area... | Маршрут по области, спросит какую и target_level |
| Guide: Review current note | Self-check проверка, диалог вопрос→ответ→confidence |
| Guide: New atomic note | Создать заметку темы, спросит имя если активная заметка не из `10_темы` |
| Guide: Suggest project | Мини-проект под подтверждённый прогресс |
| Guide: Reset progress... | Сбросить (с подтверждением) |
| Guide: Add area | Новая область знаний, плагин спросит name/color/target_level |
| Guide: Decompose task... | Раскладывает рабочую задачу на граф тем, спросит описание |
| Guide: Podcast for topic | Audio overview по теме через NotebookLM (фоном) |
| Guide: Video for topic | Video overview по теме через NotebookLM (фоном) |
| Guide: Ask library | Grounded chat по NLM-библиотеке с цитатами |
| Guide: Recover NLM media | Синхронизировать frontmatter и NLM-секции по скачанным медиа |
| Guide: Finalize NLM jobs | Агентно довести готовые NLM jobs после генерации |
| Guide: Mock interview... | Persona-driven mock интервью по любой настроенной области |
| Guide: Slides for topic | Slide deck (PDF) по теме через NotebookLM |
| Guide: Infographic for topic | Инфографика (PNG one-pager) по теме через NotebookLM |

Назначь горячие клавиши в Settings → Hotkeys → поиск `Guide:`.

**Разработка плагина:**

```bash
cd vault-template/.obsidian/plugins/guide-commands
npm install
npm run dev   # watch-режим
# main.js появится в текущей папке
# скопируй в vault/.obsidian/plugins/guide-commands/ для тестов
```

**Архитектура:**

- `src/session-factory.ts` — выбирает runtime по настройке provider.
- `src/runner.ts` — `ClaudeSession` со spawn `claude -p --input-format stream-json --output-format stream-json --brief` и парсингом событий stdout.
- `src/codex-runner.ts` — `CodexSession` со spawn `codex app-server --listen stdio://`, JSON-RPC live thread/turn протоколом и парсингом событий.
- `src/view.ts` — sidebar view с чатом, прогрессом, полем ввода.
- `src/commands.ts` — все команды плагина с собранными промптами (today/log/quiz/grade/learn/review/atomic/project/reset/add-area/decompose + NLM: podcast/video/slide-deck/infographic/find/mock-interview).
- `src/nlm.ts` — обёртки над `notebooklm` CLI: auth check, list notebooks, чтение/запись `vault/00_профиль/nlm.md` (маппинг area → notebook_id, глобальные стилевые дефолты).
- `.claude/skills/interactive/SKILL.md` — инструктирует agent runtime как себя вести: вопросы через JSON-маркер, финальный JSON.

## Команды

| Команда | Что делает |
|---|---|
| `/learn [[area]]` | Строит маршрут от нуля по целой области (8-20 тем, топологически) |
| `/decompose <задача>` | От рабочей задачи к темам (отличается от /learn) |
| `/atomic-note <тема>` | Создаёт/наполняет одну атомарную заметку с уровнями L1-L5 |
| `/review [[тема]]` | Self-check проверка, обновляет level/confidence/next_review |
| `/quiz [[тема]]` | Генерирует тест по текущему уровню темы (3-5 вопросов) |
| `/grade [[тест]]` | Проверяет тест, апдейт level/confidence, next_quiz, заглушки по пробелам |
| `/resources [[тема]]` | Подбирает материалы (только проверенные ссылки) |
| `/project` | Мини-проект под темы с подтверждённым прогрессом |
| `/reset [[area]]` или `/reset` | Обнуляет прогресс с бэкапом в `vault/.backups/` |
| `/add-area name=X color=Y language=Z target_level=N` | Добавляет новую область в `areas.md` |
| `/today` | Сводка дня: что просрочено, что слушать или смотреть, что сделать первым |
| `/log <текст>` | Ручная запись события в `vault/60_журнал/YYYY-MM-DD.md` |
| `/podcast [[тема]]` | Audio overview через NotebookLM (фоном, 10-30 мин). Требует настроенный `nlm.md` |
| `/video [[тема]]` | Video overview через NotebookLM (фоном). Аналог podcast, только видео |
| `/find <запрос>` | Grounded chat по NLM-библиотеке области с цитатами |
| `/mock-interview area=X` | Многоходовый mock-собес, persona настраивается в nlm.md |
| `/slide-deck [[тема]]` | Slide deck (PDF) с embed в заметку темы |
| `/infographic [[тема]]` | Инфографика (PNG) с inline-картинкой в заметке темы |
| `bin/nlm-recover.sh [тема]` | Восстанавливает frontmatter и NLM-секции по уже скачанным медиа |
| `/nlm-finalize [job]` | Агентно финализирует готовый NLM job из `vault/70_jobs` |

## Ежедневная рутина

1. `/today` показывает просроченные темы, темы в работе, готовые NLM-медиа и рекомендацию на день.
2. Внесистемную активность фиксируй через `/log <текст>`, можно с `[[ссылками]]`.
3. `/grade`, `/review`, `/podcast`, `/video`, `/slide-deck`, `/infographic` и `/find` дописывают события в журнал автоматически.
4. Дашборд `vault/_дашборды/неделя.md` собирает активность за последние 7 дней через Dataview.
5. Если NLM сгенерировал файл, но заметка не обновилась, запусти `Guide: Recover NLM media` или `bin/nlm-recover.sh "<тема>"`.
6. Когда NLM job готов, плагин сам откроет Guide-панель, доведёт секцию темы через Claude/Codex и пометит job `finalized: true`. Вручную можно запустить `Guide: Finalize NLM jobs`.

## Модель прогресса

Каждая тема имеет два независимых поля во фронтматтере:

- **`level: 0-5`** — текущий освоенный уровень.
- **`target_level: 1-5`** — целевой уровень (зависит от тебя и цели).

**Уровни L1-L5** (одинаковы для любой темы):
- L1 — определение и контекст
- L2 — механика базово
- L3 — edge-cases и trade-offs
- L4 — под капотом (могу реализовать упрощённо сам)
- L5 — прод-опыт и могу научить

Переход `level → level+1` только при `confidence: 5` на текущем уровне. `confidence` обнуляется при переходе. При достижении `level == target_level` тема → `status: mastered`.

**Жёсткий prereqs gate**: `/quiz` отказывает по теме, если у её prereq `level < target_level`. Перепрыгнуть основы нельзя. Если знаешь верх — основы пройдёшь быстро, но обязательно.

## Базовый workflow с нуля

```
/learn [[kafka]]
  → построит курс из ~12 тем в топологическом порядке
  → создаст заметки-заглушки со всеми уровнями (пустыми)
  → старт: первая базовая тема

/atomic-note <первая тема>
  → наполнит L1-L5 ядром, self-check, ресурсами

/quiz [[первая тема]]
  → тест на L1 (или текущий уровень)
  → решаешь в Obsidian (+ IDE для кода)

/grade
  → разбор, апдейт level/confidence
  → если confidence=5: level+=1, следующий тест на L2
  → если confidence<5: повтор на этом уровне
  → пробелы → новые заглушки в графе
```

## NotebookLM (опционально)

Расширяет движок: audio overview по теме, grounded chat по твоей библиотеке, mock-interview (на дальнейших фазах). Работает через unofficial Python SDK `notebooklm-py`. **Опционально** — без него остальные скиллы работают как раньше, NLM-скиллы выводят понятную ошибку и не падают.

### Установка

```bash
pipx install notebooklm-py
notebooklm login        # один раз, открывает браузер для Google sign-in
notebooklm auth check   # убедиться что сессия активна
```

Сессия живёт неделями в `~/.notebooklm/`. Не коммить.

NLM-команды перед каждым запросом/артефактом выбирают релевантные `source_id` через тот же agent runtime, который выбран в Guide UI: Claude Code или Codex CLI.

```bash
python3 bin/_nlm_select_sources.py --list-models claude
python3 bin/_nlm_select_sources.py --list-models codex
```

Advanced-настройки разделены на два профиля. `source_rank_claude_model` / `source_rank_codex_model` — дешёвая модель только для ранжирования NLM-источников; дефолт для Claude: `haiku`, для Codex: `auto` с выбором доступной `mini`-модели. `smart_claude_model` / `smart_codex_model` — модель для обычных агентных задач, где нужно думать; дефолт для Claude: `sonnet`. В UI это dropdown, произвольную строку ввести нельзя: Claude ограничен локальным allowlist, Codex берётся из `codex debug models`. Перед вызовом NotebookLM скрипты берут актуальный `notebooklm source list --json`, отдают компактный список источников выбранному runtime, валидируют выбранные IDs по тому же списку и передают в NotebookLM только валидные `-s <source_id>`. Локальный индекс не хранится.

### Загрузка источников

NLM управляешь ты сам через UI [notebooklm.google.com](https://notebooklm.google.com):
1. Создай по notebook'у на каждую интересную область (например «kafka», «distributed-systems», «system-design»).
2. Залей туда книги (PDF/EPUB конвертить в PDF), статьи (URL), доклады (YouTube).
3. Скопируй ID каждого notebook'а из URL вида `notebooklm.google.com/notebook/<ID>` и впиши в таблицу в `vault/00_профиль/nlm.md`.

Альтернатива через CLI: `notebooklm create "kafka"`, `notebooklm source add ./book.pdf`. Но руками через UI обычно быстрее на старте.

Автоматическое первичное наполнение по областям:

```bash
# Собрать docs + YouTube-видео с субтитрами в реестр.
YT_DLP_COOKIES_FROM_BROWSER=chrome bin/nlm-discover.sh kafka
YT_DLP_COOKIES_FROM_BROWSER=chrome bin/nlm-discover.sh --all --parallel 4

# Залить queued-источники из реестра в NotebookLM.
bin/nlm-seed.sh kafka
bin/nlm-seed.sh --all
```

`bin/nlm-discover.sh` пишет только в `vault/00_профиль/nlm-sources.md`. Он не выдумывает URL: docs проверяются HTTP-запросом, видео берутся из YouTube search/channel через `yt-dlp` и фильтруются по наличию `en`/`ru` субтитров. Если YouTube требует логин, передай cookies явно: `YT_DLP_COOKIES_FROM_BROWSER=chrome|firefox|safari` или `YT_DLP_COOKIES=/path/to/cookies.txt`.

### Лимиты NLM

- ~50 запросов в день на аккаунт.
- До 100 источников на notebook на NotebookLM Plus.
- Audio/video генерация 10-30 минут (async с `--wait`).

### NLM-команды

| Команда | Что делает |
|---|---|
| `/podcast [[тема]]` | Audio overview по теме в фоне |
| `/video [[тема]]` | Video overview по теме в фоне |
| `/find <запрос>` | Grounded chat по библиотеке с цитатами |
| `/mock-interview area=X` | Mock-собес с persona FAANG (для prep-областей) |
| `/slide-deck [[тема]]` | Slide deck (PDF) по теме |
| `/infographic [[тема]]` | Инфографика (PNG) по теме |

### Артефакты

- `vault/_медиа/аудио/<тема>.mp3` — сгенерированные подкасты (видны в Obsidian, embed-плеер в заметке)
- `vault/_медиа/видео/<тема>.mp4` — сгенерированные видео
- `vault/70_jobs/*.md` — durable jobs для NLM-worker-а и агентной финализации
- `vault/.nlm-logs/` — dev-логи запусков, включая `library-query-*.log` с prompt, raw JSON и причиной fallback
- Поля во фронтматтере темы: `nlm_audio_status` / `nlm_video_status`, `_path`, `_generated_at`, `_listened` / `_watched`
- После генерации в заметку темы автоматически добавляется секция `## Аудио (NLM)` или `## Видео (NLM)` с embed-плеером Obsidian (`![[...]]`).

Долгие NLM-команды в плагине запускаются локальным worker-ом вне sandbox агента, чтобы NotebookLM не падал из-за сетевых ограничений Claude/Codex. Агент остаётся в цепочке: worker создаёт durable job, recover чинит состояние по скачанным файлам, а `/nlm-finalize` через Claude/Codex доводит заметку темы после готовности медиа.

Весь vault уже в gitignore целиком, отдельно ничего добавлять не нужно.

## Кастомизация

- **Свои области.** Редактируй `vault/00_профиль/areas.md`. После добавления — обнови `vault/.obsidian/graph.json` (правила раскраски) или попроси агента.
- **Другой язык контента.** Поменяй `language:` в `profile.md`. Skills уважают.
- **Другой язык кода.** Поменяй `primary_language:` в `profile.md`. `quiz`/`grade` будут генерировать решения на нём.
- **Persistent предпочтения.** Что-то частое, не должно теряться между сессиями («не предлагай туториалы hello-world», «используй DDIA как основной источник по распред системам») — фиксируется в `~/.claude/projects/<repo>/memory/`.

## Подключи своего агента

Движок не привязан к Claude Code. Плагин уже поддерживает `Claude Code` и `OpenAI Codex CLI`; дальше можно добавлять provider adapters под другие runtime. Требования к runtime: читать `CLAUDE.md` и `.claude/skills/*/SKILL.md`, читать/писать `.md` в vault, возвращать структурированный JSON для UI. Переносимое — движок. Vault приватный, отдельный.

## Принципы (не нарушай)

- **Атомарность.** Одна заметка = один концепт, осваиваемый за 25-45 минут.
- **Граф вместо текста.** Связи через `[[вики-ссылки]]`, а не пересказы в каждой заметке.
- **Прогресс в YAML.** `status`, `confidence`, `next_review` — Dataview сам построит дашборд.
- **Только проверенные ссылки.** Битая ссылка хуже её отсутствия.
- **Профиль это декларация.** Проверка через калибровочные интервью и `review`. Не считаем тему освоенной по самооценке.

## Что движок НЕ делает

- Не делает веб-фронт, отдельный UI, JSON-БД. Obsidian + Dataview закрывают.
- Не «оптимизирует» структуру vault на лету.
- Не выдумывает контент для пустых тем. Лучше `TODO: уточнить`.
- Не зашивает в skills имена конкретных областей, языков, технологий. Всё через профиль.
