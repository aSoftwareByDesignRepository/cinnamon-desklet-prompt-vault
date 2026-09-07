#!/usr/bin/env python3
# Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Prompt Vault — Bachus-simple standalone GTK app.

Design rules (non-negotiable):
- Primary actions are ALWAYS visible — never behind More / Menu.
- One job per screen region; giant targets; unmistakable feedback.
- Edit form: type the prompt first; name is optional (auto-filled).
- Filters: All | Favorites only. Search covers categories/tags/text.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
from gi.repository import Gdk, Gio, GLib, Gtk, Pango

APP_DIR = Path(__file__).resolve().parent
REPO_ROOT = APP_DIR.parent
sys.path.insert(0, str(APP_DIR))

import vault  # noqa: E402

APP_ID = "de.software-by-design.prompt-vault"
MIN_TARGET = 48

CSS_DARK = """
window, dialog, messagedialog { background: #0e1014; color: #f5f7fb; }
headerbar {
  background: #151820; color: #f5f7fb;
  border-bottom: 1px solid rgba(255,255,255,0.12);
  min-height: 56px; padding: 6px 10px;
}
headerbar label { color: #f5f7fb; font-weight: 700; font-size: 1.15em; }
headerbar button { color: #f5f7fb; min-height: 48px; min-width: 48px; padding: 10px 18px; border-radius: 12px; }

.status-bar {
  background: #151820; border-top: 1px solid rgba(255,255,255,0.10);
  padding: 12px 16px; color: #e2e6ef; font-size: 1.05em;
}
.status-bar.error { color: #ff8a9a; font-weight: 700; }
.status-bar.ok { color: #6ef0bf; font-weight: 700; }

.footer-bar {
  background: #151820; border-top: 1px solid rgba(255,255,255,0.10);
  padding: 10px 12px;
}

entry, searchentry {
  background: #1a1d27; color: #f5f7fb;
  border: 1px solid rgba(255,255,255,0.18); border-radius: 12px;
  padding: 14px 16px; min-height: 52px; font-size: 1.1em; caret-color: #ffe08a;
}
entry:focus, searchentry:focus {
  border-color: #ffe08a; box-shadow: 0 0 0 3px rgba(255,224,138,0.35);
}
textview, textview text { background: #1a1d27; color: #f5f7fb; caret-color: #ffe08a; font-size: 1.08em; }
.frame-field {
  border: 1px solid rgba(255,255,255,0.18); border-radius: 12px; background: #1a1d27;
}

.chip {
  padding: 12px 20px; border-radius: 12px; margin: 2px 4px;
  background: #222632; color: #f5f7fb; border: 1px solid rgba(255,255,255,0.18);
  font-weight: 700; font-size: 1.05em; min-height: 48px;
}
.chip:hover { background: #2a2f3d; }
.chip-active { background: #6ef0bf; color: #041810; border-color: #6ef0bf; }
.chip-active:hover { background: #8ff5cf; }

list { background: transparent; }
.prompt-row {
  padding: 14px 14px; border-radius: 16px; margin: 6px 2px;
  background: #1a1d27; border: 1px solid rgba(255,255,255,0.10);
}
.prompt-row:hover { background: #222632; border-color: rgba(110,240,191,0.35); }
.prompt-title { font-weight: 800; font-size: 1.25em; color: #f5f7fb; }
.prompt-meta { color: #c2c8d6; font-size: 0.95em; }
.prompt-preview { color: #a8b0c2; font-size: 0.95em; }
.slot-badge {
  background: rgba(110,240,191,0.16); color: #6ef0bf;
  border: 1px solid rgba(110,240,191,0.35); border-radius: 10px;
  padding: 6px 10px; font-weight: 800; font-size: 0.9em;
}
.fav-mark { color: #f0c078; font-weight: 800; font-size: 1.3em; }

button {
  min-height: 48px; min-width: 48px; padding: 10px 16px;
  border-radius: 12px; font-weight: 700; font-size: 1.0em;
}
button.suggested-action {
  background: #6ef0bf; color: #041810; border: none; font-weight: 800;
}
button.suggested-action:hover { background: #8ff5cf; }
button.row-copy {
  background: #6ef0bf; color: #041810; border: none;
  font-weight: 800; font-size: 1.15em; min-height: 56px; min-width: 110px;
}
button.row-edit, button.row-fav, button.row-del, button.footer-btn {
  background: #222632; color: #f5f7fb; border: 1px solid rgba(255,255,255,0.16);
}
button.row-del { color: #ff8a9a; }
button.destructive-action { color: #ff8a9a; }
button.fav-on { background: rgba(240,192,120,0.22); color: #f0c078; border-color: #f0c078; }

.field-label { font-size: 0.85em; font-weight: 700; color: #c2c8d6; letter-spacing: 0.04em; }
.hint { color: #a8b0c2; font-size: 0.95em; }
.empty-hint { color: #c2c8d6; font-size: 1.2em; padding: 20px; }
.empty-box { padding: 36px 20px; }

*:focus { outline: none; }
button:focus, button:focus-visible, entry:focus, searchentry:focus, radiobutton:focus {
  outline: 3px solid #ffe08a; outline-offset: 3px;
}
"""

