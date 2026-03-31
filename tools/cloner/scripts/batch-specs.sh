#!/bin/bash
# batch-specs.sh — Generate builder specs for all pages of a frozen site
#
# Usage: bash batch-specs.sh <freeze-dir> <output-specs-dir> <images-dir>
#
# Reads pages.json from freeze-dir, extracts sections for each page,
# generates builder specs with image manifest from images-dir.

SCRIPTS_DIR="$(cd "$(dirname "$0")" && pwd)"
FREEZE_DIR="${1:?Usage: bash batch-specs.sh <freeze-dir> <output-specs-dir> <images-dir>}"
SPECS_DIR="${2:?Missing output-specs-dir}"
IMAGES_DIR="${3:-}"

if [ ! -f "$FREEZE_DIR/pages.json" ]; then
  echo "ERROR: $FREEZE_DIR/pages.json not found"
  exit 1
fi

if [ ! -f "$FREEZE_DIR/styles.json" ]; then
  echo "ERROR: $FREEZE_DIR/styles.json not found"
  exit 1
fi

mkdir -p "$SPECS_DIR"

# Read all page slugs from pages.json
PAGES=$(node -e "
  const pages = JSON.parse(require('fs').readFileSync('$FREEZE_DIR/pages.json', 'utf8')).pages;
  pages.forEach(p => {
    const slug = p.path.replace(/^\/|\/$/g, '') || 'index';
    const url = p.url;
    console.log(slug + '|' + url);
  });
")

TOTAL=$(echo "$PAGES" | wc -l)
echo "=== Generating specs for $TOTAL pages ==="
echo "Freeze: $FREEZE_DIR"
echo "Images: ${IMAGES_DIR:-none}"
echo "Output: $SPECS_DIR"
echo "Start: $(date '+%H:%M:%S')"
echo ""

COUNT=0
FAILED=0

while IFS='|' read -r slug url; do
  COUNT=$((COUNT + 1))
  echo "[$COUNT/$TOTAL] $slug"
  
  # Extract sections from live URL
  cd "$SCRIPTS_DIR"
  node extract-sections.js "$url" "$SPECS_DIR/sections-$slug.json" 2>/dev/null
  
  if [ ! -f "$SPECS_DIR/sections-$slug.json" ]; then
    echo "  ⚠️ Section extraction failed — skipping"
    FAILED=$((FAILED + 1))
    continue
  fi
  
  # Generate spec WITH image manifest
  if [ -n "$IMAGES_DIR" ] && [ -d "$IMAGES_DIR" ]; then
    node generate-spec.js "$SPECS_DIR/sections-$slug.json" "$FREEZE_DIR/styles.json" "$SPECS_DIR/spec-$slug.md" "$IMAGES_DIR" 2>&1
  else
    node generate-spec.js "$SPECS_DIR/sections-$slug.json" "$FREEZE_DIR/styles.json" "$SPECS_DIR/spec-$slug.md" 2>&1
  fi
  
  echo "  ✅ $(wc -l < "$SPECS_DIR/spec-$slug.md") lines"
done <<< "$PAGES"

echo ""
echo "=== Complete: $(date '+%H:%M:%S') ==="
echo "Generated: $((COUNT - FAILED))/$TOTAL specs"
[ $FAILED -gt 0 ] && echo "Failed: $FAILED"
echo "Output: $SPECS_DIR"
