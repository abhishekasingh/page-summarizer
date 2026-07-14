/**
 * PageSummarizer — Embeddable AI Summary Widget
 * ==============================================
 * Version: 1.0.0
 * License: MIT
 * Repository: https://github.com/your-org/page-summarizer
 *
 * HOW IT WORKS
 * ------------
 * 1. On page load, the script extracts the main readable content from
 *    the current page (strips nav, ads, sidebars, comments, boilerplate).
 * 2. Checks sessionStorage for a cached summary of this URL.
 * 3. If no cache hit, sends the extracted text to the backend /summarize API.
 * 4. Renders a floating panel (Shadow DOM, bottom-right) showing:
 *      • A 2-3 sentence summary
 *      • 3-5 key bullet points
 *      • Estimated reading time saved
 * 5. Shows a shimmer loading state while waiting for the API.
 * 6. Fails silently if the page is too short, the backend is unreachable,
 *    or any other error occurs — it never breaks the host page.
 *
 * USAGE
 * -----
 *   <script
 *     src="https://YOUR_SERVICE_URL/widget/summarizer.js"
 *     data-api-key="demo"
 *     data-api-url="https://YOUR_SERVICE_URL"
 *     async>
 *   </script>
 *
 * CONFIGURATION ATTRIBUTES
 * ------------------------
 *   data-api-key   (required) Shared secret matching WIDGET_API_KEY on the server.
 *   data-api-url   (optional) Backend base URL. Defaults to http://localhost:8080.
 *   data-theme     (optional) "light" | "dark". Defaults to "dark".
 *   data-position  (optional) "bottom-right" | "bottom-left". Defaults to "bottom-right".
 *
 * CACHING
 * -------
 *   Summaries are cached in sessionStorage under the key `ps_summary_<href>`.
 *   Clearing the session or opening a new tab fetches a fresh summary.
 *
 * SHADOW DOM ISOLATION
 * --------------------
 *   All markup and styles live inside a shadow root attached to a host element
 *   appended to document.body. The widget CSS never leaks into the host page.
 */

