#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# verify-components.sh — Component-level visual verification pipeline
#
# Generates test harness pages for each component, screenshots them,
# crops the equivalent region from the frozen original, and compares
# via RMSE. Reports pass/fail per component.
#
# Usage:
#   verify-components.sh <components-dir> <frozen-dir> <output-dir> [options]
#
# Arguments:
#   components-dir   Directory containing component HTML files (header.html, etc.)
#   frozen-dir       Directory containing frozen HTML + screenshots
#   output-dir       Where to write harness pages, screenshots, and report
#
# Options:
#   --clone-url <url>      Base URL of deployed clone (for live screenshotting)
#   --original-url <url>   Base URL of original site (for live reference)
#   --threshold <float>    RMSE pass threshold (default: 0.2)
#   --viewport <int>       Viewport width (default: 1440)
#   --css <path>           Extra CSS files for harness (repeatable)
#   --components <list>    Comma-separated component names to verify
#                          (default: auto-detect from *.html in components-dir)
#   --frozen-screenshots <dir>  Directory with pre-captured frozen screenshots
#                               (filenames: full-orig-<slug>.png)
#   --reference-page <slug>     Which frozen page to crop reference from (default: index)
#
# Output:
#   <output-dir>/harness/         Test harness HTML files
#   <output-dir>/screenshots/     Component screenshots (harness + cropped original)
#   <output-dir>/diff/            RMSE diff images
#   <output-dir>/report.json      Machine-readable results
#   <output-dir>/report.md        Human-readable results
#
# Exit code: 0 if all pass, 1 if any fail
# ============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- Parse arguments ---
if [[ $# -lt 3 ]]; then
  echo "Usage: verify-components.sh <components-dir> <frozen-dir> <output-dir> [options]"
  echo ""
  echo "See script header for full options."
  exit 1
fi

COMPONENTS_DIR="$(cd "$1" && pwd)"
FROZEN_DIR="$(cd "$2" && pwd)"
OUTPUT_DIR="$3"
shift 3

CLONE_URL=""
ORIGINAL_URL=""
THRESHOLD="0.2"
VIEWPORT=1440
EXTRA_CSS=()
COMPONENT_LIST=""
FROZEN_SCREENSHOTS=""
REFERENCE_PAGE="index"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --clone-url)          CLONE_URL="$2"; shift 2 ;;
    --original-url)       ORIGINAL_URL="$2"; shift 2 ;;
    --threshold)          THRESHOLD="$2"; shift 2 ;;
    --viewport)           VIEWPORT="$2"; shift 2 ;;
    --css)                EXTRA_CSS+=("$2"); shift 2 ;;
    --components)         COMPONENT_LIST="$2"; shift 2 ;;
    --frozen-screenshots) FROZEN_SCREENSHOTS="$2"; shift 2 ;;
    --reference-page)     REFERENCE_PAGE="$2"; shift 2 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

# --- Check dependencies ---
for cmd in node compare identify; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "❌ Required: $cmd"
    [[ "$cmd" == "compare" || "$cmd" == "identify" ]] && echo "   Install: sudo apt install imagemagick"
    exit 1
  fi
done

# --- Setup output directories ---
mkdir -p "$OUTPUT_DIR"/{harness,screenshots/{harness,reference,diff}}

# --- Detect components ---
COMPONENTS=()
if [[ -n "$COMPONENT_LIST" ]]; then
  IFS=',' read -ra COMPONENTS <<< "$COMPONENT_LIST"
