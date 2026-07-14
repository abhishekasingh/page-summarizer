# Contributing to PageSummarizer

Thank you for your interest in contributing! This is an open-source project and
all contributions are welcome — bug fixes, new features, documentation improvements,
and demo content additions.

---

## Code of Conduct

Be kind. We follow the [Contributor Covenant](https://www.contributor-covenant.org/)
code of conduct. Treat all contributors and users with respect.

---

## Ways to Contribute

| Type | Examples |
|---|---|
| 🐛 Bug fixes | Fix extraction edge cases, API error handling, Shadow DOM quirks |
| ✨ Features | New `data-*` config options, themes, i18n, new LLM providers |
| 📖 Docs | Improve README, add deployment walkthroughs, fix typos |
| 🎨 Demo pages | Add new realistic blog page examples to `/demo` |
| 🧪 Tests | Expand unit and integration test coverage |

---

## Getting Started

### 1. Fork and clone

```bash
git clone https://github.com/your-org/page-summarizer.git
cd page-summarizer
```

### 2. Set up the backend

```bash
cd backend
python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp ../.env.example ../.env
# Edit .env and add your GEMINI_API_KEY
python main.py
```

### 3. Serve the demo pages

In a separate terminal from the project root:

```bash
python -m http.server 3000
# Open http://localhost:3000/demo/
```

### 4. Run the tests

```bash
cd backend
pytest tests/ -v
```

---

## Pull Request Guidelines

1. **One PR per logical change.** Keep PRs focused and small — easier to review.
2. **All tests must pass.** Run `pytest tests/ -v` before opening a PR.
3. **Add tests for new logic.** New backend features should include corresponding
   test cases in `backend/tests/`.
4. **Widget changes must be backward-compatible.** The widget is embedded on
   external sites. Avoid breaking changes to the `data-*` attribute API without
   a major version bump.
5. **Describe your change clearly.** Include what you changed and why in the PR
   description. Screenshots or recordings are very helpful for UI changes.
6. **Follow existing code style:**
   - Python: PEP 8, type hints on function signatures, docstrings on public functions.
   - JavaScript: the widget is intentionally ES5-compatible (no `class`, no `=>`,
     no template literals in logical code) to support older host-page environments.

---

## Adding a New LLM Provider

The LLM backend is intentionally abstracted via `LLMProvider` in `backend/summarizer.py`.
To add a new provider:

1. Subclass `LLMProvider` and implement `async def summarize(self, text: str) -> SummaryResult`.
2. Instantiate your provider in `backend/main.py`'s `_startup()` function.
3. Add the required environment variables to `.env.example` with documentation.
4. Add tests in `backend/tests/test_summarize.py` with the provider mocked.

---

## Reporting Bugs

Please open a [GitHub Issue](https://github.com/your-org/page-summarizer/issues)
with:

- A description of the problem and the expected behaviour.
- The URL of the page where the widget failed (or a minimal reproduction).
- Browser and OS version.
- Any console errors (open DevTools → Console).

---

## Questions?

Open a [Discussion](https://github.com/your-org/page-summarizer/discussions) for
questions, ideas, or anything else. We'd love to hear how you're using PageSummarizer.
