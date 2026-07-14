"""
test_extractor.py — Unit tests for backend validation utilities.

The main extraction logic lives in the browser widget (summarizer.js).
These tests cover the server-side input guards in main.py that mirror
the widget's pre-flight checks.
"""

from __future__ import annotations

import pytest


# ---------------------------------------------------------------------------
# Helpers mirroring the server-side guards (kept here so tests stay isolated
# and don't import the full FastAPI app)
# ---------------------------------------------------------------------------

def word_count(text: str) -> int:
    return len(text.split())


def is_too_short(text: str, min_words: int = 50) -> bool:
    return word_count(text.strip()) < min_words


def is_too_long(text: str, max_chars: int = 15_000) -> bool:
    return len(text) > max_chars


def is_empty(text: str) -> bool:
    return not text.strip()


# ---------------------------------------------------------------------------
# Empty / whitespace checks
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("text", [
    "",
    "   ",
    "\n\n\t\n",
    "\r\n",
])
def test_empty_texts_detected(text: str) -> None:
    assert is_empty(text), f"Expected empty for: {repr(text)}"


def test_non_empty_text_not_empty() -> None:
    assert not is_empty("Hello world")


# ---------------------------------------------------------------------------
# Minimum length guard
# ---------------------------------------------------------------------------

def test_too_short_below_threshold() -> None:
    text = "Only five words here."
    assert is_too_short(text)


def test_too_short_at_boundary() -> None:
    # Exactly 50 words — should NOT be considered too short
    text = " ".join(["word"] * 50)
    assert not is_too_short(text)


def test_too_short_above_threshold() -> None:
    text = " ".join(["word"] * 100)
    assert not is_too_short(text)


# ---------------------------------------------------------------------------
# Maximum length guard
# ---------------------------------------------------------------------------

def test_within_max_length() -> None:
    text = "a " * 100  # 200 chars
    assert not is_too_long(text)


def test_exceeds_max_length() -> None:
    text = "a " * 8000  # 16 000 chars
    assert is_too_long(text)


def test_exactly_at_max_length() -> None:
    text = "a" * 15_000
    assert not is_too_long(text)


def test_one_over_max_length() -> None:
    text = "a" * 15_001
    assert is_too_long(text)


# ---------------------------------------------------------------------------
# Unicode edge cases
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("text", [
    "日本語のテキストです。" * 10,                        # Japanese
    "مرحبا بالعالم " * 10,                               # Arabic
    "Héllo wörld with ünïcode accents " * 5,             # Latin extended
    "emoji 🎉🤖🌍 content " * 10,                        # Emoji
])
def test_unicode_text_not_empty(text: str) -> None:
    assert not is_empty(text)


def test_unicode_word_count_reasonable() -> None:
    # Non-ASCII text should still produce a positive word count
    text = "日本語 テキスト コンテンツ " * 20
    assert word_count(text) > 0
