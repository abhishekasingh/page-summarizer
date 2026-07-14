"""
config.py — Application settings loaded from environment variables.

Uses pydantic-settings so all config is validated at startup and documented
in one place.  Load order: environment variables > .env file > defaults.
"""

from __future__ import annotations

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Gemini AI Studio API key
    gemini_api_key: str = ""

    # Shared secret validated on every /summarize request.
    # In DEBUG mode this check is bypassed.
    widget_api_key: str = "demo"

    # Server
    port: int = 8080
    log_level: str = "INFO"

    # Input guard — prevent oversized prompts
    max_input_chars: int = 15_000

    # CORS — comma-separated origins, or "*" for all
    allowed_origins: str = "*"

    # Debug mode — verbose logging, skip API key validation
    debug: bool = False

    @field_validator("allowed_origins")
    @classmethod
    def parse_origins(cls, v: str) -> str:
        # Normalise whitespace around commas
        return ",".join(o.strip() for o in v.split(",") if o.strip())

    @property
    def origins_list(self) -> list[str]:
        """Return allowed_origins as a Python list."""
        if self.allowed_origins == "*":
            return ["*"]
        return [o for o in self.allowed_origins.split(",") if o]


# Module-level singleton — import this everywhere
settings = Settings()
