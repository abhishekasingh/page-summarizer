#!/usr/bin/env bash
# =============================================================================
# deploy.sh — PageSummarizer GCP Deployment Script
# =============================================================================
#
# Deploys the FastAPI backend (+ static widget script) to Cloud Run.
#
# PREREQUISITES
#   - gcloud CLI installed and authenticated  (gcloud auth login)
#   - Docker installed and running locally
#   - A GCP project with billing enabled
#   - Your GEMINI_API_KEY and WIDGET_API_KEY ready
#
# USAGE
#   chmod +x deploy.sh
#   ./deploy.sh
#
# The script will prompt for any missing values. All secrets are passed as
# Cloud Run env vars — nothing is baked into the Docker image.
# =============================================================================

set -euo pipefail

# ── Colour helpers ──────────────────────────────────────────────────────────
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
RESET='\033[0m'

info()    { echo -e "${CYAN}[INFO]${RESET} $*"; }
success() { echo -e "${GREEN}[OK]${RESET}   $*"; }
warn()    { echo -e "${YELLOW}[WARN]${RESET} $*"; }
error()   { echo -e "${RED}[ERROR]${RESET} $*" >&2; exit 1; }
step()    { echo -e "\n${BOLD}──────────────────────────────────────────${RESET}"; echo -e "${BOLD}$*${RESET}"; }

# ── Configuration ──────────────────────────────────────────────────────────
step "PageSummarizer — Cloud Run Deployment"

# Load from environment or .env if present
if [[ -f .env ]]; then
  info "Loading values from .env file"
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

# Prompt for required values if not already set
prompt_if_empty() {
  local var_name="$1"
  local prompt_text="$2"
  local is_secret="${3:-false}"
  if [[ -z "${!var_name:-}" ]]; then
    if [[ "$is_secret" == "true" ]]; then
      read -rsp "${prompt_text}: " "${var_name}"
      echo
    else
      read -rp "${prompt_text}: " "${var_name}"
    fi
    export "${var_name}"
  fi
}

prompt_if_empty GCP_PROJECT_ID     "GCP Project ID"
prompt_if_empty GCP_REGION         "GCP Region (e.g. us-central1)"
prompt_if_empty GEMINI_API_KEY     "Gemini API Key" true
prompt_if_empty WIDGET_API_KEY     "Widget API Key (shared secret)"

# Derived values
SERVICE_NAME="${SERVICE_NAME:-page-summarizer}"
IMAGE_TAG="${IMAGE_TAG:-latest}"
REPO_NAME="${REPO_NAME:-page-summarizer}"
REGISTRY="${GCP_REGION}-docker.pkg.dev/${GCP_PROJECT_ID}/${REPO_NAME}"
IMAGE="${REGISTRY}/${SERVICE_NAME}:${IMAGE_TAG}"

echo
info "Project:  ${GCP_PROJECT_ID}"
info "Region:   ${GCP_REGION}"
info "Service:  ${SERVICE_NAME}"
info "Image:    ${IMAGE}"


# ── Step 1: Authenticate & set project ─────────────────────────────────────
step "Step 1/6 — Set active GCP project"

gcloud config set project "${GCP_PROJECT_ID}"
success "Active project set to ${GCP_PROJECT_ID}"


# ── Step 2: Enable required APIs ───────────────────────────────────────────
step "Step 2/6 — Enable required GCP APIs"

APIS=(
  run.googleapis.com
  artifactregistry.googleapis.com
  cloudbuild.googleapis.com
)

for api in "${APIS[@]}"; do
  info "Enabling ${api} ..."
  gcloud services enable "${api}" --project="${GCP_PROJECT_ID}"
done
success "All required APIs enabled"


# ── Step 3: Create Artifact Registry repository (idempotent) ───────────────
step "Step 3/6 — Ensure Artifact Registry repository exists"

if gcloud artifacts repositories describe "${REPO_NAME}" \
     --location="${GCP_REGION}" --project="${GCP_PROJECT_ID}" &>/dev/null; then
  info "Repository '${REPO_NAME}' already exists — skipping creation"
else
  info "Creating Docker repository '${REPO_NAME}' in ${GCP_REGION} ..."
  gcloud artifacts repositories create "${REPO_NAME}" \
    --repository-format=docker \
    --location="${GCP_REGION}" \
    --description="PageSummarizer container images" \
    --project="${GCP_PROJECT_ID}"
  success "Repository created"
fi

# Configure Docker to authenticate with Artifact Registry
gcloud auth configure-docker "${GCP_REGION}-docker.pkg.dev" --quiet
success "Docker configured for Artifact Registry"


# ── Step 4: Build and push Docker image ────────────────────────────────────
step "Step 4/6 — Build and push Docker image"

