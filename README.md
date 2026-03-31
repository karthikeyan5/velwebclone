# VelWebClone

VelWebClone freezes any website into clean, editable Tailwind HTML. It captures the live rendered site (Playwright-based), runs DOM surgery to extract structure and content, converts inline styles to Tailwind utility classes, and scores the output visually using RMSE comparison. The result is a professional rebuild — maintainable, themeable, and accurate to the original — not a pixel-perfect mirror.

## Prerequisites

- **Node.js 18+** with npm
- **Playwright** — `npx playwright install chromium`
- **ImageMagick** — `sudo apt install imagemagick` (required by quality-gate.sh)
- **jq** — `sudo apt install jq` (required by freeze.sh)
- **bash** — standard shell scripting

```bash
cd tools/cloner/scripts
npm install
```

## CLI Quick Start

```bash
cd tools/cloner/scripts

# Step 1: Extract — freeze the site + apply DOM surgery + convert styles
node main.js extract --url https://example.com --output /tmp/my-clone --pipeline direct

# Step 2: Build — assemble pages + score
node main.js build --dir /tmp/my-clone --deploy /tmp/my-clone-built --clone-base http://localhost:3700

# Step 3: Review — side-by-side visual review in browser
node main.js review --dir /tmp/my-clone --clone-base http://localhost:3700
```

## API Routes

All routes require authentication (handled by Vel middleware).

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/velwebclone/clone` | Start an async clone job |
| POST | `/api/velwebclone/quality-gate` | Run RMSE quality comparison |
| POST | `/api/velwebclone/fix` | Agent-assisted element fix |
| GET | `/api/velwebclone/status/:jobId` | Poll job status |

### POST /api/velwebclone/clone

```json
{
  "url": "https://example.com",
  "mode": "direct",
  "outputDir": "/tmp/my-clone"
}
```

Modes:
- `direct` — fully deterministic, no LLM (default)
- `refined` — adds agent-assisted body rewrite loop after quality gate

Returns `{ "jobId": "vwc-...", "status": "pending" }`. Poll `/status/:jobId` for progress.

### POST /api/velwebclone/quality-gate

```json
{
  "originalUrl": "https://example.com",
  "cloneUrl": "https://clone.example.com",
  "outputDir": "/tmp/quality-output"
}
```

### GET /api/velwebclone/status/:jobId

Returns the full job object with `status` (pending/running/completed/failed), `result`, and `error`.

## Pipeline Overview

```
URL
 └─ freeze.sh          → frozen HTML + screenshots + pages.json
 └─ dom-surgery.js     → computed DOM → clean HTML (removes WordPress/React bloat)
 └─ style-to-tailwind.js → inline styles → Tailwind utility classes
 └─ assemble-page.js   → template + body → complete page
 └─ quality-gate.sh    → RMSE comparison (desktop + mobile)
 └─ review-ui.html     → side-by-side human review
```

### Freeze
`freeze.sh` uses Playwright to:
1. Discover all pages via `discover-pages.js` (crawls nav links)
2. Screenshot each page at 1440px (reference screenshots for scoring)
3. Save frozen HTML with all styles computed

### DOM Surgery
`dom-surgery.js` takes frozen HTML and produces clean structural HTML:
- Strips JavaScript (not needed for static rebuild)
- Preserves computed styles as inline attributes
- Flattens unnecessary wrapper divs
- Maintains exact text content

### Style Conversion
`style-to-tailwind.js` converts inline computed styles to Tailwind classes:
- Generates a `theme.css` mapping site colors/fonts
- Outputs zero-inline-style HTML
- Fully deterministic (no LLM)

### Assemble
`assemble-page.js` combines shared components (header/footer) with page-specific body:
- Handles subdirectory page paths
- Injects breadcrumb metadata
- Maintains image path references

### Score
`quality-gate.sh` compares original vs clone using ImageMagick RMSE:
- Screenshots both at 1280px desktop and 375px mobile
- Computes per-page RMSE score
- Passes at RMSE < 0.3

## Quality Scoring

RMSE (Root Mean Square Error) measures pixel-level visual difference:
- **< 0.1** — Near perfect (static sites, minimal styling)
- **0.1–0.2** — Excellent (most content-focused sites)
- **0.2–0.3** — Good (passes threshold, minor visual differences)
- **> 0.3** — Needs improvement (complex animations, carousels, plugin widgets)

The ~0.25 wall: getting below 0.25 with Tailwind CSS reconstruction requires extracting exact CSS values per-element. The DOM Surgery approach reliably achieves 0.1–0.25 for standard sites.

## Use Cases

1. **Site modernization** — Convert old PHP/WordPress sites to maintainable Tailwind
2. **Design reference** — Capture competitor site structure for analysis
3. **Migration prep** — Extract content and structure before rebuilding in a new stack
4. **Performance audits** — Get a clean rebuild to compare Lighthouse scores
5. **Offline mirrors** — Capture sites for offline browsing without JavaScript dependencies

## Architecture Notes

The Go server (`server/`) uses the Agent SDK to run shell scripts via the agent runtime — scripts are not executed as direct subprocesses. This means the agent must have shell access to the scripts directory and the agent-sdk.json must be correctly configured. See `agent-sdk.json` for the token configuration.

Job state is in-memory only — server restarts lose all job history. For persistent job tracking, use the CLI (`main.js`) directly.