(function (window, document) {
  "use strict";

  // -------------------------------------------------------------------------
  // Constants
  // -------------------------------------------------------------------------

  const WIDGET_ID = "page-summarizer-widget";
  const CACHE_PREFIX = "ps_summary_";
  const DISMISSED_KEY = "ps_dismissed_" + window.location.href;
  const MIN_WORD_COUNT = 50;       // skip pages shorter than this
  const MAX_CHARS = 14000;         // truncate before sending to avoid 413
  const API_TIMEOUT_MS = 30000;    // 30 second fetch timeout

  // -------------------------------------------------------------------------
  // Configuration — read from <script> tag attributes
  // -------------------------------------------------------------------------

  /**
   * Find our own <script> tag by looking for the data-api-key attribute.
   * Works even when the script loads asynchronously.
   * @returns {HTMLScriptElement|null}
   */
  function getScriptTag() {
    // Try the currentScript shortcut first (synchronous loads)
    if (document.currentScript && document.currentScript.dataset.apiKey !== undefined) {
      return document.currentScript;
    }
    // Walk all script tags to find ours
    var scripts = document.querySelectorAll("script[data-api-key]");
    for (var i = 0; i < scripts.length; i++) {
      if (
        scripts[i].src &&
        scripts[i].src.indexOf("summarizer.js") !== -1
      ) {
        return scripts[i];
      }
    }
    // Fallback: return any script with data-api-key (handles inline src paths)
    return scripts[0] || null;
  }

  var _scriptTag = getScriptTag();

  var CONFIG = {
    apiKey: (_scriptTag && _scriptTag.dataset.apiKey) || "demo",
    apiUrl: (
      (_scriptTag && _scriptTag.dataset.apiUrl) ||
      "http://localhost:8080"
    ).replace(/\/$/, ""),           // strip trailing slash
    theme: (_scriptTag && _scriptTag.dataset.theme) || "dark",
    position: (_scriptTag && _scriptTag.dataset.position) || "bottom-right",
  };

  // -------------------------------------------------------------------------
  // Utility helpers
  // -------------------------------------------------------------------------

  /**
   * Safe logger — prefixes all output so it's easy to filter in DevTools.
   */
  var log = {
    info: function () {
      var args = Array.prototype.slice.call(arguments);
      args.unshift("[PageSummarizer]");
      console.info.apply(console, args);
    },
    warn: function () {
      var args = Array.prototype.slice.call(arguments);
      args.unshift("[PageSummarizer]");
      console.warn.apply(console, args);
    },
    error: function () {
      var args = Array.prototype.slice.call(arguments);
      args.unshift("[PageSummarizer]");
      console.error.apply(console, args);
    },
  };

  /**
   * Return true if the element or any ancestor matches a selector list.
   * @param {Element} el
   * @param {string[]} selectors
   * @returns {boolean}
   */
  function matchesAny(el, selectors) {
    for (var i = 0; i < selectors.length; i++) {
      try {
        if (el.closest && el.closest(selectors[i])) return true;
      } catch (e) {
        // ignore invalid selectors
      }
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Content Extraction
  // -------------------------------------------------------------------------

  /**
   * Readability-style content extraction.
   *
   * Strategy:
   *   1. Clone the full document body to avoid mutating the live DOM.
   *   2. Remove known boilerplate elements by tag, role, and class heuristics.
   *   3. Score remaining candidate blocks by text density.
   *   4. Return the plain text of the highest-scoring content region.
   *
   * @returns {string} Plain text of the main page content, or "" if extraction
   *                   fails or produces too little text.
   */
  function extractPageContent() {
    try {
      // Clone body so we can destructively strip nodes
      var clone = document.body.cloneNode(true);

      // -- Remove boilerplate by tag name ---------------------------------
      var REMOVE_TAGS = [
        "script", "style", "noscript", "iframe", "svg", "canvas",
        "nav", "header", "footer", "aside", "form",
        "button", "input", "select", "textarea",
        "figure", "figcaption",  // usually captions / image metadata
      ];
      REMOVE_TAGS.forEach(function (tag) {
        clone.querySelectorAll(tag).forEach(function (el) {
          el.remove();
        });
      });

      // -- Remove boilerplate by ARIA role --------------------------------
      var REMOVE_ROLES = [
        "banner", "navigation", "complementary", "contentinfo",
        "search", "dialog", "alert", "alertdialog",
      ];
      REMOVE_ROLES.forEach(function (role) {
        clone.querySelectorAll("[role='" + role + "']").forEach(function (el) {
          el.remove();
        });
      });

      // -- Remove boilerplate by class / id heuristics --------------------
      // These patterns are common across WordPress, Medium, Ghost, and custom blogs.
      var CLUTTER_PATTERNS = [
        /\b(nav|navbar|navigation|menu|header|footer|sidebar|side-bar|widget)\b/i,
        /\b(ads?|advertisement|promo|banner|sponsor)\b/i,
        /\b(comments?|comment-section|disqus|respond)\b/i,
        /\b(social|share|sharing|follow|subscribe|newsletter)\b/i,
        /\b(cookie|consent|gdpr|popup|modal|overlay)\b/i,
        /\b(related|recommended|trending|popular|also-read)\b/i,
        /\b(breadcrumb|pagination|pager|tag-cloud)\b/i,
        /\b(author-bio|bio-box|about-author)\b/i,
      ];

      clone.querySelectorAll("[class],[id]").forEach(function (el) {
        var tokens = ((el.className || "") + " " + (el.id || "")).toLowerCase();
        for (var i = 0; i < CLUTTER_PATTERNS.length; i++) {
          if (CLUTTER_PATTERNS[i].test(tokens)) {
            el.remove();
            return;
          }
        }
      });

      // -- Score candidate blocks -----------------------------------------
      // Prefer elements with high text density: lots of words, few child nodes.
      var CANDIDATE_SELECTORS = ["article", "main", "[role='main']", ".content",
                                  ".post", ".entry", ".article", ".post-content",
                                  ".entry-content", ".article-body"];

      var candidates = [];

      // Try structural candidates first
      CANDIDATE_SELECTORS.forEach(function (sel) {
        clone.querySelectorAll(sel).forEach(function (el) {
          candidates.push(el);
        });
      });

      // Fall back to all block-level elements if no candidates found
      if (candidates.length === 0) {
        candidates = Array.prototype.slice.call(
          clone.querySelectorAll("div, section")
        );
      }

      /**
       * Score a DOM element by its text/child ratio.
       * Higher text density = more likely to be the main content.
       * @param {Element} el
       * @returns {number}
       */
      function scoreElement(el) {
        var text = el.innerText || el.textContent || "";
        var words = text.trim().split(/\s+/).filter(Boolean).length;
        var childCount = el.children.length + 1; // avoid division by zero
        return words / childCount;
      }

      var bestEl = null;
      var bestScore = 0;
      candidates.forEach(function (el) {
        var score = scoreElement(el);
        if (score > bestScore) {
          bestScore = score;
          bestEl = el;
        }
      });

      // If scoring didn't work, fall back to the whole clone
      var sourceEl = bestEl || clone;

      // -- Extract plain text ---------------------------------------------
      var text = (sourceEl.innerText || sourceEl.textContent || "")
        .replace(/\s{3,}/g, "\n\n")   // collapse excessive whitespace
        .replace(/\n{4,}/g, "\n\n\n") // limit blank lines
        .trim();

      var words = text.split(/\s+/).filter(Boolean);
      log.info(
        "Extracted " + words.length + " words from page (score=" +
        Math.round(bestScore) + ")"
      );

      if (words.length < MIN_WORD_COUNT) {
        log.warn("Page content too short (" + words.length + " words) — skipping widget");
        return "";
      }

      // Truncate to avoid hitting the backend's MAX_INPUT_CHARS limit
      if (text.length > MAX_CHARS) {
        text = text.slice(0, MAX_CHARS);
        log.info("Content truncated to " + MAX_CHARS + " chars");
      }

      return text;
    } catch (err) {
      log.error("Content extraction failed:", err);
      return "";
    }
  }

  // -------------------------------------------------------------------------
  // Cache helpers (sessionStorage)
  // -------------------------------------------------------------------------

  /**
   * Try to load a cached summary for the current URL.
   * @returns {object|null} Parsed summary object, or null on miss/error.
   */
  function loadCache() {
    try {
      var key = CACHE_PREFIX + window.location.href;
      var raw = sessionStorage.getItem(key);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  /**
   * Store a summary object in sessionStorage for the current URL.
   * @param {object} data
   */
  function saveCache(data) {
    try {
      var key = CACHE_PREFIX + window.location.href;
      sessionStorage.setItem(key, JSON.stringify(data));
    } catch (e) {
      log.warn("Could not write to sessionStorage:", e);
    }
  }

  // -------------------------------------------------------------------------
  // API call
  // -------------------------------------------------------------------------

  /**
   * POST extracted text to the backend /summarize endpoint.
   *
   * @param {string} text — plain-text page content
   * @returns {Promise<object>} Resolved with the JSON response body.
   *                            Rejected with an Error on network or HTTP failure.
   */
  function fetchSummary(text) {
    var controller = new AbortController();
    var timeoutId = setTimeout(function () {
      controller.abort();
    }, API_TIMEOUT_MS);

    var body = JSON.stringify({
      text: text,
      url: window.location.href,
      api_key: CONFIG.apiKey,
    });

    return fetch(CONFIG.apiUrl + "/summarize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body,
      signal: controller.signal,
    })
      .then(function (resp) {
        clearTimeout(timeoutId);
        if (!resp.ok) {
          return resp.json().catch(function () {
            throw new Error("HTTP " + resp.status);
          }).then(function (errData) {
            throw new Error(
              (errData && errData.detail) || ("HTTP " + resp.status)
            );
          });
        }
        return resp.json();
      })
      .catch(function (err) {
        clearTimeout(timeoutId);
        if (err.name === "AbortError") {
          throw new Error("Request timed out after " + (API_TIMEOUT_MS / 1000) + "s");
        }
        throw err;
      });
  }

  // -------------------------------------------------------------------------
  // Widget Styles (injected into Shadow DOM — zero host-page leakage)
  // -------------------------------------------------------------------------

  function buildStyles(theme, position) {
    var isLight = theme === "light";
    var isLeft = position === "bottom-left";

    // Colour tokens
    var BG        = isLight ? "rgba(255,255,255,0.95)" : "rgba(18,18,30,0.97)";
    var SURFACE   = isLight ? "#f4f4f8"                : "#1e1e2e";
    var BORDER    = isLight ? "rgba(0,0,0,0.10)"       : "rgba(255,255,255,0.10)";
    var TEXT      = isLight ? "#111118"                : "#e2e2f0";
    var SUBTLE    = isLight ? "#6b6b80"                : "#8888a8";
    var ACCENT    = "#6c63ff";
    var ACCENT_HL = "#8b85ff";
    var CHIP_BG   = isLight ? "#ededf8"                : "#2a2a3e";
    var BULLET_DOT= ACCENT;
    var SHADOW    = isLight
      ? "0 8px 32px rgba(0,0,0,0.14), 0 2px 8px rgba(0,0,0,0.08)"
      : "0 8px 32px rgba(0,0,0,0.55), 0 2px 8px rgba(0,0,0,0.30)";

    var positionProps = isLeft
      ? "left: 20px; right: auto;"
      : "right: 20px; left: auto;";

    return `
      *,*::before,*::after { box-sizing: border-box; }

      :host {
        all: initial;
        font-family: 'Inter', system-ui, -apple-system, sans-serif;
      }

      /* ── Host container ── */
      #ps-host {
        position: fixed;
        bottom: 24px;
        ${positionProps}
        z-index: 2147483647;
        width: 340px;
        max-width: calc(100vw - 40px);
        border-radius: 16px;
        background: ${BG};
        border: 1px solid ${BORDER};
        box-shadow: ${SHADOW};
        backdrop-filter: blur(16px);
        -webkit-backdrop-filter: blur(16px);
        overflow: hidden;
        transition: transform 0.35s cubic-bezier(0.34, 1.56, 0.64, 1),
                    opacity  0.25s ease;
        transform: translateY(0) scale(1);
        opacity: 1;
      }

      #ps-host.ps-hidden {
        transform: translateY(12px) scale(0.96);
        opacity: 0;
        pointer-events: none;
      }

      #ps-host.ps-collapsed #ps-body {
        display: none;
      }

      /* ── Header bar ── */
      #ps-header {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 14px;
        background: ${SURFACE};
        border-bottom: 1px solid ${BORDER};
        cursor: pointer;
        user-select: none;
      }

      #ps-logo {
        width: 22px;
        height: 22px;
        flex-shrink: 0;
      }

      #ps-title {
        flex: 1;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        color: ${ACCENT_HL};
      }

      #ps-toggle {
        font-size: 11px;
        color: ${SUBTLE};
        padding: 2px 6px;
        border-radius: 4px;
        transition: background 0.15s;
      }
      #ps-toggle:hover { background: ${CHIP_BG}; }

      #ps-close {
        font-size: 15px;
        color: ${SUBTLE};
        padding: 2px 6px;
        border-radius: 4px;
        transition: background 0.15s, color 0.15s;
        cursor: pointer;
      }
      #ps-close:hover { background: rgba(239,68,68,0.15); color: #ef4444; }

      /* ── Body ── */
      #ps-body {
        padding: 14px 16px 16px;
      }

      /* ── Loading shimmer ── */
      #ps-loading {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .ps-shimmer {
        height: 12px;
        border-radius: 6px;
        background: linear-gradient(90deg,
          ${CHIP_BG} 25%,
          ${isLight ? "#e0e0ee" : "#2e2e44"} 50%,
          ${CHIP_BG} 75%
        );
        background-size: 200% 100%;
        animation: ps-shimmer 1.4s infinite;
      }
      .ps-shimmer:nth-child(1) { width: 100%; }
      .ps-shimmer:nth-child(2) { width: 88%; }
      .ps-shimmer:nth-child(3) { width: 72%; margin-bottom: 6px; }
      .ps-shimmer:nth-child(4) { width: 95%; height: 10px; }
      .ps-shimmer:nth-child(5) { width: 80%; height: 10px; }
      .ps-shimmer:nth-child(6) { width: 87%; height: 10px; }

      @keyframes ps-shimmer {
        0%   { background-position: 200% 0; }
        100% { background-position: -200% 0; }
      }

      /* ── Summary content ── */
      #ps-content { display: none; }

      #ps-summary {
        font-size: 13px;
        line-height: 1.6;
        color: ${TEXT};
        margin: 0 0 12px;
      }

      #ps-bullets {
        list-style: none;
        margin: 0 0 12px;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      #ps-bullets li {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        font-size: 12px;
        line-height: 1.5;
        color: ${TEXT};
      }

      #ps-bullets li::before {
        content: "";
        display: block;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: ${BULLET_DOT};
        flex-shrink: 0;
        margin-top: 5px;
      }

      /* ── Reading time chip ── */
      #ps-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        background: ${CHIP_BG};
        color: ${ACCENT_HL};
        font-size: 11px;
        font-weight: 600;
        padding: 4px 10px;
        border-radius: 20px;
        letter-spacing: 0.02em;
      }

      /* ── Footer attribution ── */
      #ps-footer {
        display: flex;
        justify-content: flex-end;
        padding: 0 16px 10px;
      }

      #ps-attribution {
        font-size: 10px;
        color: ${SUBTLE};
        opacity: 0.6;
        letter-spacing: 0.03em;
      }

      /* ── Error state ── */
      #ps-error {
        display: none;
        font-size: 12px;
        color: ${SUBTLE};
        line-height: 1.5;
        padding: 4px 0;
      }

      #ps-retry-btn {
        display: inline-block;
        margin-top: 8px;
        font-size: 11px;
        color: ${ACCENT_HL};
        text-decoration: underline;
        cursor: pointer;
        background: none;
        border: none;
        padding: 0;
        font-family: inherit;
      }
      #ps-retry-btn:hover { opacity: 0.8; }
    `;
  }

  // -------------------------------------------------------------------------
  // Widget HTML template
  // -------------------------------------------------------------------------

  var LOGO_SVG = `
    <svg id="ps-logo" viewBox="0 0 22 22" fill="none" xmlns="http://www.w3.org/2000/svg"
         aria-hidden="true">
      <rect width="22" height="22" rx="6" fill="#6c63ff" fill-opacity="0.18"/>
      <path d="M5 7h12M5 11h8M5 15h10" stroke="#6c63ff" stroke-width="2"
            stroke-linecap="round"/>
      <circle cx="17" cy="15" r="2.5" fill="#6c63ff"/>
    </svg>`;

  function buildTemplate() {
    return `
      <div id="ps-host" role="complementary" aria-label="Page Summary">
        <div id="ps-header">
          ${LOGO_SVG}
          <span id="ps-title">AI Summary</span>
          <span id="ps-toggle" role="button" tabindex="0"
                aria-label="Collapse summary" title="Collapse">▲</span>
          <span id="ps-close" role="button" tabindex="0"
                aria-label="Dismiss summary" title="Dismiss">×</span>
        </div>
        <div id="ps-body">
          <div id="ps-loading" aria-live="polite" aria-label="Loading summary">
            <div class="ps-shimmer"></div>
            <div class="ps-shimmer"></div>
            <div class="ps-shimmer"></div>
            <div class="ps-shimmer"></div>
            <div class="ps-shimmer"></div>
            <div class="ps-shimmer"></div>
          </div>
          <div id="ps-content" aria-live="polite">
            <p id="ps-summary"></p>
            <ul id="ps-bullets"></ul>
            <span id="ps-chip">
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none"
                   aria-hidden="true">
                <circle cx="6" cy="6" r="5" stroke="#6c63ff" stroke-width="1.5"/>
                <path d="M6 3.5V6l1.5 1.5" stroke="#6c63ff" stroke-width="1.5"
                      stroke-linecap="round"/>
              </svg>
              <span id="ps-reading-time">~2 min saved</span>
            </span>
          </div>
          <div id="ps-error">
            Could not load summary.
            <button id="ps-retry-btn" type="button">Retry</button>
          </div>
        </div>
        <div id="ps-footer">
          <span id="ps-attribution">Powered by PageSummarizer + Gemini</span>
        </div>
      </div>`;
  }

  // -------------------------------------------------------------------------
  // Widget DOM management
  // -------------------------------------------------------------------------

  var _shadowRoot = null;
  var _extractedText = "";

  /**
   * Mount the widget into the page by creating a shadow host element.
   * @returns {ShadowRoot}
   */
  function mountWidget() {
    var host = document.createElement("div");
    host.id = WIDGET_ID + "-container";
    document.body.appendChild(host);

    var shadow = host.attachShadow({ mode: "open" });

    // Inject Inter font via a link inside the shadow root
    var fontLink = document.createElement("link");
    fontLink.rel = "stylesheet";
    fontLink.href =
      "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap";
    shadow.appendChild(fontLink);

    // Inject styles
    var style = document.createElement("style");
    style.textContent = buildStyles(CONFIG.theme, CONFIG.position);
    shadow.appendChild(style);

    // Inject HTML
    var wrapper = document.createElement("div");
    wrapper.innerHTML = buildTemplate();
    shadow.appendChild(wrapper.firstElementChild);

    return shadow;
  }

  /** Convenience: get an element inside the shadow root. */
  function $s(selector) {
    return _shadowRoot && _shadowRoot.querySelector(selector);
  }

  /** Show the loading shimmer, hide content and error panels. */
  function showLoading() {
    var loading = $s("#ps-loading");
    var content = $s("#ps-content");
    var error   = $s("#ps-error");
    if (loading) loading.style.display = "flex";
    if (content) content.style.display = "none";
    if (error)   error.style.display   = "none";
  }

  /** Populate and show the summary content. */
  function showContent(data) {
    var loading = $s("#ps-loading");
    var content = $s("#ps-content");
    if (loading) loading.style.display = "none";

    var summaryEl = $s("#ps-summary");
    var bulletsEl = $s("#ps-bullets");
    var timeEl    = $s("#ps-reading-time");

    if (summaryEl) summaryEl.textContent = data.summary || "";

    if (bulletsEl) {
      bulletsEl.innerHTML = "";
      var bullets = Array.isArray(data.bullets) ? data.bullets : [];
      bullets.forEach(function (bullet) {
        var li = document.createElement("li");
        li.textContent = bullet;
        bulletsEl.appendChild(li);
      });
    }

    if (timeEl) {
      timeEl.textContent =
        (data.reading_time_saved || "~2 min") + " saved";
    }

    if (content) content.style.display = "block";
  }

  /** Show the error state with an optional retry button. */
  function showError(message) {
    var loading = $s("#ps-loading");
    var error   = $s("#ps-error");
    if (loading) loading.style.display = "none";
    if (error) {
      error.style.display = "block";
      // Preserve the retry button
      var btn = error.querySelector("#ps-retry-btn");
      error.firstChild.textContent = (message || "Could not load summary.") + " ";
      if (btn) error.appendChild(btn);
    }
  }

  /** Animate the widget in. */
  function showWidget() {
    var host = $s("#ps-host");
    if (host) host.classList.remove("ps-hidden");
  }

  /** Collapse/expand the body panel. */
  function toggleCollapse() {
    var host   = $s("#ps-host");
    var toggle = $s("#ps-toggle");
    if (!host || !toggle) return;
    var collapsed = host.classList.toggle("ps-collapsed");
    toggle.textContent    = collapsed ? "▼" : "▲";
    toggle.title          = collapsed ? "Expand" : "Collapse";
    toggle.ariaLabel      = collapsed ? "Expand summary" : "Collapse summary";
  }

  /** Dismiss (hide) the widget for this session. */
  function dismissWidget() {
    var host = $s("#ps-host");
    if (host) host.classList.add("ps-hidden");
    try { sessionStorage.setItem(DISMISSED_KEY, "1"); } catch (e) { /**/ }
    // Remove from DOM after animation completes
    setTimeout(function () {
      var container = document.getElementById(WIDGET_ID + "-container");
      if (container) container.remove();
    }, 400);
  }

  // -------------------------------------------------------------------------
  // Wire up widget interactions
  // -------------------------------------------------------------------------

  function wireEvents() {
    // Toggle collapse
    var toggleEl = $s("#ps-toggle");
    if (toggleEl) {
      toggleEl.addEventListener("click", function (e) {
        e.stopPropagation();
        toggleCollapse();
      });
      toggleEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleCollapse(); }
      });
    }

    // Header click also toggles collapse
    var headerEl = $s("#ps-header");
    if (headerEl) {
      headerEl.addEventListener("click", function () { toggleCollapse(); });
    }

    // Dismiss button
    var closeEl = $s("#ps-close");
    if (closeEl) {
      closeEl.addEventListener("click", function (e) {
        e.stopPropagation();
        dismissWidget();
      });
      closeEl.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dismissWidget(); }
      });
    }

    // Retry button
    var retryEl = $s("#ps-retry-btn");
    if (retryEl) {
      retryEl.addEventListener("click", function (e) {
        e.stopPropagation();
        startSummarization(true); // force = true — skip cache
      });
    }
  }

  // -------------------------------------------------------------------------
  // Main summarization flow
  // -------------------------------------------------------------------------

  /**
   * Run the full extraction → cache → API → render flow.
   * @param {boolean} [force] If true, bypass cache and always call the API.
   */
  function startSummarization(force) {
    // Check if already dismissed in this session
    try {
      if (sessionStorage.getItem(DISMISSED_KEY) === "1") {
        log.info("Widget dismissed in this session — not showing");
        return;
      }
    } catch (e) { /**/ }

    // Extract page content (expensive but synchronous)
    if (!_extractedText) {
      _extractedText = extractPageContent();
    }

    if (!_extractedText) {
      log.info("No usable content extracted — widget will not appear");
      return;
    }

    // Mount widget and show loading
    if (!_shadowRoot) {
      _shadowRoot = mountWidget();
      wireEvents();
    }
    showLoading();
    showWidget();

    // Check cache (unless force refresh)
    if (!force) {
      var cached = loadCache();
      if (cached) {
        log.info("Cache hit — rendering without API call");
        showContent(cached);
        return;
      }
    }

    // Fetch from backend
    fetchSummary(_extractedText)
      .then(function (data) {
        saveCache(data);
        showContent(data);
        log.info("Summary rendered | model=" + data.model);
      })
      .catch(function (err) {
        log.error("Summarization failed:", err);
        showError("Could not load summary.");
      });
  }

  // -------------------------------------------------------------------------
  // Bootstrap — wait for DOM to be ready before running
  // -------------------------------------------------------------------------

  function bootstrap() {
    // Short delay to let the host page finish rendering its own content,
    // which improves extraction accuracy on pages that manipulate the DOM
    // slightly after DOMContentLoaded (e.g. lazy-load placeholders).
    setTimeout(function () {
      startSummarization(false);
    }, 150);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap);
  } else {
    // DOM already ready (script loaded with defer/async)
    bootstrap();
  }

})(window, document);
