#!/usr/bin/env python3
# Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Detect / install Prompt Vault paste-key shortcuts (Cinnamon custom keys)."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

COMBO_LABEL = "Super+Ctrl+1–9"
SCHEMA_PARENT = "org.cinnamon.desktop.keybindings"
SCHEMA_CHILD = "org.cinnamon.desktop.keybindings.custom-keybinding"
BASE_PATH = "/org/cinnamon/desktop/keybindings/custom-keybindings/"


def hotkey_bin() -> Path:
    env = os.environ.get("PROMPT_VAULT_HOTKEY_CMD", "").strip()
    if env:
        return Path(env).expanduser()
    local = Path.home() / ".local" / "bin" / "prompt-vault-hotkey"
    if local.is_file():
        return local
    which = shutil.which("prompt-vault-hotkey")
    return Path(which) if which else local


def setup_bin() -> Path:
    local = Path.home() / ".local" / "bin" / "prompt-vault-setup-shortcuts"
    if local.is_file():
        return local
    # Dev tree: sibling of this file → ../bin/
    sibling = Path(__file__).resolve().parents[1] / "bin" / "prompt-vault-setup-shortcuts"
    if sibling.is_file():
        return sibling
    which = shutil.which("prompt-vault-setup-shortcuts")
    return Path(which) if which else local


def _schema_available() -> bool:
    try:
        Gio = _gio_settings()
        Gio.Settings.new(SCHEMA_PARENT)
        return True
    except Exception:  # noqa: BLE001
        return False


def is_cinnamon_session() -> bool:
    blob = " ".join(
        [
            os.environ.get("XDG_CURRENT_DESKTOP", ""),
            os.environ.get("DESKTOP_SESSION", ""),
            os.environ.get("GDMSESSION", ""),
            os.environ.get("XDG_SESSION_DESKTOP", ""),
        ]
    ).lower()
    if "cinnamon" in blob:
        return True
    # Empty/odd session vars but Cinnamon schemas present (common in nested shells).
    return _schema_available() and "gnome" not in blob and "kde" not in blob


def _gio_settings():
    from gi.repository import Gio  # type: ignore

    return Gio


def _slot_ids() -> list[str]:
    return [f"prompt-vault-slot{n}" for n in range(1, 10)]


def _read_registered() -> tuple[bool, str]:
    """Return (all_nine_present_with_sane_command, detail)."""
    try:
        Gio = _gio_settings()
    except Exception as exc:  # noqa: BLE001
        return False, f"gsettings unavailable: {exc}"
    try:
        kb = Gio.Settings.new(SCHEMA_PARENT)
    except Exception as exc:  # noqa: BLE001
        return False, f"not a Cinnamon desktop: {exc}"
    ids = set(kb.get_strv("custom-list"))
    hotkey = str(hotkey_bin())
    missing: list[str] = []
    for ident in _slot_ids():
        if ident not in ids:
            missing.append(ident)
            continue
        settings = Gio.Settings.new_with_path(SCHEMA_CHILD, f"{BASE_PATH}{ident}/")
        cmd = settings.get_string("command") or ""
        binding = settings.get_strv("binding") or []
        if "prompt-vault-hotkey" not in cmd and hotkey not in cmd:
            missing.append(ident + ":bad-cmd")
        if not binding:
            missing.append(ident + ":no-binding")
    if missing:
        return False, "incomplete: " + ", ".join(missing[:4])
    return True, "ready"


def status() -> dict[str, Any]:
    schema_ok = _schema_available()
    cinnamon = is_cinnamon_session()
    setup = setup_bin()
    hotkey = hotkey_bin()
    helpers_ok = setup.is_file() and os.access(setup, os.X_OK) and hotkey.is_file()
    ready = False
    detail = ""
    can_install = schema_ok and helpers_ok
    if can_install:
        ready, detail = _read_registered()
    elif not schema_ok:
        detail = "needs Linux Mint / Cinnamon"
    elif not helpers_ok:
        detail = "helpers missing — run ./install.sh"
    return {
        "cinnamon": cinnamon or schema_ok,
        "helpersOk": helpers_ok,
        "ready": ready,
        "canInstall": can_install,
        "combo": COMBO_LABEL,
        "detail": detail,
        "setupPath": str(setup),
        "hotkeyPath": str(hotkey),
    }


def ensure(data_dir: Path | None = None) -> dict[str, Any]:
    """Idempotently register paste keys. Safe to call on every app launch."""
    st = status()
    if st["ready"]:
        return {
            **st,
            "changed": False,
            "ok": True,
            "message": f"Paste keys are on. Click a text field, then press {COMBO_LABEL}.",
        }
    if not st["canInstall"]:
        if not _schema_available():
            msg = (
                "Paste keys need Linux Mint with the Cinnamon desktop. "
                "You’re on a different desktop right now."
            )
        else:
            msg = "Almost there — run ./install.sh once, then open Prompt Vault again."
        return {
            **st,
            "changed": False,
            "ok": False,
            "message": msg,
        }
    setup = setup_bin()
    env = os.environ.copy()
    if data_dir is not None:
        env["PROMPT_VAULT_DATA_DIR"] = str(data_dir)
    try:
        subprocess.run(
            [str(setup)],
            check=True,
            env=env,
            timeout=60,
            capture_output=True,
            text=True,
        )
    except subprocess.CalledProcessError as exc:
        err = (exc.stderr or exc.stdout or str(exc)).strip()
        return {
            **st,
            "changed": False,
            "ok": False,
            "message": f"Could not turn on paste keys. {err[:200]}",
        }
    except subprocess.TimeoutExpired:
        return {
            **st,
            "changed": False,
            "ok": False,
            "message": "Turning on paste keys timed out. Try again.",
        }
    st2 = status()
    if not st2["ready"]:
        return {
            **st2,
            "changed": True,
            "ok": False,
            "message": "Setup ran, but Cinnamon did not keep the keys. Open Settings → Keyboard → Shortcuts.",
        }
    return {
        **st2,
        "changed": True,
        "ok": True,
        "message": (
            f"Paste keys ready. Click any text box, then press {COMBO_LABEL} "
            "— works even when this window is closed."
        ),
    }
