"""Reject legacy client files in a complete web Git snapshot (no working-tree scan)."""

import argparse
import re
import subprocess
import sys
import unicodedata
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# Git blob IDs from 88221535db9a31e9c6b58f5c07b577fc801f7d3e, LF and CRLF.
# Pin them here so shallow CI checkouts never need to fetch the old client.
LEGACY_BLOBS = frozenset("""
b38ffc19ba6e5efb24857cda09a0a41ca9217fbd 7855c5b5808c675a51c902c2b26e03d8bf3d8f67
d1d7b908f87ed9c6d9b9bcb57240dcc95bfeefb0 fa408288740b21aa1f8b198ed4e211ca9d6b88ff
628ac9c9ff0d22658f3e2912347162f036306c94 f299b808e157d230f41cf912483d3f979efd46a1
731409e1faa5afbdfac7387663547bf97d74ae7a efc8bbe77fc6ae9ae7cd5f8c7c37422e0de3936e
8d88d6d804c219b3ab53cdfe2ad3e2e5e2029239 3d50b10b1a5eaf743d5b1434e2f6dacb2d9c5750
afce669a35b45dfb36edb94e6e38c1b1a80958f8 ea034ab47a21d0672ad0fdc0188020168e6d4634
d8d715eb77fdda5117be37656460c36d896342c3 aaadca86cf8de3b6750e069c7eea3fba03f3a95a
6eecdbace03a76a2e7427bda9f1ea46ffc3cfa48 f1eb64c4a744f7b670b7e0e87c9de4ac2b078a99
358970169a500e80c018c66509599f440b52a499 9eb8fbb09e6beba24fd080bf000c20f75781ea8e
4179adadb3484be516a6340021989a65fa9bcc97 0bd9bc22e7c8b989472b6b592145bd9399cf11b1
824a79d7d8877ad3a86ffa005fae102fd22fdb8e 37f70d05acb67ff0ab9bf1a55d70eff80c5d83f0
859744c4fec734be0fe6430dd5de2a238911dc0d 210ac57ebb3164ad1e8a79d9d53685b9706e4298
11f02fe2a0061d6e6e1f271b21da95423b448b32 7d0ff9efa9d6b0fd823a2f371308a9f92c7771c1
e92031cddfd2dc331d2cd9409411a68493f124f9 aca5a4855f55719895fdd78f9755584ac3f56426
272cdab8dcf9a600be6504790cca1b706c4535c4 ec29e3724f1fb70ef28f59bdb806237907cbcb75
""".split())

# This one-line declaration is shared by otherwise unrelated Vite projects.
VITE_DECLARATION = {
    "11f02fe2a0061d6e6e1f271b21da95423b448b32",
    "7d0ff9efa9d6b0fd823a2f371308a9f92c7771c1",
}


def violation(path: bytes, oid: str) -> str | None:
    name = unicodedata.normalize("NFKC", path.decode("utf-8", "surrogateescape")).casefold()
    parts = [p.rstrip(" .") for p in name.replace("\\", "/").split("/")]
    if any(re.sub(r"[-_\s.]+", "", p) == "appsintoss" for p in parts):
        return "reserved app path"
    if parts[-1].endswith(".ait"):
        return "app bundle"
    if oid in LEGACY_BLOBS:
        if oid in VITE_DECLARATION and parts[-1] == "vite-env.d.ts":
            return None
        return "legacy file copy"
    return None


def inspect_snapshot(data: bytes, *, index: bool) -> tuple[int, Counter]:
    if not data or not data.endswith(b"\0"):
        raise ValueError("Missing or incomplete Git listing")
    failures = Counter()
    entries = data[:-1].split(b"\0")
    for entry in entries:
        metadata, path = entry.split(b"\t", 1)
        mode, second, third = metadata.decode("ascii").split()
        if index and third != "0":
            raise ValueError("Unmerged index")
        oid = second if index else third
        if not path or not re.fullmatch("[0-9a-f]{40}", oid) or mode == "040000":
            raise ValueError("Expected a complete SHA-1 Git snapshot")
        reason = violation(path, oid)
        if reason:
            failures[reason] += 1
    return len(entries), failures


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--index", action="store_true", help="check all staged entries")
    source.add_argument("--head", action="store_true", help="check the checked-out commit")
    args = parser.parse_args()
    command = (["ls-files", "--stage", "-z"] if args.index
               else ["ls-tree", "-r", "-z", "--full-tree", "HEAD"])
    try:
        data = subprocess.check_output(
            ["git", "--no-replace-objects", *command], cwd=ROOT, stderr=subprocess.PIPE
        )
        total, failures = inspect_snapshot(data, index=args.index)
    except (OSError, ValueError, subprocess.CalledProcessError):
        print("Web tree unreadable. Check Git and resolve any index conflicts.", file=sys.stderr)
        return 2

    # Avoid logging paths, file contents or user-controlled workflow commands.
    print(f"Web tree checked: {total} entries")
    for reason, count in sorted(failures.items()):
        print(f"Blocked {reason}: {count}", file=sys.stderr)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
