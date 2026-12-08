#!/usr/bin/env python3
# Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Prompt Vault — WebKit2GTK shell (ChapterCheck-quality UI, local-only).

Security model:
- Loads only app/web/* via a custom URI scheme (no remote content).
- CSP + navigation/resource policy block anything outside promptvault://.
- JS → Python via script message handler; Python answers via run_javascript.
- Import always uses the native GTK file chooser; page-supplied paths are ignored.
- Clipboard writes happen in Python.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("Gdk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, Gio, GLib, Gtk, WebKit2

# WM_CLASS must match StartupWMClass in the desktop entry ("prompt-vault") or
# the taskbar cannot associate the window with its application icon.
GLib.set_prgname("prompt-vault")

APP_DIR = Path(__file__).resolve().parent
WEB_DIR = APP_DIR / "web"
sys.path.insert(0, str(APP_DIR))

import bridge  # noqa: E402
import vault  # noqa: E402

APP_ID = "de.software-by-design.prompt-vault"
SCHEME = "promptvault"
REPO_ROOT = APP_DIR.parent
CSP = (
    "default-src 'none'; "
    "script-src 'self'; "
    "style-src 'self'; "
    "img-src 'self' data:; "
    "font-src 'self' data:; "
    "connect-src 'none'; "
    "frame-src 'none'; "
    "object-src 'none'; "
    "base-uri 'none'; "
    "form-action 'none'"
)


def _icon_candidates() -> list[Path]:
    home = Path.home()
    return [
        home / ".local/share/icons/hicolor/512x512/apps/prompt-vault.png",
        home / ".local/share/icons/hicolor/256x256/apps/prompt-vault.png",
        home / ".local/share/icons/hicolor/128x128/apps/prompt-vault.png",
        REPO_ROOT / "share/icons/hicolor/512x512/apps/prompt-vault.png",
        REPO_ROOT / "share/icons/hicolor/256x256/apps/prompt-vault.png",
        REPO_ROOT / "share/icons/hicolor/128x128/apps/prompt-vault.png",
        REPO_ROOT / "share/icons/hicolor/scalable/apps/prompt-vault.svg",
    ]


def apply_app_icon(window: Gtk.Window | None = None) -> None:
    """Load the Prompt Vault icon for the window and task switcher."""
    for path in _icon_candidates():
        if path.is_file():
            try:
                Gtk.Window.set_default_icon_from_file(str(path))
                if window is not None:
                    window.set_icon_from_file(str(path))
                return
            except Exception:  # noqa: BLE001
                continue
    # Theme name fallback after ./install.sh
    try:
        Gtk.Window.set_default_icon_name("prompt-vault")
        if window is not None:
            window.set_icon_name("prompt-vault")
    except Exception:  # noqa: BLE001
        pass


def copy_text(text: str) -> None:
    clipboard = Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)
    clipboard.set_text(text, -1)
    clipboard.store()
    primary = Gtk.Clipboard.get(Gdk.SELECTION_PRIMARY)
    primary.set_text(text, -1)
    primary.store()


class PromptVaultApp(Gtk.Application):
    def __init__(self, application_id: str | None = None):
        super().__init__(
            application_id=application_id or APP_ID,
            flags=Gio.ApplicationFlags.FLAGS_NONE,
        )
        self.window: Gtk.ApplicationWindow | None = None
        self.webview: WebKit2.WebView | None = None
        self._start_minimized = False
        self.bridge = bridge.VaultBridge(copy_text=copy_text)

    def do_startup(self):
        Gtk.Application.do_startup(self)
        apply_app_icon()
        for name, accel, handler in (
            ("quit", ["<Primary>q"], lambda *_: self.quit()),
            ("new", ["<Primary>n"], lambda *_: self._js("document.getElementById('btn-new')?.click()")),
            ("find", ["<Primary>f"], lambda *_: self._js("document.getElementById('search')?.focus()")),
        ):
            act = Gio.SimpleAction.new(name, None)
            act.connect("activate", handler)
            self.add_action(act)
            self.set_accels_for_action(f"app.{name}", accel)

    def do_activate(self):
        if self.window:
            self.window.present()
            return
        self._build_ui()
        self.window.show_all()
        self.window.present()
        if self._start_minimized:
            def _iconify_once():
                try:
                    if self.window:
                        self.window.iconify()
                except Exception:
                    pass
                return GLib.SOURCE_REMOVE
            GLib.timeout_add(200, _iconify_once)

    def _js(self, code: str) -> None:
        if not self.webview:
            return
        # Prefer non-deprecated API when available.
        if hasattr(self.webview, "evaluate_javascript"):
            self.webview.evaluate_javascript(code, -1, None, None, None, None, None)
        else:
            self.webview.run_javascript(code, None, None, None)

    def _build_ui(self) -> None:
        win = Gtk.ApplicationWindow(application=self, title="Prompt Vault")
        win.set_default_size(880, 920)
        win.set_size_request(420, 560)
        apply_app_icon(win)
        self.window = win

        ctx = WebKit2.WebContext.get_default()
        ctx.register_uri_scheme(SCHEME, self._on_uri_scheme)

        # Harden: local scheme only — no file URLs, no remote, no extras.
        settings = WebKit2.Settings()
        settings.set_enable_write_console_messages_to_stdout(False)
        settings.set_allow_file_access_from_file_urls(False)
        settings.set_allow_universal_access_from_file_urls(False)
        settings.set_enable_developer_extras(False)
        for attr, value in (
            ("set_javascript_can_access_clipboard", False),
            ("set_javascript_can_open_windows_automatically", False),
            ("set_enable_html5_database", False),
            ("set_enable_html5_local_storage", True),  # sort preference only
            ("set_enable_webrtc", False),
            ("set_enable_media", False),
        ):
            fn = getattr(settings, attr, None)
            if callable(fn):
                try:
                    fn(value)
                except Exception:  # noqa: BLE001
                    pass

        ucm = WebKit2.UserContentManager()
        ucm.register_script_message_handler("vault")
        ucm.connect("script-message-received::vault", self._on_script_message)

        view = WebKit2.WebView.new_with_user_content_manager(ucm)
        view.set_settings(settings)
        view.connect("decide-policy", self._on_decide_policy)
        if hasattr(view, "connect"):
            try:
                view.connect("resource-load-started", self._on_resource_load_started)
            except TypeError:
                pass
        self.webview = view
        win.add(view)

        view.load_uri(f"{SCHEME}://app/index.html")

    def _on_uri_scheme(self, request: WebKit2.URISchemeRequest) -> None:
        """Serve only files under app/web — path traversal fails closed."""
        try:
            uri = request.get_uri() or ""
            # promptvault://app/index.html  or  promptvault://app/styles.css
            path_part = uri.split("://", 1)[-1]
            if path_part.startswith("app/"):
                path_part = path_part[4:]
            path_part = path_part.split("?", 1)[0].split("#", 1)[0]
            if not path_part or ".." in path_part.split("/"):
                raise ValueError("invalid path")
            target = (WEB_DIR / path_part).resolve()
            web_root = WEB_DIR.resolve()
            if target != web_root and web_root not in target.parents:
                raise ValueError("path escape")
            if not target.is_file():
                raise FileNotFoundError(path_part)
            data = target.read_bytes()
            mime = "text/plain"
            if target.suffix == ".html":
                mime = "text/html"
                # Inject CSP meta as defense-in-depth (scheme responses can't set HTTP headers).
                if b"<head>" in data:
                    csp = (
                        f'<meta http-equiv="Content-Security-Policy" content="{CSP}">'.encode(
                            "utf-8"
                        )
                    )
                    data = data.replace(b"<head>", b"<head>" + csp, 1)
            elif target.suffix == ".css":
                mime = "text/css"
            elif target.suffix == ".js":
                mime = "application/javascript"
            elif target.suffix == ".svg":
                mime = "image/svg+xml"
            stream = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(data))
            request.finish(stream, len(data), mime)
        except Exception as exc:  # noqa: BLE001
            err = GLib.Error.new_literal(
                GLib.quark_from_string("promptvault-scheme"),
                str(exc),
                1,
            )
            request.finish_error(err)

    def _on_decide_policy(self, _view, decision, decision_type) -> bool:
        """Block any navigation / response away from our custom scheme."""
        if decision_type == WebKit2.PolicyDecisionType.NAVIGATION_ACTION:
            nav = decision.get_navigation_action()
            req = nav.get_request()
            uri = req.get_uri() if req else ""
            if uri.startswith(f"{SCHEME}://") or uri in ("about:blank", ""):
                return False
            decision.ignore()
            return True
        if decision_type == WebKit2.PolicyDecisionType.NEW_WINDOW_ACTION:
            decision.ignore()
            return True
        if decision_type == WebKit2.PolicyDecisionType.RESPONSE:
            try:
                req = decision.get_request()
                uri = req.get_uri() if req else ""
            except Exception:  # noqa: BLE001
                uri = ""
            if uri.startswith(f"{SCHEME}://") or uri in ("about:blank", ""):
                return False
            decision.ignore()
            return True
        return False

    def _on_resource_load_started(self, _view, _resource, request) -> None:
        """Cancel any subresource that is not our custom scheme."""
        try:
            uri = request.get_uri() if request else ""
        except Exception:  # noqa: BLE001
            return
        if uri.startswith(f"{SCHEME}://") or uri in ("about:blank", ""):
            return
        try:
            request.set_uri("about:blank")
        except Exception:  # noqa: BLE001
            pass

    def _on_script_message(self, _ucm, message) -> None:
        try:
            js_val = message.get_js_value()
            if js_val is None:
                return
            # Prefer JSON string from postMessage object
            if js_val.is_string():
                payload = json.loads(js_val.to_string())
            else:
                # WebKit may pass object — stringify via JSON
                raw = js_val.to_json(0)
                payload = json.loads(raw) if raw else {}
        except Exception:  # noqa: BLE001
            return
        if not isinstance(payload, dict):
            return

        # Import/backup always use native choosers — ignore any path from page script.
        op = payload.get("op")
        if op == "import_merge":
            path = self._choose_import_file()
            if not path:
                self._reply(
                    payload.get("callback"),
                    {"ok": False, "error": "Import cancelled.", "code": "cancelled"},
                )
                return
            payload = dict(payload)
            payload["path"] = path
            payload["_fromChooser"] = True
        elif op == "backup":
            path = self._choose_backup_file()
            if not path:
                self._reply(
                    payload.get("callback"),
                    {"ok": False, "error": "Backup cancelled.", "code": "cancelled"},
                )
                return
            payload = dict(payload)
            payload["path"] = path
            payload["_fromChooser"] = True

        result = self.bridge.handle(payload)
        self._reply(payload.get("callback"), result)

    def _reply(self, callback: str | None, result: dict) -> None:
        if not callback or not isinstance(callback, str):
            return
        if not callback.startswith("cb_") or len(callback) > 40:
            return
        if any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_" for c in callback):
            return
        blob = json.dumps(result, ensure_ascii=False)
        # Safe: callback name sanitized; payload is JSON.
        code = f"window[{json.dumps(callback)}] && window[{json.dumps(callback)}]({blob})"
        self._js(code)

    def _choose_import_file(self) -> str | None:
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
        try:
            data = vault.data_dir()
            if data.is_dir():
                chooser.set_current_folder(str(data))
        except Exception:  # noqa: BLE001
            pass
        try:
            if chooser.run() != Gtk.ResponseType.OK:
                return None
            return chooser.get_filename()
        finally:
            chooser.destroy()

    def _choose_backup_file(self) -> str | None:
        stamp = vault.iso_now().replace(":", "").replace("+", "")
        default_name = f"prompts-backup-{stamp}.json"
        chooser = Gtk.FileChooserDialog(
            title="Save backup",
            transient_for=self.window,
            action=Gtk.FileChooserAction.SAVE,
        )
        chooser.add_button("Cancel", Gtk.ResponseType.CANCEL)
        chooser.add_button("Save backup", Gtk.ResponseType.OK)
        chooser.set_do_overwrite_confirmation(True)
        chooser.set_current_name(default_name)
        filt = Gtk.FileFilter()
        filt.set_name("JSON files")
        filt.add_pattern("*.json")
        chooser.add_filter(filt)
        try:
            data = vault.data_dir()
            if data.is_dir():
                chooser.set_current_folder(str(data))
        except Exception:  # noqa: BLE001
            pass
        try:
            if chooser.run() != Gtk.ResponseType.OK:
                return None
            name = chooser.get_filename()
            if name and not name.lower().endswith(".json"):
                name = name + ".json"
            return name
        finally:
            chooser.destroy()


def build_app_for_tests() -> PromptVaultApp:
    """Minimal host for smoke tests (no D-Bus primary required)."""
    import uuid

    app = PromptVaultApp(
        application_id=f"de.software-by-design.prompt-vault.test-{uuid.uuid4().hex[:12]}"
    )
    # Don't register — create a plain window + view for offscreen checks if needed.
    return app


MINIMIZED_FLAGS = ("--minimized", "--minimised", "--start-hidden")


def main() -> int:
    # Ensure data dir exists with safe modes early.
    vault.ensure_data_dir()
    minimized = any(a in MINIMIZED_FLAGS for a in sys.argv[1:])
    argv = [sys.argv[0]] + [a for a in sys.argv[1:] if a not in MINIMIZED_FLAGS]
    app = PromptVaultApp()
    app._start_minimized = minimized
    return app.run(argv)


if __name__ == "__main__":
    raise SystemExit(main())
