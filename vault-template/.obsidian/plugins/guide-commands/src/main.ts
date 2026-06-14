import { Plugin, WorkspaceLeaf, Notice, PluginSettingTab, App, Setting } from "obsidian";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { GuideView, GUIDE_VIEW_TYPE } from "./view";
import { GUIDE_COMMANDS } from "./commands";
import { resolveRepoRoot, locateClaude, locateCodex, locateNotebooklm } from "./repo";
import { GuideProvider } from "./types";
import {
  nlmAuthCheck,
  nlmListNotebooks,
  nlmLoginSpawn,
  readAreas,
  readNlmConfig,
  writeNlmConfig,
  NlmNotebook,
  NlmConfig,
  NlmGlobals,
} from "./nlm";

interface GuideSettings {
  provider: GuideProvider;
  claudeBinOverride: string;
  codexBinOverride: string;
  claudeRankingModel: string;
  claudeSmartModel: string;
  codexRankingModel: string;
  codexSmartModel: string;
  codexModel?: string;
  repoRootOverride: string;
  notebooklmBinOverride: string;
  notebooksCache: NlmNotebook[];
}

const DEFAULT_SETTINGS: GuideSettings = {
  provider: "claude-code",
  claudeBinOverride: "",
  codexBinOverride: "",
  claudeRankingModel: "haiku",
  claudeSmartModel: "sonnet",
  codexRankingModel: "auto",
  codexSmartModel: "auto",
  repoRootOverride: "",
  notebooklmBinOverride: "",
  notebooksCache: [],
};

export default class GuidePlugin extends Plugin {
  declare settings: GuideSettings;
  repoRoot: string | null = null;
  claudePath: string | null = null;
  codexPath: string | null = null;
  notebooklmPath: string | null = null;
  private statusBarEl: HTMLElement | null = null;
  private nlmMaintenanceRunning = false;

