# VelWebClone — Roadmap

## Short-term (Next 1–2 months)

### Pipeline Robustness
- **Freeze verification gate** — automated RMSE check of frozen vs live before proceeding
- **Component detection** — auto-detect shared components beyond header/footer (sidebar, blog-card grids, sliders)
- **Strategy library integration** — wire `strategies/` into the main pipeline for WordPress/React SPA detection
- **Better error reporting** — structured per-page failure reasons instead of raw RMSE

### CLI Improvements
- `main.js review` — interactive approval workflow (approve/reject per page)
- `main.js status` — progress dashboard showing per-page pipeline state
- Named output directories using Vel app naming convention (`{domain}-freeze`, `{domain}-clone-direct`)

### Quality Gate
- Mobile RMSE scoring (375px) in addition to desktop
- Per-component RMSE tracking (not just full-page)
- Human review override: mark pages as approved even if they fail the automated gate

---

## Medium-term (3–6 months)

### VelBridge Proxy Mode
The current pipeline uses server-side Playwright. An alternative approach using the VelBridge transparent proxy:
- User visits any site through the VelBridge proxy
- Injected JavaScript extracts DOM, styles, and images natively in the user's browser
- No Playwright required — works even behind auth walls the server can't reach
- Floating UI ("Clone This Page") injected into the browsed site

### Strategy Library as Moat
Build a growing library of extraction strategies for known component types:
- `strategies/wordpress.js` — already started
- WordPress plugin components (Elementor, WPBakery, SmartSlider, WooCommerce)
- React SPA patterns (Next.js, Gatsby)
- Webflow sites
- Shopify themes

For each component type, multiple strategies can be scored automatically — pick the highest RMSE.

### Premium Service (GTM)
- Find large corporate sites with static/outdated architecture
- Auto-clone them using the pipeline
- Cold email: "We rebuilt your site in modern Tailwind — here's the live demo"
- Sales metric: page load improvement, Lighthouse score delta, code size reduction

Cold email template:
```
Subject: Your website, rebuilt — [X]% faster and editable by voice

Hi [Name],

We rebuilt [company].com in modern web standards. Same look, same content —
but [X]% faster to load and editable just by talking to it.

Live comparison: [link to side-by-side diff]

Happy to walk you through it.
```

---

## Long-term (6–12 months)

### Conversational Editing ("Talk to Your Website")
The sticky monetization feature: once a site is cloned into clean Tailwind, it becomes LLM-editable:
- "Make the hero headline bigger"
- "Change the primary color to navy blue"
- "Add a testimonials section after the services"

Because the code is clean (Tailwind, components, zero inline CSS), LLM edits are reliable. The LLM doesn't need to navigate a maze of WordPress plugin CSS.

### Live Injection UI
Instead of deploying and comparing static clones:
- The review UI shows the CURRENT LIVE site
- The clone overlay sits on top
- User clicks elements that look wrong
- Fixes are injected live (no page reload, smooth animation)
- Agent receives element context + visual diff → patches exactly that element

### Freemium Self-Service
- Pipeline fully automated (direct mode) for free tier
- LLM credits for "refined" mode — users choose which elements are worth spending credits
- Upsell: unlimited LLM credits + dedicated support + hosted deployment

### Database-Backed Review
Replace in-memory job store with persistent SQLite:
- Resume interrupted clone jobs
- Track per-page approval history
- Export review reports
- Webhook notifications on job completion

### Multi-Site Management
- Dashboard showing all cloned sites
- Re-run quality gate on demand (detect when original site changes)
- Scheduled re-freeze to keep clones fresh
