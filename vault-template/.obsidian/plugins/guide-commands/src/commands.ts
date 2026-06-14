import { GuideCommand } from "./types";

// Команды плагина. Каждая собирает начальный prompt для выбранного агента.
// Логика и валидация — внутри agent runtime (skill interactive + skills команд).
// Плагин только подсказывает что хочет пользователь.

export const GUIDE_COMMANDS: GuideCommand[] = [
  {
    id: "guide-today",
    name: "Guide: Today (focus)",
    slashCommand: "/today",
    icon: "sunrise",
    needsActiveFile: false,
    description: "Утренний focus: что просрочено, что слушать, что делать",
    buildPrompt: () => `/today`,
  },
  {
    id: "guide-quiz",
    name: "Guide: Quiz current note",
    slashCommand: "/quiz",
    icon: "circle-help",
    needsActiveFile: false,
    description: "Сгенерировать тест по активной заметке темы (или спросить какую)",
    group: "daily",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/quiz [[${activeFileBasename}]]`;
      return `/quiz`;
    },
  },
  {
    id: "guide-grade",
    name: "Guide: Grade pending test",
    slashCommand: "/grade",
    icon: "check-circle",
    needsActiveFile: false,
    description: "Оценить решённый тест (активный или самый старый pending)",
    group: "daily",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      // Если активный файл из 40_тесты/, оцениваем его. Иначе — без аргумента
      // (claude найдёт самый старый pending).
      const inTests = activeFilePath?.includes("40_тесты") || activeFilePath?.includes("40_tests");
      if (inTests && activeFileBasename) return `/grade [[${activeFileBasename}]]`;
      return `/grade`;
    },
  },
  {
    id: "guide-learn",
    name: "Guide: Learn area...",
    slashCommand: "/learn",
    icon: "book-open",
    needsActiveFile: false,
    description: "Построить маршрут по области (спросит какую и target_level)",
    group: "knowledge",
    buildPrompt: ({ extraArgs }) => {
      const area = extraArgs?.area?.trim();
      const targetLevel = extraArgs?.target_level?.trim();
      const parts = area ? [`/learn [[${area}]]`] : ["/learn"];
      if (targetLevel) parts.push(`target_level=${argValue(targetLevel.replace(/^L/i, ""))}`);
      return parts.join(" ");
    },
  },
  {
    id: "guide-review",
    name: "Guide: Review current note",
    slashCommand: "/review",
    icon: "repeat",
    needsActiveFile: true,
    description: "Self-check проверка темы (диалог: вопрос → ответ → confidence)",
    group: "daily",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (!activeFileBasename) return null;
      if (!isTopicFile(activeFilePath)) return null;
      return `/review [[${activeFileBasename}]]`;
    },
  },
  {
    id: "guide-atomic",
    name: "Guide: New atomic note",
    slashCommand: "/atomic-note",
    icon: "file-plus",
    needsActiveFile: false,
    description: "Создать атомарную заметку темы (спросит имя если не передано)",
    group: "knowledge",
    buildPrompt: ({ activeFileBasename, activeFilePath, extraArgs }) => {
      const name = extraArgs?.name || (isTopicFile(activeFilePath) ? activeFileBasename : undefined);
      if (name) return `/atomic-note ${name}`;
      return `/atomic-note`;
    },
  },
  {
    id: "guide-decompose",
    name: "Guide: Decompose task...",
    slashCommand: "/decompose",
    icon: "git-branch",
    needsActiveFile: false,
    description: "Разложить задачу на граф тем (skill сам спросит описание задачи)",
    group: "knowledge",
    buildPrompt: ({ extraArgs }) => {
      const task = extraArgs?.task?.trim();
      return task ? `/decompose ${argValue(task)}` : `/decompose`;
    },
  },
  {
    id: "guide-project",
    name: "Guide: Suggest project",
    slashCommand: "/project",
    icon: "rocket",
    needsActiveFile: false,
    description: "Мини-проект под темы с подтверждённым прогрессом",
    group: "knowledge",
    buildPrompt: () => `/project`,
  },
  {
    id: "guide-podcast",
    name: "Guide: Podcast for topic",
    slashCommand: "/podcast",
    icon: "headphones",
    needsActiveFile: false,
    description: "Audio overview по теме через NotebookLM (фоном, 10-30 мин)",
    group: "media",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/podcast [[${activeFileBasename}]]`;
      return `/podcast`;
    },
  },
  {
    id: "guide-video",
    name: "Guide: Video for topic",
    slashCommand: "/video",
    icon: "video",
    needsActiveFile: false,
    description: "Video overview по теме через NotebookLM (фоном, 10-30 мин)",
    group: "media",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/video [[${activeFileBasename}]]`;
      return `/video`;
    },
  },
  {
    id: "guide-slide-deck",
    name: "Guide: Slides for topic",
    slashCommand: "/slide-deck",
    icon: "presentation",
    needsActiveFile: false,
    description: "Slide deck (PDF) по теме через NotebookLM (фоном, 10-30 мин)",
    group: "media",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/slide-deck [[${activeFileBasename}]]`;
      return `/slide-deck`;
    },
  },
  {
    id: "guide-infographic",
    name: "Guide: Infographic for topic",
    slashCommand: "/infographic",
    icon: "image",
    needsActiveFile: false,
    description: "Инфографика (PNG one-pager) по теме через NotebookLM (фоном)",
    group: "media",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/infographic [[${activeFileBasename}]]`;
      return `/infographic`;
    },
  },
  {
    id: "guide-find",
    name: "Guide: Ask library",
    slashCommand: "/find",
    icon: "search",
    needsActiveFile: false,
    description: "Grounded chat по NLM-библиотеке области (с цитатами на источники)",
    group: "knowledge",
    buildPrompt: ({ activeFileBasename, activeFilePath, extraArgs }) => {
      const query = extraArgs?.query?.trim();
      const topicHint = isTopicFile(activeFilePath) && activeFileBasename ? `[[${activeFileBasename}]] ` : "";
      return query ? `/find ${topicHint}${query}` : `/find`;
    },
  },
  {
    id: "guide-log",
    name: "Guide: Log event",
    slashCommand: "/log",
    icon: "edit-3",
    needsActiveFile: false,
    description: "Зафиксировать активность в журнале дня",
    group: "daily",
    buildPrompt: ({ extraArgs }) => {
      const text = extraArgs?.text?.trim();
      return text ? `/log ${text}` : `/log`;
    },
  },
  {
    id: "guide-nlm-recover",
    name: "Guide: Recover NLM media",
    slashCommand: "/nlm-recover",
    icon: "refresh-cw",
    needsActiveFile: false,
    description: "Синхронизировать frontmatter и NLM-секции по уже скачанным медиа",
    group: "system",
    buildPrompt: () => `/nlm-recover`,
  },
  {
    id: "guide-nlm-discover",
    name: "Guide: Discover NLM sources",
    slashCommand: "/nlm-discover",
    icon: "compass",
    needsActiveFile: false,
    description: "Собрать YouTube/docs источники в реестр NLM по area",
    group: "system",
    buildPrompt: ({ extraArgs }) => {
      const area = extraArgs?.area?.trim();
      return area ? `/nlm-discover area=${argValue(area)}` : `/nlm-discover`;
    },
  },
  {
    id: "guide-nlm-seed",
    name: "Guide: Seed NLM sources",
    slashCommand: "/nlm-seed",
    icon: "upload-cloud",
    needsActiveFile: false,
    description: "Залить queued источники из реестра в NotebookLM",
    group: "system",
    buildPrompt: ({ extraArgs }) => {
      const area = extraArgs?.area?.trim();
      return area ? `/nlm-seed area=${argValue(area)}` : `/nlm-seed`;
    },
  },
  {
    id: "guide-nlm-finalize",
    name: "Guide: Finalize NLM jobs",
    slashCommand: "/nlm-finalize",
    icon: "wand-sparkles",
    needsActiveFile: false,
    description: "Агентно довести готовый NLM-job: обновить заметку темы и закрыть job",
    group: "system",
    buildPrompt: ({ extraArgs }) => {
      const job = extraArgs?.job?.trim();
      return job ? `/nlm-finalize ${argValue(job)}` : `/nlm-finalize`;
    },
  },
  {
    id: "guide-mock-interview",
    name: "Guide: Mock interview...",
    slashCommand: "/mock-interview",
    icon: "user-check",
    needsActiveFile: false,
    description: "Mock интервью с persona FAANG, заземлённый на корпус prep-области",
    group: "knowledge",
    buildPrompt: ({ extraArgs }) => {
      const area = extraArgs?.area?.trim();
      return area ? `/mock-interview area=${argValue(area)}` : `/mock-interview`;
    },
  },
  {
    id: "guide-reset",
    name: "Guide: Reset progress...",
    slashCommand: "/reset",
    icon: "trash-2",
    needsActiveFile: false,
    description: "Сбросить прогресс (с подтверждением, бэкап в .backups/)",
    group: "system",
    buildPrompt: ({ extraArgs }) => {
      if (extraArgs?.area) return `/reset [[${extraArgs.area}]]`;
      return `/reset`;
    },
  },
  {
    id: "guide-add-area",
    name: "Guide: Add area",
    slashCommand: "/add-area",
    icon: "plus-square",
    needsActiveFile: false,
    description: "Добавить новую область знаний",
    group: "system",
    buildPrompt: ({ extraArgs }) => {
      const parts = ["/add-area"];
      if (extraArgs?.name) parts.push(`name=${argValue(extraArgs.name)}`);
      if (extraArgs?.color) parts.push(`color=${argValue(extraArgs.color)}`);
      if (extraArgs?.language) parts.push(`language=${argValue(extraArgs.language)}`);
      if (extraArgs?.target_level) parts.push(`target_level=${argValue(extraArgs.target_level)}`);
      if (extraArgs?.description) parts.push(`description=${argValue(extraArgs.description)}`);
      return parts.join(" ");
    },
  },
];

export function commandById(id: string): GuideCommand | undefined {
  return GUIDE_COMMANDS.find((c) => c.id === id);
}

function argValue(value: string): string {
  if (/^[A-Za-z0-9а-яА-ЯёЁ_.#-]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function isTopicFile(path?: string): boolean {
  return Boolean(path?.includes("10_темы/") || path?.includes("10_topics/"));
}
