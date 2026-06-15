import { ItemView, WorkspaceLeaf, setIcon, Notice, TFile } from "obsidian";
import { ChildProcess, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { createGuideSession } from "./session-factory";
import { SessionEvent, GuideResult, CommandContext, GuideSession, GuideCommand } from "./types";
import { GUIDE_COMMANDS } from "./commands";
import { areasWithNotebooks } from "./nlm";
import GuidePlugin from "./main";

export const GUIDE_VIEW_TYPE = "guide-commands-view";

interface UiAction {
  toolName: string;
  detail: string;
}

type AddAreaStep = "name" | "color" | "target_level" | "language" | "description";
type LearnStep = "learn_area" | "learn_target_level";
type AtomicStep = "atomic_name";
type DecomposeStep = "decompose_task";
type FindStep = "find_query";
type LogStep = "log_text";
type MockStep = "mock_area";
type LocalFormStep = AddAreaStep | LearnStep | AtomicStep | DecomposeStep | FindStep | LogStep | MockStep;
type LocalFormKind = "add-area" | "learn" | "atomic" | "decompose" | "find" | "log" | "mock-interview";

interface LocalForm {
  kind: LocalFormKind;
  cmd: GuideCommand;
  step: LocalFormStep;
  values: Record<string, string>;
}

interface MockInterviewState {
  area: string;
  conversationId: string;
  requestToken: number;
}

// Sidebar-вид в правой панели. Чат, прогресс, поле ввода.
// Один view на vault. Команды выполняются по очереди (queue или отказ).
export class GuideView extends ItemView {
  private session: GuideSession | null = null;
  private mockInterview: MockInterviewState | null = null;
  private currentCommand: GuideCommand | null = null;
  private startedAt = 0;
  private timerHandle: number | null = null;
  private mockRequestSeq = 0;
  private mockProcess: ChildProcess | null = null;

  // DOM refs
  private controlsPanelEl!: HTMLElement;
  private resizeHandleEl!: HTMLElement;
  private cmdBarEl!: HTMLElement;
  private headerEl!: HTMLElement;
  private headerTitleEl!: HTMLElement;
  private headerStatusEl!: HTMLElement;
  private headerSpinnerEl!: HTMLElement;
  private headerStopBtn!: HTMLButtonElement;
  private actionEl!: HTMLElement;
  private actionIconEl!: HTMLElement;
  private actionTextEl!: HTMLElement;
  private messagesEl!: HTMLElement;
  private helpEl!: HTMLElement;
  private inputAreaEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private inputHintEl!: HTMLElement;
  private commandButtons: HTMLButtonElement[] = [];
  private helpVisible = false;

  // Состояние
  private pendingQuestion: { message: string; options?: string[] } | null = null;
  private pendingForm: LocalForm | null = null;
  private acceptingFollowUp = false;

  constructor(leaf: WorkspaceLeaf, private plugin: GuidePlugin) {
    super(leaf);
  }

  getViewType(): string { return GUIDE_VIEW_TYPE; }
  getDisplayText(): string { return "Guide"; }
  getIcon(): string { return "sparkles"; }

  async onOpen() {
    const root = this.containerEl.children[1];
    root.empty();
    root.addClass("guide-view");
    this.commandButtons = [];

    this.controlsPanelEl = root.createDiv({ cls: "guide-controls-panel" });

    // Топ-бар: только help-кнопка справа.
    const topBar = this.controlsPanelEl.createDiv({ cls: "guide-top-bar" });
    const helpBtn = topBar.createEl("button", { cls: "guide-help-btn", attr: { title: "Гайд по плагину" } });
    setIcon(helpBtn.createSpan({ cls: "guide-help-icon" }), "help-circle");
    helpBtn.onclick = () => this.toggleHelp();

    // Группы команд. Раскрывающиеся секции через native <details>.
    this.cmdBarEl = this.controlsPanelEl.createDiv({ cls: "guide-cmd-bar" });
    const groups: Array<{ key: string; title: string; hint: string; openDefault?: boolean }> = [
      { key: "daily", title: "Ежедневное", hint: "Что делать сегодня", openDefault: true },
      { key: "knowledge", title: "Знания", hint: "Учить и проверять" },
      { key: "media", title: "Медиа NLM", hint: "Подкаст / видео / слайды / инфографика" },
      { key: "system", title: "Сервис", hint: "Настройка vault и восстановление" },
    ];
    for (const g of groups) {
      const section = this.cmdBarEl.createEl("details", { cls: "guide-cmd-group" });
      if (g.openDefault) section.setAttribute("open", "");
      const head = section.createEl("summary", { cls: "guide-cmd-group-head" });
      const chevron = head.createSpan({ cls: "guide-cmd-group-chevron" });
      setIcon(chevron, "chevron-right");
      head.createSpan({ cls: "guide-cmd-group-title", text: g.title });
      head.createSpan({ cls: "guide-cmd-group-hint", text: g.hint });
      const body = section.createDiv({ cls: "guide-cmd-group-body" });
      for (const cmd of GUIDE_COMMANDS) {
        if (cmd.group !== g.key) continue;
        const btn = body.createEl("button", { cls: "guide-cmd-btn" });
        const iconEl = btn.createSpan({ cls: "guide-cmd-icon" });
        setIcon(iconEl, cmd.icon);
        btn.createSpan({ cls: "guide-cmd-label", text: shortLabel(cmd) });
        btn.setAttribute("title", cmd.description || cmd.name);
        btn.setAttribute("aria-label", cmd.name);
        btn.onclick = () => this.runCommand(cmd);
        this.commandButtons.push(btn);
      }
    }

    this.resizeHandleEl = root.createDiv({
      cls: "guide-panel-resizer",
      attr: {
        role: "separator",
        "aria-orientation": "horizontal",
        title: "Перетащи, чтобы изменить высоту области кнопок",
      },
    });
    setIcon(this.resizeHandleEl.createSpan({ cls: "guide-panel-resizer-grip" }), "grip-horizontal");
    this.resizeHandleEl.addEventListener("pointerdown", (e) => this.beginControlsResize(e));
    this.resizeHandleEl.addEventListener("dblclick", () => this.resetControlsResize());

    // Шапка с состоянием активной операции.
    this.headerEl = root.createDiv({ cls: "guide-header" });
    this.headerSpinnerEl = this.headerEl.createDiv({ cls: "guide-header-spinner" });
    this.headerSpinnerEl.style.display = "none";
    this.headerTitleEl = this.headerEl.createDiv({ cls: "guide-header-title", text: "Готов к работе" });
    this.headerStatusEl = this.headerEl.createDiv({ cls: "guide-header-status", text: "" });
    this.headerStopBtn = this.headerEl.createEl("button", { cls: "guide-header-stop", text: "Стоп" });
    this.headerStopBtn.style.display = "none";
    this.headerStopBtn.onclick = () => this.stopSession();

    // Текущее действие claude (Reading vault/X.md и т.д.).
    this.actionEl = root.createDiv({ cls: "guide-action" });
    this.actionEl.style.display = "none";
    this.actionIconEl = this.actionEl.createSpan({ cls: "guide-action-icon" });
    setIcon(this.actionIconEl, "activity");
    this.actionTextEl = this.actionEl.createSpan({ cls: "guide-action-text" });

    // История.
    this.messagesEl = root.createDiv({ cls: "guide-messages" });
    this.renderEmptyState();

    // Help-оверлей: рендерится поверх messages при клике на ?.
    this.helpEl = root.createDiv({ cls: "guide-help" });
    this.helpEl.style.display = "none";
    this.renderHelpContent();

    // Поле ввода (для follow-up и ответов на вопросы).
    this.inputAreaEl = root.createDiv({ cls: "guide-input-area disabled" });
    this.inputEl = this.inputAreaEl.createEl("textarea", {
      cls: "guide-input",
      attr: { placeholder: "Выбери команду наверху, чтобы начать", rows: "2" },
    });
    this.inputHintEl = this.inputAreaEl.createDiv({
      cls: "guide-input-hint",
      text: "Enter — отправить · Shift+Enter — новая строка",
    });
    this.inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        this.submitInput();
      }
    });
  }

  async onClose() {
    this.stopSession();
  }

  // ---------------------------------------------------------------------------
  // Help overlay
  // ---------------------------------------------------------------------------

  private toggleHelp() {
    this.helpVisible = !this.helpVisible;
    this.helpEl.style.display = this.helpVisible ? "" : "none";
    this.messagesEl.style.display = this.helpVisible ? "none" : "";
  }

  private renderHelpContent() {
    const root = this.helpEl;
    root.empty();

    const header = root.createDiv({ cls: "guide-help-header" });
    header.createDiv({ cls: "guide-help-title", text: "Guide — короткий гайд" });
    const closeBtn = header.createEl("button", { cls: "guide-help-close", text: "Закрыть" });
    closeBtn.onclick = () => this.toggleHelp();

    const intro = root.createDiv({ cls: "guide-help-section" });
    intro.createEl("p", {
      text: "Vault это память (заметки в Obsidian). Этот плагин — UI к движку: клик по команде запускает Claude/Codex CLI, который читает vault и записывает результат обратно.",
    });
    intro.createEl("p", {
      text: "Долгие задачи (генерация NLM медиа) уходят в фон — kontrol по статусу во frontmatter и job-файлам.",
    });

    const flow = root.createDiv({ cls: "guide-help-section" });
    flow.createEl("h4", { text: "Типичный день" });
    const ol = flow.createEl("ol");
    ol.createEl("li", { text: "today — что просрочено, что слушать, что делать." });
    ol.createEl("li", { text: "quiz — тест по теме (берёт активную или просроченную)." });
    ol.createEl("li", { text: "Решаешь тест в Obsidian (текст) или IntelliJ (код)." });
    ol.createEl("li", { text: "grade — оценка, обновление confidence/next_review." });
    ol.createEl("li", { text: "log — внесистемные события (книги, доклады, обсуждения)." });

    const sections: Array<{ title: string; hint: string; cmds: Array<{ slash: string; desc: string }> }> = [
      {
        title: "Ежедневное",
        hint: "Routine за день.",
        cmds: [
          { slash: "/today", desc: "Утренний фокус: просрочка + готовые медиа + рекомендация." },
          { slash: "/quiz", desc: "Тест по активной теме или просроченной (атомарный файл в 40_тесты/)." },
          { slash: "/grade", desc: "Оценка решённого теста, апдейт уровня, автозаглушки по пробелам." },
          { slash: "/review", desc: "Self-check без теста: ответил руками — обновили confidence/next_review." },
          { slash: "/log", desc: "Запись о внесистемной активности в 60_журнал/<дата>.md." },
        ],
      },
      {
        title: "Знания",
        hint: "Строить корпус и проверять понимание.",
        cmds: [
          { slash: "/learn", desc: "Маршрут по области от нуля с топосортом по prereqs." },
          { slash: "/decompose", desc: "Задача → граф атомарных тем с калибровкой." },
          { slash: "/atomic-note", desc: "Создать одну заметку темы со скелетом L1-L5." },
          { slash: "/find", desc: "Grounded chat по NLM-нотбуку области (с цитатами)." },
          { slash: "/project", desc: "Мини-проект под темы с подтверждённым прогрессом." },
          { slash: "/mock-interview", desc: "Mock с persona FAANG, заземлён на корпус NLM." },
        ],
      },
      {
        title: "Медиа NLM",
        hint: "Долгие фоновые задачи в NotebookLM (10-30 мин).",
        cmds: [
          { slash: "/podcast", desc: "Audio overview (mp3) в _медиа/аудио/." },
          { slash: "/video", desc: "Video overview (mp4) в _медиа/видео/." },
          { slash: "/slide-deck", desc: "Slide deck (pdf) в _медиа/слайды/." },
          { slash: "/infographic", desc: "Инфографика (png one-pager) в _медиа/инфографика/." },
        ],
      },
      {
        title: "Сервис",
        hint: "Настройка vault.",
        cmds: [
          { slash: "/add-area", desc: "Добавить новую область знаний (одна форма)." },
          { slash: "/reset", desc: "Деструктивно очистить прогресс. Бэкап в .backups/." },
        ],
      },
    ];

    for (const sec of sections) {
      const block = root.createDiv({ cls: "guide-help-section" });
      block.createEl("h4", { text: sec.title });
      block.createEl("p", { cls: "guide-help-hint", text: sec.hint });
      const dl = block.createEl("dl", { cls: "guide-help-cmds" });
      for (const c of sec.cmds) {
        dl.createEl("dt", { text: c.slash });
        dl.createEl("dd", { text: c.desc });
      }
    }

    const tips = root.createDiv({ cls: "guide-help-section" });
    tips.createEl("h4", { text: "Подсказки" });
    const ul = tips.createEl("ul");
    ul.createEl("li", { text: "Settings → Guide → NotebookLM — provider, маппинг area → notebook, дефолты языка/формата для всех артефактов." });
    ul.createEl("li", { text: "Кнопки без активной темы используют контекст: какая заметка открыта в Obsidian." });
    ul.createEl("li", { text: "Долгий NLM job в фоне → frontmatter темы получит status: ready, секция допишется автоматически. Если ноут перезагрузили — recover в фоне подхватит при следующем тике." });
    ul.createEl("li", { text: "Reset не трогает профиль и areas, только прогресс и тесты. Бэкап автоматически." });
  }

  // ---------------------------------------------------------------------------
  // Запуск команды
  // ---------------------------------------------------------------------------

  async runCommand(cmd: GuideCommand) {
    if (this.session || this.mockInterview || this.pendingQuestion) {
      new Notice("Команда уже в работе. Дождись завершения или нажми Стоп.");
      return;
    }
    if (this.pendingForm) {
      new Notice("Сначала заверши текущую форму или нажми Стоп.");
      return;
    }

    const ctx = this.buildContext(cmd);
    if (cmd.needsActiveFile && !ctx.activeFileBasename) {
      new Notice(`${cmd.name}: открой заметку в редакторе сначала`);
      return;
    }

    if (cmd.id === "guide-review" && !isTopicPath(ctx.activeFilePath)) {
      new Notice("Guide: Review работает только с заметкой темы из 10_темы.");
      return;
    }

    if (isLocalNlmArtifactCommand(cmd.id) && isTopicPath(ctx.activeFilePath) && ctx.activeFileBasename) {
      await this.runLocalNlmArtifact(cmd, ctx.activeFileBasename);
      return;
    }

    if (cmd.id === "guide-nlm-recover") {
      await this.runLocalNlmRecover(cmd, isTopicPath(ctx.activeFilePath) ? ctx.activeFileBasename : undefined);
      return;
    }

    if (cmd.id === "guide-add-area" && !ctx.extraArgs?.name) {
      this.startLocalForm("add-area", cmd, "name");
      return;
    }

    if (cmd.id === "guide-learn" && !ctx.extraArgs?.area) {
      this.startLocalForm("learn", cmd, "learn_area");
      return;
    }

    if (cmd.id === "guide-atomic" && !isTopicPath(ctx.activeFilePath) && !ctx.extraArgs?.name) {
      this.startLocalForm("atomic", cmd, "atomic_name");
      return;
    }

    if (cmd.id === "guide-decompose" && !ctx.extraArgs?.task) {
      this.startLocalForm("decompose", cmd, "decompose_task");
      return;
    }

    if (cmd.id === "guide-find" && !ctx.extraArgs?.query) {
      this.startLocalForm("find", cmd, "find_query");
      return;
    }

    if (cmd.id === "guide-log" && !ctx.extraArgs?.text) {
      this.startLocalForm("log", cmd, "log_text");
      return;
    }

    if (cmd.id === "guide-mock-interview" && !ctx.extraArgs?.area) {
      this.startLocalForm("mock-interview", cmd, "mock_area");
      return;
    }

    const prompt = cmd.buildPrompt(ctx);
    if (!prompt) {
      new Notice(`${cmd.name}: не удалось собрать prompt`);
      return;
    }

    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      new Notice("Корень репо guide не найден. Открой Settings → Guide.");
      return;
    }
    if (!this.plugin.isConfigured()) {
      new Notice("Guide provider не настроен. Открой Settings → Guide.");
      return;
    }

    this.currentCommand = cmd;
    this.startedAt = Date.now();
    this.clearMessages();
    this.addSystemMessage(`Запускаю ${cmd.slashCommand}…`);
    this.addUserMessage(prompt);

    this.headerTitleEl.setText(cmd.name);
    this.headerSpinnerEl.style.display = "";
    this.headerStopBtn.style.display = "";
    this.actionEl.style.display = "";
    this.actionTextEl.setText("Готовлю сессию…");
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.setAttr("placeholder", `Ждём ${providerLabel(this.plugin.settings.provider)}…`);
    this.inputEl.disabled = true;
    this.startTimer();

    this.session = createGuideSession({
      provider: this.plugin.settings.provider,
      claudePath: this.plugin.claudePath,
      claudeModel: this.plugin.settings.claudeSmartModel === "default" ? "" : this.plugin.settings.claudeSmartModel,
      codexPath: this.plugin.codexPath,
      codexModel: this.plugin.settings.codexSmartModel === "auto" ? "" : this.plugin.settings.codexSmartModel,
      codexSandbox: codexSandboxForPrompt(prompt),
      repoRoot,
      prompt,
    });

    this.session.on((e) => this.onEvent(e));
    this.setCommandButtonsDisabled(true);
    this.session.start();
  }

  // ---------------------------------------------------------------------------
  // Локальные формы команд
  // ---------------------------------------------------------------------------

  private startLocalForm(kind: LocalFormKind, cmd: GuideCommand, step: LocalFormStep) {
    this.currentCommand = cmd;
    this.pendingForm = { kind, cmd, step, values: {} };
    this.clearMessages();
    this.headerTitleEl.setText(cmd.name);
    this.headerStatusEl.setText("заполни параметры");
    this.headerSpinnerEl.style.display = "none";
    this.headerStopBtn.style.display = "";
    this.actionEl.style.display = "none";
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.disabled = false;
    this.setCommandButtonsDisabled(true);
    this.askLocalFormStep();
  }

  private mockAreaOptions(): string[] {
    if (!this.plugin.repoRoot) return [];
    try {
      const list = areasWithNotebooks(this.plugin.repoRoot);
      return list.length > 0 ? list : ["(нет настроенных областей в nlm.md)"];
    } catch {
      return [];
    }
  }

  private askLocalFormStep() {
    const form = this.pendingForm;
    if (!form) return;

    const questions: Record<LocalFormStep, { message: string; placeholder: string; options?: string[] }> = {
      name: {
        message: "Имя новой области? Без пробелов, например `rust`, `go`, `machine-learning`.",
        placeholder: "Например: rust",
      },
      color: {
        message: "Цвет для графа Obsidian? Можно названием или hex.",
        placeholder: "Например: ржавый или #a0522d",
        options: ["ржавый", "синий", "зелёный", "оранжевый", "фиолетовый"],
      },
      target_level: {
        message: "Целевой уровень по умолчанию?",
        placeholder: "Выбери L3/L4/L5 или введи 1-5",
        options: ["L3", "L4", "L5"],
      },
      language: {
        message: "Основной язык кода для области? Если не применимо, пропусти.",
        placeholder: "Например: Rust или Пропустить",
        options: ["Пропустить", "Kotlin", "Java", "Rust", "Go", "Python"],
      },
      description: {
        message: "Короткое описание области для таблицы. Можно пропустить, агент сгенерирует сам.",
        placeholder: "Например: Rust: ownership, borrow checker, async, экосистема",
        options: ["Пропустить"],
      },
      learn_area: {
        message: "Какую область учим? Можно существующую из areas.md или новую, например `kafka`, `rust`, `postgres`.",
        placeholder: "Например: kafka",
      },
      learn_target_level: {
        message: "До какого уровня строить маршрут?",
        placeholder: "Выбери L3/L4/L5 или введи 1-5",
        options: ["L3", "L4", "L5"],
      },
      atomic_name: {
        message: "Название новой атомарной темы? Если откроешь существующую тему из 10_темы, команда возьмёт её автоматически.",
        placeholder: "Например: kafka consumer group rebalancing",
      },
      decompose_task: {
        message: "Опиши задачу или цель в свободной форме. Откуда задача всплыла, что нужно сделать, какой результат ждёшь.",
        placeholder: "Например: нужно сделать exactly-once consumer для платёжного топика в Kafka",
      },
      find_query: {
        message: "Что искать в библиотеке NLM? Если активна заметка темы — область возьмётся из неё, иначе агент спросит.",
        placeholder: "Например: что Клеппман пишет про conflict resolution в multi-leader",
      },
      log_text: {
        message: "Что зафиксировать? Можно с [[ссылками на темы]].",
        placeholder: "Например: прослушал подкаст [[Репликация]] в метро, понял sync/async",
      },
      mock_area: {
        message: "По какой области проводим mock? Корпус берётся из соответствующего NLM-notebook'а, поэтому показаны только области с notebook_id в nlm.md.",
        placeholder: "Введи name области или выбери из списка",
        options: this.mockAreaOptions(),
      },
    };

    const q = questions[form.step];
    this.renderLocalQuestion(q.message, q.options);
    this.inputEl.value = "";
    this.inputEl.disabled = false;
    this.inputEl.setAttr("placeholder", q.placeholder);
    this.inputEl.focus();
  }

  private renderLocalQuestion(message: string, options?: string[]) {
    const msgEl = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-assistant" });
    msgEl.createDiv({ cls: "guide-msg-header", text: "guide спрашивает" });
    msgEl.createDiv({ cls: "guide-msg-body", text: message });

    if (options && options.length > 0) {
      const optsEl = msgEl.createDiv({ cls: "guide-options" });
      for (const opt of options) {
        const btn = optsEl.createEl("button", { cls: "guide-option-btn", text: opt });
        btn.onclick = () => this.submitLocalFormValue(opt);
      }
    }

    this.scrollToBottom();
  }

  private submitLocalFormValue(raw: string) {
    const form = this.pendingForm;
    if (!form) return;
    const value = raw.trim();
    if (!value) return;

    this.addUserMessage(value);

    if (form.step === "name") {
      if (!/^[A-Za-z0-9а-яА-ЯёЁ_-]+$/.test(value)) {
        this.addSystemMessage("Имя area должно быть без пробелов: буквы, цифры, дефис или underscore.");
        this.askLocalFormStep();
        return;
      }
      form.values.name = value;
      form.step = "color";
    } else if (form.step === "color") {
      form.values.color = value;
      form.step = "target_level";
    } else if (form.step === "target_level") {
      const level = value.replace(/^L/i, "");
      if (!/^[1-5]$/.test(level)) {
        this.addSystemMessage("target_level должен быть числом 1-5.");
        this.askLocalFormStep();
        return;
      }
      form.values.target_level = level;
      form.step = "language";
    } else if (form.step === "language") {
      if (!isSkip(value)) form.values.language = value;
      form.step = "description";
    } else if (form.step === "description") {
      if (!isSkip(value)) form.values.description = value;
      void this.finishLocalForm();
      return;
    } else if (form.step === "learn_area") {
      if (!/^[A-Za-z0-9а-яА-ЯёЁ_. -]+$/.test(value)) {
        this.addSystemMessage("Area должна быть коротким названием без спецсимволов.");
        this.askLocalFormStep();
        return;
      }
      form.values.area = value;
      form.step = "learn_target_level";
    } else if (form.step === "learn_target_level") {
      const level = value.replace(/^L/i, "");
      if (!/^[1-5]$/.test(level)) {
        this.addSystemMessage("target_level должен быть числом 1-5.");
        this.askLocalFormStep();
        return;
      }
      form.values.target_level = level;
      void this.finishLocalForm();
      return;
    } else if (form.step === "atomic_name") {
      form.values.name = value;
      void this.finishLocalForm();
      return;
    } else if (form.step === "decompose_task") {
      form.values.task = value;
      void this.finishLocalForm();
      return;
    } else if (form.step === "find_query") {
      form.values.query = value;
      void this.finishLocalForm();
      return;
    } else if (form.step === "log_text") {
      form.values.text = value;
      void this.finishLocalForm();
      return;
    } else if (form.step === "mock_area") {
      form.values.area = value;
      void this.finishLocalForm();
      return;
    }

    this.askLocalFormStep();
  }

  private async finishLocalForm() {
    const form = this.pendingForm;
    if (!form) return;
    this.pendingForm = null;

    if (form.kind === "mock-interview") {
      await this.runLocalMockInterview(form.cmd, form.values.area);
      return;
    }

    const prompt = form.cmd.buildPrompt({
      ...this.buildContext(form.cmd),
      extraArgs: form.values,
    });
    if (!prompt) {
      new Notice(`Не удалось собрать ${form.cmd.slashCommand}`);
      this.cleanupAfterSession();
      return;
    }

    this.addSystemMessage("Параметры собраны, запускаю агента");
    await this.runWithPrompt(form.cmd, prompt);
  }

  stopSession() {
    const session = this.session;
    if (session) {
      session.stop();
      this.addSystemMessage("Остановлено пользователем");
    }
    if (this.mockInterview || this.mockProcess) {
      this.stopMockProcess();
      this.addSystemMessage("Mock interview остановлен");
    }
    if (this.pendingForm) {
      this.addSystemMessage("Форма отменена");
    }
    this.forceIdleAfterStop();
  }

  private cleanupAfterSession() {
    this.session = null;
    // currentCommand НЕ сбрасываем, если есть pendingQuestion — он нужен для continueAfterQuestion.
    if (!this.pendingQuestion && !this.pendingForm) this.currentCommand = null;
    this.acceptingFollowUp = false;
    this.stopTimer();
    if (!this.mockInterview) this.mockProcess = null;
    this.headerSpinnerEl.style.display = "none";
    this.headerStopBtn.style.display = "none";
    if (this.pendingQuestion || this.pendingForm) {
      // Ждём клика — оставляем поле ввода активным для свободного ответа.
      this.inputAreaEl.removeClass("disabled");
      this.inputEl.disabled = false;
      if (!this.pendingForm) this.inputEl.setAttr("placeholder", "Кликни вариант или напиши свой ответ…");
    } else {
      this.actionEl.style.display = "none";
      this.inputAreaEl.addClass("disabled");
      this.inputEl.disabled = true;
      this.inputEl.value = "";
      this.inputEl.setAttr("placeholder", "Выбери команду наверху, чтобы начать");
    }
    this.setCommandButtonsDisabled(Boolean(this.session || this.mockInterview || this.pendingQuestion || this.pendingForm));
  }

  private forceIdleAfterStop() {
    this.mockRequestSeq++;
    this.session = null;
    this.mockInterview = null;
    this.mockProcess = null;
    this.pendingQuestion = null;
    this.pendingForm = null;
    this.currentCommand = null;
    this.acceptingFollowUp = false;
    this.stopTimer();

    this.headerSpinnerEl.style.display = "none";
    this.headerStopBtn.style.display = "none";
    this.headerStatusEl.setText("остановлено");
    this.actionEl.style.display = "none";
    this.inputAreaEl.addClass("disabled");
    this.inputEl.disabled = true;
    this.inputEl.value = "";
    this.inputEl.setAttr("placeholder", "Выбери команду наверху, чтобы начать");
    this.setCommandButtonsDisabled(false);
  }

  // ---------------------------------------------------------------------------
  // События сессии
  // ---------------------------------------------------------------------------

  private onEvent(e: SessionEvent) {
    switch (e.type) {
      case "started":
        this.headerStatusEl.setText("сессия активна");
        this.setAction("activity", "Работает…");
        break;

      case "tool_use":
        this.setAction(toolIcon(e.toolName), describeTool(e.toolName, e.input));
        break;

      case "tool_result":
        // Действие закончилось — ждём следующее или текст.
        this.setAction("activity", "Думает…");
        break;

      case "assistant_text":
        // Промежуточный текст ассистента (между tool_use). Не показываем как
        // отдельное сообщение, чтобы не дублировать с финальным JSON.
        // Но если в нём есть нон-JSON предложения — это может быть «думаю вслух».
        // Для UX-чистоты опустим в MVP.
        break;

      case "question":
        // Вопрос: процесс остаётся живым (stdin открыт), ждём пока юзер кликнет.
        this.handleQuestion(e.message, e.options);
        // НЕ убиваем процесс — sendAnswer попытается multi-turn в нём.
        this.stopTimer();
        this.headerSpinnerEl.style.display = "none";
        this.headerStopBtn.style.display = "";
        break;

      case "result":
        // Финальный JSON получен: текущий UI не имеет свободного follow-up чата,
        // поэтому закрываем provider автоматически. Вопросы/options живут отдельно.
        this.handleResult(e.payload);
        break;

      case "text_final":
        this.handleTextFinal(e.text, e.parsedOptions);
        break;

      case "raw_text":
        this.addSystemMessage(e.text);
        break;

      case "error":
        this.addResultMessage({ status: "error", message: e.message });
        if (this.session) this.session.stop();
        break;

      case "exit":
        // Процесс реально завершился — финальный cleanup UI.
        this.cleanupAfterSession();
        break;
    }
  }

  private handleQuestion(message: string, options?: string[]) {
    this.pendingQuestion = { message, options };
    this.setAction("message-circle-question", "Ждёт твой ответ");
    this.setCommandButtonsDisabled(true);

    const msgEl = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-assistant" });
    msgEl.createDiv({ cls: "guide-msg-header", text: "guide спрашивает" });
    msgEl.createDiv({ cls: "guide-msg-body", text: message });

    if (options && options.length > 0) {
      const optsEl = msgEl.createDiv({ cls: "guide-options" });
      for (const opt of options) {
        const btn = optsEl.createEl("button", { cls: "guide-option-btn", text: opt });
        btn.onclick = () => this.sendAnswer(opt);
      }
    }

    // Процесс остаётся жив (stdin открыт для multi-turn). Разблокируем textarea
    // прямо здесь — иначе она остаётся disabled до case "exit", который не придёт.
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.disabled = false;
    this.inputEl.setAttr("placeholder", "Кликни вариант или напиши свой ответ…");
    this.inputEl.focus();

    this.scrollToBottom();
  }

  private sendAnswer(answer: string) {
    const cmd = this.currentCommand;
    if (!cmd) return;
    const question = this.pendingQuestion?.message || "(вопрос)";
    this.addUserMessage(answer);
    this.pendingQuestion = null;

    if (this.mockInterview) {
      void this.continueLocalMockInterview(answer);
      return;
    }

    // Сначала пробуем multi-turn в том же процессе — provider продолжит с контекстом.
    if (this.session && this.session.isAlive()) {
      const ok = this.session.respondToQuestion(answer);
      if (ok) {
        this.startedAt = Date.now();
        this.headerSpinnerEl.style.display = "";
        this.headerStopBtn.style.display = "";
        this.actionEl.style.display = "";
        this.actionTextEl.setText("Думает…");
        this.inputEl.disabled = true;
        this.inputEl.setAttr("placeholder", `Ждём ${providerLabel(this.plugin.settings.provider)}…`);
        this.startTimer();
        return;
      }
    }

    // Fallback: процесс умер, стартуем новую сессию с контекстом в prompt.
    this.continueAfterQuestion(cmd, question, answer);
  }

  private async continueAfterQuestion(cmd: GuideCommand, question: string, answer: string) {
    const ctx = this.buildContext(cmd);
    const basePrompt = cmd.buildPrompt(ctx);
    if (!basePrompt) { new Notice("Не удалось пересобрать prompt"); return; }
    const enriched = `${basePrompt}\n\n(Ты ранее задал вопрос: "${question}". Мой ответ: "${answer}". Продолжай и финализируй JSON-result, без новых вопросов если возможно.)`;
    this.addSystemMessage("Сессия закрылась — стартую новую с контекстом");
    await this.runWithPrompt(cmd, enriched);
  }

  private submitInput() {
    const text = this.inputEl.value.trim();
    if (!text) return;
    this.inputEl.value = "";
    if (this.pendingForm) {
      this.submitLocalFormValue(text);
      return;
    }
    if (this.pendingQuestion) {
      this.sendAnswer(text);
    }
  }

  private handleResult(payload: GuideResult) {
    this.addResultMessage(payload);
    const t = ((Date.now() - this.startedAt) / 1000).toFixed(0);
    this.headerStatusEl.setText(`готово за ${t}s`);
    this.stopTimer();
    this.headerSpinnerEl.style.display = "none";
    this.actionEl.style.display = "none";
    this.finishSessionAutomatically();
  }

  // Агент написал ответ обычным текстом без финального JSON (и без JSON-маркера question).
  // Показываем как нормальное сообщение, options как кнопки.
  private handleTextFinal(text: string, parsedOptions?: string[]) {
    const cmd = this.currentCommand;
    const msgEl = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-assistant" });
    msgEl.createDiv({ cls: "guide-msg-header", text: "guide" });
    msgEl.createDiv({ cls: "guide-msg-body", text });

    if (parsedOptions && parsedOptions.length >= 2 && cmd) {
      const optsEl = msgEl.createDiv({ cls: "guide-options" });
      for (const opt of parsedOptions) {
        const btn = optsEl.createEl("button", { cls: "guide-option-btn", text: opt });
        btn.onclick = () => {
          // Если процесс ещё жив — multi-turn. Иначе новая сессия.
          if (this.session && this.session.isAlive() && this.session.respondToQuestion(opt)) {
            this.addUserMessage(opt);
            this.startedAt = Date.now();
            this.startTimer();
            this.headerSpinnerEl.style.display = "";
            this.actionEl.style.display = "";
            this.actionTextEl.setText("Думает…");
          } else {
            this.continueWithChoice(cmd, opt);
          }
        };
      }
    }

    msgEl.createDiv({
      cls: "guide-result-next",
      text: "Этот ответ — обычный текст без JSON-маркера. Кликни вариант, чтобы продолжить.",
    });

    const t = ((Date.now() - this.startedAt) / 1000).toFixed(0);
    const keepsSessionForChoice = Boolean(parsedOptions && parsedOptions.length >= 2 && cmd);
    this.headerStatusEl.setText(keepsSessionForChoice ? `текст за ${t}s · ждёт выбор` : `текст за ${t}s`);
    if (!keepsSessionForChoice) this.finishSessionAutomatically();
    this.scrollToBottom();
  }

  private finishSessionAutomatically() {
    const session = this.session;
    if (!session || !session.isAlive()) return;
    this.addSystemMessage("Сессия завершена автоматически");
    session.stop();
  }

  // Перезапустить ту же команду с подсказкой «мой выбор — X».
  // Новый процесс получит контекст через initial prompt.
  private async continueWithChoice(cmd: GuideCommand, choice: string) {
    const ctx = this.buildContext(cmd);
    const basePrompt = cmd.buildPrompt(ctx);
    if (!basePrompt) {
      new Notice("Не удалось пересобрать prompt");
      return;
    }
    const enriched = `${basePrompt} — мой ответ на предыдущий вопрос: "${choice}". Продолжай и финализируй JSON.`;
    await this.runWithPrompt(cmd, enriched);
  }

  private async runWithPrompt(cmd: GuideCommand, prompt: string) {
    if (this.session) { new Notice("Команда уже в работе"); return; }
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot || !this.plugin.isConfigured()) { new Notice("Guide не настроен"); return; }

    this.currentCommand = cmd;
    this.startedAt = Date.now();
    this.addUserMessage(prompt);
    this.headerTitleEl.setText(cmd.name);
    this.headerSpinnerEl.style.display = "";
    this.headerStopBtn.style.display = "";
    this.actionEl.style.display = "";
    this.actionTextEl.setText("Готовлю сессию…");
    this.inputEl.disabled = true;
    this.startTimer();

    this.session = createGuideSession({
      provider: this.plugin.settings.provider,
      claudePath: this.plugin.claudePath,
      claudeModel: this.plugin.settings.claudeSmartModel === "default" ? "" : this.plugin.settings.claudeSmartModel,
      codexPath: this.plugin.codexPath,
      codexModel: this.plugin.settings.codexSmartModel === "auto" ? "" : this.plugin.settings.codexSmartModel,
      codexSandbox: codexSandboxForPrompt(prompt),
      repoRoot,
      prompt,
    });
    this.session.on((e) => this.onEvent(e));
    this.setCommandButtonsDisabled(true);
    this.session.start();
  }

  private async runLocalNlmArtifact(cmd: GuideCommand, topic: string) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      new Notice("Корень репо guide не найден. Открой Settings → Guide.");
      return;
    }

    const spec = localNlmArtifactSpec(cmd.id);
    if (!spec) return;

    const script = path.join(repoRoot, "bin", spec.script);
    const topicPath = path.join(repoRoot, "vault", "10_темы", `${topic}.md`);

    this.currentCommand = cmd;
    this.clearMessages();
    this.headerTitleEl.setText(cmd.name);
    this.headerSpinnerEl.style.display = "none";
    this.headerStopBtn.style.display = "none";
    this.headerStatusEl.setText("локальный запуск");
    this.actionEl.style.display = "none";
    this.inputAreaEl.addClass("disabled");
    this.inputEl.disabled = true;
    this.addSystemMessage(`Запускаю ${cmd.slashCommand} в фоне`);
    this.addUserMessage(`${cmd.slashCommand} [[${topic}]]`);

    if (!fs.existsSync(script)) {
      this.addResultMessage({
        status: "error",
        command: cmd.slashCommand.slice(1),
        message: `Скрипт не найден: bin/${spec.script}`,
      });
      this.cleanupAfterSession();
      return;
    }
    if (!fs.existsSync(topicPath)) {
      this.addResultMessage({
        status: "error",
        command: cmd.slashCommand.slice(1),
        message: `Тема не найдена: [[${topic}]]`,
      });
      this.cleanupAfterSession();
      return;
    }

    const note = fs.readFileSync(topicPath, "utf8");
    const pendingRe = new RegExp(`^${spec.statusField}:\\s*pending\\s*$`, "m");
    if (pendingRe.test(note)) {
      this.addResultMessage({
        status: "ok",
        command: cmd.slashCommand.slice(1),
        updated: [`vault/10_темы/${topic}.md`],
        message: `${spec.label} по [[${topic}]] уже генерируется.`,
        next_action: "Дождись обновления статуса в заметке",
      });
      this.cleanupAfterSession();
      return;
    }

    try {
      const child = spawn(script, [topic], {
        cwd: repoRoot,
        detached: true,
        stdio: "ignore",
        env: this.plugin.guideProcessEnv(),
      });
      child.unref();
    } catch (err) {
      this.addResultMessage({
        status: "error",
        command: cmd.slashCommand.slice(1),
        message: `Не удалось запустить bin/${spec.script}: ${(err as Error).message}`,
      });
      this.cleanupAfterSession();
      return;
    }

    this.addResultMessage({
      status: "ok",
      command: cmd.slashCommand.slice(1),
      updated: [`vault/10_темы/${topic}.md`],
      next_action: "Проверь статус в заметке через несколько минут",
      message: `${spec.label} по [[${topic}]] запущен в фоне.`,
    });
    this.cleanupAfterSession();
  }

  private async runLocalNlmRecover(cmd: GuideCommand, topic?: string) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      new Notice("Корень репо guide не найден. Открой Settings → Guide.");
      return;
    }

    const script = path.join(repoRoot, "bin", "nlm-recover.sh");
    this.currentCommand = cmd;
    this.clearMessages();
    this.headerTitleEl.setText(cmd.name);
    this.headerSpinnerEl.style.display = "none";
    this.headerStopBtn.style.display = "none";
    this.headerStatusEl.setText("локальная проверка");
    this.actionEl.style.display = "none";
    this.inputAreaEl.addClass("disabled");
    this.inputEl.disabled = true;
    this.addSystemMessage("Проверяю скачанные NLM-медиа и заметки");
    this.addUserMessage(topic ? `/nlm-recover [[${topic}]]` : "/nlm-recover");

    if (!fs.existsSync(script)) {
      this.addResultMessage({ status: "error", command: "nlm-recover", message: "Скрипт не найден: bin/nlm-recover.sh" });
      this.cleanupAfterSession();
      return;
    }

    const res = spawnSync(script, topic ? [topic] : [], {
      cwd: repoRoot,
      encoding: "utf8",
      env: this.plugin.guideProcessEnv(),
    });
    const stdout = res.stdout || "";
    const stderr = res.stderr || "";
    const updated = stdout.split("\n")
      .map((line) => line.match(/^\s*-\s+(vault\/.+)$/)?.[1])
      .filter((x): x is string => Boolean(x));

    this.addResultMessage({
      status: res.status === 0 ? "ok" : "error",
      command: "nlm-recover",
      updated,
      message: res.status === 0 ? "NLM media recovery complete" : (stderr.trim() || stdout.trim() || "nlm-recover failed"),
    });
    this.cleanupAfterSession();
  }

  private async runLocalMockInterview(cmd: GuideCommand, area: string) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      new Notice("Корень репо guide не найден. Открой Settings → Guide.");
      return;
    }

    const script = path.join(repoRoot, "bin", "nlm-mock-interview.sh");
    this.currentCommand = cmd;
    this.clearMessages();
    this.headerTitleEl.setText(cmd.name);
    this.headerStatusEl.setText("старт mock");
    this.headerSpinnerEl.style.display = "";
    this.headerStopBtn.style.display = "";
    this.actionEl.style.display = "";
    this.actionTextEl.setText("Создаю NLM conversation…");
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.disabled = true;
    this.inputEl.setAttr("placeholder", "Ждём NotebookLM…");
    this.setCommandButtonsDisabled(true);
    this.addSystemMessage("Запускаю mock interview через NotebookLM");
    this.addUserMessage(`/mock-interview area=${area}`);

    if (!fs.existsSync(script)) {
      this.addResultMessage({ status: "error", command: "mock-interview", message: "Скрипт не найден: bin/nlm-mock-interview.sh" });
      this.cleanupAfterSession();
      return;
    }

    const token = ++this.mockRequestSeq;
    this.mockInterview = { area, conversationId: "", requestToken: token };
    this.startedAt = Date.now();
    this.startTimer();

    const res = await this.runMockScript(["init", area]);
    if (!this.mockInterview || this.mockInterview.requestToken !== token) return;

    this.stopTimer();
    this.headerSpinnerEl.style.display = "none";
    this.actionEl.style.display = "none";

    if (res.status !== 0) {
      this.addResultMessage({
        status: "error",
        command: "mock-interview",
        message: firstOutputLine(res.stderr || res.stdout) || "NotebookLM mock init failed",
      });
      this.mockInterview = null;
      this.cleanupAfterSession();
      return;
    }

    const parsed = parseJsonObject(res.stdout);
    const conversationId = typeof parsed?.conversation_id === "string" ? parsed.conversation_id : "";
    const question = typeof parsed?.question === "string" ? parsed.question.trim() : "";
    if (!conversationId || !question) {
      this.addResultMessage({
        status: "error",
        command: "mock-interview",
        message: "NotebookLM не вернул conversation_id или первый вопрос.",
      });
      this.mockInterview = null;
      this.cleanupAfterSession();
      return;
    }

    this.mockInterview.conversationId = conversationId;
    this.headerStatusEl.setText("ждёт ответ");
    this.renderMockQuestion(question);
  }

  private async continueLocalMockInterview(answer: string) {
    const state = this.mockInterview;
    if (!state) return;

    if (isStopAnswer(answer)) {
      this.addResultMessage({
        status: "ok",
        command: "mock-interview",
        message: `Mock interview по area=${state.area} завершён.`,
      });
      this.mockInterview = null;
      this.cleanupAfterSession();
      return;
    }

    if (!state.conversationId) {
      this.addResultMessage({ status: "error", command: "mock-interview", message: "Нет conversation_id для продолжения mock." });
      this.mockInterview = null;
      this.cleanupAfterSession();
      return;
    }

    const token = ++this.mockRequestSeq;
    state.requestToken = token;
    this.startedAt = Date.now();
    this.startTimer();
    this.headerSpinnerEl.style.display = "";
    this.headerStopBtn.style.display = "";
    this.headerStatusEl.setText("NLM отвечает");
    this.actionEl.style.display = "";
    this.actionTextEl.setText("Продолжаю тот же NLM conversation…");
    this.inputEl.disabled = true;
    this.inputEl.setAttr("placeholder", "Ждём NotebookLM…");

    const res = await this.runMockScript(["continue", state.area, state.conversationId, answer]);
    if (!this.mockInterview || this.mockInterview.requestToken !== token) return;

    this.stopTimer();
    this.headerSpinnerEl.style.display = "none";
    this.actionEl.style.display = "none";

    if (res.status !== 0) {
      this.addResultMessage({
        status: "error",
        command: "mock-interview",
        message: firstOutputLine(res.stderr || res.stdout) || "NotebookLM mock continue failed",
      });
      this.mockInterview = null;
      this.cleanupAfterSession();
      return;
    }

    const parsed = parseJsonObject(res.stdout);
    const nextConversationId = typeof parsed?.conversation_id === "string" ? parsed.conversation_id : "";
    const response = typeof parsed?.response === "string" ? parsed.response.trim() : "";
    if (nextConversationId) this.mockInterview.conversationId = nextConversationId;
    if (!response) {
      this.addResultMessage({ status: "error", command: "mock-interview", message: "NotebookLM вернул пустой ответ." });
      this.mockInterview = null;
      this.cleanupAfterSession();
      return;
    }

    const parts = splitMockResponse(response);
    if (parts.feedback) this.addAssistantMessage(parts.feedback, "nlm");
    this.renderMockQuestion(parts.nextQuestion || response);
  }

  private runMockScript(args: string[]): Promise<{ status: number; stdout: string; stderr: string }> {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) return Promise.resolve({ status: 1, stdout: "", stderr: "repo root is not configured" });
    const script = path.join(repoRoot, "bin", "nlm-mock-interview.sh");
    return new Promise((resolve) => {
      const child = spawn(script, args, {
        cwd: repoRoot,
        env: this.plugin.guideProcessEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.mockProcess = child;
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
      child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
      child.on("error", (err) => {
        if (this.mockProcess === child) this.mockProcess = null;
        resolve({ status: 1, stdout, stderr: err.message });
      });
      child.on("close", (code) => {
        if (this.mockProcess === child) this.mockProcess = null;
        resolve({ status: code ?? 0, stdout, stderr });
      });
    });
  }

  private stopMockProcess() {
    const proc = this.mockProcess;
    this.mockProcess = null;
    if (!proc || proc.killed) return;
    try { proc.kill("SIGTERM"); } catch {}
    window.setTimeout(() => {
      if (!proc.killed) {
        try { proc.kill("SIGKILL"); } catch {}
      }
    }, 1500);
  }

  // ---------------------------------------------------------------------------
  // Сообщения
  // ---------------------------------------------------------------------------

  private clearMessages() {
    this.messagesEl.empty();
  }

  private renderEmptyState() {
    const empty = this.messagesEl.createDiv({ cls: "guide-empty" });
    empty.createDiv({ cls: "guide-empty-title", text: "Guide готов к сессии" });
    empty.createDiv({
      cls: "guide-empty-text",
      text: "Выбери команду сверху. Если команде нужны параметры, плагин спросит их до запуска агента.",
    });
    empty.createDiv({
      cls: "guide-empty-text",
      text: "Review и quiz используют активную заметку только если это тема из 10_темы.",
    });
  }

  private addSystemMessage(text: string) {
    this.messagesEl.createDiv({ cls: "guide-msg guide-msg-system", text });
    this.scrollToBottom();
  }

  private addUserMessage(text: string) {
    const el = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-user" });
    el.createDiv({ cls: "guide-msg-header", text: "ты" });
    el.createDiv({ cls: "guide-msg-body", text });
    this.scrollToBottom();
  }

  private addAssistantMessage(text: string, header = "guide") {
    const el = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-assistant" });
    el.createDiv({ cls: "guide-msg-header", text: header });
    el.createDiv({ cls: "guide-msg-body", text });
    this.scrollToBottom();
  }

  private renderMockQuestion(question: string) {
    this.pendingQuestion = { message: question };
    this.addAssistantMessage(question, "nlm спрашивает");
    this.headerStatusEl.setText("ждёт ответ");
    this.setAction("message-circle-question", "Ждёт твой ответ");
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.disabled = false;
    this.inputEl.value = "";
    this.inputEl.setAttr("placeholder", "Напиши ответ или «стоп»…");
    this.inputEl.focus();
    this.setCommandButtonsDisabled(true);
  }

  private addResultMessage(r: GuideResult) {
    const cls = r.status === "ok" ? "guide-msg-result-ok"
      : r.status === "error" ? "guide-msg-result-error"
      : "guide-msg-result-cancelled";
    const el = this.messagesEl.createDiv({ cls: `guide-msg guide-msg-assistant ${cls}` });
    el.createDiv({ cls: "guide-msg-header", text: r.status });
    el.createDiv({ cls: "guide-msg-body", text: r.message || "(без сообщения)" });

    const listSection = (title: string, items?: string[]) => {
      if (!items || items.length === 0) return;
      const section = el.createDiv({ cls: "guide-result-section" });
      section.createDiv({ cls: "guide-result-section-title", text: title });
      for (const it of items) {
        const linkable = title === "created" || title === "updated";
        const link = section.createDiv({ cls: linkable ? "guide-result-link" : "", text: it });
        if (linkable) {
          link.onclick = () => this.openFile(it);
        }
      }
    };

    listSection("created", r.created);
    listSection("updated", r.updated);
    listSection("decisions", r.decisions);
    listSection("warnings", r.warnings);

    if (r.next_action) {
      el.createDiv({ cls: "guide-result-next", text: `→ ${r.next_action}` });
    }
    this.scrollToBottom();
  }

  private async openFile(relPath: string) {
    const vaultRel = relPath.replace(/^vault\//, "");
    const file = this.app.vault.getAbstractFileByPath(vaultRel);
    if (file && file instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(file);
    } else {
      new Notice(`Не нашёл ${vaultRel} в vault`);
    }
  }

  private setAction(icon: string, text: string) {
    this.actionEl.style.display = "";
    this.actionIconEl.empty();
    setIcon(this.actionIconEl, icon);
    this.actionTextEl.setText(text);
  }

  private scrollToBottom() {
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  private setCommandButtonsDisabled(disabled: boolean) {
    for (const btn of this.commandButtons) {
      btn.disabled = disabled;
      btn.toggleAttribute("disabled", disabled);
      btn.setAttribute("aria-disabled", disabled ? "true" : "false");
    }
  }

  private beginControlsResize(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    this.resizeHandleEl.setPointerCapture?.(e.pointerId);
    const startY = e.clientY;
    const startHeight = this.controlsPanelEl.getBoundingClientRect().height;
    const rootHeight = this.containerEl.getBoundingClientRect().height || window.innerHeight;
    const minHeight = 56;
    const maxHeight = Math.max(minHeight, Math.floor(rootHeight * 0.65));

    const onMove = (move: PointerEvent) => {
      const next = clamp(startHeight + move.clientY - startY, minHeight, maxHeight);
      this.controlsPanelEl.style.height = `${next}px`;
      this.controlsPanelEl.style.flexBasis = `${next}px`;
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("guide-resizing");
    };

    document.body.classList.add("guide-resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  private resetControlsResize() {
    this.controlsPanelEl.style.height = "";
    this.controlsPanelEl.style.flexBasis = "";
  }

  // ---------------------------------------------------------------------------
  // Таймер
  // ---------------------------------------------------------------------------

  private startTimer() {
    this.stopTimer();
    const tick = () => {
      const t = Math.floor((Date.now() - this.startedAt) / 1000);
      this.headerStatusEl.setText(`${t}s`);
    };
    tick();
    this.timerHandle = window.setInterval(tick, 1000);
  }

  private stopTimer() {
    if (this.timerHandle != null) {
      window.clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Контекст команды
  // ---------------------------------------------------------------------------

  private buildContext(_cmd: GuideCommand): CommandContext {
    const file = this.app.workspace.getActiveFile();
    return {
      activeFileBasename: file?.basename,
      activeFilePath: file?.path,
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function shortLabel(cmd: GuideCommand): string {
  return cmd.slashCommand.replace(/^\//, "");
}

function providerLabel(provider: string): string {
  return provider === "codex-cli" ? "Codex" : "Claude";
}

function isSkip(value: string): boolean {
  return ["skip", "пропустить", "-", "нет", "none"].includes(value.trim().toLowerCase());
}

function isStopAnswer(value: string): boolean {
  return ["stop", "стоп", "достаточно", "закончить", "хватит", "finish", "end"].includes(value.trim().toLowerCase());
}

function isTopicPath(path?: string): boolean {
  return Boolean(path?.includes("10_темы/") || path?.includes("10_topics/"));
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {}

  const braceStart = trimmed.indexOf("{");
  const braceEnd = trimmed.lastIndexOf("}");
  if (braceStart >= 0 && braceEnd > braceStart) {
    try {
      const parsed = JSON.parse(trimmed.slice(braceStart, braceEnd + 1));
      return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
    } catch {}
  }
  return null;
}

function splitMockResponse(response: string): { feedback: string; nextQuestion: string } {
  const marker = response.match(/(?:^|\n)\s*СЛЕДУЮЩИЙ\s+ВОПРОС\s*:\s*/i);
  if (!marker || marker.index === undefined) return { feedback: response.trim(), nextQuestion: "" };
  const markerStart = marker.index;
  const questionStart = markerStart + marker[0].length;
  return {
    feedback: response.slice(0, markerStart).trim(),
    nextQuestion: response.slice(questionStart).trim(),
  };
}

function firstOutputLine(text: string): string {
  return text.split("\n").map((line) => line.trim()).find(Boolean) || "";
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isLocalNlmArtifactCommand(id: string): boolean {
  return Boolean(localNlmArtifactSpec(id));
}

function localNlmArtifactSpec(id: string): { script: string; statusField: string; label: string } | null {
  switch (id) {
    case "guide-podcast":
      return { script: "nlm-podcast.sh", statusField: "nlm_audio_status", label: "Подкаст" };
    case "guide-video":
      return { script: "nlm-video.sh", statusField: "nlm_video_status", label: "Видео" };
    case "guide-slide-deck":
      return { script: "nlm-slide-deck.sh", statusField: "nlm_slide_status", label: "Слайды" };
    case "guide-infographic":
      return { script: "nlm-infographic.sh", statusField: "nlm_infographic_status", label: "Инфографика" };
    default:
      return null;
  }
}

function codexSandboxForPrompt(prompt: string): "workspace-write" | "danger-full-access" {
  if (/^\/(podcast|video|slide-deck|infographic|find|mock-interview|atomic-note|learn|decompose|resources)\b/.test(prompt.trim())) {
    return "danger-full-access";
  }
  return "workspace-write";
}

function toolIcon(name: string): string {
  switch (name) {
    case "Read": return "file-text";
    case "Write": return "file-plus";
    case "Edit": return "edit-3";
    case "Glob": return "search";
    case "Grep": return "search";
    case "Bash": return "terminal";
    case "TodoWrite": return "list-checks";
    case "SendUserMessage": return "message-circle";
    default: return "activity";
  }
}

function describeTool(name: string, input: any): string {
  const trim = (s: string, n = 60) => s.length > n ? s.slice(0, n - 1) + "…" : s;
  switch (name) {
    case "Read":
    case "Edit":
    case "Write": {
      const p = input?.file_path as string | undefined;
      return p ? `${name}: ${trim(shortPath(p))}` : name;
    }
    case "Glob":
      return `Glob: ${trim(input?.pattern || "")}`;
    case "Grep":
      return `Grep: ${trim(input?.pattern || "")}`;
    case "Bash":
      return `Bash: ${trim(input?.command || "")}`;
    default:
      return name;
  }
}

function shortPath(p: string): string {
  return p.replace(/^.*\/vault\//, "vault/").replace(/^.*\/\.claude\//, ".claude/");
}
