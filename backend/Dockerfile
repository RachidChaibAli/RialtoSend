# Stage 1: resolve dependencies with uv from the lockfile
FROM python:3.12-slim AS builder

WORKDIR /app

COPY --from=ghcr.io/astral-sh/uv:0.12.13 /uv /uvx /bin/

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-install-project --no-dev

# Stage 2: runtime image
FROM python:3.12-slim AS runner

WORKDIR /app

COPY --from=builder /app/.venv /app/.venv
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONPATH="/app/src" \
    PYTHONDONTWRITEBYTECODE=1 \
    LOG_LEVEL=INFO

COPY src/ ./src/
COPY pyproject.toml ./

EXPOSE 8000

# No root at runtime; the root filesystem is read-only in compose
USER 10001

# Single worker on purpose: sessions live in process memory
# --ws-max-size drops frames over 64 KiB before they are buffered (MAX_MESSAGE_SIZE_BYTES)
# --ws-ping-* drop connections that stop answering (PING_INTERVAL_S, PING_TIMEOUT_S)
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000", "--ws-max-size", "65536", "--ws-ping-interval", "20", "--ws-ping-timeout", "20"]
