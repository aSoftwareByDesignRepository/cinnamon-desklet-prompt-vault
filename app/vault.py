#!/usr/bin/env python3
# Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Shared Prompt Vault store I/O (same lock protocol as the desklet + CLI).

Architecture notes (Aristoteles):
- The exclusive SoT for prompts.json is the on-disk file under the shared
  mkdir lockdir protocol. In-memory lists in the GTK app are caches only.
- Every mutation that must survive concurrent CLI / desklet use MUST go
  through ``mutate_prompts`` so we reload → transform → backup → write
  under one lock. Never write a stale in-memory snapshot over a fresher disk.
- Lockdirs are PID+token owned. Steal only when the owner PID is dead, or
  (legacy empty lockdirs) when mtime is clearly stale. Release renames only
  if our token still matches — never rmdir a peer's lock.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import shutil
import tempfile
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterator

DEFAULT_DATA_DIR = Path.home() / ".local" / "share" / "prompt-vault@alex"
PROMPTS_FILE = "prompts.json"
AUTO_BACKUP_FILE = "prompts.auto-backup.json"
LOCK_DIR_NAME = "prompts.json.lockdir"
LOCK_OWNER_FILE = "owner"
DATA_VERSION = 1
MAX_STORE_BYTES = 5 * 1024 * 1024
MAX_PROMPTS = 500
LOCK_WAIT_SECONDS = 5.0
LOCK_STALE_SECONDS = 10.0
LIMITS = {
    "title": 200,
    "category": 60,
    "tag": 40,
    "tagsCount": 30,
    "notes": 2000,
    "content": 100000,
}


class VaultError(Exception):
    """User-facing vault failure."""


class VaultLockedError(VaultError, TimeoutError):
    """Could not acquire the shared store lock."""


def iso_now() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def data_dir() -> Path:
    custom = os.environ.get("PROMPT_VAULT_DATA_DIR", "").strip()
    if not custom:
        return DEFAULT_DATA_DIR
    if custom == "~":
        return Path.home()
    if custom.startswith("~/"):
        return Path.home() / custom[2:]
    return Path(custom).expanduser()


def prompts_path(base: Path | None = None) -> Path:
    return (base or data_dir()) / PROMPTS_FILE


def auto_backup_path(base: Path | None = None) -> Path:
    return (base or data_dir()) / AUTO_BACKUP_FILE


def lock_dir(path: Path) -> Path:
    return path.parent / LOCK_DIR_NAME


def ensure_data_dir(base: Path | None = None) -> Path:
    root = base or data_dir()
    root.mkdir(parents=True, mode=0o700, exist_ok=True)
    try:
        os.chmod(root, 0o700)
    except OSError:
        pass
    return root


@contextmanager
def file_lock(path: Path) -> Iterator[None]:
    """Exclusive mkdir lock with PID+token ownership (desklet / CLI peers)."""
    lockdir = lock_dir(path)
    ensure_data_dir(path.parent)
    token = uuid.uuid4().hex
    deadline = time.time() + LOCK_WAIT_SECONDS
    while True:
        try:
            lockdir.mkdir(mode=0o700)
        except FileExistsError:
            if time.time() >= deadline:
                if _try_steal_lock(lockdir, LOCK_STALE_SECONDS):
                    continue
                raise VaultLockedError("could not lock prompts store")
            time.sleep(0.025)
            continue
        try:
            _write_lock_owner(lockdir, token)
            break
        except Exception:
            # mkdir succeeded but owner write failed — drop the empty lockdir.
            try:
                shutil.rmtree(lockdir)
            except OSError:
                pass
            raise
    try:
        yield
    finally:
        _release_lock(lockdir, token)


def _pid_is_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        # Process exists but we cannot signal it — treat as alive.
        return True
    except OSError:
        return False
    return True


def _write_lock_owner(lockdir: Path, token: str) -> None:
    owner = lockdir / LOCK_OWNER_FILE
    payload = f"prompt-vault-lock 1\npid={os.getpid()}\ntoken={token}\n"
    fd, tmp = tempfile.mkstemp(prefix="owner.", dir=str(lockdir))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, owner)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _read_lock_owner(lockdir: Path) -> tuple[int | None, str | None]:
    owner = lockdir / LOCK_OWNER_FILE
    try:
        text = owner.read_text(encoding="utf-8")
    except OSError:
        return None, None
    pid: int | None = None
    token: str | None = None
    for line in text.splitlines():
        if line.startswith("pid="):
            try:
                pid = int(line[4:].strip())
            except ValueError:
                pid = None
        elif line.startswith("token="):
            token = line[6:].strip() or None
    return pid, token


