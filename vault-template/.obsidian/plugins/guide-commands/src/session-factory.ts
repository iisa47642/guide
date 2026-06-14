import { CodexSession } from "./codex-runner";
import { ClaudeSession } from "./runner";
import { GuideSession, GuideSessionOptions } from "./types";

export function createGuideSession(opts: GuideSessionOptions): GuideSession {
  if (opts.provider === "codex-cli") {
    if (!opts.codexPath) throw new Error("codex CLI не найден");
    return new CodexSession({
      codexPath: opts.codexPath,
      repoRoot: opts.repoRoot,
      prompt: opts.prompt,
      model: opts.codexModel,
      sandbox: opts.codexSandbox,
    });
  }

  if (!opts.claudePath) throw new Error("claude CLI не найден");
  return new ClaudeSession({
    claudePath: opts.claudePath,
    model: opts.claudeModel,
    repoRoot: opts.repoRoot,
    prompt: opts.prompt,
  });
}
