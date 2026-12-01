FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

ENV UV_NO_CACHE=1 PYTHONUNBUFFERED=1 PATH="/app/.venv/bin:$PATH"
WORKDIR /app

COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-install-project

COPY . .

RUN sed -i 's/\r$//' worker-entrypoint.sh && chmod +x worker-entrypoint.sh && \
    useradd --system --no-create-home --uid 1001 appuser

USER appuser
RUN python -c "import uvicorn; from app.worker import app; assert app"

ENTRYPOINT ["./worker-entrypoint.sh"]
