import { Vault, FileSystemAdapter } from "obsidian";
import * as fs from "node:fs";
import * as path from "node:path";

// Резолвим корень репозитория guide (где живут .claude/skills/, vault/, bin/).
// Vault лежит ВНУТРИ репо как vault/, либо рядом — пробуем оба варианта.
export function resolveRepoRoot(vault: Vault): string | null {
  const adapter = vault.adapter;
  if (!(adapter instanceof FileSystemAdapter)) return null;
  const vaultPath = adapter.getBasePath();

  // Вариант 1: vault/ внутри репо. Корень = parent. Признак: parent имеет
  // .claude/skills/interactive/SKILL.md.
  const parent = path.dirname(vaultPath);
  if (hasGuideRepo(parent)) return parent;

  // Вариант 2: vault сам по себе является репо (редкий случай, dev).
  if (hasGuideRepo(vaultPath)) return vaultPath;

  return null;
}

function hasGuideRepo(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, ".claude", "skills", "interactive", "SKILL.md"));
  } catch {
    return false;
  }
}

// Найти claude в PATH или в стандартных местах. Аналогично _common.sh,
// чтобы поведение плагина и bash-скриптов совпадало.
export function locateClaude(envBin?: string): string | null {
  return locateBinary("claude", envBin, [
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    process.env.HOME ? path.join(process.env.HOME, ".claude", "local", "claude") : "",
    process.env.HOME ? path.join(process.env.HOME, ".npm-global", "bin", "claude") : "",
    process.env.HOME ? path.join(process.env.HOME, ".npm", "global", "bin", "claude") : "",
    process.env.HOME ? path.join(process.env.HOME, ".volta", "bin", "claude") : "",
  ]);
}

export function locateCodex(envBin?: string): string | null {
  return locateBinary("codex", envBin, [
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    process.env.HOME ? path.join(process.env.HOME, ".npm-global", "bin", "codex") : "",
    process.env.HOME ? path.join(process.env.HOME, ".npm", "global", "bin", "codex") : "",
    process.env.HOME ? path.join(process.env.HOME, ".volta", "bin", "codex") : "",
    process.env.HOME ? path.join(process.env.HOME, ".local", "bin", "codex") : "",
  ]);
}

export function locateNotebooklm(envBin?: string): string | null {
  return locateBinary("notebooklm", envBin, [
    process.env.HOME ? path.join(process.env.HOME, ".local", "bin", "notebooklm") : "",
    "/opt/homebrew/bin/notebooklm",
    "/usr/local/bin/notebooklm",
  ]);
}

function locateBinary(name: string, envBin: string | undefined, candidates: string[]): string | null {
  if (envBin && safeStat(envBin)) return envBin;

  for (const c of candidates.filter(Boolean)) {
    if (safeStat(c)) return c;
  }

  // PATH fallback (вряд ли сработает в GUI на macOS, но пусть будет).
  const pathDirs = (process.env.PATH || "").split(path.delimiter);
  for (const dir of pathDirs) {
    const full = path.join(dir, name);
    if (safeStat(full)) return full;
  }
  return null;
}

function safeStat(p: string): boolean {
  try {
    const s = fs.statSync(p);
    return s.isFile() || s.isSymbolicLink();
  } catch {
    return false;
  }
}
