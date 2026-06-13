"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/main.ts
var main_exports = {};
__export(main_exports, {
  default: () => GuidePlugin
});
module.exports = __toCommonJS(main_exports);
var import_obsidian3 = require("obsidian");

// src/view.ts
var import_obsidian = require("obsidian");

// src/codex-runner.ts
var import_node_child_process = require("node:child_process");
var path = __toESM(require("node:path"));
var fs = __toESM(require("node:fs"));
var os = __toESM(require("node:os"));
var DEBUG_LOG = path.join(os.tmpdir(), "guide-plugin-codex-debug.log");
function dbg(tag, payload) {
  try {
    const line = `[${(/* @__PURE__ */ new Date()).toISOString()}] ${tag} ${typeof payload === "string" ? payload : JSON.stringify(payload)}
`;
    fs.appendFileSync(DEBUG_LOG, line);
  } catch {
  }
}
var CodexSession = class {
  constructor(opts) {
    this.opts = opts;
  }
  proc = null;
  listeners = /* @__PURE__ */ new Set();
  stdoutBuf = "";
  requestSeq = 1;
  pending = /* @__PURE__ */ new Map();
  finalAssistantText = "";
  threadId = null;
  activeTurnId = null;
  pendingUserInput = null;
  settled = false;
  ready = false;
  stopped = false;
  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  start() {
    const args = ["app-server", "--listen", "stdio://"];
    dbg("spawn", { codex: this.opts.codexPath, cwd: this.opts.repoRoot, args });
    try {
      this.proc = (0, import_node_child_process.spawn)(this.opts.codexPath, args, {
        cwd: this.opts.repoRoot,
        env: { ...process.env, FORCE_COLOR: "0" }
      });
    } catch (err) {
      const msg = err.message;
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
        turnId: this.activeTurnId
      }).catch(() => {
      });
    }
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
      }
      setTimeout(() => {
        if (this.proc && !this.proc.killed) {
          try {
            this.proc.kill("SIGKILL");
          } catch {
          }
        }
      }, 1500);
    }
  }
  isAlive() {
    return !!(this.proc && !this.proc.killed && this.proc.stdin.writable && !this.stopped);
  }
  respondToQuestion(answer) {
    if (!this.isAlive() || !this.threadId) return false;
    this.settled = false;
    this.finalAssistantText = "";
    if (this.pendingUserInput) {
      const pending = this.pendingUserInput;
      this.pendingUserInput = null;
      const answers = {};
      for (const q of pending.questions) answers[q.id] = { answers: [answer] };
      this.sendResponse(pending.requestId, { answers });
      return true;
    }
    void this.startTurn(answer);
    return true;
  }
  async bootstrap() {
    try {
      await this.sendRequest("initialize", {
        clientInfo: { name: "guide", title: "Guide", version: "0.1.0" },
        capabilities: { experimentalApi: true }
      });
      this.sendNotification("initialized");
      const threadStart = {
        cwd: this.opts.repoRoot,
        approvalPolicy: "never",
        sandbox: "workspace-write",
        ephemeral: true,
        developerInstructions: buildCodexDeveloperInstructions(this.opts.repoRoot),
        experimentalRawEvents: false,
        persistExtendedHistory: false
      };
      if (this.opts.model?.trim()) threadStart.model = this.opts.model.trim();
      const threadResp = await this.sendRequest("thread/start", threadStart);
      this.threadId = threadResp?.thread?.id ?? null;
      if (!this.threadId) throw new Error("Codex app-server did not return thread id");
      this.ready = true;
      await this.startTurn(this.opts.prompt);
    } catch (err) {
      const msg = err.message;
      dbg("bootstrap-error", msg);
      this.emit({ type: "error", message: msg });
      this.stop();
    }
  }
  async startTurn(text) {
    if (!this.threadId) throw new Error("Codex thread is not ready");
    this.emit({ type: "started" });
    const resp = await this.sendRequest("turn/start", {
      threadId: this.threadId,
      input: [userText(text)],
      cwd: this.opts.repoRoot
    });
    this.activeTurnId = resp?.turn?.id ?? this.activeTurnId;
  }
  sendRequest(method, params) {
    const id = this.requestSeq++;
    const payload = { jsonrpc: "2.0", id, method, params };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write(payload);
    });
  }
  sendResponse(id, result) {
    this.write({ jsonrpc: "2.0", id, result });
  }
  sendNotification(method, params) {
    this.write(params === void 0 ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params });
  }
  write(payload) {
    if (!this.proc || !this.proc.stdin.writable) return;
    const line = JSON.stringify(payload) + "\n";
    dbg("stdin", line);
    this.proc.stdin.write(line);
  }
  consume(chunk) {
    this.stdoutBuf += chunk;
    let nl;
    while ((nl = this.stdoutBuf.indexOf("\n")) >= 0) {
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (line) this.handleLine(line);
    }
  }
  handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== void 0 && (msg.result !== void 0 || msg.error !== void 0)) {
      const pending = this.pending.get(msg.id);
      if (pending) {
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else pending.resolve(msg.result);
      }
      return;
    }
    if (msg.id !== void 0 && typeof msg.method === "string") {
      this.handleServerRequest(msg);
      return;
    }
    if (typeof msg.method === "string") {
      this.handleNotification(msg.method, msg.params);
    }
  }
  handleServerRequest(msg) {
    if (msg.method === "item/tool/requestUserInput") {
      const questions = Array.isArray(msg.params?.questions) ? msg.params.questions : [];
      const normalized = questions.map((q) => ({
        id: String(q.id),
        question: String(q.question || "\u0423\u0442\u043E\u0447\u043D\u0435\u043D\u0438\u0435"),
        options: Array.isArray(q.options) ? q.options : void 0
      }));
      this.pendingUserInput = { requestId: msg.id, questions: normalized };
      const first = normalized[0];
      this.emit({
        type: "question",
        toolUseId: String(msg.id),
        message: first?.question || "\u0423\u0442\u043E\u0447\u043D\u0435\u043D\u0438\u0435",
        options: first?.options?.map((o) => o.label).filter(Boolean)
      });
      return;
    }
    if (msg.method?.includes("requestApproval")) {
      this.sendResponse(msg.id, { decision: "denied", message: "Guide provider runs with approvalPolicy=never." });
      return;
    }
    this.sendResponse(msg.id, { error: `Unsupported request: ${msg.method}` });
  }
  handleNotification(method, params) {
    switch (method) {
      case "thread/started":
        this.threadId = params?.thread?.id ?? this.threadId;
        this.emit({ type: "started", sessionId: this.threadId ?? void 0 });
        break;
      case "turn/started":
        this.activeTurnId = params?.turn?.id ?? this.activeTurnId;
        this.settled = false;
        this.finalAssistantText = "";
        this.emit({ type: "started", sessionId: this.threadId ?? void 0 });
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
  handleItemStarted(params) {
    const item = params?.item;
    if (!item) return;
    if (item.type === "commandExecution") {
      this.emit({
        type: "tool_use",
        toolUseId: item.id || "codex-command",
        toolName: "Bash",
        input: { command: item.command || "" }
      });
    } else if (item.type === "fileChange") {
      this.emit({
        type: "tool_use",
        toolUseId: item.id || "codex-file",
        toolName: "Edit",
        input: { file_path: firstFileChangePath(item) }
      });
    }
  }
  handleItemCompleted(params) {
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
        isError: item.status === "failed"
      });
    }
  }
  parseFinalJson() {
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
    if (json.type === "question") {
      this.settled = true;
      const q = json;
      const opts = Array.isArray(q.options) ? q.options : [];
      const labels = opts.map((o) => typeof o === "string" ? o : o?.label ?? "").filter(Boolean);
      this.emit({
        type: "question",
        toolUseId: "codex-question",
        message: q.question || q.message || "\u0423\u0442\u043E\u0447\u043D\u0435\u043D\u0438\u0435",
        options: labels.length ? labels : void 0
      });
      return;
    }
    this.settled = true;
    this.emit({ type: "result", payload: json });
  }
  emit(e) {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch (err) {
        console.error("guide codex listener", err);
      }
    }
  }
  rejectPending(err) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
};
function userText(text) {
  return { type: "text", text, text_elements: [] };
}
function buildCodexDeveloperInstructions(repoRoot) {
  const interactivePath = path.join(repoRoot, ".claude", "skills", "interactive", "SKILL.md");
  let interactive = "";
  try {
    interactive = fs.readFileSync(interactivePath, "utf8");
  } catch {
  }
  return [
    "\u0422\u044B \u0437\u0430\u043F\u0443\u0449\u0435\u043D \u0438\u0437 Obsidian-\u043F\u043B\u0430\u0433\u0438\u043D\u0430 guide-commands \u0447\u0435\u0440\u0435\u0437 Codex app-server live provider.",
    "\u0420\u0430\u0431\u043E\u0442\u0430\u0439 \u043A\u0430\u043A \u0434\u0432\u0438\u0436\u043E\u043A guide: \u0441\u043D\u0430\u0447\u0430\u043B\u0430 \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u0439 CLAUDE.md, \u0437\u0430\u0442\u0435\u043C vault/00_\u043F\u0440\u043E\u0444\u0438\u043B\u044C/profile.md \u0438 vault/00_\u043F\u0440\u043E\u0444\u0438\u043B\u044C/areas.md, \u0437\u0430\u0442\u0435\u043C .claude/skills/<command>/SKILL.md \u0434\u043B\u044F \u043A\u043E\u043C\u0430\u043D\u0434\u044B.",
    "\u0424\u0430\u0439\u043B\u044B \u043C\u043E\u0436\u043D\u043E \u043C\u0435\u043D\u044F\u0442\u044C \u0442\u043E\u043B\u044C\u043A\u043E \u0432\u043D\u0443\u0442\u0440\u0438 \u0442\u0435\u043A\u0443\u0449\u0435\u0433\u043E workspace. \u041D\u0435 \u0432\u044B\u0445\u043E\u0434\u0438 \u0437\u0430 \u043F\u0440\u0435\u0434\u0435\u043B\u044B \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u044F.",
    '\u0424\u0438\u043D\u0430\u043B\u044C\u043D\u044B\u0439 \u043E\u0442\u0432\u0435\u0442 \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0442\u0435\u043C \u0436\u0435 JSON-\u043E\u0431\u044A\u0435\u043A\u0442\u043E\u043C, \u043A\u043E\u0442\u043E\u0440\u044B\u0439 \u043E\u0436\u0438\u0434\u0430\u0435\u0442 interactive skill: \u043B\u0438\u0431\u043E {"type":"question", ...}, \u043B\u0438\u0431\u043E {"status":"ok|error|cancelled", ...}. \u041D\u0438\u043A\u0430\u043A\u043E\u0433\u043E \u0442\u0435\u043A\u0441\u0442\u0430 \u0432\u043E\u043A\u0440\u0443\u0433 JSON.',
    interactive ? `
\u041D\u0438\u0436\u0435 runtime-\u0438\u043D\u0441\u0442\u0440\u0443\u043A\u0446\u0438\u0438 interactive skill:
${interactive}` : ""
  ].filter(Boolean).join("\n\n");
}
function firstFileChangePath(item) {
  const changes = Array.isArray(item?.changes) ? item.changes : [];
  for (const c of changes) {
    if (typeof c?.path === "string") return c.path;
    if (typeof c?.file === "string") return c.file;
    if (typeof c?.updatedFile === "string") return c.updatedFile;
  }
  return "";
}
function extractAnyJson(text) {
  const fence = text.match(/```json\s*([\s\S]*?)```/i) || text.match(/```\s*([\s\S]*?)```/);
  const candidates = [];
  if (fence) candidates.push(fence[1].trim());
  const braceStart = text.indexOf("{");
  const braceEnd = text.lastIndexOf("}");
  if (braceStart >= 0 && braceEnd > braceStart) {
    candidates.push(text.slice(braceStart, braceEnd + 1));
  }
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
    }
  }
  return null;
}
function extractInlineOptions(text) {
  const lines = text.split("\n").map((l) => l.trim());
  const opts = [];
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
  return opts.length >= 2 ? opts : void 0;
}

