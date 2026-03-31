#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# freeze.sh — Create a frozen local copy of a website for offline reference
#
# Usage: freeze.sh <url> <output-dir>
#
# Creates:
#   <output-dir>/
#     frozen/          — Clean HTML with local image paths (no base64, original filenames)
#     screenshots/     — Full-page screenshots of each page
#     styles.json      — Extracted computed styles
#     pages.json       — Page list with URLs and local paths
#
# After freezing, all quality gate runs and style extraction should use
# the frozen copy — never hit the live site again.
# ============================================================================

if [[ $# -lt 2 ]]; then
  echo "Usage: freeze.sh <url> <output-dir>"
  echo ""
  echo "Creates a frozen local reference of a website for offline comparison."
  echo "Run this ONCE at project start. All subsequent work uses the frozen copy."
  exit 1
fi

URL="${1%/}"
OUTPUT_DIR="$2"
SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"

# ---- Slugify function ----
# Converts a URL path to a safe ASCII filename.
# Handles percent-encoded non-ASCII (Tamil, Hindi, etc.) by hashing.
# e.g. "/about-sihma/" → "about-sihma"
#      "/sihma-%e0%ae%9a..." → "sihma-c3c1f3aa" (ascii prefix + hash)
#      "/category/sihma-events/" → "category_sihma-events"
slugify_path() {
  local url="$1"
  local base_url="$2"
  
  # Strip base URL, leading/trailing slashes, replace / with _
  local raw=$(echo "$url" | sed "s|${base_url}||; s|^/||; s|/$||; s|/|_|g")
  [[ -z "$raw" ]] && echo "index" && return
  
  # Check if it contains percent-encoded non-ASCII (e.g. %e0, %d0, %c2-%ef range)
  if echo "$raw" | grep -qiP '%[c-f][0-9a-f]'; then
    # Decode, extract ASCII prefix, hash full decoded path for uniqueness
    local decoded=$(python3 -c "from urllib.parse import unquote; print(unquote('$raw'))" 2>/dev/null || echo "$raw")
    local prefix=$(echo "$decoded" | grep -oP '^[a-zA-Z0-9_-]+' | head -1 | sed 's/-$//')
    local hash=$(echo -n "$decoded" | md5sum | cut -c1-8)
    if [[ -n "$prefix" ]]; then
      echo "${prefix}-${hash}"
    else
      echo "page-${hash}"
    fi
  else
    echo "$raw"
  fi
}

echo "🧊 Freezing: $URL"
echo "   Output: $OUTPUT_DIR"
echo ""

mkdir -p "$OUTPUT_DIR"/{frozen,screenshots}

# ---- Step 1: Discover pages ----
echo "📋 Step 1: Discovering pages..."

PAGES_JSON="$OUTPUT_DIR/pages.json"

node "$SCRIPTS_DIR/discover-pages.js" "$URL" "$PAGES_JSON"

PAGE_COUNT=$(jq '.pages | length' "$PAGES_JSON")
echo "   Found $PAGE_COUNT pages"

# ---- Step 2: Freeze each page with freeze-page.js ----
echo ""
echo "🧊 Step 2: Freezing pages with freeze-page.js..."

mkdir -p "$OUTPUT_DIR/images"

# Symlink images into frozen/ so file:// paths resolve correctly
# (frozen HTML references "images/file.jpg" relative to itself)
ln -sfn "$OUTPUT_DIR/images" "$OUTPUT_DIR/frozen/images" 2>/dev/null || true

# Build slug map (URL → slug) for downstream tools
SLUG_MAP="$OUTPUT_DIR/slug-map.json"
SLUG_MAP_TEMP="$OUTPUT_DIR/slug-map.json.tmp"
> "$SLUG_MAP_TEMP"  # Create empty temp file

declare -A successful_pages  # Track successfully processed pages

while IFS= read -r page_url; do
  # Create safe filename from path (handles non-ASCII URLs)
  page_path=$(slugify_path "$page_url" "$URL")
  frozen_file="$OUTPUT_DIR/frozen/${page_path}.html"

  if [[ -f "$frozen_file" ]]; then
    echo "   ⏭  $page_path (already frozen)"
    # File exists, consider it successful
    successful_pages["$page_url"]="$page_path"
    continue
  fi

  echo "   🧊 $page_path ..."
  if timeout 120 node "$SCRIPTS_DIR/freeze-page.js" "$page_url" "$frozen_file" "$OUTPUT_DIR/images"; then
    # Only add to successful pages if freeze-page.js succeeded
    successful_pages["$page_url"]="$page_path"
  else
    echo "      ⚠️  freeze-page.js failed/timed out for $page_path"
  fi
done < <(jq -r '.pages[].url' "$PAGES_JSON")

# Write slug map only for successfully processed pages
echo "{" > "$SLUG_MAP"
FIRST=true
for page_url in "${!successful_pages[@]}"; do
  page_path="${successful_pages[$page_url]}"
  
  if [[ "$FIRST" == "true" ]]; then
    FIRST=false
  else
    echo "," >> "$SLUG_MAP"
  fi
  printf '  "%s": "%s"' "$page_url" "$page_path" >> "$SLUG_MAP"
done
echo "" >> "$SLUG_MAP"
echo "}" >> "$SLUG_MAP"

rm -f "$SLUG_MAP_TEMP"  # Clean up

FROZEN_COUNT=$(ls "$OUTPUT_DIR/frozen/"*.html 2>/dev/null | wc -l)
echo "   Frozen: $FROZEN_COUNT pages"

# ---- Step 3: Screenshot each frozen page ----
echo ""
echo "📸 Step 3: Screenshotting frozen pages..."

node -e "
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const frozenDir = '${OUTPUT_DIR}/frozen';
  const ssDir = '${OUTPUT_DIR}/screenshots';
  
  const files = fs.readdirSync(frozenDir).filter(f => f.endsWith('.html'));
  
  for (const file of files) {
    const name = file.replace('.html', '');
    const ssPath = path.join(ssDir, name + '.png');
    
    if (fs.existsSync(ssPath)) {
      console.log('  ⏭  ' + name + ' (already captured)');
      continue;
    }
    
    console.log('  📸 ' + name);
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    
    try {
      await page.goto('file://' + path.join(frozenDir, file), { waitUntil: 'load', timeout: 30000 });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: ssPath, fullPage: true });
    } catch (e) {
      console.log('    ⚠️  Failed: ' + e.message);
    }
    
    await page.close();
  }
  
  await browser.close();
})();
" 2>&1

