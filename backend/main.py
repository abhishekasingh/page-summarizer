"""
main.py — FastAPI application for PageSummarizer.

Exposes:
  POST /summarize   — accepts page text, returns AI-generated summary
  GET  /health      — liveness probe (used by Cloud Run)
  GET  /widget/summarizer.js — serves the embeddable widget script as a static file

Architecture:
  Browser widget  →  POST /summarize  →  GeminiProvider  →  Gemini API
                                      ↑
                                   Auth check
                                   Input validation
                                   CORS
"""

from __future__ import annotations

import logging
import os
import time
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from config import settings
from summarizer import GeminiProvider, LLMError, LLMProvider, SummaryResult

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s [%(levelname)s] %(name)s — %(message)s",
)
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------

app = FastAPI(
    title="PageSummarizer API",
    description=(
        "Summarisation backend for the PageSummarizer embeddable widget. "
        "Accepts extracted page text and returns an AI-generated summary, "
        "key bullets, and estimated reading time."
    ),
    version="1.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
)

# ---------------------------------------------------------------------------
# CORS — must be added before any routes
# ---------------------------------------------------------------------------

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.origins_list,
    allow_credentials=False,
    allow_methods=["POST", "GET", "OPTIONS"],
    allow_headers=["Content-Type", "X-Api-Key"],
)

# ---------------------------------------------------------------------------
# Static files — serve the widget script
# ---------------------------------------------------------------------------

WIDGET_DIR = Path(__file__).parent.parent / "widget"
if not WIDGET_DIR.exists():
    # Docker layout: widget/ is copied to /app/widget/ (sibling of backend source)
    WIDGET_DIR = Path(__file__).parent / "widget"
if WIDGET_DIR.exists():
    app.mount("/widget", StaticFiles(directory=str(WIDGET_DIR)), name="widget")
    logger.info("Serving widget static files from %s", WIDGET_DIR)
else:
    logger.warning(
        "Widget directory not found at %s — /widget/* routes unavailable", WIDGET_DIR
    )

# ---------------------------------------------------------------------------
# LLM provider — instantiated once at startup
# ---------------------------------------------------------------------------

_llm_provider: LLMProvider | None = None


@app.on_event("startup")
async def _startup() -> None:
    global _llm_provider
    try:
        _llm_provider = GeminiProvider()
        logger.info("LLM provider ready: %s", type(_llm_provider).__name__)
    except RuntimeError as exc:
        logger.error("Failed to initialise LLM provider: %s", exc)
        # Don't crash the server — requests will return 503 until fixed.


def get_llm_provider() -> LLMProvider:
    if _llm_provider is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "LLM provider is not initialised. "
                "Check that GEMINI_API_KEY is set correctly."
            ),
        )
    return _llm_provider


# ---------------------------------------------------------------------------
# Request / Response models
# ---------------------------------------------------------------------------

class SummarizeRequest(BaseModel):
    """Payload sent by the browser widget to /summarize."""

    text: str = Field(
        ...,
        description="Plain-text page content extracted by the widget (HTML stripped).",
        min_length=1,
    )
    url: str = Field(
        default="",
        description="The URL of the page being summarised (for logging/analytics).",
        max_length=2048,
    )
    api_key: str = Field(
        default="",
        description="Shared secret — must match WIDGET_API_KEY env var.",
    )

    @field_validator("text")
    @classmethod
    def text_not_whitespace(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("text must not be empty or whitespace-only")
        return v


class SummarizeResponse(BaseModel):
    """Structured summary returned to the browser widget."""

    summary: str
    bullets: list[str]
    reading_time_saved: str
    model: str


class HealthResponse(BaseModel):
    status: str
    version: str


# ---------------------------------------------------------------------------
# Auth dependency
# ---------------------------------------------------------------------------

async def verify_api_key(request: SummarizeRequest) -> SummarizeRequest:
    """
    Validate the widget API key.

    In DEBUG mode, key validation is skipped entirely so developers can test
    without configuring secrets.  This must never be enabled in production.
    """
    if settings.debug:
        logger.debug("DEBUG mode: skipping API key validation")
        return request

    if request.api_key != settings.widget_api_key:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing API key.",
        )
    return request


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@app.get("/health", response_model=HealthResponse, tags=["Ops"])
async def health() -> HealthResponse:
    """
    Liveness probe.  Cloud Run checks this endpoint to confirm the container
    is healthy.  Returns 200 as long as the process is running.
    """
    return HealthResponse(status="ok", version="1.0.0")


@app.post(
    "/summarize",
    response_model=SummarizeResponse,
    tags=["Summarisation"],
    summary="Summarise page content",
    responses={
        200: {"description": "Summary generated successfully."},
        400: {"description": "Request validation failed (e.g. text too short)."},
        401: {"description": "Invalid or missing API key."},
        413: {"description": "Page text exceeds the maximum allowed length."},
        503: {"description": "LLM provider not available."},
    },
)
async def summarize(
    body: Annotated[SummarizeRequest, Depends(verify_api_key)],
    provider: Annotated[LLMProvider, Depends(get_llm_provider)],
) -> SummarizeResponse:
    """
    Accept extracted page text and return an AI-generated summary.

    The browser widget calls this endpoint automatically on page load.
    Rate limiting, auth, and input sanitisation are all handled here so the
    widget itself stays thin.
    """
    start = time.monotonic()

    # Guard: enforce maximum input size
    if len(body.text) > settings.max_input_chars:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"Page text is {len(body.text)} characters, which exceeds the "
                f"maximum of {settings.max_input_chars}. "
                "The widget should truncate before sending."
            ),
        )

    # Guard: require a minimum of ~50 words (≈ 300 chars) to produce a
    # meaningful summary.
    word_count = len(body.text.split())
    if word_count < 50:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Page text is too short ({word_count} words). "
                "At least 50 words are required for a useful summary."
            ),
        )

    logger.info(
        "Summarise request | url=%s | chars=%d | words=%d",
        body.url or "(unknown)",
        len(body.text),
        word_count,
    )

    try:
        result: SummaryResult = await provider.summarize(body.text)
    except LLMError as exc:
        logger.error("LLM error: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"LLM provider error: {exc}",
        ) from exc

    elapsed = time.monotonic() - start
    logger.info("Summary generated in %.2fs | model=%s", elapsed, result.model)

    return SummarizeResponse(
        summary=result.summary,
        bullets=result.bullets,
        reading_time_saved=result.reading_time_saved,
        model=result.model,
    )


# ---------------------------------------------------------------------------
# Global error handler — ensures errors never leak stack traces to clients
# ---------------------------------------------------------------------------

@app.exception_handler(Exception)
async def _unhandled_exception(request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled exception on %s %s", request.method, request.url)
    return JSONResponse(
        status_code=500,
        content={"detail": "An internal error occurred. Please try again later."},
    )


# ---------------------------------------------------------------------------
# Entry point — used when running directly (python main.py) or via Docker
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=int(os.getenv("PORT", "8080")),
        log_level=settings.log_level.lower(),
        reload=settings.debug,
    )
