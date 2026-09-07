#!/usr/bin/env python3
# Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Bridge journeys + static UI/a11y structure audits for the WebKit app."""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import unittest
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "app"))

import bridge  # noqa: E402
import vault  # noqa: E402

WEB = ROOT / "app" / "web"


class _ButtonMiner(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.buttons: list[dict[str, str]] = []
        self._capturing = False
        self._buf = ""
        self._attrs: dict[str, str] = {}

    def handle_starttag(self, tag, attrs):
        ad = {k: (v or "") for k, v in attrs}
        if tag == "button":
            self._capturing = True
            self._buf = ""
            self._attrs = ad
        if tag == "input" and ad.get("id") == "search":
            self.buttons.append({"id": "search", "type": "search", **ad})

    def handle_data(self, data):
        if self._capturing:
            self._buf += data

    def handle_endtag(self, tag):
        if tag == "button" and self._capturing:
            self.buttons.append({**self._attrs, "text": self._buf.strip()})
            self._capturing = False


class BridgeJourneyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.mkdtemp(prefix="pv-bridge-")
        os.environ["PROMPT_VAULT_DATA_DIR"] = self.tmp
        self.copied: list[str] = []
        self.b = bridge.VaultBridge(copy_text=lambda t: self.copied.append(t))

    def tearDown(self) -> None:
        os.environ.pop("PROMPT_VAULT_DATA_DIR", None)

    def test_unknown_op_fails_closed(self) -> None:
        r = self.b.handle({"op": "drop_table"})
        self.assertFalse(r["ok"])

    def test_sort_modes(self) -> None:
        self.b.handle(
            {
                "op": "upsert",
                "values": {
                    "id": "s-a",
                    "title": "Alpha",
                    "content": "a",
                    "category": "Zed",
                },
            }
        )
        self.b.handle(
            {
                "op": "upsert",
                "values": {
                    "id": "s-b",
                    "title": "Beta",
                    "content": "b",
                    "category": "Able",
                },
            }
        )
        # Bump uses on Beta
        self.b.handle({"op": "copy", "id": "s-b"})
        self.b.handle({"op": "copy", "id": "s-b"})
        r = self.b.handle({"op": "list", "sortMode": "title"})
        titles = [p["title"] for p in r["data"]["prompts"]]
        self.assertEqual(titles, ["Alpha", "Beta"])
        r = self.b.handle({"op": "list", "sortMode": "uses"})
        self.assertEqual(r["data"]["prompts"][0]["title"], "Beta")
        r = self.b.handle({"op": "list", "sortMode": "category"})
        self.assertEqual(r["data"]["prompts"][0]["category"], "Able")
        r = self.b.handle({"op": "list", "sortMode": "bogus"})
        self.assertEqual(r["data"]["sortMode"], "recent")
        # Favorite floats above sort
        self.b.handle({"op": "toggle_favorite", "id": "s-a"})
        r = self.b.handle({"op": "list", "sortMode": "uses"})
        self.assertEqual(r["data"]["prompts"][0]["title"], "Alpha")

    def test_category_filter_and_list(self) -> None:
        self.b.handle(
            {
                "op": "upsert",
                "values": {"title": "D1", "content": "dev one", "category": "Dev"},
            }
        )
        self.b.handle(
            {
                "op": "upsert",
                "values": {"title": "W1", "content": "write one", "category": "Writing"},
            }
        )
        r = self.b.handle({"op": "list"})
        self.assertTrue(r["ok"])
        self.assertEqual(r["data"]["categories"], ["Dev", "Writing"])
        self.assertEqual(
            r["data"]["categoryRows"],
            [{"name": "Dev", "count": 1}, {"name": "Writing", "count": 1}],
        )
        r = self.b.handle({"op": "list", "category": "Dev"})
        self.assertEqual(len(r["data"]["prompts"]), 1)
        self.assertEqual(r["data"]["prompts"][0]["category"], "Dev")
        self.assertEqual(r["data"]["category"], "Dev")
        # Favorites wins over category
        pid = r["data"]["prompts"][0]["id"]
        self.b.handle({"op": "toggle_favorite", "id": pid})
        r = self.b.handle({"op": "list", "favoritesOnly": True, "category": "Writing"})
        self.assertEqual(len(r["data"]["prompts"]), 1)
        self.assertEqual(r["data"]["prompts"][0]["id"], pid)
        # Missing category
        r = self.b.handle({"op": "list", "category": "Nope"})
        self.assertTrue(r["data"]["categoryMissing"])
        self.assertEqual(r["data"]["prompts"], [])

    def test_full_journey(self) -> None:
        r = self.b.handle(
            {
                "op": "upsert",
                "values": {"content": "Hello granny", "title": "", "hotkeySlot": 2},
            }
        )
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["data"]["prompt"]["title"], "Hello granny")
        pid = r["data"]["prompt"]["id"]

        r = self.b.handle({"op": "list", "query": "granny"})
        self.assertEqual(len(r["data"]["prompts"]), 1)

        r = self.b.handle({"op": "copy", "id": pid})
        self.assertTrue(r["ok"])
        self.assertEqual(self.copied[-1], "Hello granny")
        self.assertEqual(vault.load_prompts()[0]["useCount"], 1)

        r = self.b.handle({"op": "toggle_favorite", "id": pid})
        self.assertTrue(r["data"]["prompt"]["favorite"])

        r = self.b.handle({"op": "list", "favoritesOnly": True})
        self.assertEqual(len(r["data"]["prompts"]), 1)

        r = self.b.handle({"op": "backup"})
        self.assertTrue(r["ok"])
        self.assertTrue((Path(self.tmp) / r["data"]["name"]).is_file())

        r = self.b.handle({"op": "delete", "id": pid})
        self.assertTrue(r["ok"])
        self.assertEqual(vault.load_prompts(), [])

    def test_validation_requires_content(self) -> None:
        r = self.b.handle({"op": "upsert", "values": {"content": "  ", "title": "X"}})
        self.assertFalse(r["ok"])
        self.assertEqual(r["code"], "validation")

    def test_locked_error(self) -> None:
        path = vault.prompts_path()
        vault.ensure_data_dir()
        # create a file so load takes the lock path
        vault.mutate_prompts(
            lambda d: vault.upsert_prompt(d, None, {"title": "A", "content": "c"})[0]
        )
        lock = vault.lock_dir(path)
        lock.mkdir(mode=0o700)
        old = vault.LOCK_WAIT_SECONDS
        vault.LOCK_WAIT_SECONDS = 0.05
        try:
            r = self.b.handle({"op": "list"})
            self.assertFalse(r["ok"])
            self.assertEqual(r["code"], "locked")
        finally:
            vault.LOCK_WAIT_SECONDS = old
            lock.rmdir()

    def test_import_requires_chooser_flag(self) -> None:
        src = Path(self.tmp) / "in.json"
        src.write_text(
            json.dumps({"prompts": [{"id": "abc-1", "title": "Imp", "content": "yes"}]}),
            encoding="utf-8",
        )
        denied = self.b.handle({"op": "import_merge", "path": str(src)})
        self.assertFalse(denied["ok"])
        self.assertEqual(denied["code"], "forbidden")
        r = self.b.handle({"op": "import_merge", "path": str(src), "_fromChooser": True})
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["data"]["imported"], 1)

    def test_auto_title_helper(self) -> None:
        self.assertEqual(bridge.auto_title_from_content("A\nB"), "A")