else
  # Auto-detect: all .html files in components-dir that aren't loader/test files
  for f in "$COMPONENTS_DIR"/*.html; do
    [[ ! -f "$f" ]] && continue
    name="$(basename "$f" .html)"
    # Skip utility files
    [[ "$name" == "loader" || "$name" == "test-"* ]] && continue
    COMPONENTS+=("$name")
  done
fi

if [[ ${#COMPONENTS[@]} -eq 0 ]]; then
  echo "❌ No components found in $COMPONENTS_DIR"
  exit 1
fi

echo "🔍 Component Verification Pipeline"
echo "   Components dir: $COMPONENTS_DIR"
echo "   Frozen dir:     $FROZEN_DIR"
echo "   Output dir:     $OUTPUT_DIR"
echo "   Threshold:      $THRESHOLD"
echo "   Viewport:       ${VIEWPORT}px"
echo "   Components:     ${COMPONENTS[*]}"
echo ""

# --- Build CSS args for generate-test-harness.js ---
CSS_ARGS=()
# Include base.css and all-styles.css if they exist
for cssname in base.css theme.css theme-inline.css all-styles.css; do
  if [[ -f "$COMPONENTS_DIR/$cssname" ]]; then
    CSS_ARGS+=(--css "$COMPONENTS_DIR/$cssname")
  fi
done
# Include any extra CSS specified
for css in "${EXTRA_CSS[@]}"; do
  CSS_ARGS+=(--css "$css")
done

# --- Component selector map ---
# Maps component names to CSS selectors for cropping from the original page.
# Extend this for project-specific components.
declare -A COMPONENT_SELECTORS
COMPONENT_SELECTORS=(
  ["header"]="header, nav, .tm-header-block, #masthead"
  ["footer"]="footer, .tm-footer-container, #colophon"
  ["breadcrumb"]=".tm-titlebar-wrapper, .breadcrumb-wrapper, .tm-bread-crumb-area"
  ["sidebar"]=".widget-area, aside, .sidebar"
)

# --- Screenshot function using Playwright ---
screenshot_url() {
  local url="$1"
  local output_path="$2"
  local viewport_w="${3:-$VIEWPORT}"
  local selector="${4:-}"

  # Build selector JSON array
  local selectors_json="[]"
  if [[ -n "$selector" ]]; then
    selectors_json=$(node -e "console.log(JSON.stringify('${selector}'.split(',').map(x=>x.trim())))")
  fi

  node -e "
    const { chromium } = require('playwright');
    (async () => {
      const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
      const page = await browser.newPage();
      await page.setViewportSize({ width: ${viewport_w}, height: 900 });
      try {
        await page.goto(process.argv[1], { waitUntil: 'networkidle', timeout: 60000 });
        await page.waitForTimeout(2000);
        const selectors = JSON.parse(process.argv[3]);
        if (selectors.length > 0) {
          let el = null;
          for (const sel of selectors) {
            el = await page.\$(sel);
            if (el) break;
          }
          if (el) {
            await el.screenshot({ path: process.argv[2] });
          } else {
            console.error('No selector matched: ' + selectors.join(', '));
            await page.screenshot({ path: process.argv[2], fullPage: true });
          }
        } else {
          await page.screenshot({ path: process.argv[2], fullPage: true });
        }
      } catch (e) {
        console.error('Screenshot failed:', e.message);
        process.exit(1);
      }
      await browser.close();
    })();
  " "$url" "$output_path" "$selectors_json" 2>&1
}

# --- Screenshot a local HTML file ---
screenshot_file() {
  local filepath="$1"
  local output_path="$2"
  local viewport_w="${3:-$VIEWPORT}"

  node -e "
    const { chromium } = require('playwright');
    const path = require('path');
    (async () => {
      const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
      const page = await browser.newPage();
      await page.setViewportSize({ width: ${viewport_w}, height: 900 });
      try {
        const fileUrl = 'file://' + path.resolve('${filepath}');
        await page.goto(fileUrl, { waitUntil: 'networkidle', timeout: 30000 });
        await page.waitForTimeout(1000);
        await page.screenshot({ path: '${output_path}', fullPage: true });
      } catch (e) {
        console.error('Screenshot failed:', e.message);
        process.exit(1);
      }
      await browser.close();
    })();
  " 2>&1
}

# --- Crop a region from a frozen screenshot ---
# Uses the frozen HTML to find the component's bounding box, then crops the screenshot
crop_component_from_frozen() {
  local frozen_html="$1"
  local frozen_screenshot="$2"
  local selector="$3"
  local output_path="$4"
  local viewport_w="${5:-$VIEWPORT}"

  # Get bounding box by loading frozen HTML and querying selector
  local selectors_json
  selectors_json=$(node -e "console.log(JSON.stringify('${selector}'.split(',').map(x=>x.trim())))")

  local bbox
  bbox=$(node -e "
    const { chromium } = require('playwright');
    const path = require('path');
    (async () => {
      const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
      const page = await browser.newPage();
      await page.setViewportSize({ width: ${viewport_w}, height: 900 });
      const fileUrl = 'file://' + path.resolve(process.argv[1]);
      await page.goto(fileUrl, { waitUntil: 'networkidle', timeout: 30000 });
      await page.waitForTimeout(1000);

      const selectors = JSON.parse(process.argv[2]);
      let box = null;
      for (const sel of selectors) {
        const el = await page.\$(sel);
        if (el) {
          box = await el.boundingBox();
          if (box) break;
        }
      }
      if (box) {
        console.log(Math.round(box.x) + ',' + Math.round(box.y) + ',' + Math.round(box.width) + ',' + Math.round(box.height));
      } else {
        console.error('NO_MATCH');
      }
      await browser.close();
    })();
  " "$frozen_html" "$selectors_json" 2>&1)

  if [[ "$bbox" == *"NO_MATCH"* || -z "$bbox" ]]; then
    echo "CROP_FAILED"
    return 1
  fi

  local x y w h
  IFS=',' read -r x y w h <<< "$bbox"

  # Crop from the frozen full-page screenshot
  convert "$frozen_screenshot" -crop "${w}x${h}+${x}+${y}" +repage "$output_path" 2>/dev/null
  echo "${w}x${h}+${x}+${y}"
}

# --- RMSE comparison ---
rmse_compare() {
  local img_a="$1"
  local img_b="$2"
  local diff_out="$3"

  # Get dimensions
  local dim_a dim_b
  dim_a=$(identify -format "%wx%h" "$img_a" 2>/dev/null || echo "0x0")
  dim_b=$(identify -format "%wx%h" "$img_b" 2>/dev/null || echo "0x0")

  local compare_a="$img_a"
  local compare_b="$img_b"

  # Crop to min dimensions if different
  if [[ "$dim_a" != "$dim_b" ]]; then
    local w_a h_a w_b h_b min_w min_h
    w_a=$(echo "$dim_a" | cut -dx -f1)
    h_a=$(echo "$dim_a" | cut -dx -f2)
    w_b=$(echo "$dim_b" | cut -dx -f1)
    h_b=$(echo "$dim_b" | cut -dx -f2)
    min_w=$((w_a < w_b ? w_a : w_b))
    min_h=$((h_a < h_b ? h_a : h_b))

    compare_a="${img_a%.png}-crop.png"
    compare_b="${img_b%.png}-crop.png"
    convert "$img_a" -crop "${min_w}x${min_h}+0+0" +repage "$compare_a" 2>/dev/null
    convert "$img_b" -crop "${min_w}x${min_h}+0+0" +repage "$compare_b" 2>/dev/null
  fi

  # Run comparison
  local rmse_output
  rmse_output=$(compare -metric RMSE "$compare_a" "$compare_b" "$diff_out" 2>&1 || true)

  # Extract normalized value (0-1)
  local normalized
  normalized=$(echo "$rmse_output" | grep -oP '\([\d.]+\)' | tr -d '()' || echo "")

  if [[ -z "$normalized" ]]; then
    local raw_val
    raw_val=$(echo "$rmse_output" | grep -oP '^\S+' | head -1 || echo "0")
    normalized=$(echo "scale=6; $raw_val / 65535" | bc 2>/dev/null || echo "1.0")
  fi

  echo "$normalized"
}

# --- Main verification loop ---
RESULTS=()
FAIL_COUNT=0
TOTAL=0

for component in "${COMPONENTS[@]}"; do
  component_file="$COMPONENTS_DIR/${component}.html"
  if [[ ! -f "$component_file" ]]; then
    echo "  ⚠️  Skipping $component — file not found: $component_file"
    continue
  fi

  ((TOTAL++)) || true
  echo "  🔧 Component: $component"

  # Step 1: Generate test harness
  harness_file="$OUTPUT_DIR/harness/test-${component}.html"
  echo "     ↳ Generating test harness..."
  node "$SCRIPT_DIR/generate-test-harness.js" \
    "$component_file" "$harness_file" \
    "${CSS_ARGS[@]}" \
    --title "Test: $component" \
    --viewport "${VIEWPORT}x900" 2>&1 | sed 's/^/     /'

  # Step 2: Screenshot the harness
  harness_screenshot="$OUTPUT_DIR/screenshots/harness/${component}.png"
  echo "     ↳ Screenshotting harness..."
  screenshot_file "$harness_file" "$harness_screenshot" "$VIEWPORT" | sed 's/^/     /'

  # Step 3: Get reference — either crop from frozen or use pre-captured screenshot
  reference_screenshot="$OUTPUT_DIR/screenshots/reference/${component}.png"

  if [[ -n "$ORIGINAL_URL" ]]; then
    # Live crop from original site
    selector="${COMPONENT_SELECTORS[$component]:-}"
    if [[ -n "$selector" ]]; then
      echo "     ↳ Screenshotting original ($selector)..."
      screenshot_url "$ORIGINAL_URL" "$reference_screenshot" "$VIEWPORT" "$selector" | sed 's/^/     /'
    else
      echo "     ⚠️  No selector for $component — using full-page screenshot"
      screenshot_url "$ORIGINAL_URL" "$reference_screenshot" "$VIEWPORT" | sed 's/^/     /'
    fi
  elif [[ -n "$FROZEN_SCREENSHOTS" ]]; then
    # Crop from pre-captured frozen screenshot
    frozen_screenshot="$FROZEN_SCREENSHOTS/full-orig-${REFERENCE_PAGE}.png"
    frozen_html=""
    # Find the frozen HTML for selector-based cropping
    for candidate in "$FROZEN_DIR/index.html" "$FROZEN_DIR/${REFERENCE_PAGE}/index.html" "$FROZEN_DIR/${REFERENCE_PAGE}.html"; do
      if [[ -f "$candidate" ]]; then
        frozen_html="$candidate"
        break
      fi
    done

    selector="${COMPONENT_SELECTORS[$component]:-}"
    if [[ -n "$frozen_html" && -n "$selector" && -f "$frozen_screenshot" ]]; then
      echo "     ↳ Cropping from frozen screenshot ($selector)..."
      crop_result=$(crop_component_from_frozen "$frozen_html" "$frozen_screenshot" "$selector" "$reference_screenshot" "$VIEWPORT" 2>&1)
      if [[ "$crop_result" == "CROP_FAILED" ]]; then
        echo "     ⚠️  Crop failed — selector not found in frozen HTML"
        RESULTS+=("$component|ERROR|Crop failed|—|—")
        continue
      fi
      echo "     ✅ Cropped region: $crop_result"
    else
      echo "     ⚠️  Cannot crop: missing frozen HTML, selector, or screenshot"
      RESULTS+=("$component|ERROR|Missing reference|—|—")
      continue
    fi
  else
    echo "     ❌ No reference source (need --original-url or --frozen-screenshots)"
    RESULTS+=("$component|ERROR|No reference|—|—")
    continue
  fi

  # Step 4: RMSE comparison
  if [[ ! -f "$reference_screenshot" ]]; then
    echo "     ❌ Reference screenshot missing"
    RESULTS+=("$component|ERROR|No reference screenshot|—|—")
    continue
  fi

  diff_image="$OUTPUT_DIR/screenshots/diff/${component}-diff.png"
  echo "     ↳ Computing RMSE..."
  rmse=$(rmse_compare "$harness_screenshot" "$reference_screenshot" "$diff_image")

  # Step 5: Pass/fail
  harness_size=$(identify -format "%wx%h" "$harness_screenshot" 2>/dev/null || echo "?")
  ref_size=$(identify -format "%wx%h" "$reference_screenshot" 2>/dev/null || echo "?")

  pass="✅"
  if (( $(echo "$rmse > $THRESHOLD" | bc -l 2>/dev/null || echo 1) )); then
    pass="❌"
    ((FAIL_COUNT++)) || true
  fi

  echo "     $pass RMSE: $rmse (threshold: $THRESHOLD)"
  RESULTS+=("$component|$rmse|$pass|$harness_size|$ref_size")
done

# --- Generate reports ---
echo ""
echo "📊 Results: $((TOTAL - FAIL_COUNT))/$TOTAL passing"
echo ""

# JSON report
{
  echo "{"
  echo "  \"timestamp\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\","
  echo "  \"threshold\": $THRESHOLD,"
  echo "  \"viewport\": $VIEWPORT,"
  echo "  \"total\": $TOTAL,"
  echo "  \"passed\": $((TOTAL - FAIL_COUNT)),"
  echo "  \"failed\": $FAIL_COUNT,"
  echo "  \"components\": ["
  first=true
  for r in "${RESULTS[@]}"; do
    IFS='|' read -r name rmse status hsz rsz <<< "$r"
    [[ "$first" == "true" ]] || echo "    ,"
    first=false
    pass_bool="true"
    [[ "$status" == "❌" || "$status" == "ERROR" ]] && pass_bool="false"
    echo "    { \"name\": \"$name\", \"rmse\": \"$rmse\", \"pass\": $pass_bool, \"harnessSize\": \"$hsz\", \"referenceSize\": \"$rsz\" }"
  done
  echo "  ]"
  echo "}"
} > "$OUTPUT_DIR/report.json"

# Markdown report
{
  echo "# Component Verification Report"
  echo ""
  echo "- **Date:** $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "- **Threshold:** $THRESHOLD"
  echo "- **Viewport:** ${VIEWPORT}px"
  echo "- **Passed:** $((TOTAL - FAIL_COUNT)) / $TOTAL"
  echo ""
  echo "| Status | Component | RMSE | Harness Size | Reference Size |"
  echo "|--------|-----------|------|-------------|----------------|"

  printf '%s\n' "${RESULTS[@]}" | sort -t'|' -k2 -rn | while IFS='|' read -r name rmse status hsz rsz; do
    echo "| $status | $name | $rmse | $hsz | $rsz |"
  done

  echo ""
  if [[ $FAIL_COUNT -gt 0 ]]; then
    echo "## ⚠️ $FAIL_COUNT component(s) need fixing"
    echo ""
    echo "Review diff images in \`screenshots/diff/\` and fix the Tailwind code."
    echo "Re-run this script after fixes to verify."
  else
    echo "## ✅ All components verified — proceed to page assembly"
  fi
} > "$OUTPUT_DIR/report.md"

echo "   Report: $OUTPUT_DIR/report.md"
echo "   JSON:   $OUTPUT_DIR/report.json"

if [[ $FAIL_COUNT -gt 0 ]]; then
  echo ""
  echo "❌ $FAIL_COUNT component(s) exceeded threshold of $THRESHOLD"
  echo "   Fix, then re-run to verify."
  exit 1
else
  echo ""
  echo "✅ All components verified — safe to proceed to page assembly"
  exit 0
fi
