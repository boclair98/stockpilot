"""Regression checks for the web source boundary. Uses only synthetic Git data."""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from check_web_tree import LEGACY_BLOBS, ROOT, VITE_DECLARATION, inspect_snapshot, violation


class WebTreeTest(unittest.TestCase):
    def test_ordinary_paths_and_shared_apis(self):
        for name in (
            "backend/app/routes/toss_game.py", "backend/app/services/toss_auth.py",
            "frontend/trial/browser.mjs", "docs/apps-in-toss-guide.md",
            "another-app/src/App.tsx", "another-app/vite.config.ts", "bundle.ait.txt",
        ):
            self.assertIsNone(violation(name.encode(), "1" * 40))
        for oid in VITE_DECLARATION:
            self.assertIsNone(violation(b"other/src/vite-env.d.ts", oid))
            self.assertIsNotNone(violation(b"apps-in-toss/src/vite-env.d.ts", oid))

    def test_case_separators_nested_paths_and_bundles(self):
        for name in (
            "APPS-IN-TOSS/new.txt", "frontend/public/apps_in_toss/new.js",
            "trial/AppsInToss/x", r"build\apps-in-toss\x", "apps-in-toss. /file",
            "apps－in－toss/src/App.tsx", "payload.AiT", "tmp/something.ait. ",
        ):
            self.assertIsNotNone(violation(name.encode(), "1" * 40))

    def test_renaming_cannot_hide_legacy_blobs(self):
        self.assertEqual(len(LEGACY_BLOBS), 30)
        for oid in LEGACY_BLOBS:
            self.assertEqual(violation(b"frontend/public/renamed.txt", oid), "legacy file copy")

    def test_invalid_or_unresolved_snapshot_fails_closed(self):
        for data in (b"", b"truncated", b"100644 " + b"1" * 40 + b" 2\tx\0"):
            with self.assertRaises(ValueError):
                inspect_snapshot(data, index=True)

    def test_forced_add_survives_an_unrelated_change(self):
        # Never inherit a developer's index, hooks or object store.
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("GIT_")}
        env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            def git(*args):
                return subprocess.check_output(["git", *args], cwd=root, env=env)

            git("init", "--quiet", "--object-format=sha1")
            self.assertEqual(Path(git("rev-parse", "--show-toplevel").decode().strip()).resolve(),
                             root.resolve())
            (root / ".gitignore").write_bytes((ROOT / ".gitignore").read_bytes())
            source = "apps-in-toss/src/sample.txt"
            (root / source).parent.mkdir(parents=True)
            (root / source).write_bytes(b"synthetic")
            git("check-ignore", "--", source)
            git("add", "--force", "--", source)
            (root / "ordinary.txt").write_bytes(b"apps-in-toss is documentation")
            git("add", "--", "ordinary.txt")
            tree = git("write-tree").decode().strip()
            for index, data in (
                (True, git("ls-files", "--stage", "-z")),
                (False, git("ls-tree", "-r", "-z", "--full-tree", tree)),
            ):
                total, blocked = inspect_snapshot(data, index=index)
                self.assertEqual(total, 2)
                self.assertEqual(blocked, {"reserved app path": 1})


if __name__ == "__main__":
    unittest.main()