# Build context is the repo root (so the widget/ dir is accessible)
info "Building Docker image from backend/Dockerfile ..."
docker build \
  --tag "${IMAGE}" \
  --file backend/Dockerfile \
  .

info "Pushing image to Artifact Registry ..."
docker push "${IMAGE}"
success "Image pushed: ${IMAGE}"


# ── Step 5: Deploy to Cloud Run ────────────────────────────────────────────
step "Step 5/6 — Deploy to Cloud Run"

info "Deploying ${SERVICE_NAME} to Cloud Run in ${GCP_REGION} ..."

gcloud run deploy "${SERVICE_NAME}" \
  --image="${IMAGE}" \
  --region="${GCP_REGION}" \
  --platform=managed \
  --allow-unauthenticated \
  --port=8080 \
  --memory=512Mi \
  --cpu=1 \
  --min-instances=0 \
  --max-instances=10 \
  --concurrency=80 \
  --timeout=60 \
  --set-env-vars="GEMINI_API_KEY=${GEMINI_API_KEY},WIDGET_API_KEY=${WIDGET_API_KEY},ALLOWED_ORIGINS=*,LOG_LEVEL=INFO,PORT=8080" \
  --project="${GCP_PROJECT_ID}"

success "Cloud Run deployment complete"


# ── Step 6: Verify ─────────────────────────────────────────────────────────
step "Step 6/6 — Verify deployment"

SERVICE_URL=$(gcloud run services describe "${SERVICE_NAME}" \
  --region="${GCP_REGION}" \
  --project="${GCP_PROJECT_ID}" \
  --format="value(status.url)")

info "Service URL: ${SERVICE_URL}"

info "Testing /health endpoint ..."
HTTP_STATUS=$(curl -s -o /dev/null -w "%{http_code}" "${SERVICE_URL}/health")

if [[ "${HTTP_STATUS}" == "200" ]]; then
  success "Health check passed (HTTP 200)"
else
  warn "Health check returned HTTP ${HTTP_STATUS} — check Cloud Run logs"
fi

info "Testing /summarize endpoint with sample payload ..."
curl -s -X POST "${SERVICE_URL}/summarize" \
  -H "Content-Type: application/json" \
  -d "{
    \"text\": \"$(python3 -c "print(' '.join(['sample'] * 60))")\",
    \"url\": \"https://example.com\",
    \"api_key\": \"${WIDGET_API_KEY}\"
  }" | python3 -m json.tool || warn "Summarize test failed — check logs above"


# ── Summary ────────────────────────────────────────────────────────────────
step "Deployment Summary"
echo
echo -e "${GREEN}${BOLD}✅ PageSummarizer deployed successfully!${RESET}"
echo
echo -e "  API URL:        ${CYAN}${SERVICE_URL}${RESET}"
echo -e "  Widget script:  ${CYAN}${SERVICE_URL}/widget/summarizer.js${RESET}"
echo -e "  API docs:       ${CYAN}${SERVICE_URL}/docs${RESET}"
echo -e "  Health check:   ${CYAN}${SERVICE_URL}/health${RESET}"
echo
echo -e "  Embed snippet:"
echo -e "  ${YELLOW}<script src=\"${SERVICE_URL}/widget/summarizer.js\"${RESET}"
echo -e "  ${YELLOW}        data-api-key=\"${WIDGET_API_KEY}\"${RESET}"
echo -e "  ${YELLOW}        async>${RESET}"
echo -e "  ${YELLOW}</script>${RESET}"
echo


# ── Optional: GCS hosting for the widget script ────────────────────────────
cat <<'EOF'

────────────────────────────────────────────────────────────────────────────
OPTIONAL: Host summarizer.js from GCS + Cloud CDN instead of Cloud Run
────────────────────────────────────────────────────────────────────────────

If you prefer to serve the widget script from a CDN edge (lower latency for
end users globally), run the following commands after the steps above:

  # 1. Create a GCS bucket with public read access
  GCS_BUCKET="gs://your-bucket-name-here"
  gsutil mb -p YOUR_PROJECT_ID -l us-central1 ${GCS_BUCKET}
  gsutil iam ch allUsers:objectViewer ${GCS_BUCKET}

  # 2. Upload the widget script
  gsutil cp widget/summarizer.js ${GCS_BUCKET}/widget/summarizer.js
  gsutil setmeta -h "Cache-Control:public,max-age=3600" \
    ${GCS_BUCKET}/widget/summarizer.js

  # 3. Enable Cloud CDN via a backend bucket
  #    (see: https://cloud.google.com/cdn/docs/setting-up-cdn-with-bucket)

  # 4. Update the embed snippet to use the CDN URL:
  #    <script src="https://storage.googleapis.com/your-bucket/widget/summarizer.js"
  #            data-api-key="..." data-api-url="https://YOUR_CLOUDRUN_URL" async>
  #    </script>

EOF