// src/runner.ts
var import_node_child_process2 = require("node:child_process");
var path2 = __toESM(require("node:path"));
var fs2 = __toESM(require("node:fs"));
var os2 = __toESM(require("node:os"));
var DEBUG_LOG2 = path2.join(os2.tmpdir(), "guide-plugin-debug.log");
function dbg2(tag, payload) {
  try {
    const line = `[${(/* @__PURE__ */ new Date()).toISOString()}] ${tag} ${typeof payload === "string" ? payload : JSON.stringify(payload)}
`;
    fs2.appendFileSync(DEBUG_LOG2, line);
  } catch {
  }
}
var ClaudeSession = class {
  constructor(opts) {
    this.opts = opts;
  }
  proc = null;
  listeners = /* @__PURE__ */ new Set();
  stdoutBuf = "";
  finalAssistantText = "";
  pendingQuestionToolUseId = null;
  pendingQuestionText = null;
  settled = false;
  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(e) {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch (err) {
        console.error("guide listener", err);
      }
    }
  }
  start() {
    const skillPath = path2.join(this.opts.repoRoot, ".claude", "skills", "interactive", "SKILL.md");
    let skillContent = "";
    try {
      skillContent = fs2.readFileSync(skillPath, "utf8");
    } catch (e) {
      this.emit({ type: "error", message: `interactive skill \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D: ${skillPath}` });
      this.emit({ type: "exit", code: 1 });
      return;
    }
    const args = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--no-session-persistence",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      this.opts.repoRoot,
      "--append-system-prompt",
      skillContent
    ];
    dbg2("spawn", { claude: this.opts.claudePath, cwd: this.opts.repoRoot, args: args.slice(0, -1).concat(["<skill-content-omitted>"]), promptViaStdin: this.opts.prompt });
    try {
      this.proc = (0, import_node_child_process2.spawn)(this.opts.claudePath, args, {
        cwd: this.opts.repoRoot,
        env: { ...process.env, FORCE_COLOR: "0" }
      });
    } catch (err) {
      const msg = err.message;
      dbg2("spawn-error", msg);
      this.emit({ type: "error", message: `spawn failed: ${msg}` });
      this.emit({ type: "exit", code: 1 });
      return;
    }
    this.emit({ type: "started" });
    this.proc.stdout.on("data", (chunk) => {
      const s = chunk.toString("utf8");
      dbg2("stdout", s);
      this.consume(s);
    });
    this.proc.stderr.on("data", (chunk) => {
      const txt = chunk.toString("utf8");
      dbg2("stderr", txt);
      const trimmed = txt.trim();
      if (trimmed) this.emit({ type: "raw_text", text: `[stderr] ${trimmed}` });
    });
    this.proc.on("error", (err) => {
      dbg2("proc-error", err.message);
      this.emit({ type: "error", message: err.message });
    });
    this.proc.on("exit", (code) => {
      dbg2("exit", code);
      if (!this.settled) this.parseFinalJson();
      this.emit({ type: "exit", code: code ?? 0 });
    });
    const initialMessage = {
      type: "user",
      message: { role: "user", content: this.opts.prompt }
    };
    const line = JSON.stringify(initialMessage) + "\n";
    dbg2("stdin-initial", line);
    this.proc.stdin.write(line);
  }
  // Пользователь ответил. Шлём как обычное user message в stdin — multi-turn
  // в том же процессе. Сбрасываем settled чтобы поймать следующий result.
  // Возвращает true если запись успешна, false если процесс мёртв.
  respondToQuestion(answer) {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) {
      dbg2("respond-failed", "proc dead or stdin closed");
      return false;
    }
    const payload = {
      type: "user",
      message: { role: "user", content: answer }
    };
    try {
      const line = JSON.stringify(payload) + "\n";
      dbg2("stdin-answer", line);
      this.proc.stdin.write(line);
      this.settled = false;
      this.finalAssistantText = "";
      return true;
    } catch (e) {
      dbg2("respond-write-error", e.message);
      return false;
    }
  }
  isAlive() {
    return !!(this.proc && !this.proc.killed && this.proc.stdin.writable);
  }
  // Свободный пользовательский ввод в середине процесса (для follow-up).
  sendUserMessage(text) {
    return this.respondToQuestion(text);
  }
  stop() {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
      }
      setTimeout(() => {
        if (this.proc && !this.proc.killed) {
          try {
            this.proc.kill("SIGKILL");
          } catch {
          }
        }
      }, 1500);
    }
  }
  consume(chunk) {
    this.stdoutBuf += chunk;
    let nl;
    while ((nl = this.stdoutBuf.indexOf("\n")) >= 0) {
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (line) this.handleLine(line);
    }
  }
  handleLine(line) {
    let evt;
    try {
      evt = JSON.parse(line);
    } catch {
      return;
    }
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
            const name = block.name;
            const id = block.id;
            const input = block.input;
            this.emit({ type: "tool_use", toolUseId: id, toolName: name, input });
          }
        }
      }
      return;
    }
    if (t === "user") {
      const content = evt?.message?.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === "tool_result") {
            this.emit({
              type: "tool_result",
              toolUseId: block.tool_use_id,
              isError: !!block.is_error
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
  parseFinalJson() {
    if (this.settled) return;
    const text = this.finalAssistantText.trim();
    if (!text) {
      this.settled = true;
      this.emit({
        type: "result",
        payload: { status: "error", message: "\u041F\u0443\u0441\u0442\u043E\u0439 \u043E\u0442\u0432\u0435\u0442 \u043E\u0442 claude (\u0432\u043E\u0437\u043C\u043E\u0436\u043D\u043E \u043E\u0448\u0438\u0431\u043A\u0430 \u0430\u0432\u0442\u043E\u0440\u0438\u0437\u0430\u0446\u0438\u0438 \u0438\u043B\u0438 \u043F\u0440\u043E\u0446\u0435\u0441\u0441 \u0443\u0431\u0438\u0442)." }
      });
      return;
    }
    const json = extractAnyJson2(text);
    if (!json) {
      this.settled = true;
      const parsedOptions = extractInlineOptions2(text);
      this.emit({ type: "text_final", text, parsedOptions });
      return;
    }
    if (json.type === "question") {
      this.settled = true;
      const q = json;
      const opts = Array.isArray(q.options) ? q.options : [];
      const labels = opts.map((o) => typeof o === "string" ? o : o?.label ?? "").filter(Boolean);
      this.emit({
        type: "question",
        toolUseId: "marker",
        // не используется в этом режиме
        message: q.question || q.message || "\u0423\u0442\u043E\u0447\u043D\u0435\u043D\u0438\u0435",
        options: labels.length ? labels : void 0
      });
      return;
    }
    this.settled = true;
    this.emit({ type: "result", payload: json });
  }
};
function extractAnyJson2(text) {
  const fence = text.match(/```json\s*([\s\S]*?)```/i) || text.match(/```\s*([\s\S]*?)```/);
  const candidates = [];
  if (fence) candidates.push(fence[1].trim());
  const braceStart = text.indexOf("{");
  const braceEnd = text.lastIndexOf("}");
  if (braceStart >= 0 && braceEnd > braceStart) {
    candidates.push(text.slice(braceStart, braceEnd + 1));
  }
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
    }
  }
  return null;
}
function extractInlineOptions2(text) {
  const lines = text.split("\n").map((l) => l.trim());
  const opts = [];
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
  return opts.length >= 2 ? opts : void 0;
}

