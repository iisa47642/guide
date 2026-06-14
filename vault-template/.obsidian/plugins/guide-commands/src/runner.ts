import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { SessionEvent, GuideResult, GuideSession } from "./types";

type EventListener = (e: SessionEvent) => void;

interface SessionOpts {
  claudePath: string;
  model?: string;
  repoRoot: string;
  prompt: string;
}

const DEBUG_LOG = path.join(os.tmpdir(), "guide-plugin-debug.log");
function dbg(tag: string, payload: unknown) {
  try {
    const line = `[${new Date().toISOString()}] ${tag} ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n`;
    fs.appendFileSync(DEBUG_LOG, line);
  } catch {}
}

// ClaudeSession держит дочерний `claude -p` процесс с stream-json в обе стороны.
// Жизненный цикл: spawn → stream events → respond на вопросы → result → exit.
// Один экземпляр = одна команда. Не переиспользуем.
export class ClaudeSession implements GuideSession {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private listeners: Set<EventListener> = new Set();
  private stdoutBuf = "";
  private finalAssistantText = "";
  private pendingQuestionToolUseId: string | null = null;
  private pendingQuestionText: string | null = null;
  private settled = false;

  constructor(private opts: SessionOpts) {}

  on(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: SessionEvent) {
    for (const l of this.listeners) {
      try { l(e); } catch (err) { console.error("guide listener", err); }
    }
  }

  start() {
    const skillPath = path.join(this.opts.repoRoot, ".claude", "skills", "interactive", "SKILL.md");
    let skillContent = "";
    try {
      skillContent = fs.readFileSync(skillPath, "utf8");
    } catch (e) {
      this.emit({ type: "error", message: `interactive skill не найден: ${skillPath}` });
      this.emit({ type: "exit", code: 1 });
      return;
    }

    // С --input-format=stream-json prompt идёт через stdin, не через args.
    // AskUserQuestion — нативный tool Claude Code (есть в default tools), его и используем
    // для интерактива; перехватываем его вызов и отвечаем tool_result через stdin.
    const args = [
      "-p",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
      "--no-session-persistence",
      "--permission-mode", "acceptEdits",
      "--add-dir", this.opts.repoRoot,
    ];
    if (this.opts.model?.trim()) {
      args.push("--model", this.opts.model.trim());
    }
    args.push("--append-system-prompt", skillContent);

    dbg("spawn", { claude: this.opts.claudePath, cwd: this.opts.repoRoot, args: args.slice(0, -1).concat(["<skill-content-omitted>"]), promptViaStdin: this.opts.prompt });

    try {
      this.proc = spawn(this.opts.claudePath, args, {
        cwd: this.opts.repoRoot,
        env: { ...process.env, FORCE_COLOR: "0" },
      });
    } catch (err) {
      const msg = (err as Error).message;
      dbg("spawn-error", msg);
      this.emit({ type: "error", message: `spawn failed: ${msg}` });
      this.emit({ type: "exit", code: 1 });
      return;
    }

    this.emit({ type: "started" });

    this.proc.stdout.on("data", (chunk) => {
      const s = chunk.toString("utf8");
      dbg("stdout", s);
      this.consume(s);
    });
    this.proc.stderr.on("data", (chunk) => {
      const txt = chunk.toString("utf8");
      dbg("stderr", txt);
      const trimmed = txt.trim();
      if (trimmed) this.emit({ type: "raw_text", text: `[stderr] ${trimmed}` });
    });
    this.proc.on("error", (err) => {
      dbg("proc-error", err.message);
      this.emit({ type: "error", message: err.message });
    });
    this.proc.on("exit", (code) => {
      dbg("exit", code);
      if (!this.settled) this.parseFinalJson();
      this.emit({ type: "exit", code: code ?? 0 });
    });

    // Шлём initial prompt через stdin как JSONL user message.
    const initialMessage = {
      type: "user",
      message: { role: "user", content: this.opts.prompt },
    };
    const line = JSON.stringify(initialMessage) + "\n";
    dbg("stdin-initial", line);
    this.proc.stdin.write(line);
    // НЕ закрываем stdin: оставляем открытым для будущих ответов на SendUserMessage.
    // Процесс завершится сам после финального result (skill инструктирует).
  }

