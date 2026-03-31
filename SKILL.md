# Website Cloner — Agent Skill Guide

Clone any website into clean, idiomatic Tailwind HTML. The output is a professional rebuild — responsive, maintainable — that looks like the original to end users.

## ⚠️ THE ENTRY POINT IS `main.js`

**Always use `main.js` for all operations. Do NOT run individual scripts manually except for debugging a specific step.**

The full pipeline is two commands:
```bash
cd /path/to/velwebclone/tools/cloner/scripts

# Step 1: Freeze + surgery + convert
node main.js extract --url https://example.com --output /tmp/my-site --pipeline direct

# Step 2: Assemble + deploy + score
node main.js build --dir /tmp/my-site --deploy /tmp/my-site-built --clone-base http://localhost:3700
```

Then review:
```bash
node main.js review --dir /tmp/my-site --clone-base http://localhost:3700
```

---

## Naming Convention

**Freeze deployment:** `{domain}-freeze`
- Dots → dashes
- Examples: `example-com-freeze`, `blog-example-com-freeze`

**Clone deployment:** `{domain}-clone-{pipeline}`
- `example-com-clone-direct` (no LLM)
- `example-com-clone-refined` (LLM-assisted)

**Rule:** Freeze and clone are ALWAYS separate Vel apps at separate URLs. Never overwrite one with the other. Side-by-side comparison requires two separate URLs.

Deploy command:
```bash
bash scripts/deploy.sh /tmp/my-site/frozen example-com-freeze --source https://example.com
bash scripts/deploy.sh /tmp/my-site-built example-com-clone-direct --source https://example.com
```

---

## **⛔ FREEZE VERIFICATION GATE — DO NOT SKIP**

**STOP. Before building ANYTHING after freezing:**

1. Deploy the freeze: `bash scripts/deploy.sh /tmp/my-site/frozen example-com-freeze`
2. Screenshot EVERY frozen page at 1440px
3. Compare each against the live original (RMSE < 0.1)
4. Fix common freeze issues:
   - Carousel items not visible (JavaScript-dependent)
   - Images not loading (absolute URL not rewritten)
   - Styles truncated (SingleFile capture incomplete)
5. **Only after ALL frozen pages score < 0.1 against the live original, proceed to step 2 (build)**

A bad freeze = bad clone. This gate catches the problem early.

---

## Two Pipelines

### Direct (no LLM)
```bash
node main.js extract --url https://example.com --output /tmp/my-site --pipeline direct
node main.js build --dir /tmp/my-site --deploy /tmp/my-site-built --clone-base http://localhost:3700
```
- Fully deterministic
- Zero inline CSS via auto-generated theme classes
- All content preserved
- First-try RMSE: typically 0.15–0.30

### Refined (LLM available)
```bash
node main.js extract --url https://example.com --output /tmp/my-site --pipeline refined
# Agent reads prompts/<slug>/prompt.md for each page
# Agent writes body.html in each prompt directory
node main.js build --dir /tmp/my-site --deploy /tmp/my-site-built --clone-base http://localhost:3700
```
- Same as direct, plus agent rewrites body content using Tailwind
- Rules for body.html (see below)

---

## Component Inventory

Don't stop at header + footer. Common components to detect and build:

| Component | Scope | Detection |
|-----------|-------|-----------|
| Header + Nav | Cross-page | All pages |
| Footer | Cross-page | All pages |
| Breadcrumb bar | Cross-page | Most inner pages |
| Sidebar | Cross-page | Blog/events pages |
| Blog card | Within-page | Archive/category pages |
| Gallery grid item | Within-page | Gallery pages |
| Member card | Within-page | Directory pages |
| Hero/slider | Page-specific | Homepage |
| CTA banner | Cross-page | Many pages |

For each component:
1. Extract from frozen HTML
2. Rebuild in pure Tailwind
3. Verify in isolation (test harness → screenshot → RMSE < 0.2)
4. Only then use in page assembly

The verification step prevents the #1 failure mode: assembling 20 pages from unverified components, getting bad scores across the board, not knowing which component failed.

### Component Verification
```bash
bash scripts/verify-components.sh /tmp/my-site/components /tmp/my-site/frozen/screenshots
```
Or manually:
```bash
node scripts/generate-test-harness.js components/header.html /tmp/test-header.html \
  --css components/theme.css --base-href https://example-com-freeze.vel.host/

# Screenshot at 1440px, compare RMSE < 0.2
node scripts/score-page.js --original /tmp/reference-header.png --clone /tmp/test-header.png
```

---

## Body Content Rules (Refined Pipeline)

When writing `body.html` for a page:
- **Zero** WordPress/CMS classes (`wp-`, `elementor-`, `vc_`, `et_`, etc.)
- **Zero** inline styles — use Tailwind utilities only
- All images reference `images/` directory with **exact filenames** from the freeze manifest
- All text **verbatim** from the prompt — no paraphrasing, no summarization
- Layout in Tailwind (flex, grid, gap, padding utilities)
- Must work with Tailwind CDN — no custom CSS files

---

## Scoring Discipline

- **Original URL** = live site OR freeze deployment (served via Vel)
- **Clone URL** = clone deployment (served via Vel)
- These MUST be different URLs — never the same
- Score: `node main.js score --original <freeze-url> --clone <clone-url>`
- Desktop viewport: 1280px or 1440px
- Pass threshold: RMSE < 0.3
- For very tall pages (>5000px): viewport-only comparison (900px) acceptable

---

## Individual Commands (for debugging only)

```bash
node main.js freeze    --url <url> --output <dir>         # Capture site snapshot
node main.js surgery   --url <url> --output <file>        # DOM cleanup
node main.js convert   --input <file> --output <file>     # Style → Tailwind
node main.js assemble  --dir <dir> --body <file> --output <file>  # Template + body
node main.js score     --original <url> --clone <url>     # Visual comparison
node main.js review    --dir <dir> [--port 3800]          # Human review UI
```

---

## Quality Results (as of March 2026)

| Site | Type | Desktop RMSE | Notes |
|------|------|-------------|-------|
| jekyllrb.com | Static (Jekyll) | 0.077 ✅ | Near-perfect |
| picocss.com (index) | Static (Next.js) | 0.243 ✅ | Layout passes |
| picocss.com (brand) | Static (Next.js) | 0.264 ✅ | Both views pass |
| gohugo.io | Static (Hugo) | 0.545 | Animation differences |
| essdee.fit | Webflow | 0.7–0.9 | Heavy animation site |

---

## The Three Rules (Refined Pipeline Agent)

1. **ZERO INVENTION** — Every image filename must come from the freeze manifest. Never guess or invent filenames.
2. **ZERO SUMMARIZATION** — Every element verbatim. 27 cards = 27 cards. Not 5 representative ones.
3. **ZERO ADDITION** — Nothing not in the source. No placeholder content, no extra CTAs, no additional sections.

---

## Architecture

Scripts are deterministic tools (zero LLM calls). The agent orchestrates.

```
URL → freeze.sh → dom-surgery.js → style-to-tailwind.js → assemble-page.js → quality-gate.sh
                                                                                     ↑
                                                                              score < 0.3? done
                                                                              score ≥ 0.3? escalate to agent
```

- `strategies/` — WordPress, React SPA, Static HTML detection
- `velbridge-proxy.js` — Experimental: transparent proxy + browser-side extraction
- `review-ui.html` — Side-by-side/overlay/mobile review with keyboard shortcuts
