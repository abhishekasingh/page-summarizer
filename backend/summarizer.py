"""
summarizer.py — LLM provider abstraction for PageSummarizer.

Defines the LLMProvider abstract base class and the concrete GeminiProvider
implementation. Swapping LLM backends only requires implementing the abstract
interface and updating the provider instantiated in main.py.
"""

from __future__ import annotations

import asyncio
import logging
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass

import google.generativeai as genai

from config import settings

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Data model returned by every provider
# ---------------------------------------------------------------------------

@dataclass
class SummaryResult:
    """Structured output produced by any LLM provider."""
    summary: str          # 2-3 sentence plain-text summary
    bullets: list[str]    # 3-5 key takeaways
    reading_time_saved: str  # e.g. "~2 min"
    model: str            # identifier of the model that produced this result


# ---------------------------------------------------------------------------
# Abstract base class — provider interface
# ---------------------------------------------------------------------------

class LLMProvider(ABC):
    """
    Abstract LLM provider.  Implement this to add a new backend (e.g. OpenAI,
    Anthropic, Ollama) without touching any other file.
    """

    @abstractmethod
    async def summarize(self, text: str) -> SummaryResult:
        """
        Summarize *text* and return a structured SummaryResult.

        Args:
            text: Plain-text content extracted from the page (already stripped
                  of HTML and boilerplate by the client widget).

        Returns:
            SummaryResult with summary, bullets, reading_time_saved, model.

        Raises:
            LLMError: on any provider-level failure.
        """
        ...


class LLMError(Exception):
    """Raised when an LLM provider call fails in a handled way."""


# ---------------------------------------------------------------------------
# Gemini provider (default)
# ---------------------------------------------------------------------------

# System prompt sent to Gemini before the user message.
_SYSTEM_PROMPT = """\
You are a helpful assistant that summarises web page content for readers.
Given extracted plain text from a web page, produce a JSON object with exactly
these keys (no extra keys, no markdown fences):

{
  "summary": "<2-3 sentence plain-English summary of the page>",
  "bullets": ["<key point 1>", "<key point 2>", "<key point 3>"],
  "reading_time_saved": "<estimated reading time, e.g. '~2 min'>"
}

Rules:
- summary: 2-3 complete sentences, neutral tone, no bullet chars.
- bullets: between 3 and 5 items; each ≤ 20 words; start with a capital letter.
- reading_time_saved: estimate based on ~200 words per minute reading speed.
- Output ONLY the raw JSON object — no markdown, no preamble, no explanation.
"""

_BULLET_RE = re.compile(r'"bullets"\s*:\s*\[([^\]]*)\]', re.DOTALL)
_SUMMARY_RE = re.compile(r'"summary"\s*:\s*"([^"]*)"')
_TIME_RE = re.compile(r'"reading_time_saved"\s*:\s*"([^"]*)"')


def _estimate_reading_time(text: str) -> str:
    """Fallback reading-time estimator (200 wpm)."""
    words = len(text.split())
    minutes = max(1, round(words / 200))
    return f"~{minutes} min"


def _parse_gemini_response(raw: str, text: str) -> SummaryResult:
    """
    Parse the raw text response from Gemini into a SummaryResult.

    Tries json.loads first; falls back to regex extraction if Gemini wraps
    the JSON in markdown fences or adds extra whitespace.
    """
    import json

    # Strip markdown fences if present
    cleaned = re.sub(r"^```[a-z]*\n?", "", raw.strip(), flags=re.MULTILINE)
    cleaned = re.sub(r"```$", "", cleaned.strip())

    try:
        data = json.loads(cleaned)
        bullets = data.get("bullets", [])
        if isinstance(bullets, list):
            bullets = [str(b) for b in bullets]
        return SummaryResult(
            summary=str(data.get("summary", "")).strip(),
            bullets=bullets,
            reading_time_saved=str(
                data.get("reading_time_saved", _estimate_reading_time(text))
            ).strip(),
            model="gemini",
        )
    except (json.JSONDecodeError, KeyError, TypeError):
        logger.warning("JSON parse failed, falling back to regex extraction")

    # Regex fallback
    summary_m = _SUMMARY_RE.search(raw)
    time_m = _TIME_RE.search(raw)
    bullet_m = _BULLET_RE.search(raw)

    summary = summary_m.group(1).strip() if summary_m else "Summary unavailable."
    reading_time = (
        time_m.group(1).strip() if time_m else _estimate_reading_time(text)
    )

    bullets: list[str] = []
    if bullet_m:
        raw_bullets = bullet_m.group(1)
        bullets = [
            b.strip().strip('"').strip("'")
            for b in raw_bullets.split('",')
            if b.strip().strip('"').strip("'")
        ]

    if not bullets:
        bullets = ["Key points could not be extracted."]

    return SummaryResult(
        summary=summary,
        bullets=bullets,
        reading_time_saved=reading_time,
        model="gemini",
    )


class GeminiProvider(LLMProvider):
    """
    LLM provider backed by Google Gemini (AI Studio key via GEMINI_API_KEY).

    Uses the `google-generativeai` SDK.  To switch to Vertex AI, replace
    the genai.configure() call with vertexai initialisation and use
    `vertexai.generative_models.GenerativeModel`.
    """

    MODEL_NAME = "gemini-2.0-flash"
    TIMEOUT_SECONDS = 30

    def __init__(self) -> None:
        if not settings.gemini_api_key:
            raise RuntimeError(
                "GEMINI_API_KEY environment variable is not set. "
                "See .env.example for configuration instructions."
            )
        genai.configure(api_key=settings.gemini_api_key)
        self._model = genai.GenerativeModel(
            model_name=self.MODEL_NAME,
            system_instruction=_SYSTEM_PROMPT,
            generation_config=genai.GenerationConfig(
                temperature=0.3,          # low temperature → consistent outputs
                max_output_tokens=512,
            ),
        )
        logger.info("GeminiProvider initialised with model=%s", self.MODEL_NAME)

    async def summarize(self, text: str) -> SummaryResult:
        """Call Gemini and return a parsed SummaryResult."""
        user_message = f"Please summarise the following page content:\n\n{text}"

        try:
            response = await asyncio.wait_for(
                asyncio.to_thread(self._model.generate_content, user_message),
                timeout=self.TIMEOUT_SECONDS,
            )
        except asyncio.TimeoutError as exc:
            raise LLMError(
                f"Gemini did not respond within {self.TIMEOUT_SECONDS}s"
            ) from exc
        except Exception as exc:
            raise LLMError(f"Gemini API error: {exc}") from exc

        raw = response.text
        logger.debug("Gemini raw response: %s", raw[:200])
        return _parse_gemini_response(raw, text)
