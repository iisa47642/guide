import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import * as path from "node:path";
import * as fs from "node:fs";
import * as os from "node:os";
import { GuideResult, GuideSession, SessionEvent } from "./types";

type EventListener = (e: SessionEvent) => void;

interface SessionOpts {
  codexPath: string;
  repoRoot: string;
  prompt: string;
  model?: string;
  sandbox?: "workspace-write" | "danger-full-access";
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
}

interface PendingUserInputRequest {
  requestId: number | string;
  questions: Array<{ id: string; question: string; options?: Array<{ label: string; description?: string }> }>;
}

const DEBUG_LOG = path.join(os.tmpdir(), "guide-plugin-codex-debug.log");
function dbg(tag: string, payload: unknown) {
  try {
    const line = `[${new Date().toISOString()}] ${tag} ${typeof payload === "string" ? payload : JSON.stringify(payload)}\n`;
    fs.appendFileSync(DEBUG_LOG, line);
  } catch {}
}

export class CodexSession implements GuideSession {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private listeners: Set<EventListener> = new Set();
  private stdoutBuf = "";
  private requestSeq = 1;
  private pending = new Map<number | string, PendingRequest>();
  private finalAssistantText = "";
  private threadId: string | null = null;
  private activeTurnId: string | null = null;
  private pendingUserInput: PendingUserInputRequest | null = null;
  private settled = false;
  private ready = false;
  private stopped = false;

  constructor(private opts: SessionOpts) {}