SS_COUNT=$(ls "$OUTPUT_DIR/screenshots/"*.png 2>/dev/null | wc -l)
echo "   Screenshots: $SS_COUNT"

# ---- Step 4: Extract computed styles ----
echo ""
echo "🎨 Step 4: Extracting computed styles..."

# Extract from the live site (frozen HTML may not render CSS correctly from file://)
# But save alongside frozen copy so everything is in one place
node "$SCRIPTS_DIR/extract-computed-styles.js" "$URL" "$OUTPUT_DIR/styles.json" 2>&1

# ---- Step 5: Images (handled by freeze-page.js) ----
echo ""
echo "📥 Step 5: Verifying images..."
# freeze-page.js (Step 2) already downloads all images to $OUTPUT_DIR/images/
# during the freeze pass. No separate download step needed.
IMAGE_COUNT=$(ls "$OUTPUT_DIR/images/" 2>/dev/null | wc -l)
echo "   Images present: $IMAGE_COUNT files in $OUTPUT_DIR/images/"

# ---- Step 6: Extract section structure ----
echo ""
echo "📐 Step 6: Extracting section structure..."

node "$SCRIPTS_DIR/extract-sections.js" "$URL" "$OUTPUT_DIR/sections.json" 2>&1

# ---- Step 7: Generate builder spec ----
echo ""
echo "📝 Step 7: Generating builder spec..."

node "$SCRIPTS_DIR/generate-spec.js" "$OUTPUT_DIR/sections.json" "$OUTPUT_DIR/styles.json" "$OUTPUT_DIR/builder-spec.md" 2>&1

# ---- Step 8: Verify freeze completeness ----
echo ""
echo "🔍 Step 8: Verifying freeze completeness..."

VERIFY_FAILED=0
node "$SCRIPTS_DIR/verify-freeze.js" "$URL" "$OUTPUT_DIR/sections.json" "$OUTPUT_DIR/images" 2>&1 || VERIFY_FAILED=1

echo ""
if [[ $VERIFY_FAILED -eq 0 ]]; then
  echo "✅ Freeze VERIFIED and complete!"
else
  echo "⚠️  Freeze completed with GAPS — review issues above before building."
  echo "   Re-run extract-sections.js or download missing images, then verify again:"
  echo "   node $SCRIPTS_DIR/verify-freeze.js $URL $OUTPUT_DIR/sections.json $OUTPUT_DIR/images"
fi

echo "   Frozen pages:    $OUTPUT_DIR/frozen/ ($FROZEN_COUNT files)"
echo "   Screenshots:     $OUTPUT_DIR/screenshots/ ($SS_COUNT files)"
echo "   Styles:          $OUTPUT_DIR/styles.json"
echo "   Sections:        $OUTPUT_DIR/sections.json"
echo "   Builder spec:    $OUTPUT_DIR/builder-spec.md"
echo "   Pages list:      $OUTPUT_DIR/pages.json"
echo ""
echo "📌 Next steps:"
echo "   1. Feed builder-spec.md to a builder agent as the build prompt"
echo "   2. Quality gate: quality-gate.sh file://$OUTPUT_DIR/frozen <clone-url> <qg-output>"
echo "   3. Style ref: $OUTPUT_DIR/styles.json"
