# PageSummarizer

> **An embeddable AI summary widget for any website — one `<script>` tag, zero friction.**

PageSummarizer is an open-source project that lets website owners add an AI-powered
summary panel to any page in under a minute. Visitors see a clean, dismissible
floating widget with a short summary, key bullet points, and estimated reading time
— automatically, without clicking anything.

```html
<!-- That's all the site owner adds -->
<script
  src="https://YOUR_SERVICE_URL/widget/summarizer.js"
  data-api-key="YOUR_KEY"
  async>
</script>
```

```
┌─────────────────────────────────────────┐
│  🟣  AI Summary                    ▲  ×  │
├─────────────────────────────────────────┤
│  This article explains how transformer  │
│  models work, covering attention,        │
│  tokenization, and scaling laws.         │
│                                         │
│  • Self-attention resolves word meaning │
│    from full context, not word order.   │
│  • LLMs predict tokens, not words.      │
│  • Hallucination stems from statistical │
│    confidence, not factual retrieval.   │
│                                         │
│  🕐 ~3 min saved                        │
└─────────────────────────────────────────┘
               Powered by PageSummarizer + Gemini
```

---

## Architecture

```
Host page (any website)
  │
  │  <script src=".../summarizer.js" data-api-key="..." async>
  ▼
widget/summarizer.js  (runs in the browser)
  │  1. Readability-style content extraction (strips nav/ads/sidebars)
  │  2. Check sessionStorage cache → skip API if hit
  │  3. POST /summarize  {text, url, api_key}
  ▼
backend/main.py  (FastAPI on Cloud Run)
  │  4. Validate API key + input length
  │  5. Call LLM provider (Gemini by default)
  ▼
Google Gemini API (via AI Studio key)
  │  6. Returns structured JSON {summary, bullets, reading_time_saved}
  ▼
widget/summarizer.js
  │  7. Render Shadow DOM panel (isolated styles, never breaks host page)
  │  8. Cache result in sessionStorage
  ▼
Visitor sees the summary widget ✓
```

**Key design decisions:**
- **Shadow DOM isolation** — widget CSS never leaks into or conflicts with the host site.
- **LLM abstraction** — `GeminiProvider` implements a `LLMProvider` ABC; swap in any backend by implementing one interface.
- **Fail silent** — every error path is caught; the widget never throws uncaught exceptions onto the host page.
- **Single Cloud Run service** — serves both the API (`POST /summarize`) and the static widget script (`GET /widget/summarizer.js`), keeping deployment simple.

---

## Prerequisites