  async onload() {
    await this.loadSettings();
    this.resolvePaths();

    this.registerView(GUIDE_VIEW_TYPE, (leaf: WorkspaceLeaf) => new GuideView(leaf, this));

    // Ribbon icon → открыть view.
    this.addRibbonIcon("sparkles", "Open Guide", () => this.activateView());

    // Команды в Cmd+P.
    this.addCommand({
      id: "guide-open-view",
      name: "Open Guide panel",
      callback: () => this.activateView(),
    });

    for (const cmd of GUIDE_COMMANDS) {
      this.addCommand({
        id: cmd.id,
        name: cmd.name,
        callback: async () => {
          const view = await this.activateView();
          if (view) await view.runCommand(cmd);
        },
      });
    }

    // Status bar — компактный индикатор.
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("guide-statusbar");
    this.renderStatusBar(this.isConfigured() ? "ready" : "missing");
    this.statusBarEl.onclick = () => this.activateView();

    this.addSettingTab(new GuideSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      void this.runNlmMaintenance("startup");
    });
    this.registerInterval(window.setInterval(() => {
      void this.runNlmMaintenance("interval");
    }, 60_000));
  }

  onunload() {
    // Obsidian сам уничтожит view при выгрузке.
  }

  async loadSettings() {
    const loaded = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULT_SETTINGS, loaded);
    if (!this.settings.codexSmartModel && typeof this.settings.codexModel === "string") {
      this.settings.codexSmartModel = this.settings.codexModel || "auto";
    }
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.resolvePaths();
    this.renderStatusBar(this.isConfigured() ? "ready" : "missing");
  }

  resolvePaths() {
    this.repoRoot = this.settings.repoRootOverride
      ? this.settings.repoRootOverride
      : resolveRepoRoot(this.app.vault);
    this.claudePath = locateClaude(this.settings.claudeBinOverride || undefined);
    this.codexPath = locateCodex(this.settings.codexBinOverride || undefined);
    this.notebooklmPath = locateNotebooklm(this.settings.notebooklmBinOverride || undefined);
  }

  async activateView(): Promise<GuideView | null> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(GUIDE_VIEW_TYPE)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) return null;
      await leaf.setViewState({ type: GUIDE_VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
    return leaf.view as GuideView;
  }

  private renderStatusBar(state: "ready" | "missing" | "running" | "ok" | "error") {
    if (!this.statusBarEl) return;
    this.statusBarEl.empty();
    const dot = this.statusBarEl.createSpan({ cls: "guide-statusbar-dot" });
    if (state === "running") dot.addClass("active");
    if (state === "ok") dot.addClass("ok");
    if (state === "error") dot.addClass("error");
    const label = this.statusBarEl.createSpan({
      text: state === "missing" ? "Guide: not configured" : `Guide: ${this.settings.provider}`,
    });
    label.style.fontSize = "11px";
  }

  isConfigured(): boolean {
    if (!this.repoRoot) return false;
    if (this.settings.provider === "codex-cli") return !!this.codexPath;
    return !!this.claudePath;
  }

  async runNlmMaintenance(reason: "startup" | "interval" | "manual" = "manual") {
    if (this.nlmMaintenanceRunning || !this.repoRoot) return;
    const script = path.join(this.repoRoot, "bin", "nlm-recover.sh");
    if (!safeExists(script)) return;

    this.nlmMaintenanceRunning = true;
    try {
      const res = spawnSync(script, [], {
        cwd: this.repoRoot,
        encoding: "utf8",
        env: this.guideProcessEnv(),
      });
      if (res.status !== 0 && reason === "manual") {
        new Notice(`NLM recover failed: ${(res.stderr || res.stdout || "").split("\n")[0]}`);
      }
      if (res.status === 0) {
        const leaf = this.app.workspace.getLeavesOfType(GUIDE_VIEW_TYPE)[0];
        let view = leaf?.view instanceof GuideView ? leaf.view : null;
        if (!view && this.isConfigured() && hasReadyNlmJob(this.repoRoot)) {
          view = await this.activateView();
        }
        if (view) void view.maybeFinalizeReadyNlmJob(reason);
      }
    } finally {
      this.nlmMaintenanceRunning = false;
    }
  }

  guideProcessEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, FORCE_COLOR: "0" };
    const pathParts = [
      this.notebooklmPath ? path.dirname(this.notebooklmPath) : "",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      process.env.HOME ? path.join(process.env.HOME, ".local", "bin") : "",
      process.env.PATH || "",
    ].filter(Boolean);
    env.PATH = pathParts.join(path.delimiter);
    if (this.notebooklmPath) env.NOTEBOOKLM_BIN = this.notebooklmPath;
    if (this.claudePath) env.CLAUDE_BIN = this.claudePath;
    if (this.codexPath) env.CODEX_BIN = this.codexPath;
    if (this.settings.provider === "codex-cli") {
      env.GUIDE_PROVIDER = "codex";
      env.SOURCE_RANK_MODEL = this.settings.codexRankingModel || "auto";
    } else {
      env.GUIDE_PROVIDER = "claude";
      env.SOURCE_RANK_MODEL = this.settings.claudeRankingModel || "haiku";
    }
    return env;
  }
}

function safeExists(file: string): boolean {
  try { return fs.existsSync(file); } catch { return false; }
}

function hasReadyNlmJob(repoRoot: string): boolean {
  const jobsDir = path.join(repoRoot, "vault", "70_jobs");
  if (!safeExists(jobsDir)) return false;
  try {
    for (const name of fs.readdirSync(jobsDir)) {
      if (!name.endsWith(".md")) continue;
      const fields = readFrontmatterFields(path.join(jobsDir, name));
      if (fields.status === "ready" && fields.finalized !== "true") return true;
    }
  } catch {
    return false;
  }
  return false;
}

