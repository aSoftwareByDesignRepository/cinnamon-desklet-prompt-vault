#!/usr/bin/env python3
# Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Secure local bridge between the Web UI and vault.py.

Absolute No-Gos:
- No remote URLs, no eval of UI-supplied code on the Python side.
- Every mutation goes through vault.mutate_prompts (lock + reload + backup).
- Payloads are typed/validated; unknown ops fail closed.
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import Any, Callable

import shortcuts
import vault

REPO_ROOT = Path(__file__).resolve().parent.parent


def _bin(name: str) -> Path:
    local = Path.home() / ".local" / "bin" / name
    if local.is_file():
        return local
    return REPO_ROOT / "bin" / name


def _which(name: str) -> str | None:
    from shutil import which

    return which(name)


def auto_title_from_content(content: str, fallback: str = "Untitled") -> str:
    for line in (content or "").splitlines():
        text = line.strip()
        if text:
            return text[:80] if len(text) <= 80 else text[:79] + "…"
    return fallback


def _ok(data: Any = None, **extra: Any) -> dict[str, Any]:
    out: dict[str, Any] = {"ok": True, "data": data}
    out.update(extra)
    return out


def _err(message: str, code: str = "error") -> dict[str, Any]:
    return {"ok": False, "error": message, "code": code}


def _as_str(v: Any, max_len: int = 200000) -> str:
    if v is None:
        return ""
    s = str(v)
    return s if len(s) <= max_len else s[:max_len]


def _prompt_public(p: dict[str, Any]) -> dict[str, Any]:
    """Strip nothing security-sensitive — all fields are user data — but normalize."""
    return {
        "id": p.get("id"),
        "title": p.get("title") or "Untitled",
        "category": p.get("category") or "General",
        "content": p.get("content") or "",
        "tags": list(p.get("tags") or []),
        "notes": p.get("notes") or "",
        "favorite": bool(p.get("favorite")),
        "archived": bool(p.get("archived")),
        "hotkeySlot": vault.normalize_slot(p.get("hotkeySlot")),
        "useCount": int(p.get("useCount") or 0),
        "updatedAt": p.get("updatedAt"),
        "createdAt": p.get("createdAt"),
        "lastUsedAt": p.get("lastUsedAt"),
    }