def _try_steal_lock(lockdir: Path, stale_seconds: float) -> bool:
    """Reclaim lockdir only if owner is dead, or legacy+stale empty lock."""
    pid, _token = _read_lock_owner(lockdir)
    if pid is not None and _pid_is_alive(pid):
        return False
    try:
        age = time.time() - lockdir.stat().st_mtime
    except OSError:
        age = float("nan")
    # Owned by a dead PID → reclaim immediately after wait.
    # Legacy empty lockdirs (no owner file) → age-based steal only.
    if pid is None and not _should_steal_stale_lock(age, stale_seconds):
        return False
    try:
        shutil.rmtree(lockdir)
    except OSError:
        return False
    return not lockdir.exists()


def _release_lock(lockdir: Path, token: str) -> None:
    """Drop our lock only. Never delete a peer's lockdir after a steal."""
    _pid, current = _read_lock_owner(lockdir)
    if current is not None and current != token:
        return
    if current is None and (lockdir / LOCK_OWNER_FILE).exists():
        return
    releasing = lockdir.with_name(f"{lockdir.name}.release.{token[:12]}")
    try:
        lockdir.rename(releasing)
    except OSError:
        return
    try:
        shutil.rmtree(releasing)
    except OSError:
        pass


def _should_steal_stale_lock(age_seconds: float, threshold: float) -> bool:
    """Match pv_core.shouldStealStaleLock — unknown ages never steal."""
    try:
        age = float(age_seconds)
        thr = float(threshold)
    except (TypeError, ValueError):
        return False
    if age != age or thr != thr:  # NaN
        return False
    if age < 0 or thr < 0:
        return False
    return age > thr


def _clamp(s: Any, max_len: int) -> str:
    text = "" if s is None else str(s)
    return text if len(text) <= max_len else text[:max_len]


def _as_count(raw: Any) -> int:
    try:
        n = int(raw)
    except (TypeError, ValueError):
        return 0
    return max(0, n)


def normalize_slot(raw: Any) -> int:
    try:
        n = int(raw)
    except (TypeError, ValueError):
        return 0
    return n if 1 <= n <= 9 else 0


def normalize_tags(raw: Any) -> list[str]:
    if isinstance(raw, list):
        parts = [str(x) for x in raw]
    else:
        parts = re.split(r"[,;\n]+", str(raw or ""))
    out: list[str] = []
    seen: set[str] = set()
    for part in parts:
        tag = _clamp(part.strip(), LIMITS["tag"])
        if not tag:
            continue
        key = tag.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(tag)
        if len(out) >= LIMITS["tagsCount"]:
            break
    return out


def is_safe_prompt_id(pid: Any) -> bool:
    if not isinstance(pid, str) or not pid or len(pid) > 80:
        return False
    return re.search(r"[\x00-\x1f\x7f/\\]", pid) is None