  on(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start() {
    const args = ["app-server", "--listen", "stdio://"];
    dbg("spawn", { codex: this.opts.codexPath, cwd: this.opts.repoRoot, args });

    try {
      this.proc = spawn(this.opts.codexPath, args, {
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
      const txt = chunk.toString("utf8").trim();
      dbg("stderr", txt);
      if (txt) this.emit({ type: "raw_text", text: `[codex] ${txt}` });
    });
    this.proc.on("error", (err) => {
      dbg("proc-error", err.message);
      this.emit({ type: "error", message: err.message });
    });
    this.proc.on("exit", (code) => {
      dbg("exit", code);
      this.rejectPending(new Error(`codex app-server exited with code ${code ?? 0}`));
      this.emit({ type: "exit", code: code ?? 0 });
    });

    void this.bootstrap();
  }

  stop() {
    this.stopped = true;
    if (this.threadId && this.activeTurnId && this.isAlive()) {
      void this.sendRequest("turn/interrupt", {
        threadId: this.threadId,
        turnId: this.activeTurnId,
      }).catch(() => {});
    }
    if (this.proc && !this.proc.killed) {
      try { this.proc.kill("SIGTERM"); } catch {}
      setTimeout(() => {
        if (this.proc && !this.proc.killed) {
          try { this.proc.kill("SIGKILL"); } catch {}
        }
      }, 1500);
    }
  }

  isAlive(): boolean {
    return !!(this.proc && !this.proc.killed && this.proc.stdin.writable && !this.stopped);
  }

  respondToQuestion(answer: string): boolean {
    if (!this.isAlive() || !this.threadId) return false;

    this.settled = false;
    this.finalAssistantText = "";

    if (this.pendingUserInput) {
      const pending = this.pendingUserInput;
      this.pendingUserInput = null;
      const answers: Record<string, { answers: string[] }> = {};
      for (const q of pending.questions) answers[q.id] = { answers: [answer] };
      this.sendResponse(pending.requestId, { answers });
      return true;
    }

    void this.startTurn(answer);
    return true;
  }

  private async bootstrap() {
    try {
      await this.sendRequest("initialize", {
        clientInfo: { name: "guide", title: "Guide", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      this.sendNotification("initialized");

      const threadStart: Record<string, unknown> = {
        cwd: this.opts.repoRoot,
        approvalPolicy: "never",
        sandbox: this.opts.sandbox ?? "workspace-write",
        ephemeral: true,
        developerInstructions: buildCodexDeveloperInstructions(this.opts.repoRoot),
        experimentalRawEvents: false,
        persistExtendedHistory: false,
      };
      if (this.opts.model?.trim()) threadStart.model = this.opts.model.trim();

      const threadResp = await this.sendRequest("thread/start", threadStart);
      this.threadId = threadResp?.thread?.id ?? null;
      if (!this.threadId) throw new Error("Codex app-server did not return thread id");

      this.ready = true;
      await this.startTurn(this.opts.prompt);
    } catch (err) {
      const msg = (err as Error).message;
      dbg("bootstrap-error", msg);
      this.emit({ type: "error", message: msg });
      this.stop();
    }
  }

  private async startTurn(text: string) {
    if (!this.threadId) throw new Error("Codex thread is not ready");
    this.emit({ type: "started" });
    const resp = await this.sendRequest("turn/start", {
      threadId: this.threadId,
      input: [userText(text)],
      cwd: this.opts.repoRoot,
    });
    this.activeTurnId = resp?.turn?.id ?? this.activeTurnId;
  }

  private sendRequest(method: string, params?: unknown): Promise<any> {
    const id = this.requestSeq++;
    const payload = { jsonrpc: "2.0", id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write(payload);
    });
  }

  private sendResponse(id: number | string, result: unknown) {
    this.write({ jsonrpc: "2.0", id, result });
  }

  private sendNotification(method: string, params?: unknown) {
    this.write(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params });
  }

  private write(payload: unknown) {
    if (!this.proc || !this.proc.stdin.writable) return;
    const line = JSON.stringify(payload) + "\n";
    dbg("stdin", line);
    this.proc.stdin.write(line);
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
    let msg: any;
    try { msg = JSON.parse(line); }
    catch { return; }

    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
      const pending = this.pending.get(msg.id);
      if (pending) {
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else pending.resolve(msg.result);
      }
      return;
    }

    if (msg.id !== undefined && typeof msg.method === "string") {
      this.handleServerRequest(msg);
      return;
    }

    if (typeof msg.method === "string") {
      this.handleNotification(msg.method, msg.params);
    }
  }

  private handleServerRequest(msg: any) {
    if (msg.method === "item/tool/requestUserInput") {
      const questions = Array.isArray(msg.params?.questions) ? msg.params.questions : [];
      const normalized = questions.map((q: any) => ({
        id: String(q.id),
        question: String(q.question || "Уточнение"),
        options: Array.isArray(q.options) ? q.options : undefined,
      }));
      this.pendingUserInput = { requestId: msg.id, questions: normalized };
      const first = normalized[0];
      this.emit({
        type: "question",
        toolUseId: String(msg.id),
        message: first?.question || "Уточнение",
        options: first?.options?.map((o: { label: string }) => o.label).filter(Boolean),
      });
      return;
    }

    if (msg.method?.includes("requestApproval")) {
      this.sendResponse(msg.id, { decision: "denied", message: "Guide provider runs with approvalPolicy=never." });
      return;
    }

    this.sendResponse(msg.id, { error: `Unsupported request: ${msg.method}` });
  }

  private handleNotification(method: string, params: any) {
    switch (method) {
      case "thread/started":
        this.threadId = params?.thread?.id ?? this.threadId;
        this.emit({ type: "started", sessionId: this.threadId ?? undefined });
        break;

      case "turn/started":
        this.activeTurnId = params?.turn?.id ?? this.activeTurnId;
        this.settled = false;
        this.finalAssistantText = "";
        this.emit({ type: "started", sessionId: this.threadId ?? undefined });
        break;

      case "item/started":
        this.handleItemStarted(params);
        break;

      case "item/completed":
        this.handleItemCompleted(params);
        break;

      case "item/agentMessage/delta":
        if (typeof params?.delta === "string") this.finalAssistantText += params.delta;
        break;

      case "turn/completed":
        this.activeTurnId = null;
        this.parseFinalJson();
        break;

      case "error":
        this.emit({ type: "error", message: params?.message || params?.error || "Codex app-server error" });
        break;

      case "warning":
      case "configWarning":
      case "deprecationNotice":
        if (params?.message) this.emit({ type: "raw_text", text: `[codex] ${params.message}` });
        break;
    }
  }

  private handleItemStarted(params: any) {
    const item = params?.item;
    if (!item) return;
    if (item.type === "commandExecution") {
      this.emit({
        type: "tool_use",
        toolUseId: item.id || "codex-command",
        toolName: "Bash",
        input: { command: item.command || "" },
      });
    } else if (item.type === "fileChange") {
      this.emit({
        type: "tool_use",
        toolUseId: item.id || "codex-file",
        toolName: "Edit",
        input: { file_path: firstFileChangePath(item) },
      });
    }
  }

  private handleItemCompleted(params: any) {
    const item = params?.item;
    if (!item) return;
    if (item.type === "agentMessage" && typeof item.text === "string") {
      this.finalAssistantText = item.text;
      this.emit({ type: "assistant_text", text: item.text });
      return;
    }
    if (item.type === "commandExecution" || item.type === "fileChange") {
      this.emit({
        type: "tool_result",
        toolUseId: item.id || "codex-item",
        isError: item.status === "failed",
      });
    }
  }

  private parseFinalJson() {
    if (this.settled) return;
    const text = this.finalAssistantText.trim();
    if (!text) return;

    const json = extractAnyJson(text);
    if (!json) {
      this.settled = true;
      const parsedOptions = extractInlineOptions(text);
      this.emit({ type: "text_final", text, parsedOptions });
      return;
    }

    if ((json as any).type === "question") {
      this.settled = true;
      const q = json as any;
      const opts = Array.isArray(q.options) ? q.options : [];
      const labels = opts.map((o: any) => typeof o === "string" ? o : (o?.label ?? "")).filter(Boolean) as string[];
      this.emit({
        type: "question",
        toolUseId: "codex-question",
        message: q.question || q.message || "Уточнение",
        options: labels.length ? labels : undefined,
      });
      return;
    }

    this.settled = true;
    this.emit({ type: "result", payload: json as unknown as GuideResult });
  }

  private emit(e: SessionEvent) {
    for (const l of this.listeners) {
      try { l(e); } catch (err) { console.error("guide codex listener", err); }
    }
  }

  private rejectPending(err: Error) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
}

function userText(text: string) {
  return { type: "text", text, text_elements: [] };
}

function buildCodexDeveloperInstructions(repoRoot: string): string {
  const interactivePath = path.join(repoRoot, ".claude", "skills", "interactive", "SKILL.md");
  let interactive = "";
  try {
    interactive = fs.readFileSync(interactivePath, "utf8");
  } catch {}

  return [
    "Ты запущен из Obsidian-плагина guide-commands через Codex app-server live provider.",
    "Работай как движок guide: сначала прочитай CLAUDE.md, затем vault/00_профиль/profile.md и vault/00_профиль/areas.md, затем .claude/skills/<command>/SKILL.md для команды.",
    "Файлы можно менять только внутри текущего workspace. Не выходи за пределы репозитория.",
    "Финальный ответ должен быть тем же JSON-объектом, который ожидает interactive skill: либо {\"type\":\"question\", ...}, либо {\"status\":\"ok|error|cancelled\", ...}. Никакого текста вокруг JSON.",
    interactive ? `\nНиже runtime-инструкции interactive skill:\n${interactive}` : "",
  ].filter(Boolean).join("\n\n");
}

function firstFileChangePath(item: any): string {
  const changes = Array.isArray(item?.changes) ? item.changes : [];
  for (const c of changes) {
    if (typeof c?.path === "string") return c.path;
    if (typeof c?.file === "string") return c.file;
    if (typeof c?.updatedFile === "string") return c.updatedFile;
  }
  return "";
}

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

function extractInlineOptions(text: string): string[] | undefined {
  const lines = text.split("\n").map((l) => l.trim());
  const opts: string[] = [];

  for (const line of lines) {
    const numbered = line.match(/^(?:\d+\.)\s+\*?\*?([^*:.]{6,80})\*?\*?[:.]?/);
    if (numbered) {
      const label = numbered[1].trim();
      if (label && opts.length < 4) opts.push(label);
      continue;
    }
    const bullet = line.match(/^[-*]\s+\*\*([^*]{6,80})\*\*/);
    if (bullet) {
      const label = bullet[1].trim();
      if (label && opts.length < 4) opts.push(label);
    }
  }

  return opts.length >= 2 ? opts : undefined;
}
