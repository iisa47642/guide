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
var import_node_child_process5 = require("node:child_process");
var fs6 = __toESM(require("node:fs"));
var path6 = __toESM(require("node:path"));

// src/view.ts
var import_obsidian = require("obsidian");
var import_node_child_process4 = require("node:child_process");
var fs4 = __toESM(require("node:fs"));
var path4 = __toESM(require("node:path"));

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
        sandbox: this.opts.sandbox ?? "workspace-write",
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
      this.opts.repoRoot
    ];
    if (this.opts.model?.trim()) {
      args.push("--model", this.opts.model.trim());
    }
    args.push("--append-system-prompt", skillContent);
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
      model: opts.codexModel,
      sandbox: opts.codexSandbox
    });
  }
  if (!opts.claudePath) throw new Error("claude CLI \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D");
  return new ClaudeSession({
    claudePath: opts.claudePath,
    model: opts.claudeModel,
    repoRoot: opts.repoRoot,
    prompt: opts.prompt
  });
}

// src/commands.ts
var GUIDE_COMMANDS = [
  {
    id: "guide-today",
    name: "Guide: Today (focus)",
    slashCommand: "/today",
    icon: "sunrise",
    needsActiveFile: false,
    description: "\u0423\u0442\u0440\u0435\u043D\u043D\u0438\u0439 focus: \u0447\u0442\u043E \u043F\u0440\u043E\u0441\u0440\u043E\u0447\u0435\u043D\u043E, \u0447\u0442\u043E \u0441\u043B\u0443\u0448\u0430\u0442\u044C, \u0447\u0442\u043E \u0434\u0435\u043B\u0430\u0442\u044C",
    group: "daily",
    buildPrompt: () => `/today`
  },
  {
    id: "guide-quiz",
    name: "Guide: Quiz current note",
    slashCommand: "/quiz",
    icon: "circle-help",
    needsActiveFile: false,
    description: "\u0421\u0433\u0435\u043D\u0435\u0440\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u0442\u0435\u0441\u0442 \u043F\u043E \u0430\u043A\u0442\u0438\u0432\u043D\u043E\u0439 \u0437\u0430\u043C\u0435\u0442\u043A\u0435 \u0442\u0435\u043C\u044B (\u0438\u043B\u0438 \u0441\u043F\u0440\u043E\u0441\u0438\u0442\u044C \u043A\u0430\u043A\u0443\u044E)",
    group: "daily",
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
    group: "daily",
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
    group: "knowledge",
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
    group: "daily",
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
    group: "knowledge",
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
    group: "knowledge",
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
    group: "knowledge",
    buildPrompt: () => `/project`
  },
  {
    id: "guide-podcast",
    name: "Guide: Podcast for topic",
    slashCommand: "/podcast",
    icon: "headphones",
    needsActiveFile: false,
    description: "Audio overview \u043F\u043E \u0442\u0435\u043C\u0435 \u0447\u0435\u0440\u0435\u0437 NotebookLM (\u0444\u043E\u043D\u043E\u043C, 10-30 \u043C\u0438\u043D)",
    group: "media",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/podcast [[${activeFileBasename}]]`;
      return `/podcast`;
    }
  },
  {
    id: "guide-video",
    name: "Guide: Video for topic",
    slashCommand: "/video",
    icon: "video",
    needsActiveFile: false,
    description: "Video overview \u043F\u043E \u0442\u0435\u043C\u0435 \u0447\u0435\u0440\u0435\u0437 NotebookLM (\u0444\u043E\u043D\u043E\u043C, 10-30 \u043C\u0438\u043D)",
    group: "media",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/video [[${activeFileBasename}]]`;
      return `/video`;
    }
  },
  {
    id: "guide-slide-deck",
    name: "Guide: Slides for topic",
    slashCommand: "/slide-deck",
    icon: "presentation",
    needsActiveFile: false,
    description: "Slide deck (PDF) \u043F\u043E \u0442\u0435\u043C\u0435 \u0447\u0435\u0440\u0435\u0437 NotebookLM (\u0444\u043E\u043D\u043E\u043C, 10-30 \u043C\u0438\u043D)",
    group: "media",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/slide-deck [[${activeFileBasename}]]`;
      return `/slide-deck`;
    }
  },
  {
    id: "guide-infographic",
    name: "Guide: Infographic for topic",
    slashCommand: "/infographic",
    icon: "image",
    needsActiveFile: false,
    description: "\u0418\u043D\u0444\u043E\u0433\u0440\u0430\u0444\u0438\u043A\u0430 (PNG one-pager) \u043F\u043E \u0442\u0435\u043C\u0435 \u0447\u0435\u0440\u0435\u0437 NotebookLM (\u0444\u043E\u043D\u043E\u043C)",
    group: "media",
    buildPrompt: ({ activeFileBasename, activeFilePath }) => {
      if (isTopicFile(activeFilePath) && activeFileBasename) return `/infographic [[${activeFileBasename}]]`;
      return `/infographic`;
    }
  },
  {
    id: "guide-find",
    name: "Guide: Ask library",
    slashCommand: "/find",
    icon: "search",
    needsActiveFile: false,
    description: "Grounded chat \u043F\u043E NLM-\u0431\u0438\u0431\u043B\u0438\u043E\u0442\u0435\u043A\u0435 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 (\u0441 \u0446\u0438\u0442\u0430\u0442\u0430\u043C\u0438 \u043D\u0430 \u0438\u0441\u0442\u043E\u0447\u043D\u0438\u043A\u0438)",
    group: "knowledge",
    buildPrompt: ({ activeFileBasename, activeFilePath, extraArgs }) => {
      const query = extraArgs?.query?.trim();
      const topicHint = isTopicFile(activeFilePath) && activeFileBasename ? `[[${activeFileBasename}]] ` : "";
      return query ? `/find ${topicHint}${query}` : `/find`;
    }
  },
  {
    id: "guide-log",
    name: "Guide: Log event",
    slashCommand: "/log",
    icon: "edit-3",
    needsActiveFile: false,
    description: "\u0417\u0430\u0444\u0438\u043A\u0441\u0438\u0440\u043E\u0432\u0430\u0442\u044C \u0430\u043A\u0442\u0438\u0432\u043D\u043E\u0441\u0442\u044C \u0432 \u0436\u0443\u0440\u043D\u0430\u043B\u0435 \u0434\u043D\u044F",
    group: "daily",
    buildPrompt: ({ extraArgs }) => {
      const text = extraArgs?.text?.trim();
      return text ? `/log ${text}` : `/log`;
    }
  },
  {
    id: "guide-mock-interview",
    name: "Guide: Mock interview...",
    slashCommand: "/mock-interview",
    icon: "user-check",
    needsActiveFile: false,
    description: "Mock \u0438\u043D\u0442\u0435\u0440\u0432\u044C\u044E \u0441 persona FAANG, \u0437\u0430\u0437\u0435\u043C\u043B\u0451\u043D\u043D\u044B\u0439 \u043D\u0430 \u043A\u043E\u0440\u043F\u0443\u0441 prep-\u043E\u0431\u043B\u0430\u0441\u0442\u0438",
    group: "knowledge",
    buildPrompt: ({ extraArgs }) => {
      const area = extraArgs?.area?.trim();
      return area ? `/mock-interview area=${argValue(area)}` : `/mock-interview`;
    }
  },
  {
    id: "guide-reset",
    name: "Guide: Reset progress...",
    slashCommand: "/reset",
    icon: "trash-2",
    needsActiveFile: false,
    description: "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C \u043F\u0440\u043E\u0433\u0440\u0435\u0441\u0441 (\u0441 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u0435\u043C, \u0431\u044D\u043A\u0430\u043F \u0432 .backups/)",
    group: "system",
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
    group: "system",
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
function isTopicFile(path7) {
  return Boolean(path7?.includes("10_\u0442\u0435\u043C\u044B/") || path7?.includes("10_topics/"));
}

// src/nlm.ts
var import_node_child_process3 = require("node:child_process");
var fs3 = __toESM(require("node:fs"));
var path3 = __toESM(require("node:path"));
function runCli(bin, args, timeoutMs = 15e3) {
  return new Promise((resolve) => {
    const child = (0, import_node_child_process3.spawn)(bin, args, { env: process.env });
    let stdout = "";
    let stderr = "";
    let killed = false;
    const t = setTimeout(() => {
      killed = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("close", (code) => {
      clearTimeout(t);
      resolve({ stdout, stderr: killed ? stderr + "\n(timeout)" : stderr, code: code ?? -1 });
    });
    child.on("error", (e) => {
      clearTimeout(t);
      resolve({ stdout, stderr: stderr + "\n" + String(e), code: -1 });
    });
  });
}
async function nlmAuthCheck(bin) {
  const { stdout, stderr, code } = await runCli(bin, ["auth", "check", "--json"]);
  if (code !== 0) {
    return { ok: false, error: stderr || stdout || `exit ${code}` };
  }
  try {
    const json = JSON.parse(stdout);
    const ok = json.status === "ok" && json.checks?.sid_cookie === true && json.checks?.cookies_present === true;
    const account = json.details?.account_email || json.details?.account || void 0;
    return { ok, account, raw: json };
  } catch (e) {
    return { ok: false, error: "parse error: " + String(e) };
  }
}
async function nlmListNotebooks(bin) {
  const { stdout, stderr, code } = await runCli(bin, ["list", "--json"], 3e4);
  if (code !== 0) {
    return { notebooks: [], error: stderr || stdout || `exit ${code}` };
  }
  try {
    const json = JSON.parse(stdout);
    const list = (json.notebooks || []).map((n) => ({
      id: n.id,
      title: n.title || "(\u0431\u0435\u0437 \u043D\u0430\u0437\u0432\u0430\u043D\u0438\u044F)",
      isOwner: !!n.is_owner,
      createdAt: n.created_at || ""
    }));
    return { notebooks: list };
  } catch (e) {
    return { notebooks: [], error: "parse error: " + String(e) };
  }
}
function nlmLoginSpawn(bin, browser = "chrome") {
  const child = (0, import_node_child_process3.spawn)(bin, ["login", "--browser", browser], {
    env: process.env,
    detached: true,
    stdio: "ignore"
  });
  child.unref();
}
var NLM_REL_PATH = path3.join("vault", "00_\u043F\u0440\u043E\u0444\u0438\u043B\u044C", "nlm.md");
var AREAS_REL_PATH = path3.join("vault", "00_\u043F\u0440\u043E\u0444\u0438\u043B\u044C", "areas.md");
function nlmConfigPath(repoRoot) {
  return path3.join(repoRoot, NLM_REL_PATH);
}
function readAreas(repoRoot) {
  const p = path3.join(repoRoot, AREAS_REL_PATH);
  if (!fs3.existsSync(p)) return [];
  const text = fs3.readFileSync(p, "utf-8");
  const areas = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*`([^`]+)`\s*\|/);
    if (m) areas.push(m[1]);
  }
  return areas;
}
function areasWithNotebooks(repoRoot) {
  const areas = readAreas(repoRoot);
  const cfg = readNlmConfig(repoRoot);
  return areas.filter((a) => {
    const entry = cfg.notebooks.get(a);
    return entry && entry.id && entry.id.length > 0;
  });
}
function readNlmConfig(repoRoot) {
  const p = nlmConfigPath(repoRoot);
  const config = { notebooks: /* @__PURE__ */ new Map(), globals: {} };
  if (!fs3.existsSync(p)) return config;
  const text = fs3.readFileSync(p, "utf-8");
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*`([^`]+)`\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|/);
    if (!m) continue;
    const area = m[1].trim();
    const id = m[2].trim();
    const comment = m[3].trim();
    config.notebooks.set(area, { id, comment });
  }
  const yamlMatch = text.match(/```yaml\s*\n([\s\S]*?)```/);
  if (yamlMatch) {
    for (const line of yamlMatch[1].split("\n")) {
      const kv = line.match(/^(\w+):\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1];
      const value = kv[2].replace(/\s*#.*$/, "").trim();
      config.globals[key] = value;
    }
  }
  return config;
}
function writeNlmConfig(repoRoot, config) {
  const p = nlmConfigPath(repoRoot);
  if (!fs3.existsSync(p)) {
    throw new Error(`nlm.md \u043D\u0435 \u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u0435\u0442: ${p}. \u0421\u043E\u0437\u0434\u0430\u0439 \u043F\u043E vault-template/00_\u043F\u0440\u043E\u0444\u0438\u043B\u044C/nlm.md`);
  }
  const text = fs3.readFileSync(p, "utf-8");
  const lines = text.split("\n");
  const newLines = lines.map((line) => {
    const tableMatch = line.match(/^(\|\s*`([^`]+)`\s*\|)\s*([^|]*)\s*\|\s*([^|]*)\s*\|(.*)$/);
    if (tableMatch) {
      const prefix = tableMatch[1];
      const area = tableMatch[2];
      const existingComment = tableMatch[4].trim();
      const tail = tableMatch[5];
      const updated = config.notebooks.get(area);
      if (!updated) return line;
      const comment = updated.comment || existingComment;
      return `${prefix} ${updated.id} | ${comment} |${tail}`;
    }
    return line;
  });
  const present = /* @__PURE__ */ new Set();
  let yamlStart = -1;
  let yamlEnd = -1;
  for (let i = 0; i < newLines.length; i++) {
    const l = newLines[i];
    if (l.trim() === "```yaml") {
      yamlStart = i;
      continue;
    }
    if (l.trim() === "```" && yamlStart >= 0 && yamlEnd < 0) {
      yamlEnd = i;
      continue;
    }
    if (yamlStart < 0 || yamlEnd >= 0) continue;
    const kv = l.match(/^(\w+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    present.add(key);
    const typedKey = key;
    if (config.globals[typedKey] !== void 0) {
      newLines[i] = `${key}: ${config.globals[typedKey]}`;
    }
  }
  if (yamlStart >= 0 && yamlEnd >= 0) {
    const toAppend = [];
    for (const [k, v] of Object.entries(config.globals)) {
      if (v === void 0) continue;
      if (present.has(k)) continue;
      toAppend.push(`${k}: ${v}`);
    }
    if (toAppend.length > 0) {
      newLines.splice(yamlEnd, 0, ...toAppend);
    }
  }
  const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  let frontmatterEnd = -1;
  for (let i = 1; i < newLines.length; i++) {
    if (newLines[i].trim() === "---") {
      frontmatterEnd = i;
      break;
    }
  }
  for (let i = 0; i < (frontmatterEnd === -1 ? newLines.length : frontmatterEnd); i++) {
    if (newLines[i].startsWith("updated:")) {
      newLines[i] = `updated: ${today}`;
    }
  }
  fs3.writeFileSync(p, newLines.join("\n"), "utf-8");
}

// src/view.ts
var GUIDE_VIEW_TYPE = "guide-commands-view";
var GuideView = class extends import_obsidian.ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }
  session = null;
  mockInterview = null;
  currentCommand = null;
  startedAt = 0;
  timerHandle = null;
  mockRequestSeq = 0;
  mockProcess = null;
  // DOM refs
  controlsPanelEl;
  resizeHandleEl;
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
  helpEl;
  inputAreaEl;
  inputEl;
  inputHintEl;
  commandButtons = [];
  helpVisible = false;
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
    this.commandButtons = [];
    this.controlsPanelEl = root.createDiv({ cls: "guide-controls-panel" });
    const topBar = this.controlsPanelEl.createDiv({ cls: "guide-top-bar" });
    const helpBtn = topBar.createEl("button", { cls: "guide-help-btn", attr: { title: "\u0413\u0430\u0439\u0434 \u043F\u043E \u043F\u043B\u0430\u0433\u0438\u043D\u0443" } });
    (0, import_obsidian.setIcon)(helpBtn.createSpan({ cls: "guide-help-icon" }), "help-circle");
    helpBtn.onclick = () => this.toggleHelp();
    this.cmdBarEl = this.controlsPanelEl.createDiv({ cls: "guide-cmd-bar" });
    const groups = [
      { key: "daily", title: "\u0415\u0436\u0435\u0434\u043D\u0435\u0432\u043D\u043E\u0435", hint: "\u0427\u0442\u043E \u0434\u0435\u043B\u0430\u0442\u044C \u0441\u0435\u0433\u043E\u0434\u043D\u044F", openDefault: true },
      { key: "knowledge", title: "\u0417\u043D\u0430\u043D\u0438\u044F", hint: "\u0423\u0447\u0438\u0442\u044C \u0438 \u043F\u0440\u043E\u0432\u0435\u0440\u044F\u0442\u044C" },
      { key: "media", title: "\u041C\u0435\u0434\u0438\u0430 NLM", hint: "\u041F\u043E\u0434\u043A\u0430\u0441\u0442 / \u0432\u0438\u0434\u0435\u043E / \u0441\u043B\u0430\u0439\u0434\u044B / \u0438\u043D\u0444\u043E\u0433\u0440\u0430\u0444\u0438\u043A\u0430" },
      { key: "system", title: "\u0421\u0435\u0440\u0432\u0438\u0441", hint: "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 vault \u0438 \u0432\u043E\u0441\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435" }
    ];
    for (const g of groups) {
      const section = this.cmdBarEl.createEl("details", { cls: "guide-cmd-group" });
      if (g.openDefault) section.setAttribute("open", "");
      const head = section.createEl("summary", { cls: "guide-cmd-group-head" });
      const chevron = head.createSpan({ cls: "guide-cmd-group-chevron" });
      (0, import_obsidian.setIcon)(chevron, "chevron-right");
      head.createSpan({ cls: "guide-cmd-group-title", text: g.title });
      head.createSpan({ cls: "guide-cmd-group-hint", text: g.hint });
      const body = section.createDiv({ cls: "guide-cmd-group-body" });
      for (const cmd of GUIDE_COMMANDS) {
        if (cmd.group !== g.key) continue;
        const btn = body.createEl("button", { cls: "guide-cmd-btn" });
        const iconEl = btn.createSpan({ cls: "guide-cmd-icon" });
        (0, import_obsidian.setIcon)(iconEl, cmd.icon);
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
        title: "\u041F\u0435\u0440\u0435\u0442\u0430\u0449\u0438, \u0447\u0442\u043E\u0431\u044B \u0438\u0437\u043C\u0435\u043D\u0438\u0442\u044C \u0432\u044B\u0441\u043E\u0442\u0443 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u043A\u043D\u043E\u043F\u043E\u043A"
      }
    });
    (0, import_obsidian.setIcon)(this.resizeHandleEl.createSpan({ cls: "guide-panel-resizer-grip" }), "grip-horizontal");
    this.resizeHandleEl.addEventListener("pointerdown", (e) => this.beginControlsResize(e));
    this.resizeHandleEl.addEventListener("dblclick", () => this.resetControlsResize());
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
    this.helpEl = root.createDiv({ cls: "guide-help" });
    this.helpEl.style.display = "none";
    this.renderHelpContent();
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
  // Help overlay
  // ---------------------------------------------------------------------------
  toggleHelp() {
    this.helpVisible = !this.helpVisible;
    this.helpEl.style.display = this.helpVisible ? "" : "none";
    this.messagesEl.style.display = this.helpVisible ? "none" : "";
  }
  renderHelpContent() {
    const root = this.helpEl;
    root.empty();
    const header = root.createDiv({ cls: "guide-help-header" });
    header.createDiv({ cls: "guide-help-title", text: "Guide \u2014 \u043A\u043E\u0440\u043E\u0442\u043A\u0438\u0439 \u0433\u0430\u0439\u0434" });
    const closeBtn = header.createEl("button", { cls: "guide-help-close", text: "\u0417\u0430\u043A\u0440\u044B\u0442\u044C" });
    closeBtn.onclick = () => this.toggleHelp();
    const intro = root.createDiv({ cls: "guide-help-section" });
    intro.createEl("p", {
      text: "Vault \u044D\u0442\u043E \u043F\u0430\u043C\u044F\u0442\u044C (\u0437\u0430\u043C\u0435\u0442\u043A\u0438 \u0432 Obsidian). \u042D\u0442\u043E\u0442 \u043F\u043B\u0430\u0433\u0438\u043D \u2014 UI \u043A \u0434\u0432\u0438\u0436\u043A\u0443: \u043A\u043B\u0438\u043A \u043F\u043E \u043A\u043E\u043C\u0430\u043D\u0434\u0435 \u0437\u0430\u043F\u0443\u0441\u043A\u0430\u0435\u0442 Claude/Codex CLI, \u043A\u043E\u0442\u043E\u0440\u044B\u0439 \u0447\u0438\u0442\u0430\u0435\u0442 vault \u0438 \u0437\u0430\u043F\u0438\u0441\u044B\u0432\u0430\u0435\u0442 \u0440\u0435\u0437\u0443\u043B\u044C\u0442\u0430\u0442 \u043E\u0431\u0440\u0430\u0442\u043D\u043E."
    });
    intro.createEl("p", {
      text: "\u0414\u043E\u043B\u0433\u0438\u0435 \u0437\u0430\u0434\u0430\u0447\u0438 (\u0433\u0435\u043D\u0435\u0440\u0430\u0446\u0438\u044F NLM \u043C\u0435\u0434\u0438\u0430) \u0443\u0445\u043E\u0434\u044F\u0442 \u0432 \u0444\u043E\u043D \u2014 kontrol \u043F\u043E \u0441\u0442\u0430\u0442\u0443\u0441\u0443 \u0432\u043E frontmatter \u0438 job-\u0444\u0430\u0439\u043B\u0430\u043C."
    });
    const flow = root.createDiv({ cls: "guide-help-section" });
    flow.createEl("h4", { text: "\u0422\u0438\u043F\u0438\u0447\u043D\u044B\u0439 \u0434\u0435\u043D\u044C" });
    const ol = flow.createEl("ol");
    ol.createEl("li", { text: "today \u2014 \u0447\u0442\u043E \u043F\u0440\u043E\u0441\u0440\u043E\u0447\u0435\u043D\u043E, \u0447\u0442\u043E \u0441\u043B\u0443\u0448\u0430\u0442\u044C, \u0447\u0442\u043E \u0434\u0435\u043B\u0430\u0442\u044C." });
    ol.createEl("li", { text: "quiz \u2014 \u0442\u0435\u0441\u0442 \u043F\u043E \u0442\u0435\u043C\u0435 (\u0431\u0435\u0440\u0451\u0442 \u0430\u043A\u0442\u0438\u0432\u043D\u0443\u044E \u0438\u043B\u0438 \u043F\u0440\u043E\u0441\u0440\u043E\u0447\u0435\u043D\u043D\u0443\u044E)." });
    ol.createEl("li", { text: "\u0420\u0435\u0448\u0430\u0435\u0448\u044C \u0442\u0435\u0441\u0442 \u0432 Obsidian (\u0442\u0435\u043A\u0441\u0442) \u0438\u043B\u0438 IntelliJ (\u043A\u043E\u0434)." });
    ol.createEl("li", { text: "grade \u2014 \u043E\u0446\u0435\u043D\u043A\u0430, \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u0435 confidence/next_review." });
    ol.createEl("li", { text: "log \u2014 \u0432\u043D\u0435\u0441\u0438\u0441\u0442\u0435\u043C\u043D\u044B\u0435 \u0441\u043E\u0431\u044B\u0442\u0438\u044F (\u043A\u043D\u0438\u0433\u0438, \u0434\u043E\u043A\u043B\u0430\u0434\u044B, \u043E\u0431\u0441\u0443\u0436\u0434\u0435\u043D\u0438\u044F)." });
    const sections = [
      {
        title: "\u0415\u0436\u0435\u0434\u043D\u0435\u0432\u043D\u043E\u0435",
        hint: "Routine \u0437\u0430 \u0434\u0435\u043D\u044C.",
        cmds: [
          { slash: "/today", desc: "\u0423\u0442\u0440\u0435\u043D\u043D\u0438\u0439 \u0444\u043E\u043A\u0443\u0441: \u043F\u0440\u043E\u0441\u0440\u043E\u0447\u043A\u0430 + \u0433\u043E\u0442\u043E\u0432\u044B\u0435 \u043C\u0435\u0434\u0438\u0430 + \u0440\u0435\u043A\u043E\u043C\u0435\u043D\u0434\u0430\u0446\u0438\u044F." },
          { slash: "/quiz", desc: "\u0422\u0435\u0441\u0442 \u043F\u043E \u0430\u043A\u0442\u0438\u0432\u043D\u043E\u0439 \u0442\u0435\u043C\u0435 \u0438\u043B\u0438 \u043F\u0440\u043E\u0441\u0440\u043E\u0447\u0435\u043D\u043D\u043E\u0439 (\u0430\u0442\u043E\u043C\u0430\u0440\u043D\u044B\u0439 \u0444\u0430\u0439\u043B \u0432 40_\u0442\u0435\u0441\u0442\u044B/)." },
          { slash: "/grade", desc: "\u041E\u0446\u0435\u043D\u043A\u0430 \u0440\u0435\u0448\u0451\u043D\u043D\u043E\u0433\u043E \u0442\u0435\u0441\u0442\u0430, \u0430\u043F\u0434\u0435\u0439\u0442 \u0443\u0440\u043E\u0432\u043D\u044F, \u0430\u0432\u0442\u043E\u0437\u0430\u0433\u043B\u0443\u0448\u043A\u0438 \u043F\u043E \u043F\u0440\u043E\u0431\u0435\u043B\u0430\u043C." },
          { slash: "/review", desc: "Self-check \u0431\u0435\u0437 \u0442\u0435\u0441\u0442\u0430: \u043E\u0442\u0432\u0435\u0442\u0438\u043B \u0440\u0443\u043A\u0430\u043C\u0438 \u2014 \u043E\u0431\u043D\u043E\u0432\u0438\u043B\u0438 confidence/next_review." },
          { slash: "/log", desc: "\u0417\u0430\u043F\u0438\u0441\u044C \u043E \u0432\u043D\u0435\u0441\u0438\u0441\u0442\u0435\u043C\u043D\u043E\u0439 \u0430\u043A\u0442\u0438\u0432\u043D\u043E\u0441\u0442\u0438 \u0432 60_\u0436\u0443\u0440\u043D\u0430\u043B/<\u0434\u0430\u0442\u0430>.md." }
        ]
      },
      {
        title: "\u0417\u043D\u0430\u043D\u0438\u044F",
        hint: "\u0421\u0442\u0440\u043E\u0438\u0442\u044C \u043A\u043E\u0440\u043F\u0443\u0441 \u0438 \u043F\u0440\u043E\u0432\u0435\u0440\u044F\u0442\u044C \u043F\u043E\u043D\u0438\u043C\u0430\u043D\u0438\u0435.",
        cmds: [
          { slash: "/learn", desc: "\u041C\u0430\u0440\u0448\u0440\u0443\u0442 \u043F\u043E \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u043E\u0442 \u043D\u0443\u043B\u044F \u0441 \u0442\u043E\u043F\u043E\u0441\u043E\u0440\u0442\u043E\u043C \u043F\u043E prereqs." },
          { slash: "/decompose", desc: "\u0417\u0430\u0434\u0430\u0447\u0430 \u2192 \u0433\u0440\u0430\u0444 \u0430\u0442\u043E\u043C\u0430\u0440\u043D\u044B\u0445 \u0442\u0435\u043C \u0441 \u043A\u0430\u043B\u0438\u0431\u0440\u043E\u0432\u043A\u043E\u0439." },
          { slash: "/atomic-note", desc: "\u0421\u043E\u0437\u0434\u0430\u0442\u044C \u043E\u0434\u043D\u0443 \u0437\u0430\u043C\u0435\u0442\u043A\u0443 \u0442\u0435\u043C\u044B \u0441\u043E \u0441\u043A\u0435\u043B\u0435\u0442\u043E\u043C L1-L5." },
          { slash: "/find", desc: "Grounded chat \u043F\u043E NLM-\u043D\u043E\u0442\u0431\u0443\u043A\u0443 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 (\u0441 \u0446\u0438\u0442\u0430\u0442\u0430\u043C\u0438)." },
          { slash: "/project", desc: "\u041C\u0438\u043D\u0438-\u043F\u0440\u043E\u0435\u043A\u0442 \u043F\u043E\u0434 \u0442\u0435\u043C\u044B \u0441 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043D\u043D\u044B\u043C \u043F\u0440\u043E\u0433\u0440\u0435\u0441\u0441\u043E\u043C." },
          { slash: "/mock-interview", desc: "Mock \u0441 persona FAANG, \u0437\u0430\u0437\u0435\u043C\u043B\u0451\u043D \u043D\u0430 \u043A\u043E\u0440\u043F\u0443\u0441 NLM." }
        ]
      },
      {
        title: "\u041C\u0435\u0434\u0438\u0430 NLM",
        hint: "\u0414\u043E\u043B\u0433\u0438\u0435 \u0444\u043E\u043D\u043E\u0432\u044B\u0435 \u0437\u0430\u0434\u0430\u0447\u0438 \u0432 NotebookLM (10-30 \u043C\u0438\u043D).",
        cmds: [
          { slash: "/podcast", desc: "Audio overview (mp3) \u0432 _\u043C\u0435\u0434\u0438\u0430/\u0430\u0443\u0434\u0438\u043E/." },
          { slash: "/video", desc: "Video overview (mp4) \u0432 _\u043C\u0435\u0434\u0438\u0430/\u0432\u0438\u0434\u0435\u043E/." },
          { slash: "/slide-deck", desc: "Slide deck (pdf) \u0432 _\u043C\u0435\u0434\u0438\u0430/\u0441\u043B\u0430\u0439\u0434\u044B/." },
          { slash: "/infographic", desc: "\u0418\u043D\u0444\u043E\u0433\u0440\u0430\u0444\u0438\u043A\u0430 (png one-pager) \u0432 _\u043C\u0435\u0434\u0438\u0430/\u0438\u043D\u0444\u043E\u0433\u0440\u0430\u0444\u0438\u043A\u0430/." }
        ]
      },
      {
        title: "\u0421\u0435\u0440\u0432\u0438\u0441",
        hint: "\u041D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0430 vault.",
        cmds: [
          { slash: "/add-area", desc: "\u0414\u043E\u0431\u0430\u0432\u0438\u0442\u044C \u043D\u043E\u0432\u0443\u044E \u043E\u0431\u043B\u0430\u0441\u0442\u044C \u0437\u043D\u0430\u043D\u0438\u0439 (\u043E\u0434\u043D\u0430 \u0444\u043E\u0440\u043C\u0430)." },
          { slash: "/reset", desc: "\u0414\u0435\u0441\u0442\u0440\u0443\u043A\u0442\u0438\u0432\u043D\u043E \u043E\u0447\u0438\u0441\u0442\u0438\u0442\u044C \u043F\u0440\u043E\u0433\u0440\u0435\u0441\u0441. \u0411\u044D\u043A\u0430\u043F \u0432 .backups/." }
        ]
      }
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
    tips.createEl("h4", { text: "\u041F\u043E\u0434\u0441\u043A\u0430\u0437\u043A\u0438" });
    const ul = tips.createEl("ul");
    ul.createEl("li", { text: "Settings \u2192 Guide \u2192 NotebookLM \u2014 provider, \u043C\u0430\u043F\u043F\u0438\u043D\u0433 area \u2192 notebook, \u0434\u0435\u0444\u043E\u043B\u0442\u044B \u044F\u0437\u044B\u043A\u0430/\u0444\u043E\u0440\u043C\u0430\u0442\u0430 \u0434\u043B\u044F \u0432\u0441\u0435\u0445 \u0430\u0440\u0442\u0435\u0444\u0430\u043A\u0442\u043E\u0432." });
    ul.createEl("li", { text: "\u041A\u043D\u043E\u043F\u043A\u0438 \u0431\u0435\u0437 \u0430\u043A\u0442\u0438\u0432\u043D\u043E\u0439 \u0442\u0435\u043C\u044B \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u044E\u0442 \u043A\u043E\u043D\u0442\u0435\u043A\u0441\u0442: \u043A\u0430\u043A\u0430\u044F \u0437\u0430\u043C\u0435\u0442\u043A\u0430 \u043E\u0442\u043A\u0440\u044B\u0442\u0430 \u0432 Obsidian." });
    ul.createEl("li", { text: "\u0414\u043E\u043B\u0433\u0438\u0439 NLM job \u0432 \u0444\u043E\u043D\u0435 \u2192 frontmatter \u0442\u0435\u043C\u044B \u043F\u043E\u043B\u0443\u0447\u0438\u0442 status: ready, \u0441\u0435\u043A\u0446\u0438\u044F \u0434\u043E\u043F\u0438\u0448\u0435\u0442\u0441\u044F \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438. \u0415\u0441\u043B\u0438 \u043D\u043E\u0443\u0442 \u043F\u0435\u0440\u0435\u0437\u0430\u0433\u0440\u0443\u0437\u0438\u043B\u0438 \u2014 recover \u0432 \u0444\u043E\u043D\u0435 \u043F\u043E\u0434\u0445\u0432\u0430\u0442\u0438\u0442 \u043F\u0440\u0438 \u0441\u043B\u0435\u0434\u0443\u044E\u0449\u0435\u043C \u0442\u0438\u043A\u0435." });
    ul.createEl("li", { text: "Reset \u043D\u0435 \u0442\u0440\u043E\u0433\u0430\u0435\u0442 \u043F\u0440\u043E\u0444\u0438\u043B\u044C \u0438 areas, \u0442\u043E\u043B\u044C\u043A\u043E \u043F\u0440\u043E\u0433\u0440\u0435\u0441\u0441 \u0438 \u0442\u0435\u0441\u0442\u044B. \u0411\u044D\u043A\u0430\u043F \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438." });
  }
  // ---------------------------------------------------------------------------
  // Запуск команды
  // ---------------------------------------------------------------------------
  async runCommand(cmd) {
    if (this.session || this.mockInterview || this.pendingQuestion) {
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
    if (isLocalNlmArtifactCommand(cmd.id) && isTopicPath(ctx.activeFilePath) && ctx.activeFileBasename) {
      await this.runLocalNlmArtifact(cmd, ctx.activeFileBasename);
      return;
    }
    if (cmd.id === "guide-nlm-recover") {
      await this.runLocalNlmRecover(cmd, isTopicPath(ctx.activeFilePath) ? ctx.activeFileBasename : void 0);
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
      claudeModel: this.plugin.settings.claudeSmartModel === "default" ? "" : this.plugin.settings.claudeSmartModel,
      codexPath: this.plugin.codexPath,
      codexModel: this.plugin.settings.codexSmartModel === "auto" ? "" : this.plugin.settings.codexSmartModel,
      codexSandbox: codexSandboxForPrompt(prompt),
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
  mockAreaOptions() {
    if (!this.plugin.repoRoot) return [];
    try {
      const list = areasWithNotebooks(this.plugin.repoRoot);
      return list.length > 0 ? list : ["(\u043D\u0435\u0442 \u043D\u0430\u0441\u0442\u0440\u043E\u0435\u043D\u043D\u044B\u0445 \u043E\u0431\u043B\u0430\u0441\u0442\u0435\u0439 \u0432 nlm.md)"];
    } catch {
      return [];
    }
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
      },
      find_query: {
        message: "\u0427\u0442\u043E \u0438\u0441\u043A\u0430\u0442\u044C \u0432 \u0431\u0438\u0431\u043B\u0438\u043E\u0442\u0435\u043A\u0435 NLM? \u0415\u0441\u043B\u0438 \u0430\u043A\u0442\u0438\u0432\u043D\u0430 \u0437\u0430\u043C\u0435\u0442\u043A\u0430 \u0442\u0435\u043C\u044B \u2014 \u043E\u0431\u043B\u0430\u0441\u0442\u044C \u0432\u043E\u0437\u044C\u043C\u0451\u0442\u0441\u044F \u0438\u0437 \u043D\u0435\u0451, \u0438\u043D\u0430\u0447\u0435 \u0430\u0433\u0435\u043D\u0442 \u0441\u043F\u0440\u043E\u0441\u0438\u0442.",
        placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: \u0447\u0442\u043E \u041A\u043B\u0435\u043F\u043F\u043C\u0430\u043D \u043F\u0438\u0448\u0435\u0442 \u043F\u0440\u043E conflict resolution \u0432 multi-leader"
      },
      log_text: {
        message: "\u0427\u0442\u043E \u0437\u0430\u0444\u0438\u043A\u0441\u0438\u0440\u043E\u0432\u0430\u0442\u044C? \u041C\u043E\u0436\u043D\u043E \u0441 [[\u0441\u0441\u044B\u043B\u043A\u0430\u043C\u0438 \u043D\u0430 \u0442\u0435\u043C\u044B]].",
        placeholder: "\u041D\u0430\u043F\u0440\u0438\u043C\u0435\u0440: \u043F\u0440\u043E\u0441\u043B\u0443\u0448\u0430\u043B \u043F\u043E\u0434\u043A\u0430\u0441\u0442 [[\u0420\u0435\u043F\u043B\u0438\u043A\u0430\u0446\u0438\u044F]] \u0432 \u043C\u0435\u0442\u0440\u043E, \u043F\u043E\u043D\u044F\u043B sync/async"
      },
      mock_area: {
        message: "\u041F\u043E \u043A\u0430\u043A\u043E\u0439 \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u043F\u0440\u043E\u0432\u043E\u0434\u0438\u043C mock? \u041A\u043E\u0440\u043F\u0443\u0441 \u0431\u0435\u0440\u0451\u0442\u0441\u044F \u0438\u0437 \u0441\u043E\u043E\u0442\u0432\u0435\u0442\u0441\u0442\u0432\u0443\u044E\u0449\u0435\u0433\u043E NLM-notebook'\u0430, \u043F\u043E\u044D\u0442\u043E\u043C\u0443 \u043F\u043E\u043A\u0430\u0437\u0430\u043D\u044B \u0442\u043E\u043B\u044C\u043A\u043E \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u0441 notebook_id \u0432 nlm.md.",
        placeholder: "\u0412\u0432\u0435\u0434\u0438 name \u043E\u0431\u043B\u0430\u0441\u0442\u0438 \u0438\u043B\u0438 \u0432\u044B\u0431\u0435\u0440\u0438 \u0438\u0437 \u0441\u043F\u0438\u0441\u043A\u0430",
        options: this.mockAreaOptions()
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
  async finishLocalForm() {
    const form = this.pendingForm;
    if (!form) return;
    this.pendingForm = null;
    if (form.kind === "mock-interview") {
      await this.runLocalMockInterview(form.cmd, form.values.area);
      return;
    }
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
    const session = this.session;
    if (session) {
      session.stop();
      this.addSystemMessage("\u041E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E \u043F\u043E\u043B\u044C\u0437\u043E\u0432\u0430\u0442\u0435\u043B\u0435\u043C");
    }
    if (this.mockInterview || this.mockProcess) {
      this.stopMockProcess();
      this.addSystemMessage("Mock interview \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D");
    }
    if (this.pendingForm) {
      this.addSystemMessage("\u0424\u043E\u0440\u043C\u0430 \u043E\u0442\u043C\u0435\u043D\u0435\u043D\u0430");
    }
    this.forceIdleAfterStop();
  }
  cleanupAfterSession() {
    this.session = null;
    if (!this.pendingQuestion && !this.pendingForm) this.currentCommand = null;
    this.acceptingFollowUp = false;
    this.stopTimer();
    if (!this.mockInterview) this.mockProcess = null;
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
    this.setCommandButtonsDisabled(Boolean(this.session || this.mockInterview || this.pendingQuestion || this.pendingForm));
  }
  forceIdleAfterStop() {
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
    this.headerStatusEl.setText("\u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u043E");
    this.actionEl.style.display = "none";
    this.inputAreaEl.addClass("disabled");
    this.inputEl.disabled = true;
    this.inputEl.value = "";
    this.inputEl.setAttr("placeholder", "\u0412\u044B\u0431\u0435\u0440\u0438 \u043A\u043E\u043C\u0430\u043D\u0434\u0443 \u043D\u0430\u0432\u0435\u0440\u0445\u0443, \u0447\u0442\u043E\u0431\u044B \u043D\u0430\u0447\u0430\u0442\u044C");
    this.setCommandButtonsDisabled(false);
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
    if (this.mockInterview) {
      void this.continueLocalMockInterview(answer);
      return;
    }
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
      claudeModel: this.plugin.settings.claudeSmartModel === "default" ? "" : this.plugin.settings.claudeSmartModel,
      codexPath: this.plugin.codexPath,
      codexModel: this.plugin.settings.codexSmartModel === "auto" ? "" : this.plugin.settings.codexSmartModel,
      codexSandbox: codexSandboxForPrompt(prompt),
      repoRoot,
      prompt
    });
    this.session.on((e) => this.onEvent(e));
    this.setCommandButtonsDisabled(true);
    this.session.start();
  }
  async runLocalNlmArtifact(cmd, topic) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      new import_obsidian.Notice("\u041A\u043E\u0440\u0435\u043D\u044C \u0440\u0435\u043F\u043E guide \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D. \u041E\u0442\u043A\u0440\u043E\u0439 Settings \u2192 Guide.");
      return;
    }
    const spec = localNlmArtifactSpec(cmd.id);
    if (!spec) return;
    const script = path4.join(repoRoot, "bin", spec.script);
    const topicPath = path4.join(repoRoot, "vault", "10_\u0442\u0435\u043C\u044B", `${topic}.md`);
    this.currentCommand = cmd;
    this.clearMessages();
    this.headerTitleEl.setText(cmd.name);
    this.headerSpinnerEl.style.display = "none";
    this.headerStopBtn.style.display = "none";
    this.headerStatusEl.setText("\u043B\u043E\u043A\u0430\u043B\u044C\u043D\u044B\u0439 \u0437\u0430\u043F\u0443\u0441\u043A");
    this.actionEl.style.display = "none";
    this.inputAreaEl.addClass("disabled");
    this.inputEl.disabled = true;
    this.addSystemMessage(`\u0417\u0430\u043F\u0443\u0441\u043A\u0430\u044E ${cmd.slashCommand} \u0432 \u0444\u043E\u043D\u0435`);
    this.addUserMessage(`${cmd.slashCommand} [[${topic}]]`);
    if (!fs4.existsSync(script)) {
      this.addResultMessage({
        status: "error",
        command: cmd.slashCommand.slice(1),
        message: `\u0421\u043A\u0440\u0438\u043F\u0442 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D: bin/${spec.script}`
      });
      this.cleanupAfterSession();
      return;
    }
    if (!fs4.existsSync(topicPath)) {
      this.addResultMessage({
        status: "error",
        command: cmd.slashCommand.slice(1),
        message: `\u0422\u0435\u043C\u0430 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u0430: [[${topic}]]`
      });
      this.cleanupAfterSession();
      return;
    }
    const note = fs4.readFileSync(topicPath, "utf8");
    const pendingRe = new RegExp(`^${spec.statusField}:\\s*pending\\s*$`, "m");
    if (pendingRe.test(note)) {
      this.addResultMessage({
        status: "ok",
        command: cmd.slashCommand.slice(1),
        updated: [`vault/10_\u0442\u0435\u043C\u044B/${topic}.md`],
        message: `${spec.label} \u043F\u043E [[${topic}]] \u0443\u0436\u0435 \u0433\u0435\u043D\u0435\u0440\u0438\u0440\u0443\u0435\u0442\u0441\u044F.`,
        next_action: "\u0414\u043E\u0436\u0434\u0438\u0441\u044C \u043E\u0431\u043D\u043E\u0432\u043B\u0435\u043D\u0438\u044F \u0441\u0442\u0430\u0442\u0443\u0441\u0430 \u0432 \u0437\u0430\u043C\u0435\u0442\u043A\u0435"
      });
      this.cleanupAfterSession();
      return;
    }
    try {
      const child = (0, import_node_child_process4.spawn)(script, [topic], {
        cwd: repoRoot,
        detached: true,
        stdio: "ignore",
        env: this.plugin.guideProcessEnv()
      });
      child.unref();
    } catch (err) {
      this.addResultMessage({
        status: "error",
        command: cmd.slashCommand.slice(1),
        message: `\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u0437\u0430\u043F\u0443\u0441\u0442\u0438\u0442\u044C bin/${spec.script}: ${err.message}`
      });
      this.cleanupAfterSession();
      return;
    }
    this.addResultMessage({
      status: "ok",
      command: cmd.slashCommand.slice(1),
      updated: [`vault/10_\u0442\u0435\u043C\u044B/${topic}.md`],
      next_action: "\u041F\u0440\u043E\u0432\u0435\u0440\u044C \u0441\u0442\u0430\u0442\u0443\u0441 \u0432 \u0437\u0430\u043C\u0435\u0442\u043A\u0435 \u0447\u0435\u0440\u0435\u0437 \u043D\u0435\u0441\u043A\u043E\u043B\u044C\u043A\u043E \u043C\u0438\u043D\u0443\u0442",
      message: `${spec.label} \u043F\u043E [[${topic}]] \u0437\u0430\u043F\u0443\u0449\u0435\u043D \u0432 \u0444\u043E\u043D\u0435.`
    });
    this.cleanupAfterSession();
  }
  async runLocalNlmRecover(cmd, topic) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      new import_obsidian.Notice("\u041A\u043E\u0440\u0435\u043D\u044C \u0440\u0435\u043F\u043E guide \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D. \u041E\u0442\u043A\u0440\u043E\u0439 Settings \u2192 Guide.");
      return;
    }
    const script = path4.join(repoRoot, "bin", "nlm-recover.sh");
    this.currentCommand = cmd;
    this.clearMessages();
    this.headerTitleEl.setText(cmd.name);
    this.headerSpinnerEl.style.display = "none";
    this.headerStopBtn.style.display = "none";
    this.headerStatusEl.setText("\u043B\u043E\u043A\u0430\u043B\u044C\u043D\u0430\u044F \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0430");
    this.actionEl.style.display = "none";
    this.inputAreaEl.addClass("disabled");
    this.inputEl.disabled = true;
    this.addSystemMessage("\u041F\u0440\u043E\u0432\u0435\u0440\u044F\u044E \u0441\u043A\u0430\u0447\u0430\u043D\u043D\u044B\u0435 NLM-\u043C\u0435\u0434\u0438\u0430 \u0438 \u0437\u0430\u043C\u0435\u0442\u043A\u0438");
    this.addUserMessage(topic ? `/nlm-recover [[${topic}]]` : "/nlm-recover");
    if (!fs4.existsSync(script)) {
      this.addResultMessage({ status: "error", command: "nlm-recover", message: "\u0421\u043A\u0440\u0438\u043F\u0442 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D: bin/nlm-recover.sh" });
      this.cleanupAfterSession();
      return;
    }
    const res = (0, import_node_child_process4.spawnSync)(script, topic ? [topic] : [], {
      cwd: repoRoot,
      encoding: "utf8",
      env: this.plugin.guideProcessEnv()
    });
    const stdout = res.stdout || "";
    const stderr = res.stderr || "";
    const updated = stdout.split("\n").map((line) => line.match(/^\s*-\s+(vault\/.+)$/)?.[1]).filter((x) => Boolean(x));
    this.addResultMessage({
      status: res.status === 0 ? "ok" : "error",
      command: "nlm-recover",
      updated,
      message: res.status === 0 ? "NLM media recovery complete" : stderr.trim() || stdout.trim() || "nlm-recover failed"
    });
    this.cleanupAfterSession();
  }
  async runLocalMockInterview(cmd, area) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      new import_obsidian.Notice("\u041A\u043E\u0440\u0435\u043D\u044C \u0440\u0435\u043F\u043E guide \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D. \u041E\u0442\u043A\u0440\u043E\u0439 Settings \u2192 Guide.");
      return;
    }
    const script = path4.join(repoRoot, "bin", "nlm-mock-interview.sh");
    this.currentCommand = cmd;
    this.clearMessages();
    this.headerTitleEl.setText(cmd.name);
    this.headerStatusEl.setText("\u0441\u0442\u0430\u0440\u0442 mock");
    this.headerSpinnerEl.style.display = "";
    this.headerStopBtn.style.display = "";
    this.actionEl.style.display = "";
    this.actionTextEl.setText("\u0421\u043E\u0437\u0434\u0430\u044E NLM conversation\u2026");
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.disabled = true;
    this.inputEl.setAttr("placeholder", "\u0416\u0434\u0451\u043C NotebookLM\u2026");
    this.setCommandButtonsDisabled(true);
    this.addSystemMessage("\u0417\u0430\u043F\u0443\u0441\u043A\u0430\u044E mock interview \u0447\u0435\u0440\u0435\u0437 NotebookLM");
    this.addUserMessage(`/mock-interview area=${area}`);
    if (!fs4.existsSync(script)) {
      this.addResultMessage({ status: "error", command: "mock-interview", message: "\u0421\u043A\u0440\u0438\u043F\u0442 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D: bin/nlm-mock-interview.sh" });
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
        message: firstOutputLine(res.stderr || res.stdout) || "NotebookLM mock init failed"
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
        message: "NotebookLM \u043D\u0435 \u0432\u0435\u0440\u043D\u0443\u043B conversation_id \u0438\u043B\u0438 \u043F\u0435\u0440\u0432\u044B\u0439 \u0432\u043E\u043F\u0440\u043E\u0441."
      });
      this.mockInterview = null;
      this.cleanupAfterSession();
      return;
    }
    this.mockInterview.conversationId = conversationId;
    this.headerStatusEl.setText("\u0436\u0434\u0451\u0442 \u043E\u0442\u0432\u0435\u0442");
    this.renderMockQuestion(question);
  }
  async continueLocalMockInterview(answer) {
    const state = this.mockInterview;
    if (!state) return;
    if (isStopAnswer(answer)) {
      this.addResultMessage({
        status: "ok",
        command: "mock-interview",
        message: `Mock interview \u043F\u043E area=${state.area} \u0437\u0430\u0432\u0435\u0440\u0448\u0451\u043D.`
      });
      this.mockInterview = null;
      this.cleanupAfterSession();
      return;
    }
    if (!state.conversationId) {
      this.addResultMessage({ status: "error", command: "mock-interview", message: "\u041D\u0435\u0442 conversation_id \u0434\u043B\u044F \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0435\u043D\u0438\u044F mock." });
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
    this.headerStatusEl.setText("NLM \u043E\u0442\u0432\u0435\u0447\u0430\u0435\u0442");
    this.actionEl.style.display = "";
    this.actionTextEl.setText("\u041F\u0440\u043E\u0434\u043E\u043B\u0436\u0430\u044E \u0442\u043E\u0442 \u0436\u0435 NLM conversation\u2026");
    this.inputEl.disabled = true;
    this.inputEl.setAttr("placeholder", "\u0416\u0434\u0451\u043C NotebookLM\u2026");
    const res = await this.runMockScript(["continue", state.area, state.conversationId, answer]);
    if (!this.mockInterview || this.mockInterview.requestToken !== token) return;
    this.stopTimer();
    this.headerSpinnerEl.style.display = "none";
    this.actionEl.style.display = "none";
    if (res.status !== 0) {
      this.addResultMessage({
        status: "error",
        command: "mock-interview",
        message: firstOutputLine(res.stderr || res.stdout) || "NotebookLM mock continue failed"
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
      this.addResultMessage({ status: "error", command: "mock-interview", message: "NotebookLM \u0432\u0435\u0440\u043D\u0443\u043B \u043F\u0443\u0441\u0442\u043E\u0439 \u043E\u0442\u0432\u0435\u0442." });
      this.mockInterview = null;
      this.cleanupAfterSession();
      return;
    }
    const parts = splitMockResponse(response);
    if (parts.feedback) this.addAssistantMessage(parts.feedback, "nlm");
    this.renderMockQuestion(parts.nextQuestion || response);
  }
  runMockScript(args) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) return Promise.resolve({ status: 1, stdout: "", stderr: "repo root is not configured" });
    const script = path4.join(repoRoot, "bin", "nlm-mock-interview.sh");
    return new Promise((resolve) => {
      const child = (0, import_node_child_process4.spawn)(script, args, {
        cwd: repoRoot,
        env: this.plugin.guideProcessEnv(),
        stdio: ["ignore", "pipe", "pipe"]
      });
      this.mockProcess = child;
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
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
  stopMockProcess() {
    const proc = this.mockProcess;
    this.mockProcess = null;
    if (!proc || proc.killed) return;
    try {
      proc.kill("SIGTERM");
    } catch {
    }
    window.setTimeout(() => {
      if (!proc.killed) {
        try {
          proc.kill("SIGKILL");
        } catch {
        }
      }
    }, 1500);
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
  addAssistantMessage(text, header = "guide") {
    const el = this.messagesEl.createDiv({ cls: "guide-msg guide-msg-assistant" });
    el.createDiv({ cls: "guide-msg-header", text: header });
    el.createDiv({ cls: "guide-msg-body", text });
    this.scrollToBottom();
  }
  renderMockQuestion(question) {
    this.pendingQuestion = { message: question };
    this.addAssistantMessage(question, "nlm \u0441\u043F\u0440\u0430\u0448\u0438\u0432\u0430\u0435\u0442");
    this.headerStatusEl.setText("\u0436\u0434\u0451\u0442 \u043E\u0442\u0432\u0435\u0442");
    this.setAction("message-circle-question", "\u0416\u0434\u0451\u0442 \u0442\u0432\u043E\u0439 \u043E\u0442\u0432\u0435\u0442");
    this.inputAreaEl.removeClass("disabled");
    this.inputEl.disabled = false;
    this.inputEl.value = "";
    this.inputEl.setAttr("placeholder", "\u041D\u0430\u043F\u0438\u0448\u0438 \u043E\u0442\u0432\u0435\u0442 \u0438\u043B\u0438 \xAB\u0441\u0442\u043E\u043F\xBB\u2026");
    this.inputEl.focus();
    this.setCommandButtonsDisabled(true);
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
      btn.toggleAttribute("disabled", disabled);
      btn.setAttribute("aria-disabled", disabled ? "true" : "false");
    }
  }
  beginControlsResize(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    this.resizeHandleEl.setPointerCapture?.(e.pointerId);
    const startY = e.clientY;
    const startHeight = this.controlsPanelEl.getBoundingClientRect().height;
    const rootHeight = this.containerEl.getBoundingClientRect().height || window.innerHeight;
    const minHeight = 56;
    const maxHeight = Math.max(minHeight, Math.floor(rootHeight * 0.65));
    const onMove = (move) => {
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
  resetControlsResize() {
    this.controlsPanelEl.style.height = "";
    this.controlsPanelEl.style.flexBasis = "";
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
function isStopAnswer(value) {
  return ["stop", "\u0441\u0442\u043E\u043F", "\u0434\u043E\u0441\u0442\u0430\u0442\u043E\u0447\u043D\u043E", "\u0437\u0430\u043A\u043E\u043D\u0447\u0438\u0442\u044C", "\u0445\u0432\u0430\u0442\u0438\u0442", "finish", "end"].includes(value.trim().toLowerCase());
}
function isTopicPath(path7) {
  return Boolean(path7?.includes("10_\u0442\u0435\u043C\u044B/") || path7?.includes("10_topics/"));
}
function parseJsonObject(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
  }
  const braceStart = trimmed.indexOf("{");
  const braceEnd = trimmed.lastIndexOf("}");
  if (braceStart >= 0 && braceEnd > braceStart) {
    try {
      const parsed = JSON.parse(trimmed.slice(braceStart, braceEnd + 1));
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
    }
  }
  return null;
}
function splitMockResponse(response) {
  const marker = response.match(/(?:^|\n)\s*СЛЕДУЮЩИЙ\s+ВОПРОС\s*:\s*/i);
  if (!marker || marker.index === void 0) return { feedback: response.trim(), nextQuestion: "" };
  const markerStart = marker.index;
  const questionStart = markerStart + marker[0].length;
  return {
    feedback: response.slice(0, markerStart).trim(),
    nextQuestion: response.slice(questionStart).trim()
  };
}
function firstOutputLine(text) {
  return text.split("\n").map((line) => line.trim()).find(Boolean) || "";
}
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
function isLocalNlmArtifactCommand(id) {
  return Boolean(localNlmArtifactSpec(id));
}
function localNlmArtifactSpec(id) {
  switch (id) {
    case "guide-podcast":
      return { script: "nlm-podcast.sh", statusField: "nlm_audio_status", label: "\u041F\u043E\u0434\u043A\u0430\u0441\u0442" };
    case "guide-video":
      return { script: "nlm-video.sh", statusField: "nlm_video_status", label: "\u0412\u0438\u0434\u0435\u043E" };
    case "guide-slide-deck":
      return { script: "nlm-slide-deck.sh", statusField: "nlm_slide_status", label: "\u0421\u043B\u0430\u0439\u0434\u044B" };
    case "guide-infographic":
      return { script: "nlm-infographic.sh", statusField: "nlm_infographic_status", label: "\u0418\u043D\u0444\u043E\u0433\u0440\u0430\u0444\u0438\u043A\u0430" };
    default:
      return null;
  }
}
function codexSandboxForPrompt(prompt) {
  if (/^\/(podcast|video|slide-deck|infographic|find|mock-interview|atomic-note|learn|decompose|resources)\b/.test(prompt.trim())) {
    return "danger-full-access";
  }
  return "workspace-write";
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
var fs5 = __toESM(require("node:fs"));
var path5 = __toESM(require("node:path"));
function resolveRepoRoot(vault) {
  const adapter = vault.adapter;
  if (!(adapter instanceof import_obsidian2.FileSystemAdapter)) return null;
  const vaultPath = adapter.getBasePath();
  const parent = path5.dirname(vaultPath);
  if (hasGuideRepo(parent)) return parent;
  if (hasGuideRepo(vaultPath)) return vaultPath;
  return null;
}
function hasGuideRepo(dir) {
  try {
    return fs5.existsSync(path5.join(dir, ".claude", "skills", "interactive", "SKILL.md"));
  } catch {
    return false;
  }
}
function locateClaude(envBin) {
  return locateBinary("claude", envBin, [
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    process.env.HOME ? path5.join(process.env.HOME, ".claude", "local", "claude") : "",
    process.env.HOME ? path5.join(process.env.HOME, ".npm-global", "bin", "claude") : "",
    process.env.HOME ? path5.join(process.env.HOME, ".npm", "global", "bin", "claude") : "",
    process.env.HOME ? path5.join(process.env.HOME, ".volta", "bin", "claude") : ""
  ]);
}
function locateCodex(envBin) {
  return locateBinary("codex", envBin, [
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    process.env.HOME ? path5.join(process.env.HOME, ".npm-global", "bin", "codex") : "",
    process.env.HOME ? path5.join(process.env.HOME, ".npm", "global", "bin", "codex") : "",
    process.env.HOME ? path5.join(process.env.HOME, ".volta", "bin", "codex") : "",
    process.env.HOME ? path5.join(process.env.HOME, ".local", "bin", "codex") : ""
  ]);
}
function locateNotebooklm(envBin) {
  return locateBinary("notebooklm", envBin, [
    process.env.HOME ? path5.join(process.env.HOME, ".local", "bin", "notebooklm") : "",
    "/opt/homebrew/bin/notebooklm",
    "/usr/local/bin/notebooklm"
  ]);
}
function locateBinary(name, envBin, candidates) {
  if (envBin && safeStat(envBin)) return envBin;
  for (const c of candidates.filter(Boolean)) {
    if (safeStat(c)) return c;
  }
  const pathDirs = (process.env.PATH || "").split(path5.delimiter);
  for (const dir of pathDirs) {
    const full = path5.join(dir, name);
    if (safeStat(full)) return full;
  }
  return null;
}
function safeStat(p) {
  try {
    const s = fs5.statSync(p);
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
  claudeRankingModel: "haiku",
  claudeSmartModel: "sonnet",
  codexRankingModel: "auto",
  codexSmartModel: "auto",
  repoRootOverride: "",
  notebooklmBinOverride: "",
  notebooksCache: []
};
var GuidePlugin = class extends import_obsidian3.Plugin {
  repoRoot = null;
  claudePath = null;
  codexPath = null;
  notebooklmPath = null;
  statusBarEl = null;
  nlmMaintenanceRunning = false;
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
    this.app.workspace.onLayoutReady(() => {
      void this.runNlmMaintenance("startup");
    });
    this.registerInterval(window.setInterval(() => {
      void this.runNlmMaintenance("interval");
    }, 6e4));
  }
  onunload() {
  }
  async loadSettings() {
    const loaded = await this.loadData() || {};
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
    this.repoRoot = this.settings.repoRootOverride ? this.settings.repoRootOverride : resolveRepoRoot(this.app.vault);
    this.claudePath = locateClaude(this.settings.claudeBinOverride || void 0);
    this.codexPath = locateCodex(this.settings.codexBinOverride || void 0);
    this.notebooklmPath = locateNotebooklm(this.settings.notebooklmBinOverride || void 0);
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
  async runNlmMaintenance(reason = "manual") {
    if (this.nlmMaintenanceRunning || !this.repoRoot) return;
    const script = path6.join(this.repoRoot, "bin", "nlm-recover.sh");
    if (!safeExists(script)) return;
    this.nlmMaintenanceRunning = true;
    try {
      const res = (0, import_node_child_process5.spawnSync)(script, [], {
        cwd: this.repoRoot,
        encoding: "utf8",
        env: this.guideProcessEnv()
      });
      if (res.status !== 0 && reason === "manual") {
        new import_obsidian3.Notice(`NLM recover failed: ${(res.stderr || res.stdout || "").split("\n")[0]}`);
      }
    } finally {
      this.nlmMaintenanceRunning = false;
    }
  }
  guideProcessEnv() {
    const env = { ...process.env, FORCE_COLOR: "0" };
    const pathParts = [
      this.notebooklmPath ? path6.dirname(this.notebooklmPath) : "",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      process.env.HOME ? path6.join(process.env.HOME, ".local", "bin") : "",
      process.env.PATH || ""
    ].filter(Boolean);
    env.PATH = pathParts.join(path6.delimiter);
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
};
function safeExists(file) {
  try {
    return fs6.existsSync(file);
  } catch {
    return false;
  }
}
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
    const codexModels = codexModelOptions(this.plugin.codexPath);
    if (this.plugin.settings.provider === "codex-cli") {
      new import_obsidian3.Setting(containerEl).setName("Ranking model").setDesc("\u0414\u0435\u0448\u0451\u0432\u0430\u044F \u043C\u043E\u0434\u0435\u043B\u044C \u0434\u043B\u044F \u0432\u044B\u0431\u043E\u0440\u0430 \u0438\u0441\u0442\u043E\u0447\u043D\u0438\u043A\u043E\u0432 NLM. \u0422\u043E\u043B\u044C\u043A\u043E \u0434\u043E\u0441\u0442\u0443\u043F\u043D\u044B\u0435 \u043C\u043E\u0434\u0435\u043B\u0438 \u0442\u0435\u043A\u0443\u0449\u0435\u0433\u043E Codex CLI.").addDropdown((d) => {
        for (const model of codexModels) d.addOption(model, modelLabel(model));
        d.setValue(codexModels.includes(this.plugin.settings.codexRankingModel) ? this.plugin.settings.codexRankingModel : "auto");
        d.onChange(async (v) => {
          this.plugin.settings.codexRankingModel = v;
          await this.plugin.saveSettings();
        });
      });
      new import_obsidian3.Setting(containerEl).setName("Smart model").setDesc("\u041C\u043E\u0434\u0435\u043B\u044C \u0434\u043B\u044F \u043E\u0431\u044B\u0447\u043D\u044B\u0445 \u043A\u043E\u043C\u0430\u043D\u0434 \u0430\u0433\u0435\u043D\u0442\u0430: learn, quiz, grade \u0438 \u0434\u0440\u0443\u0433\u0438\u0445 \u0437\u0430\u0434\u0430\u0447, \u0433\u0434\u0435 \u043D\u0443\u0436\u043D\u043E \u0434\u0443\u043C\u0430\u0442\u044C.").addDropdown((d) => {
        for (const model of codexModels) d.addOption(model, modelLabel(model));
        d.setValue(codexModels.includes(this.plugin.settings.codexSmartModel) ? this.plugin.settings.codexSmartModel : "auto");
        d.onChange(async (v) => {
          this.plugin.settings.codexSmartModel = v;
          await this.plugin.saveSettings();
        });
      });
    } else {
      new import_obsidian3.Setting(containerEl).setName("Ranking model").setDesc("\u0414\u0435\u0448\u0451\u0432\u0430\u044F \u043C\u043E\u0434\u0435\u043B\u044C \u0434\u043B\u044F \u0432\u044B\u0431\u043E\u0440\u0430 \u0438\u0441\u0442\u043E\u0447\u043D\u0438\u043A\u043E\u0432 NLM.").addDropdown((d) => d.addOption("haiku", "Haiku").addOption("sonnet", "Sonnet").addOption("default", "Claude default").setValue(["haiku", "sonnet", "default"].includes(this.plugin.settings.claudeRankingModel) ? this.plugin.settings.claudeRankingModel : "haiku").onChange(async (v) => {
        this.plugin.settings.claudeRankingModel = v;
        await this.plugin.saveSettings();
      }));
      new import_obsidian3.Setting(containerEl).setName("Smart model").setDesc("\u041C\u043E\u0434\u0435\u043B\u044C \u0434\u043B\u044F \u043E\u0431\u044B\u0447\u043D\u044B\u0445 \u043A\u043E\u043C\u0430\u043D\u0434 \u0430\u0433\u0435\u043D\u0442\u0430: learn, quiz, grade \u0438 \u0434\u0440\u0443\u0433\u0438\u0445 \u0437\u0430\u0434\u0430\u0447, \u0433\u0434\u0435 \u043D\u0443\u0436\u043D\u043E \u0434\u0443\u043C\u0430\u0442\u044C.").addDropdown((d) => d.addOption("sonnet", "Sonnet").addOption("default", "Claude default").setValue(["sonnet", "default"].includes(this.plugin.settings.claudeSmartModel) ? this.plugin.settings.claudeSmartModel : "sonnet").onChange(async (v) => {
        this.plugin.settings.claudeSmartModel = v;
        await this.plugin.saveSettings();
      }));
    }
    containerEl.createEl("p", {
      text: '\u041A\u043E\u043C\u0430\u043D\u0434\u044B \u043F\u043B\u0430\u0433\u0438\u043D\u0430 \u043F\u043E\u044F\u0432\u044F\u0442\u0441\u044F \u0432 Cmd+P (\u043F\u043E\u0438\u0441\u043A "Guide:"). Claude Code \u0438 Codex CLI \u0434\u0435\u0440\u0436\u0430\u0442 live-\u0441\u0435\u0441\u0441\u0438\u0438; Stop \u0437\u0430\u0432\u0435\u0440\u0448\u0430\u0435\u0442 \u0442\u0435\u043A\u0443\u0449\u0438\u0439 \u043F\u0440\u043E\u0446\u0435\u0441\u0441.',
      cls: "setting-item-description"
    });
    this.renderNlmSection(containerEl);
  }
  // ---------------------------------------------------------------------------
  // NotebookLM
  // ---------------------------------------------------------------------------
  renderNlmSection(containerEl) {
    containerEl.createEl("h3", { text: "NotebookLM" });
    containerEl.createEl("p", {
      text: "\u041E\u043F\u0446\u0438\u043E\u043D\u0430\u043B\u044C\u043D\u043E. \u0420\u0430\u0441\u0448\u0438\u0440\u044F\u0435\u0442 \u0434\u0432\u0438\u0436\u043E\u043A: \u043F\u043E\u0434\u043A\u0430\u0441\u0442\u044B \u043F\u043E \u0442\u0435\u043C\u0435, grounded chat \u043F\u043E \u0431\u0438\u0431\u043B\u0438\u043E\u0442\u0435\u043A\u0435. NLM \u0443\u043F\u0440\u0430\u0432\u043B\u044F\u0435\u0448\u044C \u0441\u0430\u043C: \u0441\u043E\u0437\u0434\u0430\u0451\u0448\u044C notebook'\u0438 \u0447\u0435\u0440\u0435\u0437 https://notebooklm.google.com, \u0437\u0430\u043B\u0438\u0432\u0430\u0435\u0448\u044C \u0438\u0441\u0442\u043E\u0447\u043D\u0438\u043A\u0438, \u043C\u0430\u043F\u043F\u0438\u0448\u044C area \u2192 notebook \u0437\u0434\u0435\u0441\u044C.",
      cls: "setting-item-description"
    });
    new import_obsidian3.Setting(containerEl).setName("\u041F\u0443\u0442\u044C \u043A notebooklm CLI").setDesc(`\u0421\u0435\u0439\u0447\u0430\u0441: ${this.plugin.notebooklmPath || "\u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D. \u0423\u0441\u0442\u0430\u043D\u043E\u0432\u0438: brew install pipx && pipx install 'notebooklm-py[browser]'"}`).addText((t) => t.setPlaceholder("~/.local/bin/notebooklm (\u043F\u0443\u0441\u0442\u043E = \u0430\u0432\u0442\u043E\u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0435\u043D\u0438\u0435)").setValue(this.plugin.settings.notebooklmBinOverride).onChange(async (v) => {
      this.plugin.settings.notebooklmBinOverride = v.trim();
      await this.plugin.saveSettings();
    }));
    const authRowEl = containerEl.createDiv({ cls: "setting-item" });
    const authInfo = authRowEl.createDiv({ cls: "setting-item-info" });
    authInfo.createDiv({ cls: "setting-item-name", text: "\u0421\u0442\u0430\u0442\u0443\u0441 \u0430\u0432\u0442\u043E\u0440\u0438\u0437\u0430\u0446\u0438\u0438" });
    const authDesc = authInfo.createDiv({ cls: "setting-item-description", text: "\u0421\u0435\u0441\u0441\u0438\u044F \u0445\u0440\u0430\u043D\u0438\u0442\u0441\u044F \u0432 ~/.notebooklm/, \u0436\u0438\u0432\u0451\u0442 \u043D\u0435\u0434\u0435\u043B\u0438." });
    const authStatusEl = authInfo.createDiv({ cls: "setting-item-description" });
    authStatusEl.setText("(\u043D\u0435 \u043F\u0440\u043E\u0432\u0435\u0440\u0435\u043D\u043E)");
    const authControlEl = authRowEl.createDiv({ cls: "setting-item-control" });
    const checkBtn = authControlEl.createEl("button", { text: "\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C" });
    const loginBtn = authControlEl.createEl("button", { text: "Login" });
    loginBtn.style.marginLeft = "6px";
    checkBtn.onclick = async () => {
      if (!this.plugin.notebooklmPath) {
        new import_obsidian3.Notice("notebooklm CLI \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D");
        return;
      }
      authStatusEl.setText("\u041F\u0440\u043E\u0432\u0435\u0440\u044F\u044E\u2026");
      const result = await nlmAuthCheck(this.plugin.notebooklmPath);
      if (result.ok) {
        authStatusEl.setText(`\u2713 Logged in${result.account ? ` (${result.account})` : ""}`);
      } else {
        authStatusEl.setText(`\u2717 ${result.error || "\u043D\u0435 \u0437\u0430\u043B\u043E\u0433\u0438\u043D\u0435\u043D"}`);
      }
    };
    loginBtn.onclick = () => {
      if (!this.plugin.notebooklmPath) {
        new import_obsidian3.Notice("notebooklm CLI \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D");
        return;
      }
      nlmLoginSpawn(this.plugin.notebooklmPath, "chrome");
      new import_obsidian3.Notice("\u041E\u0442\u043A\u0440\u044B\u0432\u0430\u044E Chrome \u0434\u043B\u044F \u043B\u043E\u0433\u0438\u043D\u0430. \u041F\u043E\u0441\u043B\u0435 \u0437\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u0438\u044F \u043D\u0430\u0436\u043C\u0438 \xAB\u041F\u0440\u043E\u0432\u0435\u0440\u0438\u0442\u044C\xBB.");
    };
    const refreshRowEl = containerEl.createDiv({ cls: "setting-item" });
    const refreshInfo = refreshRowEl.createDiv({ cls: "setting-item-info" });
    refreshInfo.createDiv({ cls: "setting-item-name", text: "\u0421\u043F\u0438\u0441\u043E\u043A notebook'\u043E\u0432" });
    const refreshDesc = refreshInfo.createDiv({
      cls: "setting-item-description",
      text: this.plugin.settings.notebooksCache.length ? `\u041A\u044D\u0448: ${this.plugin.settings.notebooksCache.length} notebook'\u043E\u0432` : "\u041A\u044D\u0448 \u043F\u0443\u0441\u0442. \u0416\u043C\u0438 \xAB\u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C\xBB \u0447\u0442\u043E\u0431\u044B \u0432\u044B\u0442\u0430\u0449\u0438\u0442\u044C \u0438\u0437 NLM."
    });
    const refreshCtrl = refreshRowEl.createDiv({ cls: "setting-item-control" });
    const refreshBtn = refreshCtrl.createEl("button", { text: "\u041E\u0431\u043D\u043E\u0432\u0438\u0442\u044C" });
    refreshBtn.onclick = async () => {
      if (!this.plugin.notebooklmPath) {
        new import_obsidian3.Notice("notebooklm CLI \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D");
        return;
      }
      refreshDesc.setText("\u0417\u0430\u0433\u0440\u0443\u0436\u0430\u044E\u2026");
      const { notebooks, error } = await nlmListNotebooks(this.plugin.notebooklmPath);
      if (error) {
        refreshDesc.setText(`\u041E\u0448\u0438\u0431\u043A\u0430: ${error.split("\n")[0]}`);
        return;
      }
      this.plugin.settings.notebooksCache = notebooks;
      await this.plugin.saveSettings();
      refreshDesc.setText(`\u041A\u044D\u0448: ${notebooks.length} notebook'\u043E\u0432. \u041F\u0435\u0440\u0435\u0440\u0438\u0441\u043E\u0432\u044B\u0432\u0430\u044E \u0442\u0430\u0431\u043B\u0438\u0446\u0443\u2026`);
      this.display();
    };
    this.renderNlmMappingTable(containerEl);
    this.renderNlmGlobals(containerEl);
  }
  renderNlmMappingTable(containerEl) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) {
      containerEl.createEl("p", {
        text: "\u041A\u043E\u0440\u0435\u043D\u044C \u0440\u0435\u043F\u043E \u043D\u0435 \u043E\u043F\u0440\u0435\u0434\u0435\u043B\u0451\u043D \u2014 \u043D\u0435 \u043C\u043E\u0433\u0443 \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u0442\u044C areas.md / nlm.md.",
        cls: "setting-item-description"
      });
      return;
    }
    let areas = [];
    let config;
    try {
      areas = readAreas(repoRoot);
      config = readNlmConfig(repoRoot);
    } catch (e) {
      containerEl.createEl("p", {
        text: `\u041D\u0435 \u043C\u043E\u0433\u0443 \u043F\u0440\u043E\u0447\u0438\u0442\u0430\u0442\u044C areas.md \u0438\u043B\u0438 nlm.md: ${e}`,
        cls: "setting-item-description"
      });
      return;
    }
    if (areas.length === 0) {
      containerEl.createEl("p", {
        text: "\u0412 vault/00_\u043F\u0440\u043E\u0444\u0438\u043B\u044C/areas.md \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D\u043E \u043E\u0431\u043B\u0430\u0441\u0442\u0435\u0439.",
        cls: "setting-item-description"
      });
      return;
    }
    containerEl.createEl("h4", { text: "\u041C\u0430\u043F\u043F\u0438\u043D\u0433 area \u2192 notebook" });
    const notebooks = this.plugin.settings.notebooksCache;
    for (const area of areas) {
      const current = config.notebooks.get(area)?.id || "";
      const setting = new import_obsidian3.Setting(containerEl).setName(area);
      setting.addDropdown((d) => {
        d.addOption("", "\u2014 \u043D\u0435 \u043F\u0440\u0438\u0432\u044F\u0437\u0430\u043D\u043E \u2014");
        for (const nb of notebooks) {
          d.addOption(nb.id, `${nb.title} (${nb.id.slice(0, 8)})`);
        }
        if (current && !notebooks.some((n) => n.id === current)) {
          d.addOption(current, `(\u0438\u0437 nlm.md) ${current.slice(0, 8)}`);
        }
        d.setValue(current);
        d.onChange(async (v) => {
          const cfg = readNlmConfig(repoRoot);
          const existing = cfg.notebooks.get(area);
          cfg.notebooks.set(area, { id: v, comment: existing?.comment || "" });
          try {
            writeNlmConfig(repoRoot, cfg);
            new import_obsidian3.Notice(`\u0421\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u043E: ${area} \u2192 ${v || "(\u043D\u0435 \u043F\u0440\u0438\u0432\u044F\u0437\u0430\u043D\u043E)"}`);
          } catch (e) {
            new import_obsidian3.Notice(`\u041E\u0448\u0438\u0431\u043A\u0430 \u0437\u0430\u043F\u0438\u0441\u0438 nlm.md: ${e}`);
          }
        });
      });
    }
  }
  renderNlmGlobals(containerEl) {
    const repoRoot = this.plugin.repoRoot;
    if (!repoRoot) return;
    let config;
    try {
      config = readNlmConfig(repoRoot);
    } catch {
      return;
    }
    const update = (key, value) => {
      const cfg = readNlmConfig(repoRoot);
      cfg.globals[key] = value;
      writeNlmConfig(repoRoot, cfg);
    };
    const renderDropdown = (key, name, options, fallback) => {
      new import_obsidian3.Setting(containerEl).setName(name).addDropdown((d) => {
        for (const o of options) d.addOption(o, o);
        d.setValue(config.globals[key] || fallback);
        d.onChange(async (v) => update(key, v));
      });
    };
    const renderText = (key, name, placeholder, desc) => {
      const s = new import_obsidian3.Setting(containerEl).setName(name);
      if (desc) s.setDesc(desc);
      s.addText((t) => {
        t.setPlaceholder(placeholder);
        t.setValue(config.globals[key] || "");
        t.onChange(async (v) => update(key, v.trim()));
      });
    };
    containerEl.createEl("h4", { text: "\u041E\u0431\u0449\u0438\u0435" });
    renderText("language", "\u042F\u0437\u044B\u043A (default)", "ru / en", "\u0418\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0435\u0442\u0441\u044F \u0432\u0441\u0435\u043C\u0438 \u0430\u0440\u0442\u0435\u0444\u0430\u043A\u0442\u0430\u043C\u0438 \u0435\u0441\u043B\u0438 \u043D\u0435 \u0437\u0430\u0434\u0430\u043D per-type override");
    renderText("audience", "\u0410\u0443\u0434\u0438\u0442\u043E\u0440\u0438\u044F", "senior backend engineer", "\u041F\u043E\u0434\u043C\u0435\u0448\u0438\u0432\u0430\u0435\u0442\u0441\u044F \u0432 \u0441\u0442\u0438\u043B\u0435\u0432\u043E\u0439 prompt");
    containerEl.createEl("h4", { text: "\u041F\u043E\u0434\u043A\u0430\u0441\u0442" });
    renderDropdown("audio_format", "\u0424\u043E\u0440\u043C\u0430\u0442", ["deep-dive", "brief", "critique", "debate"], "deep-dive");
    renderDropdown("audio_length", "\u0414\u043B\u0438\u043D\u0430", ["short", "medium", "long"], "short");
    renderText("audio_language", "\u042F\u0437\u044B\u043A \u043F\u043E\u0434\u043A\u0430\u0441\u0442\u0430", "\u043F\u0443\u0441\u0442\u043E = \u0431\u0435\u0440\u0451\u043C \u043E\u0431\u0449\u0438\u0439");
    containerEl.createEl("h4", { text: "\u0412\u0438\u0434\u0435\u043E" });
    renderDropdown("video_format", "\u0424\u043E\u0440\u043C\u0430\u0442", ["explainer", "brief", "cinematic"], "explainer");
    renderDropdown("video_style", "\u0421\u0442\u0438\u043B\u044C", ["auto", "classic", "whiteboard", "kawaii", "anime", "watercolor", "retro-print", "heritage", "paper-craft", "custom"], "auto");
    renderText("video_language", "\u042F\u0437\u044B\u043A \u0432\u0438\u0434\u0435\u043E", "\u043F\u0443\u0441\u0442\u043E = \u0431\u0435\u0440\u0451\u043C \u043E\u0431\u0449\u0438\u0439");
    containerEl.createEl("h4", { text: "\u0421\u043B\u0430\u0439\u0434\u044B" });
    renderDropdown("slide_format", "\u0424\u043E\u0440\u043C\u0430\u0442", ["detailed", "presenter"], "detailed");
    renderDropdown("slide_length", "\u0414\u043B\u0438\u043D\u0430", ["short", "default"], "short");
    renderText("slide_language", "\u042F\u0437\u044B\u043A \u0441\u043B\u0430\u0439\u0434\u043E\u0432", "\u043F\u0443\u0441\u0442\u043E = \u0431\u0435\u0440\u0451\u043C \u043E\u0431\u0449\u0438\u0439");
    containerEl.createEl("h4", { text: "\u0418\u043D\u0444\u043E\u0433\u0440\u0430\u0444\u0438\u043A\u0430" });
    renderDropdown("infographic_orientation", "\u041E\u0440\u0438\u0435\u043D\u0442\u0430\u0446\u0438\u044F", ["landscape", "portrait", "square"], "landscape");
    renderDropdown("infographic_detail", "\u0414\u0435\u0442\u0430\u043B\u0438\u0437\u0430\u0446\u0438\u044F", ["concise", "standard", "detailed"], "standard");
    renderDropdown("infographic_style", "\u0421\u0442\u0438\u043B\u044C", ["auto", "sketch-note", "professional", "bento-grid", "editorial", "instructional", "bricks", "clay", "anime", "kawaii", "scientific"], "auto");
    renderText("infographic_language", "\u042F\u0437\u044B\u043A \u0438\u043D\u0444\u043E\u0433\u0440\u0430\u0444\u0438\u043A\u0438", "\u043F\u0443\u0441\u0442\u043E = \u0431\u0435\u0440\u0451\u043C \u043E\u0431\u0449\u0438\u0439");
    containerEl.createEl("h4", { text: "Mock-interview" });
    renderText("interview_persona", "Persona (default)", "senior FAANG hiring manager");
    renderText("interview_language", "\u042F\u0437\u044B\u043A \u0438\u043D\u0442\u0435\u0440\u0432\u044C\u044E", "\u043F\u0443\u0441\u0442\u043E = \u0431\u0435\u0440\u0451\u043C \u043E\u0431\u0449\u0438\u0439");
  }
};
function codexModelOptions(codexPath) {
  const fallback = ["auto"];
  if (!codexPath) return fallback;
  try {
    const res = (0, import_node_child_process5.spawnSync)(codexPath, ["debug", "models"], { encoding: "utf8", timeout: 5e3 });
    if (res.status !== 0) return fallback;
    const match = (res.stdout || "").match(/\{[\s\S]*\}/);
    if (!match) return fallback;
    const payload = JSON.parse(match[0]);
    const slugs = Array.isArray(payload.models) ? payload.models.map((m) => typeof m?.slug === "string" ? m.slug : "").filter(Boolean) : [];
    return Array.from(/* @__PURE__ */ new Set(["auto", ...slugs]));
  } catch {
    return fallback;
  }
}
function modelLabel(model) {
  return model === "auto" ? "Auto" : model;
}
