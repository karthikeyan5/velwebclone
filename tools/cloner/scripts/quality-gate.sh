#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# quality-gate.sh — Screenshot + RMSE diff comparison
# Usage: quality-gate.sh <original-url> <clone-url> <output-dir> [--pages pages.json]
#
# Screenshots both the original and cloned sites, runs ImageMagick RMSE
# comparison, and generates a report sorted by worst diff first.
# ============================================================================

if [[ $# -lt 3 ]]; then
  echo "Usage: quality-gate.sh <original-url> <clone-url> <output-dir> [--pages pages.json]"
  echo ""
  echo "Screenshots original and cloned sites, runs perceptual diff."
  echo ""
  echo "Arguments:"
  echo "  original-url  Base URL of the original site"
  echo "  clone-url     Base URL or file:// path of the cloned site"
  echo "  output-dir    Directory for screenshots, diffs, and report"
  echo "  --pages       Path to pages.json (from crawl.sh). If omitted, only tests /"
  echo ""
  echo "Options:"
  echo "  --threshold N  RMSE threshold (default: 0.2)"
  echo ""
  echo "Output: report.md with RMSE scores, diff images"
  echo "Exit code: 0 if all pass, 1 if any exceed threshold"
  exit 1
fi

ORIGINAL_URL="${1%/}"
CLONE_URL="${2%/}"
OUTPUT_DIR="$3"
PAGES_FILE=""
THRESHOLD="0.2"

shift 3
while [[ $# -gt 0 ]]; do
  case "$1" in
    --pages) PAGES_FILE="$2"; shift 2 ;;
    --threshold) THRESHOLD="$2"; shift 2 ;;
    --discover) DISCOVER=true; shift ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

# Check dependencies
for cmd in compare npx; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "❌ Required command not found: $cmd"
    if [[ "$cmd" == "compare" ]]; then
      echo "   Install ImageMagick: sudo apt install imagemagick"
    fi
    exit 1
  fi
done

mkdir -p "$OUTPUT_DIR"/{original,clone,diff}

# Build list of page paths to test
PAGES=()
if [[ -n "$PAGES_FILE" && -f "$PAGES_FILE" ]]; then
  while IFS= read -r page_url; do
    # Extract path from full URL
    page_path=$(echo "$page_url" | sed 's|https\?://[^/]*||')
    [[ -z "$page_path" ]] && page_path="/"
    PAGES+=("$page_path")
  done < <(jq -r '.pages[].url' "$PAGES_FILE" 2>/dev/null || echo "$ORIGINAL_URL")
elif [[ "$CLONE_URL" == file://* ]]; then
  # Auto-discover pages from local clone directory
  CLONE_DIR="${CLONE_URL#file://}"
  while IFS= read -r dir; do
    rel_path="${dir#$CLONE_DIR}"
    [[ -z "$rel_path" ]] && rel_path="/"
    PAGES+=("$rel_path")
  done < <(find "$CLONE_DIR" -name "index.html" -exec dirname {} \; | sort)
  # Always include root
  if [[ ${#PAGES[@]} -eq 0 ]]; then
    PAGES=("/")
  fi
elif [[ "$CLONE_URL" == http* && "${DISCOVER:-}" == "true" ]]; then
  # Discover pages from original site's nav links
  echo "🔎 Discovering pages from nav links..."
  DISCOVERED=$(node -e "
    const { chromium } = require('playwright');
    (async () => {
      const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
      const page = await browser.newPage();
      await page.goto('${ORIGINAL_URL}', { waitUntil: 'networkidle', timeout: 60000 });
      const links = await page.evaluate((baseUrl) => {
        const origin = new URL(baseUrl).origin;
        const paths = new Set(['/']);
        document.querySelectorAll('a[href]').forEach(a => {
          try {
            const url = new URL(a.href, baseUrl);
            if (url.origin === origin && url.pathname !== '/' && !url.hash) {
              paths.add(url.pathname.replace(/\\/\$/, '/'));
            }
          } catch(e) {}
        });
        return Array.from(paths);
      }, '${ORIGINAL_URL}');
      links.forEach(l => console.log(l));
      await browser.close();
    })();
  " 2>/dev/null)
  while IFS= read -r discovered_path; do
    [[ -n "$discovered_path" ]] && PAGES+=("$discovered_path")
  done <<< "$DISCOVERED"
  echo "   Found ${#PAGES[@]} pages"
elif [[ "$CLONE_URL" == http* ]]; then
  echo "⚠️  No pages.json provided and clone is remote. Testing / only."
  echo "   Use --discover to auto-find pages, or --pages pages.json for full comparison."
  PAGES=("/")
else
  PAGES=("/")
fi

echo "🔍 Quality Gate — comparing ${#PAGES[@]} page(s)"
echo "   Original: $ORIGINAL_URL"
echo "   Clone:    $CLONE_URL"
echo "   Threshold: $THRESHOLD"
echo ""

# Screenshot function using Playwright
screenshot_page() {
  local url="$1"
  local output_path="$2"

  node -e "
    const { chromium } = require('playwright');
    (async () => {
      const browser = await chromium.launch({ headless: true });
      const page = await browser.newPage();
      await page.setViewportSize({ width: 1280, height: 900 });
      try {
        await page.goto('${url}', { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForTimeout(2000);
        await page.screenshot({ path: '${output_path}', fullPage: true });
      } catch (e) {
        console.error('Screenshot failed:', e.message);
        process.exit(1);
      }
      await browser.close();
    })();
  " 2>/dev/null
}

# Results array for report
declare -a RESULTS=()
FAIL_COUNT=0

for page_path in "${PAGES[@]}"; do
  # Sanitize path for filename
  safe_name=$(echo "$page_path" | sed 's|^/||; s|/$||; s|/|_|g; s|^$|index|')

  original_img="$OUTPUT_DIR/original/${safe_name}.png"
  clone_img="$OUTPUT_DIR/clone/${safe_name}.png"
  diff_img="$OUTPUT_DIR/diff/${safe_name}_diff.png"

  echo "  📸 Page: $page_path"

  # Screenshot original
  echo "     ↳ Screenshotting original ..."
  screenshot_page "${ORIGINAL_URL}${page_path}" "$original_img" || {
    echo "     ⚠️  Failed to screenshot original"
    RESULTS+=("$page_path|ERROR|Failed to screenshot original")
    continue
  }

  # Screenshot clone
  echo "     ↳ Screenshotting clone ..."
  screenshot_page "${CLONE_URL}${page_path}" "$clone_img" || {
    echo "     ⚠️  Failed to screenshot clone"
    RESULTS+=("$page_path|ERROR|Failed to screenshot clone")
    continue
  }

  # Normalize image sizes for comparison
  ORIG_SIZE=$(identify -format "%wx%h" "$original_img" 2>/dev/null || echo "0x0")
  CLONE_SIZE=$(identify -format "%wx%h" "$clone_img" 2>/dev/null || echo "0x0")

  if [[ "$ORIG_SIZE" != "$CLONE_SIZE" ]]; then
    echo "     ↳ Resizing (original: $ORIG_SIZE, clone: $CLONE_SIZE) ..."
    # Resize both to the smaller height, same width
    ORIG_H=$(echo "$ORIG_SIZE" | cut -dx -f2)
    CLONE_H=$(echo "$CLONE_SIZE" | cut -dx -f2)
    TARGET_H=$((ORIG_H < CLONE_H ? ORIG_H : CLONE_H))

    convert "$original_img" -resize "1280x${TARGET_H}!" -extent "1280x${TARGET_H}" "$original_img" 2>/dev/null || true
    convert "$clone_img" -resize "1280x${TARGET_H}!" -extent "1280x${TARGET_H}" "$clone_img" 2>/dev/null || true
  fi

  # Run RMSE comparison
  echo "     ↳ Computing RMSE diff ..."
  RMSE_OUTPUT=$(compare -metric RMSE "$original_img" "$clone_img" "$diff_img" 2>&1 || true)
  RMSE_VALUE=$(echo "$RMSE_OUTPUT" | grep -oP '^\S+' | head -1 || echo "0")
  # Normalize RMSE to 0-1 range (divide by max value 65535 for 16-bit)
  RMSE_NORMALIZED=$(echo "$RMSE_OUTPUT" | grep -oP '\([\d.]+\)' | tr -d '()' || echo "0")

  if [[ -z "$RMSE_NORMALIZED" || "$RMSE_NORMALIZED" == "0" ]]; then
    # Try to calculate from raw value
    RMSE_NORMALIZED=$(echo "scale=6; $RMSE_VALUE / 65535" | bc 2>/dev/null || echo "0")
  fi

  # Check threshold
  PASS="✅"
  if (( $(echo "$RMSE_NORMALIZED > $THRESHOLD" | bc -l 2>/dev/null || echo 0) )); then
    PASS="❌"
    ((FAIL_COUNT++)) || true
  fi

  echo "     $PASS RMSE: $RMSE_NORMALIZED (threshold: $THRESHOLD)"
  RESULTS+=("$page_path|$RMSE_NORMALIZED|$PASS")
done

# --- Generate Report ---
echo ""
echo "📊 Generating report ..."

REPORT="$OUTPUT_DIR/report.md"
{
  echo "# Quality Gate Report"
  echo ""
  echo "- **Original:** $ORIGINAL_URL"
  echo "- **Clone:** $CLONE_URL"
  echo "- **Date:** $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "- **Threshold:** $THRESHOLD"
  echo "- **Pages tested:** ${#PAGES[@]}"
  echo "- **Passed:** $((${#PAGES[@]} - FAIL_COUNT)) / ${#PAGES[@]}"
  echo ""
  echo "## Results (sorted worst-first)"
  echo ""
  echo "| Status | Page | RMSE | Diff Image |"
  echo "|--------|------|------|------------|"

  # Sort by RMSE descending (worst first)
  printf '%s\n' "${RESULTS[@]}" | sort -t'|' -k2 -rn | while IFS='|' read -r page rmse status; do
    safe_name=$(echo "$page" | sed 's|^/||; s|/$||; s|/|_|g; s|^$|index|')
    echo "| $status | \`$page\` | $rmse | [diff](diff/${safe_name}_diff.png) |"
  done

  echo ""
  if [[ $FAIL_COUNT -gt 0 ]]; then
    echo "## ⚠️ $FAIL_COUNT page(s) exceeded threshold"
    echo ""
    echo "Review the diff images above for the failing pages and fix the issues."
  else
    echo "## ✅ All pages within threshold"
  fi
} > "$REPORT"

echo ""
echo "✅ Quality gate complete!"
echo "   Report: $REPORT"
echo "   Passed: $((${#PAGES[@]} - FAIL_COUNT)) / ${#PAGES[@]}"

if [[ $FAIL_COUNT -gt 0 ]]; then
  echo "   ❌ $FAIL_COUNT page(s) exceeded threshold of $THRESHOLD"
  exit 1
else
  echo "   ✅ All pages within threshold"
  exit 0
fi
