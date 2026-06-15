#!/usr/bin/env python3
"""Stage-1 NLM-driven отбор источников.

Алгоритм двухступенчатого RAG:
  1) `notebooklm source list -n <nb> --json` — получаем (id, title) всех source'ов.
  2) `notebooklm ask --new --yes -n <nb>` спрашиваем сам NotebookLM, какие
     из этих source'ов релевантны теме. NLM (Gemini) видит контент source'ов
     и возвращает строгий JSON-массив id.
  3) Печатаем id'шники по одному на stdout. Stage-2 — caller подставит их
     как `-s <id>` в `notebooklm generate ...`.

Пустой stdout = fallback: caller запускает generate без `-s` (весь notebook).

Конфиг:
  ENV NLM_SELECT_TOP_K       override --top-k
  ENV NLM_SELECT_TIMEOUT_ASK seconds for `notebooklm ask`, default 180
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from typing import Dict, List


def notebooklm_cmd() -> str:
    return os.environ.get("NOTEBOOKLM_BIN") or "notebooklm"


def list_sources(notebook_id: str, timeout: int = 60) -> List[Dict]:
    r = subprocess.run(
        [notebooklm_cmd(), "source", "list", "-n", notebook_id, "--json"],
        capture_output=True, text=True, timeout=timeout,
    )
    if r.returncode != 0:
        raise RuntimeError(f"source list rc={r.returncode}: {r.stderr.strip()[:200]}")
    return (json.loads(r.stdout).get("sources") or [])


def extract_json_array(text: str) -> List[str]:
    text = text.strip()
    try:
        v = json.loads(text)
        if isinstance(v, list):
            return [str(x) for x in v]
    except json.JSONDecodeError:
        pass
    m = re.search(r"```(?:json)?\s*(\[.*?\])\s*```", text, re.DOTALL)
    if m:
        return [str(x) for x in json.loads(m.group(1))]
    m = re.search(r"\[[\s\S]*?\]", text)
    if m:
        return [str(x) for x in json.loads(m.group(0))]
    raise RuntimeError(f"no JSON array in NLM answer: {text[:200]}")


def ask_nlm(notebook_id: str, prompt: str, timeout: int) -> str:
    r = subprocess.run(
        [notebooklm_cmd(), "ask", "--json", "--new", "--yes", "-n", notebook_id, prompt],
        capture_output=True, text=True, timeout=timeout,
    )
    if r.returncode != 0:
        raise RuntimeError(f"ask rc={r.returncode}: {r.stderr.strip()[:200]}")
    data = json.loads(r.stdout)
    if data.get("error"):
        raise RuntimeError(f"ask error: {data.get('message', '')[:200]}")
    return (data.get("answer") or "").strip()


def build_prompt(query: str, sources: List[Dict], top_k: int) -> str:
    items = []
    for s in sources:
        sid = s.get("id") or ""
        title = (s.get("title") or "").strip()
        stype = (s.get("type") or "").strip()
        if not sid or not title:
            continue
        items.append(f'- id: "{sid}"  title: "{title}"  type: "{stype}"')
    return (
        f"Из загруженных в этот notebook источников выбери до {top_k} наиболее релевантных "
        f"для темы запроса. Опирайся на содержимое источников, которое тебе доступно, и на их title.\n\n"
        f"Тема запроса: {query}\n\n"
        f"Доступные источники:\n" + "\n".join(items) + "\n\n"
        f'Ответь СТРОГО JSON-массивом id выбранных источников в порядке убывания релевантности, '
        f'без вступления, без пояснений, без markdown-fence:\n'
        f'["id1", "id2", ...]'
    )


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("notebook_id")
    p.add_argument("query")
    p.add_argument("--top-k", type=int, default=int(os.environ.get("NLM_SELECT_TOP_K", "5")))
    args = p.parse_args()

    try:
        sources = list_sources(args.notebook_id)
    except Exception as e:
        print(f"[select-sources] list failed: {e}", file=sys.stderr)
        return 0

    if not sources:
        print("[select-sources] notebook has 0 sources, fallback", file=sys.stderr)
        return 0
    if len(sources) <= args.top_k:
        for s in sources:
            sid = s.get("id")
            if sid:
                print(sid)
        return 0

    ask_timeout = int(os.environ.get("NLM_SELECT_TIMEOUT_ASK", "180"))
    try:
        answer = ask_nlm(args.notebook_id, build_prompt(args.query, sources, args.top_k), ask_timeout)
    except Exception as e:
        print(f"[select-sources] ask failed: {e}", file=sys.stderr)
        return 0

    try:
        ids = extract_json_array(answer)
    except Exception as e:
        print(f"[select-sources] parse failed: {e}", file=sys.stderr)
        return 0

    valid = {s.get("id") for s in sources if s.get("id")}
    printed = 0
    for sid in ids[:args.top_k]:
        if sid in valid:
            print(sid)
            printed += 1
    if printed == 0:
        print("[select-sources] no valid id in NLM answer, fallback", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