| Requirement | Notes |
|---|---|
| **GCP Project** with billing enabled | Free tier sufficient for demo traffic |
| **Gemini API Key** | Get one free at [aistudio.google.com](https://aistudio.google.com/app/apikey) |
| **gcloud CLI** | [Install guide](https://cloud.google.com/sdk/docs/install) |
| **Docker** | Only needed for building + Cloud Run deployment |
| **Python 3.11+** | For running the backend locally |

---

## Try It Now — Demo Walkthrough

The fastest way to see the widget working is with the bundled demo pages.

### 1. Clone the repo

```bash
git clone https://github.com/your-org/page-summarizer.git
cd page-summarizer
```

### 2. Configure environment

```bash
cp .env.example .env
```

Open `.env` and fill in:

```bash
GEMINI_API_KEY=your-key-from-aistudio
WIDGET_API_KEY=demo          # matches data-api-key="demo" in the demo pages
```

### 3. Start the backend

```bash
cd backend
python -m venv venv
source venv/bin/activate      # Windows: venv\Scripts\activate
pip install -r requirements.txt
python main.py
# → Backend running at http://localhost:8080
```

Verify it's healthy:

```bash
curl http://localhost:8080/health
# {"status":"ok","version":"1.0.0"}
```

### 4. Serve the demo pages

Open a second terminal from the **project root**:

```bash
python -m http.server 3000
```

Then open **[http://localhost:3000/demo/](http://localhost:3000/demo/)** in your browser.

### 5. Watch the widget appear

Click any of the four demo blog pages:

| Page | Content |
|---|---|
| `tech-explainer.html` | How Large Language Models Actually Work |
| `travel-post.html` | 48 Hours in Kyoto: A First-Timer's Guide |
| `recipe-howto.html` | The Perfect Neapolitan Pizza: Step-by-Step |
| `opinion-piece.html` | Why Open Source Won the Infrastructure Wars |

Within ~2 seconds of the page loading, the summary widget will appear in the
**bottom-right corner** — no clicks required. You can collapse it (▲), or dismiss
it (×). Reloading the same page serves the summary from `sessionStorage` cache
(no second API call).

---

## Embed the Widget on Any Page

Add **one line** to any HTML page:

```html
<script
  src="https://YOUR_SERVICE_URL/widget/summarizer.js"
  data-api-key="YOUR_WIDGET_API_KEY"
  data-api-url="https://YOUR_SERVICE_URL"
  async>
</script>
```

### Configuration attributes

| Attribute | Required | Default | Description |
|---|---|---|---|
| `data-api-key` | ✅ | — | Shared secret (must match `WIDGET_API_KEY` on the server) |
| `data-api-url` | ❌ | `http://localhost:8080` | Backend base URL |
| `data-theme` | ❌ | `dark` | `dark` or `light` |
| `data-position` | ❌ | `bottom-right` | `bottom-right` or `bottom-left` |

---

## Deploy the Backend to Cloud Run

### Option A — Automated script (recommended)

```bash
chmod +x deploy.sh
./deploy.sh
```

The script will prompt for your GCP project ID, region, and secrets, then:
1. Enable required GCP APIs
2. Create an Artifact Registry Docker repository
3. Build and push the Docker image
4. Deploy to Cloud Run (allow-unauthenticated, 0–10 instances)
5. Run a smoke test against the live service

### Option B — Manual gcloud commands

```bash
# 1. Set project
gcloud config set project YOUR_PROJECT_ID

# 2. Enable APIs
gcloud services enable run.googleapis.com artifactregistry.googleapis.com

# 3. Create Artifact Registry repo
gcloud artifacts repositories create page-summarizer \
  --repository-format=docker \
  --location=us-central1

# 4. Build and push image (from project root)
REGION=us-central1
PROJECT=YOUR_PROJECT_ID
IMAGE="${REGION}-docker.pkg.dev/${PROJECT}/page-summarizer/page-summarizer:latest"

gcloud auth configure-docker ${REGION}-docker.pkg.dev
docker build -t ${IMAGE} -f backend/Dockerfile .
docker push ${IMAGE}

# 5. Deploy
gcloud run deploy page-summarizer \
  --image=${IMAGE} \
  --region=${REGION} \
  --platform=managed \
  --allow-unauthenticated \
  --port=8080 \
  --memory=512Mi \
  --set-env-vars="GEMINI_API_KEY=YOUR_KEY,WIDGET_API_KEY=YOUR_SECRET,ALLOWED_ORIGINS=*"

# 6. Get the service URL
gcloud run services describe page-summarizer \
  --region=${REGION} \
  --format="value(status.url)"
```

### Test the live endpoint

```bash
SERVICE_URL=https://YOUR_SERVICE_URL

curl -X POST ${SERVICE_URL}/summarize \
  -H "Content-Type: application/json" \
  -d '{
    "text": "Large language models are trained on vast amounts of text data using a transformer architecture. The self-attention mechanism allows each token to attend to every other token simultaneously. This enables parallel computation and context-aware predictions. Modern LLMs can summarize, translate, write code, and reason about complex topics. They are increasingly used across industries for automation and productivity.",
    "url": "https://example.com/article",
    "api_key": "YOUR_WIDGET_API_KEY"
  }'
```

Expected response:

```json
{
  "summary": "...",
  "bullets": ["...", "...", "..."],
  "reading_time_saved": "~1 min",
  "model": "gemini"
}
```

---

## Hosting the Widget Script

### Default: Served by Cloud Run

`summarizer.js` is mounted as a static file at `GET /widget/summarizer.js` by the
FastAPI app. No additional infrastructure needed.

```
https://YOUR_SERVICE_URL/widget/summarizer.js
```

### Alternative: GCS + Cloud CDN

For lower global latency, host the script on a GCS bucket with public read access
and Cloud CDN caching:

```bash
# Create a public bucket
gsutil mb -p YOUR_PROJECT -l us-central1 gs://YOUR_BUCKET_NAME
gsutil iam ch allUsers:objectViewer gs://YOUR_BUCKET_NAME

# Upload the widget script
gsutil cp widget/summarizer.js gs://YOUR_BUCKET_NAME/widget/summarizer.js
gsutil setmeta -h "Cache-Control:public,max-age=3600" \
  gs://YOUR_BUCKET_NAME/widget/summarizer.js
```

Embed URL: `https://storage.googleapis.com/YOUR_BUCKET_NAME/widget/summarizer.js`

Set `data-api-url` to your Cloud Run URL so the widget still calls the backend.

---

## Run the Backend Locally (Docker)

```bash
# Build
docker build -t page-summarizer -f backend/Dockerfile .

# Run
docker run -p 8080:8080 --env-file .env page-summarizer

# Test
curl http://localhost:8080/health
```

---

## Run Tests

```bash
cd backend
pip install -r requirements.txt
pytest tests/ -v
```

All tests mock the LLM provider — no real Gemini calls are made during CI.

---

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `GEMINI_API_KEY` | ✅ | — | AI Studio API key ([get one here](https://aistudio.google.com/app/apikey)) |
| `WIDGET_API_KEY` | ✅ | `demo` | Shared secret validated on every `/summarize` request |
| `PORT` | ❌ | `8080` | Port the server listens on (Cloud Run sets this automatically) |
| `LOG_LEVEL` | ❌ | `INFO` | Uvicorn log level (`DEBUG`, `INFO`, `WARNING`, `ERROR`) |
| `MAX_INPUT_CHARS` | ❌ | `15000` | Maximum page text length accepted per request |
| `ALLOWED_ORIGINS` | ❌ | `*` | Comma-separated CORS origins. Use `*` for demo; restrict in production |
| `DEBUG` | ❌ | `false` | Skip API key validation; enable verbose logging. **Never use in production.** |

---

## API Reference

### `POST /summarize`

Summarise extracted page text.

**Request body:**

```json
{
  "text": "Plain text extracted from the page...",
  "url": "https://example.com/article",
  "api_key": "your-widget-api-key"
}
```

**Response `200`:**

```json
{
  "summary": "2-3 sentence summary of the page.",
  "bullets": [
    "Key point one.",
    "Key point two.",
    "Key point three."
  ],
  "reading_time_saved": "~3 min",
  "model": "gemini"
}
```

**Error responses:**

| Status | Meaning |
|---|---|
| `400` | Text too short (< 50 words) |
| `401` | Invalid or missing API key |
| `413` | Text exceeds `MAX_INPUT_CHARS` |
| `502` | LLM provider error (Gemini unreachable or timed out) |
| `503` | LLM provider not initialised (check `GEMINI_API_KEY`) |

### `GET /health`

Liveness probe. Returns `{"status": "ok", "version": "1.0.0"}`.

### `GET /widget/summarizer.js`

Serves the embeddable widget script as a static file.

---

## Estimated GCP Cost

For a **low-traffic demo** (< 1,000 page views/month):

| Service | Usage | Estimated Cost |
|---|---|---|
| Cloud Run | < 2M requests/month, < 360k vCPU-seconds | **Free** (free tier) |
| Artifact Registry | ~200MB storage | ~$0.02/month |
| Gemini Flash | ~1,300 tokens/page × 1,000 pages | **~$0.10/month** |
| **Total** | | **~$0.12/month** |

Cloud Run scales to zero between requests — you pay only for actual invocations.

---

## Known Limitations

| Limitation | Detail |
|---|---|
| **SPA / JS-heavy pages** | Pages that render content after initial load (React, Next.js CSR, etc.) may have incomplete extraction. The widget has a 150ms boot delay to help, but heavy SPAs may need `DOMContentLoaded` + an additional delay. |
| **Very short pages** | Pages with fewer than 50 words are silently skipped — no widget appears. |
| **iframes** | The widget cannot extract content inside `<iframe>` elements due to browser same-origin restrictions. |
| **PDF / non-HTML** | The widget operates on the DOM; it cannot summarise PDFs opened in-browser. |
| **Rate limiting** | There is no per-IP rate limiting in the demo. For production, add a reverse proxy (Cloud Armor, or a FastAPI middleware) with appropriate limits. |
| **Auth** | The `WIDGET_API_KEY` is a simple shared secret suitable for demos. For production, consider JWT tokens or IP allowlists. |
| **Gemini token limits** | Very long pages (> ~15,000 chars) are truncated by the widget before sending. The server also enforces this limit. |

---

## Project Structure

```
page-summarizer/
├── widget/
│   └── summarizer.js          # Embeddable widget (unminified, fully commented)
├── backend/
│   ├── main.py                # FastAPI app: routes, auth, CORS, startup
│   ├── summarizer.py          # LLM provider abstraction + GeminiProvider
│   ├── config.py              # Pydantic-settings configuration
│   ├── requirements.txt
│   ├── Dockerfile             # Multi-stage Docker build
│   └── tests/
│       ├── test_summarize.py  # Endpoint tests (LLM mocked)
│       └── test_extractor.py  # Input validation unit tests
├── demo/
│   ├── index.html             # Demo landing page
│   ├── tech-explainer.html    # Blog: How LLMs Work
│   ├── travel-post.html       # Blog: 48 Hours in Kyoto
│   ├── recipe-howto.html      # Blog: Neapolitan Pizza
│   └── opinion-piece.html     # Blog: Open Source Infrastructure
├── .env.example               # Environment variable template
├── deploy.sh                  # One-command GCP deployment
├── README.md
├── CONTRIBUTING.md
└── LICENSE                    # MIT
```

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to set up a development environment,
submit pull requests, and add new LLM providers.

---

## License

MIT — see [LICENSE](LICENSE).

---

*Built as a customer-facing demo for Google Cloud Platform.*
*Widget powered by [Gemini](https://deepmind.google/technologies/gemini/) · Hosted on [Cloud Run](https://cloud.google.com/run).*