def sanitize_prompt(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    title = _clamp(raw.get("title"), LIMITS["title"]).strip()
    content = _clamp(raw.get("content"), LIMITS["content"])
    if not title and not content.strip():
        return None
    if not title:
        title = "Untitled"
    pid = raw.get("id")
    if not is_safe_prompt_id(pid):
        pid = str(uuid.uuid4())
    archived = bool(raw.get("archived"))
    # Archived prompts are hidden and must not keep a global hotkey slot.
    hotkey_slot = 0 if archived else normalize_slot(raw.get("hotkeySlot"))
    return {
        "id": pid,
        "title": title,
        "category": _clamp(raw.get("category") or "General", LIMITS["category"]).strip()
        or "General",
        "content": content,
        "tags": normalize_tags(raw.get("tags")),
        "notes": _clamp(raw.get("notes"), LIMITS["notes"]),
        "favorite": bool(raw.get("favorite")),
        "archived": archived,
        "hotkeySlot": hotkey_slot,
        "createdAt": raw.get("createdAt") if isinstance(raw.get("createdAt"), str) else iso_now(),
        "updatedAt": raw.get("updatedAt") if isinstance(raw.get("updatedAt"), str) else iso_now(),
        "lastUsedAt": raw.get("lastUsedAt") if isinstance(raw.get("lastUsedAt"), str) else None,
        "useCount": _as_count(raw.get("useCount")),
    }


def parse_payload(payload: Any) -> list[dict[str, Any]]:
    if isinstance(payload, dict) and isinstance(payload.get("prompts"), list):
        raw_list = payload["prompts"]
    elif isinstance(payload, list):
        raw_list = payload
    else:
        raise VaultError("prompts file has an unexpected format")
    out: list[dict[str, Any]] = []
    for item in raw_list:
        clean = sanitize_prompt(item)
        if clean:
            out.append(clean)
        if len(out) >= MAX_PROMPTS:
            break
    # Unique hotkey slots — first wins (stable order)
    seen_slots: set[int] = set()
    for p in out:
        slot = normalize_slot(p.get("hotkeySlot"))
        if slot and slot in seen_slots:
            p["hotkeySlot"] = 0
        elif slot:
            seen_slots.add(slot)
            p["hotkeySlot"] = slot
    return out


def envelope(prompts: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "version": DATA_VERSION,
        "exportedAt": iso_now(),
        "prompts": prompts,
    }


def reject_huge(path: Path) -> None:
    if path.is_file() and path.stat().st_size > MAX_STORE_BYTES:
        raise VaultError("prompts file is too large")


def _quarantine_corrupt(path: Path) -> Path:
    stamp = iso_now().replace(":", "").replace("+", "")
    dest = path.with_name(f"prompts.corrupt-{stamp}.json")
    n = 0
    while dest.exists():
        n += 1
        dest = path.with_name(f"prompts.corrupt-{stamp}-{n}.json")
    try:
        path.replace(dest)
        try:
            os.chmod(dest, 0o600)
        except OSError:
            pass
    except OSError as exc:
        raise VaultError(f"prompts store is corrupt and could not be quarantined: {exc}") from exc
    return dest


def _read_unlocked(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    reject_huge(path)
    try:
        with path.open("r", encoding="utf-8") as fh:
            fcntl.flock(fh.fileno(), fcntl.LOCK_SH)
            try:
                payload = json.load(fh)
            finally:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
    except json.JSONDecodeError:
        quarantined = _quarantine_corrupt(path)
        raise VaultError(
            f"prompts store was corrupt and moved aside ({quarantined.name}). "
            "Restore from prompts.auto-backup.json or Import."
        )
    return parse_payload(payload)


def _rolling_backup_unlocked(path: Path) -> None:
    """Copy live vault to prompts.auto-backup.json (desklet parity)."""
    if not path.is_file():
        return
    backup = auto_backup_path(path.parent)
    try:
        shutil.copy2(path, backup)
        os.chmod(backup, 0o600)
    except OSError:
        # Backup is best-effort; never block a successful save on backup copy.
        pass


def _write_unlocked(path: Path, prompts: list[dict[str, Any]]) -> None:
    if len(prompts) > MAX_PROMPTS:
        raise VaultError("too many prompts")
    ensure_data_dir(path.parent)
    _rolling_backup_unlocked(path)
    data = envelope(prompts)
    raw = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    if len(raw.encode("utf-8")) > MAX_STORE_BYTES:
        raise VaultError("prompts payload is too large")
    fd, tmp = tempfile.mkstemp(prefix="prompts.", suffix=".json", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
            fh.write(raw)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def load_prompts(base: Path | None = None) -> list[dict[str, Any]]:
    path = prompts_path(base)
    with file_lock(path):
        if not path.is_file():
            return []
        return _read_unlocked(path)


def save_prompts(prompts: list[dict[str, Any]], base: Path | None = None) -> list[dict[str, Any]]:
    """Write ``prompts`` under lock, preserving fresher useCount from disk.

    Prefer ``mutate_prompts`` for edits so concurrent field changes are not lost.
    """
    path = prompts_path(base)

    def mutator(disk: list[dict[str, Any]]) -> list[dict[str, Any]]:
        by_id = {p["id"]: p for p in disk if p.get("id")}
        out = [dict(p) for p in prompts]
        seen = set()
        for p in out:
            seen.add(p.get("id"))
            d = by_id.get(p["id"])
            if not d:
                continue
            disk_count = _as_count(d.get("useCount"))
            mem_count = _as_count(p.get("useCount"))
            if disk_count > mem_count:
                p["useCount"] = disk_count
                if d.get("lastUsedAt"):
                    p["lastUsedAt"] = d["lastUsedAt"]
        # entries that exist only on disk (external additions) must survive —
        # a wholesale write must never clobber them.
        for d in disk:
            if d.get("id") and d["id"] not in seen:
                out.append(dict(d))
        return out

    return mutate_prompts(mutator, base=base)


def mutate_prompts(
    mutator: Callable[[list[dict[str, Any]]], list[dict[str, Any]]],
    base: Path | None = None,
) -> list[dict[str, Any]]:
    """Exclusive reload → transform → backup → write. Returns the new list."""
    path = prompts_path(base)
    with file_lock(path):
        disk = _read_unlocked(path)
        next_list = mutator(disk)
        if not isinstance(next_list, list):
            raise VaultError("mutator must return a list")
        if len(next_list) > MAX_PROMPTS:
            raise VaultError(
                f"Vault is full (max {MAX_PROMPTS} prompts). Delete some first."
            )
        # Re-sanitize + re-enforce slot uniqueness after caller edits.
        next_list = parse_payload(envelope(next_list))
        if len(next_list) > MAX_PROMPTS:
            raise VaultError(
                f"Vault is full (max {MAX_PROMPTS} prompts). Delete some first."
            )
        _write_unlocked(path, next_list)
        return next_list


SORT_MODES = frozenset({"recent", "title", "category", "uses"})


def normalize_sort_mode(raw: Any) -> str:
    mode = str(raw or "recent").strip().lower()
    return mode if mode in SORT_MODES else "recent"


def filter_prompts(
    prompts: list[dict[str, Any]],
    query: str = "",
    favorites_only: bool = False,
    category: str = "",
    sort_mode: str = "recent",
    archived_only: bool = False,
) -> list[dict[str, Any]]:
    q = (query or "").strip().lower()
    mode = normalize_sort_mode(sort_mode)
    out: list[dict[str, Any]] = []
    for p in prompts:
        is_archived = bool(p.get("archived"))
        if archived_only:
            if not is_archived:
                continue
        else:
            if is_archived:
                continue
        if favorites_only and not p.get("favorite"):
            continue
        if category and category != "all" and (p.get("category") or "") != category:
            continue
        if q:
            blob = " ".join(
                [
                    str(p.get("title") or ""),
                    str(p.get("category") or ""),
                    str(p.get("notes") or ""),
                    str(p.get("content") or ""),
                    " ".join(p.get("tags") or []),
                ]
            ).lower()
            if q not in blob:
                continue
        out.append(p)

    def title_key(p: dict[str, Any]) -> str:
        return str(p.get("title") or "").lower()

    def recent_key(p: dict[str, Any]) -> str:
        return str(p.get("lastUsedAt") or p.get("updatedAt") or p.get("createdAt") or "")

    # Stable multi-pass sort — matches pv_core.filterAndSortPrompts.
    if mode == "title":
        out.sort(key=title_key)
    elif mode == "category":
        out.sort(key=title_key)
        out.sort(key=lambda p: str(p.get("category") or "").lower())
    elif mode == "uses":
        out.sort(key=title_key)
        out.sort(key=lambda p: _as_count(p.get("useCount")), reverse=True)
    else:
        out.sort(key=title_key)
        out.sort(key=recent_key, reverse=True)
    # Favorites always first.
    out.sort(key=lambda p: 0 if p.get("favorite") else 1)
    return out


def list_categories(
    prompts: list[dict[str, Any]], *, include_archived: bool = False
) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for p in prompts:
        if not include_archived and p.get("archived"):
            continue
        cat = (p.get("category") or "").strip()
        if not cat or cat.lower() in seen:
            continue
        seen.add(cat.lower())
        out.append(cat)
    out.sort(key=str.lower)
    return out


def upsert_prompt(
    prompts: list[dict[str, Any]],
    existing_id: str | None,
    values: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    now = iso_now()
    slot = normalize_slot(values.get("hotkeySlot"))
    cleaned = sanitize_prompt(
        {
            **values,
            "id": existing_id or str(uuid.uuid4()),
            "hotkeySlot": slot,
            "updatedAt": now,
            "createdAt": values.get("createdAt") or now,
        }
    )
    if not cleaned:
        raise VaultError("title and prompt text are required")
    # sanitize_prompt already clears slot for archived prompts; honor that.
    slot = normalize_slot(cleaned.get("hotkeySlot"))
    if slot:
        for p in prompts:
            if p.get("id") != cleaned["id"] and normalize_slot(p.get("hotkeySlot")) == slot:
                p["hotkeySlot"] = 0
    prior = next((p for p in prompts if p.get("id") == cleaned["id"]), None)
    if prior is None and len(prompts) >= MAX_PROMPTS:
        raise VaultError(
            f"Vault is full (max {MAX_PROMPTS} prompts). Delete some first."
        )
    next_list = [p for p in prompts if p.get("id") != cleaned["id"]]
    if prior is not None:
        cleaned["useCount"] = _as_count(prior.get("useCount"))
        cleaned["lastUsedAt"] = prior.get("lastUsedAt")
        cleaned["createdAt"] = prior.get("createdAt") or cleaned["createdAt"]
        cleaned["favorite"] = bool(values.get("favorite", prior.get("favorite")))
        # Preserve archived unless the caller explicitly set it.
        if "archived" not in values:
            cleaned["archived"] = bool(prior.get("archived"))
            if cleaned["archived"]:
                cleaned["hotkeySlot"] = 0
    next_list.append(cleaned)
    return next_list, cleaned


def delete_prompt(prompts: list[dict[str, Any]], prompt_id: str) -> list[dict[str, Any]]:
    return [p for p in prompts if p.get("id") != prompt_id]


def toggle_favorite(prompts: list[dict[str, Any]], prompt_id: str) -> list[dict[str, Any]]:
    out = []
    for p in prompts:
        q = dict(p)
        if q.get("id") == prompt_id:
            q["favorite"] = not bool(q.get("favorite"))
            q["updatedAt"] = iso_now()
        out.append(q)
    return out


def set_archived(
    prompts: list[dict[str, Any]], prompt_id: str, archived: bool
) -> list[dict[str, Any]]:
    now = iso_now()
    out = []
    for p in prompts:
        q = dict(p)
        if q.get("id") == prompt_id:
            q["archived"] = bool(archived)
            q["updatedAt"] = now
            if q["archived"]:
                # Superseded prompts should not remain on global paste keys.
                q["hotkeySlot"] = 0
        out.append(q)
    return out


def bump_usage(prompts: list[dict[str, Any]], prompt_id: str) -> list[dict[str, Any]]:
    now = iso_now()
    out = []
    for p in prompts:
        q = dict(p)
        if q.get("id") == prompt_id:
            q["useCount"] = _as_count(q.get("useCount")) + 1
            q["lastUsedAt"] = now
        out.append(q)
    return out


def merge_prompts(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
    *,
    replace: bool = False,
) -> list[dict[str, Any]]:
    if replace:
        if len(incoming) > MAX_PROMPTS:
            raise VaultError(
                f"Import has too many prompts (max {MAX_PROMPTS})."
            )
        return list(incoming)
    by_id: dict[str, dict[str, Any]] = {}
    for p in existing:
        if is_safe_prompt_id(p.get("id")):
            by_id[p["id"]] = p
    for p in incoming:
        if is_safe_prompt_id(p.get("id")):
            by_id[p["id"]] = p
    merged = list(by_id.values())
    if len(merged) > MAX_PROMPTS:
        raise VaultError(
            f"Merge would exceed {MAX_PROMPTS} prompts. Delete some first."
        )
    return merged


def load_import_file(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        raise VaultError("import file not found")
    reject_huge(path)
    # Refuse path tricks / non-regular files
    if path.is_symlink():
        # Symlinks are OK if the target is a regular file under size limit —
        # re-check after resolve.
        resolved = path.resolve()
        if not resolved.is_file():
            raise VaultError("import path is not a regular file")
        reject_huge(resolved)
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise VaultError(f"import JSON is invalid: {exc}") from exc
    return parse_payload(payload)


def export_copy(dest: Path, base: Path | None = None) -> Path:
    """Write a dated backup copy under lock (live vault → dest)."""
    path = prompts_path(base)
    with file_lock(path):
        prompts = _read_unlocked(path)
        dest.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        raw = json.dumps(envelope(prompts), indent=2, ensure_ascii=False) + "\n"
        fd, tmp = tempfile.mkstemp(prefix="export.", suffix=".json", dir=dest.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(raw)
                fh.flush()
                os.fsync(fh.fileno())
            os.chmod(tmp, 0o600)
            os.replace(tmp, dest)
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
    return dest