class StaticUiAuditTests(unittest.TestCase):
    def test_html_has_sort_control(self) -> None:
        html = (WEB / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="sort-mode"', html)
        self.assertIn("Recently used", html)
        self.assertIn("Most copied", html)
        js = (WEB / "app.js").read_text(encoding="utf-8")
        self.assertIn("sortMode", js)
        css = (WEB / "styles.css").read_text(encoding="utf-8")
        self.assertIn(".sort-select", css)

    def test_html_has_category_filter_region(self) -> None:
        html = (WEB / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="filters-cats"', html)
        self.assertIn('id="filters-cats-wrap"', html)
        self.assertIn("filter-panel", html)
        self.assertIn("segment", html)
        self.assertIn("Categories", html)
        js = (WEB / "app.js").read_text(encoding="utf-8")
        self.assertIn("renderCategoryChips", js)
        self.assertIn("categoryRows", js)
        css = (WEB / "styles.css").read_text(encoding="utf-8")
        self.assertIn(".filter-panel", css)
        self.assertIn(".segment-btn", css)

    def test_html_has_visible_primary_actions(self) -> None:
        html = (WEB / "index.html").read_text(encoding="utf-8")
        miner = _ButtonMiner()
        miner.feed(html)
        texts = {b.get("text", "").lower() for b in miner.buttons}
        ids = {b.get("id", "") for b in miner.buttons}
        self.assertIn("+ new", texts)
        self.assertIn("backup", texts)
        self.assertIn("import", texts)
        self.assertTrue(
            "paste keys" in texts or "shortcuts" in texts,
            f"expected paste-keys control, got {texts}",
        )
        self.assertIn("keys-banner", html)
        self.assertIn("btn-enable-keys", html)
        self.assertNotIn("more", texts)
        self.assertNotIn("menu", texts)
        self.assertIn("btn-new", ids)
        # Dynamic row actions are created in JS — assert source contracts.
        js = (WEB / "app.js").read_text(encoding="utf-8")
        for needle in ('data-action="copy"', 'data-action="edit"', 'data-action="fav"', 'data-action="delete"'):
            self.assertIn(needle, js)
        self.assertIn("syncPasteKeys", js)
        self.assertIn("ensure_shortcuts", js)
        self.assertNotIn("More", js)
        self.assertNotIn("Menu", js)

    def test_css_chaptercheck_tokens_and_focus(self) -> None:
        css = (WEB / "styles.css").read_text(encoding="utf-8")
        for token in ("#6ef0bf", "#0e1014", "#f5f7fb", "#ffe08a", "--target: 48px", "prefers-reduced-motion"):
            self.assertIn(token, css)
        # Light theme AA-ish dark green on white text pairing present
        self.assertIn('data-theme="light"', css or (WEB / "index.html").read_text())

    def test_no_remote_urls_in_ui(self) -> None:
        for name in ("index.html", "app.js", "styles.css"):
            text = (WEB / name).read_text(encoding="utf-8")
            self.assertIsNone(re.search(r"https?://", text), f"remote URL in {name}")

    def test_skip_link_and_live_region(self) -> None:
        html = (WEB / "index.html").read_text(encoding="utf-8")
        self.assertIn('class="skip-link"', html)
        self.assertIn('aria-live="polite"', html)
        self.assertIn('role="dialog"', html)


class WebkitSmokeTests(unittest.TestCase):
    def test_app_starts_and_loads_scheme(self) -> None:
        if not os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY"):
            self.skipTest("no display")
        os.environ.setdefault("DISPLAY", ":0")
        import gi

        gi.require_version("Gtk", "3.0")
        gi.require_version("WebKit2", "4.1")
        from gi.repository import Gtk, GLib

        import prompt_vault_webkit as host

        tmp = tempfile.mkdtemp(prefix="pv-wk-")
        os.environ["PROMPT_VAULT_DATA_DIR"] = tmp
        Gtk.init([])
        app = host.PromptVaultApp(
            application_id="de.software-by-design.prompt-vault.smoke"
        )
        loaded = {"ok": False}

        def activate(_app):
            app._build_ui()
            assert app.webview is not None
            app.window.show_all()

            def on_load(_view, event):
                # WebKit2 LoadEvent.FINISHED == 3 typically
                try:
                    finished = int(event) == 3 or str(event).endswith("FINISHED")
                except Exception:
                    finished = False
                if finished:
                    loaded["ok"] = True
                    loop.quit()

            app.webview.connect("load-changed", on_load)
            GLib.timeout_add_seconds(8, loop.quit)

        app.connect("activate", activate)
        loop = GLib.MainLoop()
        app.register(None)
        app.activate()
        loop.run()
        if app.window:
            app.window.destroy()
        os.environ.pop("PROMPT_VAULT_DATA_DIR", None)
        self.assertTrue(loaded["ok"], "WebView did not finish loading local UI")


if __name__ == "__main__":
    unittest.main(verbosity=2)
