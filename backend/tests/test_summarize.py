"""
test_summarize.py — Integration tests for the POST /summarize endpoint.

Uses FastAPI's TestClient (synchronous) and mocks the LLM provider so
no real Gemini calls are made during CI.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from unittest.mock import AsyncMock, MagicMock, patch

# Patch the LLM provider before importing the app so the GeminiProvider
# constructor (which checks for GEMINI_API_KEY) is never called.
_mock_provider = MagicMock()
_mock_provider.summarize = AsyncMock(
    return_value=MagicMock(
        summary="This is a test summary.",
        bullets=["Point A", "Point B", "Point C"],
        reading_time_saved="~1 min",
        model="mock",
    )
)


@pytest.fixture(scope="module")
def client():
    """Return a TestClient with the LLM provider mocked out."""
    with patch("main._llm_provider", _mock_provider):
        from main import app
        with TestClient(app) as c:
            yield c


VALID_TEXT = " ".join(["word"] * 100)  # 100 words — above the 50-word minimum
VALID_PAYLOAD = {
    "text": VALID_TEXT,
    "url": "https://example.com/article",
    "api_key": "demo",
}


# ---------------------------------------------------------------------------
# Happy path
# ---------------------------------------------------------------------------

def test_summarize_returns_200(client: TestClient) -> None:
    resp = client.post("/summarize", json=VALID_PAYLOAD)
    assert resp.status_code == 200
    data = resp.json()
    assert "summary" in data
    assert "bullets" in data
    assert isinstance(data["bullets"], list)
    assert "reading_time_saved" in data
    assert "model" in data


def test_health_returns_ok(client: TestClient) -> None:
    resp = client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


# ---------------------------------------------------------------------------
# Auth
# ---------------------------------------------------------------------------

def test_wrong_api_key_returns_401(client: TestClient) -> None:
    payload = {**VALID_PAYLOAD, "api_key": "wrong-key"}
    resp = client.post("/summarize", json=payload)
    assert resp.status_code == 401


def test_missing_api_key_returns_401(client: TestClient) -> None:
    payload = {k: v for k, v in VALID_PAYLOAD.items() if k != "api_key"}
    resp = client.post("/summarize", json=payload)
    # api_key defaults to "" in the model → mismatch → 401
    assert resp.status_code == 401


# ---------------------------------------------------------------------------
# Input validation
# ---------------------------------------------------------------------------

def test_empty_text_returns_422(client: TestClient) -> None:
    payload = {**VALID_PAYLOAD, "text": ""}
    resp = client.post("/summarize", json=payload)
    assert resp.status_code == 422


def test_whitespace_only_text_returns_422(client: TestClient) -> None:
    payload = {**VALID_PAYLOAD, "text": "   \n\t  "}
    resp = client.post("/summarize", json=payload)
    assert resp.status_code == 422


def test_too_short_text_returns_400(client: TestClient) -> None:
    payload = {**VALID_PAYLOAD, "text": "Only a few words here."}
    resp = client.post("/summarize", json=payload)
    assert resp.status_code == 400
    assert "too short" in resp.json()["detail"].lower()


def test_oversized_text_returns_413(client: TestClient) -> None:
    # Generate text that exceeds MAX_INPUT_CHARS (default 15 000)
    long_text = "a " * 8000  # ~16 000 chars
    payload = {**VALID_PAYLOAD, "text": long_text}
    resp = client.post("/summarize", json=payload)
    assert resp.status_code == 413


# ---------------------------------------------------------------------------
# LLM error handling
# ---------------------------------------------------------------------------

def test_llm_error_returns_502(client: TestClient) -> None:
    from summarizer import LLMError

    _mock_provider.summarize = AsyncMock(side_effect=LLMError("Timeout"))
    try:
        resp = client.post("/summarize", json=VALID_PAYLOAD)
        assert resp.status_code == 502
        assert "LLM provider error" in resp.json()["detail"]
    finally:
        # Restore the happy-path mock for other tests
        _mock_provider.summarize = AsyncMock(
            return_value=MagicMock(
                summary="Restored summary.",
                bullets=["Point A"],
                reading_time_saved="~1 min",
                model="mock",
            )
        )
