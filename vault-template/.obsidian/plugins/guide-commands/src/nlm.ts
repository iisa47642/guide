import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export interface NlmAuthStatus {
  ok: boolean;
  account?: string;
  raw?: any;
  error?: string;
}

export interface NlmNotebook {
  id: string;
  title: string;
  isOwner: boolean;
  createdAt: string;
}

export interface NlmGlobals {
  // Общие
  language?: string;
  audience?: string;
  // Подкасты
  audio_format?: string;
  audio_length?: string;
  audio_language?: string;
  // Видео
  video_format?: string;
  video_style?: string;
  video_language?: string;
  // Слайды
  slide_format?: string;
  slide_length?: string;
  slide_language?: string;
  // Инфографика
  infographic_orientation?: string;
  infographic_detail?: string;
  infographic_style?: string;
  infographic_language?: string;
  // Mock-interview
  interview_persona?: string;
  interview_language?: string;
  default_persona?: string;
}

export interface NlmConfig {
  notebooks: Map<string, { id: string; comment: string }>;
  globals: NlmGlobals;
}

// --- CLI вызовы ---------------------------------------------------------------

function runCli(bin: string, args: string[], timeoutMs = 15000): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env: process.env });
    let stdout = "";
    let stderr = "";
    let killed = false;
    const t = setTimeout(() => {
      killed = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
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

export async function nlmAuthCheck(bin: string): Promise<NlmAuthStatus> {
  const { stdout, stderr, code } = await runCli(bin, ["auth", "check", "--json"]);
  if (code !== 0) {
    return { ok: false, error: stderr || stdout || `exit ${code}` };
  }
  try {
    const json = JSON.parse(stdout);
    const ok = json.status === "ok" && json.checks?.sid_cookie === true && json.checks?.cookies_present === true;
    const account = json.details?.account_email || json.details?.account || undefined;
    return { ok, account, raw: json };
  } catch (e) {
    return { ok: false, error: "parse error: " + String(e) };
  }
}

export async function nlmListNotebooks(bin: string): Promise<{ notebooks: NlmNotebook[]; error?: string }> {
  const { stdout, stderr, code } = await runCli(bin, ["list", "--json"], 30000);
  if (code !== 0) {
    return { notebooks: [], error: stderr || stdout || `exit ${code}` };
  }
  try {
    const json = JSON.parse(stdout);
    const list: NlmNotebook[] = (json.notebooks || []).map((n: any) => ({
      id: n.id,
      title: n.title || "(без названия)",
      isOwner: !!n.is_owner,
      createdAt: n.created_at || "",
    }));
    return { notebooks: list };
  } catch (e) {
    return { notebooks: [], error: "parse error: " + String(e) };
  }
}

// Логин: фоновая команда — открывает браузер. Не блокируем UI.
export function nlmLoginSpawn(bin: string, browser: "chrome" | "chromium" | "msedge" = "chrome"): void {
  const child = spawn(bin, ["login", "--browser", browser], {
    env: process.env,
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

// --- Чтение / запись nlm.md --------------------------------------------------

const NLM_REL_PATH = path.join("vault", "00_профиль", "nlm.md");
const AREAS_REL_PATH = path.join("vault", "00_профиль", "areas.md");

export function nlmConfigPath(repoRoot: string): string {
  return path.join(repoRoot, NLM_REL_PATH);
}

export function readAreas(repoRoot: string): string[] {
  const p = path.join(repoRoot, AREAS_REL_PATH);
  if (!fs.existsSync(p)) return [];
  const text = fs.readFileSync(p, "utf-8");
  // Из markdown-таблицы вытаскиваем колонку 1 в виде `name`.
  const areas: string[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*`([^`]+)`\s*\|/);
    if (m) areas.push(m[1]);
  }
  return areas;
}

// Возвращает только области, для которых в nlm.md прописан notebook_id.
// Используется для динамического списка где надо отфильтровать "ненастроенные".
export function areasWithNotebooks(repoRoot: string): string[] {
  const areas = readAreas(repoRoot);
  const cfg = readNlmConfig(repoRoot);
  return areas.filter((a) => {
    const entry = cfg.notebooks.get(a);
    return entry && entry.id && entry.id.length > 0;
  });
}

export function readNlmConfig(repoRoot: string): NlmConfig {
  const p = nlmConfigPath(repoRoot);
  const config: NlmConfig = { notebooks: new Map(), globals: {} };
  if (!fs.existsSync(p)) return config;
  const text = fs.readFileSync(p, "utf-8");

  // Таблица notebook'ов: `| `area` | notebook_id | заметки |`
  for (const line of text.split("\n")) {
    const m = line.match(/^\|\s*`([^`]+)`\s*\|\s*([^|]*)\s*\|\s*([^|]*)\s*\|/);
    if (!m) continue;
    const area = m[1].trim();
    const id = m[2].trim();
    const comment = m[3].trim();
    config.notebooks.set(area, { id, comment });
  }

  // Глобальные дефолты из ```yaml блока
  const yamlMatch = text.match(/```yaml\s*\n([\s\S]*?)```/);
  if (yamlMatch) {
    for (const line of yamlMatch[1].split("\n")) {
      const kv = line.match(/^(\w+):\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1] as keyof NlmGlobals;
      // Inline-комментарии после значения и пробелы по краям нужно отрезать,
      // иначе в UI попадает текст вроде "# пусто = берём language" как значение.
      const value = kv[2].replace(/\s*#.*$/, "").trim();
      config.globals[key] = value;
    }
  }

  return config;
}

// Записывает обновлённую конфигурацию. Сохраняет всю структуру файла,
// меняет только конкретные строки таблицы и YAML-дефолты.
export function writeNlmConfig(repoRoot: string, config: NlmConfig): void {
  const p = nlmConfigPath(repoRoot);
  if (!fs.existsSync(p)) {
    throw new Error(`nlm.md не существует: ${p}. Создай по vault-template/00_профиль/nlm.md`);
  }
  const text = fs.readFileSync(p, "utf-8");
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

  // Подмена YAML-дефолтов + дозапись недостающих ключей в конец yaml-блока.
  const present = new Set<string>();
  let yamlStart = -1;
  let yamlEnd = -1;
  for (let i = 0; i < newLines.length; i++) {
    const l = newLines[i];
    if (l.trim() === "```yaml") { yamlStart = i; continue; }
    if (l.trim() === "```" && yamlStart >= 0 && yamlEnd < 0) { yamlEnd = i; continue; }
    if (yamlStart < 0 || yamlEnd >= 0) continue;
    const kv = l.match(/^(\w+):\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    present.add(key);
    const typedKey = key as keyof NlmGlobals;
    if (config.globals[typedKey] !== undefined) {
      newLines[i] = `${key}: ${config.globals[typedKey]}`;
    }
  }
  // Если ключа в файле не было — допишем перед закрывающим ``` (если знаем блок).
  if (yamlStart >= 0 && yamlEnd >= 0) {
    const toAppend: string[] = [];
    for (const [k, v] of Object.entries(config.globals)) {
      if (v === undefined) continue;
      if (present.has(k)) continue;
      toAppend.push(`${k}: ${v}`);
    }
    if (toAppend.length > 0) {
      newLines.splice(yamlEnd, 0, ...toAppend);
    }
  }

  // Обновляем `updated:` в frontmatter на сегодня.
  const today = new Date().toISOString().slice(0, 10);
  let frontmatterEnd = -1;
  for (let i = 1; i < newLines.length; i++) {
    if (newLines[i].trim() === "---") { frontmatterEnd = i; break; }
  }
  for (let i = 0; i < (frontmatterEnd === -1 ? newLines.length : frontmatterEnd); i++) {
    if (newLines[i].startsWith("updated:")) {
      newLines[i] = `updated: ${today}`;
    }
  }

  fs.writeFileSync(p, newLines.join("\n"), "utf-8");
}
