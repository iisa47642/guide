# guide — движок персональной базы знаний на Obsidian + AI-агент

Локальный движок самообучения. Вместо «приложения» — папка markdown-файлов: профиль, темы, прогресс, тесты, решения. Состояние обновляет агент (Claude Code или OpenAI Codex CLI), визуализирует Obsidian (граф, дашборды).

Движок (`.claude/skills/` + `CLAUDE.md`) универсальный — не привязан к конкретному пользователю, языку, домену. Персонализация целиком в `vault/00_профиль/` (профиль, области, языки). Vault приватный, в `.gitignore`.

## Что внутри

```
.
├── CLAUDE.md            # инварианты движка и протокол сессии
├── .claude/skills/      # skills: decompose, atomic-note, review, quiz, grade, resources, project, reset, add-area, headless
├── bin/                 # bash-обёртки для запуска из Obsidian без открытия CLI
├── vault-template/      # переносимый скелет vault со стартовыми файлами
└── vault/               # твой приватный vault, в .gitignore
```

Структура vault:

```
vault/
├── 00_профиль/
│   ├── profile.md       # кто ты, цели, стек, primary_language
│   └── areas.md         # твои области знаний + раскраска
├── 10_темы/             # атомарные темы
├── 20_пути/             # маршруты обучения
├── 30_проекты/          # мини-проекты
├── 40_тесты/            # тесты + решения
│   └── решения/         # .kt/.py/.go/etc заготовки для IDE
└── _дашборды/           # Dataview-дашборды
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

### Что недоступно в Obsidian-only

- **`/review`** — фундаментально интерактивный (один вопрос — один ответ). `bin/review.sh` отказывает и предлагает `bin/quiz.sh` (квиз создаёт файл, ты решаешь оффлайн, потом grade).
- **`/decompose`** — требует калибровочного интервью. Только в CLI.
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
4. Готово: справа появится sidebar Guide (или открой через ribbon `✨` слева), все 8 команд в Cmd+P → начинай печатать `Guide:`.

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
- `src/commands.ts` — 8 команд с собранными промптами.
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
| `/podcast [[тема]]` | Audio overview через NotebookLM (фоном, 10-30 мин). Требует настроенный `nlm.md` |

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

### Загрузка источников

NLM управляешь ты сам через UI [notebooklm.google.com](https://notebooklm.google.com):
1. Создай по notebook'у на каждую интересную область (например «kafka», «distributed-systems», «system-design»).
2. Залей туда книги (PDF/EPUB конвертить в PDF), статьи (URL), доклады (YouTube).
3. Скопируй ID каждого notebook'а из URL вида `notebooklm.google.com/notebook/<ID>` и впиши в таблицу в `vault/00_профиль/nlm.md`.

Альтернатива через CLI: `notebooklm create "kafka"`, `notebooklm source add ./book.pdf`. Но руками через UI обычно быстрее на старте.

### Лимиты NLM

- ~50 запросов в день на аккаунт.
- До 50 источников на notebook.
- Audio/video генерация 10-30 минут (async с `--wait`).

### NLM-команды

| Команда | Что делает |
|---|---|
| `/podcast [[тема]]` | Запускает audio overview по теме в фоне. `bin/nlm-podcast.sh` обновляет фронтматтер при готовности |

Phase 2-3 (find / mock-interview / debrief) — позже.

### Артефакты

- `vault/.audio/<тема>.mp3` — сгенерированные подкасты
- `vault/.nlm-logs/<тема>.log` — логи запусков
- Поля во фронтматтере темы: `nlm_audio_status`, `nlm_audio_path`, `nlm_audio_generated_at`, `nlm_audio_listened`

Папки `.audio/`, `.nlm-logs/` должны быть в gitignore vault'а.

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
