# Approaches History — Research Archive

This document archives the R&D journey that led to the current DOM Surgery pipeline (v3/v4). Kept for reference; not operational.

---

## Context

Seven approaches were tested to clone a WordPress site homepage. Target RMSE: 0.15. All tools are framework-agnostic — they work at the rendered DOM/CSS level, not the CMS level.

---

## The 7 Approaches

### Approach 1: Style Extraction Only — RMSE 0.4172
Extract colors, fonts, sizes. Give LLM just style values + section names. LLM builds from scratch.

❌ Not viable. LLM invents everything — wrong layouts, wrong content, wrong backgrounds. But style extraction itself (`extract-computed-styles.js`) is essential as a component of later approaches.

### Approach 2: Style + Manual Structure Hints — RMSE 0.3303
Manual description of each section's layout + extracted styles.

⚠️ Better, but manual effort defeats the purpose. LLM still adds content.

### ⭐ Approach 3: Auto-Generated Builder Spec — RMSE 0.2561 (BEST LLM approach)
`extract-sections.js` + `generate-spec.js` + `extract-computed-styles.js`

How it works:
1. `extract-sections.js` crawls the live page and extracts every section: background, height, padding, column layout %, text blocks (with exact content), image positions
2. `generate-spec.js` combines into a markdown "builder spec" — a structured document listing every section, every text block, every image, every color
3. Feed the builder spec to an LLM: "Build this exactly"

Result: 0.2561 — beat a manually-iterated 7-phase clone (0.2777) on the FIRST try.

✅ Best approach for editable Tailwind output via LLM. This is the v3 production workflow.

### Approach 4: Tighter Spec — RMSE 0.2795 (REGRESSION)
Same as v3 but with more detailed section descriptions (exact pixel heights, border styles, decorative elements).

❌ Regressed. Over-specification hurts. Too much detail = more for the LLM to misinterpret. There's a sweet spot: v3 spec detail level is approximately right.

### Approach 5: DOM Cleanup — RMSE 0.2572
`extract-clean-dom.js` — extracts actual rendered DOM (50KB stripped HTML), gives it to LLM to clean up (swap URLs, add Tailwind, remove junk).

⚠️ Same as v3. Even with real DOM structure, Tailwind recreation introduces the same ~0.25 gap.

### Approach 6: Real DOM + Real CSS — RMSE 0.3024 (WORSE)
`extract-used-css.js` — extracts only CSS rules matching elements on the page. Combine stripped HTML + extracted used CSS.

❌ CSS rule ordering/specificity breaks when separated from the full DOM nesting. WordPress theme CSS depends on complete DOM structure. Also defeats the "editable Tailwind" goal.

### Approach 7: SingleFile Slim — Not scored (killed)
`slim-frozen.js` — take a SingleFile frozen copy (pixel-perfect by definition), strip base64 images, replace with file paths. Serve directly.

❌ Wrong direction. Produces non-editable output. The entire goal is clean, maintainable Tailwind — not a frozen artifact.

---

## Why v3/DOM Surgery Won

The LLM spec approach (v3) and the DOM Surgery approach (v4 concept) solve different problems:

- **v3** uses an LLM to rebuild from a spec — great for getting clean Tailwind but capped at ~0.25 RMSE
- **DOM Surgery** (`dom-surgery.js`) bypasses LLM for the layout/structure question entirely — it takes the computed rendered DOM and surgically extracts it, then converts computed styles to Tailwind

DOM Surgery became the primary pipeline because:
1. Zero LLM for the deterministic pipeline (faster, cheaper, reproducible)
2. Preserves more structural accuracy than LLM interpretation
3. The ~0.25 RMSE wall applies to LLM recreation — DOM surgery can achieve lower

The v3 spec approach is still available (`generate-spec.js`) for cases where an agent needs to rebuild from scratch with no frozen reference.

---

## The ~0.25 RMSE Wall (LLM Approaches)

The gap between 0.25 and 0.15 is NOT content or color issues — those are solved by the builder spec. It's:
- Exact padding/margin values (Tailwind has fixed steps, original has arbitrary pixels)
- Font rendering differences (browser-specific subpixel anti-aliasing)
- Box-shadow spread differences
- Margin collapsing behavior
- Fractional pixel borders

Getting below 0.25 with Tailwind LLM rebuilding would require extracting and applying EXACT CSS values per-element. That's what approaches 5/6 attempted — they just broke CSS specificity/ordering.

DOM Surgery sidesteps this by preserving computed styles directly (no LLM re-interpretation).

---

## Freeze Method Comparison

Three methods were tested for capturing frozen HTML:

| Method | Quality | Speed | Editable Output |
|--------|---------|-------|-----------------|
| SingleFile (browser ext) | Pixel-perfect | Fast | No (embedded base64) |
| SingleFile stripped | Good | Fast | Partial (images replaced) |
| Playwright server-side | Good | Medium | Yes (clean HTML) |

**Playwright won** for the main pipeline because:
- Server-side, no browser extension needed
- Outputs clean HTML with separate image files
- Scriptable and reproducible
- Works in CI/headless environments

SingleFile results are pixel-accurate but produce monolithic files unsuitable for Tailwind rebuilding.

---

## Key Lessons

1. **Don't over-specify** — v3 spec at "medium detail" beats v4 at "high detail"
2. **Framework extraction is agnostic** — WordPress, React, Shopify all work the same way at the computed DOM level
3. **The freeze quality determines the rebuild quality** — always verify the freeze before rebuilding
4. **Component verification gates prevent cascade failures** — unverified components cause all pages to fail, making diagnosis impossible
5. **The LLM is optional** — the direct pipeline (no LLM) achieves passing RMSE for most sites