CSS_LIGHT = """
window, dialog, messagedialog { background: #f4f6fa; color: #12141a; }
headerbar { background: #ffffff; color: #12141a; border-bottom: 1px solid rgba(0,0,0,0.12); }
headerbar label { color: #12141a; }
headerbar button { color: #12141a; }
.status-bar { background: #ffffff; border-top: 1px solid rgba(0,0,0,0.10); color: #1a1d27; }
.status-bar.error { color: #b00020; font-weight: 700; }
.status-bar.ok { color: #0b6b4a; font-weight: 700; }
.footer-bar { background: #ffffff; border-top: 1px solid rgba(0,0,0,0.10); }
entry, searchentry {
  background: #ffffff; color: #12141a; border: 1px solid rgba(0,0,0,0.22); caret-color: #0b5cab;
}
textview, textview text { background: #ffffff; color: #12141a; }
.frame-field { border: 1px solid rgba(0,0,0,0.22); background: #ffffff; }
.chip { background: #e8ecf4; color: #12141a; border: 1px solid rgba(0,0,0,0.18); }
.chip-active { background: #0b6b4a; color: #ffffff; border-color: #0b6b4a; }
.prompt-row { background: #ffffff; border: 1px solid rgba(0,0,0,0.12); }
.prompt-row:hover { background: #eef2f8; }
.prompt-title { color: #12141a; }
.prompt-meta { color: #3d4454; }
.prompt-preview { color: #4a5263; }
.slot-badge { background: rgba(11,107,74,0.12); color: #0b6b4a; border-color: rgba(11,107,74,0.35); }
.fav-mark { color: #8a5a00; }
button.suggested-action, button.row-copy { background: #0b6b4a; color: #ffffff; }
button.row-edit, button.row-fav, button.row-del, button.footer-btn {
  background: #e8ecf4; color: #12141a; border: 1px solid rgba(0,0,0,0.14);
}
button.row-del { color: #b00020; }
button.fav-on { background: rgba(138,90,0,0.15); color: #8a5a00; border-color: #8a5a00; }
.field-label { color: #3d4454; }
.hint, .empty-hint { color: #3d4454; }
button:focus, button:focus-visible, entry:focus, searchentry:focus {
  outline: 3px solid #0b5cab; outline-offset: 3px;
}
"""


def _which(name: str) -> str | None:
    from shutil import which

    return which(name)


def _bin(name: str) -> Path:
    local = Path.home() / ".local" / "bin" / name
    if local.is_file():
        return local
    return REPO_ROOT / "bin" / name


def _a11y_name(widget: Gtk.Widget, name: str) -> None:
    try:
        widget.get_accessible().set_name(name)
        widget.set_tooltip_text(name)
    except Exception:  # noqa: BLE001
        pass


def auto_title_from_content(content: str, fallback: str = "Untitled") -> str:
    """Forgiving default name: first non-empty line, trimmed."""
    for line in (content or "").splitlines():
        text = line.strip()
        if text:
            return text[:80] if len(text) <= 80 else text[:79] + "…"
    return fallback


def copy_text(text: str) -> None:
    clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
    clipboard.set_text(text, -1)
    clipboard.store()
    primary = Gtk.Clipboard.get(Gdk.SELECTION_PRIMARY)
    primary.set_text(text, -1)
    primary.store()


def collect_a11y_names(widget: Gtk.Widget) -> list[str]:
    """Walk ATK tree; used by accessibility audits."""
    names: list[str] = []

    def walk(node) -> None:
        try:
            name = node.get_name() or ""
        except Exception:  # noqa: BLE001
            name = ""
        if name.strip():
            names.append(name.strip())
        try:
            n = node.get_n_accessible_children()
        except Exception:  # noqa: BLE001
            return
        for i in range(n):
            try:
                child = node.ref_accessible_child(i)
            except Exception:  # noqa: BLE001
                continue
            if child is not None:
                walk(child)

    walk(widget.get_accessible())
    return names


