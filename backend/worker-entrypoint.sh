#!/bin/sh
set -e

# Workers do not run schema migrations. Apply migrations once before a
# rollout, then let every worker start immediately and use readiness checks.
echo "stockpilot-worker: starting HTTP process" >&2
exec python -m uvicorn app.worker:app --host 0.0.0.0 --port "${PORT:-8001}"
