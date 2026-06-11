# Дашборды прогресса

Все запросы — на Dataview. Включи плагин Dataview перед открытием.

## Что учу сейчас

```dataview
TABLE confidence, area, next_review
FROM "10_темы"
WHERE status = "learning"
SORT confidence ASC
```

## Что просрочено (пора повторить)

```dataview
TABLE last_reviewed, confidence, area
FROM "10_темы"
WHERE next_review != null AND next_review <= date(today)
SORT next_review ASC
```

## Прогресс по областям

```dataview
TABLE length(rows) as "всего", length(filter(rows, (r) => r.status = "mastered")) as "mastered", length(filter(rows, (r) => r.status = "learning")) as "learning"
FROM "10_темы"
WHERE type = "topic"
GROUP BY area
```

## Все темы по статусу

```dataview
TABLE status, confidence, area, file.mtime as "обновлено"
FROM "10_темы"
WHERE type = "topic"
SORT status ASC, confidence DESC
```

## Backlog (что ждёт первого изучения)

```dataview
LIST
FROM "10_темы"
WHERE status = "backlog"
SORT file.ctime DESC
```

## Активные маршруты

```dataview
LIST
FROM "20_пути"
WHERE status = "active"
SORT file.ctime DESC
```

## Активные проекты

```dataview
TABLE covers, status, estimate_hours
FROM "30_проекты"
WHERE status = "proposed" OR status = "active"
```

## Освоено (mastered)

```dataview
TABLE area, last_reviewed
FROM "10_темы"
WHERE status = "mastered"
SORT last_reviewed DESC
```
