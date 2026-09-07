#!/usr/bin/env python3
# Copyright (C) 2026 Alexander Mäule <alex@software-by-design.de>
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Unit tests for app/vault.py — lock, mutate, sanitize, merge, edge cases."""

from __future__ import annotations

import json
import os
import shutil
import sys
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "app"))

import vault  # noqa: E402


class VaultTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(self._tmp())
        self.tmp.mkdir(parents=True, exist_ok=True)
        os.environ["PROMPT_VAULT_DATA_DIR"] = str(self.tmp)

    def tearDown(self) -> None:
        os.environ.pop("PROMPT_VAULT_DATA_DIR", None)

    def _tmp(self) -> str:
        import tempfile

        return tempfile.mkdtemp(prefix="pv-vault-test-")

    def test_empty_load(self) -> None:
        self.assertEqual(vault.load_prompts(), [])

    def test_sanitize_rejects_empty(self) -> None:
        self.assertIsNone(vault.sanitize_prompt({"title": "", "content": "  "}))

    def test_sanitize_unsafe_id(self) -> None:
        p = vault.sanitize_prompt({"id": "../evil", "title": "T", "content": "c"})
        assert p is not None
        self.assertNotEqual(p["id"], "../evil")

    def test_slot_uniqueness(self) -> None:
        payload = {
            "prompts": [
                {"id": "a", "title": "A", "content": "1", "hotkeySlot": 3},
                {"id": "b", "title": "B", "content": "2", "hotkeySlot": 3},
            ]
        }
        out = vault.parse_payload(payload)
        slots = [p["hotkeySlot"] for p in out]
        self.assertEqual(slots.count(3), 1)
        self.assertEqual(sum(1 for s in slots if s == 0), 1)

    def test_mutate_roundtrip(self) -> None:
        def add(disk):
            nxt, _ = vault.upsert_prompt(
                disk, None, {"title": "Hello", "content": "World", "hotkeySlot": 1}
            )
            return nxt

        out = vault.mutate_prompts(add)
        self.assertEqual(len(out), 1)
        self.assertTrue(vault.prompts_path().is_file())
        self.assertEqual(oct(vault.prompts_path().stat().st_mode & 0o777), "0o600")
        # Second write creates rolling auto-backup from the previous live file.
        vault.mutate_prompts(
            lambda d: vault.upsert_prompt(
                d, None, {"title": "Two", "content": "x", "hotkeySlot": 2}
            )[0]
        )
        self.assertTrue(vault.auto_backup_path().is_file())
        self.assertEqual(oct(vault.auto_backup_path().stat().st_mode & 0o777), "0o600")

    def test_mutate_preserves_concurrent_usage(self) -> None:
        first = vault.mutate_prompts(
            lambda d: vault.upsert_prompt(
                d, None, {"title": "A", "content": "c", "hotkeySlot": 0}
            )[0]
        )
        pid = first[0]["id"]

        # Simulate CLI bumping usage under lock between app's "plan" and write
        # by using mutate bump after an in-memory stale upsert path via save_prompts.
        vault.mutate_prompts(lambda d: vault.bump_usage(d, pid))
        vault.mutate_prompts(lambda d: vault.bump_usage(d, pid))
        loaded = vault.load_prompts()
        self.assertEqual(loaded[0]["useCount"], 2)

        # Stale memory with useCount=0 must not wipe disk count when save_prompts merges.
        stale = [dict(loaded[0])]
        stale[0]["useCount"] = 0
        stale[0]["title"] = "Renamed"
        saved = vault.save_prompts(stale)
        self.assertEqual(saved[0]["useCount"], 2)
        self.assertEqual(saved[0]["title"], "Renamed")

    def test_delete_and_favorite(self) -> None:
        out = vault.mutate_prompts(
            lambda d: vault.upsert_prompt(
                d, None, {"title": "A", "content": "c", "favorite": False}
            )[0]
        )
        pid = out[0]["id"]
        out = vault.mutate_prompts(lambda d: vault.toggle_favorite(d, pid))
        self.assertTrue(out[0]["favorite"])
        out = vault.mutate_prompts(lambda d: vault.delete_prompt(d, pid))
        self.assertEqual(out, [])

    def test_filter_and_categories(self) -> None:
        vault.mutate_prompts(
            lambda d: vault.upsert_prompt(
                d,
                None,
                {
                    "title": "Dev tip",
                    "content": "alpha",
                    "category": "Dev",
                    "tags": "foo",
                    "favorite": True,
                },
            )[0]
        )
        vault.mutate_prompts(
            lambda d: vault.upsert_prompt(
                d,
                None,
                {"title": "Writing", "content": "beta", "category": "Writing"},
            )[0]
        )
        allp = vault.load_prompts()
        self.assertEqual(vault.list_categories(allp), ["Dev", "Writing"])
        self.assertEqual(len(vault.filter_prompts(allp, favorites_only=True)), 1)
        self.assertEqual(len(vault.filter_prompts(allp, category="Dev")), 1)
        self.assertEqual(len(vault.filter_prompts(allp, query="alpha")), 1)
        by_title = vault.filter_prompts(allp, sort_mode="title")
        self.assertEqual([p["title"] for p in by_title], ["Dev tip", "Writing"])
        # Favorite still first under uses
        by_uses = vault.filter_prompts(allp, sort_mode="uses")
        self.assertEqual(by_uses[0]["title"], "Dev tip")
        self.assertEqual(vault.normalize_sort_mode("nope"), "recent")

    def test_merge_replace(self) -> None:
        a = [{"id": "1", "title": "A", "content": "a"}]
        b = [{"id": "2", "title": "B", "content": "b"}]
        a = [vault.sanitize_prompt(x) for x in a]
        b = [vault.sanitize_prompt(x) for x in b]
        merged = vault.merge_prompts(a, b, replace=False)
        self.assertEqual({p["id"] for p in merged}, {"1", "2"})
        replaced = vault.merge_prompts(a, b, replace=True)
        self.assertEqual({p["id"] for p in replaced}, {"2"})

    def test_import_size_limit(self) -> None:
        huge = self.tmp / "huge.json"
        # Write a tiny invalid-then check reject_huge via oversized file
        with huge.open("wb") as fh:
            fh.write(b"{" + b"x" * (vault.MAX_STORE_BYTES + 10))
        with self.assertRaises(vault.VaultError):
            vault.load_import_file(huge)

    def test_import_valid(self) -> None:
        path = self.tmp / "in.json"
        path.write_text(
            json.dumps({"prompts": [{"title": "Imp", "content": "yes", "id": "abc-123"}]}),
            encoding="utf-8",
        )
        incoming = vault.load_import_file(path)
        self.assertEqual(len(incoming), 1)
        vault.mutate_prompts(lambda d: vault.merge_prompts(d, incoming))
        self.assertEqual(len(vault.load_prompts()), 1)

    def test_stale_lock_steal_policy(self) -> None:
        self.assertFalse(vault._should_steal_stale_lock(float("nan"), 10))
        self.assertFalse(vault._should_steal_stale_lock(10, 10))
        self.assertTrue(vault._should_steal_stale_lock(10.1, 10))
        self.assertFalse(vault._should_steal_stale_lock(-1, 10))

    def test_live_owner_lock_is_not_stolen(self) -> None:
        path = vault.prompts_path()
        vault.ensure_data_dir()
        lockdir = vault.lock_dir(path)
        if lockdir.exists():
            shutil.rmtree(lockdir)
        lockdir.mkdir(mode=0o700)
        token = "alive-token"
        vault._write_lock_owner(lockdir, token)
        old = time.time() - 60
        os.utime(lockdir, (old, old))
        self.assertFalse(vault._try_steal_lock(lockdir, 10.0))
        self.assertTrue(lockdir.is_dir())
        shutil.rmtree(lockdir)

    def test_dead_owner_lock_is_reclaimed(self) -> None:
        path = vault.prompts_path()
        vault.ensure_data_dir()
        lockdir = vault.lock_dir(path)
        if lockdir.exists():
            shutil.rmtree(lockdir)
        lockdir.mkdir(mode=0o700)
        owner = lockdir / vault.LOCK_OWNER_FILE
        owner.write_text("prompt-vault-lock 1\npid=99999999\ntoken=dead\n", encoding="utf-8")
        self.assertTrue(vault._try_steal_lock(lockdir, 10.0))
        self.assertFalse(lockdir.exists())

    def test_release_does_not_delete_peer_lock(self) -> None:
        path = vault.prompts_path()
        vault.ensure_data_dir()
        lockdir = vault.lock_dir(path)
        if lockdir.exists():
            shutil.rmtree(lockdir)
        lockdir.mkdir(mode=0o700)
        vault._write_lock_owner(lockdir, "peer-token")
        vault._release_lock(lockdir, "my-old-token")
        self.assertTrue(lockdir.is_dir())
        self.assertEqual(vault._read_lock_owner(lockdir)[1], "peer-token")
        shutil.rmtree(lockdir)

    def test_vault_full_rejects_new_prompt(self) -> None:
        def fill(_disk: list) -> list:
            return [
                vault.sanitize_prompt(
                    {"id": f"id-{i}", "title": f"T{i}", "content": f"c{i}"}
                )
                for i in range(vault.MAX_PROMPTS)
            ]

        vault.mutate_prompts(fill)
        with self.assertRaises(vault.VaultError) as ctx:
            vault.mutate_prompts(
                lambda d: vault.upsert_prompt(
                    d, None, {"title": "Overflow", "content": "nope"}
                )[0]
            )
        self.assertIn("full", str(ctx.exception).lower())
        self.assertEqual(len(vault.load_prompts()), vault.MAX_PROMPTS)

    def test_corrupt_json_is_quarantined(self) -> None:
        path = vault.prompts_path()
        vault.ensure_data_dir()
        path.write_text("{not-json", encoding="utf-8")
        with self.assertRaises(vault.VaultError) as ctx:
            vault.load_prompts()
        self.assertIn("corrupt", str(ctx.exception).lower())
        self.assertFalse(path.exists())
        quarantined = list(path.parent.glob("prompts.corrupt-*.json"))
        self.assertTrue(quarantined)

    def test_lock_contention(self) -> None:
        vault.mutate_prompts(
            lambda d: vault.upsert_prompt(d, None, {"title": "A", "content": "c"})[0]
        )
        path = vault.prompts_path()
        lockdir = vault.lock_dir(path)
        lockdir.mkdir(mode=0o700)
        errors: list[BaseException] = []

        def worker() -> None:
            try:
                vault.load_prompts()
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

        t = threading.Thread(target=worker)
        t.start()
        time.sleep(0.15)
        # Release so worker can proceed (or timeout if we held too long)
        lockdir.rmdir()
        t.join(timeout=6)
        # Either succeeded after release, or timed out — never corrupt
        if errors:
            self.assertIsInstance(errors[0], vault.VaultLockedError)

    def test_upsert_clears_slot_from_other(self) -> None:
        out = vault.mutate_prompts(
            lambda d: vault.upsert_prompt(
                d, None, {"title": "A", "content": "1", "hotkeySlot": 5}
            )[0]
        )
        out = vault.mutate_prompts(
            lambda d: vault.upsert_prompt(
                d, None, {"title": "B", "content": "2", "hotkeySlot": 5}
            )[0]
        )
        slots = {p["title"]: p["hotkeySlot"] for p in out}
        self.assertEqual(slots["B"], 5)
        self.assertEqual(slots["A"], 0)

    def test_export_copy(self) -> None:
        vault.mutate_prompts(
            lambda d: vault.upsert_prompt(d, None, {"title": "A", "content": "c"})[0]
        )
        dest = self.tmp / "backup-out.json"
        vault.export_copy(dest)
        self.assertTrue(dest.is_file())
        self.assertEqual(oct(dest.stat().st_mode & 0o777), "0o600")
        data = json.loads(dest.read_text(encoding="utf-8"))
        self.assertEqual(len(data["prompts"]), 1)


if __name__ == "__main__":
    unittest.main()
