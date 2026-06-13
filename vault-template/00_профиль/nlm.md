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

```yaml
default_persona: ru-strict-mentor
audio_format: deep-dive
audio_length: short
audio_language: ru
```

- `audio_format` для генерации подкастов: `deep-dive`, `brief`, `critique`, `debate`.
- `audio_length`: `short`, `medium`, `long`.
- `audio_language` для подкастов и видео.

## Куда падают артефакты

| Артефакт | Путь |
|---|---|
| mp3 подкасты | `vault/.audio/<тема>.mp3` |
| mp4 видео | `vault/.video/<тема>.mp4` |
| ответы `/find` | inline в чат |
| чат `/mock-interview` | ссылка в `40_тесты/mock-<дата>.md` |

Папки `.audio/`, `.video/` в gitignore vault'а.

## Заметки во фронтматтере темы

После запуска `/podcast` в теме появляются поля:

```yaml
nlm_audio_status: pending | ready | failed
nlm_audio_path: vault/.audio/<тема>.mp3
nlm_audio_generated_at: 2026-06-13
nlm_audio_listened: false
```

Дашборд «слушать сегодня» фильтрует по `nlm_audio_status: ready` и `nlm_audio_listened: false`.
