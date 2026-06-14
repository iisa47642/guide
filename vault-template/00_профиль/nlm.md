---
type: nlm-config
updated: 2026-06-13
---

# Конфиг NotebookLM

Маппинг `area → notebook_id`. Skills (`/podcast`, `/find`, `/mock-interview`) читают этот файл, чтобы понять, в каком notebook'е искать источники для темы данной области.

NLM не управляется движком. Ты сам:
1. Установил `pipx install notebooklm-py` и сделал `notebooklm login` один раз.
2. Создал в NLM по одному notebook на интересную тебе область, залил туда книги / статьи / видео.
3. Скопировал `notebook_id` (из URL `notebooklm.google.com/notebook/<id>`) сюда в колонку `notebook_id`.

Если для области `notebook_id` пуст или строка отсутствует, NLM-скиллы по этой области не работают и говорят об этом честно. Движок при этом не падает: остальные скиллы (`/learn`, `/quiz`, `/grade`, ...) работают как обычно.

## Таблица notebook'ов

| area | notebook_id | заметки |
|---|---|---|
| `kafka` |  | книги Kafka Definitive Guide + статьи Confluent |
| `kotlin` |  |  |
| `jvm` |  |  |
| `postgres` |  |  |
| `clickhouse` |  |  |
| `redis` |  |  |
| `kubernetes` |  |  |
| `distributed-systems` |  | DDIA + Database Internals + Raft / Paxos paper |
| `architecture` |  |  |
| `observability` |  |  |
| `algorithms` |  |  |
| `system-design` |  | SDI Primer + High-Scalability + bigtech talks |
| `behavioral` |  |  |
| `english` |  |  |
| `llm` |  |  |
| `computer-and-operating-systems-architecture` |  |  |

## Глобальные настройки

Все поля опциональны. Пустое значение = NLM подбирает дефолт сам. Skills читают этот блок и подставляют в стилевые prompt'ы; в коде ничего не захардкожено.

```yaml
# Общие
language:                  # дефолтный язык артефактов (ru / en / ...). Пусто = NLM решает
audience:                  # дефолтная аудитория ("senior backend engineer", "junior fullstack"...). Пусто = опускаем из prompt'а
notebook_source_limit: 300 # лимит источников на один notebook (NLM Pro = 300, Plus = 100)
source_rank_claude_model: haiku  # Advanced/ranking: haiku | sonnet | default. Дешёвый выбор source_id.
source_rank_codex_model: auto    # Advanced/ranking: auto или модель из `codex debug models`. Дешёвый выбор source_id.
smart_claude_model: sonnet       # Advanced/smart: sonnet | default. Обычные агентные задачи.
smart_codex_model: auto          # Advanced/smart: auto или модель из `codex debug models`. Обычные агентные задачи.

# Подкасты
audio_format: deep-dive    # deep-dive | brief | critique | debate
audio_length: short        # short | medium | long
audio_language:            # пусто = берём language

# Видео
video_format: explainer    # explainer | brief | cinematic (cinematic тяжёлое, требует AI Ultra)
video_style: auto          # auto | classic | whiteboard | kawaii | anime | watercolor | retro-print | heritage | paper-craft | custom
video_language:            # пусто = берём language

# Слайды
slide_format: detailed     # detailed | presenter
slide_length: short        # default | short
slide_language:            # пусто = берём language

# Инфографика
infographic_orientation: landscape   # landscape | portrait | square
infographic_detail: standard         # concise | standard | detailed
infographic_style: auto              # auto | sketch-note | professional | bento-grid | editorial | instructional | bricks | clay | anime | kawaii | scientific
infographic_language:                # пусто = берём language

# Mock-interview
interview_persona:         # пусто = "интервьюер по материалам источников"
interview_language:        # пусто = берём language
```

**Override per call**: можно при вызове skill передать `persona=X`, `audience=X`, `language=X` — перекроет дефолт для одного запуска.

## Куда падают артефакты

| Артефакт | Путь |
|---|---|
| mp3 подкасты | `vault/_медиа/аудио/<тема>.mp3` |
| mp4 видео | `vault/_медиа/видео/<тема>.mp4` |
| pdf слайды | `vault/_медиа/слайды/<тема>.pdf` |
| png инфографика | `vault/_медиа/инфографика/<тема>.png` |
| ответы `/find` | inline в чат |
| чат `/mock-interview` | ссылка в `40_тесты/mock-<дата>.md` |

Папка `_медиа/` индексируется Obsidian — embed `![[_медиа/аудио/X.mp3]]` / `![[_медиа/слайды/X.pdf]]` / `![[_медиа/инфографика/X.png]]` рендерится прямо в заметке темы.

После генерации в заметку темы автоматически добавляется секция `## Аудио (NLM)` / `## Видео (NLM)` / `## Слайды (NLM)` / `## Инфографика (NLM)` с embed.

## Заметки во фронтматтере темы

После запуска `/podcast` в теме появляются поля:

```yaml
nlm_audio_status: pending | ready | failed
nlm_audio_path: _медиа/аудио/<тема>.mp3
nlm_audio_generated_at: 2026-06-13
nlm_audio_listened: false
```

Дашборд «слушать сегодня» фильтрует по `nlm_audio_status: ready` и `nlm_audio_listened: false`.