// src/session-factory.ts
function createGuideSession(opts) {
  if (opts.provider === "codex-cli") {
    if (!opts.codexPath) throw new Error("codex CLI \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D");
    return new CodexSession({
      codexPath: opts.codexPath,
      repoRoot: opts.repoRoot,
      prompt: opts.prompt,
      model: opts.codexModel
    });
  }
  if (!opts.claudePath) throw new Error("claude CLI \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D");
  return new ClaudeSession({
    claudePath: opts.claudePath,
    repoRoot: opts.repoRoot,
    prompt: opts.prompt
  });
}

// src/commands.ts
var GUIDE_COMMANDS = [
  {
    id: "guide-quiz",
    name: "Guide: Quiz current note",
    slashCommand: "/quiz",
    icon: "circle-help",
    needsActiveFile: false,
    description: "\u0421\u0433\u0435\u043D\u0435\u0440\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u0442\u0435\u0441\u0442 \u043F\u043E \u0430\u043A\u0442\u0438\u0432\u043D\u043E\u0439 \u0437\u0430\u043C\u0435\u0442\u043A\u0435 \u0442\u0435\u043C\u044B (\u0438\u043B\u0438 \u0441\u043F\u0440\u043E\u0441\u0438\u0442\u044C \u043A\u0430\u043A\u0443\u044E)",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/quiz [[${activeFileBasename}]]`;
      return `/quiz`;
    }
  },
  {
    id: "guide-grade",
    name: "Guide: Grade pending test",
    slashCommand: "/grade",
    icon: "check-circle",
    needsActiveFile: false,
    description: "\u041E\u0446\u0435\u043D\u0438\u0442\u044C \u0440\u0435\u0448\u0451\u043D\u043D\u044B\u0439 \u0442\u0435\u0441\u0442 (\u0430\u043A\u0442\u0438\u0432\u043D\u044B\u0439 \u0438\u043B\u0438 \u0441\u0430\u043C\u044B\u0439 \u0441\u0442\u0430\u0440\u044B\u0439 pending)",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      const inTests = activeFilePath?.includes("40_\u0442\u0435\u0441\u0442\u044B") || activeFilePath?.includes("40_tests");
      if (inTests && activeFileBasename) return `/grade [[${activeFileBasename}]]`;
      return `/grade`;
    }
  },
  {
    id: "guide-learn",
    name: "Guide: Learn area...",
    slashCommand: "/learn",
    icon: "book-open",
    needsActiveFile: false,
    description: "\u041F\u043E\u0441\u0442\u0440\u043E\u0438\u0442\u044C \u043C\u0430\u0440\u0448\u0440\u0443\u0442 \u043F\u043E \u043E\u0431\u043B\u0430\u0441\u0442\u0438 (\u0441\u043F\u0440\u043E\u0441\u0438\u0442 \u043A\u0430\u043A\u0443\u044E \u0438 target_level)",
    buildPrompt: ({ extraArgs }) => {
      const area = extraArgs?.area?.trim();
      const targetLevel = extraArgs?.target_level?.trim();
      const parts = area ? [`/learn [[${area}]]`] : ["/learn"];
      if (targetLevel) parts.push(`target_level=${argValue(targetLevel.replace(/^L/i, ""))}`);
      return parts.join(" ");
    }
  },
  {
    id: "guide-review",
    name: "Guide: Review current note",
    slashCommand: "/review",
    icon: "repeat",
    needsActiveFile: true,
    description: "Self-check \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u0442\u0435\u043C\u044B (\u0434\u0438\u0430\u043B\u043E\u0433: \u0432\u043E\u043F\u0440\u043E\u0441 \u2192 \u043E\u0442\u0432\u0435\u0442 \u2192 confidence)",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (!activeFileBasename) return null;
      if (!isTopicFile(activeFilePath)) return null;
      return `/review [[${activeFileBasename}]]`;
    }
  },
  {
    id: "guide-atomic",
    name: "Guide: New atomic note",
    slashCommand: "/atomic-note",
    icon: "file-plus",
    needsActiveFile: false,
    description: "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u0430\u0442\u043E\u043C\u0430\u0440\u043D\u0443\u044E \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u0442\u0435\u043C\u044B (\u0441\u043F\u0440\u043E\u0441\u0438\u0442 \u0438\u043C\u044F \u0435\u0441\u043B\u0438 \u043D\u0435 \u043F\u0435\u0440\u0435\u0434\u0430\u043D\u043E)",
    buildPrompt: ({ activeFileBasename, activeFilePath, extraArgs }) => {
      const name = extraArgs?.name || (isTopicFile(activeFilePath) ? activeFileBasename : void 0);
      if (name) return `/atomic-note ${name}`;
      return `/atomic-note`;
    }
  },
  {
    id: "guide-decompose",
    name: "Guide: Decompose task...",
    slashCommand: "/decompose",
    icon: "git-branch",
    needsActiveFile: false,
    description: "\u0420\u0430\u0437\u043B\u043E\u0436\u0438\u0442\u044C \u0437\u0430\u0434\u0430\u0447\u0443 \u043D\u0430 \u0433\u0440\u0430\u0444 \u0442\u0435\u043C (skill \u0441\u0430\u043C \u0441\u043F\u0440\u043E\u0441\u0438\u0442 \u043E\u043F\u0438\u0441\u0430\u043D\u0438\u0435 \u0437\u0430\u0434\u0430\u0447\u0438)",
    buildPrompt: ({ extraArgs }) => {
      const task = extraArgs?.task?.trim();
      return task ? `/decompose ${argValue(task)}` : `/decompose`;
    }
  },
  {
    id: "guide-project",
    name: "Guide: Suggest project",
    slashCommand: "/project",
    icon: "rocket",
    needsActiveFile: false,
    description: "\u041C\u0438\u043D\u0438-\u043F\u0440\u043E\u0435\u043A\u0442 \u043F\u043E\u0434 \u0442\u0435\u043C\u044B \u0441 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043D\u043D\u044B\u043C \u043F\u0440\u043E\u0433\u0440\u0435\u0441\u0441\u043E\u043C",
    buildPrompt: () => `/project`
  },
  {
    id: "guide-podcast",
    name: "Guide: Podcast for topic",
    slashCommand: "/podcast",
    icon: "headphones",
    needsActiveFile: false,
    description: "Audio overview \u043F\u043E \u0442\u0435\u043C\u0435 \u0447\u0435\u0440\u0435\u0437 NotebookLM (\u0444\u043E\u043D\u043E\u043C, 10-30 \u043C\u0438\u043D)",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/podcast [[${activeFileBasename}]]`;
      return `/podcast`;
    }
  },
  {
    id: "guide-reset",
    name: "Guide: Reset progress...",
    slashCommand: "/reset",
    icon: "trash-2",
    needsActiveFile: false,
    description: "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C \u043F\u0440\u043E\u0433\u0440\u0435\u0441\u0441 (\u0441 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435\u043C, \u0431\u044D\u043A\u0430\u043F \u0432 .backups/)",
    buildPrompt: ({ extraArgs }) => {
      if (extraArgs?.area) return `/reset [[${extraArgs.area}]]`;
      return `/reset`;
    }
  },
  {
    id: "guide-add-area",
    name: "Guide: Add area",
    slashCommand: "/add-area",
    icon: "plus-square",
    needsActiveFile: false,
    description: "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u043D\u043E\u0432\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C \u0437\u043D\u0430\u043D\u0438\u0439",
    buildPrompt: ({ extraArgs }) => {
      const parts = ["/add-area"];
      if (extraArgs?.name) parts.push(`name=${argValue(extraArgs.name)}`);
      if (extraArgs?.color) parts.push(`color=${argValue(extraArgs.color)}`);
      if (extraArgs?.language) parts.push(`language=${argValue(extraArgs.language)}`);
      if (extraArgs?.target_level) parts.push(`target_level=${argValue(extraArgs.target_level)}`);
      if (extraArgs?.description) parts.push(`description=${argValue(extraArgs.description)}`);
      return parts.join(" ");
    }
  }
];
function argValue(value) {
  if (/^[A-Za-z0-9а-яА-ЯёЁ_.#-]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
function isTopicFile(path4) {
  return Boolean(path4?.includes("10_\u0442\u0435\u043C\u044B/") || path4?.includes("10_topics/"));
}

// src/view.ts
var GUIDE_VIEW_TYPE = "guide-commands-view";
var GuideView = class extends import_obsidian.ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }
  session = null;
  currentCommand = null;
  startedAt = 0;
  timerHandle = null;
  // DOM refs
  cmdBarEl;
  headerEl;
  headerTitleEl;
  headerStatusEl;
  headerSpinnerEl;
  headerStopBtn;
  actionEl;
  actionIconEl;
  actionTextEl;
  messagesEl;
  inputAreaEl;
  inputEl;
  inputHintEl;
  commandButtons = [];
  // Состояние
  pendingQuestion = null;
  pendingForm = null;
  acceptingFollowUp = false;
  getViewType() {
    return GUIDE_VIEW_TYPE;
  }
  getDisplayText() {
    return "Guide";
  }
  getIcon() {
    return "sparkles";
  }
  async onOpen() {
    const root = this.containerEl.children[1];
    root.empty();
    root.addClass("guide-view");
    this.cmdBarEl = root.createDiv({ cls: "guide-cmd-bar" });
    this.commandButtons = [];
    for (const cmd of GUIDE_COMMANDS) {
      const btn = this.cmdBarEl.createEl("button", { cls: "guide-cmd-btn" });
      const iconEl = btn.createSpan({ cls: "guide-cmd-icon" });
      (0, import_obsidian.setIcon)(iconEl, cmd.icon);
      btn.createSpan({ cls: "guide-cmd-label", text: shortLabel(cmd) });
      btn.setAttribute("title", cmd.description || cmd.name);
      btn.setAttribute("aria-label", cmd.name);
      btn.onclick = () => this.runCommand(cmd);
      this.commandButtons.push(btn);
    }
    this.headerEl = root.createDiv({ cls: "guide-header" });
    this.headerSpinnerEl = this.headerEl.createDiv({ cls: "guide-header-spinner" });
    this.headerSpinnerEl.style.display = "none";
    this.headerTitleEl = this.headerEl.createDiv({ cls: "guide-header-title", text: "\u0413\u043E\u0442\u043E\u0432 \u043A \u0440\u0430\u0431\u043E\u0442\u0435" });
    this.headerStatusEl = this.headerEl.createDiv({ cls: "guide-header-status", text: "" });
    this.headerStopBtn = this.headerEl.createEl("button", { cls: "guide-header-stop", text: "\u0421\u0442\u043E\u043F" });
    this.headerStopBtn.style.display = "none";
    this.headerStopBtn.onclick = () => this.stopSession();
    this.actionEl = root.createDiv({ cls: "guide-action" });
    this.actionEl.style.display = "none";
    this.actionIconEl = this.actionEl.createSpan({ cls: "guide-action-icon" });
    (0, import_obsidian.setIcon)(this.actionIconEl, "activity");
    this.actionTextEl = this.actionEl.createSpan({ cls: "guide-action-text" });
    this.messagesEl = root.createDiv({ cls: "guide-messages" });
    this.renderEmptyState();
    this.inputAreaEl = root.createDiv({ cls: "guide-input-area disabled" });
    this.inputEl = this.inputAreaEl.createEl("textarea", {
      cls: "guide-input",
      attr: { placeholder: "\u0412\u044B\u0431\u0435\u0440\u0438 \u043A\u043E\u043C\u0430\u043D\u0434\u0443 \u043D\u0430\u0432\u0435\u0440\u0445\u0443, \u0447\u0442\u043E\u0431\u044B \u043D\u0430\u0447\u0430\u0442\u044C", rows: "2" }
    });
    this.inputHintEl = this.inputAreaEl.createDiv({
      cls: "guide-input-hint",
      text: "Enter \u2014 \u043E\u0442\u043F\u0440\u0430\u0432\u0438\u0442\u044C \xB7 Shift+Enter \u2014 \u043D\u043E\u0432\u0430\u044F \u0441\u0442\u0440\u043E\u043A\u0430"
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
  // Запуск команды
  // ---------------------------------------------------------------------------
  async runCommand(cmd) {
    if (this.session) {
      new import_obsidian.Notice("\u041A\u043E\u043C\u0430\u043D\u0434\u0430 \u0443\u0436\u0435 \u0432 \u0440\u0430\u0431\u043E\u0442\u0435. \u0414\u043E\u0436\u0434\u0438\u0441\u044C \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u0438\u044F \u0438\u043B\u0438 \u043D\u0430\u0436\u043C\u0438 \u0421\u0442\u043E\u043F.");
      return;
    }
    if (this.pendingForm) {
      new import_obsidian.Notice("\u0421\u043D\u0430\u0447\u0430\u043B\u0430 \u0437\u0430\u0432\u0435\u0440\u0448\u0438 \u0442\u0435\u043A\u0443\u0449\u0443\u044E \u0444\u043E\u0440\u043C\u0443 \u0438\u043B\u0438 \u043D\u0430\u0436\u043C\u0438 \u0421\u0442\u043E\u043F.");
      return;
    }
    const ctx = this.buildContext(cmd);
    if (cmd.needsActiveFile && !ctx.activeFileBasename) {
      new import_obsidian.Notice(`${cmd.name}: \u043E\u0442\u043A\u0440\u043E\u0439 \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u0432 \u0440\u0435\u0434\u0430\u043A\u0442\u043E\u0440\u0435 \u0441\u043D\u0430\u0447\u0430\u043B\u0430`);
      return;
    }
    if (cmd.id === "guide-review" && !isTopicPath(ctx.activeFilePath)) {
      new import_obsidian.Notice("Guide: Review \u0440\u0430\u0431\u043E\u0442\u0430\u0435\u0442 \u0442\u043E\u043B\u044C\u043A\u043E \u0441 \u0437\u0430\u043C\u0435\u0442\u043A\u043E\u0439 \u0442\u0435\u043C\u044B \u0438\u0437 10_\u0442\u0435\u043C\u044B.");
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
    const prompt = cmd.buildPrompt(ctx);
    if (!prompt) {
      new import_obsidian.Notice(`${cmd.name}: \u043D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u043E\u0431\u0440\u0430\u0442\u044C prompt`);
      return;
    }
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      new import_obsidian.Notice("\u041A\u043E\u0440\u0435\u043D\u044C \u0440\u0435\u043F\u043E guide \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D. \u041E\u0442\u043A\u0440\u043E\u0439 Settings \u2192 Guide.");
      return;
    }
    if (!this.plugin.isConfigured()) {
      new import_obsidian.Notice("Guide provider \u043D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D. \u041E\u0442\u043A\u0440\u043E\u0439 Settings \u2192 Guide.");
      return;
    }
    this.currentCommand = cmd;
    this.startedAt = Date.now();
    this.clearMessages();
    this.addSystemMessage(`\u0417\u0430\u043F\u0443\u0441\u043A\u0430\u044E ${cmd.slashCommand}\u2026`);
    this.addUserMessage(prompt);
    this.headerTitleEl.setText(cmd.name);
    this.headerSpinnerEl.style.display = "";
    this.headerStopBtn.style.display = "";
    this.actionEl.style.display = "";
    this.actionTextEl.setText("\u0413\u043E\u0442\u043E\u0432\u043B\u044E \u0441\u0435\u0441\u0441\u0438\u044E\u2026");
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.setAttr("placeholder", `\u0416\u0434\u0451\u043C ${providerLabel(this.plugin.settings.provider)}\u2026`);
    this.inputEl.disabled = true;
    this.startTimer();
    this.session = createGuideSession({
      provider: this.plugin.settings.provider,
      claudePath: this.plugin.claudePath,
      codexPath: this.plugin.codexPath,
      codexModel: this.plugin.settings.codexModel,
      repoRoot,
      prompt
    });
    this.session.on((e) => this.onEvent(e));
    this.setCommandButtonsDisabled(true);
    this.session.start();
  }
  // ---------------------------------------------------------------------------
  // Локальные формы команд
  // ---------------------------------------------------------------------------
  startLocalForm(kind, cmd, step) {
    this.currentCommand = cmd;
    this.pendingForm = { kind, cmd, step, values: {} };
    this.clearMessages();
    this.headerTitleEl.setText(cmd.name);
    this.headerStatusEl.setText("\u0437\u0430\u043F\u043E\u043B\u043D\u0438 \u043F\u0430\u0440\u0430\u043C\u0435\u0442\u0440\u044B");
    this.headerSpinnerEl.style.display = "none";
    this.headerStopBtn.style.display = "";
    this.actionEl.style.display = "none";
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.disabled = false;
    this.setCommandButtonsDisabled(true);
    this.askLocalFormStep();
  }
  askLocalFormStep() {
    const form = this.pendingForm;
    if (!form) return;
    const questions = {
      name: {
        message: "\u0418\u043C\u044F \u043D\u043E\u0432\u043E\u0439 \u043E\u0431\u043B\u0430\u0441\u0442\u0438? \u0411\u0435\u0437 \u043F\u0440\u043E\u0431\u0435\u043B\u043E\u0432, \u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440 `rust`, `go`, `machine-learning`.",
        placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: rust"
      },
      color: {
        message: "\u0426\u0432\u0435\u0442 \u0434\u043B\u044F \u0433\u0440\u0430\u0444\u0430 Obsidian? \u041C\u043E\u0436\u043D\u043E \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435\u043C \u0438\u043B\u0438 hex.",
        placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: \u0440\u0436\u0430\u0432\u044B\u0439 \u0438\u043B\u0438 #a0522d",
        options: ["\u0440\u0436\u0430\u0432\u044B\u0439", "\u0441\u0438\u043D\u0438\u0439", "\u0437\u0435\u043B\u0451\u043D\u044B\u0439", "\u043E\u0440\u0430\u043D\u0436\u0435\u0432\u044B\u0439", "\u0444\u0438\u043E\u043B\u0435\u0442\u043E\u0432\u044B\u0439"]
      },
      target_level: {
        message: "\u0426\u0435\u043B\u0435\u0432\u043E\u0439 \u0443\u0440\u043E\u0432\u0435\u043D\u044C \u043F\u043E \u0443\u043C\u043E\u043B\u0447\u0430\u043D\u0438\u044E?",
        placeholder: "\u0412\u044B\u0431\u0435\u0440\u0438 L3/L4/L5 \u0438\u043B\u0438 \u0432\u0432\u0435\u0434\u0438 1-5",
        options: ["L3", "L4", "L5"]
      },
      language: {
        message: "\u041E\u0441\u043D\u043E\u0432\u043D\u043E\u0439 \u044F\u0437\u044B\u043A \u043A\u043E\u0434\u0430 \u0434\u043B\u044F \u043E\u0431\u043B\u0430\u0441\u0442\u0438? \u0415\u0441\u043B\u0438 \u043D\u0435 \u043F\u0440\u0438\u043C\u0435\u043D\u0438\u043C\u043E, \u043F\u0440\u043E\u043F\u0443\u0441\u0442\u0438.",
        placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: Rust \u0438\u043B\u0438 \u041F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442\u044C",
        options: ["\u041F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442\u044C", "Kotlin", "Java", "Rust", "Go", "Python"]
      },
      description: {
        message: "\u041A\u043E\u0440\u043E\u0442\u043A\u043E\u0435 \u043E\u043F\u0438\u0441\u0430\u043D\u0438\u0435 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u0434\u043B\u044F \u0442\u0430\u0431\u043B\u0438\u0446\u044B. \u041C\u043E\u0436\u043D\u043E \u043F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442\u044C, \u0430\u0433\u0435\u043D\u0442 \u0441\u0433\u0435\u043D\u0435\u0440\u0438\u0440\u0443\u0435\u0442 \u0441\u0430\u043C.",
        placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: Rust: ownership, borrow checker, async, \u044D\u043A\u043E\u0441\u0438\u0441\u0442\u0435\u043C\u0430",
        options: ["\u041F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442\u044C"]
      },
      learn_area: {
        message: "\u041A\u0430\u043A\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C \u0443\u0447\u0438\u043C? \u041C\u043E\u0436\u043D\u043E \u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044E\u0449\u0443\u044E \u0438\u0437 areas.md \u0438\u043B\u0438 \u043D\u043E\u0432\u0443\u044E, \u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440 `kafka`, `rust`, `postgres`.",
        placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: kafka"
      },
      learn_target_level: {
        message: "\u0414\u043E \u043A\u0430\u043A\u043E\u0433\u043E \u0443\u0440\u043E\u0432\u043D\u044F \u0441\u0442\u0440\u043E\u0438\u0442\u044C \u043C\u0430\u0440\u0448\u0440\u0443\u0442?",
        placeholder: "\u0412\u044B\u0431\u0435\u0440\u0438 L3/L4/L5 \u0438\u043B\u0438 \u0432\u0432\u0435\u0434\u0438 1-5",
        options: ["L3", "L4", "L5"]
      },
      atomic_name: {
        message: "\u041D\u0430\u0437\u0432\u0430\u043D\u0438\u0435 \u043D\u043E\u0432\u043E\u0439 \u0430\u0442\u043E\u043C\u0430\u0440\u043D\u043E\u0439 \u0442\u0435\u043C\u044B? \u0415\u0441\u043B\u0438 \u043E\u0442\u043A\u0440\u043E\u0435\u0448\u044C \u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044E\u0449\u0443\u044E \u0442\u0435\u043C\u0443 \u0438\u0437 10_\u0442\u0435\u043C\u044B, \u043A\u043E\u043C\u0430\u043D\u0434\u0430 \u0432\u043E\u0437\u044C\u043C\u0451\u0442 \u0435\u0451 \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438.",
        placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: kafka consumer group rebalancing"
      },
      decompose_task: {
        message: "\u041E\u043F\u0438\u0448\u0438 \u0437\u0430\u0434\u0430\u0447\u0443 \u0438\u043B\u0438 \u0446\u0435\u043B\u044C \u0432 \u0441\u0432\u043E\u0431\u043E\u0434\u043D\u043E\u0439 \u0444\u043E\u0440\u043C\u0435. \u041E\u0442\u043A\u0443\u0434\u0430 \u0437\u0430\u0434\u0430\u0447\u0430 \u0432\u0441\u043F\u043B\u044B\u043B\u0430, \u0447\u0442\u043E \u043D\u0443\u0436\u043D\u043E \u0441\u0434\u0435\u043B\u0430\u0442\u044C, \u043A\u0430\u043A\u043E\u0439 \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442 \u0436\u0434\u0451\u0448\u044C.",
        placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: \u043D\u0443\u0436\u043D\u043E \u0441\u0434\u0435\u043B\u0430\u0442\u044C exactly-once consumer \u0434\u043B\u044F \u043F\u043B\u0430\u0442\u0451\u0436\u043D\u043E\u0433\u043E \u0442\u043E\u043F\u0438\u043A\u0430 \u0432 Kafka"
      }
    };
    const q = questions[form.step];
    this.renderLocalQuestion(q.message, q.options);
    this.inputEl.value = "";
    this.inputEl.disabled = false;
    this.inputEl.setAttr("placeholder", q.placeholder);
    this.inputEl.focus();
  }
  renderLocalQuestion(message, options) {
    const msgEl = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-assistant" });
    msgEl.createDiv({ cls: "guide-msg-header", text: "guide \u0441\u043F\u0440\u0430\u0448\u0438\u0432\u0430\u0435\u0442" });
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
  submitLocalFormValue(raw) {
    const form = this.pendingForm;
    if (!form) return;
    const value = raw.trim();
    if (!value) return;
    this.addUserMessage(value);
    if (form.step === "name") {
      if (!/^[A-Za-z0-9а-яА-ЯёЁ_-]+$/.test(value)) {
        this.addSystemMessage("\u0418\u043C\u044F area \u0434\u043E\u043B\u0436\u043D\u043E \u0431\u044B\u0442\u044C \u0431\u0435\u0437 \u043F\u0440\u043E\u0431\u0435\u043B\u043E\u0432: \u0431\u0443\u043A\u0432\u044B, \u0446\u0438\u0444\u0440\u044B, \u0434\u0435\u0444\u0438\u0441 \u0438\u043B\u0438 underscore.");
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
        this.addSystemMessage("target_level \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0447\u0438\u0441\u043B\u043E\u043C 1-5.");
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
        this.addSystemMessage("Area \u0434\u043E\u043B\u0436\u043D\u0430 \u0431\u044B\u0442\u044C \u043A\u043E\u0440\u043E\u0442\u043A\u0438\u043C \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u0435\u043C \u0431\u0435\u0437 \u0441\u043F\u0435\u0446\u0441\u0438\u043C\u0432\u043E\u043B\u043E\u0432.");
        this.askLocalFormStep();
        return;
      }
      form.values.area = value;
      form.step = "learn_target_level";
    } else if (form.step === "learn_target_level") {
      const level = value.replace(/^L/i, "");
      if (!/^[1-5]$/.test(level)) {
        this.addSystemMessage("target_level \u0434\u043E\u043B\u0436\u0435\u043D \u0431\u044B\u0442\u044C \u0447\u0438\u0441\u043B\u043E\u043C 1-5.");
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
    }
    this.askLocalFormStep();
  }
  async finishLocalForm() {
    const form = this.pendingForm;
    if (!form) return;
    this.pendingForm = null;
    const prompt = form.cmd.buildPrompt({
      ...this.buildContext(form.cmd),
      extraArgs: form.values
    });
    if (!prompt) {
      new import_obsidian.Notice(`\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0441\u043E\u0431\u0440\u0430\u0442\u044C ${form.cmd.slashCommand}`);
      this.cleanupAfterSession();
      return;
    }
    this.addSystemMessage("\u041F\u0430\u0440\u0430\u043C\u0435\u0442\u0440\u044B \u0441\u043E\u0431\u0440\u0430\u043D\u044B, \u0437\u0430\u043F\u0443\u0441\u043A\u0430\u044E \u0430\u0433\u0435\u043D\u0442\u0430");
    await this.runWithPrompt(form.cmd, prompt);
  }
  stopSession() {
    if (this.session) {
      this.session.stop();
      this.addSystemMessage("\u041E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u0435\u043C");
    }
    if (this.pendingForm) {
      this.pendingForm = null;
      this.addSystemMessage("\u0424\u043E\u0440\u043C\u0430 \u043E\u0442\u043C\u0435\u043D\u0435\u043D\u0430");
    }
    this.cleanupAfterSession();
  }
  cleanupAfterSession() {
    this.session = null;
    if (!this.pendingQuestion && !this.pendingForm) this.currentCommand = null;
    this.acceptingFollowUp = false;
    this.stopTimer();
    this.headerSpinnerEl.style.display = "none";
    this.headerStopBtn.style.display = "none";
    if (this.pendingQuestion || this.pendingForm) {
      this.inputAreaEl.removeClass("disabled");
      this.inputEl.disabled = false;
      if (!this.pendingForm) this.inputEl.setAttr("placeholder", "\u041A\u043B\u0438\u043A\u043D\u0438 \u0432\u0430\u0440\u0438\u0430\u043D\u0442 \u0438\u043B\u0438 \u043D\u0430\u043F\u0438\u0448\u0438 \u0441\u0432\u043E\u0439 \u043E\u0442\u0432\u0435\u0442\u2026");
    } else {
      this.actionEl.style.display = "none";
      this.inputAreaEl.addClass("disabled");
      this.inputEl.disabled = true;
      this.inputEl.value = "";
      this.inputEl.setAttr("placeholder", "\u0412\u044B\u0431\u0435\u0440\u0438 \u043A\u043E\u043C\u0430\u043D\u0434\u0443 \u043D\u0430\u0432\u0435\u0440\u0445\u0443, \u0447\u0442\u043E\u0431\u044B \u043D\u0430\u0447\u0430\u0442\u044C");
    }
    this.setCommandButtonsDisabled(Boolean(this.session || this.pendingQuestion || this.pendingForm));
  }
  // ---------------------------------------------------------------------------
  // События сессии
  // ---------------------------------------------------------------------------
  onEvent(e) {
    switch (e.type) {
      case "started":
        this.headerStatusEl.setText("\u0441\u0435\u0441\u0441\u0438\u044F \u0430\u043A\u0442\u0438\u0432\u043D\u0430");
        this.setAction("activity", "\u0420\u0430\u0431\u043E\u0442\u0430\u0435\u0442\u2026");
        break;
      case "tool_use":
        this.setAction(toolIcon(e.toolName), describeTool(e.toolName, e.input));
        break;
      case "tool_result":
        this.setAction("activity", "\u0414\u0443\u043C\u0430\u0435\u0442\u2026");
        break;
      case "assistant_text":
        break;
      case "question":
        this.handleQuestion(e.message, e.options);
        this.stopTimer();
        this.headerSpinnerEl.style.display = "none";
        this.headerStopBtn.style.display = "";
        break;
      case "result":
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
        this.cleanupAfterSession();
        break;
    }
  }
  handleQuestion(message, options) {
    this.pendingQuestion = { message, options };
    this.setAction("message-circle-question", "\u0416\u0434\u0451\u0442 \u0442\u0432\u043E\u0439 \u043E\u0442\u0432\u0435\u0442");
    this.setCommandButtonsDisabled(true);
    const msgEl = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-assistant" });
    msgEl.createDiv({ cls: "guide-msg-header", text: "guide \u0441\u043F\u0440\u0430\u0448\u0438\u0432\u0430\u0435\u0442" });
    msgEl.createDiv({ cls: "guide-msg-body", text: message });
    if (options && options.length > 0) {
      const optsEl = msgEl.createDiv({ cls: "guide-options" });
      for (const opt of options) {
        const btn = optsEl.createEl("button", { cls: "guide-option-btn", text: opt });
        btn.onclick = () => this.sendAnswer(opt);
      }
    }
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.disabled = false;
    this.inputEl.setAttr("placeholder", "\u041A\u043B\u0438\u043A\u043D\u0438 \u0432\u0430\u0440\u0438\u0430\u043D\u0442 \u0438\u043B\u0438 \u043D\u0430\u043F\u0438\u0448\u0438 \u0441\u0432\u043E\u0439 \u043E\u0442\u0432\u0435\u0442\u2026");
    this.inputEl.focus();
    this.scrollToBottom();
  }
  sendAnswer(answer) {
    const cmd = this.currentCommand;
    if (!cmd) return;
    const question = this.pendingQuestion?.message || "(\u0432\u043E\u043F\u0440\u043E\u0441)";
    this.addUserMessage(answer);
    this.pendingQuestion = null;
    if (this.session && this.session.isAlive()) {
      const ok = this.session.respondToQuestion(answer);
      if (ok) {
        this.startedAt = Date.now();
        this.headerSpinnerEl.style.display = "";
        this.headerStopBtn.style.display = "";
        this.actionEl.style.display = "";
        this.actionTextEl.setText("\u0414\u0443\u043C\u0430\u0435\u0442\u2026");
        this.inputEl.disabled = true;
        this.inputEl.setAttr("placeholder", `\u0416\u0434\u0451\u043C ${providerLabel(this.plugin.settings.provider)}\u2026`);
        this.startTimer();
        return;
      }
    }
    this.continueAfterQuestion(cmd, question, answer);
  }
  async continueAfterQuestion(cmd, question, answer) {
    const ctx = this.buildContext(cmd);
    const basePrompt = cmd.buildPrompt(ctx);
    if (!basePrompt) {
      new import_obsidian.Notice("\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0435\u0440\u0435\u0441\u043E\u0431\u0440\u0430\u0442\u044C prompt");
      return;
    }
    const enriched = `${basePrompt}

(\u0422\u044B \u0440\u0430\u043D\u0435\u0435 \u0437\u0430\u0434\u0430\u043B \u0432\u043E\u043F\u0440\u043E\u0441: "${question}". \u041C\u043E\u0439 \u043E\u0442\u0432\u0435\u0442: "${answer}". \u041F\u0440\u043E\u0434\u043E\u043B\u0436\u0430\u0439 \u0438 \u0444\u0438\u043D\u0430\u043B\u0438\u0437\u0438\u0440\u0443\u0439 JSON-result, \u0431\u0435\u0437 \u043D\u043E\u0432\u044B\u0445 \u0432\u043E\u043F\u0440\u043E\u0441\u043E\u0432 \u0435\u0441\u043B\u0438 \u0432\u043E\u0437\u043C\u043E\u0436\u043D\u043E.)`;
    this.addSystemMessage("\u0421\u0435\u0441\u0441\u0438\u044F \u0437\u0430\u043A\u0440\u044B\u043B\u0430\u0441\u044C \u2014 \u0441\u0442\u0430\u0440\u0442\u0443\u044E \u043D\u043E\u0432\u0443\u044E \u0441 \u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442\u043E\u043C");
    await this.runWithPrompt(cmd, enriched);
  }
  submitInput() {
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
  handleResult(payload) {
    this.addResultMessage(payload);
    const t = ((Date.now() - this.startedAt) / 1e3).toFixed(0);
    this.headerStatusEl.setText(`\u0433\u043E\u0442\u043E\u0432\u043E \u0437\u0430 ${t}s`);
    this.stopTimer();
    this.headerSpinnerEl.style.display = "none";
    this.actionEl.style.display = "none";
    this.finishSessionAutomatically();
  }
  // Агент написал ответ обычным текстом без финального JSON (и без JSON-маркера question).
  // Показываем как нормальное сообщение, options как кнопки.
  handleTextFinal(text, parsedOptions) {
    const cmd = this.currentCommand;
    const msgEl = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-assistant" });
    msgEl.createDiv({ cls: "guide-msg-header", text: "guide" });
    msgEl.createDiv({ cls: "guide-msg-body", text });
    if (parsedOptions && parsedOptions.length >= 2 && cmd) {
      const optsEl = msgEl.createDiv({ cls: "guide-options" });
      for (const opt of parsedOptions) {
        const btn = optsEl.createEl("button", { cls: "guide-option-btn", text: opt });
        btn.onclick = () => {
          if (this.session && this.session.isAlive() && this.session.respondToQuestion(opt)) {
            this.addUserMessage(opt);
            this.startedAt = Date.now();
            this.startTimer();
            this.headerSpinnerEl.style.display = "";
            this.actionEl.style.display = "";
            this.actionTextEl.setText("\u0414\u0443\u043C\u0430\u0435\u0442\u2026");
          } else {
            this.continueWithChoice(cmd, opt);
          }
        };
      }
    }
    msgEl.createDiv({
      cls: "guide-result-next",
      text: "\u042D\u0442\u043E\u0442 \u043E\u0442\u0432\u0435\u0442 \u2014 \u043E\u0431\u044B\u0447\u043D\u044B\u0439 \u0442\u0435\u043A\u0441\u0442 \u0431\u0435\u0437 JSON-\u043C\u0430\u0440\u043A\u0435\u0440\u0430. \u041A\u043B\u0438\u043A\u043D\u0438 \u0432\u0430\u0440\u0438\u0430\u043D\u0442, \u0447\u0442\u043E\u0431\u044B \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0438\u0442\u044C."
    });
    const t = ((Date.now() - this.startedAt) / 1e3).toFixed(0);
    const keepsSessionForChoice = Boolean(parsedOptions && parsedOptions.length >= 2 && cmd);
    this.headerStatusEl.setText(keepsSessionForChoice ? `\u0442\u0435\u043A\u0441\u0442 \u0437\u0430 ${t}s \xB7 \u0436\u0434\u0451\u0442 \u0432\u044B\u0431\u043E\u0440` : `\u0442\u0435\u043A\u0441\u0442 \u0437\u0430 ${t}s`);
    if (!keepsSessionForChoice) this.finishSessionAutomatically();
    this.scrollToBottom();
  }
  finishSessionAutomatically() {
    const session = this.session;
    if (!session || !session.isAlive()) return;
    this.addSystemMessage("\u0421\u0435\u0441\u0441\u0438\u044F \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u0430 \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438");
    session.stop();
  }
  // Перезапустить ту же команду с подсказкой «мой выбор — X».
  // Новый процесс получит контекст через initial prompt.
  async continueWithChoice(cmd, choice) {
    const ctx = this.buildContext(cmd);
    const basePrompt = cmd.buildPrompt(ctx);
    if (!basePrompt) {
      new import_obsidian.Notice("\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u0435\u0440\u0435\u0441\u043E\u0431\u0440\u0430\u0442\u044C prompt");
      return;
    }
    const enriched = `${basePrompt} \u2014 \u043C\u043E\u0439 \u043E\u0442\u0432\u0435\u0442 \u043D\u0430 \u043F\u0440\u0435\u0434\u044B\u0434\u0443\u0449\u0438\u0439 \u0432\u043E\u043F\u0440\u043E\u0441: "${choice}". \u041F\u0440\u043E\u0434\u043E\u043B\u0436\u0430\u0439 \u0438 \u0444\u0438\u043D\u0430\u043B\u0438\u0437\u0438\u0440\u0443\u0439 JSON.`;
    await this.runWithPrompt(cmd, enriched);
  }
  async runWithPrompt(cmd, prompt) {
    if (this.session) {
      new import_obsidian.Notice("\u041A\u043E\u043C\u0430\u043D\u0434\u0430 \u0443\u0436\u0435 \u0432 \u0440\u0430\u0431\u043E\u0442\u0435");
      return;
    }
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot || !this.plugin.isConfigured()) {
      new import_obsidian.Notice("Guide \u043D\u0435 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D");
      return;
    }
    this.currentCommand = cmd;
    this.startedAt = Date.now();
    this.addUserMessage(prompt);
    this.headerTitleEl.setText(cmd.name);
    this.headerSpinnerEl.style.display = "";
    this.headerStopBtn.style.display = "";
    this.actionEl.style.display = "";
    this.actionTextEl.setText("\u0413\u043E\u0442\u043E\u0432\u043B\u044E \u0441\u0435\u0441\u0441\u0438\u044E\u2026");
    this.inputEl.disabled = true;
    this.startTimer();
    this.session = createGuideSession({
      provider: this.plugin.settings.provider,
      claudePath: this.plugin.claudePath,
      codexPath: this.plugin.codexPath,
      codexModel: this.plugin.settings.codexModel,
      repoRoot,
      prompt
    });
    this.session.on((e) => this.onEvent(e));
    this.setCommandButtonsDisabled(true);
    this.session.start();
  }
  // ---------------------------------------------------------------------------
  // Сообщения
  // ---------------------------------------------------------------------------
  clearMessages() {
    this.messagesEl.empty();
  }
  renderEmptyState() {
    const empty = this.messagesEl.createDiv({ cls: "guide-empty" });
    empty.createDiv({ cls: "guide-empty-title", text: "Guide \u0433\u043E\u0442\u043E\u0432 \u043A \u0441\u0435\u0441\u0441\u0438\u0438" });
    empty.createDiv({
      cls: "guide-empty-text",
      text: "\u0412\u044B\u0431\u0435\u0440\u0438 \u043A\u043E\u043C\u0430\u043D\u0434\u0443 \u0441\u0432\u0435\u0440\u0445\u0443. \u0415\u0441\u043B\u0438 \u043A\u043E\u043C\u0430\u043D\u0434\u0435 \u043D\u0443\u0436\u043D\u044B \u043F\u0430\u0440\u0430\u043C\u0435\u0442\u0440\u044B, \u043F\u043B\u0430\u0433\u0438\u043D \u0441\u043F\u0440\u043E\u0441\u0438\u0442 \u0438\u0445 \u0434\u043E \u0437\u0430\u043F\u0443\u0441\u043A\u0430 \u0430\u0433\u0435\u043D\u0442\u0430."
    });
    empty.createDiv({
      cls: "guide-empty-text",
      text: "Review \u0438 quiz \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u044E\u0442 \u0430\u043A\u0442\u0438\u0432\u043D\u0443\u044E \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u0442\u043E\u043B\u044C\u043A\u043E \u0435\u0441\u043B\u0438 \u044D\u0442\u043E \u0442\u0435\u043C\u0430 \u0438\u0437 10_\u0442\u0435\u043C\u044B."
    });
  }
  addSystemMessage(text) {
    this.messagesEl.createDiv({ cls: "guide-msg guide-msg-system", text });
    this.scrollToBottom();
  }
  addUserMessage(text) {
    const el = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-user" });
    el.createDiv({ cls: "guide-msg-header", text: "\u0442\u044B" });
    el.createDiv({ cls: "guide-msg-body", text });
    this.scrollToBottom();
  }
  addResultMessage(r) {
    const cls = r.status === "ok" ? "guide-msg-result-ok" : r.status === "error" ? "guide-msg-result-error" : "guide-msg-result-cancelled";
    const el = this.messagesEl.createDiv({ cls: `guide-msg guide-msg-assistant ${cls}` });
    el.createDiv({ cls: "guide-msg-header", text: r.status });
    el.createDiv({ cls: "guide-msg-body", text: r.message || "(\u0431\u0435\u0437 \u0441\u043E\u043E\u0431\u0449\u0435\u043D\u0438\u044F)" });
    const listSection = (title, items) => {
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
      el.createDiv({ cls: "guide-result-next", text: `\u2192 ${r.next_action}` });
    }
    this.scrollToBottom();
  }
  async openFile(relPath) {
    const vaultRel = relPath.replace(/^vault\//, "");
    const file = this.app.vault.getAbstractFileByPath(vaultRel);
    if (file && file instanceof import_obsidian.TFile) {
      await this.app.workspace.getLeaf(false).openFile(file);
    } else {
      new import_obsidian.Notice(`\u041D\u0435 \u043D\u0430\u0448\u0451\u043B ${vaultRel} \u0432 vault`);
    }
  }
  setAction(icon, text) {
    this.actionEl.style.display = "";
    this.actionIconEl.empty();
    (0, import_obsidian.setIcon)(this.actionIconEl, icon);
    this.actionTextEl.setText(text);
  }
  scrollToBottom() {
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }
  setCommandButtonsDisabled(disabled) {
    for (const btn of this.commandButtons) {
      btn.disabled = disabled;
    }
  }
  // ---------------------------------------------------------------------------
  // Таймер
  // ---------------------------------------------------------------------------
  startTimer() {
    this.stopTimer();
    const tick = () => {
      const t = Math.floor((Date.now() - this.startedAt) / 1e3);
      this.headerStatusEl.setText(`${t}s`);
    };
    tick();
    this.timerHandle = window.setInterval(tick, 1e3);
  }
  stopTimer() {
    if (this.timerHandle != null) {
      window.clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
  }
  // ---------------------------------------------------------------------------
  // Контекст команды
  // ---------------------------------------------------------------------------
  buildContext(_cmd) {
    const file = this.app.workspace.getActiveFile();
    return {
      activeFileBasename: file?.basename,
      activeFilePath: file?.path
    };
  }
};
function shortLabel(cmd) {
  return cmd.slashCommand.replace(/^\//, "");
}
function providerLabel(provider) {
  return provider === "codex-cli" ? "Codex" : "Claude";
}
function isSkip(value) {
  return ["skip", "\u043F\u0440\u043E\u043F\u0443\u0441\u0442\u0438\u0442\u044C", "-", "\u043D\u0435\u0442", "none"].includes(value.trim().toLowerCase());
}
function isTopicPath(path4) {
  return Boolean(path4?.includes("10_\u0442\u0435\u043C\u044B/") || path4?.includes("10_topics/"));
}
function toolIcon(name) {
  switch (name) {
    case "Read":
      return "file-text";
    case "Write":
      return "file-plus";
    case "Edit":
      return "edit-3";
    case "Glob":
      return "search";
    case "Grep":
      return "search";
    case "Bash":
      return "terminal";
    case "TodoWrite":
      return "list-checks";
    case "SendUserMessage":
      return "message-circle";
    default:
      return "activity";
  }
}
function describeTool(name, input) {
  const trim = (s, n = 60) => s.length > n ? s.slice(0, n - 1) + "\u2026" : s;
  switch (name) {
    case "Read":
    case "Edit":
    case "Write": {
      const p = input?.file_path;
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
function shortPath(p) {
  return p.replace(/^.*\/vault\//, "vault/").replace(/^.*\/\.claude\//, ".claude/");
}

// src/repo.ts
var import_obsidian2 = require("obsidian");
var fs3 = __toESM(require("node:fs"));
var path3 = __toESM(require("node:path"));
function resolveRepoRoot(vault) {
  const adapter = vault.adapter;
  if (!(adapter instanceof import_obsidian2.FileSystemAdapter)) return null;
  const vaultPath = adapter.getBasePath();
  const parent = path3.dirname(vaultPath);
  if (hasGuideRepo(parent)) return parent;
  if (hasGuideRepo(vaultPath)) return vaultPath;
  return null;
}
function hasGuideRepo(dir) {
  try {
    return fs3.existsSync(path3.join(dir, ".claude", "skills", "interactive", "SKILL.md"));
  } catch {
    return false;
  }
}
function locateClaude(envBin) {
  return locateBinary("claude", envBin, [
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    process.env.HOME ? path3.join(process.env.HOME, ".claude", "local", "claude") : "",
    process.env.HOME ? path3.join(process.env.HOME, ".npm-global", "bin", "claude") : "",
    process.env.HOME ? path3.join(process.env.HOME, ".npm", "global", "bin", "claude") : "",
    process.env.HOME ? path3.join(process.env.HOME, ".volta", "bin", "claude") : ""
  ]);
}
function locateCodex(envBin) {
  return locateBinary("codex", envBin, [
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    process.env.HOME ? path3.join(process.env.HOME, ".npm-global", "bin", "codex") : "",
    process.env.HOME ? path3.join(process.env.HOME, ".npm", "global", "bin", "codex") : "",
    process.env.HOME ? path3.join(process.env.HOME, ".volta", "bin", "codex") : "",
    process.env.HOME ? path3.join(process.env.HOME, ".local", "bin", "codex") : ""
  ]);
}
function locateBinary(name, envBin, candidates) {
  if (envBin && safeStat(envBin)) return envBin;
  for (const c of candidates.filter(Boolean)) {
    if (safeStat(c)) return c;
  }
  const pathDirs = (process.env.PATH || "").split(path3.delimiter);
  for (const dir of pathDirs) {
    const full = path3.join(dir, name);
    if (safeStat(full)) return full;
  }
  return null;
}
function safeStat(p) {
  try {
    const s = fs3.statSync(p);
    return s.isFile() || s.isSymbolicLink();
  } catch {
    return false;
  }
}

// src/main.ts
var DEFAULT_SETTINGS = {
  provider: "claude-code",
  claudeBinOverride: "",
  codexBinOverride: "",
  codexModel: "",
  repoRootOverride: ""
};
var GuidePlugin = class extends import_obsidian3.Plugin {
  repoRoot = null;
  claudePath = null;
  codexPath = null;
  statusBarEl = null;
  async onload() {
    await this.loadSettings();
    this.resolvePaths();
    this.registerView(GUIDE_VIEW_TYPE, (leaf) => new GuideView(leaf, this));
    this.addRibbonIcon("sparkles", "Open Guide", () => this.activateView());
    this.addCommand({
      id: "guide-open-view",
      name: "Open Guide panel",
      callback: () => this.activateView()
    });
    for (const cmd of GUIDE_COMMANDS) {
      this.addCommand({
        id: cmd.id,
        name: cmd.name,
        callback: async () => {
          const view = await this.activateView();
          if (view) await view.runCommand(cmd);
        }
      });
    }
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("guide-statusbar");
    this.renderStatusBar(this.isConfigured() ? "ready" : "missing");
    this.statusBarEl.onclick = () => this.activateView();
    this.addSettingTab(new GuideSettingTab(this.app, this));
  }
  onunload() {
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
    this.repoRoot = this.settings.repoRootOverride ? this.settings.repoRootOverride : resolveRepoRoot(this.app.vault);
    this.claudePath = locateClaude(this.settings.claudeBinOverride || void 0);
    this.codexPath = locateCodex(this.settings.codexBinOverride || void 0);
  }
  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(GUIDE_VIEW_TYPE)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) return null;
      await leaf.setViewState({ type: GUIDE_VIEW_TYPE, active: true });
    }
    workspace.revealLeaf(leaf);
    return leaf.view;
  }
  renderStatusBar(state) {
    if (!this.statusBarEl) return;
    this.statusBarEl.empty();
    const dot = this.statusBarEl.createSpan({ cls: "guide-statusbar-dot" });
    if (state === "running") dot.addClass("active");
    if (state === "ok") dot.addClass("ok");
    if (state === "error") dot.addClass("error");
    const label = this.statusBarEl.createSpan({
      text: state === "missing" ? "Guide: not configured" : `Guide: ${this.settings.provider}`
    });
    label.style.fontSize = "11px";
  }
  isConfigured() {
    if (!this.repoRoot) return false;
    if (this.settings.provider === "codex-cli") return !!this.codexPath;
    return !!this.claudePath;
  }
};
var GuideSettingTab = class extends import_obsidian3.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h3", { text: "Guide" });
    new import_obsidian3.Setting(containerEl).setName("Provider").setDesc("\u041A\u0442\u043E \u0432\u044B\u043F\u043E\u043B\u043D\u044F\u0435\u0442 \u043A\u043E\u043C\u0430\u043D\u0434\u044B guide \u0438\u0437 Obsidian.").addDropdown((d) => d.addOption("claude-code", "Claude Code").addOption("codex-cli", "OpenAI Codex CLI").setValue(this.plugin.settings.provider).onChange(async (v) => {
      this.plugin.settings.provider = v;
      await this.plugin.saveSettings();
      this.display();
    }));
    new import_obsidian3.Setting(containerEl).setName("\u041A\u043E\u0440\u0435\u043D\u044C \u0440\u0435\u043F\u043E\u0437\u0438\u0442\u043E\u0440\u0438\u044F guide").setDesc(`\u0413\u0434\u0435 \u043B\u0435\u0436\u0438\u0442 .claude/skills/ \u0438 vault/. \u0421\u0435\u0439\u0447\u0430\u0441 \u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0451\u043D \u043A\u0430\u043A: ${this.plugin.repoRoot || "\u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D"}`).addText((t) => t.setPlaceholder("/path/to/guide (\u043F\u0443\u0441\u0442\u043E = \u0430\u0432\u0442\u043E\u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u0435)").setValue(this.plugin.settings.repoRootOverride).onChange(async (v) => {
      this.plugin.settings.repoRootOverride = v.trim();
      await this.plugin.saveSettings();
    }));
    new import_obsidian3.Setting(containerEl).setName("\u041F\u0443\u0442\u044C \u043A claude CLI").setDesc(`\u0418\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442\u0441\u044F provider-\u043E\u043C Claude Code. \u0421\u0435\u0439\u0447\u0430\u0441: ${this.plugin.claudePath || "\u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D."}`).addText((t) => t.setPlaceholder("/opt/homebrew/bin/claude (\u043F\u0443\u0441\u0442\u043E = \u0430\u0432\u0442\u043E\u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u0435)").setValue(this.plugin.settings.claudeBinOverride).onChange(async (v) => {
      this.plugin.settings.claudeBinOverride = v.trim();
      await this.plugin.saveSettings();
    }));
    new import_obsidian3.Setting(containerEl).setName("\u041F\u0443\u0442\u044C \u043A codex CLI").setDesc(`\u0418\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442\u0441\u044F provider-\u043E\u043C OpenAI Codex CLI \u0447\u0435\u0440\u0435\u0437 codex app-server. \u0421\u0435\u0439\u0447\u0430\u0441: ${this.plugin.codexPath || "\u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D."}`).addText((t) => t.setPlaceholder("/opt/homebrew/bin/codex (\u043F\u0443\u0441\u0442\u043E = \u0430\u0432\u0442\u043E\u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u0435)").setValue(this.plugin.settings.codexBinOverride).onChange(async (v) => {
      this.plugin.settings.codexBinOverride = v.trim();
      await this.plugin.saveSettings();
    }));
    new import_obsidian3.Setting(containerEl).setName("Codex model").setDesc("\u041D\u0435\u043E\u0431\u044F\u0437\u0430\u0442\u0435\u043B\u044C\u043D\u043E. \u041F\u0443\u0441\u0442\u043E = \u043C\u043E\u0434\u0435\u043B\u044C \u0438\u0437 \u043A\u043E\u043D\u0444\u0438\u0433\u0443\u0440\u0430\u0446\u0438\u0438 Codex CLI.").addText((t) => t.setPlaceholder("\u043D\u0430\u043F\u0440\u0438\u043C\u0435\u0440 gpt-5.4").setValue(this.plugin.settings.codexModel).onChange(async (v) => {
      this.plugin.settings.codexModel = v.trim();
      await this.plugin.saveSettings();
    }));
    containerEl.createEl("p", {
      text: '\u041A\u043E\u043C\u0430\u043D\u0434\u044B \u043F\u043B\u0430\u0433\u0438\u043D\u0430 \u043F\u043E\u044F\u0432\u044F\u0442\u0441\u044F \u0432 Cmd+P (\u043F\u043E\u0438\u0441\u043A "Guide:"). Claude Code \u0438 Codex CLI \u0434\u0435\u0440\u0436\u0430\u0442 live-\u0441\u0435\u0441\u0441\u0438\u0438; Stop \u0437\u0430\u0432\u0435\u0440\u0448\u0430\u0435\u0442 \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u043F\u0440\u043E\u0446\u0435\u0441\u0441.',
      cls: "setting-item-description"
    });
  }
};
