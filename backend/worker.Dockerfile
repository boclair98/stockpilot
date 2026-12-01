FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

ENV UV_NO_CACHE=1 PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=/app PATH="/app/.venv/bin:$PATH"
WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project

COPY app/ /app/app/
COPY scripts/ /app/scripts/
COPY alembic/ /app/alembic/
COPY alembic.ini worker-entrypoint.sh /app/

RUN test -s /app/app/worker.py && chmod a+rx /app && chmod -R a+rX app scripts alembic && \
    chmod a+r alembic.ini && sed -i 's/\r$//' worker-entrypoint.sh && chmod 755 worker-entrypoint.sh && \
    useradd --system --no-create-home --uid 1001 appuser

USER appuser
RUN test -r /app/app/worker.py && python -c "import uvicorn; from app.worker import app; assert app"

ENTRYPOINT ["./worker-entrypoint.sh"]
