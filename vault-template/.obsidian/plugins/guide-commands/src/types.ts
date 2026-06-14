// События ClaudeSession → UI. Слой между парсером stream-json и презентацией.

export type SessionEvent =
  | { type: "started"; sessionId?: string }
  | { type: "tool_use"; toolUseId: string; toolName: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; isError: boolean }
  | { type: "assistant_text"; text: string }
  | { type: "question"; toolUseId: string; message: string; options?: string[] }
  | { type: "result"; payload: GuideResult }
  | { type: "text_final"; text: string; parsedOptions?: string[] }
  | { type: "raw_text"; text: string }
  | { type: "error"; message: string }
  | { type: "exit"; code: number };

export type GuideProvider = "claude-code" | "codex-cli";

export interface GuideSessionOptions {
  provider: GuideProvider;
  prompt: string;
  repoRoot: string;
  claudePath?: string | null;
  claudeModel?: string;
  codexPath?: string | null;
  codexModel?: string;
  codexSandbox?: "workspace-write" | "danger-full-access";
}

export interface GuideSession {
  on(listener: (e: SessionEvent) => void): () => void;
  start(): void;
  stop(): void;
  isAlive(): boolean;
  respondToQuestion(answer: string): boolean;
}

// Финальный JSON от skill `interactive`. Используется ResultsCard для отображения.
export interface GuideResult {
  status: "ok" | "error" | "cancelled";
  command?: string;
  created?: string[];
  updated?: string[];
  decisions?: string[];
  warnings?: string[];
  next_action?: string;
  message?: string;
}

export type GuideCommandGroup = "daily" | "knowledge" | "media" | "system";

// Зарегистрированная команда плагина. Логика берётся из interactive skill в claude;
// плагин только формирует начальный prompt и метаданные для UI.
export interface GuideCommand {
  id: string;
  name: string;
  slashCommand: string;
  icon: string;
  needsActiveFile?: boolean;
  buildPrompt: (ctx: CommandContext) => string | null;
  description?: string;
  group?: GuideCommandGroup;
}

export interface CommandContext {
  activeFileBasename?: string;
  activeFilePath?: string;
  extraArgs?: Record<string, string>;
}
