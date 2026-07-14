# ============================================================
# PageSummarizer Backend — Dockerfile
# ============================================================
# Multi-stage build:
#   stage 1 (builder) — install Python deps into a venv
#   stage 2 (runtime) — copy only the venv + source, no build tools
#
# This keeps the final image small and free of pip/gcc.
# ============================================================

# ---- Stage 1: builder ----------------------------------------
FROM python:3.12-slim AS builder

WORKDIR /build

# Install build dependencies (some packages need gcc)
RUN apt-get update && apt-get install -y --no-install-recommends gcc && \
    rm -rf /var/lib/apt/lists/*

# Create an isolated virtual environment
RUN python -m venv /build/venv
ENV PATH="/build/venv/bin:$PATH"

# Install Python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt


# ---- Stage 2: runtime ----------------------------------------
FROM python:3.12-slim AS runtime

# Non-root user for security
RUN addgroup --system appgroup && adduser --system --ingroup appgroup appuser

WORKDIR /app

# Copy virtual environment from builder
COPY --from=builder /build/venv /app/venv
ENV PATH="/app/venv/bin:$PATH"

# Copy backend source (build context is the repo root)
COPY backend/ .

# Copy the widget directory so Cloud Run can serve summarizer.js
COPY widget/ /app/widget/

# Switch to non-root user
USER appuser

# Cloud Run sets PORT automatically; default to 8080
ENV PORT=8080
EXPOSE $PORT

# Health check — Cloud Run will also perform its own TCP probe
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:${PORT}/health')"

# Start uvicorn using the PORT env var
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT}"]