class VaultBridge:
    """Synchronous op dispatcher used by the WebKit host and unit tests."""

    ALLOWED_OPS = frozenset(
        {
            "list",
            "upsert",
            "delete",
            "toggle_favorite",
            "set_archived",
            "copy",
            "backup",
            "import_merge",
            "install_shortcuts",
            "shortcut_status",
            "ensure_shortcuts",
            "open_folder",
            "ping",
        }
    )

    def __init__(self, copy_text: Callable[[str], None] | None = None):
        self._copy_text = copy_text

    def handle(self, message: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(message, dict):
            return _err("invalid message", "bad_request")
        op = _as_str(message.get("op"), 64).strip()
        if op not in self.ALLOWED_OPS:
            return _err(f"unknown op: {op}", "bad_op")
        try:
            handler = getattr(self, f"_op_{op}")
            return handler(message)
        except vault.VaultLockedError:
            return _err("Busy — try again in a moment.", "locked")
        except vault.VaultError as exc:
            return _err(str(exc), "vault")
        except Exception:  # noqa: BLE001
            return _err("Something went wrong. Try again.", "internal")

    def _op_ping(self, _msg: dict[str, Any]) -> dict[str, Any]:
        return _ok({"version": 1})

    def _op_list(self, msg: dict[str, Any]) -> dict[str, Any]:
        prompts = vault.load_prompts()
        query = _as_str(msg.get("query"), 500)
        archived_only = bool(msg.get("archivedOnly"))
        favorites_only = bool(msg.get("favoritesOnly")) and not archived_only
        # Favorites and category are mutually exclusive (desklet parity).
        category = ""
        if not favorites_only:
            raw_cat = _as_str(msg.get("category"), vault.LIMITS["category"]).strip()
            if raw_cat and raw_cat.lower() != "all":
                category = raw_cat
        sort_mode = vault.normalize_sort_mode(msg.get("sortMode"))
        filtered = vault.filter_prompts(
            prompts,
            query=query,
            favorites_only=favorites_only,
            category=category,
            sort_mode=sort_mode,
            archived_only=archived_only,
        )
        active_prompts = [p for p in prompts if not p.get("archived")]
        archived_prompts = [p for p in prompts if p.get("archived")]
        categories = vault.list_categories(active_prompts, include_archived=False)
        counts: dict[str, int] = {}
        source_for_counts = archived_prompts if archived_only else active_prompts
        for p in source_for_counts:
            c = (p.get("category") or "General").strip() or "General"
            counts[c] = counts.get(c, 0) + 1
        category_rows = [{"name": c, "count": counts.get(c, 0)} for c in categories]
        # If the UI still has a stale category selected, say so explicitly.
        category_missing = bool(category) and category not in (
            vault.list_categories(archived_prompts, include_archived=True)
            if archived_only
            else categories
        )
        by_slot: dict[int, dict[str, Any]] = {}
        for p in active_prompts:
            s = vault.normalize_slot(p.get("hotkeySlot"))
            if s and s not in by_slot:
                by_slot[s] = p
        key_assignments = []
        for n in range(1, 10):
            p = by_slot.get(n)
            key_assignments.append(
                {
                    "slot": n,
                    "id": p.get("id") if p else None,
                    "title": p.get("title") if p else None,
                }
            )
        return _ok(
            {
                "prompts": [_prompt_public(p) for p in filtered],
                "total": len(active_prompts),
                "archivedTotal": len(archived_prompts),
                "favorites": sum(1 for p in active_prompts if p.get("favorite")),
                "categories": categories,
                "categoryRows": category_rows,
                "category": category,
                "categoryMissing": category_missing,
                "archivedOnly": archived_only,
                "keyAssignments": key_assignments,
                "sortMode": sort_mode,
                "sortModes": [
                    {"id": "recent", "label": "Recently used"},
                    {"id": "title", "label": "Title (A–Z)"},
                    {"id": "category", "label": "Category"},
                    {"id": "uses", "label": "Most copied"},
                ],
            }
        )

    def _op_upsert(self, msg: dict[str, Any]) -> dict[str, Any]:
        values_in = msg.get("values")
        if not isinstance(values_in, dict):
            return _err("values required", "bad_request")
        content = _as_str(values_in.get("content"), vault.LIMITS["content"])
        if not content.strip():
            return _err("Type your prompt text first.", "validation")
        title = _as_str(values_in.get("title"), vault.LIMITS["title"]).strip()
        if not title:
            title = auto_title_from_content(content)
        existing_id = values_in.get("id")
        if existing_id is not None and not vault.is_safe_prompt_id(existing_id):
            return _err("invalid id", "bad_request")
        values = {
            "title": title,
            "content": content,
            "category": _as_str(values_in.get("category"), vault.LIMITS["category"])
            or "General",
            "tags": values_in.get("tags") or "",
            "notes": _as_str(values_in.get("notes"), vault.LIMITS["notes"]),
            "hotkeySlot": vault.normalize_slot(values_in.get("hotkeySlot")),
            "favorite": bool(values_in.get("favorite")),
            "createdAt": values_in.get("createdAt")
            if isinstance(values_in.get("createdAt"), str)
            else None,
        }

        saved: dict[str, Any] = {}

        def mutator(disk: list) -> list:
            nxt, prompt = vault.upsert_prompt(disk, existing_id, values)
            saved["prompt"] = prompt
            return nxt

        prompts = vault.mutate_prompts(mutator)
        return _ok({"prompt": _prompt_public(saved["prompt"]), "total": len(prompts)})

    def _op_delete(self, msg: dict[str, Any]) -> dict[str, Any]:
        pid = msg.get("id")
        if not vault.is_safe_prompt_id(pid):
            return _err("invalid id", "bad_request")
        prompts = vault.mutate_prompts(lambda d: vault.delete_prompt(d, pid))
        return _ok({"total": len(prompts)})

    def _op_toggle_favorite(self, msg: dict[str, Any]) -> dict[str, Any]:
        pid = msg.get("id")
        if not vault.is_safe_prompt_id(pid):
            return _err("invalid id", "bad_request")
        prompts = vault.mutate_prompts(lambda d: vault.toggle_favorite(d, pid))
        p = next((x for x in prompts if x.get("id") == pid), None)
        return _ok({"prompt": _prompt_public(p) if p else None})

    def _op_set_archived(self, msg: dict[str, Any]) -> dict[str, Any]:
        pid = msg.get("id")
        if not vault.is_safe_prompt_id(pid):
            return _err("invalid id", "bad_request")
        archived = bool(msg.get("archived"))
        found = {"seen": False}

        def mutator(disk: list) -> list:
            if not any(p.get("id") == pid for p in disk):
                return disk
            found["seen"] = True
            return vault.set_archived(disk, pid, archived)

        prompts = vault.mutate_prompts(mutator)
        if not found["seen"]:
            return _err("Prompt not found.", "not_found")
        p = next((x for x in prompts if x.get("id") == pid), None)
        return _ok({"prompt": _prompt_public(p) if p else None})

    def _op_copy(self, msg: dict[str, Any]) -> dict[str, Any]:
        pid = msg.get("id")
        text = None
        title = "prompt"
        if vault.is_safe_prompt_id(pid):
            prompts = vault.load_prompts()
            match = next((p for p in prompts if p.get("id") == pid), None)
            if not match:
                return _err("Prompt not found.", "not_found")
            text = match.get("content") or ""
            title = match.get("title") or "prompt"
        else:
            # Allow copy of draft text from editor (no id yet).
            text = _as_str(msg.get("text"), vault.LIMITS["content"])
            if not text:
                return _err("Nothing to copy.", "validation")
        if self._copy_text:
            self._copy_text(text)
        if vault.is_safe_prompt_id(pid):
            try:
                vault.mutate_prompts(lambda d: vault.bump_usage(d, pid))
            except Exception:  # noqa: BLE001
                pass
        return _ok({"title": title})

    def _op_backup(self, msg: dict[str, Any]) -> dict[str, Any]:
        stamp = vault.iso_now().replace(":", "").replace("+", "")
        default = vault.data_dir() / f"prompts-backup-{stamp}.json"
        path = default
        # Only the native GTK save dialog may choose an arbitrary destination.
        if msg.get("_fromChooser"):
            raw_path = _as_str(msg.get("path"), 4096)
            if not raw_path or "\x00" in raw_path:
                return _err("No file selected.", "bad_request")
            candidate = Path(raw_path).expanduser()
            try:
                resolved = candidate.resolve()
            except OSError:
                return _err("Invalid path.", "bad_request")
            # Never write through a symlink target chosen implicitly.
            if candidate.exists() and candidate.is_symlink():
                return _err("Refusing to write through a symlink.", "bad_request")
            if resolved.exists() and resolved.is_dir():
                return _err("Please choose a file name.", "bad_request")
            path = resolved
        vault.export_copy(path)
        return _ok({"path": str(path), "name": path.name})

    def _op_import_merge(self, msg: dict[str, Any]) -> dict[str, Any]:
        # Paths are only trusted when the native GTK chooser (or a test harness)
        # sets `_fromChooser`. Page script cannot supply an arbitrary path.
        if not msg.get("_fromChooser"):
            return _err("Import must use the file picker.", "forbidden")
        raw_path = _as_str(msg.get("path"), 4096)
        if not raw_path or "\x00" in raw_path:
            return _err("No file selected.", "bad_request")
        path = Path(raw_path).expanduser()
        try:
            resolved = path.resolve()
        except OSError:
            return _err("Invalid path.", "bad_request")
        if not resolved.is_file():
            return _err("File not found.", "not_found")
        # `_fromChooser` is the trust boundary (native GTK picker or test harness).
        incoming = vault.load_import_file(resolved)

        def mutator(disk: list) -> list:
            return vault.merge_prompts(disk, incoming, replace=False)

        prompts = vault.mutate_prompts(mutator)
        return _ok({"imported": len(incoming), "total": len(prompts)})

    def _op_shortcut_status(self, _msg: dict[str, Any]) -> dict[str, Any]:
        return _ok(shortcuts.status())

    def _op_ensure_shortcuts(self, _msg: dict[str, Any]) -> dict[str, Any]:
        result = shortcuts.ensure(vault.data_dir())
        if result.get("ok") is False and not result.get("ready"):
            return _err(result.get("message") or "Could not turn on paste keys.", "shortcuts")
        return _ok(result)

    def _op_install_shortcuts(self, _msg: dict[str, Any]) -> dict[str, Any]:
        # Same as ensure — kept for older UI / desklet-adjacent callers.
        return self._op_ensure_shortcuts(_msg)

    def _op_open_folder(self, _msg: dict[str, Any]) -> dict[str, Any]:
        folder = vault.ensure_data_dir()
        opener = _which("xdg-open") or _which("nemo") or _which("nautilus")
        if opener:
            subprocess.Popen([opener, str(folder)])  # noqa: S603
        return _ok({"path": str(folder)})
