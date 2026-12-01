#!/bin/sh
set -e

# Normal replica boots do not mutate the DB. Let /health/ready test its
# availability; a sleeping DB should not hold up /health/live.
if [ "${RUN_MIGRATIONS_ON_BOOT:-false}" = "true" ] || \
   [ "${BOOTSTRAP_SCHEMA_REVISION:-}" = "0017_toss_practice_rewards" ] || \
   [ "${BOOTSTRAP_SCHEMA_REVISION:-}" = "0018_personal_tools" ]; then
  echo "stockpilot-api: checking database before schema step" >&2
  python -m scripts.wait_for_database
fi

if [ "${RUN_MIGRATIONS_ON_BOOT:-false}" = "true" ]; then
  python -m scripts.migrate_with_lock
fi

if [ "${BOOTSTRAP_SCHEMA_REVISION:-}" = "0017_toss_practice_rewards" ]; then
  python -m scripts.migrate_practice_once
fi

if [ "${BOOTSTRAP_SCHEMA_REVISION:-}" = "0018_personal_tools" ]; then
  python -m scripts.migrate_personal_once
fi

echo "stockpilot-api: starting HTTP process" >&2
exec python -m uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}"