def assert_no_hidden_primary_menus(root: Gtk.Widget) -> list[str]:
    """Fail if primary actions are only reachable via More/Menu popups."""
    problems: list[str] = []
    forbidden = re.compile(r"^(more|menu)$", re.I)

    def walk(w: Gtk.Widget) -> None:
        if isinstance(w, Gtk.MenuButton):
            label = (w.get_label() or "").strip()
            name = ""
            try:
                name = w.get_accessible().get_name() or ""
            except Exception:  # noqa: BLE001
                pass
            if forbidden.match(label) or forbidden.match(name.strip()):
                problems.append(f"Hidden primary menu: label={label!r} name={name!r}")
        if isinstance(w, Gtk.Container):
            for child in w.get_children():
                walk(child)

    walk(root)
    return problems


class EditDialog(Gtk.Dialog):
    """Minimal editor: write the prompt, optional name, optional shortcut."""

    def __init__(self, parent: Gtk.Window, prompt: dict | None = None):
        is_edit = prompt is not None
        super().__init__(
            title="Change prompt" if is_edit else "New prompt",
            transient_for=parent,
            modal=True,
        )
        self.set_default_size(720, 640)
        self.set_resizable(True)
        self.add_button("Cancel", Gtk.ResponseType.CANCEL)
        save_btn = self.add_button("Save", Gtk.ResponseType.OK)
        save_btn.get_style_context().add_class("suggested-action")
        self.set_default_response(Gtk.ResponseType.OK)
        self._prompt = prompt or {}
        self._slot = vault.normalize_slot(self._prompt.get("hotkeySlot"))
        self._error = Gtk.Label(xalign=0)
        self._error.get_style_context().add_class("status-bar")
        self._error.get_style_context().add_class("error")
        self._error.set_no_show_all(True)
        self._error.hide()

        box = self.get_content_area()
        box.set_spacing(10)
        box.set_border_width(18)

        hint = Gtk.Label(
            label="Write your prompt. A name is filled in for you if you leave it blank.",
            xalign=0,
        )
        hint.set_line_wrap(True)
        hint.get_style_context().add_class("hint")
        box.pack_start(hint, False, False, 0)

        lab = Gtk.Label(label="Your prompt", xalign=0)
        lab.get_style_context().add_class("field-label")
        box.pack_start(lab, False, False, 0)

        frame = Gtk.Frame()
        frame.get_style_context().add_class("frame-field")
        frame.set_shadow_type(Gtk.ShadowType.NONE)
        text_scroll = Gtk.ScrolledWindow()
        text_scroll.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        text_scroll.set_min_content_height(260)
        text_scroll.set_vexpand(True)
        self.content_view = Gtk.TextView()
        self.content_view.set_wrap_mode(Gtk.WrapMode.WORD_CHAR)
        self.content_view.set_accepts_tab(False)
        self.content_view.set_left_margin(12)
        self.content_view.set_right_margin(12)
        self.content_view.set_top_margin(10)
        self.content_view.set_bottom_margin(10)
        self.content_view.get_buffer().set_text(self._prompt.get("content") or "")
        text_scroll.add(self.content_view)
        frame.add(text_scroll)
        box.pack_start(frame, True, True, 0)
        _a11y_name(self.content_view, "Your prompt")

        lab2 = Gtk.Label(label="Name (optional)", xalign=0)
        lab2.get_style_context().add_class("field-label")
        box.pack_start(lab2, False, False, 0)
        self.title_entry = Gtk.Entry()
        self.title_entry.set_placeholder_text("Leave blank to use the first line")
        self.title_entry.set_text(self._prompt.get("title") or "")
        self.title_entry.set_activates_default(True)
        _a11y_name(self.title_entry, "Name")
        box.pack_start(self.title_entry, False, False, 0)

        lab3 = Gtk.Label(label="Quick paste key (optional)", xalign=0)
        lab3.get_style_context().add_class("field-label")
        box.pack_start(lab3, False, False, 0)
        key_hint = Gtk.Label(
            label="Super+Ctrl+number pastes this even when the app is closed.",
            xalign=0,
        )
        key_hint.set_line_wrap(True)
        key_hint.get_style_context().add_class("hint")
        box.pack_start(key_hint, False, False, 0)

        slot_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=6)
        self._slot_group: Gtk.RadioButton | None = None
        self._slot_buttons: dict[int, Gtk.RadioButton] = {}
        for value, label in [(0, "Off")] + [(i, str(i)) for i in range(1, 10)]:
            if self._slot_group is None:
                btn = Gtk.RadioButton.new_with_label(None, label)
                self._slot_group = btn
            else:
                btn = Gtk.RadioButton.new_with_label_from_widget(self._slot_group, label)
            btn.set_mode(False)
            btn.set_size_request(MIN_TARGET, MIN_TARGET)
            btn.get_style_context().add_class("chip")
            btn.connect("toggled", self._on_slot_toggled, value)
            if value == self._slot:
                btn.set_active(True)
                btn.get_style_context().add_class("chip-active")
            _a11y_name(btn, f"Paste key {label}")
            slot_box.pack_start(btn, False, False, 0)
            self._slot_buttons[value] = btn
        slot_scroll = Gtk.ScrolledWindow()
        slot_scroll.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.NEVER)
        slot_scroll.add(slot_box)
        box.pack_start(slot_scroll, False, False, 0)

        # Rare fields — one click away, not in the face.
        expander = Gtk.Expander(label="More options (category, tags, notes)")
        expander.set_resize_toplevel(True)
        extra = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        extra.set_margin_top(8)
        self.category_entry = self._extra_entry(
            extra, "Category", self._prompt.get("category") or "General"
        )
        self.tags_entry = self._extra_entry(
            extra, "Tags", ", ".join(self._prompt.get("tags") or [])
        )
        self.notes_entry = self._extra_entry(extra, "Notes", self._prompt.get("notes") or "")
        expander.add(extra)
        box.pack_start(expander, False, False, 0)
        box.pack_start(self._error, False, False, 0)

        self.show_all()
        self.content_view.grab_focus()

    def _extra_entry(self, parent: Gtk.Box, label: str, text: str) -> Gtk.Entry:
        lab = Gtk.Label(label=label, xalign=0)
        lab.get_style_context().add_class("field-label")
        parent.pack_start(lab, False, False, 0)
        entry = Gtk.Entry()
        entry.set_text(text)
        _a11y_name(entry, label)
        parent.pack_start(entry, False, False, 0)
        return entry

    def _on_slot_toggled(self, button: Gtk.RadioButton, value: int) -> None:
        if not button.get_active():
            return
        self._slot = value
        for btn in self._slot_buttons.values():
            if btn.get_active():
                btn.get_style_context().add_class("chip-active")
            else:
                btn.get_style_context().remove_class("chip-active")

    def _show_error(self, message: str) -> None:
        self._error.set_text(message)
        self._error.show()

    def run_validated(self) -> int:
        while True:
            response = super().run()
            if response != Gtk.ResponseType.OK:
                return response
            values = self.values()
            if not values["content"].strip():
                self._show_error("Type your prompt text first.")
                self.content_view.grab_focus()
                continue
            self._error.hide()
            return response

    def values(self) -> dict:
        buf = self.content_view.get_buffer()
        start, end = buf.get_bounds()
        content = buf.get_text(start, end, True)
        title = self.title_entry.get_text().strip() or auto_title_from_content(content)
        return {
            "title": title,
            "category": self.category_entry.get_text().strip() or "General",
            "tags": self.tags_entry.get_text(),
            "notes": self.notes_entry.get_text(),
            "content": content,
            "hotkeySlot": self._slot,
            "favorite": bool(self._prompt.get("favorite")),
            "createdAt": self._prompt.get("createdAt"),
        }