  // Пользователь ответил. Шлём как обычное user message в stdin — multi-turn
  // в том же процессе. Сбрасываем settled чтобы поймать следующий result.
  // Возвращает true если запись успешна, false если процесс мёртв.
  respondToQuestion(answer: string): boolean {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) {
      dbg("respond-failed", "proc dead or stdin closed");
      return false;
    }
    const payload = {
      type: "user",
      message: { role: "user", content: answer },
    };
    try {
      const line = JSON.stringify(payload) + "\n";
      dbg("stdin-answer", line);
      this.proc.stdin.write(line);
      // Reset state для следующего turn
      this.settled = false;
      this.finalAssistantText = "";
      return true;
    } catch (e) {
      dbg("respond-write-error", (e as Error).message);
      return false;
    }
  }

  isAlive(): boolean {
    return !!(this.proc && !this.proc.killed && this.proc.stdin.writable);
  }

  // Свободный пользовательский ввод в середине процесса (для follow-up).
  sendUserMessage(text: string): boolean {
    return this.respondToQuestion(text);
  }

  stop() {
    if (this.proc && !this.proc.killed) {
      try { this.proc.kill("SIGTERM"); } catch {}
      setTimeout(() => {
        if (this.proc && !this.proc.killed) {
          try { this.proc.kill("SIGKILL"); } catch {}
        }
      }, 1500);
    }
  }

  private consume(chunk: string) {
    this.stdoutBuf += chunk;
    let nl: number;
    while ((nl = this.stdoutBuf.indexOf("\n")) >= 0) {
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (line) this.handleLine(line);
    }
  }

  private handleLine(line: string) {
    let evt: any;
    try { evt = JSON.parse(line); }
    catch { return; }

    const t = evt.type;
    if (t === "system" && evt.subtype === "init") {
      this.emit({ type: "started", sessionId: evt.session_id });
      return;
    }

    if (t === "assistant") {
      const content = evt?.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === "text" && typeof block.text === "string") {
            this.finalAssistantText = block.text;
            this.emit({ type: "assistant_text", text: block.text });
          }
          if (block?.type === "tool_use") {
            // AskUserQuestion в --print автоматически блокируется Claude Code;
            // skill `interactive` запрещает его. Все остальные tools показываем как прогресс.
            const name = block.name as string;
            const id = block.id as string;
            const input = block.input;
            this.emit({ type: "tool_use", toolUseId: id, toolName: name, input });
          }
        }
      }
      return;
    }

    if (t === "user") {
      // tool_result события от claude. Используем чтобы понять «закрыт ли tool_use».
      const content = evt?.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === "tool_result") {
            this.emit({
              type: "tool_result",
              toolUseId: block.tool_use_id as string,
              isError: !!block.is_error,
            });
          }
        }
      }
      return;
    }

    if (t === "result") {
      this.parseFinalJson();
      return;
    }
  }

  private parseFinalJson() {
    if (this.settled) return;
    const text = this.finalAssistantText.trim();
    if (!text) {
      this.settled = true;
      this.emit({
        type: "result",
        payload: { status: "error", message: "Пустой ответ от claude (возможно ошибка авторизации или процесс убит)." },
      });
      return;
    }
    const json = extractAnyJson(text);
    if (!json) {
      // Claude не вывел JSON — показываем сырой текст с эвристикой вариантов.
      this.settled = true;
      const parsedOptions = extractInlineOptions(text);
      this.emit({ type: "text_final", text, parsedOptions });
      return;
    }

    // type: "question" — вопрос пользователю. После клика плагин стартует новую сессию.
    if ((json as any).type === "question") {
      this.settled = true;
      const q = json as any;
      const opts = Array.isArray(q.options) ? q.options : [];
      const labels = opts.map((o: any) => typeof o === "string" ? o : (o?.label ?? "")).filter(Boolean) as string[];
      this.emit({
        type: "question",
        toolUseId: "marker", // не используется в этом режиме
        message: q.question || q.message || "Уточнение",
        options: labels.length ? labels : undefined,
      });
      return;
    }

    this.settled = true;
    this.emit({ type: "result", payload: json as unknown as GuideResult });
  }
}

// Парсит любой JSON-объект (без проверки на status — может быть question или result).
function extractAnyJson(text: string): Record<string, unknown> | null {
  const fence = text.match(/```json\s*([\s\S]*?)```/i) || text.match(/```\s*([\s\S]*?)```/);
  const candidates: string[] = [];
  if (fence) candidates.push(fence[1].trim());
  const braceStart = text.indexOf("{");
  const braceEnd = text.lastIndexOf("}");
  if (braceStart >= 0 && braceEnd > braceStart) {
    candidates.push(text.slice(braceStart, braceEnd + 1));
  }
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {}
  }
  return null;
}

// Эвристика: claude написал «Варианты: 1. … 2. … 3. …» или markdown-список.
// Достаём короткие подзаголовки чтобы показать как кнопки в UI.
function extractInlineOptions(text: string): string[] | undefined {
  const lines = text.split("\n").map((l) => l.trim());
  const opts: string[] = [];

  for (const line of lines) {
    // "1. **Заголовок**" или "1. Заголовок: ..."
    const numbered = line.match(/^(?:\d+\.)\s+\*?\*?([^*:.]{6,80})\*?\*?[:.]?/);
    if (numbered) {
      const label = numbered[1].trim();
      if (label && opts.length < 4) opts.push(label);
      continue;
    }
    // "- **Заголовок**"
    const bullet = line.match(/^[-*]\s+\*\*([^*]{6,80})\*\*/);
    if (bullet) {
      const label = bullet[1].trim();
      if (label && opts.length < 4) opts.push(label);
    }
  }

  return opts.length >= 2 ? opts : undefined;
}

// Достать JSON из ответа: либо в ```json … ``` блоке, либо как голый объект.
function extractJson(text: string): GuideResult | null {
  const fence = text.match(/```json\s*([\s\S]*?)```/i) || text.match(/```\s*([\s\S]*?)```/);
  const candidates = [];
  if (fence) candidates.push(fence[1].trim());
  // Голый объект: ищем самую внешнюю пару { … } жадно.
  const braceStart = text.indexOf("{");
  const braceEnd = text.lastIndexOf("}");
  if (braceStart >= 0 && braceEnd > braceStart) {
    candidates.push(text.slice(braceStart, braceEnd + 1));
  }
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (parsed && typeof parsed === "object" && typeof parsed.status === "string") {
        return parsed as GuideResult;
      }
    } catch {}
  }
  return null;
}