function readFrontmatterFields(file: string): Record<string, string> {
  try {
    const text = fs.readFileSync(file, "utf8");
    const match = text.match(/^---\n([\s\S]*?)\n---\n/);
    if (!match) return {};
    const fields: Record<string, string> = {};
    for (const line of match[1].split("\n")) {
      const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (!m) continue;
      fields[m[1]] = stripYamlScalar(m[2]);
    }
    return fields;
  } catch {
    return {};
  }
}

function stripYamlScalar(value: string): string {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

class GuideSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: GuidePlugin) { super(app, plugin); }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h3", { text: "Guide" });

    new Setting(containerEl)
      .setName("Provider")
      .setDesc("Кто выполняет команды guide из Obsidian.")
      .addDropdown((d) => d
        .addOption("claude-code", "Claude Code")
        .addOption("codex-cli", "OpenAI Codex CLI")
        .setValue(this.plugin.settings.provider)
        .onChange(async (v) => {
          this.plugin.settings.provider = v as GuideProvider;
          await this.plugin.saveSettings();
          this.display();
        }));

    new Setting(containerEl)
      .setName("Корень репозитория guide")
      .setDesc(`Где лежит .claude/skills/ и vault/. Сейчас определён как: ${this.plugin.repoRoot || "не найден"}`)
      .addText((t) => t
        .setPlaceholder("/path/to/guide (пусто = автоопределение)")
        .setValue(this.plugin.settings.repoRootOverride)
        .onChange(async (v) => {
          this.plugin.settings.repoRootOverride = v.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Путь к claude CLI")
      .setDesc(`Используется provider-ом Claude Code. Сейчас: ${this.plugin.claudePath || "не найден."}`)
      .addText((t) => t
        .setPlaceholder("/opt/homebrew/bin/claude (пусто = автоопределение)")
        .setValue(this.plugin.settings.claudeBinOverride)
        .onChange(async (v) => {
          this.plugin.settings.claudeBinOverride = v.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Путь к codex CLI")
      .setDesc(`Используется provider-ом OpenAI Codex CLI через codex app-server. Сейчас: ${this.plugin.codexPath || "не найден."}`)
      .addText((t) => t
        .setPlaceholder("/opt/homebrew/bin/codex (пусто = автоопределение)")
        .setValue(this.plugin.settings.codexBinOverride)
        .onChange(async (v) => {
          this.plugin.settings.codexBinOverride = v.trim();
          await this.plugin.saveSettings();
        }));

    const codexModels = codexModelOptions(this.plugin.codexPath);
    if (this.plugin.settings.provider === "codex-cli") {
      new Setting(containerEl)
        .setName("Ranking model")
        .setDesc("Дешёвая модель для выбора источников NLM. Только доступные модели текущего Codex CLI.")
        .addDropdown((d) => {
          for (const model of codexModels) d.addOption(model, modelLabel(model));
          d.setValue(codexModels.includes(this.plugin.settings.codexRankingModel) ? this.plugin.settings.codexRankingModel : "auto");
          d.onChange(async (v) => {
            this.plugin.settings.codexRankingModel = v;
            await this.plugin.saveSettings();
          });
        });

      new Setting(containerEl)
        .setName("Smart model")
        .setDesc("Модель для обычных команд агента: learn, quiz, finalize и других задач, где нужно думать.")
        .addDropdown((d) => {
          for (const model of codexModels) d.addOption(model, modelLabel(model));
          d.setValue(codexModels.includes(this.plugin.settings.codexSmartModel) ? this.plugin.settings.codexSmartModel : "auto");
          d.onChange(async (v) => {
            this.plugin.settings.codexSmartModel = v;
            await this.plugin.saveSettings();
          });
        });
    } else {
      new Setting(containerEl)
        .setName("Ranking model")
        .setDesc("Дешёвая модель для выбора источников NLM.")
        .addDropdown((d) => d
          .addOption("haiku", "Haiku")
          .addOption("sonnet", "Sonnet")
          .addOption("default", "Claude default")
          .setValue(["haiku", "sonnet", "default"].includes(this.plugin.settings.claudeRankingModel) ? this.plugin.settings.claudeRankingModel : "haiku")
          .onChange(async (v) => {
            this.plugin.settings.claudeRankingModel = v;
            await this.plugin.saveSettings();
          }));

      new Setting(containerEl)
        .setName("Smart model")
        .setDesc("Модель для обычных команд агента: learn, quiz, finalize и других задач, где нужно думать.")
        .addDropdown((d) => d
          .addOption("sonnet", "Sonnet")
          .addOption("default", "Claude default")
          .setValue(["sonnet", "default"].includes(this.plugin.settings.claudeSmartModel) ? this.plugin.settings.claudeSmartModel : "sonnet")
          .onChange(async (v) => {
            this.plugin.settings.claudeSmartModel = v;
            await this.plugin.saveSettings();
          }));
    }

    containerEl.createEl("p", {
      text: "Команды плагина появятся в Cmd+P (поиск \"Guide:\"). Claude Code и Codex CLI держат live-сессии; Stop завершает текущий процесс.",
      cls: "setting-item-description",
    });

    this.renderNlmSection(containerEl);
  }

  // ---------------------------------------------------------------------------
  // NotebookLM
  // ---------------------------------------------------------------------------

  private renderNlmSection(containerEl: HTMLElement) {
    containerEl.createEl("h3", { text: "NotebookLM" });
    containerEl.createEl("p", {
      text: "Опционально. Расширяет движок: подкасты по теме, grounded chat по библиотеке. NLM управляешь сам: создаёшь notebook'и через https://notebooklm.google.com, заливаешь источники, маппишь area → notebook здесь.",
      cls: "setting-item-description",
    });

    new Setting(containerEl)
      .setName("Путь к notebooklm CLI")
      .setDesc(`Сейчас: ${this.plugin.notebooklmPath || "не найден. Установи: brew install pipx && pipx install 'notebooklm-py[browser]'"}`)
      .addText((t) => t
        .setPlaceholder("~/.local/bin/notebooklm (пусто = автоопределение)")
        .setValue(this.plugin.settings.notebooklmBinOverride)
        .onChange(async (v) => {
          this.plugin.settings.notebooklmBinOverride = v.trim();
          await this.plugin.saveSettings();
        }));

    // Auth status row
    const authRowEl = containerEl.createDiv({ cls: "setting-item" });
    const authInfo = authRowEl.createDiv({ cls: "setting-item-info" });
    authInfo.createDiv({ cls: "setting-item-name", text: "Статус авторизации" });
    const authDesc = authInfo.createDiv({ cls: "setting-item-description", text: "Сессия хранится в ~/.notebooklm/, живёт недели." });
    const authStatusEl = authInfo.createDiv({ cls: "setting-item-description" });
    authStatusEl.setText("(не проверено)");

    const authControlEl = authRowEl.createDiv({ cls: "setting-item-control" });
    const checkBtn = authControlEl.createEl("button", { text: "Проверить" });
    const loginBtn = authControlEl.createEl("button", { text: "Login" });
    loginBtn.style.marginLeft = "6px";

    checkBtn.onclick = async () => {
      if (!this.plugin.notebooklmPath) { new Notice("notebooklm CLI не найден"); return; }
      authStatusEl.setText("Проверяю…");
      const result = await nlmAuthCheck(this.plugin.notebooklmPath);
      if (result.ok) {
        authStatusEl.setText(`✓ Logged in${result.account ? ` (${result.account})` : ""}`);
      } else {
        authStatusEl.setText(`✗ ${result.error || "не залогинен"}`);
      }
    };
    loginBtn.onclick = () => {
      if (!this.plugin.notebooklmPath) { new Notice("notebooklm CLI не найден"); return; }
      nlmLoginSpawn(this.plugin.notebooklmPath, "chrome");
      new Notice("Открываю Chrome для логина. После завершения нажми «Проверить».");
    };

    // Notebooks cache + refresh
    const refreshRowEl = containerEl.createDiv({ cls: "setting-item" });
    const refreshInfo = refreshRowEl.createDiv({ cls: "setting-item-info" });
    refreshInfo.createDiv({ cls: "setting-item-name", text: "Список notebook'ов" });
    const refreshDesc = refreshInfo.createDiv({
      cls: "setting-item-description",
      text: this.plugin.settings.notebooksCache.length
        ? `Кэш: ${this.plugin.settings.notebooksCache.length} notebook'ов`
        : "Кэш пуст. Жми «Обновить» чтобы вытащить из NLM.",
    });
    const refreshCtrl = refreshRowEl.createDiv({ cls: "setting-item-control" });
    const refreshBtn = refreshCtrl.createEl("button", { text: "Обновить" });
    refreshBtn.onclick = async () => {
      if (!this.plugin.notebooklmPath) { new Notice("notebooklm CLI не найден"); return; }
      refreshDesc.setText("Загружаю…");
      const { notebooks, error } = await nlmListNotebooks(this.plugin.notebooklmPath);
      if (error) {
        refreshDesc.setText(`Ошибка: ${error.split("\n")[0]}`);
        return;
      }
      this.plugin.settings.notebooksCache = notebooks;
      await this.plugin.saveSettings();
      refreshDesc.setText(`Кэш: ${notebooks.length} notebook'ов. Перерисовываю таблицу…`);
      this.display();
    };

    // Area → notebook mapping table
    this.renderNlmMappingTable(containerEl);

    // Global defaults
    this.renderNlmGlobals(containerEl);
  }

  private renderNlmMappingTable(containerEl: HTMLElement) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      containerEl.createEl("p", {
        text: "Корень репо не определён — не могу прочитать areas.md / nlm.md.",
        cls: "setting-item-description",
      });
      return;
    }

    let areas: string[] = [];
    let config: NlmConfig;
    try {
      areas = readAreas(repoRoot);
      config = readNlmConfig(repoRoot);
    } catch (e) {
      containerEl.createEl("p", {
        text: `Не могу прочитать areas.md или nlm.md: ${e}`,
        cls: "setting-item-description",
      });
      return;
    }

    if (areas.length === 0) {
      containerEl.createEl("p", {
        text: "В vault/00_профиль/areas.md не найдено областей.",
        cls: "setting-item-description",
      });
      return;
    }

    containerEl.createEl("h4", { text: "Маппинг area → notebook" });
    const notebooks = this.plugin.settings.notebooksCache;

    for (const area of areas) {
      const current = config.notebooks.get(area)?.id || "";
      const setting = new Setting(containerEl).setName(area);

      setting.addDropdown((d) => {
        d.addOption("", "— не привязано —");
        for (const nb of notebooks) {
          d.addOption(nb.id, `${nb.title} (${nb.id.slice(0, 8)})`);
        }
        // Если notebook'а нет в кэше но id уже стоит в nlm.md — добавим как пункт.
        if (current && !notebooks.some((n) => n.id === current)) {
          d.addOption(current, `(из nlm.md) ${current.slice(0, 8)}`);
        }
        d.setValue(current);
        d.onChange(async (v) => {
          const cfg = readNlmConfig(repoRoot);
          const existing = cfg.notebooks.get(area);
          cfg.notebooks.set(area, { id: v, comment: existing?.comment || "" });
          try {
            writeNlmConfig(repoRoot, cfg);
            new Notice(`Сохранено: ${area} → ${v || "(не привязано)"}`);
          } catch (e) {
            new Notice(`Ошибка записи nlm.md: ${e}`);
          }
        });
      });
    }
  }

  private renderNlmGlobals(containerEl: HTMLElement) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) return;
    let config: NlmConfig;
    try { config = readNlmConfig(repoRoot); } catch { return; }

    type GKey = keyof NlmGlobals;

    // Записываем поле с reread текущего конфига, чтобы не затереть
    // параллельные изменения других секций.
    const update = (key: GKey, value: string) => {
      const cfg = readNlmConfig(repoRoot);
      cfg.globals[key] = value;
      writeNlmConfig(repoRoot, cfg);
    };

    const renderDropdown = (key: GKey, name: string, options: string[], fallback: string) => {
      new Setting(containerEl).setName(name).addDropdown((d) => {
        for (const o of options) d.addOption(o, o);
        d.setValue(config.globals[key] || fallback);
        d.onChange(async (v) => update(key, v));
      });
    };

    const renderText = (key: GKey, name: string, placeholder: string, desc?: string) => {
      const s = new Setting(containerEl).setName(name);
      if (desc) s.setDesc(desc);
      s.addText((t) => {
        t.setPlaceholder(placeholder);
        t.setValue(config.globals[key] || "");
        t.onChange(async (v) => update(key, v.trim()));
      });
    };

    containerEl.createEl("h4", { text: "Общие" });
    renderText("language", "Язык (default)", "ru / en", "Используется всеми артефактами если не задан per-type override");
    renderText("audience", "Аудитория", "senior backend engineer", "Подмешивается в стилевой prompt");

    containerEl.createEl("h4", { text: "Подкаст" });
    renderDropdown("audio_format", "Формат", ["deep-dive", "brief", "critique", "debate"], "deep-dive");
    renderDropdown("audio_length", "Длина", ["short", "medium", "long"], "short");
    renderText("audio_language", "Язык подкаста", "пусто = берём общий");

    containerEl.createEl("h4", { text: "Видео" });
    renderDropdown("video_format", "Формат", ["explainer", "brief", "cinematic"], "explainer");
    renderDropdown("video_style", "Стиль", ["auto", "classic", "whiteboard", "kawaii", "anime", "watercolor", "retro-print", "heritage", "paper-craft", "custom"], "auto");
    renderText("video_language", "Язык видео", "пусто = берём общий");

    containerEl.createEl("h4", { text: "Слайды" });
    renderDropdown("slide_format", "Формат", ["detailed", "presenter"], "detailed");
    renderDropdown("slide_length", "Длина", ["short", "default"], "short");
    renderText("slide_language", "Язык слайдов", "пусто = берём общий");

    containerEl.createEl("h4", { text: "Инфографика" });
    renderDropdown("infographic_orientation", "Ориентация", ["landscape", "portrait", "square"], "landscape");
    renderDropdown("infographic_detail", "Детализация", ["concise", "standard", "detailed"], "standard");
    renderDropdown("infographic_style", "Стиль", ["auto", "sketch-note", "professional", "bento-grid", "editorial", "instructional", "bricks", "clay", "anime", "kawaii", "scientific"], "auto");
    renderText("infographic_language", "Язык инфографики", "пусто = берём общий");

    containerEl.createEl("h4", { text: "Mock-interview" });
    renderText("interview_persona", "Persona (default)", "senior FAANG hiring manager");
    renderText("interview_language", "Язык интервью", "пусто = берём общий");
  }
}

function codexModelOptions(codexPath: string | null): string[] {
  const fallback = ["auto"];
  if (!codexPath) return fallback;
  try {
    const res = spawnSync(codexPath, ["debug", "models"], { encoding: "utf8", timeout: 5000 });
    if (res.status !== 0) return fallback;
    const match = (res.stdout || "").match(/\{[\s\S]*\}/);
    if (!match) return fallback;
    const payload = JSON.parse(match[0]);
    const slugs = Array.isArray(payload.models)
      ? payload.models.map((m: any) => typeof m?.slug === "string" ? m.slug : "").filter(Boolean)
      : [];
    return Array.from(new Set(["auto", ...slugs]));
  } catch {
    return fallback;
  }
}

function modelLabel(model: string): string {
  return model === "auto" ? "Auto" : model;
}