class PromptVaultApp(Gtk.Application):
    def __init__(self, application_id: str | None = None):
        super().__init__(
            application_id=application_id or APP_ID,
            flags=Gio.ApplicationFlags.FLAGS_NONE,
        )
        self.prompts: list[dict] = []
        self._filter_fav = False
        self._query = ""
        self._theme = "dark"
        self.window: Gtk.ApplicationWindow | None = None
        self.list_box: Gtk.ListBox | None = None
        self.status: Gtk.Label | None = None
        self.search: Gtk.SearchEntry | None = None
        self._chip_all: Gtk.Button | None = None
        self._chip_fav: Gtk.Button | None = None
        self._css_provider = Gtk.CssProvider()
        self._status_clear_id: int | None = None
        self.add_btn: Gtk.Button | None = None
        self.backup_btn: Gtk.Button | None = None
        self.import_btn: Gtk.Button | None = None
        self.shortcuts_btn: Gtk.Button | None = None
        self.theme_btn: Gtk.Button | None = None

    def do_startup(self):
        Gtk.Application.do_startup(self)
        self._apply_theme("dark")
        for name, accel, handler in (
            ("new", ["<Primary>n"], lambda *_: self._edit(None)),
            ("find", ["<Primary>f"], self._focus_search),
            ("reload", ["<Primary>r"], lambda *_: self._reload(True)),
            ("quit", ["<Primary>q"], lambda *_: self.quit()),
            ("backup", ["<Primary>s"], self._export),
        ):
            act = Gio.SimpleAction.new(name, None)
            act.connect("activate", handler)
            self.add_action(act)
            self.set_accels_for_action(f"app.{name}", accel)

    def _apply_theme(self, theme: str) -> None:
        self._theme = "light" if theme == "light" else "dark"
        css = CSS_LIGHT if self._theme == "light" else CSS_DARK
        self._css_provider.load_from_data(css.encode("utf-8"))
        screen = Gdk.Screen.get_default()
        if screen:
            Gtk.StyleContext.add_provider_for_screen(
                screen, self._css_provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
            )
        settings = Gtk.Settings.get_default()
        if settings:
            settings.set_property("gtk-application-prefer-dark-theme", self._theme == "dark")
        if self.theme_btn:
            self.theme_btn.set_label("Dark" if self._theme == "light" else "Light")
            _a11y_name(
                self.theme_btn,
                "Switch to dark appearance" if self._theme == "light" else "Switch to light appearance",
            )

    def do_activate(self):
        if self.window:
            self.window.present()
            self._reload(False)
            return
        self._build_ui()
        self.window.show_all()
        self.window.present()
        GLib.idle_add(self.search.grab_focus)

    def _build_ui(self) -> None:
        """Build the main window (also used by automated journeys)."""
        if self.get_is_registered():
            win: Gtk.Window = Gtk.ApplicationWindow(application=self, title="Prompt Vault")
        else:
            win = Gtk.Window(title="Prompt Vault")
        win.set_default_size(820, 880)
        win.set_size_request(400, 520)
        self.window = win

        header = Gtk.HeaderBar()
        header.set_show_close_button(True)
        header.set_title("Prompt Vault")
        win.set_titlebar(header)

        self.add_btn = Gtk.Button.new_with_label("+ New")
        self.add_btn.get_style_context().add_class("suggested-action")
        _a11y_name(self.add_btn, "New prompt")
        self.add_btn.connect("clicked", lambda *_: self._edit(None))
        header.pack_start(self.add_btn)

        root = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=0)
        win.add(root)

        body = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
        body.set_margin_top(16)
        body.set_margin_bottom(8)
        body.set_margin_start(16)
        body.set_margin_end(16)
        root.pack_start(body, True, True, 0)

        self.search = Gtk.SearchEntry()
        self.search.set_placeholder_text("Find a prompt…")
        _a11y_name(self.search, "Find a prompt")
        self.search.connect("search-changed", self._on_search)
        body.pack_start(self.search, False, False, 0)

        chip_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        self._chip_all = Gtk.Button(label="All")
        self._chip_fav = Gtk.Button(label="★ Favorites")
        for chip in (self._chip_all, self._chip_fav):
            chip.get_style_context().add_class("chip")
            chip.set_relief(Gtk.ReliefStyle.NONE)
            chip_row.pack_start(chip, False, False, 0)
        _a11y_name(self._chip_all, "Show all prompts")
        _a11y_name(self._chip_fav, "Show favorites only")
        self._chip_all.connect("clicked", lambda *_: self._set_filter(False))
        self._chip_fav.connect("clicked", lambda *_: self._set_filter(True))
        body.pack_start(chip_row, False, False, 0)

        scrolled = Gtk.ScrolledWindow()
        scrolled.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
        scrolled.set_vexpand(True)
        scrolled.set_shadow_type(Gtk.ShadowType.NONE)
        self.list_box = Gtk.ListBox()
        self.list_box.set_selection_mode(Gtk.SelectionMode.NONE)
        self.list_box.set_activate_on_single_click(False)
        scrolled.add(self.list_box)
        body.pack_start(scrolled, True, True, 0)

        footer = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        footer.get_style_context().add_class("footer-bar")
        self.backup_btn = Gtk.Button.new_with_label("Backup")
        self.import_btn = Gtk.Button.new_with_label("Import")
        self.shortcuts_btn = Gtk.Button.new_with_label("Shortcuts")
        self.theme_btn = Gtk.Button.new_with_label("Light")
        for btn, name, handler in (
            (self.backup_btn, "Save backup", self._export),
            (self.import_btn, "Import prompts", lambda *a: self._import(False)),
            (self.shortcuts_btn, "Install keyboard shortcuts", self._install_shortcuts),
            (self.theme_btn, "Switch to light appearance", lambda *a: self._toggle_theme()),
        ):
            btn.get_style_context().add_class("footer-btn")
            _a11y_name(btn, name)
            btn.connect("clicked", handler)
            footer.pack_start(btn, True, True, 0)
        root.pack_start(footer, False, False, 0)

        self.status = Gtk.Label(xalign=0)
        self.status.set_line_wrap(True)
        self.status.set_selectable(True)
        self.status.get_style_context().add_class("status-bar")
        _a11y_name(self.status, "Status")
        root.pack_end(self.status, False, False, 0)

        self._reload(False)
        self._set_filter(False)

    def _toggle_theme(self, *_args) -> None:
        self._apply_theme("light" if self._theme == "dark" else "dark")

    def _focus_search(self, *_args) -> None:
        if self.search:
            self.search.grab_focus()

    def _set_status(self, text: str, *, error: bool = False, ok: bool = False) -> None:
        if not self.status:
            return
        ctx = self.status.get_style_context()
        ctx.remove_class("error")
        ctx.remove_class("ok")
        if error:
            ctx.add_class("error")
        elif ok:
            ctx.add_class("ok")
        self.status.set_text(text)
        if self._status_clear_id is not None:
            GLib.source_remove(self._status_clear_id)
            self._status_clear_id = None
        if ok and not error:

            def _clear() -> bool:
                self._status_clear_id = None
                if self.status and self.status.get_text() == text:
                    self._refresh_count_status()
                return False

            self._status_clear_id = GLib.timeout_add_seconds(3, _clear)

    def _refresh_count_status(self) -> None:
        n = len(self.prompts)
        if n == 0:
            self._set_status("No prompts yet — tap + New to add one.")
            return
        fav = sum(1 for p in self.prompts if p.get("favorite"))
        self._set_status(f"{n} prompts · {fav} starred")

    def _set_filter(self, favorites: bool) -> None:
        self._filter_fav = favorites
        if self._chip_all and self._chip_fav:
            self._chip_all.get_style_context().remove_class("chip-active")
            self._chip_fav.get_style_context().remove_class("chip-active")
            (self._chip_fav if favorites else self._chip_all).get_style_context().add_class(
                "chip-active"
            )
        self._render()

    def _on_search(self, entry: Gtk.SearchEntry) -> None:
        self._query = entry.get_text()
        self._render()

    def _reload(self, notify: bool = True) -> None:
        try:
            self.prompts = vault.load_prompts()
            self._render()
            if notify:
                self._set_status(f"Loaded {len(self.prompts)} prompts.", ok=True)
            else:
                self._refresh_count_status()
        except vault.VaultLockedError:
            self._set_status("Busy — try again in a moment.", error=True)
        except Exception as exc:  # noqa: BLE001
            self._set_status(f"Could not load: {exc}", error=True)

    def _render(self) -> None:
        if not self.list_box:
            return
        for child in self.list_box.get_children():
            self.list_box.remove(child)
        items = vault.filter_prompts(
            self.prompts, query=self._query, favorites_only=self._filter_fav
        )
        if not items:
            row = Gtk.ListBoxRow()
            row.set_selectable(False)
            box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=16)
            box.get_style_context().add_class("empty-box")
            if self._query.strip() or self._filter_fav:
                lab = Gtk.Label(label="Nothing matches.\nClear the search or show All.")
            else:
                lab = Gtk.Label(label="No prompts yet.")
            lab.set_justify(Gtk.Justification.CENTER)
            lab.get_style_context().add_class("empty-hint")
            box.pack_start(lab, False, False, 0)
            big = Gtk.Button.new_with_label("+ New prompt")
            big.get_style_context().add_class("suggested-action")
            big.set_halign(Gtk.Align.CENTER)
            _a11y_name(big, "New prompt")
            big.connect("clicked", lambda *_: self._edit(None))
            box.pack_start(big, False, False, 0)
            row.add(box)
            self.list_box.add(row)
            self.list_box.show_all()
            return
        for prompt in items:
            self.list_box.add(self._make_row(prompt))
        self.list_box.show_all()

    def _make_row(self, prompt: dict) -> Gtk.ListBoxRow:
        row = Gtk.ListBoxRow()
        row.set_activatable(False)
        row.get_style_context().add_class("prompt-row")
        outer = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        outer.set_margin_start(4)
        outer.set_margin_end(4)

        title_row = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        if prompt.get("favorite"):
            star = Gtk.Label(label="★")
            star.get_style_context().add_class("fav-mark")
            title_row.pack_start(star, False, False, 0)
        title = Gtk.Label(xalign=0)
        title.get_style_context().add_class("prompt-title")
        title.set_text(prompt.get("title") or "Untitled")
        title.set_ellipsize(Pango.EllipsizeMode.END)
        title_row.pack_start(title, True, True, 0)
        slot = vault.normalize_slot(prompt.get("hotkeySlot"))
        if slot:
            badge = Gtk.Label(label=f"Key {slot}")
            badge.set_tooltip_text(f"Paste with Super+Ctrl+{slot}")
            badge.get_style_context().add_class("slot-badge")
            title_row.pack_end(badge, False, False, 0)
        outer.pack_start(title_row, False, False, 0)

        preview = (prompt.get("content") or "").strip().replace("\n", " ")
        if preview:
            prev = Gtk.Label(
                xalign=0,
                label=preview[:160] + ("…" if len(preview) > 160 else ""),
            )
            prev.get_style_context().add_class("prompt-preview")
            prev.set_line_wrap(True)
            prev.set_max_width_chars(60)
            outer.pack_start(prev, False, False, 0)

        # ALL primary actions visible — no More menu.
        actions = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=8)
        copy_btn = Gtk.Button.new_with_label("Copy")
        copy_btn.get_style_context().add_class("row-copy")
        _a11y_name(copy_btn, f"Copy {prompt.get('title') or 'prompt'}")
        copy_btn.connect("clicked", lambda *_, p=prompt: self._copy(p))

        edit_btn = Gtk.Button.new_with_label("Edit")
        edit_btn.get_style_context().add_class("row-edit")
        _a11y_name(edit_btn, f"Edit {prompt.get('title') or 'prompt'}")
        edit_btn.connect("clicked", lambda *_, p=prompt: self._edit(p))

        fav_on = bool(prompt.get("favorite"))
        fav_btn = Gtk.Button.new_with_label("★" if fav_on else "☆")
        fav_btn.get_style_context().add_class("row-fav")
        if fav_on:
            fav_btn.get_style_context().add_class("fav-on")
        _a11y_name(
            fav_btn,
            f"Remove favorite {prompt.get('title')}" if fav_on else f"Star {prompt.get('title')}",
        )
        fav_btn.connect("clicked", lambda *_, p=prompt: self._toggle_fav(p))

        del_btn = Gtk.Button.new_with_label("Delete")
        del_btn.get_style_context().add_class("row-del")
        _a11y_name(del_btn, f"Delete {prompt.get('title') or 'prompt'}")
        del_btn.connect("clicked", lambda *_, p=prompt: self._delete(p))

        for btn in (copy_btn, edit_btn, fav_btn, del_btn):
            actions.pack_start(btn, True, True, 0)
        outer.pack_start(actions, False, False, 0)

        # Clicking the title/preview also copies (big forgiving hit target).
        hit = Gtk.EventBox()
        hit.set_visible_window(False)
        hit.add(outer)
        hit.connect("button-press-event", lambda w, e, p=prompt: self._on_body_click(e, p))
        row.add(hit)
        return row

    def _on_body_click(self, event, prompt: dict) -> bool:
        # Double-click title/preview copies; single-click uses the big Copy button.
        if event.button == 1 and event.type == Gdk.EventType.DOUBLE_BUTTON_PRESS:
            self._copy(prompt)
            return True
        return False

    def _mutate(self, mutator, ok_message: str | None = None) -> bool:
        try:
            self.prompts = vault.mutate_prompts(mutator)
            self._render()
            if ok_message:
                self._set_status(ok_message, ok=True)
            else:
                self._refresh_count_status()
            return True
        except vault.VaultLockedError:
            self._set_status("Busy — try again in a moment.", error=True)
        except vault.VaultError as exc:
            self._set_status(str(exc), error=True)
        except Exception as exc:  # noqa: BLE001
            self._set_status(f"Save failed: {exc}", error=True)
        return False

    def _copy(self, prompt: dict) -> None:
        text = prompt.get("content") or ""
        copy_text(text)
        title = prompt.get("title") or "prompt"
        pid = prompt.get("id")
        if pid:
            try:
                self.prompts = vault.mutate_prompts(
                    lambda disk, i=pid: vault.bump_usage(disk, i)
                )
                self._render()
            except Exception:  # noqa: BLE001
                pass
        self._set_status(f"Copied! Paste with Ctrl+V — “{title}”", ok=True)

    def _edit(self, prompt: dict | None) -> None:
        if not self.window:
            return
        dialog = EditDialog(self.window, prompt)
        response = dialog.run_validated()
        if response == Gtk.ResponseType.OK:
            values = dialog.values()
            existing_id = prompt.get("id") if prompt else None

            def mutator(disk: list) -> list:
                nxt, _saved = vault.upsert_prompt(disk, existing_id, values)
                return nxt

            self._mutate(mutator, f"Saved “{values['title']}”.")
        dialog.destroy()

    def _toggle_fav(self, prompt: dict) -> None:
        pid = prompt.get("id")
        if not pid:
            return
        becoming = not bool(prompt.get("favorite"))
        msg = "Starred!" if becoming else "Unstarred."
        self._mutate(lambda disk, i=pid: vault.toggle_favorite(disk, i), msg)

    def _delete(self, prompt: dict) -> None:
        ask = Gtk.MessageDialog(
            transient_for=self.window,
            modal=True,
            message_type=Gtk.MessageType.QUESTION,
            buttons=Gtk.ButtonsType.NONE,
            text=f"Delete “{prompt.get('title')}”?",
        )
        ask.format_secondary_text("You can still restore from Backup / auto-backup.")
        ask.add_button("Keep it", Gtk.ResponseType.CANCEL)
        del_btn = ask.add_button("Delete", Gtk.ResponseType.OK)
        del_btn.get_style_context().add_class("destructive-action")
        _a11y_name(del_btn, "Confirm delete")
        if ask.run() != Gtk.ResponseType.OK:
            ask.destroy()
            return
        ask.destroy()
        pid = prompt.get("id")
        if not pid:
            return
        self._mutate(lambda disk, i=pid: vault.delete_prompt(disk, i), "Deleted.")

    def _install_shortcuts(self, *_args) -> None:
        cmd = _bin("prompt-vault-setup-shortcuts")
        if not cmd.is_file():
            self._set_status("Run ./install.sh once, then try Shortcuts again.", error=True)
            return
        try:
            env = os.environ.copy()
            env["PROMPT_VAULT_DATA_DIR"] = str(vault.data_dir())
            subprocess.run([str(cmd)], check=True, env=env, timeout=60)
            self._set_status("Done! Super+Ctrl+1–9 pastes anywhere.", ok=True)
        except subprocess.TimeoutExpired:
            self._set_status("Shortcuts setup timed out.", error=True)
        except subprocess.CalledProcessError as exc:
            self._set_status(f"Shortcuts failed: {exc}", error=True)

    def _export(self, *_args) -> None:
        stamp = vault.iso_now().replace(":", "").replace("+", "")
        path = vault.data_dir() / f"prompts-backup-{stamp}.json"
        try:
            vault.export_copy(path)
            self._set_status(f"Backup saved: {path.name}", ok=True)
        except vault.VaultLockedError:
            self._set_status("Busy — try again in a moment.", error=True)
        except Exception as exc:  # noqa: BLE001
            self._set_status(f"Backup failed: {exc}", error=True)

    def _import(self, replace: bool = False, *_args) -> None:
        chooser = Gtk.FileChooserDialog(
            title="Import prompts",
            transient_for=self.window,
            action=Gtk.FileChooserAction.OPEN,
        )
        chooser.add_button("Cancel", Gtk.ResponseType.CANCEL)
        chooser.add_button("Import", Gtk.ResponseType.OK)
        filt = Gtk.FileFilter()
        filt.set_name("JSON files")
        filt.add_pattern("*.json")
        chooser.add_filter(filt)
        if chooser.run() != Gtk.ResponseType.OK:
            chooser.destroy()
            return
        path = Path(chooser.get_filename() or "")
        chooser.destroy()
        try:
            incoming = vault.load_import_file(path)

            def mutator(disk: list) -> list:
                return vault.merge_prompts(disk, incoming, replace=False)

            self._mutate(mutator, f"Imported {len(incoming)} prompts.")
        except vault.VaultError as exc:
            self._set_status(str(exc), error=True)
        except Exception as exc:  # noqa: BLE001
            self._set_status(f"Import failed: {exc}", error=True)


def build_app_for_tests() -> PromptVaultApp:
    """Construct UI for automated journeys without D-Bus application primary."""
    import uuid

    app = PromptVaultApp(
        application_id=f"de.software-by-design.prompt-vault.test-{uuid.uuid4().hex[:12]}"
    )
    app._apply_theme("dark")
    app._build_ui()
    assert app.window is not None
    app.window.show_all()
    while Gtk.events_pending():
        Gtk.main_iteration_do(False)
    return app


def main() -> int:
    app = PromptVaultApp()
    return app.run(sys.argv)


if __name__ == "__main__":
    raise SystemExit(main())
