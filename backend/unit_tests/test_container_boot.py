"""Execute the shipped entrypoints; record child commands instead of touching a DB."""
import os
import shutil
import subprocess
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
API = "-m uvicorn app.main:app --host 0.0.0.0 --port 8123"
WAIT = "-m scripts.wait_for_database"


@pytest.mark.parametrize(("script", "flags", "expected", "exit_code"), [
    ("entrypoint.sh", {}, [API], 0),
    ("entrypoint.sh", {"BOOTSTRAP_SCHEMA_REVISION": "unexpected"}, [API], 0),
    ("entrypoint.sh", {"RUN_MIGRATIONS_ON_BOOT": "true"},
     [WAIT, "-m scripts.migrate_with_lock", API], 0),
    ("entrypoint.sh", {"BOOTSTRAP_SCHEMA_REVISION": "0017_toss_practice_rewards"},
     [WAIT, "-m scripts.migrate_practice_once", API], 0),
    ("entrypoint.sh", {"BOOTSTRAP_SCHEMA_REVISION": "0018_personal_tools"},
     [WAIT, "-m scripts.migrate_personal_once", API], 0),
    ("entrypoint.sh", {"RUN_MIGRATIONS_ON_BOOT": "true", "FAIL_MODULE": "scripts.migrate_with_lock"},
     [WAIT, "-m scripts.migrate_with_lock"], 17),
    ("worker-entrypoint.sh", {"RUN_MIGRATIONS_ON_BOOT": "true"},
     ["-m uvicorn app.worker:app --host 0.0.0.0 --port 8123"], 0),
])
def test_boot_commands(tmp_path, script, flags, expected, exit_code):
    shell = os.environ.get("STOCKPILOT_TEST_SH") or shutil.which("sh")
    if not shell:
        pytest.skip("A POSIX shell is required to execute the container entrypoint")
    (tmp_path / "boot.sh").write_bytes((BACKEND / script).read_bytes().replace(b"\r\n", b"\n"))
    stub = tmp_path / "python"
    stub.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> called\n'
                    'if [ "$2" = "${FAIL_MODULE:-none}" ]; then exit 17; fi\n',
                    encoding="ascii", newline="\n")
    stub.chmod(0o755)
    env = {k: v for k, v in os.environ.items() if k in ("PATH", "SYSTEMROOT", "SystemRoot", "WINDIR")}
    env.update(PORT="8123", DATABASE_URL="postgresql://invalid.invalid/test", **flags)
    result = subprocess.run([shell, "-c", 'PATH="$PWD:$PATH"; . ./boot.sh'],
                            cwd=tmp_path, env=env, capture_output=True, timeout=10)
    assert result.returncode == exit_code, result.stderr
    assert (tmp_path / "called").read_text().splitlines() == expected
