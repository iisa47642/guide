import { Plugin, WorkspaceLeaf, Notice, PluginSettingTab, App, Setting } from "obsidian";
import { GuideView, GUIDE_VIEW_TYPE } from "./view";
import { GUIDE_COMMANDS } from "./commands";
import { resolveRepoRoot, locateClaude, locateCodex } from "./repo";
import { GuideProvider } from "./types";

interface GuideSettings {
  provider: GuideProvider;
  claudeBinOverride: string;
  codexBinOverride: string;
  codexModel: string;
  repoRootOverride: string;
}

const DEFAULT_SETTINGS: GuideSettings = {
  provider: "claude-code",
  claudeBinOverride: "",
  codexBinOverride: "",
  codexModel: "",
  repoRootOverride: "",
};

export default class GuidePlugin extends Plugin {
  declare settings: GuideSettings;
  repoRoot: string | null = null;
  claudePath: string | null = null;
  codexPath: string | null = null;
  private statusBarEl: HTMLElement | null = null;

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
  }

  onunload() {
    // Obsidian сам уничтожит view при выгрузке.
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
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

    new Setting(containerEl)
      .setName("Codex model")
      .setDesc("Необязательно. Пусто = модель из конфигурации Codex CLI.")
      .addText((t) => t
        .setPlaceholder("например gpt-5.4")
        .setValue(this.plugin.settings.codexModel)
        .onChange(async (v) => {
          this.plugin.settings.codexModel = v.trim();
          await this.plugin.saveSettings();
        }));

    containerEl.createEl("p", {
      text: "Команды плагина появятся в Cmd+P (поиск \"Guide:\"). Claude Code и Codex CLI держат live-сессии; Stop завершает текущий процесс.",
      cls: "setting-item-description",
    });
  }
}
